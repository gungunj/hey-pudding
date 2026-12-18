//! Thin bridge for the MCP server binary (moved to `apps/mcp-server` in Batch 3).
mod server;

pub use agent_core::mcp::{access, list_json, DOCUMENT, ELIGIBLE};
pub use server::serve;
