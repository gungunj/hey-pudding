//! Typed errors surfaced by the agent runtime.
use agent_core::context::gate::SourceRef;
use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuntimeError {
    Cancelled,
    ApprovalRequired { added_sources: Vec<SourceRef> },
    Denied(&'static str),
    ContextOverflow,
    Provider(String),
    Storage(String),
}

impl fmt::Display for RuntimeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cancelled => f.write_str("cancelled"),
            Self::ApprovalRequired { added_sources } => {
                write!(f, "approval required for {} source(s)", added_sources.len())
            }
            Self::Denied(reason) => write!(f, "denied: {reason}"),
            Self::ContextOverflow => f.write_str("context overflow"),
            Self::Provider(msg) => write!(f, "provider error: {msg}"),
            Self::Storage(msg) => write!(f, "storage error: {msg}"),
        }
    }
}

impl std::error::Error for RuntimeError {}
