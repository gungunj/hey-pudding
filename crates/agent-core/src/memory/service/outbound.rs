//! Local identifiers stay in the host. Only checked excerpts go to the provider.
use super::*;
use crate::context::{Reference, Turn};

pub struct Guard {
    chat: i64,
    space: String,
    seq: i64,
    prefs: Option<i64>,
    memory: Vec<(String, String, i64)>,
    wiki: Vec<(Vec<String>, String, Option<u64>)>,
}

pub(crate) fn eligible(db: &Connection, space: &str, id: &str) -> R<V> {
    let m = query::record(db, space, id)?;
    if m["status"] != "active"
        || m["confirmation"] != "confirmed"
        || m["visibility"] == "local_only"
        || scope(db, space)?["visibility"] == "local_only"
    {
        return Err(unavailable());
    }
    let ok:bool=db.query_row("SELECT count(*)>0 AND min(s.state='active' AND s.scope_id=? AND s.visibility!='local_only'
 AND s.kind IN ('turn','user_action') AND (s.kind!='turn' OR EXISTS(SELECT 1 FROM turns t WHERE t.chat=s.chat AND t.step=s.step)))
 FROM memory_evidence v JOIN memory_sources s ON s.id=v.source_id WHERE v.memory_id=?",params![space,id],|r|r.get(0))?;
    if !ok {
        return Err(unavailable());
    }
    Ok(m)
}

impl Guard {
    pub fn check(&self, db: &Connection) -> R<()> {
        let active: i64 = db.query_row(
            "SELECT json_extract(state,'$.selected') FROM workspace",
            [],
            |r| r.get(0),
        )?;
        if self.chat != active
            || selected(db)? != self.space
            || sequence(db, &self.space)? != self.seq
            || (self.prefs.is_some() && self.prefs != Some(sequence(db, "personal")?))
        {
            return Err(unavailable());
        }
        for (s, id, ver) in &self.memory {
            if eligible(db, s, id)?["version"] != *ver {
                return Err(unavailable());
            }
        }
        for (sources, key, version) in &self.wiki {
            if self.space != "personal" || scope(db, &self.space)?["visibility"] == "local_only" {
                return Err(unavailable());
            }
            if let Some(ver) = version {
                let current: Option<i64> = db.query_row(
                    "SELECT max(version) FROM wiki_revisions WHERE page=?",
                    [key],
                    |r| r.get(0),
                )?;
                if current != i64::try_from(*ver).ok() {
                    return Err(unavailable());
                }
            } else if sources.is_empty() {
                return Err(unavailable());
            }
            for id in sources {
                if !db.query_row("SELECT EXISTS(SELECT 1 FROM wiki w JOIN materials m ON m.id=w.source WHERE w.source=?1)
 AND NOT EXISTS(SELECT 1 FROM memory_sources WHERE kind='material' AND native_key=?1 AND visibility='local_only')",[id],|r|r.get::<_,bool>(0))?{return Err(unavailable())}
            }
        }
        Ok(())
    }
}

pub fn bind(
    db: &Connection,
    bindings: &V,
    refs: &[Reference],
    history: &mut Vec<Turn>,
) -> R<Guard> {
    let chat = num(bindings, "chat")?;
    let space = selected(db)?;
    let prefs = bindings["preferences"] == true && space != "personal";
    let mut guard = Guard {
        chat,
        seq: sequence(db, &space)?,
        space: space.clone(),
        prefs: if prefs {
            Some(sequence(db, "personal")?)
        } else {
            None
        },
        memory: vec![],
        wiki: vec![],
    };
    if bindings["scope_id"] != space {
        return Err(unavailable());
    }
    let keys = bindings["references"].as_array().ok_or_else(invalid)?;
    if keys.len() != refs.len() {
        return Err(invalid());
    }
    for (key, reference) in keys.iter().zip(refs) {
        if let Reference::Wiki { version, .. } = reference {
            let sources: Vec<String> =
                serde_json::from_value(key["sources"].clone()).map_err(|_| invalid())?;
            guard
                .wiki
                .push((sources, string(key, "page")?.into(), *version));
            continue;
        }
        let s = string(key, "scope_id")?;
        let id = string(key, "id")?;
        if s != space && !(prefs && s == "personal") {
            return Err(unavailable());
        }
        let m = eligible(db, s, id)?;
        if m["version"] != key["version"] || (s != space && m["kind"] != "preference") {
            return Err(unavailable());
        }
        let e = &m["event"];
        match reference {
            Reference::Memory { category, excerpt } => {
                let mut text = string(&m, "body")?.to_owned();
                if let Some(due) = e["due_date"].as_str() {
                    text.push_str(&format!(" · {due} ({})", string(e, "zone")?))
                }
                if *excerpt != text || m["kind"] != *category || m["semantic_key"] == "trip" {
                    return Err(unavailable());
                }
            }
            Reference::Trip {
                start,
                end,
                zone,
                note,
            } if m["semantic_key"] == "trip"
                && e["start_date"] == *start
                && e["end_date"] == *end
                && e["zone"] == *zone
                && e["note"].as_str() == note.as_deref() => {}
            _ => return Err(unavailable()),
        }
        guard
            .memory
            .push((s.into(), id.into(), num(&m, "version")?));
    }
    guard.check(db)?;
    // Historical turns with derived content, forgotten claims or restricted dependencies stay local.
    if scope(db, &space)?["visibility"] == "local_only" {
        history.clear();
        return Ok(guard);
    }
    let salt: String =
        db.query_row("SELECT salt FROM memory_scopes WHERE id=?", [&space], |r| {
            r.get(0)
        })?;
    let mut allowed = vec![];
    for t in history.drain(..) {
        let step:Option<i64>=db.query_row("SELECT step FROM turns WHERE chat=?1 AND json_extract(body,'$.question')=?2 AND json_extract(body,'$.answer')=?3
 AND json_extract(body,'$.model') IS NOT NULL AND coalesce(json_array_length(body,'$.memoryIds'),0)=0 AND coalesce(json_array_length(body,'$.references'),0)=0
 AND NOT EXISTS(SELECT 1 FROM memory_sources s WHERE s.chat=turns.chat AND s.step=turns.step)
 ORDER BY step DESC LIMIT 1",params![chat,t.question,t.answer],|r|r.get(0)).optional()?;
        if let Some(step) = step {
            let revision = format!("{:x}", Sha256::digest(&t.question));
            let origin = digest(&json!([space, "turn", format!("{chat}:{step}"), revision]));
            let blocked=db.query_row("SELECT EXISTS(SELECT 1 FROM memory_suppressions WHERE scope_id=? AND origin_digest IN (?,?))",
 params![space,digest(&json!([salt,origin])),digest(&json!([salt,format!("turn:{space}:{chat}:{step}")]))],|r|r.get::<_,bool>(0))?;
            if !blocked {
                allowed.push(t)
            }
        }
    }
    *history = allowed;
    Ok(guard)
}
