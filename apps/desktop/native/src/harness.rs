//! Keep approvals bound to one immutable request, with cancellation and timeout.
use crate::{
    providers::{self, Profile},
    storage::Storage,
};
use agent_core::{
    context as agent,
    context::{
        gate::{
            ContentOrigin, GateDecision, ModelCallKind, OutboundModelRequest, ScreenOutcome,
            ToolCallRequest,
        },
        Reference, Turn,
    },
    memory::service::outbound,
};
use agent_runtime::{
    error::RuntimeError,
    middleware::RunContext,
    provider::{DeltaSink, FinishReason, ModelProvider, ModelResponse},
    runner::AgentRuntime,
    security::SecurityGate,
    BoxFuture,
};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
type Result<T> = std::result::Result<T, &'static str>;
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio_util::sync::CancellationToken;

const PREVIEW_TTL: Duration = Duration::from_secs(300);
#[derive(Serialize, Clone)]
pub struct Preview {
    id: String,
    destination: String,
    request: Value,
    local: bool,
    extraction: bool,
}
struct Prepared {
    guard: Option<outbound::Guard>,
    extraction: Option<crate::memory_extract::Receipt>,
    chat: i64,
    scope_id: String,
    expires: std::time::Instant,
    profile: Profile,
    preview: Preview,
}
#[derive(Default)]
pub struct Harness {
    pending: Arc<Mutex<Option<Prepared>>>,
    running: Mutex<Option<(String, CancellationToken)>>,
}

struct DesktopSecurityGate {
    db: Arc<Mutex<Connection>>,
    guard: outbound::Guard,
}

impl SecurityGate for DesktopSecurityGate {
    fn authorize_model_call<'a>(
        &'a self,
        _ctx: &'a RunContext,
        _req: &'a OutboundModelRequest,
    ) -> BoxFuture<'a, std::result::Result<GateDecision, RuntimeError>> {
        Box::pin(async move {
            let db = self.db.lock().unwrap_or_else(|e| e.into_inner());
            Ok(match self.guard.check(&db) {
                Ok(()) => GateDecision::Allow,
                Err(_) => GateDecision::Deny {
                    reason: "referenceError",
                },
            })
        })
    }

    fn authorize_tool<'a>(
        &'a self,
        _ctx: &'a RunContext,
        _call: &'a ToolCallRequest,
    ) -> BoxFuture<'a, std::result::Result<GateDecision, RuntimeError>> {
        Box::pin(async {
            Ok(GateDecision::Deny {
                reason: "referenceError",
            })
        })
    }

    fn screen_input<'a>(
        &'a self,
        _origin: ContentOrigin,
        _text: &'a str,
    ) -> BoxFuture<'a, std::result::Result<ScreenOutcome, RuntimeError>> {
        Box::pin(async { Ok(ScreenOutcome::Pass) })
    }
}

struct DesktopStreamingProvider {
    profile: Profile,
    destination: String,
    request: Value,
}

impl ModelProvider for DesktopStreamingProvider {
    fn complete<'a>(
        &'a self,
        req: &'a OutboundModelRequest,
        cancel: CancellationToken,
    ) -> BoxFuture<'a, std::result::Result<ModelResponse, RuntimeError>> {
        self.complete_stream(req, cancel, None)
    }

    fn complete_stream<'a>(
        &'a self,
        _req: &'a OutboundModelRequest,
        cancel: CancellationToken,
        on_delta: Option<DeltaSink>,
    ) -> BoxFuture<'a, std::result::Result<ModelResponse, RuntimeError>> {
        let profile = self.profile.clone();
        let destination = self.destination.clone();
        let request = self.request.clone();
        Box::pin(async move {
            if cancel.is_cancelled() {
                return Err(RuntimeError::Cancelled);
            }
            let text = providers::generate(profile, &destination, &request, |chunk| {
                if cancel.is_cancelled() {
                    return Err("cancelled");
                }
                if let Some(sink) = &on_delta {
                    sink(chunk).map_err(|_| "cancelled")?;
                }
                Ok(())
            })
            .await
            .map_err(|code| {
                if code == "cancelled" {
                    RuntimeError::Cancelled
                } else {
                    RuntimeError::Provider(code.to_owned())
                }
            })?;
            Ok(ModelResponse {
                text,
                tool_calls: Vec::new(),
                finish_reason: FinishReason::Stop,
            })
        })
    }
}

