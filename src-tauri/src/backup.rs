//! Local snapshots. Never replace a database underneath a running connection.
use crate::{
    notes,
    storage::{self, Storage},
};
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Write},
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
};
use tauri::{Manager, WebviewWindow};

const ERROR: &str = "backupError";
const INVALID: &str = "backupInvalid";
const ACTIVE: &str = "active-workspace";
type Result<T> = std::result::Result<T, &'static str>;

pub struct Paths {
    root: PathBuf,
    active: Result<PathBuf>,
}

fn directory(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_dir())
}

fn file(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_file())
}

fn valid(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Paths {
    pub fn new(root: PathBuf) -> Self {
        let active = Self::resolve(&root);
        Self { root, active }
    }

    // Pin both storage locations for the lifetime of this process.
    fn resolve(root: &Path) -> Result<PathBuf> {
        let marker = root.join(ACTIVE);
        match marker.symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(root.to_owned()),
            Ok(m) if m.is_file() => (),
            _ => return Err(INVALID),
        }
        let id = fs::read_to_string(marker).map_err(|_| INVALID)?;
        if !valid(&id) {
            return Err(INVALID);
        }
        let path = root.join(format!("restored-{id}"));
        if !directory(&path)
            || !directory(&path.join("notes"))
            || !directory(&path.join("workspace-m1"))
            || !file(&path.join("workspace-m1/pudding.sqlite3"))
        {
            return Err(INVALID);
        }
        Ok(path)
    }

    pub fn active(&self) -> Result<&Path> {
        self.active.as_deref().map_err(|e| *e)
    }

    fn backups(&self) -> Result<PathBuf> {
        let path = self.root.join("backups");
        if !directory(&path) {
            fs::DirBuilder::new()
                .mode(0o700)
                .create(&path)
                .map_err(|_| ERROR)?;
        }
        Ok(path)
    }
}

fn check(window: &WebviewWindow) -> Result<()> {
    if window.label() != "main" {
        return Err(ERROR);
    }
    Ok(())
}

fn snapshot(dir: &Path, id: &str) -> Result<PathBuf> {
    if !valid(id) {
        return Err(INVALID);
    }
    let path = dir.join(format!("{id}.sqlite3"));
    file(&path).then_some(path).ok_or(INVALID)
}

fn digest(path: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path).map_err(|_| ERROR)?, &mut hash).map_err(|_| ERROR)?;
    Ok(format!("{:x}", hash.finalize()))
}

fn verify(db: &Connection) -> Result<()> {
    let ok: bool = db
        .query_row(
            "SELECT (SELECT user_version FROM pragma_user_version) IN (2,3,4)
        AND (SELECT integrity_check FROM pragma_integrity_check)='ok'
        AND NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)
        AND (SELECT count(*) FROM workspace WHERE singleton=1 AND json_valid(state))=1",
            [],
            |r| r.get(0),
        )
        .map_err(|_| INVALID)?;
    ok.then_some(()).ok_or(INVALID)
}

fn capture(db: &Connection, notes_dir: &Path, dir: &Path) -> Result<String> {
    let lock = File::open(notes_dir).map_err(|_| ERROR)?;
    lock.lock_shared().map_err(|_| ERROR)?;
    let tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| ERROR)?;
    db.backup("main", tmp.path(), rusqlite::backup::NO_PROGRESS)
        .map_err(|_| ERROR)?;
    let mut copy = Connection::open(tmp.path()).map_err(|_| ERROR)?;
    copy.pragma_update(None, "journal_mode", "DELETE")
        .map_err(|_| ERROR)?;
    let tx = copy.transaction().map_err(|_| ERROR)?;
    tx.execute_batch("DELETE FROM mcp_grants; DELETE FROM mcp_shares; CREATE TABLE backup_notes(id TEXT PRIMARY KEY, body TEXT NOT NULL);")
        .map_err(|_| ERROR)?;
    for (id, body) in notes::list(notes_dir)? {
        tx.execute("INSERT INTO backup_notes VALUES(?,?)", params![id, body])
            .map_err(|_| ERROR)?;
    }
    tx.commit().map_err(|_| ERROR)?;
    verify(&copy)?;
    drop(copy);
    tmp.as_file().sync_all().map_err(|_| ERROR)?;
    let id = digest(tmp.path())?;
    let dest = dir.join(format!("{id}.sqlite3"));
    if !file(&dest) || digest(&dest)? != id {
        tmp.persist_noclobber(dest).map_err(|_| ERROR)?;
    }
    Ok(id)
}

