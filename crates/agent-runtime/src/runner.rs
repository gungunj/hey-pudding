//! Linear Tokio turn runner with mandatory SecurityGate enforcement and overflow retry.
use crate::error::RuntimeError;
use crate::middleware::{ModelMiddleware, OverflowAction, RunContext, ToolMiddleware};
use crate::provider::{DeltaSink, ModelProvider, ModelResponse};
use crate::security::SecurityGate;
use agent_core::context::gate::{GateDecision, OutboundModelRequest};
use std::sync::Arc;

pub struct AgentRuntime {
    gate: Arc<dyn SecurityGate>,
    provider: Arc<dyn ModelProvider>,
    model_middlewares: Vec<Arc<dyn ModelMiddleware>>,
    #[allow(dead_code)]
    tool_middlewares: Vec<Arc<dyn ToolMiddleware>>,
}

impl AgentRuntime {
    pub fn new(
        gate: Arc<dyn SecurityGate>,
        provider: Arc<dyn ModelProvider>,
        model_middlewares: Vec<Arc<dyn ModelMiddleware>>,
        tool_middlewares: Vec<Arc<dyn ToolMiddleware>>,
    ) -> Self {
        Self {
            gate,
            provider,
            model_middlewares,
            tool_middlewares,
        }
    }

    pub async fn run_turn(
        &self,
        ctx: &mut RunContext,
        req: OutboundModelRequest,
    ) -> Result<ModelResponse, RuntimeError> {
        self.run_turn_stream(ctx, req, None).await
    }

    pub async fn run_turn_stream(
        &self,
        ctx: &mut RunContext,
        mut req: OutboundModelRequest,
        on_delta: Option<DeltaSink>,
    ) -> Result<ModelResponse, RuntimeError> {
        if ctx.cancel.is_cancelled() {
            return Err(RuntimeError::Cancelled);
        }
        for mw in &self.model_middlewares {
            mw.before_model(ctx, &mut req).await?;
            if ctx.cancel.is_cancelled() {
                return Err(RuntimeError::Cancelled);
            }
        }
        let mut retried = false;
        let mut resp = loop {
            self.enforce_gate(ctx, &req).await?;
            match self
                .provider
                .complete_stream(&req, ctx.cancel.clone(), on_delta.clone())
                .await
            {
                Ok(resp) => break resp,
                Err(RuntimeError::ContextOverflow) if !retried => {
                    retried = true;
                    let mut action = OverflowAction::Propagate;
                    for mw in &self.model_middlewares {
                        if mw.on_overflow(ctx, &mut req).await? == OverflowAction::Retry {
                            action = OverflowAction::Retry;
                            break;
                        }
                    }
                    if action != OverflowAction::Retry {
                        return Err(RuntimeError::ContextOverflow);
                    }
                }
                Err(err) => return Err(err),
            }
        };
        for mw in &self.model_middlewares {
            mw.after_model(ctx, &mut resp).await?;
        }
        Ok(resp)
    }

    async fn enforce_gate(
        &self,
        ctx: &RunContext,
        req: &OutboundModelRequest,
    ) -> Result<(), RuntimeError> {
        match self.gate.authorize_model_call(ctx, req).await? {
            GateDecision::Allow => Ok(()),
            GateDecision::RequireUserApproval { added_sources } => {
                Err(RuntimeError::ApprovalRequired { added_sources })
            }
            GateDecision::Deny { reason } => Err(RuntimeError::Denied(reason)),
        }
    }
}
