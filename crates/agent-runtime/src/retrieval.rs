//! Bounded read-only autonomous retrieval session (v4 Phase 2).
//!
//! Exposes strictly 6 host-validated read-only operations using per-run short handles
//! bound to `(scope_id, version)` with zero write capability, explicit evidence ledger,
//! trial budgets, stop conditions, and deterministic Step-1 fallback.
use crate::BoxFuture;
use agent_core::memory::evidence::{
    self, EntityCandidate, EvidenceHit, EvidenceKind, EvidenceQuery, EvidenceSourceRef,
    EvidenceSpan, RelationStep, TimelineEntry,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

/// Trial budgets proposed in `docs/en/MEMORY_ARCHITECTURE.md` (Section 2, L4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetrievalBudget {
    pub max_plans: usize,
    pub max_reads: usize,
    pub max_hops: usize,
    pub max_planner_bytes: usize,
    pub max_active_ms: u64,
}

impl Default for RetrievalBudget {
    fn default() -> Self {
        Self {
            max_plans: 2,
            max_reads: 6,
            max_hops: 2,
            max_planner_bytes: 8 * 1024,
            max_active_ms: 8_000,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
    SimpleQuerySkipped,
    SufficientEvidence,
    NoProgress,
    DuplicateOp,
    AmbiguousEntity,
    BudgetExceeded,
    Timeout,
    Revoked,
    Cancelled,
    PlannerFallback,
}

/// The 6 narrow, host-validated read-only retrieval operations.
/// Never accepts SQL, arbitrary file paths, or raw cross-scope IDs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum RetrievalOp {
    Search {
        query: String,
        #[serde(default)]
        sources: Option<Vec<EvidenceKind>>,
        #[serde(default)]
        limit: Option<usize>,
    },
    Read {
        handle: String,
    },
    ExpandTurn {
        handle: String,
        #[serde(default = "default_radius")]
        radius: usize,
    },
    ResolveEntity {
        surface: String,
        #[serde(default)]
        limit: Option<usize>,
    },
    Follow {
        handle: String,
        #[serde(default)]
        limit: Option<usize>,
    },
    Timeline {
        handle: String,
        #[serde(default)]
        limit: Option<usize>,
    },
}

fn default_radius() -> usize {
    1
}

impl RetrievalOp {
    /// Canonical key used to detect duplicate normalized operations on the same snapshot.
    pub fn canonical_key(&self) -> String {
        match self {
            Self::Search {
                query,
                sources,
                limit,
            } => format!(
                "search:{}:{:?}:{:?}",
                query.trim().to_lowercase(),
                sources,
                limit
            ),
            Self::Read { handle } => format!("read:{}", handle.trim()),
            Self::ExpandTurn { handle, radius } => {
                format!("expand_turn:{}:{}", handle.trim(), (*radius).min(3))
            }
            Self::ResolveEntity { surface, limit } => {
                format!("resolve_entity:{}:{:?}", surface.trim().to_lowercase(), limit)
            }
            Self::Follow { handle, limit } => format!("follow:{}:{:?}", handle.trim(), limit),
            Self::Timeline { handle, limit } => format!("timeline:{}:{:?}", handle.trim(), limit),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OpOutcome {
    Hits {
        handles: Vec<String>,
        hits: Vec<EvidenceHit>,
    },
    Span {
        handle: String,
        span: EvidenceSpan,
    },
    TurnWindow {
        handles: Vec<String>,
        spans: Vec<EvidenceSpan>,
    },
    Entities {
        candidates: Vec<(String, EntityCandidate)>,
    },
    Relations {
        steps: Vec<(String, RelationStep)>,
    },
    Timeline {
        entries: Vec<TimelineEntry>,
    },
}

/// Epistemic ledger separating what was found, read, authorized, sent, and cited.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct EvidenceLedger {
    pub found: Vec<EvidenceSourceRef>,
    pub read: Vec<EvidenceSourceRef>,
    pub authorized: Vec<EvidenceSourceRef>,
    pub sent: Vec<EvidenceSourceRef>,
    pub cited: Vec<EvidenceSourceRef>,
}

impl EvidenceLedger {
    fn push_unique(list: &mut Vec<EvidenceSourceRef>, src: &EvidenceSourceRef) -> bool {
        if list.contains(src) {
            return false;
        }
        list.push(src.clone());
        true
    }

    pub fn record_found(&mut self, src: &EvidenceSourceRef) -> bool {
        Self::push_unique(&mut self.found, src)
    }

    pub fn record_read(&mut self, src: &EvidenceSourceRef) -> bool {
        Self::push_unique(&mut self.read, src)
    }

    pub fn record_authorized(&mut self, src: &EvidenceSourceRef) -> bool {
        Self::push_unique(&mut self.authorized, src)
    }

    pub fn record_sent(&mut self, src: &EvidenceSourceRef) -> bool {
        Self::push_unique(&mut self.sent, src)
    }

    pub fn record_cited(&mut self, src: &EvidenceSourceRef) -> bool {
        Self::push_unique(&mut self.cited, src)
    }
}

#[derive(Debug, Clone)]
pub enum PlannerDecision {
    Execute(Vec<RetrievalOp>),
    Stop,
}

#[derive(Debug, Clone)]
pub struct PlannerSnapshot {
    pub query: String,
    pub scope_id: String,
    pub handles: Vec<(String, EvidenceSourceRef)>,
    pub excerpts: Vec<(String, String)>,
    pub remaining_reads: usize,
    pub remaining_hops: usize,
}

/// Optional bounded local planner. Cloud planning is not enabled in Phase 2.
pub trait RetrievalPlanner: Send + Sync {
    fn plan<'a>(
        &'a self,
        snapshot: &'a PlannerSnapshot,
        cancel: CancellationToken,
    ) -> BoxFuture<'a, Result<PlannerDecision, String>>;
}

#[derive(Debug, Clone)]
pub struct RetrievalReport {
    pub scope_id: String,
    pub stop_reason: StopReason,
    pub ledger: EvidenceLedger,
    pub hits: Vec<EvidenceHit>,
    pub spans: Vec<EvidenceSpan>,
    pub timelines: Vec<TimelineEntry>,
    pub planner_calls: usize,
    pub read_ops: usize,
    pub hops_used: usize,
    pub planner_bytes: usize,
    pub planner_fallback: bool,
}

/// Heuristic to skip multi-step planning for short, direct questions.
pub fn is_simple_query(query: &str) -> bool {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return true;
    }
    let complex_markers = [
        "为什么",
        "为何",
        "之前",
        "昨天",
        "上次",
        "历史",
        "冲突",
        "对比",
        "区别",
        "未决",
        "还有哪些",
        "演变",
        "改期",
        "why",
        "compare",
        "history",
        "timeline",
        "conflict",
        "unresolved",
        "yesterday",
        "previous",
        "earlier",
    ];
    let lower = trimmed.to_lowercase();
    if complex_markers.iter().any(|m| lower.contains(m)) {
        return false;
    }
    trimmed.chars().count() <= 24 && !trimmed.contains('？') && !trimmed.contains('?')
}

/// Active timer that can be paused while waiting for user approval.
struct ActiveTimer {
    accumulated: Duration,
    started_at: Option<Instant>,
}

impl ActiveTimer {
    fn start() -> Self {
        Self {
            accumulated: Duration::ZERO,
            started_at: Some(Instant::now()),
        }
    }

