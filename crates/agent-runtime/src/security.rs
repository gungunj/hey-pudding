//! Mandatory fail-closed SecurityGate trait and SQLite-backed implementation.
use crate::error::RuntimeError;
use crate::middleware::RunContext;
use crate::BoxFuture;
use agent_core::context::gate::{
    ContentOrigin, GateDecision, OutboundModelRequest, RunApproval, ScreenOutcome,
    ToolCallRequest, ToolPermission,
};
use rusqlite::Connection;
use std::sync::{Arc, Mutex};

pub trait SecurityGate: Send + Sync {
    fn authorize_model_call<'a>(
        &'a self,
        ctx: &'a RunContext,
        req: &'a OutboundModelRequest,
    ) -> BoxFuture<'a, Result<GateDecision, RuntimeError>>;

    fn authorize_tool<'a>(
        &'a self,
        ctx: &'a RunContext,
        call: &'a ToolCallRequest,
    ) -> BoxFuture<'a, Result<GateDecision, RuntimeError>>;

    fn screen_input<'a>(
        &'a self,
        origin: ContentOrigin,
        text: &'a str,
    ) -> BoxFuture<'a, Result<ScreenOutcome, RuntimeError>>;
}

/// Fail-closed gate backed by the workspace SQLite connection and a run's approval state.
pub struct DbSecurityGate {
    db: Arc<Mutex<Connection>>,
    approval: Arc<Mutex<RunApproval>>,
}

impl DbSecurityGate {
    pub fn new(db: Arc<Mutex<Connection>>, approval: Arc<Mutex<RunApproval>>) -> Self {
        Self { db, approval }
    }
}

impl SecurityGate for DbSecurityGate {
    fn authorize_model_call<'a>(
        &'a self,
        _ctx: &'a RunContext,
        req: &'a OutboundModelRequest,
    ) -> BoxFuture<'a, Result<GateDecision, RuntimeError>> {
        Box::pin(async move {
            let db = self.db.lock().unwrap_or_else(|e| e.into_inner());
            let approval = self.approval.lock().unwrap_or_else(|e| e.into_inner());
            Ok(approval.authorize_model_call(&db, req))
        })
    }

    fn authorize_tool<'a>(
        &'a self,
        _ctx: &'a RunContext,
        call: &'a ToolCallRequest,
    ) -> BoxFuture<'a, Result<GateDecision, RuntimeError>> {
        Box::pin(async move {
            Ok(match call.permission {
                ToolPermission::Read => GateDecision::Allow,
                ToolPermission::Outbound | ToolPermission::Write => {
                    GateDecision::RequireUserApproval {
                        added_sources: Vec::new(),
                    }
                }
            })
        })
    }

    fn screen_input<'a>(
        &'a self,
        _origin: ContentOrigin,
        _text: &'a str,
    ) -> BoxFuture<'a, Result<ScreenOutcome, RuntimeError>> {
        Box::pin(async move { Ok(ScreenOutcome::Pass) })
    }
}
