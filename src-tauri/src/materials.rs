// Individual imports retain only bytes and filenames. Vault entries use relative names.
use crate::storage::Storage;
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{State, WebviewWindow};

const ERROR: &str = "materialError";
const INVALID: &str = "materialInvalid";
const LIMIT: usize = 16 * 1024 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Serialize)]
pub struct Material {
    id: String,
    name: String,
    kind: String,
    size: i64,
    vault: bool,
}

fn insert(db: &Connection, name: &str, body: &[u8]) -> Result<String> {
    if body.is_empty()
        || body.len() > LIMIT
        || name.len() > 255
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
    {
        return Err(INVALID);
    }
    let ext = name.rsplit_once('.').ok_or(INVALID)?.1.to_ascii_lowercase();
    let kind = match ext.as_str() {
        "md" | "markdown" | "txt" if !body.contains(&0) && std::str::from_utf8(body).is_ok() => {
            "text"
        }
        "png" if body.starts_with(b"\x89PNG\r\n\x1a\n") => "png",
        "jpg" | "jpeg" if body.starts_with(&[255, 216, 255]) => "jpeg",
        "pdf" if body.starts_with(b"%PDF-") => "pdf",
        _ => return Err(INVALID),
    };
    let id = format!("{:x}", Sha256::digest(body));
    db.execute(
        "INSERT INTO materials(id,name,kind,body) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING",
        params![id, name, kind, body],
    )
    .map_err(|_| ERROR)?;
    Ok(id)
}

fn catalog(db: &Connection) -> Result<Vec<Material>> {
    let mut stmt = db
        .prepare("SELECT id,name,kind,length(body),source IS NOT NULL
                  FROM materials LEFT JOIN vault_files ON source=id
                  ORDER BY source IS NOT NULL, CASE WHEN source IS NOT NULL THEN name END COLLATE NOCASE, materials.rowid DESC")
        .map_err(|_| ERROR)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Material {
                id: row.get(0)?,
                name: row.get(1)?,
                kind: row.get(2)?,
                size: row.get(3)?,
                vault: row.get(4)?,
            })
        })
        .map_err(|_| ERROR)?;
    rows.collect::<rusqlite::Result<_>>().map_err(|_| ERROR)
}

pub(crate) fn data(db: &Connection, id: &str) -> Result<(String, Vec<u8>)> {
    db.query_row("SELECT kind,body FROM materials WHERE id=?", [id], |r| {
        Ok((r.get(0)?, r.get(1)?))
    })
    .map_err(|_| ERROR)
}

pub(crate) fn with_db<T>(
    window: &WebviewWindow,
    storage: &Storage,
    f: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    if window.label() != "main" {
        return Err(ERROR);
    }
    let db = storage.0.lock().map_err(|_| ERROR)?;
    f(db.as_ref().ok_or(ERROR)?)
}

// Wry assumes +openPanel never returns nil. Handle an unavailable macOS
// open/save service explicitly and leave file drops available.
fn choose_path(directory: bool) -> Result<Option<std::path::PathBuf>> {
    use objc2::{msg_send, rc::Retained, ClassType, MainThreadMarker};
    use objc2_app_kit::{NSModalResponseCancel, NSModalResponseOK, NSOpenPanel};
    let _main = MainThreadMarker::new().ok_or("pickerUnavailable")?;
    // SAFETY: NSOpenPanel.openPanel is a no-argument class method returning
    // an autoreleased panel. A failed service connection can return nil.
    let panel: Option<Retained<NSOpenPanel>> =
        unsafe { msg_send![NSOpenPanel::class(), openPanel] };
    let panel = panel.ok_or("pickerUnavailable")?;
    panel.setAllowsMultipleSelection(false);
    panel.setCanChooseDirectories(directory);
    panel.setCanChooseFiles(!directory);
    panel.setCanCreateDirectories(false);
    let response = panel.runModal();
    if response == NSModalResponseCancel {
        return Ok(None);
    }
    if response != NSModalResponseOK {
        return Err("pickerUnavailable");
    }
    panel
        .URL()
        .and_then(|url| url.to_file_path())
        .map(Some)
        .ok_or(ERROR)
}

fn read_selected(path: &std::path::Path) -> Result<(String, Vec<u8>)> {
    use std::io::Read;
    let name = path.file_name().and_then(|s| s.to_str()).ok_or(INVALID)?;
    let meta = path.symlink_metadata().map_err(|_| ERROR)?;
    if !meta.is_file() || meta.len() > LIMIT as u64 {
        return Err(INVALID);
    }
    let mut body = Vec::new();
    std::fs::File::open(path)
        .map_err(|_| ERROR)?
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut body)
        .map_err(|_| ERROR)?;
    Ok((name.to_owned(), body))
}

pub(crate) async fn pick(
    window: &WebviewWindow,
    directory: bool,
) -> Result<Option<std::path::PathBuf>> {
    if window.label() != "main" {
        return Err(ERROR);
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let _ = send.send(choose_path(directory));
        })
        .map_err(|_| ERROR)?;
    receive.await.map_err(|_| ERROR)?
}

