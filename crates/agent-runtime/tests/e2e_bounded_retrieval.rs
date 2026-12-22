//! End-to-end tests for v4 Phase 2 bounded read-only autonomous retrieval.
use agent_core::context::gate::{GateDecision, ModelCallKind, OutboundModelRequest, RunApproval};
use agent_core::memory::evidence::{content_digest, rebuild_turn_index, EvidenceKind};
use agent_core::memory::service::execute;
use agent_core::storage::open;
use agent_runtime::retrieval::{
    run_bounded_retrieval, OpOutcome, PlannerDecision, PlannerObservation, PlannerSnapshot,
    RetrievalBudget, RetrievalOp, RetrievalPlanner, RetrievalSession, StopReason,
};
use agent_runtime::BoxFuture;
use rusqlite::{params, Connection};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

fn sha256_hex(text: &str) -> String {
    content_digest(text)
}

fn seed_turn(db: &Connection, chat: i64, scope: &str, step: i64, question: &str, no_record: bool) {
    db.execute(
        "INSERT OR IGNORE INTO chats(id,draft,scope_id) VALUES(?1,'',?2)",
        params![chat, scope],
    )
    .unwrap();
    let body = json!({
        "question": question,
        "answer": "Noted.",
        "model": "local",
        "created": 1700000000000i64 + step,
        "noRecord": no_record
    });
    db.execute(
        "INSERT INTO turns(chat,step,body) VALUES(?1,?2,?3)",
        params![chat, step, body.to_string()],
    )
    .unwrap();
}

struct CountingPlanner {
    calls: Arc<AtomicUsize>,
    fail: bool,
    snapshots: std::sync::Mutex<Vec<PlannerSnapshot>>,
}

impl RetrievalPlanner for CountingPlanner {
    fn plan<'a>(
        &'a self,
        snapshot: &'a PlannerSnapshot,
        _cancel: CancellationToken,
    ) -> BoxFuture<'a, Result<PlannerDecision, String>> {
        Box::pin(async move {
            self.snapshots.lock().unwrap().push(snapshot.clone());
            let n = self.calls.fetch_add(1, Ordering::SeqCst);
            if self.fail {
                return Err("malformed planner json".into());
            }
            if n == 0 {
                let mut ops = Vec::new();
                if let Some((mem_h, _)) = snapshot
                    .handles
                    .iter()
                    .find(|(_, kind)| *kind == EvidenceKind::Memory)
                {
                    ops.push(RetrievalOp::Read {
                        handle: mem_h.clone(),
                    });
                    ops.push(RetrievalOp::Follow {
                        handle: mem_h.clone(),
                        limit: Some(5),
                    });
                    ops.push(RetrievalOp::Timeline {
                        handle: mem_h.clone(),
                        limit: Some(10),
                    });
                }
                if let Some((turn_h, _)) = snapshot
                    .handles
                    .iter()
                    .find(|(_, kind)| *kind == EvidenceKind::Turn)
                {
                    ops.push(RetrievalOp::ExpandTurn {
                        handle: turn_h.clone(),
                        radius: 2,
                    });
                }
                return Ok(PlannerDecision::Execute(ops));
            }
            Ok(PlannerDecision::Stop)
        })
    }
}

#[tokio::test]
async fn simple_query_skips_planner_with_zero_extra_calls() {
    let dir = tempfile::tempdir().unwrap();
    let db = open(dir.path()).unwrap();
    seed_turn(&db, 1, "personal", 1, "Atlas uses SQLite locally.", false);

    let calls = Arc::new(AtomicUsize::new(0));
    let planner = CountingPlanner {
        calls: calls.clone(),
        fail: false,
        snapshots: Default::default(),
    };
    let report = run_bounded_retrieval(
        &db,
        "personal",
        "SQLite",
        RetrievalBudget::default(),
        CancellationToken::new(),
        Some(&planner),
    )
    .await;

    assert_eq!(report.stop_reason, StopReason::SimpleQuerySkipped);
    assert_eq!(report.planner_calls, 0);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    assert_eq!(report.read_ops, 1);
    assert!(!report.ledger.found.is_empty());
}

