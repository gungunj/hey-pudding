//! Local-only session storage. No model credentials or incomplete replies.
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, os::unix::fs::PermissionsExt, path::Path};

const ERROR: &str = "storageError";
type Result<T> = std::result::Result<T, &'static str>;

pub const CURRENT_SCHEMA_VERSION: i64 = 8;

pub fn is_hex_id(id: &str, len: usize) -> bool {
    id.len() == len && id.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn configure_connection(db: &Connection) -> rusqlite::Result<()> {
    db.busy_timeout(std::time::Duration::from_millis(350))?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;")
}

pub fn open(dir: &Path) -> Result<Connection> {
    fs::create_dir_all(dir).map_err(|_| ERROR)?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(|_| ERROR)?;
    initialize(Connection::open(dir.join("pudding.sqlite3")).map_err(|_| ERROR)?)
}

pub fn initialize(mut db: Connection) -> Result<Connection> {
    configure_connection(&db).map_err(|_| ERROR)?;
    db.pragma_update(None, "journal_mode", "WAL")
        .map_err(|_| ERROR)?;
    crate::migrations::run(&mut db).map_err(|_| ERROR)?;
    Ok(db)
}

pub fn read(db: &mut Connection) -> Result<Value> {
    let tx = db.transaction().map_err(|_| ERROR)?;
    let (revision, data): (i64, String) = tx
        .query_row("SELECT revision,state FROM workspace", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(|_| ERROR)?;
    let mut state: Value = serde_json::from_str(&data).map_err(|_| ERROR)?;
    if !state.is_object() || state.get("memories").is_some() || state.get("trip").is_some() {
        return Err(ERROR);
    }
    let scope = crate::memory::service::selected(&tx).map_err(|_| ERROR)?;
    crate::memory::service::expire(&tx, &scope).map_err(|_| ERROR)?;
    crate::memory::project(&tx, &mut state).map_err(|_| ERROR)?;
    let mut chats = vec![];
    let mut stmt = tx
        .prepare("SELECT id,draft,scope_id FROM chats")
        .map_err(|_| ERROR)?;
    let mut turns = tx
        .prepare("SELECT body FROM turns WHERE chat=? ORDER BY step")
        .map_err(|_| ERROR)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|_| ERROR)?;
    for row in rows {
        let (id, draft, scope) = row.map_err(|_| ERROR)?;
        let mut messages = vec![];
        for body in turns
            .query_map([id], |row| row.get::<_, String>(0))
            .map_err(|_| ERROR)?
        {
            messages
                .push(serde_json::from_str::<Value>(&body.map_err(|_| ERROR)?).map_err(|_| ERROR)?);
        }
        chats.push(json!({"id":id,"scope":scope,"draft":draft,"turns":messages}));
    }
    Ok(json!({"revision":revision,"chats":chats,"state":state}))
}

#[derive(Deserialize)]
struct Change {
    scope: Option<String>,
    id: i64,
    draft: String,
    offset: i64,
    turns: Vec<Value>,
}
#[derive(Deserialize)]
pub struct Patch {
    revision: i64,
    state: Value,
    changes: Vec<Change>,
    removed: Vec<i64>,
    memory: Vec<crate::memory::Change>,
}

pub fn write(db: &mut Connection, patch: Patch) -> Result<()> {
    let tx = db.transaction().map_err(|_| ERROR)?;
    if !patch.state.is_object()
        || patch.state.get("memories").is_some()
        || patch.state.get("trip").is_some()
    {
        return Err(ERROR);
    }
    // A stale window must not overwrite a newer session.
    if tx
        .execute(
            "UPDATE workspace SET revision=revision+1,state=? WHERE revision=?",
            params![patch.state.to_string(), patch.revision],
        )
        .map_err(|_| ERROR)?
        != 1
    {
        return Err("storageConflict");
    }
    for id in patch.removed {
        tx.execute("DELETE FROM chats WHERE id=?", [id])
            .map_err(|_| ERROR)?;
    }
    let mut added = std::collections::HashSet::new();
    for chat in patch.changes {
        if tx
            .execute(
                "INSERT INTO chats(id,draft,scope_id) SELECT ?,?,id FROM memory_scopes WHERE id=?
            ON CONFLICT(id) DO UPDATE SET draft=excluded.draft WHERE scope_id=excluded.scope_id",
                params![
                    chat.id,
                    chat.draft,
                    chat.scope.as_deref().unwrap_or("personal")
                ],
            )
            .map_err(|_| ERROR)?
            != 1
        {
            return Err(ERROR);
        }
        for (index, turn) in chat.turns.iter().enumerate() {
            added.insert((chat.id, chat.offset + index as i64));
            tx.execute(
                "INSERT INTO turns VALUES(?,?,?)",
                params![chat.id, chat.offset + index as i64, turn.to_string()],
            )
            .map_err(|_| ERROR)?;
        }
    }
    crate::memory::apply(&tx, patch.memory, &added).map_err(|_| ERROR)?;
    tx.commit().map_err(|_| ERROR)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn patch(revision: i64, memory: Value) -> Patch {
        serde_json::from_value(json!({
            "revision": revision, "state":{"selected":0,"order":[0],"nextId":1},
            "memory":memory, "changes":[], "removed":[]
        }))
        .unwrap()
    }

    fn turn(question: &str) -> Change {
        Change {
            scope: None,
            id: 0,
            offset: 0,
            draft: "next".into(),
            turns: vec![json!({"question":question,"answer":"ok","created":123})],
        }
    }

    fn count(db: &Connection, sql: &str) -> i64 {
        db.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn personal_memory_round_trip_shared_source_and_forgetting() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        let source = json!({"chat":0,"step":0});
        let mut initial = patch(
            0,
            json!([
                {"action":"store","id":"0-0-0","category":"decision","text":"数据库采用 SQLite","source":source},
                {"action":"store","id":"0-0-1","category":"event","text":"待办：发布","source":source},
                {"action":"store","id":"0-0-2","category":"preference","text":"我喜欢蓝色","source":source}
            ]),
        );
        initial
            .changes
            .push(turn("数据库采用 SQLite。待办：发布。我喜欢蓝色"));
        write(&mut db, initial).unwrap();
        assert_eq!(count(&db, "SELECT count(*) FROM memory_sources"), 1);
        assert_eq!(count(&db,"SELECT count(*) FROM memory_evidence WHERE observed_at=123 AND json_extract(locator,'$.role')='user'"),3);
        assert_eq!(
            count(
                &db,
                "SELECT count(*) FROM memories_fts WHERE memories_fts MATCH '数据库'"
            ),
            1
        );
        assert_eq!(count(&db,"SELECT count(*) FROM workspace WHERE json_type(state,'$.memories') IS NULL AND json_type(state,'$.trip') IS NULL"),1);
        let mut second = open(dir.path()).unwrap();
        write(
            &mut second,
            patch(
                1,
                json!([{"action":"move","expectedVersion":1,"id":"0-0-1","due":"2099-03-01","zone":"Asia/Shanghai"}]),
            ),
        )
        .unwrap();
        let mut draft = patch(2, json!([]));
        draft.changes.push(Change {
            scope: None,
            id: 0,
            offset: 1,
            draft: "edited".into(),
            turns: vec![],
        });
        write(&mut db, draft).unwrap();
        assert_eq!(
            count(&db, "SELECT version FROM memories WHERE id='0-0-1'"),
            2
        );
        let before = read(&mut db).unwrap();
        assert_eq!(before["state"]["memories"][0]["category"], "preference");
        assert_eq!(before["state"]["memories"][1]["due"], "2099-03-01");
        assert_eq!(before["state"]["memories"][2]["source"], source);
        write(
            &mut db,
            patch(
                3,
                json!([{"action":"forget","expectedVersion":1,"id":"0-0-0"}]),
            ),
        )
        .unwrap();
        let replay = patch(
            4,
            json!([{"action":"store","id":"0-0-0","category":"decision","text":"数据库采用 SQLite","source":source}]),
        );
        assert_eq!(write(&mut db, replay), Err(ERROR));
        drop(db);
        drop(second);
        let mut db = open(dir.path()).unwrap();
        let after = read(&mut db).unwrap();
        assert_eq!(after["chats"], before["chats"]);
        assert_eq!(after["state"]["memories"].as_array().unwrap().len(), 2);
        assert_eq!(
            count(
                &db,
                "SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'sqlite'"
            ),
            0
        );
        assert_eq!(count(&db, "SELECT count(*) FROM memory_evidence"), 2);
    }

    #[test]
    fn switching_projects_and_deleting_a_chat_preserves_other_scopes_on_restart() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        db.execute(
            "INSERT INTO memory_scopes(id,kind,label,salt) VALUES('atlas','project','Atlas',hex(randomblob(32)))",
            [],
        ).unwrap();
        let mut personal = patch(
            0,
            json!([{"action":"store","id":"0-0-0","category":"preference",
            "text":"我喜欢蓝色","source":{"chat":0,"step":0}}]),
        );
        personal.changes.push(turn("我喜欢蓝色"));
        write(&mut db, personal).unwrap();

        let mut project = patch(
            1,
            json!([{"action":"store","id":"1-0-0","category":"decision",
            "text":"我们决定使用 SQLite","source":{"chat":1,"step":0}}]),
        );
        project.state = json!({"selected":1,"order":[1,0],"nextId":2});
        project.changes.push(Change {
            scope: Some("atlas".into()),
            id: 1,
            ..turn("我们决定使用 SQLite")
        });
        write(&mut db, project).unwrap();
        drop(db);
        let mut db = open(dir.path()).unwrap();
        let atlas = read(&mut db).unwrap();
        assert_eq!(atlas["state"]["memories"].as_array().unwrap().len(), 1);
        assert_eq!(atlas["state"]["memories"][0]["id"], "1-0-0");

        let mut replace = patch(2, json!([]));
        replace.removed.push(1);
        replace.state = json!({"selected":2,"order":[2,0],"nextId":3});
        replace.changes.push(Change {
            scope: Some("atlas".into()),
            id: 2,
            draft: String::new(),
            offset: 0,
            turns: vec![],
        });
        write(&mut db, replace).unwrap();
        assert_eq!(read(&mut db).unwrap()["state"]["memories"], json!([]));
        let mut back = patch(3, json!([]));
        back.state = json!({"selected":0,"order":[2,0],"nextId":3});
        write(&mut db, back).unwrap();
        drop(db);
        let mut db = open(dir.path()).unwrap();
        let restored = read(&mut db).unwrap();
        assert_eq!(restored["state"]["memories"].as_array().unwrap().len(), 1);
        assert_eq!(restored["state"]["memories"][0]["id"], "0-0-0");
        let personal = restored["chats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == 0)
            .unwrap();
        assert_eq!(personal["draft"], "next");
        assert_eq!(personal["turns"][0]["question"], "我喜欢蓝色");
    }

    #[test]
    fn broken_memory_rolls_back_turn_and_revision() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        let before = read(&mut db).unwrap();
        for (step, due, zone) in [
            (1, "2099-03-01", "UTC"),
            (0, "2099-02-30", "UTC"),
            (0, "2099-03-01", "Invalid"),
        ] {
            let mut bad = patch(
                0,
                json!([{"action":"store","category":"event","text":"Task: review",
                "id":format!("0-{step}-0"),"source":{"chat":0,"step":step},"due":due,"zone":zone}]),
            );
            bad.changes.push(turn("Task: review"));
            assert_eq!(write(&mut db, bad), Err(ERROR));
            assert_eq!(read(&mut db).unwrap(), before);
            assert_eq!(count(&db, "SELECT count(*) FROM memories_fts"), 0);
        }
        let mut old = patch(0, json!([]));
        old.state["memories"] = json!([]);
        assert_eq!(write(&mut db, old), Err(ERROR));
    }

    fn turn_changes(db: &mut Connection, step: i64) -> Value {
        crate::memory::service::execute_desktop(
            db,
            &json!({"action":"turn_context","scope_id":"personal","chat":0,"step":step}),
        )
        .unwrap()["changes"]
            .clone()
    }

    #[test]
    fn pending_trip_does_not_claim_the_next_skipped_or_unrelated_turn() {
        for skipped in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let mut db = open(dir.path()).unwrap();
            let mut initial = patch(
                0,
                json!([{"action":"trip","source":{"chat":0,"step":0},
                    "start":"2099-01-01","end":"2099-01-02","zone":"UTC",
                    "routeOpen":true,"confirmed":false,"askedAt":0}]),
            );
            initial.changes.push(turn("Coastal trip"));
            write(&mut db, initial).unwrap();
            let mut next = patch(1, json!([]));
            let mut reply = turn("Other topic");
            reply.offset = 1;
            reply.turns[0]["noRecord"] = json!(skipped);
            next.changes.push(reply);
            write(&mut db, next).unwrap();
            assert_eq!(turn_changes(&mut db, 0)[0]["change_kind"], "pending");
            assert_eq!(turn_changes(&mut db, 1), json!([]));
        }
    }

    #[test]
    fn trip_undo_is_bound_to_the_write_and_never_targets_a_later_manual_edit() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        let trip = |version: Option<i64>, start: &str| {
            json!([{"action":"trip","version":version,"source":{"chat":0,"step":0},
                "start":start,"end":"2099-01-09","zone":"UTC",
                "routeOpen":true,"confirmed":version.is_some(),"askedAt":0}])
        };
        let mut initial = patch(0, trip(None, "2099-01-01"));
        initial.changes.push(turn("Coastal trip"));
        write(&mut db, initial).unwrap();
        let mut confirm = patch(1, trip(Some(1), "2099-01-01"));
        confirm.changes.push(Change { offset: 1, ..turn("yes") });
        write(&mut db, confirm).unwrap();
        assert!(turn_changes(&mut db, 0)[0]["undo_seq"].is_null());
        let confirmation = turn_changes(&mut db, 1);
        assert!(confirmation[0]["undo_seq"].is_number());
        assert_eq!(confirmation[0]["change_kind"], "updated");

        let mut edit = patch(2, trip(Some(2), "2099-01-02"));
        let mut reply = turn("Move trip to January 2");
        reply.offset = 2;
        reply.turns[0]["local"] = json!(true);
        reply.turns[0]["context"] = json!({"tripChangeId":"trip:0:0"});
        edit.changes.push(reply);
        write(&mut db, edit).unwrap();
        let update = turn_changes(&mut db, 2);
        assert!(update[0]["undo_seq"].is_number());
        assert_ne!(update[0]["undo_seq"], confirmation[0]["undo_seq"]);

        write(&mut db, patch(3, trip(Some(3), "2099-01-03"))).unwrap();
        for step in 0..=2 {
            let changes = turn_changes(&mut db, step);
            assert_eq!(changes.as_array().unwrap().len(), 1);
            assert!(changes[0]["undo_seq"].is_null());
            assert!(changes[0]["undo_versions"].is_null());
        }
        let stale = json!({"action":"undo","op_id":"stale","scope_id":"personal",
            "target_seq":update[0]["undo_seq"],"expected_versions":update[0]["undo_versions"]});
        assert!(crate::memory::service::execute_desktop(&mut db, &stale).is_err());
        assert_eq!(read(&mut db).unwrap()["state"]["trip"]["start"], "2099-01-03");
    }

    #[test]
    fn trip_confirmation_conflict_restart_and_source_removal() {
        let dir = tempfile::tempdir().unwrap();
        let trip = |confirmed: bool| {
            json!([{"action":"trip","version":confirmed.then_some(1),"source":{"chat":0,"step":0},
            "start":"2099-01-01","end":"2099-01-02","zone":"Asia/Shanghai",
            "routeOpen":true,"confirmed":confirmed,"askedAt":0}])
        };
        let mut initial = patch(0, trip(false));
        initial.changes.push(turn("去海边旅行"));
        write(&mut open(dir.path()).unwrap(), initial).unwrap();
        let mut db = open(dir.path()).unwrap();
        let data = read(&mut db).unwrap();
        assert_eq!(data["chats"][0]["draft"], "next");
        assert_eq!(data["state"]["trip"]["confirmed"], false);
        assert_eq!(count(&db, "SELECT count(*) FROM memories_fts"), 0);
        assert_eq!(write(&mut db, patch(0, trip(true))), Err("storageConflict"));
        let mut duplicate = patch(1, json!([]));
        duplicate.changes.push(turn("duplicate"));
        assert_eq!(write(&mut db, duplicate), Err(ERROR));
        assert_eq!(read(&mut db).unwrap(), data);
        let mut confirmation = patch(1, trip(true));
        confirmation.changes.push(Change {
            offset: 1,
            ..turn("yes")
        });
        write(&mut db, confirmation).unwrap();
        assert_eq!(count(&db, "SELECT count(*) FROM memories_fts"), 1);
        let saved = read(&mut db).unwrap();
        assert_eq!(saved["state"]["trip"]["confirmed"], true);
        assert_eq!(saved["state"]["trip"]["askedAt"], 0);
        let mut remove = patch(2, json!([]));
        remove.removed.push(0);
        write(&mut db, remove).unwrap();
        for table in [
            "turns",
            "memory_sources",
            "memory_evidence",
            "memory_events",
            "memories_fts",
        ] {
            assert_eq!(
                count(&db, &format!("SELECT count(*) FROM {table}")),
                0,
                "{table}"
            );
        }
        assert!(read(&mut db).unwrap()["state"].get("trip").is_none());
    }

    #[test]
    fn no_record_turn_saves_chat_but_rejects_rule_memory_and_trip_writes() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        let no_record_turn = Change {
            scope: None,
            id: 0,
            offset: 0,
            draft: String::new(),
            turns: vec![json!({"question":"我们决定使用 SQLite","answer":"ok","created":1,"noRecord":true})],
        };
        let mut bad_store = patch(
            0,
            json!([{"action":"store","id":"0-0-0","category":"decision","text":"我们决定使用 SQLite","source":{"chat":0,"step":0}}]),
        );
        bad_store.changes.push(Change {
            scope: None,
            id: 0,
            offset: 0,
            draft: String::new(),
            turns: vec![json!({"question":"我们决定使用 SQLite","answer":"ok","created":1,"noRecord":true})],
        });
        assert_eq!(write(&mut db, bad_store), Err(ERROR));

        let mut bad_trip = patch(
            0,
            json!([{"action":"trip","version":null,"source":{"chat":0,"step":0},
            "start":"2099-01-01","end":"2099-01-02","zone":"Asia/Shanghai",
            "routeOpen":true,"confirmed":false,"askedAt":0}]),
        );
        bad_trip.changes.push(Change {
            scope: None,
            id: 0,
            offset: 0,
            draft: String::new(),
            turns: vec![json!({"question":"去海边旅行","answer":"ok","created":1,"noRecord":true})],
        });
        assert_eq!(write(&mut db, bad_trip), Err(ERROR));

        let mut ok_chat = patch(0, json!([]));
        ok_chat.changes.push(no_record_turn);
        write(&mut db, ok_chat).unwrap();
        assert_eq!(count(&db, "SELECT count(*) FROM turns"), 1);
        assert_eq!(count(&db, "SELECT count(*) FROM memories"), 0);
    }
}
