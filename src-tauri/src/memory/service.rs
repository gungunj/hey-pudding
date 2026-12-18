//! The webview chooses an operation, never its identity or authority.
pub mod outbound;
use super::{date, Utc};
use crate::storage::Storage;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
mod origin;
pub(crate) mod query;
pub(crate) mod write;

#[derive(Debug, serde::Serialize)]
pub struct Error {
    pub code: &'static str,
    retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    current_version: Option<i64>,
}
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode::*;
        match e.sqlite_error_code() {
            Some(DatabaseBusy | DatabaseLocked) => err("busy"),
            Some(ConstraintViolation) => err("invalidState"),
            _ => err("storageError"),
        }
    }
}
pub(crate) fn err(code: &'static str) -> Error {
    Error {
        code,
        retryable: code == "busy",
        current_version: None,
    }
}
pub(crate) type R<T> = Result<T, Error>;
pub(crate) fn invalid() -> Error {
    err("invalidInput")
}
pub(crate) fn unavailable() -> Error {
    err("unavailable")
}
fn conflict(v: i64) -> Error {
    Error {
        current_version: Some(v),
        ..err("versionConflict")
    }
}
pub(crate) fn string<'a>(v: &'a V, k: &str) -> R<&'a str> {
    v[k].as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 4096 && !s.contains('\0'))
        .ok_or_else(invalid)
}
fn num(v: &V, k: &str) -> R<i64> {
    v[k].as_i64().filter(|n| *n >= 0).ok_or_else(invalid)
}
pub(crate) fn decode(s: String) -> R<V> {
    serde_json::from_str(&s).map_err(|_| err("storageError"))
}
pub(crate) fn digest(v: &V) -> String {
    format!("{:x}", Sha256::digest(v.to_string()))
}
pub(crate) fn uid(db: &Connection) -> R<String> {
    Ok(db.query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))?)
}
pub(crate) fn now() -> i64 {
    Utc::now().timestamp_millis()
}
fn scope(db: &Connection, id: &str) -> R<V> {
    decode(db.query_row("SELECT json_object('id',id,'kind',kind,'label',label,'visibility',visibility,'revision',revision)
 FROM memory_scopes WHERE id=?",[id],|r|r.get(0)).optional()?.ok_or_else(unavailable)?)
}
pub fn selected(db: &Connection) -> rusqlite::Result<String> {
    db.query_row("SELECT coalesce((SELECT scope_id FROM chats WHERE id=json_extract(state,'$.selected')),'personal') FROM workspace",[],|r|r.get(0))
}
pub fn sequence(db: &Connection, s: &str) -> rusqlite::Result<i64> {
    db.query_row(
        "SELECT coalesce(max(seq),0) FROM memory_changes WHERE scope_id=?",
        [s],
        |r| r.get(0),
    )
}

#[tauri::command]
pub async fn memory_request(
    window: tauri::WebviewWindow,
    storage: tauri::State<'_, Storage>,
    request: V,
) -> R<V> {
    let result = storage.with_db_mut(
        &window,
        unavailable,
        || err("storageError"),
        unavailable,
        |db| execute_bound(db, &request, true),
    )?;
    if result.get("seq").is_some() {
        use tauri::Emitter;
        let _ = window.emit("memory-changed", result["seq"].clone());
    }
    Ok(result)
}

#[cfg(test)]
pub(crate) fn execute(db: &mut Connection, r: &V) -> R<V> {
    execute_bound(db, r, false)
}
fn execute_bound(db: &mut Connection, r: &V, desktop: bool) -> R<V> {
    let action = string(r, "action")?;
    let read = matches!(
        action,
        "fetch" | "inspect" | "changes_since" | "list_scopes" | "projection"
    );
    let tx = db.transaction_with_behavior(if read {
        TransactionBehavior::Deferred
    } else {
        TransactionBehavior::Immediate
    })?;
    if desktop && !matches!(action, "list_scopes" | "create_scope") {
        let s = string(r, "scope_id")?;
        let prefs = action == "fetch"
            && r["personal_preferences"] == true
            && matches!(r["target"].as_str(), None | Some("memory"))
            && s == "personal"
            && r["kinds"] == json!(["preference"])
            && r["purpose"] != "review";
        if !prefs && selected(&tx)? != s {
            return Err(unavailable());
        }
    }
    let data = dispatch(&tx, r)?;
    tx.commit()?;
    Ok(data)
}

fn dispatch(db: &Connection, r: &V) -> R<V> {
    let action = string(r, "action")?;
    if !r.is_object()
        || r.to_string().len() > 65536
        || [
            "caller_id",
            "actor_kind",
            "agent_id",
            "role",
            "confirmation",
            "assertion_type",
            "permissions",
            "scope_ids",
            "authorized",
        ]
        .iter()
        .any(|k| r.get(k).is_some())
    {
        return Err(invalid());
    }
    if action == "list_scopes" {
        let mut st = db.prepare(
            "SELECT id FROM memory_scopes WHERE (?1 IS NULL OR kind=?1) ORDER BY label,id",
        )?;
        let mut rows = vec![];
        for id in st.query_map([r["kind"].as_str()], |r| r.get::<_, String>(0))? {
            rows.push(scope(db, &id?)?)
        }
        return Ok(json!({"scopes":rows}));
    }
    if action == "create_scope" {
        return write::run(db, r, "", "desktop", None);
    }
    let s = string(r, "scope_id")?;
    let space = scope(db, s)?;
    if matches!(
        action,
        "changes_since" | "projection" | "fetch" | "store" | "confirm"
    ) {
        expire(db, s)?;
    }
    match action {
        "mcp_status" | "mcp_install" | "mcp_grant" | "mcp_revoke" | "mcp_share" => {
            crate::mcp::manage(db, r, &space)
        }
        "fetch" => query::fetch(db, r, &space),
        "inspect" => query::inspect(db, r, s),
        "changes_since" => query::changes(db, r, s),
        "projection" => {
            if s != selected(db)? {
                return Err(unavailable());
            }
            let mut v = json!({"scope":space,"snapshot_seq":sequence(db,s)?});
            super::project(db, &mut v)?;
            Ok(v)
        }
        "store" | "correct" | "reschedule" | "undo" | "reject" | "confirm" | "forget"
        | "update_scope" => write::run(db, r, s, "desktop", None),
        _ => Err(invalid()),
    }
}

pub(super) fn automatic(db: &Connection, s: &str, r: &V, id: &str) -> R<V> {
    write::run(db, r, s, "rule", Some(id))
}
pub(super) fn logged(db: &Connection, s: &str, action: &str, id: &str, inverse: V) -> R<()> {
    write::log(
        db,
        s,
        "host",
        &uid(db)?,
        "",
        action,
        &[id],
        json!({"memory_id":id}),
        inverse,
    )?;
    Ok(())
}
#[cfg(test)]
mod tests;

pub(super) fn host_edit(db: &Connection, s: &str, mut r: V) -> rusqlite::Result<()> {
    r["op_id"] = json!(uid(db).map_err(|_| super::INVALID)?);
    r["scope_id"] = json!(s);
    write::run(db, &r, s, "host", None).map_err(|_| super::INVALID)?;
    Ok(())
}

pub(super) fn event_snapshot(db: &Connection, id: &str) -> rusqlite::Result<V> {
    let raw:String=db.query_row("SELECT json_object('start_date',start_date,'end_date',end_date,'zone',zone,'route_open',route_open,'asked_at',asked_at) FROM memory_events WHERE memory_id=?",[id],|r|r.get(0))?;
    serde_json::from_str(&raw).map_err(|_| super::INVALID)
}

// Evaluate the end in each event's original time zone. A due date alone never expires a task.
pub fn expire(db: &Connection, s: &str) -> rusqlite::Result<()> {
    let mut stmt=db.prepare("SELECT m.id,e.end_date,e.zone FROM memories m JOIN memory_events e ON e.memory_id=m.id WHERE m.scope_id=? AND m.status='active' AND e.end_date IS NOT NULL")?;
    let rows = stmt.query_map([s], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    let mut expired = vec![];
    for row in rows {
        let (id, end, zone) = row?;
        if query::expired(&json!({"end_date":end,"zone":zone})) {
            expired.push(id)
        }
    }
    for id in expired {
        db.execute(
            "UPDATE memories SET status='expired',version=version+1,updated_at=? WHERE id=?",
            params![now(), id],
        )?;
        db.execute("UPDATE memory_changes SET inverse=NULL WHERE scope_id=? AND ? IN (SELECT value FROM json_each(affected_ids))",params![s,id])?;
        logged(db, s, "expired", &id, V::Null).map_err(|_| super::INVALID)?;
    }
    Ok(())
}