#[tokio::test]
async fn complex_query_executes_read_expand_follow_timeline_and_skips_no_record() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = open(dir.path()).unwrap();

    // Adjacent turns around the decision turn, including a noRecord turn that must stay hidden.
    seed_turn(
        &db,
        1,
        "personal",
        1,
        "Before: comparing storage options.",
        false,
    );
    let q2 = "We decided Atlas uses SQLite for local demo.";
    seed_turn(&db, 1, "personal", 2, q2, false);
    seed_turn(&db, 1, "personal", 3, "SECRET_NO_RECORD_NEIGHBOR", true);
    seed_turn(
        &db,
        1,
        "personal",
        4,
        "After: Postgres remains for prod.",
        false,
    );

    execute(
        &mut db,
        &json!({
            "action": "store",
            "scope_id": "personal",
            "op_id": "atlas-dec",
            "kind": "decision",
            "title": "Atlas storage",
            "body": "Atlas uses SQLite for local demo",
            "origin": {
                "kind": "turn",
                "native_key": "1:2",
                "revision": sha256_hex(q2),
                "locator": {"role": "user"}
            }
        }),
    )
    .unwrap();

    let calls = Arc::new(AtomicUsize::new(0));
    let planner = CountingPlanner {
        calls: calls.clone(),
        fail: false,
        snapshots: Default::default(),
    };

    // Complex query triggers planner (Step 2) after Step 1 deterministic search.
    let report = run_bounded_retrieval(
        &db,
        "personal",
        "SQLite",
        RetrievalBudget {
            max_plans: 2,
            max_reads: 6,
            ..RetrievalBudget::default()
        },
        CancellationToken::new(),
        None,
    )
    .await;
    assert_eq!(report.planner_calls, 0);

    // Run directly with a complex phrasing so the planner executes.
    let mut session = RetrievalSession::new(
        "personal",
        RetrievalBudget::default(),
        CancellationToken::new(),
    );
    let search_out = session
        .execute_op(
            &db,
            &RetrievalOp::Search {
                query: "SQLite".into(),
                sources: None,
                limit: Some(10),
            },
        )
        .unwrap();
    let handles = match search_out {
        OpOutcome::Hits { handles, .. } => handles,
        _ => panic!("expected hits"),
    };
    let mem_handle = handles
        .iter()
        .find(|h| session.handle_ref(h).unwrap().kind == EvidenceKind::Memory)
        .unwrap()
        .clone();
    let turn_handle = handles
        .iter()
        .find(|h| session.handle_ref(h).unwrap().kind == EvidenceKind::Turn)
        .unwrap()
        .clone();

    assert!(session
        .execute_op(
            &db,
            &RetrievalOp::Read {
                handle: mem_handle.clone()
            }
        )
        .is_ok());
    assert!(session
        .execute_op(
            &db,
            &RetrievalOp::Follow {
                handle: mem_handle.clone(),
                limit: Some(5)
            }
        )
        .is_ok());
    let timeline = session
        .execute_op(
            &db,
            &RetrievalOp::Timeline {
                handle: mem_handle,
                limit: Some(10),
            },
        )
        .unwrap();
    match timeline {
        OpOutcome::Timeline { entries } => assert!(!entries.is_empty()),
        _ => panic!("expected timeline"),
    }

    let expanded = session
        .execute_op(
            &db,
            &RetrievalOp::ExpandTurn {
                handle: turn_handle,
                radius: 2,
            },
        )
        .unwrap();
    match expanded {
        OpOutcome::TurnWindow { spans, .. } => {
            let texts: Vec<&str> = spans.iter().map(|s| s.excerpt.as_str()).collect();
            assert!(texts.iter().any(|t| t.contains("Before")));
            assert!(texts.iter().any(|t| t.contains("After")));
            assert!(!texts
                .iter()
                .any(|t| t.contains("SECRET_NO_RECORD_NEIGHBOR")));
        }
        _ => panic!("expected turn window"),
    }
    assert!(!session.ledger.found.is_empty());
    assert!(!session.ledger.read.is_empty());
    assert_eq!(session.hops_used, 1);

    // Also verify the async planner loop runs cleanly when query has complex marker.
    seed_turn(
        &db,
        1,
        "personal",
        5,
        "为什么选择 SQLite 而不是 Postgres？",
        false,
    );
    let complex_report = run_bounded_retrieval(
        &db,
        "personal",
        "为什么选择 SQLite",
        RetrievalBudget::default(),
        CancellationToken::new(),
        Some(&planner),
    )
    .await;
    assert!(complex_report.planner_calls >= 1);
    assert!(!complex_report.planner_fallback);
}

