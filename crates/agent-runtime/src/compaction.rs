//! Token-budget compaction middleware with tool-pair safe cut points and provenance persistence.
use crate::error::RuntimeError;
use crate::middleware::{ModelMiddleware, OverflowAction, RunContext};
use crate::provider::ModelProvider;
use crate::security::SecurityGate;
use crate::BoxFuture;
use agent_core::context::gate::{
    ContentOrigin, GateDecision, ModelCallKind, OutboundModelRequest, SourceRef, TaggedMessage,
};
use agent_core::memory::compaction::{record_summary, NewSummary, SourceKind, SummarySource};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

static SUMMARY_COUNTER: AtomicU64 = AtomicU64::new(1);

pub fn estimate_tokens(text: &str) -> usize {
    text.len().div_ceil(4)
}

pub fn estimate_request_tokens(req: &OutboundModelRequest) -> usize {
    req.messages.iter().map(|m| estimate_tokens(&m.content)).sum()
}

#[derive(Debug, Clone, Copy)]
pub struct CompactionPolicy {
    pub context_window: usize,
    pub trigger_ratio: f32,
    pub keep_recent_tokens: usize,
}

impl Default for CompactionPolicy {
    fn default() -> Self {
        Self {
            context_window: 128_000,
            trigger_ratio: 0.80,
            keep_recent_tokens: 20_000,
        }
    }
}

impl CompactionPolicy {
    pub fn trigger_tokens(&self) -> usize {
        ((self.context_window as f32) * self.trigger_ratio) as usize
    }
}

/// Finds a cut index `i` such that `messages[i..]` retains roughly `keep_recent_tokens`
/// without splitting a `ContentOrigin::Tool` message away from its preceding message.
pub fn find_cut_point(messages: &[TaggedMessage], keep_recent_tokens: usize) -> Option<usize> {
    if messages.len() <= 1 {
        return None;
    }
    let mut kept = 0usize;
    let mut cut = messages.len();
    for (idx, msg) in messages.iter().enumerate().rev() {
        let tokens = estimate_tokens(&msg.content);
        if cut < messages.len() && kept + tokens > keep_recent_tokens {
            break;
        }
        kept += tokens;
        cut = idx;
    }
    while cut > 0 && messages[cut].origin == ContentOrigin::Tool {
        cut -= 1;
    }
    if cut == 0 || cut >= messages.len() {
        None
    } else {
        Some(cut)
    }
}

pub struct CompactionMiddleware {
    policy: CompactionPolicy,
    summarizer: Arc<dyn ModelProvider>,
    gate: Arc<dyn SecurityGate>,
    model_name: String,
    summary_is_local: bool,
    summary_destination: String,
}

impl CompactionMiddleware {
    pub fn new(
        policy: CompactionPolicy,
        summarizer: Arc<dyn ModelProvider>,
        gate: Arc<dyn SecurityGate>,
        model_name: impl Into<String>,
        summary_is_local: bool,
    ) -> Self {
        let summary_destination = if summary_is_local {
            "http://127.0.0.1:11434".into()
        } else {
            "cloud-summarizer".into()
        };
        Self {
            policy,
            summarizer,
            gate,
            model_name: model_name.into(),
            summary_is_local,
            summary_destination,
        }
    }

    pub async fn compact(
        &self,
        ctx: &mut RunContext,
        req: &mut OutboundModelRequest,
    ) -> Result<bool, RuntimeError> {
        if ctx.cancel.is_cancelled() {
            return Err(RuntimeError::Cancelled);
        }
        let Some(cut) = find_cut_point(&req.messages, self.policy.keep_recent_tokens) else {
            return Ok(false);
        };
        let head = &req.messages[..cut];
        let mut head_sources = Vec::new();
        let mut seen = HashSet::new();
        for msg in head {
            for src in &msg.sources {
                if seen.insert(src.clone()) {
                    head_sources.push(src.clone());
                }
            }
        }
        let summary_req = OutboundModelRequest {
            kind: ModelCallKind::CompactionSummary,
            destination: if self.summary_is_local {
                self.summary_destination.clone()
            } else {
                req.destination.clone()
            },
            is_local: self.summary_is_local,
            messages: head.to_vec(),
            active_sources: head_sources.clone(),
        };
        match self.gate.authorize_model_call(ctx, &summary_req).await? {
            GateDecision::Allow => {}
            GateDecision::RequireUserApproval { added_sources } => {
                return Err(RuntimeError::ApprovalRequired { added_sources });
            }
            GateDecision::Deny { reason } => {
                return Err(RuntimeError::Denied(reason));
            }
        }
        let summary_resp = self
            .summarizer
            .complete(&summary_req, ctx.cancel.clone())
            .await?;
        if ctx.cancel.is_cancelled() {
            return Err(RuntimeError::Cancelled);
        }
        let summary_id = next_summary_id();
        let (parent_summary_id, db_sources, start_step, end_step) = extract_provenance(&head_sources);
        let token_estimate = estimate_tokens(&summary_resp.text) as i64;
        let record = NewSummary {
            id: summary_id.clone(),
            chat: ctx.chat,
            scope_id: ctx.scope_id.clone(),
            start_step,
            end_step,
            parent_summary_id,
            body: summary_resp.text.clone(),
            token_estimate,
            model: self.model_name.clone(),
            sources: db_sources,
        };
        {
            let db = ctx.db.lock().unwrap_or_else(|e| e.into_inner());
            record_summary(&db, &record).map_err(|e| RuntimeError::Storage(e.to_string()))?;
        }
        let summary_ref = SourceRef::Summary { id: summary_id };
        let summary_msg = TaggedMessage {
            origin: ContentOrigin::Summary,
            content: summary_resp.text,
            sources: vec![summary_ref.clone()],
        };
        let mut new_messages = Vec::with_capacity(1 + req.messages.len() - cut);
        new_messages.push(summary_msg);
        new_messages.extend(req.messages.drain(cut..));
        req.messages = new_messages;

        let mut new_active = vec![summary_ref];
        let mut active_seen = HashSet::new();
        active_seen.insert(new_active[0].clone());
        for msg in &req.messages[1..] {
            for src in &msg.sources {
                if active_seen.insert(src.clone()) {
                    new_active.push(src.clone());
                }
            }
        }
        req.active_sources = new_active;
        ctx.compactions += 1;
        Ok(true)
    }
}

