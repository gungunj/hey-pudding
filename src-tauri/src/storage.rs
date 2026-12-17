//! Local-only session storage. No model credentials or incomplete replies.
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, os::unix::fs::PermissionsExt, path::Path, sync::Mutex};
use tauri::{Manager, State};

const ERROR: &str = "storageError";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default)]
pub struct Storage(pub(crate) Mutex<Option<Connection>>);

pub(crate) fn open(dir: &Path) -> Result<Connection> {
    fs::create_dir_all(dir).map_err(|_| ERROR)?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(|_| ERROR)?;
    let db = Connection::open(dir.join("pudding.sqlite3")).map_err(|_| ERROR)?;
    db.execute_batch("PRAGMA foreign_keys=ON;
        PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS workspace(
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
    Ok(db)
}

fn read(db: &mut Connection) -> Result<Value> {
    let tx = db.transaction().map_err(|_| ERROR)?;
    let (revision, data): (i64, String) = tx
        .query_row("SELECT revision,state FROM workspace", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(|_| ERROR)?;
    let state: Value = serde_json::from_str(&data).map_err(|_| ERROR)?;
    let mut chats = vec![];
    let mut stmt = tx
        .prepare("SELECT id,draft FROM chats")
        .map_err(|_| ERROR)?;
    let mut turns = tx
        .prepare("SELECT body FROM turns WHERE chat=? ORDER BY step")
        .map_err(|_| ERROR)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|_| ERROR)?;
    for row in rows {
        let (id, draft) = row.map_err(|_| ERROR)?;
        let mut messages = vec![];
        for body in turns
            .query_map([id], |row| row.get::<_, String>(0))
            .map_err(|_| ERROR)?
        {
            messages
                .push(serde_json::from_str::<Value>(&body.map_err(|_| ERROR)?).map_err(|_| ERROR)?);
        }
        chats.push(json!({"id":id,"draft":draft,"turns":messages}));
    }
    Ok(json!({"revision":revision,"chats":chats,"state":state}))
}

#[derive(Deserialize)]
struct Change {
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
}

fn write(db: &mut Connection, patch: Patch) -> Result<()> {
    let tx = db.transaction().map_err(|_| ERROR)?;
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
    for chat in patch.changes {
        tx.execute("INSERT INTO chats(id,draft) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET draft=excluded.draft",
            params![chat.id,chat.draft]).map_err(|_|ERROR)?;
        for (index, turn) in chat.turns.iter().enumerate() {
            tx.execute(
                "INSERT INTO turns VALUES(?,?,?)",
                params![chat.id, chat.offset + index as i64, turn.to_string()],
            )
            .map_err(|_| ERROR)?;
        }
    }
    tx.commit().map_err(|_| ERROR)
}

#[tauri::command]
pub async fn load_workspace(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
) -> Result<Value> {
    if window.label() != "main" {
        return Err(ERROR);
    }
    let dir = window
        .path()
        .app_data_dir()
        .map_err(|_| ERROR)?
        .join("workspace");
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
    if window.label() != "main" {
        return Err(ERROR);
    }
    let mut db = storage.0.lock().map_err(|_| ERROR)?;
    write(db.as_mut().ok_or(ERROR)?, patch)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn memories_survive_restart_and_forgetting_keeps_turns() {
        let dir = tempfile::tempdir().unwrap();
        let records = json!([{"id":"0-0-0","category":"decision","source":{"chat":0,"step":0},"text":"We chose Rust"}]);
        let patch = |revision, memories: Value, changes| Patch {
            revision,
            state: json!({"memories":memories,"selected":0,"order":[0],"nextId":1}),
            changes,
            removed: vec![],
        };
        let chat = Change {
            id: 0,
            offset: 0,
            draft: String::new(),
            turns: vec![json!({"question":"We chose Rust","answer":"ok"})],
        };
        write(
            &mut open(dir.path()).unwrap(),
            patch(0, records.clone(), vec![chat]),
        )
        .unwrap();
        let mut db = open(dir.path()).unwrap();
        let before = read(&mut db).unwrap();
        assert_eq!(before["state"]["memories"], records);
        write(&mut db, patch(1, json!([]), vec![])).unwrap();
        drop(db);
        let after = read(&mut open(dir.path()).unwrap()).unwrap();
        assert_eq!(after["chats"], before["chats"]);
        assert_eq!(after["state"]["memories"], json!([]));
    }

    #[test]
    fn restart_conflict_and_removal() {
        let dir = tempfile::tempdir().unwrap();
        let initial = || Patch {
            revision: 0,
            state: json!({"selected":2,"trip":{"chat":2,"step":0}}),
            removed: vec![],
            changes: vec![Change {
                id: 2,
                draft: "next".into(),
                offset: 0,
                turns: vec![json!({"question":"海边","answer":"ok"})],
            }],
        };
        write(&mut open(dir.path()).unwrap(), initial()).unwrap();
        let mut db = open(dir.path()).unwrap();
        let data = read(&mut db).unwrap();
        assert_eq!(data["chats"][0]["draft"], "next");
        assert_eq!(data["chats"][0]["turns"][0]["question"], "海边");
        assert_eq!(data["state"]["trip"]["chat"], 2);
        assert_eq!(write(&mut db, initial()), Err("storageConflict"));
        let mut duplicate = initial();
        duplicate.revision = 1;
        assert_eq!(write(&mut db, duplicate), Err(ERROR));
        assert_eq!(read(&mut db).unwrap(), data);
        write(
            &mut db,
            Patch {
                revision: 1,
                state: json!({}),
                removed: vec![2],
                changes: vec![],
            },
        )
        .unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM turns", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(read(&mut db).unwrap()["chats"], json!([]));
    }
}