#[tokio::test]
async fn second_plan_uses_read_window_relations_and_timeline_with_a_cumulative_budget() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = open(dir.path()).unwrap();
    let body = format!("History of Atlas {} final rationale", "a".repeat(330));
    seed_turn(&db, 1, "personal", 1, "context from adjacent turn", false);
    seed_turn(&db, 1, "personal", 2, &body, false);
    seed_turn(&db, 1, "personal", 3, "hidden neighbor", true);
    execute(&mut db, &json!({
        "action":"store", "scope_id":"personal","op_id":"snapshot-test",
        "kind":"decision","title":"History of Atlas","body":body,
        "origin":{"kind":"turn","native_key":"1:2","revision":sha256_hex(&body),"locator":{"role":"user"}}
    })).unwrap();

    let make_planner = || CountingPlanner {
        calls: Arc::new(AtomicUsize::new(0)),
        fail: false,
        snapshots: Default::default(),
    };
    let planner = make_planner();
    let report = run_bounded_retrieval(
        &db,
        "personal",
        "History of Atlas",
        RetrievalBudget::default(),
        CancellationToken::new(),
        Some(&planner),
    )
    .await;
    assert_eq!(report.stop_reason, StopReason::SufficientEvidence);
    assert_eq!(report.planner_calls, 2);
    {
        let snapshots = planner.snapshots.lock().unwrap();
        let (first, second) = (&snapshots[0], &snapshots[1]);
        assert!(first.observations.is_empty());
        assert!(!first
            .evidence
            .iter()
            .any(|e| e.excerpt.contains("final rationale")));
        assert!(second.remaining_bytes < first.remaining_bytes);
        let payload = |snap: &PlannerSnapshot| {
            serde_json::to_vec(&(&snap.handles, &snap.evidence, &snap.observations))
                .unwrap()
                .len()
        };
        assert_eq!(report.planner_bytes, payload(first) + payload(second));
        assert_eq!(second.remaining_bytes + report.planner_bytes, 8192);
        let mem = second
            .evidence
            .iter()
            .find(|e| e.kind == EvidenceKind::Memory)
            .unwrap();
        assert_eq!(mem.excerpt, body);
        assert_eq!(
            second
                .evidence
                .iter()
                .filter(|e| e.handle == mem.handle)
                .count(),
            1
        );
        assert!(!second
            .evidence
            .iter()
            .any(|e| e.excerpt.contains("hidden neighbor")));
        let obs = &second.observations;
        assert!(obs
            .iter()
            .any(|o| matches!(o, PlannerObservation::Read { handle } if handle == &mem.handle)));
        assert!(obs.iter().any(|o| matches!(o,
            PlannerObservation::Timeline { handle, entries }
                if handle == &mem.handle && !entries.is_empty()
        )));
        let turn = second
            .evidence
            .iter()
            .find(|e| e.kind == EvidenceKind::Turn && e.excerpt.starts_with("History"))
            .unwrap();
        assert!(obs.iter().any(|o| matches!(o,
            PlannerObservation::Relations { from, targets }
                if from == &mem.handle && targets.iter().any(|(h, _)| h == &turn.handle)
        )));
        let adjacent = second
            .evidence
            .iter()
            .find(|e| e.excerpt == "context from adjacent turn")
            .unwrap();
        assert!(obs.iter().any(|o| matches!(o,
            PlannerObservation::TurnWindow { center, handles }
                if center == &turn.handle && handles.contains(&adjacent.handle)
        )));
    }
    let budget = RetrievalBudget {
        max_planner_bytes: report.planner_bytes - 1,
        ..Default::default()
    };
    let limited = make_planner();
    let capped = run_bounded_retrieval(
        &db,
        "personal",
        "History of Atlas",
        budget,
        CancellationToken::new(),
        Some(&limited),
    )
    .await;
    assert_eq!(capped.stop_reason, StopReason::BudgetExceeded);
    assert_eq!(limited.calls.load(Ordering::SeqCst), 1);
    assert!(capped.planner_bytes <= budget.max_planner_bytes);
}

