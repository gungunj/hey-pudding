//! One explicitly selected read-only vault. Paths never come from the WebView.
use super::materials::pick;
use crate::storage::Storage;
use rusqlite::{params, Connection, OptionalExtension};
use rustix::{
    fs::{mkdirat, open, openat, renameat, statat, unlinkat, AtFlags, Dir, FileType, Mode, OFlags},
    io::Errno,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{Read, Write},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};
use tauri::{State, WebviewWindow};

type Result<T> = std::result::Result<T, &'static str>;
const ERROR: &str = "vaultError";
const LIMIT: &str = "vaultLimit";
const CONFLICT: &str = "vaultChanged";

fn with_db<T>(
    window: &WebviewWindow,
    storage: &Storage,
    f: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    storage.with_db(window, ERROR, f)
}
const MAX_FILE: u64 = 16 * 1024 * 1024;
const MAX_TOTAL: usize = 128 * 1024 * 1024;

#[derive(Serialize, Debug)]
pub struct Status {
    name: String,
    token: String,
    count: i64,
    skipped: i64,
    exported: i64,
}
#[derive(Deserialize, Debug, Clone)]
pub struct ExportPage {
    page: String,
    title: String,
    body: String,
}
#[derive(Serialize, Debug, Default, PartialEq, Eq)]
pub struct ExportReport {
    written: usize,
    unchanged: usize,
    conflicts: Vec<String>,
}
#[derive(Serialize, Debug, Default, PartialEq, Eq)]
pub struct UndoReport {
    removed: usize,
    preserved: usize,
}
struct Root {
    path: PathBuf,
    identity: String,
    token: Option<String>,
}
#[derive(Default)]
struct Snapshot {
    files: HashMap<String, (String, Vec<u8>)>,
    skipped: i64,
    bytes: usize,
    visited: usize,
}

fn identity(dir: &File) -> Result<String> {
    let meta = dir.metadata().map_err(|_| ERROR)?;
    Ok(format!("{}:{}", meta.dev(), meta.ino()))
}

