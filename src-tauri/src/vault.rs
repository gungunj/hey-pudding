//! One explicitly selected read-only vault. Paths never come from the WebView.
use crate::{
    materials::{pick, with_db},
    storage::Storage,
};
use rusqlite::{params, Connection, OptionalExtension};
use rustix::fs::{open, openat, statat, AtFlags, Dir, FileType, Mode, OFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::Read,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};
use tauri::{State, WebviewWindow};

type Result<T> = std::result::Result<T, &'static str>;
const ERROR: &str = "vaultError";
const LIMIT: &str = "vaultLimit";
const CONFLICT: &str = "vaultChanged";
const MAX_FILE: u64 = 16 * 1024 * 1024;
const MAX_TOTAL: usize = 128 * 1024 * 1024;

#[derive(Serialize, Debug)]
pub struct Status {
    name: String,
    token: String,
    count: i64,
    skipped: i64,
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
        "SELECT root, token, skipped, (SELECT count(*) FROM vault_files) FROM vault",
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
            tx.execute(
                "INSERT INTO materials VALUES(?,?,'text',?)",
                params![id, name, body],
            )
            .map_err(|_| ERROR)?;
            tx.execute("INSERT INTO vault_files VALUES(?)", [id])
                .map_err(|_| ERROR)?;
        }
    }
    crate::wiki::withdraw_many(&tx, &old)?;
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
        assert!(crate::materials::data(&db, &id).is_err());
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
            crate::materials::data(&db, "manual").unwrap().1,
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
        assert_eq!(crate::materials::data(&db, &old_id).unwrap().1, b"original");
        db.execute_batch("DROP TRIGGER fail_remove").unwrap();
        apply(&db, &current, Some(current.scan().unwrap())).unwrap();
        assert!(crate::materials::data(&db, &old_id).is_err());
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
}