    fn pause(&mut self) {
        if let Some(start) = self.started_at.take() {
            self.accumulated += start.elapsed();
        }
    }

    fn resume(&mut self) {
        if self.started_at.is_none() {
            self.started_at = Some(Instant::now());
        }
    }

    fn elapsed_ms(&self) -> u64 {
        let live = self
            .started_at
            .map(|s| s.elapsed())
            .unwrap_or(Duration::ZERO);
        (self.accumulated + live).as_millis() as u64
    }
}

/// Host-owned bounded read-only retrieval session for a single user turn.
pub struct RetrievalSession {
    scope_id: String,
    budget: RetrievalBudget,
    cancel: CancellationToken,
    timer: ActiveTimer,
    next_handle: usize,
    handles: HashMap<String, EvidenceSourceRef>,
    rev_handles: HashMap<EvidenceSourceRef, String>,
    seen_ops: HashSet<String>,
    pub ledger: EvidenceLedger,
    pub hits: Vec<EvidenceHit>,
    pub spans: Vec<EvidenceSpan>,
    pub timelines: Vec<TimelineEntry>,
    pub read_ops: usize,
    pub hops_used: usize,
    pub planner_bytes: usize,
    no_progress_streak: usize,
}

impl RetrievalSession {
    pub fn new(scope_id: impl Into<String>, budget: RetrievalBudget, cancel: CancellationToken) -> Self {
        Self {
            scope_id: scope_id.into(),
            budget,
            cancel,
            timer: ActiveTimer::start(),
            next_handle: 1,
            handles: HashMap::new(),
            rev_handles: HashMap::new(),
            seen_ops: HashSet::new(),
            ledger: EvidenceLedger::default(),
            hits: Vec::new(),
            spans: Vec::new(),
            timelines: Vec::new(),
            read_ops: 0,
            hops_used: 0,
            planner_bytes: 0,
            no_progress_streak: 0,
        }
    }

