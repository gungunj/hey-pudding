// Individual imports retain only bytes and filenames. Vault entries use relative names.
use crate::storage::Storage;
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{net::IpAddr, time::Duration};
use tauri::{State, WebviewWindow};

const ERROR: &str = "materialError";
const INVALID: &str = "materialInvalid";
const URL_INVALID: &str = "urlInvalid";
const URL_FETCH: &str = "urlFetchError";
const LIMIT: usize = 16 * 1024 * 1024;
const WEB_LIMIT: usize = 2 * 1024 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Serialize)]
pub struct ImportedUrl {
    id: String,
    name: String,
}

#[derive(Serialize)]
pub struct Material {
    id: String,
    name: String,
    kind: String,
    size: i64,
    vault: bool,
    searchable: bool,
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
    let tx = db.unchecked_transaction().map_err(|_| ERROR)?;
    tx.execute(
        "INSERT INTO materials(id,name,kind,body) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING",
        params![id, name, kind, body],
    )
    .map_err(|_| ERROR)?;
    if kind == "text" {
        crate::memory::chunks::library(
            &tx,
            &id,
            std::str::from_utf8(body).map_err(|_| INVALID)?,
            false,
        )
        .map_err(|_| ERROR)?;
    }
    tx.commit().map_err(|_| ERROR)?;
    Ok(id)
}

fn catalog(db: &Connection) -> Result<Vec<Material>> {
    let mut stmt = db
        .prepare("SELECT id,name,kind,length(body),source IS NOT NULL,
                  EXISTS(SELECT 1 FROM memory_sources s JOIN source_chunks c ON c.source_id=s.id
                         WHERE s.scope_id='personal' AND s.kind='material' AND s.native_key=materials.id AND s.state='active')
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
                searchable: row.get(5)?,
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

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, _, _] = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                || (a == 100 && (64..=127).contains(&b))
                || a == 0)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(v4));
            }
            let seg0 = v6.segments()[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (seg0 & 0xfe00) == 0xfc00
                || (seg0 & 0xffc0) == 0xfe80)
        }
    }
}

fn validate_public_url(raw: &str) -> Result<reqwest::Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err(URL_INVALID);
    }
    let url = reqwest::Url::parse(trimmed).map_err(|_| URL_INVALID)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(URL_INVALID);
    }
    let host = url.host_str().ok_or(URL_INVALID)?.to_ascii_lowercase();
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return Err(URL_INVALID);
    }
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        if !is_public_ip(ip) {
            return Err(URL_INVALID);
        }
    }
    Ok(url)
}

fn decode_entities(text: &str) -> String {
    text.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
}

fn strip_tag_block(html: &str, tag: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(html.len());
    let mut cursor = 0;
    while let Some(start) = lower[cursor..].find(&open) {
        let abs_start = cursor + start;
        out.push_str(&html[cursor..abs_start]);
        if let Some(end) = lower[abs_start..].find(&close) {
            cursor = abs_start + end + close.len();
        } else {
            cursor = html.len();
            break;
        }
    }
    out.push_str(&html[cursor..]);
    out
}

fn extract_html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let open_end = lower[start..].find('>')? + start + 1;
    let close = lower[open_end..].find("</title>")? + open_end;
    let cleaned = decode_entities(&html[open_end..close])
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn html_to_text(html: &str) -> String {
    let mut cleaned = html.to_owned();
    for tag in ["script", "style", "noscript", "svg", "nav", "footer"] {
        cleaned = strip_tag_block(&cleaned, tag);
    }
    let mut out = String::with_capacity(cleaned.len() / 2);
    let mut in_tag = false;
    let mut tag_buf = String::new();
    for ch in cleaned.chars() {
        if ch == '<' {
            in_tag = true;
            tag_buf.clear();
        } else if ch == '>' && in_tag {
            in_tag = false;
            let name = tag_buf
                .trim_start_matches('/')
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();
            if matches!(
                name.as_str(),
                "p" | "div" | "br" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "article" | "section" | "blockquote" | "pre"
            ) {
                out.push('\n');
            }
        } else if in_tag {
            tag_buf.push(ch);
        } else {
            out.push(ch);
        }
    }
    let decoded = decode_entities(&out);
    let mut lines = Vec::new();
    for line in decoded.lines() {
        let compact = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if !compact.is_empty() {
            lines.push(compact);
        }
    }
    lines.join("\n\n")
}

fn sanitize_web_filename(title: &str, fallback_host: &str) -> String {
    let mut stem = String::new();
    for ch in title.chars() {
        let bad = matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            || ch.is_control();
        stem.push(if bad { '-' } else { ch });
        if stem.chars().count() >= 64 {
            break;
        }
    }
    let clean = stem.trim().trim_matches('.');
    let base = if clean.is_empty() {
        fallback_host
    } else {
        clean
    };
    format!("{base}.md")
}