#[derive(serde::Serialize)]
pub struct Entry {
    id: String,
    created: i64,
    bytes: u64,
}

#[tauri::command]
pub async fn list_backups(window: WebviewWindow) -> Result<Vec<Entry>> {
    check(&window)?;
    let dir = window.state::<Paths>().backups()?;
    let mut entries = Vec::new();
    for item in fs::read_dir(dir).map_err(|_| ERROR)? {
        let path = item.map_err(|_| ERROR)?.path();
        let Some(id) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_suffix(".sqlite3"))
        else {
            continue;
        };
        if !valid(id) || !file(&path) {
            continue;
        }
        let meta = path.metadata().map_err(|_| ERROR)?;
        let time: chrono::DateTime<chrono::Utc> = meta.modified().map_err(|_| ERROR)?.into();
        entries.push(Entry {
            id: id.into(),
            created: time.timestamp_millis(),
            bytes: meta.len(),
        });
    }
    entries.sort_by_key(|e| std::cmp::Reverse(e.created));
    Ok(entries)
}

#[tauri::command]
pub async fn create_backup(window: WebviewWindow) -> Result<String> {
    check(&window)?;
    let storage = window.state::<Storage>();
    let guard = storage.0.lock().map_err(|_| ERROR)?;
    capture(
        guard.as_ref().ok_or(ERROR)?,
        &notes::library(&window)?,
        &window.state::<Paths>().backups()?,
    )
}

#[tauri::command]
pub async fn delete_backup(window: WebviewWindow, id: String) -> Result<()> {
    check(&window)?;
    let dir = window.state::<Paths>().backups()?;
    fs::remove_file(snapshot(&dir, &id)?).map_err(|_| ERROR)
}

fn unpack(db: &Connection, dir: &Path) -> Result<()> {
    fs::DirBuilder::new()
        .mode(0o700)
        .create(dir)
        .map_err(|_| ERROR)?;
    let mut stmt = db
        .prepare("SELECT id,body FROM backup_notes")
        .map_err(|_| INVALID)?;
    let mut rows = stmt.query([]).map_err(|_| INVALID)?;
    while let Some(row) = rows.next().map_err(|_| INVALID)? {
        let id: String = row.get(0).map_err(|_| INVALID)?;
        let body: String = row.get(1).map_err(|_| INVALID)?;
        if !notes::valid(&id) {
            return Err(INVALID);
        }
        let mut note = File::create_new(dir.join(format!("{id}.md"))).map_err(|_| ERROR)?;
        note.write_all(body.as_bytes())
            .and_then(|_| note.sync_all())
            .map_err(|_| ERROR)?;
    }
    Ok(())
}

// Match the session restore invariants before publishing a new workspace.
fn validate_workspace(data: &serde_json::Value) -> Result<()> {
    use std::collections::HashSet;
    let chats = data["chats"].as_array().ok_or(INVALID)?;
    if data["revision"] == 0 && chats.is_empty() {
        return Ok(());
    }
    let state = &data["state"];
    let next = state["nextId"].as_u64().ok_or(INVALID)?;
    let selected = state["selected"].as_u64().ok_or(INVALID)?;
    let mut ids = HashSet::new();
    for chat in chats {
        let id = chat["id"].as_u64().ok_or(INVALID)?;
        if id >= next || !ids.insert(id) {
            return Err(INVALID);
        }
    }
    if !ids.contains(&selected) {
        return Err(INVALID);
    }
    for id in state["order"].as_array().ok_or(INVALID)? {
        if !ids.remove(&id.as_u64().ok_or(INVALID)?) {
            return Err(INVALID);
        }
    }
    ids.is_empty().then_some(()).ok_or(INVALID)
}