fn directory(path: &Path) -> Result<File> {
    open(
        path,
        OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::RDONLY | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map(File::from)
    .map_err(|_| ERROR)
}
impl Root {
    fn selected(path: PathBuf) -> Result<Self> {
        if path.file_name().is_none() || path.to_str().is_none() {
            return Err(ERROR);
        }
        let identity = identity(&directory(&path)?)?;
        Ok(Self {
            path,
            identity,
            token: None,
        })
    }
    fn scan(&self) -> Result<Snapshot> {
        let dir = directory(&self.path)?;
        if identity(&dir)? != self.identity {
            return Err(CONFLICT);
        }
        let mut snapshot = Snapshot::default();
        snapshot.walk(&dir, "", 0, &self.identity)?;
        Ok(snapshot)
    }
}

impl Snapshot {
    // Open every child relative to its already-open parent. Never follow links,
    // including when a file or directory is swapped during enumeration.
    fn walk(&mut self, dir: &File, prefix: &str, depth: usize, root: &str) -> Result<()> {
        if depth > 64 {
            return Err(LIMIT);
        }
        let entries = Dir::read_from(dir).map_err(|_| ERROR)?;
        for entry in entries {
            let entry = entry.map_err(|_| ERROR)?;
            let Ok(name) = entry.file_name().to_str() else {
                self.skipped += 1;
                continue;
            };
            if name.starts_with('.') || name.eq_ignore_ascii_case("Pudding") {
                continue;
            }
            self.visited += 1;
            if self.visited > 100_000 {
                return Err(LIMIT);
            }
            let stat = statat(dir, name, AtFlags::SYMLINK_NOFOLLOW).map_err(|_| ERROR)?;
            let kind = FileType::from_raw_mode(stat.st_mode);
            let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
            if kind == FileType::Directory {
                let child = File::from(
                    openat(dir, name, flags | OFlags::DIRECTORY, Mode::empty())
                        .map_err(|_| ERROR)?,
                );
                self.walk(&child, &format!("{prefix}{name}/"), depth + 1, root)?;
                continue;
            }
            if kind != FileType::RegularFile
                || !name.rsplit_once('.').is_some_and(|(_, ext)| {
                    ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown")
                })
            {
                continue;
            }
            let file = File::from(openat(dir, name, flags, Mode::empty()).map_err(|_| ERROR)?);
            let before = file.metadata().map_err(|_| ERROR)?;
            if !before.is_file()
                || before.nlink() != 1
                || before.len() > MAX_FILE
                || before.len() == 0
            {
                self.skipped += 1;
                continue;
            }
            if self.files.len() >= 5000 || self.bytes + before.len() as usize > MAX_TOTAL {
                return Err(LIMIT);
            }
            let mut body = Vec::new();
            (&file)
                .take(MAX_FILE + 1)
                .read_to_end(&mut body)
                .map_err(|_| ERROR)?;
            let after = file.metadata().map_err(|_| ERROR)?;
            if body.len() as u64 != before.len()
                || before.modified().map_err(|_| ERROR)? != after.modified().map_err(|_| ERROR)?
            {
                return Err(CONFLICT);
            }
            if body.contains(&0) || std::str::from_utf8(&body).is_err() {
                self.skipped += 1;
                continue;
            }
            self.bytes += body.len();
            let relative = format!("{prefix}{name}");
            // Distinct from ordinary content hashes, even for identical imports.
            let id = format!(
                "{:x}",
                Sha256::new()
                    .chain_update(b"vault\0")
                    .chain_update(root)
                    .chain_update([0])
                    .chain_update(&relative)
                    .chain_update([0])
                    .chain_update(&body)
                    .finalize()
            );
            self.files.insert(id, (relative, body));
        }
        Ok(())
    }
}

fn status(db: &Connection) -> Result<Option<Status>> {
    db.query_row(
        "SELECT root, token, skipped, (SELECT count(*) FROM vault_files), (SELECT count(*) FROM vault_exports) FROM vault",
        [],
        |row| {
            let path: String = row.get(0)?;
            Ok(Status {
                name: Path::new(&path)
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                token: row.get(1)?,
                skipped: row.get(2)?,
                count: row.get(3)?,
                exported: row.get(4)?,
            })
        },
    )
    .optional()
    .map_err(|_| ERROR)
}

fn saved(db: &Connection, token: String) -> Result<Root> {
    db.query_row(
        "SELECT root,identity FROM vault WHERE token=?",
        [&token],
        |row| {
            Ok(Root {
                path: PathBuf::from(row.get::<_, String>(0)?),
                identity: row.get(1)?,
                token: Some(token.clone()),
            })
        },
    )
    .optional()
    .map_err(|_| ERROR)?
    .ok_or(CONFLICT)
}

// A stale scan cannot undo a later refresh or resurrect a detached vault.
fn apply(db: &Connection, root: &Root, snapshot: Option<Snapshot>) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(|_| ERROR)?;
    if status(&tx)?.map(|s| s.token) != root.token {
        return Err(CONFLICT);
    }
    let mut old = tx
        .prepare("SELECT source FROM vault_files")
        .map_err(|_| ERROR)?
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|_| ERROR)?
        .collect::<rusqlite::Result<HashSet<_>>>()
        .map_err(|_| ERROR)?;
    tx.execute("DELETE FROM vault", []).map_err(|_| ERROR)?;
    if snapshot.is_none() || root.token.is_none() {
        tx.execute("DELETE FROM vault_exports", [])
            .map_err(|_| ERROR)?;
    }
    if let Some(snapshot) = snapshot {
        tx.execute(
            "INSERT INTO vault VALUES(1,?,?,lower(hex(randomblob(16))),?)",
            params![
                root.path.to_str().ok_or(ERROR)?,
                root.identity,
                snapshot.skipped
            ],
        )
        .map_err(|_| ERROR)?;
        for (id, (name, body)) in snapshot.files {
            if old.remove(&id) {
                continue;
            }
            // A restored archive can already contain this exact vault snapshot.
            let matches: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM materials WHERE id=? AND name=? AND kind='text' AND body=?)",
                params![id, name, body], |r| r.get(0),
            ).map_err(|_| ERROR)?;
            if !matches {
                tx.execute(
                    "INSERT INTO materials VALUES(?,?,'text',?)",
                    params![id, name, body],
                )
                .map_err(|_| ERROR)?;
            }
            agent_core::memory::chunks::library(&tx, &id, std::str::from_utf8(&body).map_err(|_| ERROR)?, false)
                .map_err(|_| ERROR)?;
            tx.execute("INSERT INTO vault_files VALUES(?)", [id])
                .map_err(|_| ERROR)?;
        }
    }
    super::wiki::withdraw_many(&tx, &old)?;
    for id in old {
        tx.execute("DELETE FROM materials WHERE id=?", [id])
            .map_err(|_| ERROR)?;
    }
    tx.commit().map_err(|_| ERROR)
}