fn extract_web_document(
    url: &reqwest::Url,
    content_type: &str,
    body: &[u8],
) -> Result<(String, Vec<u8>)> {
    if body.is_empty() || body.len() > WEB_LIMIT || body.contains(&0) {
        return Err(URL_FETCH);
    }
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let is_html = mime.is_empty() || mime == "text/html" || mime == "application/xhtml+xml";
    let is_text = mime == "text/plain" || mime == "text/markdown";
    if !is_html && !is_text {
        return Err(URL_FETCH);
    }
    let raw = String::from_utf8_lossy(body);
    let host = url.host_str().unwrap_or("web-page");
    let (title, content) = if is_html {
        (
            extract_html_title(&raw).unwrap_or_else(|| host.to_owned()),
            html_to_text(&raw),
        )
    } else {
        (host.to_owned(), raw.trim().to_owned())
    };
    if content.trim().is_empty() {
        return Err(URL_FETCH);
    }
    let truncated: String = content.chars().take(60_000).collect();
    let markdown = format!("# {title}\n\nSource URL: {url}\n\n{truncated}\n");
    let filename = sanitize_web_filename(&title, host);
    Ok((filename, markdown.into_bytes()))
}

#[tauri::command]
pub async fn import_url(
    window: WebviewWindow,
    storage: State<'_, Storage>,
    url: String,
) -> Result<ImportedUrl> {
    if window.label() != "main" {
        return Err(ERROR);
    }
    let parsed = validate_public_url(&url)?;
    let host = parsed.host_str().ok_or(URL_INVALID)?;
    let port = parsed.port_or_known_default().unwrap_or(443);
    let addrs: Vec<_> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| URL_FETCH)?
        .collect();
    if addrs.is_empty() || addrs.iter().any(|addr| !is_public_ip(addr.ip())) {
        return Err(URL_INVALID);
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .user_agent("Pudding/0.3 (Local Reader)")
        .build()
        .map_err(|_| URL_FETCH)?;
    let mut response = client
        .get(parsed.clone())
        .send()
        .await
        .map_err(|_| URL_FETCH)?
        .error_for_status()
        .map_err(|_| URL_FETCH)?;
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| URL_FETCH)? {
        if body.len() + chunk.len() > WEB_LIMIT {
            return Err(URL_FETCH);
        }
        body.extend_from_slice(&chunk);
    }
    let (name, bytes) = extract_web_document(&parsed, &content_type, &body)?;
    let id = with_db(&window, &storage, |db| insert(db, &name, &bytes))?;
    Ok(ImportedUrl { id, name })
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
    fn passages_follow_import_deduplication_and_removal() {
        let db = crate::storage::initialize(Connection::open_in_memory().unwrap()).unwrap();
        let id = insert(&db, "atlas.md", "海边\nSQLite".as_bytes()).unwrap();
        assert_eq!(insert(&db, "again.txt", "海边\nSQLite".as_bytes()).unwrap(), id);
        assert!(catalog(&db).unwrap()[0].searchable);
        assert_eq!(db.query_row("SELECT count(*) FROM source_chunks", [], |r| r.get::<_,i64>(0)).unwrap(), 2);
        remove(&db, &id).unwrap();
        assert_eq!(db.query_row("SELECT count(*) FROM source_chunks_fts", [], |r| r.get::<_,i64>(0)).unwrap(), 0);
        insert(&db, "atlas.pdf", b"%PDF-1.7").unwrap();
        assert!(!catalog(&db).unwrap()[0].searchable);
    }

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
    #[test]
    fn url_validation_blocks_private_and_local_targets() {
        assert!(validate_public_url("https://example.com/article").is_ok());
        assert!(validate_public_url("http://127.0.0.1:8080/secret").is_err());
        assert!(validate_public_url("http://localhost:11434/api").is_err());
        assert!(validate_public_url("http://169.254.169.254/latest").is_err());
        assert!(validate_public_url("http://10.0.0.1/admin").is_err());
        assert!(validate_public_url("file:///etc/passwd").is_err());
        assert!(validate_public_url("https://user:pass@example.com").is_err());
        assert!(!is_public_ip("192.168.1.1".parse().unwrap()));
        assert!(!is_public_ip("::1".parse().unwrap()));
        assert!(is_public_ip("93.184.216.34".parse().unwrap()));
    }
    #[test]
    fn html_extraction_preserves_title_source_url_and_strips_scripts() {
        let url = validate_public_url("https://example.com/post").unwrap();
        let html = br#"<html><head><title>Atlas &amp; SQLite</title><style>body{color:red}</style></head>
        <body><nav>Menu</nav><article><h1>Heading</h1><p>Local first works.</p><script>alert(1)</script></article></body></html>"#;
        let (name, bytes) = extract_web_document(&url, "text/html; charset=utf-8", html).unwrap();
        assert_eq!(name, "Atlas & SQLite.md");
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.contains("# Atlas & SQLite"));
        assert!(text.contains("Source URL: https://example.com/post"));
        assert!(text.contains("Local first works."));
        assert!(!text.contains("alert(1)"));
        assert!(!text.contains("color:red"));
    }
}
