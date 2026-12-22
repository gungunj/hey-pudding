// The model can propose summaries and evidence indices only. Pudding supplies
// the actual quotations and source identifiers and owns all writes.
use super::materials::data;
use crate::{
    providers::{completion::Completion, Profile},
    storage::Storage,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{process::Stdio, time::Duration};
use tauri::{State, WebviewWindow};
use tokio::io::AsyncWriteExt;

type Result<T> = std::result::Result<T, &'static str>;
const ERROR: &str = "wikiError";
const MODEL: &str = "wikiModel";
const EMPTY: &str = "wikiUnreadable";

fn with_db<T>(
    window: &WebviewWindow,
    storage: &Storage,
    f: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    storage.with_db(window, ERROR, f)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Entry {
    #[serde(default)]
    category: String,
    #[serde(default)]
    article: String,
    title: String,
    summary: String,
    quote: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    overview: Option<Overview>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
struct Overview {
    sources: Vec<String>,
    text: String,
}
#[derive(Serialize)]
pub struct Contribution {
    source: String,
    model: String,
    entries: Vec<Entry>,
}

fn list(db: &Connection) -> Result<Vec<Contribution>> {
    let mut stmt = db
        .prepare("SELECT source,model,entries FROM wiki ORDER BY rowid DESC")
        .map_err(|_| ERROR)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(|_| ERROR)?;
    rows.map(|row| {
        let (source, model, raw) = row.map_err(|_| ERROR)?;
        Ok(Contribution {
            source,
            model,
            entries: serde_json::from_str(&raw).map_err(|_| ERROR)?,
        })
    })
    .collect()
}

fn commit(db: &Connection, id: &str, model: &str, entries: &[Entry]) -> Result<()> {
    if entries.is_empty() {
        return Err(EMPTY);
    }
    let tx = db.unchecked_transaction().map_err(|_| ERROR)?;
    for summary in entries.iter().filter_map(|entry| entry.overview.as_ref()) {
        for dep in summary.sources.iter().filter(|dep| dep.as_str() != id) {
            tx.query_row("SELECT 1 FROM wiki WHERE source=?", [dep], |_| Ok(()))
                .map_err(|_| ERROR)?;
        }
    }
    let raw = serde_json::to_string(entries).map_err(|_| ERROR)?;
    // The foreign key rejects late completions after removal. Never replace a
    // concurrent import or partially commit an incomplete document.
    tx.execute(
        "INSERT INTO wiki(source,model,entries) VALUES(?,?,?) ON CONFLICT(source) DO NOTHING",
        params![id, model, raw],
    )
    .map_err(|_| ERROR)?;
    tx.commit().map_err(|_| ERROR)
}

// A removed source must not survive inside another source's synthesis.
pub(crate) fn withdraw(db: &Connection, id: &str) -> Result<()> {
    withdraw_many(db, &std::collections::HashSet::from([id.to_owned()]))
}

pub(crate) fn withdraw_many(
    db: &Connection,
    ids: &std::collections::HashSet<String>,
) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    for id in ids {
        db.execute("DELETE FROM wiki WHERE source=?", [id])
            .map_err(|_| ERROR)?;
    }
    for mut record in list(db)? {
        let mut changed = false;
        for entry in &mut record.entries {
            if entry
                .overview
                .as_ref()
                .is_some_and(|o| o.sources.iter().any(|s| ids.contains(s)))
            {
                entry.overview = None;
                changed = true;
            }
        }
        if changed {
            let raw = serde_json::to_string(&record.entries).map_err(|_| ERROR)?;
            db.execute(
                "UPDATE wiki SET entries=? WHERE source=?",
                params![raw, record.source],
            )
            .map_err(|_| ERROR)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn list_wiki(window: WebviewWindow, storage: State<Storage>) -> Result<Vec<Contribution>> {
    with_db(&window, &storage, list)
}
#[tauri::command]
pub fn undo_wiki(window: WebviewWindow, storage: State<Storage>, id: String) -> Result<()> {
    with_db(&window, &storage, |db| {
        let tx = db.unchecked_transaction().map_err(|_| ERROR)?;
        withdraw(&tx, &id)?;
        tx.commit().map_err(|_| ERROR)
    })
}

async fn extract(kind: &str, body: Vec<u8>) -> Result<String> {
    if kind == "text" {
        return String::from_utf8(body).map_err(|_| EMPTY);
    }
    let exe = std::env::current_exe().map_err(|_| EMPTY)?;
    let mut dir = exe.parent().ok_or(EMPTY)?;
    if cfg!(test) {
        dir = dir.parent().ok_or(EMPTY)?
    }
    let mut child = tokio::process::Command::new(dir.join("pudding-extract"))
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| EMPTY)?;
    child
        .stdin
        .take()
        .ok_or(EMPTY)?
        .write_all(&body)
        .await
        .map_err(|_| EMPTY)?;
    let out = child.wait_with_output().await.map_err(|_| EMPTY)?;
    if !out.status.success() {
        return Err(EMPTY);
    }
    String::from_utf8(out.stdout).map_err(|_| EMPTY)
}

async fn searchable_text(
    window: &tauri::WebviewWindow,
    storage: &crate::storage::Storage,
    id: &str,
    kind: &str,
    body: Vec<u8>,
) -> Result<String> {
    let text = tokio::time::timeout(Duration::from_secs(180), extract(kind, body))
        .await
        .map_err(|_| EMPTY)??;
    if kind != "text" {
        if text.trim().is_empty() || text.len() > 8 * 1024 * 1024 {
            return Err(EMPTY);
        }
        with_db(window, storage, |db| {
            let tx = db.unchecked_transaction().map_err(|_| ERROR)?;
            if !tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM materials WHERE id=? AND kind=?)",
                    rusqlite::params![id, kind],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(|_| ERROR)?
            {
                return Err(ERROR);
            }
            agent_core::memory::chunks::library(&tx, id, &text, kind == "pdf").map_err(|_| ERROR)?;
            tx.commit().map_err(|_| ERROR)
        })?;
    }
    Ok(text.replace('\x0c', "\n\n"))
}

#[tauri::command]
pub async fn index_attachment(
    window: tauri::WebviewWindow,
    storage: tauri::State<'_, crate::storage::Storage>,
    id: String,
) -> Result<()> {
    let (kind, body) = with_db(&window, &storage, |db| data(db, &id))?;
    searchable_text(&window, &storage, &id, &kind, body).await?;
    Ok(())
}

fn sections(text: &str) -> Result<Vec<Vec<String>>> {
    let mut blocks = Vec::new();
    let mut block = Vec::new();
    let mut size = 0;
    for line in text.lines().map(str::trim).filter(|s| !s.is_empty()) {
        for chars in line.chars().collect::<Vec<_>>().chunks(400) {
            if size + chars.len() > 2600 || block.len() >= 80 {
                blocks.push(std::mem::take(&mut block));
                if blocks.len() >= 32 {
                    return Err("wikiLong");
                }
                size = 0;
            }
            size += chars.len();
            block.push(chars.iter().collect());
        }
    }
    if block.is_empty() {
        return Err(EMPTY);
    }
    blocks.push(block);
    Ok(blocks)
}

fn extract_json_slice(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let body = rest
            .split_once('\n')
            .map(|(_, after)| after)
            .unwrap_or(rest);
        if let Some(end) = body.rfind("```") {
            return body[..end].trim();
        }
    }
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if start < end {
            return &trimmed[start..=end];
        }
    }
    trimmed
}

fn parse(raw: &str, lines: &[String]) -> Result<Vec<Entry>> {
    #[derive(Deserialize)]
    struct Suggestion {
        #[serde(default)]
        category: String,
        #[serde(default)]
        article: String,
        title: String,
        summary: String,
        evidence: usize,
    }
    #[derive(Deserialize)]
    struct Output {
        topics: Vec<Suggestion>,
    }
    let output: Output = serde_json::from_str(raw)
        .or_else(|_| serde_json::from_str(extract_json_slice(raw)))
        .map_err(|_| ERROR)?;
    let mut entries = vec![];
    for suggestion in output.topics.into_iter().take(5) {
        let title = suggestion
            .title
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let summary = suggestion.summary.trim().to_string();
        let Some(quote) = lines.get(suggestion.evidence) else {
            continue;
        };
        if title.is_empty()
            || title.chars().count() > 80
            || summary.is_empty()
            || summary.chars().count() > 700
        {
            continue;
        }
        entries.push(Entry {
            category: suggestion
                .category
                .split('/')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .take(3)
                .map(|s| s.chars().take(40).collect::<String>())
                .collect::<Vec<_>>()
                .join("/"),
            article: suggestion.article.trim().chars().take(4000).collect(),
            title,
            summary,
            quote: quote.clone(),
            overview: None,
        });
    }
    if entries.is_empty() {
        return Err(ERROR);
    }
    Ok(entries)
}

// Synthesize from original passages, never from an older generated synthesis.
// Bind the result to its exact inputs so removing a source invalidates it.
async fn synthesize(
    client: &mut Completion<'_>,
    source: &str,
    previous: &[Contribution],
    entries: &mut [Entry],
) -> Result<()> {
    let mut seen = std::collections::HashSet::new();
    if previous.is_empty() {
        return Ok(());
    }
    let system = include_str!("../../prompts/wiki-overview.md").trim();
    for i in 0..entries.len() {
        let title = entries[i].title.to_lowercase();
        if !seen.insert(title.clone()) {
            continue;
        }
        let mut sources = vec![source.to_owned()];
        let mut excerpts = vec![];
        for entry in entries.iter().filter(|e| e.title.to_lowercase() == title) {
            excerpts.push(format!("[1] {}", entry.quote));
        }
        for record in previous {
            for entry in record
                .entries
                .iter()
                .filter(|e| e.title.to_lowercase() == title)
            {
                if sources.last() != Some(&record.source) {
                    sources.push(record.source.clone());
                }
                excerpts.push(format!("[{}] {}", sources.len(), entry.quote));
            }
        }
        if sources.len() < 2 {
            continue;
        }
        let evidence = excerpts.join("\n");
        if evidence.chars().count() > 4500 {
            continue;
        }
        let user = json!({"title": title, "evidence": evidence}).to_string();
        let text = client.generate(system, &user, None, 600).await?;
        if !text.is_empty() && text.chars().count() <= 2400 {
            entries[i].overview = Some(Overview { sources, text });
        }
    }
    Ok(())
}

async fn compile(
    client: &mut Completion<'_>,
    text: &str,
    mut known: Vec<String>,
) -> Result<Vec<Entry>> {
    let blocks = sections(text)?;
    let base_system = include_str!("../../prompts/wiki.md").trim();
    let remote_system = format!(
        "{base_system}\nReturn ONLY a JSON object matching: {{\"topics\":[{{\"title\":\"...\",\"category\":\"Group/Subgroup\",\"summary\":\"...\",\"article\":\"...\",\"evidence\":0}}]}}"
    );
    let mut entries = vec![];
    for lines in blocks {
        let source = lines
            .iter()
            .enumerate()
            .map(|(i, line)| format!("{i}: {line}"))
            .collect::<Vec<_>>()
            .join("\n");
        let user = json!({
            "existing": known.iter().take(60).collect::<Vec<_>>(),
            "source": source
        })
        .to_string();
        let schema = json!({"type":"object","required":["topics"],"properties":{"topics":{"type":"array","minItems":1,"maxItems":5,"items":{"type":"object","required":["title","category","summary","article","evidence"],"properties":{"title":{"type":"string"},"category":{"type":"string"},"article":{"type":"string"},"summary":{"type":"string"},"evidence":{"type":"integer","minimum":0,"maximum":lines.len()-1}}}}}});
        let system = if client.local() {
            base_system
        } else {
            &remote_system
        };
        let raw = client.generate(system, &user, Some(schema), 3200).await?;
        for entry in parse(&raw, &lines)? {
            if !known.contains(&entry.title) {
                known.insert(0, entry.title.clone())
            }
            entries.push(entry);
        }
    }
    Ok(entries)
}

// The frontend serializes jobs. A synchronous cancel can arrive before
// the asynchronous command registers, so retain its unique attempt ID.
enum Job {
    Idle,
    Cancelled(String),
    Running(String, tokio::sync::oneshot::Sender<()>),
}
impl Job {
    fn start(&mut self, token: &str) -> Result<tokio::sync::oneshot::Receiver<()>> {
        match self {
            Self::Cancelled(id) if id == token => return Err("wikiCancelled"),
            Self::Running(..) => return Err(ERROR),
            _ => {}
        }
        let (send, recv) = tokio::sync::oneshot::channel();
        *self = Self::Running(token.to_owned(), send);
        Ok(recv)
    }

    fn cancel(&mut self, token: String) {
        if matches!(self, Self::Running(id, _) if id != &token) {
            return;
        }
        if let Self::Running(_, send) = std::mem::replace(self, Self::Cancelled(token)) {
            let _ = send.send(());
        }
    }

    fn finish(&mut self, token: &str) -> Result<()> {
        if !matches!(self, Self::Running(id, _) if id == token) {
            return Err("wikiCancelled");
        }
        *self = Self::Idle;
        Ok(())
    }
}
static ACTIVE: std::sync::Mutex<Job> = std::sync::Mutex::new(Job::Idle);

#[tauri::command]
pub fn cancel_wiki(window: WebviewWindow, token: String) -> Result<()> {
    if window.label() != "main" {
        return Err(ERROR);
    }
    ACTIVE.lock().map_err(|_| ERROR)?.cancel(token);
    Ok(())
}

fn context(
    db: &Connection,
    profile: &Profile,
    approved_base: Option<&str>,
) -> Result<Vec<Contribution>> {
    if profile.local() {
        return list(db);
    }
    if approved_base != Some(profile.base.as_str()) {
        return Err(ERROR);
    }
    list(db)
}

#[tauri::command]
pub async fn index_wiki(
    window: WebviewWindow,
    storage: State<'_, Storage>,
    id: String,
    profile: Profile,
    approved_base: Option<String>,
    token: String,
) -> Result<()> {
    profile.validate().map_err(|_| MODEL)?;
    let input = with_db(&window, &storage, |db| {
        if db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM wiki WHERE source=?)",
                [&id],
                |r| r.get::<_, bool>(0),
            )
            .map_err(|_| ERROR)?
        {
            return Ok(None);
        }
        let previous = context(db, &profile, approved_base.as_deref())?;
        Ok(Some((previous, data(db, &id)?)))
    })?;
    let Some((previous, (kind, body))) = input else {
        return Ok(());
    };
    let cancelled = ACTIVE.lock().map_err(|_| ERROR)?.start(&token)?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(900);
    let process = async {
        let mut known = Vec::new();
        // Keep the cloud indexing prompt limited to this import. Only synthesis
        // receives prior quotations, and only for matching topics.
        for entry in previous.iter().filter(|_| profile.local()).flat_map(|p| &p.entries) {
            if !known.contains(&entry.title) {
                known.push(entry.title.clone());
            }
            if known.len() == 60 {
                break;
            }
        }
        let text = searchable_text(&window, &storage, &id, &kind, body).await?;
        let mut client = Completion::new(&profile).await?;
        let entries = compile(&mut client, &text, known).await?;
        Ok::<_, &'static str>((client, entries))
    };
    let finish = async {
        let (mut client, mut entries) = tokio::time::timeout_at(deadline, process)
            .await
            .map_err(|_| "timedOut")??;
        // Recheck live contributions after the potentially long compilation.
        let previous = with_db(&window, &storage, |db| context(db, &profile, approved_base.as_deref()))?;
        // Optional synthesis has a separate budget. Keep completed topics on timeout.
        let _ = tokio::time::timeout_at(
            deadline.min(tokio::time::Instant::now() + Duration::from_secs(120)),
            synthesize(&mut client, &id, &previous, &mut entries),
        )
        .await;
        Ok(entries)
    };
    let result: Result<Vec<Entry>> = tokio::select! {
        biased;
        _ = cancelled => return Err("wikiCancelled"),
        result = finish => result,
    };
    ACTIVE.lock().map_err(|_| ERROR)?.finish(&token)?;
    let entries = result?;
    with_db(&window, &storage, |db| {
        commit(db, &id, &profile.model, &entries)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancel_before_start_or_commit_never_affects_the_next_attempt() {
        let mut job = Job::Idle;
        job.cancel("early".into());
        assert!(matches!(job.start("early"), Err("wikiCancelled")));
        let mut signal = job.start("running").unwrap();
        job.cancel("running".into());
        assert_eq!(signal.try_recv(), Ok(()));
        assert!(job.finish("running").is_err());
        let _retry = job.start("retry").unwrap();
        job.cancel("running".into());
        assert!(job.finish("retry").is_ok());
    }
    #[test]
    fn only_real_evidence() {
        let lines = vec!["The route is open".to_owned()];
        let good = r#"{"topics":[{"title":"Trip","summary":"Route undecided","evidence":0}]}"#;
        assert_eq!(parse(good, &lines).unwrap()[0].quote, lines[0]);
        assert!(parse(&good.replace(":0", ":2"), &lines).is_err());
        assert!(sections("  ").is_err());
        assert!(sections(&"行".repeat(90000)).is_err());
    }
    #[test]
    fn configured_wiki_model_requires_matching_endpoint_for_synthesis() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::storage::open(dir.path()).unwrap();
        db.execute(
            "INSERT INTO materials VALUES ('x','file.md','text',X'61')",
            [],
        )
        .unwrap();
        let entries = parse(
            r#"{"topics":[{"title":"Private","summary":"Private","evidence":0}]}"#,
            &["secret".into()],
        )
        .unwrap();
        commit(&db, "x", "local", &entries).unwrap();
        let mut profile = Profile {
            provider: "custom".into(),
            base: "https://example.com/v1".into(),
            model: "test".into(),
            session_only: true,
        };
        assert!(context(&db, &profile, None).is_err());
        assert!(context(&db, &profile, Some("https://other.example")).is_err());
        assert_eq!(context(&db, &profile, Some(&profile.base)).unwrap()[0].entries[0].quote, "secret");
        profile.provider = "ollama".into();
        profile.base = crate::providers::LOCAL.into();
        assert_eq!(
            context(&db, &profile, None).unwrap()[0].entries[0].quote,
            "secret"
        );
    }
    #[test]
    fn persistent_idempotent_cascade() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::storage::open(dir.path()).unwrap();
        db.execute(
            "INSERT INTO materials VALUES ('x','file.md','text',X'61')",
            [],
        )
        .unwrap();
        let entries = [Entry {
            category: String::new(),
            article: String::new(),
            title: "Topic".into(),
            summary: "Summary".into(),
            quote: "a".into(),
            overview: None,
        }];
        commit(&db, "x", "first", &entries).unwrap();
        commit(&db, "x", "duplicate", &entries).unwrap();
        drop(db);
        let db = crate::storage::open(dir.path()).unwrap();
        let pages = list(&db).unwrap();
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].model, "first");
        db.execute(
            "INSERT INTO materials VALUES ('y','second.md','text',X'62')",
            [],
        )
        .unwrap();
        let mut merged = entries.clone();
        merged[0].overview = Some(Overview {
            sources: vec!["y".into(), "x".into()],
            text: "combined".into(),
        });
        commit(&db, "y", "local", &merged).unwrap();
        withdraw(&db, "x").unwrap();
        let after = list(&db).unwrap();
        assert_eq!(after.len(), 1);
        assert!(after[0].entries[0].overview.is_none());
        assert!(commit(&db, "y", "late", &merged).is_err());
        db.execute("DELETE FROM materials", []).unwrap();
        assert!(list(&db).unwrap().is_empty());
        assert!(commit(&db, "x", "late", &entries).is_err());
    }
    #[test]
    fn parses_fenced_and_wrapped_json_from_cloud_models() {
        let lines = vec!["SQLite chosen for Atlas".to_owned()];
        let fenced = "```json\n{\"topics\":[{\"title\":\"Atlas\",\"summary\":\"Uses SQLite\",\"evidence\":0}]}\n```";
        let parsed = parse(fenced, &lines).unwrap();
        assert_eq!(parsed[0].title, "Atlas");
        assert_eq!(parsed[0].quote, lines[0]);

        let wrapped = "Here is the JSON:\n{\"topics\":[{\"title\":\"Atlas\",\"summary\":\"Uses SQLite\",\"evidence\":0}]}";
        assert_eq!(parse(wrapped, &lines).unwrap()[0].title, "Atlas");
    }

    #[tokio::test]
    #[ignore = "requires local Ollama"]
    async fn local_wiki() {
        let profile = Profile {
            provider: "ollama".into(),
            base: crate::providers::LOCAL.into(),
            model: "qwen2.5:7b".into(),
            session_only: false,
        };
        let mut client = Completion::new(&profile).await.unwrap();
        let entries = compile(
            &mut client,
            "海岸徒步：周六上午海滨步道关闭，下午两点恢复开放。\n轮渡：风大时停航。",
            vec!["海岸徒步".into()],
        )
        .await
        .unwrap();
        let mut more = parse(
            r#"{"topics":[{"title":"海岸徒步","summary":"时间有变","evidence":0}]}"#,
            &["更新：海滨步道周六延迟至下午三点开放。".into()],
        )
        .unwrap();
        synthesize(
            &mut client,
            "b",
            &[Contribution {
                source: "a".into(),
                model: "local".into(),
                entries: entries.clone(),
            }],
            &mut more,
        )
        .await
        .unwrap();
        assert_eq!(more[0].overview.as_ref().unwrap().sources, ["b", "a"]);
        assert!(
            entries
                .iter()
                .any(|e| e.title == "海岸徒步" && e.quote.contains("步道")),
            "{entries:?}"
        );
    }
}