#[tauri::command]
pub async fn vault_status(
    window: WebviewWindow,
    storage: State<'_, Storage>,
) -> Result<Option<Status>> {
    with_db(&window, &storage, status)
}
async fn sync(window: &WebviewWindow, storage: &Storage, root: Root) -> Result<()> {
    let (root, snapshot) =
        tauri::async_runtime::spawn_blocking(move || root.scan().map(|snapshot| (root, snapshot)))
            .await
            .map_err(|_| ERROR)??;
    with_db(window, storage, |db| apply(db, &root, Some(snapshot)))
}
#[tauri::command]
pub async fn mount_vault(window: WebviewWindow, storage: State<'_, Storage>) -> Result<bool> {
    let Some(path) = pick(&window, true).await? else {
        return Ok(false);
    };
    sync(&window, &storage, Root::selected(path)?).await?;
    Ok(true)
}
#[tauri::command]
pub async fn refresh_vault(
    window: WebviewWindow,
    storage: State<'_, Storage>,
    token: String,
) -> Result<()> {
    let root = with_db(&window, &storage, |db| saved(db, token))?;
    sync(&window, &storage, root).await
}
#[tauri::command]
pub async fn detach_vault(
    window: WebviewWindow,
    storage: State<'_, Storage>,
    token: String,
) -> Result<()> {
    with_db(&window, &storage, |db| apply(db, &saved(db, token)?, None))
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn safe_filename(title: &str, page: &str, used: &HashSet<String>) -> String {
    let mut stem = String::new();
    let mut prev_space = false;
    for ch in title.trim().chars() {
        let bad = matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            || ch.is_control();
        let next = if bad { '-' } else { ch };
        if next.is_whitespace() {
            if !prev_space && !stem.is_empty() {
                stem.push(' ');
                prev_space = true;
            }
        } else {
            stem.push(next);
            prev_space = false;
        }
        if stem.chars().count() >= 64 {
            break;
        }
    }
    let stem = stem.trim_matches(|c: char| c == '.' || c.is_whitespace());
    let short = &sha256_hex(page.as_bytes())[..6];
    let base = if stem.is_empty() || stem == "." || stem == ".." {
        format!("topic-{short}")
    } else {
        stem.to_owned()
    };
    let candidate = format!("{base}.md");
    if !used.contains(&candidate.to_lowercase()) {
        return candidate;
    }
    format!("{base}-{short}.md")
}

fn open_pudding_dir(root: &Root, create: bool) -> Result<Option<File>> {
    let dir = directory(&root.path)?;
    if identity(&dir)? != root.identity {
        return Err(CONFLICT);
    }
    if create {
        match mkdirat(&dir, "Pudding", Mode::RUSR | Mode::WUSR | Mode::XUSR) {
            Ok(()) | Err(Errno::EXIST) => {}
            Err(_) => return Err(ERROR),
        }
    }
    match openat(
        &dir,
        "Pudding",
        OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::RDONLY | OFlags::CLOEXEC,
        Mode::empty(),
    ) {
        Ok(fd) => Ok(Some(File::from(fd))),
        Err(Errno::NOENT) if !create => Ok(None),
        Err(_) => Err(ERROR),
    }
}

fn read_regular_at(dir: &File, name: &str) -> Result<Option<Vec<u8>>> {
    let file = match openat(
        dir,
        name,
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK,
        Mode::empty(),
    ) {
        Ok(fd) => File::from(fd),
        Err(Errno::NOENT) => return Ok(None),
        Err(_) => return Err(ERROR),
    };
    let meta = file.metadata().map_err(|_| ERROR)?;
    if !meta.is_file() || meta.nlink() != 1 || meta.len() > MAX_FILE {
        return Err(ERROR);
    }
    let mut body = Vec::new();
    (&file)
        .take(MAX_FILE + 1)
        .read_to_end(&mut body)
        .map_err(|_| ERROR)?;
    if body.len() as u64 != meta.len() {
        return Err(CONFLICT);
    }
    Ok(Some(body))
}

fn write_atomic_at(dir: &File, name: &str, body: &[u8]) -> Result<()> {
    let tag = &sha256_hex(body)[..12];
    let tmp = format!(".pudding-tmp-{}-{tag}", std::process::id());
    let mut file = File::from(
        openat(
            dir,
            &tmp,
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::RUSR | Mode::WUSR,
        )
        .map_err(|_| ERROR)?,
    );
    let write_res = file.write_all(body).and_then(|()| file.sync_all());
    drop(file);
    if write_res.is_err() {
        let _ = unlinkat(dir, &tmp, AtFlags::empty());
        return Err(ERROR);
    }
    if renameat(dir, &tmp, dir, name).is_err() {
        let _ = unlinkat(dir, &tmp, AtFlags::empty());
        return Err(ERROR);
    }
    Ok(())
}

fn load_exports(db: &Connection) -> Result<HashMap<String, (String, String)>> {
    let mut stmt = db
        .prepare("SELECT page, filename, hash FROM vault_exports")
        .map_err(|_| ERROR)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (r.get::<_, String>(1)?, r.get::<_, String>(2)?),
            ))
        })
        .map_err(|_| ERROR)?;
    rows.collect::<rusqlite::Result<_>>().map_err(|_| ERROR)
}

