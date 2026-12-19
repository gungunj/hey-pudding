//! Linear model and tool middleware contracts replacing ECS scheduling.
use crate::error::RuntimeError;
use crate::provider::ModelResponse;
use crate::BoxFuture;
use agent_core::context::gate::{OutboundModelRequest, ToolCallRequest};
use rusqlite::Connection;
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

pub struct RunContext {
    pub chat: i64,
    pub scope_id: String,
    pub cancel: CancellationToken,
    pub db: Arc<Mutex<Connection>>,
    pub compactions: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OverflowAction {
    Propagate,
    Retry,
}

pub trait ModelMiddleware: Send + Sync {
    fn before_model<'a>(
        &'a self,
        _ctx: &'a mut RunContext,
        _req: &'a mut OutboundModelRequest,
    ) -> BoxFuture<'a, Result<(), RuntimeError>> {
        Box::pin(async { Ok(()) })
    }

    fn after_model<'a>(
        &'a self,
        _ctx: &'a mut RunContext,
        _resp: &'a mut ModelResponse,
    ) -> BoxFuture<'a, Result<(), RuntimeError>> {
        Box::pin(async { Ok(()) })
    }

    fn on_overflow<'a>(
        &'a self,
        _ctx: &'a mut RunContext,
        _req: &'a mut OutboundModelRequest,
    ) -> BoxFuture<'a, Result<OverflowAction, RuntimeError>> {
        Box::pin(async { Ok(OverflowAction::Propagate) })
    }
}

#[derive(Debug, Clone)]
pub struct ToolResult {
    pub content: String,
    pub is_error: bool,
}

pub trait ToolMiddleware: Send + Sync {
    fn before_tool<'a>(
        &'a self,
        _ctx: &'a mut RunContext,
        _call: &'a mut ToolCallRequest,
    ) -> BoxFuture<'a, Result<(), RuntimeError>> {
        Box::pin(async { Ok(()) })
    }

    fn after_tool<'a>(
        &'a self,
        _ctx: &'a mut RunContext,
        _call: &'a ToolCallRequest,
        _res: &'a mut ToolResult,
    ) -> BoxFuture<'a, Result<(), RuntimeError>> {
        Box::pin(async { Ok(()) })
    }
}
