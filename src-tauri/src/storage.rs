//! Local-only session storage. No model credentials or incomplete replies.
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, os::unix::fs::PermissionsExt, path::Path, sync::Mutex};
use tauri::{Manager, State};

const ERROR: &str = "storageError";
type Result<T> = std::result::Result<T, &'static str>;

pub(crate) const CURRENT_SCHEMA_VERSION: i64 = 4;

pub(crate) fn is_hex_id(id: &str, len: usize) -> bool {
    id.len() == len && id.bytes().all(|b| b.is_ascii_hexdigit())
}

pub(crate) fn require_main_window<E>(
    window: &tauri::WebviewWindow,
    err: E,
) -> std::result::Result<(), E> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(err)
    }
}

pub(crate) fn configure_connection(db: &Connection) -> rusqlite::Result<()> {
    db.busy_timeout(std::time::Duration::from_millis(350))?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;")
}

#[derive(Default)]
pub struct Storage(Mutex<Option<Connection>>);

impl Storage {
    pub(crate) fn with_db<T, E: Copy>(
        &self,
        window: &tauri::WebviewWindow,
        err: E,
        f: impl FnOnce(&Connection) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, E> {
        require_main_window(window, err)?;
        let guard = self.0.lock().map_err(|_| err)?;
        f(guard.as_ref().ok_or(err)?)
    }

    pub(crate) fn with_db_mut<T, E>(
        &self,
        window: &tauri::WebviewWindow,
        on_window_err: impl FnOnce() -> E,
        on_lock_err: impl FnOnce() -> E,
        on_missing_err: impl FnOnce() -> E,
        f: impl FnOnce(&mut Connection) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, E> {
        if window.label() != "main" {
            return Err(on_window_err());
        }
        let mut guard = self.0.lock().map_err(|_| on_lock_err())?;
        f(guard.as_mut().ok_or_else(on_missing_err)?)
    }

    pub(crate) fn lock_opt<T, E: Copy>(
        &self,
        err: E,
        f: impl FnOnce(&Option<Connection>) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, E> {
        let guard = self.0.lock().map_err(|_| err)?;
        f(&guard)
    }
}

pub(crate) fn open(dir: &Path) -> Result<Connection> {
    fs::create_dir_all(dir).map_err(|_| ERROR)?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(|_| ERROR)?;
    initialize(Connection::open(dir.join("pudding.sqlite3")).map_err(|_| ERROR)?)
}

pub(crate) fn initialize(mut db: Connection) -> Result<Connection> {
    configure_connection(&db).map_err(|_| ERROR)?;
    db.pragma_update(None, "journal_mode", "WAL")
        .map_err(|_| ERROR)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS workspace(
            singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, state TEXT NOT NULL);
        INSERT OR IGNORE INTO workspace VALUES(1,0,'{}');
        CREATE TABLE IF NOT EXISTS materials(
            id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, body BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS vault(
            singleton INTEGER PRIMARY KEY CHECK(singleton=1), root TEXT NOT NULL,
            identity TEXT NOT NULL, token TEXT NOT NULL, skipped INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS vault_files(
            source TEXT PRIMARY KEY REFERENCES materials(id) ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS vault_exports(
            page TEXT PRIMARY KEY, filename TEXT NOT NULL, hash TEXT NOT NULL,
            updated INTEGER NOT NULL DEFAULT(unixepoch()));
        CREATE TABLE IF NOT EXISTS wiki_revisions(
            page TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
            created INTEGER NOT NULL DEFAULT(unixepoch()), PRIMARY KEY(page,version));
        CREATE TABLE IF NOT EXISTS wiki(
            source TEXT PRIMARY KEY REFERENCES materials(id) ON DELETE CASCADE,
            model TEXT NOT NULL, entries TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS chats(id INTEGER PRIMARY KEY,draft TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS turns(
            chat INTEGER REFERENCES chats(id) ON DELETE CASCADE,
            step INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(chat,step));").map_err(|_|ERROR)?;
    crate::memory::initialize(&mut db).map_err(|_| ERROR)?;
    Ok(db)
}

pub(crate) fn read(db: &mut Connection) -> Result<Value> {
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

fn write(db: &mut Connection, patch: Patch) -> Result<()> {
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

#[tauri::command]
pub async fn load_workspace(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
) -> Result<Value> {
    require_main_window(&window, ERROR)?;
    let dir = window
        .state::<crate::backup::Paths>()
        .active()?
        .join("workspace-m1");
    let mut db = storage.0.lock().map_err(|_| ERROR)?;
    if db.is_none() {
        *db = Some(open(&dir)?);
    }
    read(db.as_mut().ok_or(ERROR)?)
}

#[tauri::command]
pub async fn save_workspace(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
    patch: Patch,
) -> Result<()> {
    storage.with_db_mut(&window, || ERROR, || ERROR, || ERROR, |db| write(db, patch))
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
}