type ExportUpdate = (String, String, String);

fn write_exports_to_disk(
    root: &Root,
    existing: &HashMap<String, (String, String)>,
    pages: &[ExportPage],
) -> Result<(ExportReport, Vec<ExportUpdate>)> {
    if pages.len() > 500 {
        return Err(LIMIT);
    }
    let pudding = open_pudding_dir(root, true)?.ok_or(ERROR)?;
    pudding.lock().map_err(|_| ERROR)?;
    let mut used: HashSet<String> = existing
        .values()
        .map(|(name, _)| name.to_lowercase())
        .collect();
    let mut report = ExportReport::default();
    let mut updates = Vec::new();
    for item in pages {
        if item.page.trim().is_empty()
            || item.body.trim().is_empty()
            || item.body.len() > 2_000_000
        {
            continue;
        }
        let filename = match existing.get(&item.page) {
            Some((name, _)) => name.clone(),
            None => {
                let name = safe_filename(&item.title, &item.page, &used);
                used.insert(name.to_lowercase());
                name
            }
        };
        let target_hash = sha256_hex(item.body.as_bytes());
        let recorded = existing.get(&item.page).map(|(_, h)| h.as_str());
        match read_regular_at(&pudding, &filename)? {
            None => {
                write_atomic_at(&pudding, &filename, item.body.as_bytes())?;
                updates.push((item.page.clone(), filename, target_hash));
                report.written += 1;
            }
            Some(current) => {
                let current_hash = sha256_hex(&current);
                if current_hash == target_hash {
                    updates.push((item.page.clone(), filename, target_hash));
                    report.unchanged += 1;
                } else if recorded == Some(current_hash.as_str()) {
                    write_atomic_at(&pudding, &filename, item.body.as_bytes())?;
                    updates.push((item.page.clone(), filename, target_hash));
                    report.written += 1;
                } else {
                    report.conflicts.push(filename);
                }
            }
        }
    }
    Ok((report, updates))
}

fn commit_exports(
    db: &Connection,
    root: &Root,
    updates: &[(String, String, String)],
) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(|_| ERROR)?;
    if status(&tx)?.map(|s| s.token) != root.token {
        return Err(CONFLICT);
    }
    for (page, filename, hash) in updates {
        tx.execute(
            "INSERT INTO vault_exports(page,filename,hash,updated) VALUES(?,?,?,unixepoch())
             ON CONFLICT(page) DO UPDATE SET filename=excluded.filename, hash=excluded.hash, updated=unixepoch()",
            params![page, filename, hash],
        )
        .map_err(|_| ERROR)?;
    }
    tx.commit().map_err(|_| ERROR)
}

