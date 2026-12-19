//! Provider-neutral model completion interface.
use crate::error::RuntimeError;
use crate::BoxFuture;
use agent_core::context::gate::{OutboundModelRequest, ToolCallRequest};
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FinishReason {
    Stop,
    ToolCalls,
}

#[derive(Debug, Clone)]
pub struct ModelResponse {
    pub text: String,
    pub tool_calls: Vec<ToolCallRequest>,
    pub finish_reason: FinishReason,
}

pub trait ModelProvider: Send + Sync {
    fn complete<'a>(
        &'a self,
        req: &'a OutboundModelRequest,
        cancel: CancellationToken,
    ) -> BoxFuture<'a, Result<ModelResponse, RuntimeError>>;
}
