//! Desktop-side MCP capability management (status, grants, host install, sharing).
use super::{access, config, list_json, DOCUMENT, ELIGIBLE};
use crate::memory::service::{digest, err, invalid, now, string, uid, unavailable, R};
use rusqlite::{params, Connection};
use serde_json::{json, Value as V};

pub fn manage(db: &Connection, r: &V, space: &V, require_binary: bool) -> R<V> {
    let s = string(space, "id")?;
    if !matches!(space["kind"].as_str(), Some("personal" | "project"))
        || space["visibility"] == "local_only"
    {
        return Err(unavailable());
    }
    match string(r, "action")? {
        "mcp_status" => {
            let grants = list_json(
                db,
                "SELECT json_object('id',id,'client',client,'read',can_read,'suggest',can_suggest)
                FROM mcp_grants WHERE scope_id=? ORDER BY created DESC",
                s,
            )?;
            let docs = list_json(
                db,
                &format!(
                    "SELECT json_object('id',s.id,'title',d.name,'revision',s.revision,'shared',a.item IS NOT NULL)
                FROM memory_sources s JOIN materials d ON d.id=s.native_key LEFT JOIN mcp_shares a ON a.scope_id=? AND a.kind='document' AND a.item=s.id AND a.revision=s.revision
                WHERE {DOCUMENT} ORDER BY d.rowid DESC"
                ),
                s,
            )?;
            let memories = list_json(
                db,
                &format!(
                    "SELECT json_object('id',m.id,'title',m.body,'revision',CAST(m.version AS TEXT),'shared',a.item IS NOT NULL)
                FROM memories m LEFT JOIN mcp_shares a ON a.scope_id=m.scope_id AND a.kind='memory' AND a.item=m.id AND a.revision=CAST(m.version AS TEXT)
                WHERE m.scope_id=? AND {ELIGIBLE} ORDER BY m.updated_at DESC"
                ),
                s,
            )?;
            Ok(json!({"grants":grants,"documents":docs,"memories":memories}))
        }
        "mcp_grant" => {
            let client = string(r, "client")?;
            let read = r["read"].as_bool().ok_or_else(invalid)?;
            let suggest = r["suggest"].as_bool().ok_or_else(invalid)?;
            if !matches!(client, "Codex" | "Claude Code" | "Cursor") || !(read || suggest) {
                return Err(invalid());
            }
            let exe = std::env::current_exe()
                .map_err(|_| unavailable())?
                .with_file_name("pudding-mcp");
            if require_binary && !exe.is_file() {
                return Err(err("mcpMissing"));
            }
            let token = format!("{}{}", uid(db)?, uid(db)?);
            let id = uid(db)?;
            db.execute(
                "INSERT INTO mcp_grants VALUES(?,?,?,?,?,?,?)",
                params![id, s, digest(&json!(token)), client, read, suggest, now()],
            )?;
            db.execute(
                "UPDATE memory_scopes SET visibility='shared',revision=revision+1 WHERE id=? AND visibility='private'",
                [s],
            )?;
            Ok(json!({"id":id,"command":exe,"token":token}))
        }
        "mcp_install" => {
            let token = string(r, "token")?;
            let grant = access(db, token)?;
            if grant.scope_id != s {
                return Err(unavailable());
            }
            config::install(&grant.client, &grant.id, token)
                .ok_or_else(|| err("mcpInstallFailed"))?;
            Ok(json!({}))
        }
        "mcp_revoke" => {
            if db.execute(
                "DELETE FROM mcp_grants WHERE id=? AND scope_id=?",
                params![string(r, "id")?, s],
            )? != 1
            {
                return Err(unavailable());
            }
            db.execute(
                "DELETE FROM mcp_shares WHERE scope_id=?1 AND NOT EXISTS(SELECT 1 FROM mcp_grants WHERE scope_id=?1 AND can_read)",
                [s],
            )?;
            Ok(json!({}))
        }
        "mcp_share" => {
            let id = string(r, "id")?;
            let kind = string(r, "kind")?;
            let revision = string(r, "revision")?;
            if r["shared"].as_bool().ok_or_else(invalid)? {
                let sql = match kind {
                    "memory" => format!(
                        "SELECT 1 FROM memories m WHERE m.scope_id=?1 AND m.id=?2 AND CAST(m.version AS TEXT)=?3 AND {ELIGIBLE}"
                    ),
                    "document" => format!(
                        "SELECT 1 FROM memory_sources s JOIN materials d ON d.id=s.native_key WHERE s.id=?2 AND s.revision=?3 AND {DOCUMENT}"
                    ),
                    _ => return Err(invalid()),
                };
                let changed = db.execute(
                    &format!(
                        "INSERT OR REPLACE INTO mcp_shares SELECT ?1,?4,?2,?3 WHERE EXISTS({sql}) AND EXISTS(SELECT 1 FROM mcp_grants WHERE scope_id=?1 AND can_read)"
                    ),
                    params![s, id, revision, kind],
                )?;
                if changed != 1 {
                    return Err(unavailable());
                }
            } else {
                db.execute(
                    "DELETE FROM mcp_shares WHERE scope_id=? AND kind=? AND item=?",
                    params![s, kind, id],
                )?;
            }
            Ok(json!({}))
        }
        _ => Err(invalid()),
    }
}