fn remove_exports_from_disk(
    root: &Root,
    existing: &HashMap<String, (String, String)>,
) -> Result<UndoReport> {
    let Some(pudding) = open_pudding_dir(root, false)? else {
        return Ok(UndoReport::default());
    };
    pudding.lock().map_err(|_| ERROR)?;
    let mut report = UndoReport::default();
    for (filename, recorded_hash) in existing.values() {
        match read_regular_at(&pudding, filename)? {
            None => {}
            Some(current) if sha256_hex(&current) == *recorded_hash => {
                unlinkat(&pudding, filename, AtFlags::empty()).map_err(|_| ERROR)?;
                report.removed += 1;
            }
            Some(_) => {
                report.preserved += 1;
            }
        }
    }
    Ok(report)
}

fn clear_exports(db: &Connection, root: &Root) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(|_| ERROR)?;
    if status(&tx)?.map(|s| s.token) != root.token {
        return Err(CONFLICT);
    }
    tx.execute("DELETE FROM vault_exports", [])
        .map_err(|_| ERROR)?;
    tx.commit().map_err(|_| ERROR)
}

#[tauri::command]
pub async fn export_vault_wiki(
    window: WebviewWindow,
    storage: State<'_, Storage>,
    token: String,
    pages: Vec<ExportPage>,
) -> Result<ExportReport> {
    let (root, existing) = with_db(&window, &storage, |db| {
        Ok((saved(db, token)?, load_exports(db)?))
    })?;
    let (root, report, updates) = tauri::async_runtime::spawn_blocking(move || {
        write_exports_to_disk(&root, &existing, &pages).map(|(r, u)| (root, r, u))
    })
    .await
    .map_err(|_| ERROR)??;
    with_db(&window, &storage, |db| commit_exports(db, &root, &updates))?;
    Ok(report)
}