#[tauri::command]
pub async fn choose_material(
    window: WebviewWindow,
    storage: State<'_, Storage>,
) -> Result<Option<String>> {
    let Some(path) = pick(&window, false).await? else {
        return Ok(None);
    };
    let (name, body) = tauri::async_runtime::spawn_blocking(move || read_selected(&path))
        .await
        .map_err(|_| ERROR)??;
    with_db(&window, &storage, |db| insert(db, &name, &body)).map(Some)
}

#[tauri::command]
pub async fn import_material(
    window: WebviewWindow,
    storage: State<'_, Storage>,
    name: String,
    encoded: String,
) -> Result<String> {
    if encoded.len() > LIMIT.div_ceil(3) * 4 {
        return Err(INVALID);
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| INVALID)?;
    with_db(&window, &storage, |db| insert(db, &name, &bytes))
}

#[tauri::command]
pub async fn list_materials(
    window: WebviewWindow,
    storage: State<'_, Storage>,
) -> Result<Vec<Material>> {
    with_db(&window, &storage, catalog)
}

fn remove(db: &Connection, id: &str) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(|_| ERROR)?;
    if tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM vault_files WHERE source=?)",
            [id],
            |r| r.get::<_, bool>(0),
        )
        .map_err(|_| ERROR)?
    {
        return Err(ERROR);
    }
    crate::wiki::withdraw(&tx, id)?;
    tx.execute("DELETE FROM materials WHERE id=?", [id])
        .map_err(|_| ERROR)?;
    tx.commit().map_err(|_| ERROR)
}

#[tauri::command]
pub async fn remove_material(
    window: WebviewWindow,
    storage: State<'_, Storage>,
    id: String,
) -> Result<()> {
    with_db(&window, &storage, |db| remove(db, &id))
}

#[tauri::command]
pub async fn read_material(
    window: WebviewWindow,
    storage: State<'_, Storage>,
    id: String,
) -> Result<String> {
    let (kind, bytes) = with_db(&window, &storage, |db| data(db, &id))?;
    match kind.as_str() {
        "text" => String::from_utf8(bytes).map_err(|_| ERROR),
        "jpeg" | "png" => Ok(format!(
            "data:image/{kind};base64,{}",
            STANDARD.encode(bytes)
        )),
        "pdf" => {
            // Keep the disposable copy alive only while macOS Quick Look is open.
            use std::io::Write;
            let mut copy = tempfile::Builder::new()
                .suffix(".pdf")
                .tempfile()
                .map_err(|_| ERROR)?;
            copy.write_all(&bytes).map_err(|_| ERROR)?;
            let mut child = tokio::process::Command::new("/usr/bin/qlmanage")
                .arg("-p")
                .arg(copy.path())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|_| ERROR)?;
            if !child.wait().await.map_err(|_| ERROR)?.success() {
                return Err(ERROR);
            }
            Ok(String::new())
        }
        _ => Err(ERROR),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mounted_copies_are_managed_only_by_vault_operations() {
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::storage::open(tmp.path()).unwrap();
        let id = insert(&db, "copy.md", b"example").unwrap();
        db.execute("INSERT INTO vault_files VALUES(?)", [&id])
            .unwrap();
        assert!(catalog(&db).unwrap()[0].vault);
        assert_eq!(remove(&db, &id), Err(ERROR));
        assert_eq!(data(&db, &id).unwrap().1, b"example");
    }
    #[test]
    fn selected_file_stays_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::storage::open(dir.path()).unwrap();
        let path = dir.path().join("sample.md");
        std::fs::write(&path, b"original").unwrap();
        let (name, bytes) = read_selected(&path).unwrap();
        let id = insert(&db, &name, &bytes).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"original");
        std::fs::write(&path, b"new").unwrap();
        assert_eq!(data(&db, &id).unwrap().1, b"original");
        remove(&db, &id).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"new");
        assert_eq!(read_selected(dir.path()), Err(INVALID));
    }
    #[test]
    fn immutable_import_and_restart() {
        let dir = tempfile::tempdir().unwrap();
        let open = || crate::storage::open(dir.path()).unwrap();
        let db = open();
        let id = insert(&db, "行程.md", b"# Coast").unwrap();
        assert_eq!(id, insert(&db, "copy.txt", b"# Coast").unwrap());
        assert_eq!(catalog(&db).unwrap()[0].name, "行程.md");
        let other = insert(&db, "行程.md", b"changed").unwrap();
        assert_ne!(id, other);
        drop(db);
        let db = open();
        assert_eq!(catalog(&db).unwrap().len(), 2);
        assert_eq!(data(&db, &id).unwrap().1, b"# Coast");
        remove(&db, &id).unwrap();
        assert!(data(&db, &id).is_err());
        assert_eq!(data(&db, &other).unwrap().1, b"changed");
        assert_eq!(insert(&db, "again.md", b"# Coast").unwrap(), id);
        assert_eq!(insert(&db, "../test.md", b"bad"), Err(INVALID));
        assert_eq!(insert(&db, "fake.pdf", b"bad"), Err(INVALID));
        assert_eq!(insert(&db, "bad.md", &[255]), Err(INVALID));
        assert_eq!(insert(&db, "bad.svg", b"<svg/>"), Err(INVALID));
        assert!(insert(&db, "test.png", b"\x89PNG\r\n\x1a\nexample").is_ok());
        assert!(insert(&db, "test.pdf", b"%PDF-1.7").is_ok());
    }
}
