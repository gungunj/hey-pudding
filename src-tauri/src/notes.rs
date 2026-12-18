//! Private Markdown library. Callers supply an opaque identifier, never a path.
use std::{
    fs::{self, File},
    io::{ErrorKind, Write},
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
};
use tauri::{Manager, WebviewWindow};

type Result<T> = std::result::Result<T, &'static str>;
const ERROR: &str = "noteError";
const CONFLICT: &str = "noteConflict";

pub(crate) fn library(window: &WebviewWindow) -> Result<PathBuf> {
    if window.label() != "main" {
        return Err(ERROR);
    }
    let paths = window.state::<crate::backup::Paths>();
    let root = paths.active()?;
    fs::create_dir_all(root).map_err(|_| ERROR)?;
    let dir = root.join("notes");
    match fs::DirBuilder::new().mode(0o700).create(&dir) {
        Err(e) if e.kind() != ErrorKind::AlreadyExists => return Err(ERROR),
        _ => {}
    }
    if !dir.symlink_metadata().map_err(|_| ERROR)?.is_dir() {
        return Err(ERROR);
    }
    Ok(dir)
}

pub(crate) fn valid(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

fn read(path: &Path) -> Result<Option<String>> {
    match path.symlink_metadata() {
        Ok(meta) if meta.is_file() => fs::read_to_string(path).map(Some).map_err(|_| ERROR),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        _ => Err(ERROR),
    }
}

pub(crate) fn list(dir: &Path) -> Result<Vec<(String, String)>> {
    let mut notes = vec![];
    for entry in fs::read_dir(dir).map_err(|_| ERROR)? {
        let path = entry.map_err(|_| ERROR)?.path();
        let Some(id) = path
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(|s| s.strip_suffix(".md"))
            .filter(|id| valid(id))
        else {
            continue;
        };
        if let Some(body) = read(&path)? {
            notes.push((id.to_owned(), body));
        }
    }
    Ok(notes)
}

fn save(dir: &Path, id: &str, base: Option<&str>, body: &str) -> Result<()> {
    if !valid(id) || body.trim().is_empty() {
        return Err(ERROR);
    }
    let path = dir.join(format!("{id}.md"));
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| ERROR)?;
    temp.write_all(body.as_bytes()).map_err(|_| ERROR)?;
    temp.as_file().sync_all().map_err(|_| ERROR)?;

    // Serialize Pudding writers across processes, including first-time creates.
    let lock = File::open(dir).map_err(|_| ERROR)?;
    lock.lock().map_err(|_| ERROR)?;
    let current = read(&path)?;
    if current.as_deref() == Some(body) {
        return Ok(()); // A retry after losing the acknowledgement.
    }
    if current.as_deref() != base {
        return Err(CONFLICT);
    }
    if base.is_none() {
        temp.persist_noclobber(path).map_err(|e| {
            if e.error.kind() == ErrorKind::AlreadyExists {
                CONFLICT
            } else {
                ERROR
            }
        })?;
    } else {
        temp.persist(path).map_err(|_| ERROR)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn list_notes(window: WebviewWindow) -> Result<Vec<(String, String)>> {
    list(&library(&window)?)
}

#[tauri::command]
pub async fn save_note(
    window: WebviewWindow,
    id: String,
    base: Option<String>,
    body: String,
) -> Result<()> {
    save(&library(&window)?, &id, base.as_deref(), &body)
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "1234567890abcdef1234567890abcdef";

    #[test]
    fn retries_and_external_changes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for _ in 0..2 {
            save(root, ID, None, "# 配色").unwrap();
        }
        let original = list(root).unwrap();
        assert_eq!(original.len(), 1);
        let base = Some(original[0].1.as_str());
        for _ in 0..2 {
            save(root, ID, base, "# 配色\n蓝").unwrap();
        }
        assert_eq!(save(root, ID, base, "stale"), Err(CONFLICT));
        let path = root.join(format!("{ID}.md"));
        fs::write(&path, "external").unwrap();
        assert_eq!(save(root, ID, Some("# 配色\n蓝"), "draft"), Err(CONFLICT));
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
        fs::remove_file(path).unwrap();
        assert_eq!(save(root, ID, Some("external"), "draft"), Err(CONFLICT));
        assert!(list(root).unwrap().is_empty());
    }

    #[test]
    fn rejects_paths_and_links() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(save(root, "../outside", None, "draft").is_err());
        let outside = tempfile::NamedTempFile::new().unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join(format!("{ID}.md"))).unwrap();
        assert!(list(root).is_err());
        assert!(save(root, ID, Some(""), "draft").is_err());
        assert_eq!(fs::read(outside.path()).unwrap(), b"");
    }
}