fn prepare(
    id: String,
    profile: Profile,
    history: Vec<Turn>,
    question: String,
    references: Vec<Reference>,
) -> Result<Prepared> {
    profile.validate()?;
    let plan = agent::plan(history, question, references)?;
    let request = providers::request(&profile, plan);
    let preview = Preview {
        id,
        request,
        local: profile.local(),
        extraction: false,
        destination: profile.destination(),
    };
    Ok(Prepared {
        guard: None,
        extraction: None,
        chat: 0,
        scope_id: "personal".into(),
        expires: std::time::Instant::now() + PREVIEW_TTL,
        profile,
        preview,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn prepare_turn(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
    bindings: Value,
    state: State<'_, Harness>,
    id: String,
    profile: Profile,
    history: Vec<Turn>,
    question: String,
    references: Option<Vec<Reference>>,
    no_record: Option<bool>,
) -> Result<Preview> {
    crate::storage::require_main_window(&window, "referenceError")?;
    let references = references.unwrap_or_default();
    let mut history = history;
    let guard = storage
        .with_db(&window, "storageError", |db| {
            outbound::bind(db, &bindings, &references, &mut history).map_err(|_| "referenceError")
        })?;
    let running = state.running.lock().unwrap_or_else(|e| e.into_inner());
    if running.is_some() {
        return Err("busy");
    }
    let mut pending_slot = state.pending.lock().unwrap_or_else(|e| e.into_inner());
    pending_slot.take();
    let extraction = if no_record == Some(true) {
        None
    } else {
        tauri::Manager::state::<crate::memory_extract::Permissions>(&window).prepare(
            &profile,
            &id,
            bindings["scope_id"].as_str().unwrap_or_default(),
            bindings["chat"].as_i64().unwrap_or(-1),
            &question,
        )
    };
    let mut plan = prepare(id.clone(), profile, history, question, references)?;
    plan.guard = Some(guard);
    plan.preview.extraction = extraction.is_some();
    plan.extraction = extraction;
    plan.chat = bindings["chat"].as_i64().unwrap_or(0);
    plan.scope_id = bindings["scope_id"]
        .as_str()
        .unwrap_or("personal")
        .to_owned();
    let preview = plan.preview.clone();
    *pending_slot = Some(plan);
    drop(pending_slot);
    drop(running);
    let pending = Arc::downgrade(&state.pending);
    tokio::spawn(async move {
        tokio::time::sleep(PREVIEW_TTL).await;
        if let Some(pending) = pending.upgrade() {
            pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take_if(|p| p.preview.id == id);
        }
    });
    Ok(preview)
}

#[tauri::command]
pub fn cancel_turn(state: State<Harness>, id: String) {
    let mut slot = state.running.lock().unwrap_or_else(|e| e.into_inner());
    state
        .pending
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take_if(|p| p.preview.id == id);
    if let Some((_, cancel)) = slot.take_if(|(run, _)| *run == id) {
        cancel.cancel();
    }
}

impl Harness {
    fn take_plan(&self, id: &str, approved: bool) -> Result<Prepared> {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        let plan = pending.take_if(|p| p.preview.id == id).ok_or("cancelled")?;
        if std::time::Instant::now() >= plan.expires {
            return Err("timedOut");
        }
        if !plan.preview.local && !approved {
            return Err("cancelled");
        }
        Ok(plan)
    }
}

#[tauri::command]
pub async fn run_turn(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
    state: State<'_, Harness>,
    id: String,
    approved: bool,
    channel: Channel<String>,
) -> std::result::Result<String, String> {
    let cancel = CancellationToken::new();
    let (plan, db) = {
        let mut running = state.running.lock().unwrap_or_else(|e| e.into_inner());
        if running.is_some() {
            return Err("busy".into());
        }
        crate::storage::require_main_window(&window, "referenceError")?;
        let plan = state.take_plan(&id, approved)?;
        let db = storage
            .shared_db(&window, "storageError")
            .map_err(|e| e.to_owned())?;
        {
            let conn = db.lock().map_err(|_| "storageError".to_owned())?;
            plan.guard
                .as_ref()
                .ok_or("referenceError")?
                .check(&conn)
                .map_err(|_| "referenceError".to_owned())?;
        }
        *running = Some((id.clone(), cancel.clone()));
        (plan, db)
    };
    let guard = match plan.guard {
        Some(g) => g,
        None => {
            state
                .running
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take_if(|(run, _)| *run == id);
            return Err("referenceError".into());
        }
    };
    let gate: Arc<dyn SecurityGate> = Arc::new(DesktopSecurityGate {
        db: db.clone(),
        guard,
    });
    let provider: Arc<dyn ModelProvider> = Arc::new(DesktopStreamingProvider {
        profile: plan.profile,
        destination: plan.preview.destination.clone(),
        request: plan.preview.request.clone(),
    });
    let runtime = AgentRuntime::new(gate, provider, vec![], vec![]);
    let mut ctx = RunContext {
        chat: plan.chat,
        scope_id: plan.scope_id,
        cancel: cancel.clone(),
        db,
        compactions: 0,
    };
    let outbound_req = OutboundModelRequest {
        kind: ModelCallKind::ChatTurn,
        destination: plan.preview.destination,
        is_local: plan.preview.local,
        messages: Vec::new(),
        active_sources: Vec::new(),
    };
    let sink: DeltaSink = Arc::new(move |text| {
        channel
            .send(text)
            .map_err(|_| RuntimeError::Cancelled)
    });
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("cancelled".into()),
        _ = tokio::time::sleep(Duration::from_secs(120)) => {
            cancel.cancel();
            Err("timedOut".into())
        }
        res = runtime.run_turn_stream(&mut ctx, outbound_req, Some(sink)) => match res {
            Ok(resp) => Ok(resp.text),
            Err(RuntimeError::Cancelled) => Err("cancelled".into()),
            Err(RuntimeError::Denied(reason)) => Err(reason.to_owned()),
            Err(RuntimeError::ApprovalRequired { .. }) => Err("referenceError".into()),
            Err(RuntimeError::ContextOverflow) => Err("inputLimit".into()),
            Err(RuntimeError::Provider(msg)) => Err(msg),
            Err(RuntimeError::Storage(_)) => Err("storageError".into()),
        },
    };
    state
        .running
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take_if(|(run, _)| *run == id);
    if result.is_ok() {
        if let Some(receipt) = plan.extraction {
            tauri::Manager::state::<crate::memory_extract::Permissions>(&window).completed(receipt);
        }
    }
    result
}
#[cfg(test)]
async fn generate(plan: Prepared, emit: impl FnMut(String) -> Result<()>) -> Result<String> {
    providers::generate(
        plan.profile,
        &plan.preview.destination,
        &plan.preview.request,
        emit,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use agent_core::context::Turn;
    use crate::providers::LOCAL;
    fn local() -> Profile {
        Profile {
            provider: "ollama".into(),
            base: LOCAL.into(),
            model: "qwen2.5:7b".into(),
            session_only: false,
        }
    }
    #[test]
    fn budget_limits_history() {
        let history = (0..10)
            .map(|i| Turn {
                question: i.to_string(),
                answer: "ok".into(),
            })
            .collect();
        let plan = prepare("id".into(), local(), history, "now".into(), vec![]).unwrap();
        assert_eq!(
            plan.preview.request["messages"].as_array().unwrap().len(),
            14
        );
        assert!(prepare("id".into(), local(), vec![], "a".repeat(16001), vec![]).is_err());
    }
    #[test]
    fn cloud_approval_is_scoped_and_single_use() {
        let state = Harness::default();
        for (provider, base) in [
            ("openai", "https://api.openai.com/v1"),
            ("deepseek", "https://api.deepseek.com"),
            ("custom", "https://example.com/v1"),
        ] {
            let profile = Profile {
                provider: provider.into(),
                base: base.into(),
                model: "example".into(),
                session_only: false,
            };
            let plan = prepare("cloud".into(), profile, vec![], "hello".into(), vec![]).unwrap();
            assert_eq!(plan.preview.destination, format!("{base}/chat/completions"));
            assert_eq!(plan.preview.request["messages"][0]["role"], "system");
            assert_eq!(plan.preview.request["messages"][1]["content"], "hello");
            assert_eq!(
                plan.preview.request.get("store"),
                (provider == "openai").then_some(&Value::Bool(false))
            );
            assert_eq!(plan.preview.request["stream"], true);
            assert!(plan.preview.request.get("tools").is_none());
            assert!(!plan.preview.local);
            *state.pending.lock().unwrap() = Some(plan);
            assert!(state.take_plan("other", true).is_err());
            assert!(state.take_plan("cloud", false).is_err());
            assert!(state.take_plan("cloud", true).is_err());
        }
    }

    #[test]
    fn expired_preview_never_runs() {
        let state = Harness::default();
        let mut plan = prepare("old".into(), local(), vec![], "test".into(), vec![]).unwrap();
        plan.expires = std::time::Instant::now();
        *state.pending.lock().unwrap() = Some(plan);
        assert!(matches!(state.take_plan("old", true), Err("timedOut")));
    }
    #[tokio::test]
    #[ignore = "requires a running local Ollama with qwen2.5:7b"]
    async fn local_stream() {
        let history = vec![Turn {
            question: "今天的代号是 73621。".into(),
            answer: "好。".into(),
        }];
        let plan = prepare(
            "test".into(),
            local(),
            history,
            "今天的代号是什么？只回复数字。".into(),
            vec![],
        )
        .unwrap();
        let mut parts = Vec::new();
        let response = tokio::time::timeout(
            Duration::from_secs(120),
            generate(plan, |part| {
                parts.push(part);
                Ok(())
            }),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(response.contains("73621"));
        assert_eq!(parts.concat(), response);
        assert!(parts.len() > 1);
    }

    #[tokio::test]
    #[ignore = "requires a running local Ollama with qwen2.5:7b"]
    async fn local_references() {
        let refs = vec![
            Reference::Memory {
                category: "decision".into(),
                excerpt: "我们决定使用项目编号 52687。".into(),
            },
            Reference::Trip {
                start: "2031-05-17".into(),
                end: "2031-05-18".into(),
                zone: "Asia/Shanghai".into(),
                note: None,
            },
            Reference::Wiki {
                title: "集合点".into(),
                excerpt: "集合点的代号是 85462。".into(),
                version: Some(1),
            },
        ];
        let plan = prepare(
            "refs".into(),
            local(),
            vec![],
            "请根据提供的行程和资料，输出行程开始日期（YYYY-MM-DD）、集合点代号和项目编号。".into(),
            refs,
        )
        .unwrap();
        let answer = tokio::time::timeout(Duration::from_secs(120), generate(plan, |_| Ok(())))
            .await
            .unwrap()
            .unwrap();
        assert!(
            answer.contains("2031-05-17") && answer.contains("85462") && answer.contains("52687"),
            "{answer}"
        );
    }
}