#[test]
fn duplicate_op_no_progress_revocation_and_cancel_stop_cleanly() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = open(dir.path()).unwrap();
    let q = "We chose SQLite for local storage.";
    seed_turn(&db, 1, "personal", 1, q, false);
    let stored = execute(
        &mut db,
        &json!({
            "action": "store",
            "scope_id": "personal",
            "op_id": "mem-1",
            "kind": "decision",
            "title": "Storage",
            "body": "We chose SQLite for local storage",
            "origin": {
                "kind": "turn",
                "native_key": "1:1",
                "revision": sha256_hex(q),
                "locator": {"role": "user"}
            }
        }),
    )
    .unwrap();
    let mem_id = stored["memory_id"].as_str().unwrap().to_owned();

    // 1. Duplicate normalized op stops immediately.
    let mut s1 = RetrievalSession::new(
        "personal",
        RetrievalBudget::default(),
        CancellationToken::new(),
    );
    let op = RetrievalOp::Search {
        query: "SQLite".into(),
        sources: None,
        limit: Some(5),
    };
    assert!(s1.execute_op(&db, &op).is_ok());
    assert_eq!(
        s1.execute_op(
            &db,
            &RetrievalOp::Search {
                query: "  sqlite ".into(),
                sources: None,
                limit: Some(5),
            }
        )
        .unwrap_err(),
        StopReason::DuplicateOp
    );

    // 2. Two consecutive no-progress searches stop with NoProgress.
    let mut s2 = RetrievalSession::new(
        "personal",
        RetrievalBudget::default(),
        CancellationToken::new(),
    );
    assert!(s2
        .execute_op(
            &db,
            &RetrievalOp::Search {
                query: "nonexistent_term_one".into(),
                sources: None,
                limit: Some(5),
            }
        )
        .is_ok());
    assert_eq!(
        s2.execute_op(
            &db,
            &RetrievalOp::Search {
                query: "nonexistent_term_two".into(),
                sources: None,
                limit: Some(5),
            }
        )
        .unwrap_err(),
        StopReason::NoProgress
    );

    // Changing only the limit cannot make the same timeline count as progress.
    let mut timeline = RetrievalSession::new(
        "personal",
        RetrievalBudget::default(),
        CancellationToken::new(),
    );
    let OpOutcome::Hits { handles, .. } = timeline.execute_op(&db, &op).unwrap() else {
        panic!("expected search hits")
    };
    let handle = handles
        .into_iter()
        .find(|h| timeline.handle_ref(h).unwrap().kind == EvidenceKind::Memory)
        .unwrap();
    let history = |limit| RetrievalOp::Timeline {
        handle: handle.clone(),
        limit: Some(limit),
    };
    timeline.execute_op(&db, &history(10)).unwrap();
    timeline.execute_op(&db, &history(11)).unwrap();
    assert_eq!(
        timeline.execute_op(&db, &history(12)).unwrap_err(),
        StopReason::NoProgress
    );

    // 3. Forgotten memory invalidates previously issued handle synchronously.
    let mut s3 = RetrievalSession::new(
        "personal",
        RetrievalBudget::default(),
        CancellationToken::new(),
    );
    let out = s3
        .execute_op(
            &db,
            &RetrievalOp::Search {
                query: "SQLite".into(),
                sources: Some(vec![EvidenceKind::Memory]),
                limit: Some(5),
            },
        )
        .unwrap();
    let mem_handle = match out {
        OpOutcome::Hits { handles, .. } => handles[0].clone(),
        _ => panic!("expected memory hit"),
    };
    execute(
        &mut db,
        &json!({
            "action": "forget",
            "scope_id": "personal",
            "op_id": "forget-mem-1",
            "memory_id": mem_id,
            "expected_version": 1
        }),
    )
    .unwrap();
    assert_eq!(
        s3.execute_op(&db, &RetrievalOp::Read { handle: mem_handle })
            .unwrap_err(),
        StopReason::Revoked
    );
    // Forged handle is rejected fail-closed.
    assert_eq!(
        s3.execute_op(
            &db,
            &RetrievalOp::Read {
                handle: "h999".into()
            }
        )
        .unwrap_err(),
        StopReason::Revoked
    );

    // 4. Cancellation stops immediately.
    let cancel = CancellationToken::new();
    cancel.cancel();
    let mut s4 = RetrievalSession::new("personal", RetrievalBudget::default(), cancel);
    assert_eq!(
        s4.execute_op(
            &db,
            &RetrievalOp::Search {
                query: "SQLite".into(),
                sources: None,
                limit: Some(5),
            }
        )
        .unwrap_err(),
        StopReason::Cancelled
    );
}