// Manual changes are append-only and separate from the model's source index.
#[derive(Serialize)]
pub struct Revision {
    page: String,
    version: i64,
    body: String,
    created: i64,
}
fn revisions(db: &Connection, page: Option<&str>) -> Result<Vec<Revision>> {
    let mut stmt=db.prepare("SELECT page,version,body,created FROM wiki_revisions AS r
 WHERE (?1 IS NOT NULL AND page=?1) OR (?1 IS NULL AND version=(SELECT MAX(version) FROM wiki_revisions WHERE page=r.page))
 ORDER BY version DESC").map_err(|_|ERROR)?;
    let rows = stmt
        .query_map([page], |row| {
            Ok(Revision {
                page: row.get(0)?,
                version: row.get(1)?,
                body: row.get(2)?,
                created: row.get(3)?,
            })
        })
        .map_err(|_| ERROR)?;
    rows.collect::<rusqlite::Result<_>>().map_err(|_| ERROR)
}
fn revise(db: &Connection, page: &str, base: i64, body: &str) -> Result<Revision> {
    if page.trim().is_empty() || body.trim().is_empty() || body.len() > 2_000_000 {
        return Err(ERROR);
    }
    let mut stmt = db
        .prepare(
            "INSERT INTO wiki_revisions(page,version,body)
 SELECT ?1,?2+1,?3 WHERE COALESCE((SELECT MAX(version) FROM wiki_revisions WHERE page=?1),0)=?2
 RETURNING page,version,body,created",
        )
        .map_err(|_| ERROR)?;
    stmt.query_row(params![page, base, body], |row| {
        Ok(Revision {
            page: row.get(0)?,
            version: row.get(1)?,
            body: row.get(2)?,
            created: row.get(3)?,
        })
    })
    .map_err(|e| {
        if matches!(e, rusqlite::Error::QueryReturnedNoRows) {
            "wikiConflict"
        } else {
            ERROR
        }
    })
}

#[tauri::command]
pub fn wiki_revisions(
    window: WebviewWindow,
    storage: State<Storage>,
    page: Option<String>,
) -> Result<Vec<Revision>> {
    with_db(&window, &storage, |db| revisions(db, page.as_deref()))
}
#[tauri::command]
pub fn save_wiki_revision(
    window: WebviewWindow,
    storage: State<Storage>,
    page: String,
    base: i64,
    body: String,
) -> Result<Revision> {
    with_db(&window, &storage, |db| revise(db, &page, base, &body))
}

#[test]
fn wiki_revision_history() {
    let dir = tempfile::tempdir().unwrap();
    let db = crate::storage::open(dir.path()).unwrap();
    assert_eq!(revise(&db, "topic", 0, "first").unwrap().version, 1);
    assert_eq!(revise(&db, "topic", 0, "stale").err(), Some("wikiConflict"));
    assert!(revise(&db, "topic", 1, " ").is_err());
    revise(&db, "topic", 1, "second").unwrap();
    revise(&db, "other", 0, "content").unwrap();
    drop(db);
    let db = crate::storage::open(dir.path()).unwrap();
    assert_eq!(revisions(&db, None).unwrap().len(), 2);
    let history = revisions(&db, Some("topic")).unwrap();
    assert_eq!(history[0].body, "second");
    assert_eq!(history[1].body, "first");
}
