//! Session compaction summaries with transitive source provenance and forget cascade.
use rusqlite::{params, Connection, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SourceKind {
    Turn,
    Memory,
    Wiki,
    Material,
}

impl SourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Turn => "turn",
            Self::Memory => "memory",
            Self::Wiki => "wiki",
            Self::Material => "material",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SummarySource {
    pub kind: SourceKind,
    pub id: String,
    pub version: Option<String>,
}

#[derive(Debug, Clone)]
pub struct NewSummary {
    pub id: String,
    pub chat: i64,
    pub scope_id: String,
    pub start_step: i64,
    pub end_step: i64,
    pub parent_summary_id: Option<String>,
    pub body: String,
    pub token_estimate: i64,
    pub model: String,
    pub sources: Vec<SummarySource>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SummaryRecord {
    pub id: String,
    pub chat: i64,
    pub scope_id: String,
    pub start_step: i64,
    pub end_step: i64,
    pub parent_summary_id: Option<String>,
    pub body: String,
    pub token_estimate: i64,
    pub model: String,
    pub status: String,
    pub invalidation_reason: Option<String>,
}

/// Inserts an active compaction summary and records the transitive union of source links.
pub fn record_summary(db: &Connection, input: &NewSummary) -> Result<()> {
    db.execute(
        "INSERT INTO session_summaries(
            id,chat,scope_id,start_step,end_step,parent_summary_id,body,token_estimate,model,status
        ) VALUES(?,?,?,?,?,?,?,?,?,'active')",
        params![
            input.id,
            input.chat,
            input.scope_id,
            input.start_step,
            input.end_step,
            input.parent_summary_id,
            input.body,
            input.token_estimate,
            input.model,
        ],
    )?;
    if let Some(parent) = &input.parent_summary_id {
        db.execute(
            "INSERT OR IGNORE INTO summary_sources(summary_id,source_kind,source_id,source_version)
             SELECT ?1,source_kind,source_id,source_version
             FROM summary_sources WHERE summary_id=?2",
            params![input.id, parent],
        )?;
    }
    let mut stmt = db.prepare(
        "INSERT OR REPLACE INTO summary_sources(summary_id,source_kind,source_id,source_version)
         VALUES(?,?,?,?)",
    )?;
    for source in &input.sources {
        stmt.execute(params![
            input.id,
            source.kind.as_str(),
            source.id,
            source.version,
        ])?;
    }
    Ok(())
}

/// Returns active summaries for a chat in step order.
pub fn active_summaries(db: &Connection, chat: i64) -> Result<Vec<SummaryRecord>> {
    let mut stmt = db.prepare(
        "SELECT id,chat,scope_id,start_step,end_step,parent_summary_id,body,token_estimate,model,status,invalidation_reason
         FROM session_summaries
         WHERE chat=?1 AND status='active'
         ORDER BY end_step ASC",
    )?;
    let rows = stmt.query_map([chat], |r| {
        Ok(SummaryRecord {
            id: r.get(0)?,
            chat: r.get(1)?,
            scope_id: r.get(2)?,
            start_step: r.get(3)?,
            end_step: r.get(4)?,
            parent_summary_id: r.get(5)?,
            body: r.get(6)?,
            token_estimate: r.get(7)?,
            model: r.get(8)?,
            status: r.get(9)?,
            invalidation_reason: r.get(10)?,
        })
    })?;
    rows.collect()
}

/// Marks active summaries referencing the given Wiki page as stale.
pub fn invalidate_wiki(db: &Connection, page: &str) -> Result<usize> {
    db.execute(
        "UPDATE session_summaries
         SET status='stale',invalidation_reason='source_updated',invalidated_at=unixepoch()
         WHERE status='active'
           AND id IN (SELECT summary_id FROM summary_sources WHERE source_kind='wiki' AND source_id=?1)",
        [page],
    )
}

/// Purges all summaries referencing the given source and zeroes out their bodies.
pub fn purge_source(
    db: &Connection,
    kind: SourceKind,
    source_id: &str,
    reason: &str,
) -> Result<usize> {
    db.execute(
        "UPDATE session_summaries
         SET status='purged',body='',invalidation_reason=?1,invalidated_at=unixepoch()
         WHERE id IN (SELECT summary_id FROM summary_sources WHERE source_kind=?2 AND source_id=?3)",
        params![reason, kind.as_str(), source_id],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::service::execute;
    use crate::storage::{configure_connection, open, CURRENT_SCHEMA_VERSION};
    use serde_json::{json, Value};

    fn call(db: &mut Connection, req: Value) -> Value {
        execute(db, &req).unwrap_or_else(|e| panic!("{req}: {e:?}"))
    }

    fn summary_state(db: &Connection, id: &str) -> (String, String, Option<String>) {
        db.query_row(
            "SELECT status,body,invalidation_reason FROM session_summaries WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
    }

    fn seed_chat(db: &Connection, chat: i64) {
        db.execute("INSERT INTO chats(id,draft) VALUES(?,'')", [chat])
            .unwrap();
    }

    #[test]
    fn forget_purges_single_summary_and_clears_body() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        seed_chat(&db, 1);

        let stored = call(
            &mut db,
            json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": "s1-mem",
                "kind": "preference",
                "title": "Secret Trip",
                "body": "SECRET_MARKER_JP_2027"
            }),
        );
        let mem_id = stored["memory_id"].as_str().unwrap().to_owned();

        record_summary(
            &db,
            &NewSummary {
                id: "sum-1".into(),
                chat: 1,
                scope_id: "personal".into(),
                start_step: 1,
                end_step: 20,
                parent_summary_id: None,
                body: "User mentioned SECRET_MARKER_JP_2027".into(),
                token_estimate: 12,
                model: "local-test".into(),
                sources: vec![SummarySource {
                    kind: SourceKind::Memory,
                    id: mem_id.clone(),
                    version: Some("1".into()),
                }],
            },
        )
        .unwrap();

        assert_eq!(active_summaries(&db, 1).unwrap().len(), 1);

        call(
            &mut db,
            json!({
                "action": "forget",
                "scope_id": "personal",
                "op_id": "s1-forget",
                "memory_id": mem_id,
                "expected_version": 1
            }),
        );

        let (status, body, reason) = summary_state(&db, "sum-1");
        assert_eq!(status, "purged");
        assert_eq!(body, "");
        assert_eq!(reason.as_deref(), Some("memory_forgotten"));
        assert!(active_summaries(&db, 1).unwrap().is_empty());
    }

    #[test]
    fn forget_cascades_across_chained_incremental_summaries() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        seed_chat(&db, 1);

        let stored = call(
            &mut db,
            json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": "chain-mem",
                "kind": "decision",
                "title": "Hidden Plan",
                "body": "CHAIN_MARKER_42"
            }),
        );
        let mem_id = stored["memory_id"].as_str().unwrap().to_owned();

        record_summary(
            &db,
            &NewSummary {
                id: "sum-1".into(),
                chat: 1,
                scope_id: "personal".into(),
                start_step: 1,
                end_step: 10,
                parent_summary_id: None,
                body: "Early summary with CHAIN_MARKER_42".into(),
                token_estimate: 10,
                model: "local-test".into(),
                sources: vec![SummarySource {
                    kind: SourceKind::Memory,
                    id: mem_id.clone(),
                    version: Some("1".into()),
                }],
            },
        )
        .unwrap();

        record_summary(
            &db,
            &NewSummary {
                id: "sum-2".into(),
                chat: 1,
                scope_id: "personal".into(),
                start_step: 1,
                end_step: 30,
                parent_summary_id: Some("sum-1".into()),
                body: "Merged summary carrying CHAIN_MARKER_42".into(),
                token_estimate: 20,
                model: "local-test".into(),
                sources: vec![SummarySource {
                    kind: SourceKind::Turn,
                    id: "1:25".into(),
                    version: None,
                }],
            },
        )
        .unwrap();

        call(
            &mut db,
            json!({
                "action": "forget",
                "scope_id": "personal",
                "op_id": "chain-forget",
                "memory_id": mem_id,
                "expected_version": 1
            }),
        );

        for sid in ["sum-1", "sum-2"] {
            let (status, body, reason) = summary_state(&db, sid);
            assert_eq!(status, "purged");
            assert_eq!(body, "");
            assert_eq!(reason.as_deref(), Some("memory_forgotten"));
        }
        assert!(active_summaries(&db, 1).unwrap().is_empty());
    }

    #[test]
    fn correct_memory_marks_summary_stale_only_for_affected() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        seed_chat(&db, 1);

        let stored = call(
            &mut db,
            json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": "upd-1",
                "kind": "decision",
                "title": "Engine",
                "semantic_key": "db.engine",
                "body": "SQLite"
            }),
        );
        let mem_id = stored["memory_id"].as_str().unwrap().to_owned();

        record_summary(
            &db,
            &NewSummary {
                id: "sum-affected".into(),
                chat: 1,
                scope_id: "personal".into(),
                start_step: 1,
                end_step: 5,
                parent_summary_id: None,
                body: "Decision: SQLite".into(),
                token_estimate: 6,
                model: "local-test".into(),
                sources: vec![SummarySource {
                    kind: SourceKind::Memory,
                    id: mem_id.clone(),
                    version: Some("1".into()),
                }],
            },
        )
        .unwrap();
        record_summary(
            &db,
            &NewSummary {
                id: "sum-other".into(),
                chat: 1,
                scope_id: "personal".into(),
                start_step: 6,
                end_step: 10,
                parent_summary_id: None,
                body: "Unrelated chat".into(),
                token_estimate: 4,
                model: "local-test".into(),
                sources: vec![SummarySource {
                    kind: SourceKind::Turn,
                    id: "1:8".into(),
                    version: None,
                }],
            },
        )
        .unwrap();

        call(
            &mut db,
            json!({
                "action": "correct",
                "scope_id": "personal",
                "op_id": "upd-2",
                "memory_id": mem_id,
                "expected_version": 1,
                "title": "Engine",
                "body": "SQLite with WAL"
            }),
        );

        let (status, body, reason) = summary_state(&db, "sum-affected");
        assert_eq!(status, "stale");
        assert_eq!(body, "Decision: SQLite");
        assert_eq!(reason.as_deref(), Some("source_updated"));

        let (other_status, other_body, _) = summary_state(&db, "sum-other");
        assert_eq!(other_status, "active");
        assert_eq!(other_body, "Unrelated chat");
    }

    #[test]
    fn delete_material_purges_dependent_summary() {
        let dir = tempfile::tempdir().unwrap();
        let db = open(dir.path()).unwrap();
        seed_chat(&db, 1);

        db.execute(
            "INSERT INTO materials(id,name,kind,body) VALUES('mat-1','note.md','text',?)",
            [b"Sensitive doc"],
        )
        .unwrap();

        record_summary(
            &db,
            &NewSummary {
                id: "sum-mat".into(),
                chat: 1,
                scope_id: "personal".into(),
                start_step: 1,
                end_step: 5,
                parent_summary_id: None,
                body: "Summary of Sensitive doc".into(),
                token_estimate: 8,
                model: "local-test".into(),
                sources: vec![SummarySource {
                    kind: SourceKind::Material,
                    id: "mat-1".into(),
                    version: None,
                }],
            },
        )
        .unwrap();

        db.execute("DELETE FROM materials WHERE id='mat-1'", [])
            .unwrap();

        let (status, body, reason) = summary_state(&db, "sum-mat");
        assert_eq!(status, "purged");
        assert_eq!(body, "");
        assert_eq!(reason.as_deref(), Some("material_deleted"));
    }

    #[test]
    fn migrates_v4_database_to_v5_without_data_loss() {
        let mut db = Connection::open_in_memory().unwrap();
        configure_connection(&db).unwrap();
        db.execute_batch(
            "CREATE TABLE workspace(singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, state TEXT NOT NULL);
             INSERT INTO workspace VALUES(1,0,'{}');
             CREATE TABLE materials(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, body BLOB NOT NULL);
             CREATE TABLE chats(id INTEGER PRIMARY KEY, draft TEXT NOT NULL);
             CREATE TABLE turns(chat INTEGER REFERENCES chats(id) ON DELETE CASCADE, step INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(chat,step));
             CREATE TABLE wiki_revisions(page TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL DEFAULT(unixepoch()), PRIMARY KEY(page,version));",
        )
        .unwrap();
        db.execute_batch(include_str!("../migrations/001_schema.sql"))
            .unwrap();
        db.execute_batch(include_str!("../migrations/002_service.sql"))
            .unwrap();
        db.execute_batch(include_str!("../migrations/003_chunks.sql"))
            .unwrap();
        db.execute_batch(include_str!("../migrations/004_mcp.sql"))
            .unwrap();
        db.execute("INSERT INTO chats(id,draft) VALUES(7,'kept draft')", [])
            .unwrap();
        let v_before: i64 = db
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(v_before, 4);

        crate::memory::initialize(&mut db).unwrap();

        let v_after: i64 = db
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(v_after, CURRENT_SCHEMA_VERSION);
        let draft: String = db
            .query_row("SELECT draft FROM chats WHERE id=7", [], |r| r.get(0))
            .unwrap();
        assert_eq!(draft, "kept draft");
        assert!(active_summaries(&db, 7).unwrap().is_empty());
    }
}
