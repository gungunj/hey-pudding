use agent_core::context::gate::{
    ContentOrigin, GateDecision, ModelCallKind, OutboundModelRequest, RunApproval, SourceRef,
    TaggedMessage,
};
use agent_core::memory::compaction::active_summaries;
use agent_core::memory::service::execute;
use agent_core::storage::open;
use agent_runtime::compaction::{CompactionMiddleware, CompactionPolicy};
use agent_runtime::error::RuntimeError;
use agent_runtime::middleware::RunContext;
use agent_runtime::provider::{FinishReason, ModelProvider, ModelResponse};
use agent_runtime::runner::AgentRuntime;
use agent_runtime::security::{DbSecurityGate, SecurityGate};
use agent_runtime::BoxFuture;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

struct MockProvider {
    calls: AtomicUsize,
    reply: String,
    fail_first_overflow: AtomicBool,
    captured: Arc<Mutex<Vec<String>>>,
}

impl MockProvider {
    fn new(reply: impl Into<String>, fail_first_overflow: bool) -> Self {
        Self {
            calls: AtomicUsize::new(0),
            reply: reply.into(),
            fail_first_overflow: AtomicBool::new(fail_first_overflow),
            captured: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

impl ModelProvider for MockProvider {
    fn complete<'a>(
        &'a self,
        req: &'a OutboundModelRequest,
        _cancel: CancellationToken,
    ) -> BoxFuture<'a, Result<ModelResponse, RuntimeError>> {
        Box::pin(async move {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let joined = req
                .messages
                .iter()
                .map(|m| m.content.as_str())
                .collect::<Vec<_>>()
                .join("\n");
            self.captured.lock().unwrap().push(joined);
            if self.fail_first_overflow.swap(false, Ordering::SeqCst) {
                return Err(RuntimeError::ContextOverflow);
            }
            Ok(ModelResponse {
                text: self.reply.clone(),
                tool_calls: Vec::new(),
                finish_reason: FinishReason::Stop,
            })
        })
    }
}

fn call_mem(db: &Arc<Mutex<rusqlite::Connection>>, req: Value) -> Value {
    let mut conn = db.lock().unwrap();
    execute(&mut conn, &req).unwrap_or_else(|e| panic!("{req}: {e:?}"))
}

fn seed_hundred_turns(
    db: &Arc<Mutex<rusqlite::Connection>>,
    mem_id: &str,
    marker: &str,
) -> (Vec<TaggedMessage>, Vec<SourceRef>) {
    let mut messages = Vec::new();
    let mut active_sources = Vec::new();
    let mem_ref = SourceRef::Memory {
        scope_id: "personal".into(),
        id: mem_id.into(),
        version: 1,
    };
    active_sources.push(mem_ref.clone());
    messages.push(TaggedMessage {
        origin: ContentOrigin::Memory,
        content: format!("Remembered preference: {marker}"),
        sources: vec![mem_ref],
    });
    let conn = db.lock().unwrap();
    conn.execute("INSERT INTO chats(id,draft) VALUES(1,'')", [])
        .unwrap();
    for step in 1..=100i64 {
        let content = format!("Turn {step}: synthetic discussion about project Atlas.");
        let body = json!({
            "question": content,
            "answer": "ok",
            "model": "mock"
        })
        .to_string();
        conn.execute(
            "INSERT INTO turns(chat,step,body) VALUES(1,?1,?2)",
            rusqlite::params![step, body],
        )
        .unwrap();
        let src = SourceRef::Turn { chat: 1, step };
        active_sources.push(src.clone());
        messages.push(TaggedMessage {
            origin: ContentOrigin::User,
            content,
            sources: vec![src],
        });
    }
    (messages, active_sources)
}

#[tokio::test]
async fn hundred_turn_compaction_then_forget_zero_residue() {
    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(Mutex::new(open(dir.path()).unwrap()));
    let marker = "SECRET_JAPAN_2027";
    let mem_id = call_mem(
        &db,
        json!({
            "action": "store",
            "scope_id": "personal",
            "op_id": "japan-mem",
            "kind": "preference",
            "title": "Trip",
            "body": marker
        }),
    )["memory_id"]
        .as_str()
        .unwrap()
        .to_owned();

    let (messages, active_sources) = seed_hundred_turns(&db, &mem_id, marker);

    let approval = Arc::new(Mutex::new(
        RunApproval::capture(&db.lock().unwrap(), "personal".into()).unwrap(),
    ));
    let gate: Arc<dyn SecurityGate> = Arc::new(DbSecurityGate::new(db.clone(), approval.clone()));
    let summarizer = Arc::new(MockProvider::new(
        format!("Summary carrying {marker} and turns 1..90"),
        false,
    ));
    let chat_provider = Arc::new(MockProvider::new("Final answer", false));

    let compaction = Arc::new(CompactionMiddleware::new(
        CompactionPolicy {
            context_window: 1_000,
            trigger_ratio: 0.50,
            keep_recent_tokens: 150,
        },
        summarizer.clone(),
        gate.clone(),
        "local-ollama",
        true,
    ));

    let runtime = AgentRuntime::new(gate.clone(), chat_provider.clone(), vec![compaction], vec![]);
    let mut ctx = RunContext {
        chat: 1,
        scope_id: "personal".into(),
        cancel: CancellationToken::new(),
        db: db.clone(),
        compactions: 0,
    };
    let req = OutboundModelRequest {
        kind: ModelCallKind::ChatTurn,
        destination: "http://127.0.0.1:11434".into(),
        is_local: true,
        messages,
        active_sources,
    };

    let resp = runtime.run_turn(&mut ctx, req).await.unwrap();
    assert_eq!(resp.text, "Final answer");
    assert_eq!(ctx.compactions, 1);

    let summary_id = {
        let conn = db.lock().unwrap();
        let active = active_summaries(&conn, 1).unwrap();
        assert_eq!(active.len(), 1);
        assert!(active[0].body.contains(marker));
        active[0].id.clone()
    };

    // Forget the memory and confirm cascade purge.
    call_mem(
        &db,
        json!({
            "action": "forget",
            "scope_id": "personal",
            "op_id": "forget-japan",
            "memory_id": mem_id,
            "expected_version": 1
        }),
    );

    {
        let conn = db.lock().unwrap();
        assert!(active_summaries(&conn, 1).unwrap().is_empty());
        let (status, body): (String, String) = conn
            .query_row(
                "SELECT status,body FROM session_summaries WHERE id=?1",
                [&summary_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, "purged");
        assert_eq!(body, "");
    }

    // SecurityGate refuses to reuse the purged summary.
    let stale_req = OutboundModelRequest {
        kind: ModelCallKind::ChatTurn,
        destination: "http://127.0.0.1:11434".into(),
        is_local: true,
        messages: vec![TaggedMessage {
            origin: ContentOrigin::Summary,
            content: "stale".into(),
            sources: vec![SourceRef::Summary { id: summary_id }],
        }],
        active_sources: vec![],
    };
    let check_req = OutboundModelRequest {
        active_sources: stale_req.messages[0].sources.clone(),
        ..stale_req
    };
    assert_eq!(
        gate.authorize_model_call(&ctx, &check_req).await.unwrap(),
        GateDecision::Deny {
            reason: "summaryInvalidated"
        }
    );

    // Rebuilding context from active summaries + recent turns never includes the forgotten marker.
    let rebuilt_messages = {
        let conn = db.lock().unwrap();
        let mut msgs = Vec::new();
        for sum in active_summaries(&conn, 1).unwrap() {
            msgs.push(TaggedMessage {
                origin: ContentOrigin::Summary,
                content: sum.body,
                sources: vec![SourceRef::Summary { id: sum.id }],
            });
        }
        msgs.push(TaggedMessage {
            origin: ContentOrigin::User,
            content: "What do you know about my trips?".into(),
            sources: vec![],
        });
        msgs
    };
    let followup_captured = Arc::new(Mutex::new(Vec::new()));
    let followup_provider = Arc::new(MockProvider {
        calls: AtomicUsize::new(0),
        reply: "No trip remembered.".into(),
        fail_first_overflow: AtomicBool::new(false),
        captured: followup_captured.clone(),
    });
    let followup_runtime = AgentRuntime::new(gate, followup_provider, vec![], vec![]);
    let followup_req = OutboundModelRequest {
        kind: ModelCallKind::ChatTurn,
        destination: "http://127.0.0.1:11434".into(),
        is_local: true,
        messages: rebuilt_messages,
        active_sources: vec![],
    };
    followup_runtime
        .run_turn(&mut ctx, followup_req)
        .await
        .unwrap();
    let sent = followup_captured.lock().unwrap().join("\n");
    assert!(!sent.contains(marker));
}

#[tokio::test]
async fn cloud_compaction_blocked_until_user_approves() {
    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(Mutex::new(open(dir.path()).unwrap()));
    db.lock()
        .unwrap()
        .execute("INSERT INTO chats(id,draft) VALUES(1,'')", [])
        .unwrap();
    let mut messages = Vec::new();
    let mut active_sources = Vec::new();
    for step in 1..=20i64 {
        let body = json!({"question": "q", "answer": "a"}).to_string();
        db.lock()
            .unwrap()
            .execute(
                "INSERT INTO turns(chat,step,body) VALUES(1,?1,?2)",
                rusqlite::params![step, body],
            )
            .unwrap();
        let src = SourceRef::Turn { chat: 1, step };
        active_sources.push(src.clone());
        messages.push(TaggedMessage {
            origin: ContentOrigin::User,
            content: format!("Long turn {step}: {}", "a".repeat(80)),
            sources: vec![src],
        });
    }

    let approval = Arc::new(Mutex::new(
        RunApproval::capture(&db.lock().unwrap(), "personal".into()).unwrap(),
    ));
    let gate: Arc<dyn SecurityGate> = Arc::new(DbSecurityGate::new(db.clone(), approval.clone()));
    let summarizer = Arc::new(MockProvider::new("Cloud summary", false));
    let chat_provider = Arc::new(MockProvider::new("Cloud answer", false));

    let compaction = Arc::new(CompactionMiddleware::new(
        CompactionPolicy {
            context_window: 200,
            trigger_ratio: 0.50,
            keep_recent_tokens: 60,
        },
        summarizer.clone(),
        gate.clone(),
        "cloud-model",
        false,
    ));
    let runtime = AgentRuntime::new(gate, chat_provider.clone(), vec![compaction], vec![]);
    let mut ctx = RunContext {
        chat: 1,
        scope_id: "personal".into(),
        cancel: CancellationToken::new(),
        db,
        compactions: 0,
    };
    let req = OutboundModelRequest {
        kind: ModelCallKind::ChatTurn,
        destination: "https://api.openai.com".into(),
        is_local: false,
        messages,
        active_sources: active_sources.clone(),
    };

    let err = runtime.run_turn(&mut ctx, req.clone()).await.unwrap_err();
    assert!(matches!(err, RuntimeError::ApprovalRequired { .. }));
    assert_eq!(summarizer.calls.load(Ordering::SeqCst), 0);
    assert_eq!(chat_provider.calls.load(Ordering::SeqCst), 0);

    // Grant both compaction and the active sources, then re-run (including the newly created summary ref).
    approval
        .lock()
        .unwrap()
        .grant(ModelCallKind::CompactionSummary, active_sources);
    let err_or_ok = runtime.run_turn(&mut ctx, req).await;
    // After compaction creates a new Summary source, the follow-up chat call requires approving that new source.
    assert_eq!(summarizer.calls.load(Ordering::SeqCst), 1);
    match err_or_ok {
        Ok(resp) => assert_eq!(resp.text, "Cloud answer"),
        Err(RuntimeError::ApprovalRequired { added_sources }) => {
            assert_eq!(added_sources.len(), 1);
            assert!(matches!(added_sources[0], SourceRef::Summary { .. }));
        }
        Err(other) => panic!("unexpected error: {other:?}"),
    }
}

#[tokio::test]
async fn overflow_triggers_compact_and_retry() {
    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(Mutex::new(open(dir.path()).unwrap()));
    db.lock()
        .unwrap()
        .execute("INSERT INTO chats(id,draft) VALUES(1,'')", [])
        .unwrap();
    let messages = (1..=6)
        .map(|i| TaggedMessage {
            origin: ContentOrigin::User,
            content: format!("Msg {i}: {}", "w".repeat(80)),
            sources: vec![],
        })
        .collect();
    let approval = Arc::new(Mutex::new(
        RunApproval::capture(&db.lock().unwrap(), "personal".into()).unwrap(),
    ));
    let gate: Arc<dyn SecurityGate> = Arc::new(DbSecurityGate::new(db.clone(), approval));
    let summarizer = Arc::new(MockProvider::new("Compact summary", false));
    let chat_provider = Arc::new(MockProvider::new("Recovered answer", true));

    // Set a huge trigger so before_model does not compact; only overflow triggers compaction.
    let compaction = Arc::new(CompactionMiddleware::new(
        CompactionPolicy {
            context_window: 128_000,
            trigger_ratio: 0.90,
            keep_recent_tokens: 40,
        },
        summarizer.clone(),
        gate.clone(),
        "local-ollama",
        true,
    ));
    let runtime = AgentRuntime::new(gate, chat_provider.clone(), vec![compaction], vec![]);
    let mut ctx = RunContext {
        chat: 1,
        scope_id: "personal".into(),
        cancel: CancellationToken::new(),
        db,
        compactions: 0,
    };
    let req = OutboundModelRequest {
        kind: ModelCallKind::ChatTurn,
        destination: "http://127.0.0.1:11434".into(),
        is_local: true,
        messages,
        active_sources: vec![],
    };

    let resp = runtime.run_turn(&mut ctx, req).await.unwrap();
    assert_eq!(resp.text, "Recovered answer");
    assert_eq!(ctx.compactions, 1);
    assert_eq!(summarizer.calls.load(Ordering::SeqCst), 1);
    assert_eq!(chat_provider.calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn streaming_provider_delivers_deltas_through_runtime() {
    use agent_runtime::provider::DeltaSink;

    struct StreamingMock;
    impl ModelProvider for StreamingMock {
        fn complete<'a>(
            &'a self,
            req: &'a OutboundModelRequest,
            cancel: CancellationToken,
        ) -> BoxFuture<'a, Result<ModelResponse, RuntimeError>> {
            self.complete_stream(req, cancel, None)
        }

        fn complete_stream<'a>(
            &'a self,
            _req: &'a OutboundModelRequest,
            cancel: CancellationToken,
            on_delta: Option<DeltaSink>,
        ) -> BoxFuture<'a, Result<ModelResponse, RuntimeError>> {
            Box::pin(async move {
                let mut out = String::new();
                for chunk in ["Hel", "lo ", "Pudding"] {
                    if cancel.is_cancelled() {
                        return Err(RuntimeError::Cancelled);
                    }
                    if let Some(sink) = &on_delta {
                        sink(chunk.to_string())?;
                    }
                    out.push_str(chunk);
                }
                Ok(ModelResponse {
                    text: out,
                    tool_calls: Vec::new(),
                    finish_reason: FinishReason::Stop,
                })
            })
        }
    }

    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(Mutex::new(open(dir.path()).unwrap()));
    let approval = Arc::new(Mutex::new(
        RunApproval::capture(&db.lock().unwrap(), "personal".into()).unwrap(),
    ));
    let gate: Arc<dyn SecurityGate> = Arc::new(DbSecurityGate::new(db.clone(), approval));
    let runtime = AgentRuntime::new(gate, Arc::new(StreamingMock), vec![], vec![]);
    let mut ctx = RunContext {
        chat: 0,
        scope_id: "personal".into(),
        cancel: CancellationToken::new(),
        db,
        compactions: 0,
    };
    let req = OutboundModelRequest {
        kind: ModelCallKind::ChatTurn,
        destination: "http://127.0.0.1:11434".into(),
        is_local: true,
        messages: vec![TaggedMessage {
            origin: ContentOrigin::User,
            content: "hi".into(),
            sources: vec![],
        }],
        active_sources: vec![],
    };
    let received = Arc::new(Mutex::new(Vec::<String>::new()));
    let sink_buf = received.clone();
    let sink: DeltaSink = Arc::new(move |chunk| {
        sink_buf.lock().unwrap().push(chunk);
        Ok(())
    });
    let resp = runtime.run_turn_stream(&mut ctx, req, Some(sink)).await.unwrap();
    assert_eq!(resp.text, "Hello Pudding");
    assert_eq!(*received.lock().unwrap(), vec!["Hel", "lo ", "Pudding"]);
}
