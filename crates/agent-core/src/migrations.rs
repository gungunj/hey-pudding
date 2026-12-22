//! Canonical append-only SQLite schema migration runner for Pudding.
use crate::storage::CURRENT_SCHEMA_VERSION;
use rusqlite::{Connection, Result, TransactionBehavior};

const INVALID: rusqlite::Error = rusqlite::Error::InvalidQuery;

pub struct MigrationStep {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

pub const BASE_SQL: &str = include_str!("migrations/000_base.sql");

pub const MIGRATIONS: &[MigrationStep] = &[
    MigrationStep {
        version: 1,
        name: "001_schema",
        sql: include_str!("migrations/001_schema.sql"),
    },
    MigrationStep {
        version: 2,
        name: "002_service",
        sql: include_str!("migrations/002_service.sql"),
    },
    MigrationStep {
        version: 3,
        name: "003_chunks",
        sql: include_str!("migrations/003_chunks.sql"),
    },
    MigrationStep {
        version: 4,
        name: "004_mcp",
        sql: include_str!("migrations/004_mcp.sql"),
    },
    MigrationStep {
        version: 5,
        name: "005_runtime_compaction",
        sql: include_str!("migrations/005_runtime_compaction.sql"),
    },
    MigrationStep {
        version: 6,
        name: "006_event_note",
        sql: include_str!("migrations/006_event_note.sql"),
    },
    MigrationStep {
        version: 7,
        name: "007_turn_index",
        sql: include_str!("migrations/007_turn_index.sql"),
    },
    MigrationStep {
        version: 8,
        name: "008_semantic_layer",
        sql: include_str!("migrations/008_semantic_layer.sql"),
    },
    MigrationStep {
        version: 9,
        name: "009_claims_and_wiki_maintenance",
        sql: include_str!("migrations/009_claims_and_wiki_maintenance.sql"),
    },
];

/// Runs all pending append-only migrations atomically inside a single transaction.
pub fn run(db: &mut Connection) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version = tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))?;
    if version == CURRENT_SCHEMA_VERSION {
        return tx.commit();
    }
    if !(0..=CURRENT_SCHEMA_VERSION).contains(&version) {
        return Err(INVALID);
    }
    if version == 0 {
        tx.execute_batch(BASE_SQL)?;
        let revision = tx.query_row("SELECT revision FROM workspace", [], |r| r.get::<_, i64>(0))?;
        if revision != 0 {
            return Err(INVALID);
        }
    }
    for step in MIGRATIONS {
        if version < step.version {
            tx.execute_batch(step.sql)?;
            if step.version == 3 {
                crate::memory::chunks::backfill(&tx)?;
            }
            if step.version == 7 {
                crate::memory::evidence::rebuild_turn_index(&tx)?;
            }
            if step.version == 8 {
                crate::memory::semantic::backfill_wiki_pages(&tx)?;
            }
        }
    }
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::configure_connection;

    #[test]
    fn migration_sequence_is_monotonic_and_matches_current_version() {
        assert!(!MIGRATIONS.is_empty());
        let mut prev = 0;
        for step in MIGRATIONS {
            assert_eq!(step.version, prev + 1);
            assert!(!step.sql.trim().is_empty());
            prev = step.version;
        }
        assert_eq!(prev, CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn fresh_db_migrates_idempotently_to_current_version() {
        let mut db = Connection::open_in_memory().unwrap();
        configure_connection(&db).unwrap();
        run(&mut db).unwrap();
        run(&mut db).unwrap();
        let version: i64 = db
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_SCHEMA_VERSION);
        let tables: Vec<String> = db
            .prepare("SELECT name FROM sqlite_master WHERE type='table'")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_>>()
            .unwrap();
        for required in [
            "workspace",
            "materials",
            "vault",
            "wiki_revisions",
            "chats",
            "turns",
            "memories",
            "mcp_grants",
            "session_summaries",
            "summary_sources",
            "turn_index",
            "wiki_pages",
            "entities",
            "entity_aliases",
            "semantic_mentions",
            "topics",
            "topic_members",
            "knowledge_edges",
            "derivations",
        ] {
            assert!(tables.contains(&required.to_string()), "missing {required}");
        }
    }

    #[test]
    fn rejects_unversioned_nonzero_revision_and_future_schema() {
        let mut db = Connection::open_in_memory().unwrap();
        configure_connection(&db).unwrap();
        db.execute_batch(BASE_SQL).unwrap();
        db.execute("UPDATE workspace SET revision=1", []).unwrap();
        assert!(run(&mut db).is_err());

        let mut future = Connection::open_in_memory().unwrap();
        configure_connection(&future).unwrap();
        future
            .pragma_update(None, "user_version", CURRENT_SCHEMA_VERSION + 1)
            .unwrap();
        assert!(run(&mut future).is_err());
    }
}