impl ModelMiddleware for CompactionMiddleware {
    fn before_model<'a>(
        &'a self,
        ctx: &'a mut RunContext,
        req: &'a mut OutboundModelRequest,
    ) -> BoxFuture<'a, Result<(), RuntimeError>> {
        Box::pin(async move {
            if estimate_request_tokens(req) > self.policy.trigger_tokens() {
                let _ = self.compact(ctx, req).await?;
            }
            Ok(())
        })
    }

    fn on_overflow<'a>(
        &'a self,
        ctx: &'a mut RunContext,
        req: &'a mut OutboundModelRequest,
    ) -> BoxFuture<'a, Result<OverflowAction, RuntimeError>> {
        Box::pin(async move {
            if ctx.compactions == 0 && self.compact(ctx, req).await? {
                Ok(OverflowAction::Retry)
            } else {
                Ok(OverflowAction::Propagate)
            }
        })
    }
}

fn next_summary_id() -> String {
    let seq = SUMMARY_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("sum-{nanos}-{seq}")
}

fn extract_provenance(sources: &[SourceRef]) -> (Option<String>, Vec<SummarySource>, i64, i64) {
    let mut parent_summary_id = None;
    let mut out = Vec::new();
    let mut min_step: Option<i64> = None;
    let mut max_step: Option<i64> = None;
    for src in sources {
        match src {
            SourceRef::Summary { id } => {
                if parent_summary_id.is_none() {
                    parent_summary_id = Some(id.clone());
                }
            }
            SourceRef::Turn { chat, step } => {
                min_step = Some(min_step.map_or(*step, |m| m.min(*step)));
                max_step = Some(max_step.map_or(*step, |m| m.max(*step)));
                out.push(SummarySource {
                    kind: SourceKind::Turn,
                    id: format!("{chat}:{step}"),
                    version: None,
                });
            }
            SourceRef::Memory { id, version, .. } => {
                out.push(SummarySource {
                    kind: SourceKind::Memory,
                    id: id.clone(),
                    version: Some(version.to_string()),
                });
            }
            SourceRef::Wiki {
                page,
                version,
                material_ids,
            } => {
                out.push(SummarySource {
                    kind: SourceKind::Wiki,
                    id: page.clone(),
                    version: version.map(|v| v.to_string()),
                });
                for mat_id in material_ids {
                    out.push(SummarySource {
                        kind: SourceKind::Material,
                        id: mat_id.clone(),
                        version: None,
                    });
                }
            }
            SourceRef::Material { id } => {
                out.push(SummarySource {
                    kind: SourceKind::Material,
                    id: id.clone(),
                    version: None,
                });
            }
        }
    }
    let start_step = min_step.unwrap_or(0);
    let end_step = max_step.unwrap_or(start_step);
    (parent_summary_id, out, start_step, end_step)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(origin: ContentOrigin, len: usize) -> TaggedMessage {
        TaggedMessage {
            origin,
            content: "x".repeat(len),
            sources: vec![],
        }
    }

    #[test]
    fn cut_point_never_splits_tool_call_and_result() {
        // Each message is 40 bytes = 10 tokens.
        let messages = vec![
            msg(ContentOrigin::User, 40),
            msg(ContentOrigin::User, 40), // index 1: assistant/tool-call turn
            msg(ContentOrigin::Tool, 40), // index 2: tool result paired with index 1
            msg(ContentOrigin::User, 40), // index 3: newest message
        ];
        // Retaining 20 tokens naturally wants to cut at index 2 (Tool),
        // so find_cut_point must walk back to index 1.
        assert_eq!(find_cut_point(&messages, 20), Some(1));
    }
}