#[tokio::test]
async fn planner_error_falls_back_to_step1_and_cloud_planning_requires_configured_destination() {
    let dir = tempfile::tempdir().unwrap();
    let db = open(dir.path()).unwrap();
    seed_turn(&db, 1, "personal", 1, "为什么选择 SQLite 本地存储？", false);
    seed_turn(&db, 1, "personal", 2, "Hidden noRecord SQLite turn", true);

    // Rebuild turn index and confirm noRecord is excluded.
    let indexed = rebuild_turn_index(&db).unwrap();
    assert_eq!(indexed, 1);

    let calls = Arc::new(AtomicUsize::new(0));
    let failing = CountingPlanner {
        calls,
        fail: true,
        snapshots: Default::default(),
    };
    let report = run_bounded_retrieval(
        &db,
        "personal",
        "为什么选择 SQLite",
        RetrievalBudget::default(),
        CancellationToken::new(),
        Some(&failing),
    )
    .await;

    assert!(report.planner_fallback);
    assert_eq!(report.stop_reason, StopReason::PlannerFallback);
    assert_eq!(report.hits.len(), 1);

    let mut approval = RunApproval::capture(&db, "personal".into()).unwrap();
    let cloud_plan = OutboundModelRequest {
        kind: ModelCallKind::RetrievalPlanning,
        destination: "https://api.openai.com".into(),
        is_local: false,
        messages: vec![],
        active_sources: vec![],
    };
    assert_eq!(
        approval.authorize_model_call(&db, &cloud_plan),
        GateDecision::Deny {
            reason: "unconfiguredModel"
        }
    );
    approval.bind_model(cloud_plan.destination.clone());
    assert_eq!(
        approval.authorize_model_call(&db, &cloud_plan),
        GateDecision::Allow
    );
    let local_plan = OutboundModelRequest {
        kind: ModelCallKind::RetrievalPlanning,
        destination: "http://127.0.0.1:11434".into(),
        is_local: true,
        messages: vec![],
        active_sources: vec![],
    };
    assert_eq!(
        approval.authorize_model_call(&db, &local_plan),
        GateDecision::Allow
    );
}