    pub fn pause_timer(&mut self) {
        self.timer.pause();
    }

    pub fn resume_timer(&mut self) {
        self.timer.resume();
    }

    pub fn handle_ref(&self, handle: &str) -> Option<&EvidenceSourceRef> {
        self.handles.get(handle)
    }

    fn issue_handle(&mut self, src: EvidenceSourceRef) -> String {
        if let Some(existing) = self.rev_handles.get(&src) {
            return existing.clone();
        }
        let id = format!("h{}", self.next_handle);
        self.next_handle += 1;
        self.rev_handles.insert(src.clone(), id.clone());
        self.handles.insert(id.clone(), src);
        id
    }

    fn check_guards(&self) -> Result<(), StopReason> {
        if self.cancel.is_cancelled() {
            return Err(StopReason::Cancelled);
        }
        if self.timer.elapsed_ms() >= self.budget.max_active_ms {
            return Err(StopReason::Timeout);
        }
        if self.read_ops >= self.budget.max_reads
            || self.planner_bytes >= self.budget.max_planner_bytes
        {
            return Err(StopReason::BudgetExceeded);
        }
        Ok(())
    }

    fn account_excerpt_bytes(&mut self, text: &str) -> Result<(), StopReason> {
        self.planner_bytes = self.planner_bytes.saturating_add(text.len());
        if self.planner_bytes > self.budget.max_planner_bytes {
            return Err(StopReason::BudgetExceeded);
        }
        Ok(())
    }