#[tauri::command]
pub async fn undo_vault_exports(
    window: WebviewWindow,
    storage: State<'_, Storage>,
    token: String,
) -> Result<UndoReport> {
    let (root, existing) = with_db(&window, &storage, |db| {
        Ok((saved(db, token)?, load_exports(db)?))
    })?;
    let (root, report) = tauri::async_runtime::spawn_blocking(move || {
        remove_exports_from_disk(&root, &existing).map(|r| (root, r))
    })
    .await
    .map_err(|_| ERROR)??;
    with_db(&window, &storage, |db| clear_exports(db, &root))?;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    fn reopen(db: &Connection) -> Root {
        saved(db, status(db).unwrap().unwrap().token).unwrap()
    }
    #[test]
    fn scan_is_read_only_and_skips_private_and_linked_files() {
        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("Vault");
        for d in ["Pudding", ".obsidian", "Projects"] {
            fs::create_dir_all(folder.join(d)).unwrap();
        }
        for file in [
            "Pudding/generated.md",
            ".obsidian/a.md",
            ".hidden.md",
            "other.txt",
            "Projects/plan.md",
            "plan.MARKDOWN",
        ] {
            fs::write(folder.join(file), "same note").unwrap();
        }
        let outside = tmp.path().join("other.md");
        fs::write(&outside, "outside").unwrap();
        symlink(&outside, folder.join("escape.md")).unwrap();
        symlink(tmp.path(), folder.join("loop")).unwrap();
        fs::hard_link(&outside, folder.join("hard.md")).unwrap();
        fs::write(folder.join("invalid.md"), [255]).unwrap();
        let original = folder.join("Projects/plan.md");
        let mtime = original.metadata().unwrap().modified().unwrap();
        let root = Root::selected(folder.clone()).unwrap();
        let snap = root.scan().unwrap();
        assert_eq!(snap.files.len(), 2);
        assert_eq!(snap.skipped, 2);
        assert!(snap
            .files
            .values()
            .any(|(path, _)| path == "Projects/plan.md"));
        assert_eq!(fs::read_to_string(&original).unwrap(), "same note");
        assert_eq!(original.metadata().unwrap().modified().unwrap(), mtime);
        assert_eq!(fs::read_to_string(&outside).unwrap(), "outside");
        let mut oversized = Snapshot {
            bytes: MAX_TOTAL,
            ..Default::default()
        };
        assert_eq!(
            oversized.walk(&directory(&folder).unwrap(), "", 0, &root.identity),
            Err(LIMIT)
        );
    }

    #[test]
    fn refresh_and_detach_keep_independent_imports_and_invalidate_stale_jobs() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("Vault");
        fs::create_dir(&folder).unwrap();
        let file = folder.join("notes.md");
        fs::write(&file, "original").unwrap();
        let root = Root::selected(folder.clone()).unwrap();
        let db = crate::storage::open(temp.path()).unwrap();
        db.execute(
            "INSERT INTO materials VALUES('manual','notes.md','text',?)",
            [b"original".as_slice()],
        )
        .unwrap();
        apply(&db, &root, Some(root.scan().unwrap())).unwrap();
        drop(db);
        let db = crate::storage::open(temp.path()).unwrap();
        let root = reopen(&db);
        let id: String = db
            .query_row("SELECT source FROM vault_files", [], |r| r.get(0))
            .unwrap();
        db.execute("INSERT INTO wiki VALUES(?,'sample','[]')", [&id])
            .unwrap();
        let entries = serde_json::json!([{"title":"Summary","quote":"source","summary":"summary","overview":{"text":"old","sources":["manual",id]}}]);
        db.execute(
            "INSERT INTO wiki VALUES('manual','sample',?)",
            [entries.to_string()],
        )
        .unwrap();
        apply(&db, &root, Some(root.scan().unwrap())).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM wiki", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
        assert_eq!(apply(&db, &root, None), Err(CONFLICT));
        let current = reopen(&db);
        fs::write(&file, "new content").unwrap();
        fs::write(folder.join("extra.md"), "extra").unwrap();
        apply(&db, &current, Some(current.scan().unwrap())).unwrap();
        assert!(crate::knowledge::materials::data(&db, &id).is_err());
        assert_eq!(status(&db).unwrap().unwrap().count, 2);
        let remaining: String = db
            .query_row("SELECT entries FROM wiki WHERE source='manual'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(!remaining.contains("overview"));
        let current = reopen(&db);
        let late = current.scan().unwrap();
        apply(&db, &current, None).unwrap();
        assert_eq!(apply(&db, &current, Some(late)), Err(CONFLICT));
        assert!(status(&db).unwrap().is_none());
        assert_eq!(
            crate::knowledge::materials::data(&db, "manual").unwrap().1,
            b"original"
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "new content");
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 2);
    }

    #[test]
    fn failed_refresh_rolls_back_new_files_and_the_revision() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("Vault");
        fs::create_dir(&folder).unwrap();
        let path = folder.join("One.md");
        fs::write(&path, "original").unwrap();
        let db = crate::storage::open(temp.path()).unwrap();
        let root = Root::selected(folder).unwrap();
        apply(&db, &root, Some(root.scan().unwrap())).unwrap();
        let current = reopen(&db);
        let old_id: String = db
            .query_row("SELECT source FROM vault_files", [], |r| r.get(0))
            .unwrap();
        fs::write(&path, "updated").unwrap();
        db.execute_batch("CREATE TRIGGER fail_remove BEFORE DELETE ON materials BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
        assert_eq!(
            apply(&db, &current, Some(current.scan().unwrap())),
            Err(ERROR)
        );
        assert_eq!(reopen(&db).token, current.token);
        assert_eq!(status(&db).unwrap().unwrap().count, 1);
        assert_eq!(
            crate::knowledge::materials::data(&db, &old_id).unwrap().1,
            b"original"
        );
        db.execute_batch("DROP TRIGGER fail_remove").unwrap();
        apply(&db, &current, Some(current.scan().unwrap())).unwrap();
        assert!(crate::knowledge::materials::data(&db, &old_id).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "updated");
    }

    #[test]
    fn moved_folder_keeps_last_snapshot_and_cannot_grant_access_to_replacement() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("Vault");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("a.md"), "current").unwrap();
        let root = Root::selected(folder.clone()).unwrap();
        let db = crate::storage::open(temp.path()).unwrap();
        apply(&db, &root, Some(root.scan().unwrap())).unwrap();
        let current = reopen(&db);
        fs::rename(&folder, temp.path().join("moved")).unwrap();
        assert!(current.scan().is_err());
        fs::create_dir(&folder).unwrap();
        assert_eq!(current.scan().err(), Some(CONFLICT));
        assert_eq!(status(&db).unwrap().unwrap().count, 1);
        apply(&db, &current, None).unwrap();
    }

    #[test]
    fn export_and_undo_protect_external_edits_and_stay_inside_pudding_folder() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("Vault");
        fs::create_dir(&folder).unwrap();
        let original = folder.join("note.md");
        fs::write(&original, "untouched").unwrap();
        let db = crate::storage::open(temp.path()).unwrap();
        let root = Root::selected(folder.clone()).unwrap();
        apply(&db, &root, Some(root.scan().unwrap())).unwrap();
        let current = reopen(&db);

        let page1 = ExportPage {
            page: "atlas sqlite".into(),
            title: "Atlas / SQLite".into(),
            body: "# Atlas / SQLite\n\nv1".into(),
        };
        let page2 = ExportPage {
            page: "coast".into(),
            title: "../Coast".into(),
            body: "# Coast\n\nv1".into(),
        };
        let (report, updates) =
            write_exports_to_disk(&current, &load_exports(&db).unwrap(), &[page1.clone(), page2.clone()])
                .unwrap();
        assert_eq!(
            report,
            ExportReport {
                written: 2,
                unchanged: 0,
                conflicts: vec![],
            }
        );
        commit_exports(&db, &current, &updates).unwrap();
        assert_eq!(status(&db).unwrap().unwrap().exported, 2);

        // Filename sanitization keeps everything inside Vault/Pudding.
        let p1_path = folder.join("Pudding/Atlas - SQLite.md");
        let p2_path = folder.join("Pudding/-Coast.md");
        assert_eq!(fs::read_to_string(&p1_path).unwrap(), "# Atlas / SQLite\n\nv1");
        assert_eq!(fs::read_to_string(&p2_path).unwrap(), "# Coast\n\nv1");
        assert_eq!(fs::read_to_string(&original).unwrap(), "untouched");

        // Idempotent retry reports unchanged.
        let (retry, _) = write_exports_to_disk(
            &current,
            &load_exports(&db).unwrap(),
            std::slice::from_ref(&page1),
        )
        .unwrap();
        assert_eq!(retry.unchanged, 1);
        assert_eq!(retry.written, 0);

        // Externally edit page2, update page1 cleanly: page1 updates, page2 conflicts without overwrite.
        fs::write(&p2_path, "user manual edit in Obsidian").unwrap();
        let page1_v2 = ExportPage {
            body: "# Atlas / SQLite\n\nv2".into(),
            ..page1
        };
        let page2_v2 = ExportPage {
            body: "# Coast\n\nv2".into(),
            ..page2
        };
        let (report2, updates2) =
            write_exports_to_disk(&current, &load_exports(&db).unwrap(), &[page1_v2, page2_v2])
                .unwrap();
        assert_eq!(report2.written, 1);
        assert_eq!(report2.conflicts, vec!["-Coast.md"]);
        commit_exports(&db, &current, &updates2).unwrap();
        assert_eq!(fs::read_to_string(&p1_path).unwrap(), "# Atlas / SQLite\n\nv2");
        assert_eq!(
            fs::read_to_string(&p2_path).unwrap(),
            "user manual edit in Obsidian"
        );

        // Undo removes unmodified page1, preserves user-edited page2.
        let undo = remove_exports_from_disk(&current, &load_exports(&db).unwrap()).unwrap();
        assert_eq!(
            undo,
            UndoReport {
                removed: 1,
                preserved: 1,
            }
        );
        clear_exports(&db, &current).unwrap();
        assert!(!p1_path.exists());
        assert_eq!(
            fs::read_to_string(&p2_path).unwrap(),
            "user manual edit in Obsidian"
        );
        assert_eq!(status(&db).unwrap().unwrap().exported, 0);
        // Vault scan still ignores Pudding/.
        assert_eq!(current.scan().unwrap().files.len(), 1);
    }

    #[test]
    fn export_rejects_symlinked_pudding_directory() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("Vault");
        let outside = temp.path().join("Outside");
        fs::create_dir_all(&folder).unwrap();
        fs::create_dir_all(&outside).unwrap();
        symlink(&outside, folder.join("Pudding")).unwrap();
        let root = Root::selected(folder).unwrap();
        let page = ExportPage {
            page: "topic".into(),
            title: "Topic".into(),
            body: "# Topic".into(),
        };
        assert_eq!(
            write_exports_to_disk(&root, &HashMap::new(), &[page]),
            Err(ERROR)
        );
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
    }
}