fn stage(root: &Path, dir: &Path, id: &str) -> Result<tempfile::TempDir> {
    let source = snapshot(dir, id)?;
    let staged = tempfile::tempdir_in(root).map_err(|_| ERROR)?;
    let workspace = staged.path().join("workspace-m1");
    fs::create_dir(&workspace).map_err(|_| ERROR)?;
    let path = workspace.join("pudding.sqlite3");
    fs::copy(source, &path).map_err(|_| ERROR)?;
    if digest(&path)? != id {
        return Err(INVALID);
    }
    let copy = Connection::open(&path).map_err(|_| INVALID)?;
    verify(&copy)?;
    unpack(&copy, &staged.path().join("notes"))?;
    // Preserve captured material, never replay a mount or export permission.
    copy.execute_batch(
        "PRAGMA secure_delete=ON; DROP TABLE backup_notes;
        DELETE FROM vault_exports; DELETE FROM vault_files; DELETE FROM vault;",
    )
    .map_err(|_| INVALID)?;
    drop(copy);
    let mut restored = storage::open(&workspace)?;
    restored
        .execute_batch("DELETE FROM mcp_grants; DELETE FROM mcp_shares;")
        .map_err(|_| INVALID)?;
    validate_workspace(&storage::read(&mut restored).map_err(|_| INVALID)?)?;
    verify(&restored)?;
    Ok(staged)
}

fn activate(root: &Path, staged: tempfile::TempDir) -> Result<()> {
    let id = format!(
        "{:x}",
        Sha256::digest(staged.path().as_os_str().as_encoded_bytes())
    );
    let dest = root.join(format!("restored-{id}"));
    let mut marker = tempfile::NamedTempFile::new_in(root).map_err(|_| ERROR)?;
    marker
        .write_all(id.as_bytes())
        .and_then(|_| marker.as_file().sync_all())
        .map_err(|_| ERROR)?;
    if dest.try_exists().map_err(|_| ERROR)? {
        return Err(ERROR);
    }
    fs::rename(staged.path(), &dest).map_err(|_| ERROR)?;
    let _ = staged.keep();
    // The only switch point. The old workspace is left intact even on failure.
    marker.persist(root.join(ACTIVE)).map_err(|_| ERROR)?;
    Ok(())
}

#[tauri::command]
pub async fn restore_backup(window: WebviewWindow, id: String, recovery: bool) -> Result<()> {
    check(&window)?;
    let paths = window.state::<Paths>();
    let dir = paths.backups()?;
    let staged = stage(&paths.root, &dir, &id)?;
    let storage = window.state::<Storage>();
    let guard = storage.0.lock().map_err(|_| ERROR)?;
    if Paths::resolve(&paths.root) != paths.active {
        return Err(ERROR);
    }
    // Recovery is explicitly confirmed when the desktop could not load state.
    // The old directory is retained regardless of whether a snapshot is possible.
    if !recovery {
        capture(
            guard.as_ref().ok_or(ERROR)?,
            &notes::library(&window)?,
            &dir,
        )?;
    }
    activate(&paths.root, staged)?;
    drop(guard);
    window.app_handle().request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restored_chats_must_be_reachable_exactly_once() {
        use serde_json::json;
        let mut data = json!({"revision":3,"chats":[{"id":2},{"id":5}],
            "state":{"selected":5,"nextId":6,"order":[5,2]}});
        validate_workspace(&data).unwrap();
        for order in [json!([2, 2]), json!([5]), json!([2, 8])] {
            data["state"]["order"] = order;
            assert_eq!(validate_workspace(&data), Err(INVALID));
        }
        data["state"]["order"] = json!([2, 5]);
        data["state"]["selected"] = json!(9);
        assert_eq!(validate_workspace(&data), Err(INVALID));
    }

    #[test]
    fn backup_identifiers_are_content_hashes_only() {
        assert!(valid(&"a1".repeat(32)));
        for id in [
            "",
            "../notes",
            "backup.sqlite3",
            &"a".repeat(63),
            &"z".repeat(64),
        ] {
            assert!(!valid(id));
        }
    }

    #[test]
    fn rejects_damaged_state_unknown_schema_and_orphaned_rows() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "PRAGMA foreign_keys=OFF;
            CREATE TABLE workspace(singleton INTEGER PRIMARY KEY, state TEXT);
            CREATE TABLE child(id INTEGER REFERENCES workspace(singleton));
            INSERT INTO workspace VALUES(1,'{}');",
        )
        .unwrap();
        assert_eq!(verify(&db), Err(INVALID));
        db.execute_batch("PRAGMA user_version=2;").unwrap();
        verify(&db).unwrap();
        db.execute_batch("INSERT INTO child VALUES(2);").unwrap();
        assert_eq!(verify(&db), Err(INVALID));
        db.execute_batch("DELETE FROM child; UPDATE workspace SET state='[';")
            .unwrap();
        assert_eq!(verify(&db), Err(INVALID));
    }
}
