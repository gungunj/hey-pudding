//! Project capabilities are issued only by the desktop. A tool call never
//! supplies a project, an identity, an SQL expression or a filesystem path.
mod config;
mod manage;
mod server;

use crate::memory::service::{decode, digest, unavailable, R};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value as V};

pub(crate) use manage::manage;
pub use server::serve;

pub(self) const ELIGIBLE: &str = "m.status='active' AND m.confirmation='confirmed' AND m.visibility!='local_only'
 AND EXISTS(SELECT 1 FROM memory_evidence WHERE memory_id=m.id)
 AND NOT EXISTS(SELECT 1 FROM memory_evidence e JOIN memory_sources o ON o.id=e.source_id
 WHERE e.memory_id=m.id AND (o.scope_id!=m.scope_id OR o.visibility='local_only' OR o.state!='active'
 OR o.kind NOT IN ('turn','user_action','agent')))";

pub(self) const DOCUMENT: &str = "s.scope_id='personal' AND s.kind='material' AND s.state='active'
 AND s.visibility!='local_only' AND NOT EXISTS(SELECT 1 FROM vault_files WHERE source=d.id)
 AND NOT EXISTS(SELECT 1 FROM memory_sources o WHERE o.kind='material' AND o.native_key=d.id AND o.visibility='local_only')
 AND EXISTS(SELECT 1 FROM source_chunks WHERE source_id=s.id)";

pub(self) struct Grant {
    pub id: String,
    pub scope_id: String,
    pub client: String,
    pub can_read: bool,
    pub can_suggest: bool,
}

pub(self) fn list_json(db: &Connection, sql: &str, scope_id: &str) -> R<Vec<V>> {
    let mut st = db.prepare(sql)?;
    let mut rows = st.query([scope_id])?;
    let mut out = vec![];
    while let Some(row) = rows.next()? {
        out.push(decode(row.get(0)?)?);
    }
    Ok(out)
}

pub(self) fn access(db: &Connection, token: &str) -> R<Grant> {
    db.query_row(
        "SELECT g.id,g.scope_id,g.client,g.can_read,g.can_suggest FROM mcp_grants g JOIN memory_scopes s ON s.id=g.scope_id
        WHERE g.token_hash=? AND s.kind='project' AND s.visibility='shared'",
        [digest(&json!(token))],
        |r| {
            Ok(Grant {
                id: r.get(0)?,
                scope_id: r.get(1)?,
                client: r.get(2)?,
                can_read: r.get(3)?,
                can_suggest: r.get(4)?,
            })
        },
    )
    .optional()?
    .ok_or_else(unavailable)
}