    /// Executes one host-validated read-only operation against `db`.
    pub fn execute_op(&mut self, db: &Connection, op: &RetrievalOp) -> Result<OpOutcome, StopReason> {
        self.check_guards()?;
        let key = op.canonical_key();
        if !self.seen_ops.insert(key) {
            return Err(StopReason::DuplicateOp);
        }
        self.read_ops += 1;

        let mut added_evidence = false;
        let outcome = match op {
            RetrievalOp::Search {
                query,
                sources,
                limit,
            } => {
                let res = evidence::lookup(
                    db,
                    &EvidenceQuery {
                        scope_id: self.scope_id.clone(),
                        query: query.clone(),
                        sources: sources.clone(),
                        limit: *limit,
                        max_bytes: None,
                        include_personal_preferences: self.scope_id != "personal",
                    },
                )
                .map_err(|_| StopReason::BudgetExceeded)?;

                let mut handles = Vec::with_capacity(res.hits.len());
                for hit in &res.hits {
                    let h = self.issue_handle(hit.span.source_ref.clone());
                    handles.push(h);
                    added_evidence |= self.ledger.record_found(&hit.span.source_ref);
                    if hit.outbound_allowed {
                        self.ledger.record_authorized(&hit.span.source_ref);
                    }
                    self.account_excerpt_bytes(&hit.span.excerpt)?;
                    if let Some(turn_ctx) = &hit.supporting_turn {
                        self.issue_handle(turn_ctx.source_ref.clone());
                        added_evidence |= self.ledger.record_found(&turn_ctx.source_ref);
                    }
                    if !self.hits.contains(hit) {
                        self.hits.push(hit.clone());
                    }
                }
                OpOutcome::Hits {
                    handles,
                    hits: res.hits,
                }
            }
            RetrievalOp::Read { handle } => {
                let src = self
                    .handles
                    .get(handle)
                    .cloned()
                    .ok_or(StopReason::Revoked)?;
                let span = evidence::read_evidence_span(db, &self.scope_id, &src)
                    .map_err(|_| StopReason::Revoked)?
                    .ok_or(StopReason::Revoked)?;
                added_evidence |= self.ledger.record_read(&span.source_ref);
                self.account_excerpt_bytes(&span.excerpt)?;
                if !self.spans.contains(&span) {
                    self.spans.push(span.clone());
                }
                OpOutcome::Span {
                    handle: handle.clone(),
                    span,
                }
            }
            RetrievalOp::ExpandTurn { handle, radius } => {
                let src = self
                    .handles
                    .get(handle)
                    .cloned()
                    .ok_or(StopReason::Revoked)?;
                if src.kind != EvidenceKind::Turn {
                    return Err(StopReason::Revoked);
                }
                if !evidence::verify_source_ref(db, &self.scope_id, &src)
                    .map_err(|_| StopReason::Revoked)?
                {
                    return Err(StopReason::Revoked);
                }
                let (a, b) = src.native_key.split_once(':').ok_or(StopReason::Revoked)?;
                let (Ok(chat), Ok(step)) = (a.parse::<i64>(), b.parse::<i64>()) else {
                    return Err(StopReason::Revoked);
                };
                let spans = evidence::expand_turn_window(db, &self.scope_id, chat, step, *radius)
                    .map_err(|_| StopReason::Revoked)?;
                let mut handles = Vec::with_capacity(spans.len());
                for span in &spans {
                    let h = self.issue_handle(span.source_ref.clone());
                    handles.push(h);
                    added_evidence |= self.ledger.record_read(&span.source_ref);
                    self.account_excerpt_bytes(&span.excerpt)?;
                    if !self.spans.contains(span) {
                        self.spans.push(span.clone());
                    }
                }
                OpOutcome::TurnWindow { handles, spans }
            }
            RetrievalOp::ResolveEntity { surface, limit } => {
                let candidates = evidence::resolve_entity_candidates(
                    db,
                    &self.scope_id,
                    surface,
                    limit.unwrap_or(5),
                )
                .map_err(|_| StopReason::BudgetExceeded)?;
                let mut pairs = Vec::with_capacity(candidates.len());
                let mut distinct_labels = HashSet::new();
                for cand in candidates {
                    distinct_labels.insert(cand.label.to_lowercase());
                    let h = self.issue_handle(cand.source_ref.clone());
                    added_evidence |= self.ledger.record_found(&cand.source_ref);
                    pairs.push((h, cand));
                }
                if distinct_labels.len() > 1 {
                    return Err(StopReason::AmbiguousEntity);
                }
                OpOutcome::Entities { candidates: pairs }
            }
            RetrievalOp::Follow { handle, limit } => {
                if self.hops_used >= self.budget.max_hops {
                    return Err(StopReason::BudgetExceeded);
                }
                let src = self
                    .handles
                    .get(handle)
                    .cloned()
                    .ok_or(StopReason::Revoked)?;
                if !evidence::verify_source_ref(db, &self.scope_id, &src)
                    .map_err(|_| StopReason::Revoked)?
                {
                    return Err(StopReason::Revoked);
                }
                self.hops_used += 1;
                let steps =
                    evidence::follow_relations(db, &self.scope_id, &src, limit.unwrap_or(5))
                        .map_err(|_| StopReason::Revoked)?;
                let mut pairs = Vec::with_capacity(steps.len());
                for step in steps {
                    let h = self.issue_handle(step.target.source_ref.clone());
                    added_evidence |= self.ledger.record_read(&step.target.source_ref);
                    self.account_excerpt_bytes(&step.target.excerpt)?;
                    if !self.spans.contains(&step.target) {
                        self.spans.push(step.target.clone());
                    }
                    pairs.push((h, step));
                }
                OpOutcome::Relations { steps: pairs }
            }
            RetrievalOp::Timeline { handle, limit } => {
                let src = self
                    .handles
                    .get(handle)
                    .cloned()
                    .ok_or(StopReason::Revoked)?;
                if src.kind != EvidenceKind::Memory {
                    return Err(StopReason::Revoked);
                }
                if !evidence::verify_source_ref(db, &self.scope_id, &src)
                    .map_err(|_| StopReason::Revoked)?
                {
                    return Err(StopReason::Revoked);
                }
                let entries = evidence::memory_timeline(
                    db,
                    &src.scope_id,
                    &src.native_key,
                    limit.unwrap_or(20),
                )
                .map_err(|_| StopReason::Revoked)?;
                if !entries.is_empty() {
                    added_evidence = true;
                    for entry in &entries {
                        if !self.timelines.contains(entry) {
                            self.timelines.push(entry.clone());
                        }
                    }
                }
                OpOutcome::Timeline { entries }
            }
        };

        if added_evidence {
            self.no_progress_streak = 0;
        } else {
            self.no_progress_streak += 1;
            if self.no_progress_streak >= 2 {
                return Err(StopReason::NoProgress);
            }
        }
        Ok(outcome)
    }

