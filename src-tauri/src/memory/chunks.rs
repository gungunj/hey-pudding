//! Offsets count Unicode scalar values, like Array.from in the desktop client.
use super::*;

pub fn index(db: &Connection, source: &str, text: &str, pdf: bool) -> Result<()> {
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM source_chunks WHERE source_id=?)",
        [source],
        |r| r.get::<_, bool>(0),
    )? {
        return Ok(());
    }
    let mut put =
        db.prepare("INSERT INTO source_chunks(source_id,ordinal,locator,text) VALUES(?,?,?,?)")?;
    let mut ordinal = 0;

    let mut page = 1;
    let mut buffer = String::new();
    let mut length = 0;
    for (offset, ch) in text.chars().chain(['\n']).enumerate() {
        let boundary = matches!(ch, '\n' | '\r' | '\x0c');
        if !boundary {
            buffer.push(ch);
            length += 1;
        }
        if boundary || length == 800 {
            let end = offset + usize::from(!boundary);
            if !buffer.trim().is_empty() {
                let mut loc = json!({"start":end-length,"end":end});
                if pdf {
                    loc["page"] = json!(page);
                }
                put.execute(params![source, ordinal, loc.to_string(), buffer])?;
                ordinal += 1;
            }
            buffer.clear();
            length = 0;
        }
        if ch == '\x0c' {
            page += 1;
        }
    }
    Ok(())
}

// The personal library is independent of claims. Project access requires
// an active evidence link and is checked again at query time.
pub fn library(db: &Connection, key: &str, text: &str, pdf: bool) -> Result<()> {
    let revision = format!("{:x}", Sha256::digest(text));
    let id = format!("library:{key}:{revision}");
    // A later OCR pass may extract different text from the same immutable file.
    db.execute(
        "DELETE FROM memory_sources WHERE scope_id='personal' AND kind='material'
        AND native_key=? AND revision<>? AND state='active'",
        params![key, revision],
    )?;
    db.execute(
        "INSERT INTO memory_sources(id,scope_id,kind,native_key,revision)
        SELECT ?1,'personal','material',?2,?3 WHERE EXISTS(SELECT 1 FROM materials WHERE id=?2)
        ON CONFLICT(scope_id,kind,native_key,revision) DO NOTHING",
        params![id, key, revision],
    )?;
    let source:Option<String>=db.query_row("SELECT id FROM memory_sources WHERE scope_id='personal' AND kind='material' AND native_key=? AND revision=? AND state='active'",params![key,revision],|r|r.get(0)).optional()?;
    if let Some(source) = source {
        index(db, &source, text, pdf)?;
    }
    Ok(())
}

pub fn backfill(db: &Connection) -> Result<()> {
    let mut docs = db.prepare("SELECT id,body FROM materials WHERE kind='text'")?;
    let mut rows = docs.query([])?;
    while let Some(r) = rows.next()? {
        let bytes: Vec<u8> = r.get(1)?;
        library(
            db,
            &r.get::<_, String>(0)?,
            std::str::from_utf8(&bytes).map_err(|_| INVALID)?,
            false,
        )?;
    }
    let mut linked=db.prepare("SELECT s.id,CAST(m.body AS TEXT),s.revision FROM memory_sources s JOIN materials m ON m.id=s.native_key
        WHERE s.kind='material' AND s.scope_id!='personal' AND s.state='active' AND m.kind='text'
        UNION ALL SELECT s.id,w.body,NULL FROM memory_sources s JOIN wiki_revisions w ON w.page=s.native_key AND CAST(w.version AS TEXT)=s.revision WHERE s.kind='wiki' AND s.state='active'")?;
    let mut rows = linked.query([])?;
    while let Some(r) = rows.next()? {
        let text: String = r.get(1)?;
        if let Some(revision) = r.get::<_, Option<String>>(2)? {
            if revision != format!("{:x}", Sha256::digest(&text)) {
                continue;
            }
        }
        index(db, &r.get::<_, String>(0)?, &text, false)?;
    }
    Ok(())
}