    fn planner_snapshot(&self, query: &str) -> PlannerSnapshot {
        let mut handles: Vec<(String, EvidenceSourceRef)> = self
            .handles
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        handles.sort_by(|a, b| a.0.cmp(&b.0));
        let excerpts = self
            .hits
            .iter()
            .filter_map(|h| {
                self.rev_handles
                    .get(&h.span.source_ref)
                    .map(|id| (id.clone(), h.span.excerpt.clone()))
            })
            .collect();
        PlannerSnapshot {
            query: query.to_owned(),
            scope_id: self.scope_id.clone(),
            handles,
            excerpts,
            remaining_reads: self.budget.max_reads.saturating_sub(self.read_ops),
            remaining_hops: self.budget.max_hops.saturating_sub(self.hops_used),
        }
    }

    fn into_report(
        self,
        stop_reason: StopReason,
        planner_calls: usize,
        planner_fallback: bool,
    ) -> RetrievalReport {
        RetrievalReport {
            scope_id: self.scope_id,
            stop_reason,
            ledger: self.ledger,
            hits: self.hits,
            spans: self.spans,
            timelines: self.timelines,
            planner_calls,
            read_ops: self.read_ops,
            hops_used: self.hops_used,
            planner_bytes: self.planner_bytes,
            planner_fallback,
        }
    }
}

/// Runs the two-step bounded retrieval flow:
/// - Step 1: Deterministic multi-source local lookup (zero planner calls).
/// - Step 2: Optional bounded local planner; falls back cleanly to Step 1 on error/timeout.
pub async fn run_bounded_retrieval(
    db: &Connection,
    scope_id: &str,
    query: &str,
    budget: RetrievalBudget,
    cancel: CancellationToken,
    planner: Option<&dyn RetrievalPlanner>,
) -> RetrievalReport {
    let mut session = RetrievalSession::new(scope_id, budget, cancel.clone());

    // Step 1: Deterministic local multi-source lookup.
    let step1_op = RetrievalOp::Search {
        query: query.to_owned(),
        sources: None,
        limit: Some(10),
    };
    if let Err(reason) = session.execute_op(db, &step1_op) {
        return session.into_report(reason, 0, false);
    }

    let Some(planner) = planner else {
        let reason = if is_simple_query(query) {
            StopReason::SimpleQuerySkipped
        } else {
            StopReason::SufficientEvidence
        };
        return session.into_report(reason, 0, false);
    };

    if is_simple_query(query) {
        return session.into_report(StopReason::SimpleQuerySkipped, 0, false);
    }

    // Step 2: Bounded optional local planner loop.
    let mut planner_calls = 0usize;
    let mut planner_fallback = false;
    let mut stop_reason = StopReason::SufficientEvidence;

    while planner_calls < budget.max_plans {
        if let Err(reason) = session.check_guards() {
            stop_reason = reason;
            break;
        }
        planner_calls += 1;
        let snapshot = session.planner_snapshot(query);
        let remaining_ms = budget
            .max_active_ms
            .saturating_sub(session.timer.elapsed_ms());
        if remaining_ms == 0 {
            stop_reason = StopReason::Timeout;
            break;
        }
        let plan_result = tokio::time::timeout(
            Duration::from_millis(remaining_ms),
            planner.plan(&snapshot, cancel.clone()),
        )
        .await;

        let decision = match plan_result {
            Ok(Ok(d)) => d,
            Ok(Err(_)) => {
                // Planner error falls back cleanly to Step 1 deterministic results.
                planner_fallback = true;
                stop_reason = StopReason::PlannerFallback;
                break;
            }
            Err(_) => {
                planner_fallback = true;
                stop_reason = StopReason::Timeout;
                break;
            }
        };

        match decision {
            PlannerDecision::Stop => {
                stop_reason = StopReason::SufficientEvidence;
                break;
            }
            PlannerDecision::Execute(ops) => {
                if ops.is_empty() {
                    stop_reason = StopReason::SufficientEvidence;
                    break;
                }
                let mut stopped = false;
                for op in ops {
                    if let Err(reason) = session.execute_op(db, &op) {
                        stop_reason = reason;
                        stopped = true;
                        break;
                    }
                }
                if stopped {
                    break;
                }
            }
        }
    }

    if planner_calls >= budget.max_plans && stop_reason == StopReason::SufficientEvidence {
        stop_reason = StopReason::BudgetExceeded;
    }

    session.into_report(stop_reason, planner_calls, planner_fallback)
}
