use super::*;
use origin::{attach, normalize, resolve, suppress};
use query::record;

fn visibility(r: &V) -> R<&str> {
    match r["visibility"].as_str() {
        None if r["visibility"].is_null() => Ok("private"),
        Some(v @ ("private" | "local_only" | "shared")) => Ok(v),
        _ => Err(invalid()),
    }
}
fn version_map(db: &Connection, s: &str, ids: &[&str]) -> R<V> {
    let mut versions = json!({});
    for id in ids {
        let v: i64 = db
            .query_row(
                "SELECT version FROM memories WHERE id=? AND scope_id=?",
                params![id, s],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(unavailable)?;
        versions[*id] = json!(v)
    }
    if ids.is_empty() {
        versions[s] = scope(db, s)?["revision"].clone()
    }
    Ok(versions)
}
#[allow(clippy::too_many_arguments)]
pub(super) fn log(
    db: &Connection,
    s: &str,
    caller: &str,
    op: &str,
    hash: &str,
    action: &str,
    ids: &[&str],
    mut result: V,
    inverse: V,
) -> R<V> {
    let versions = version_map(db, s, ids)?;
    db.execute("INSERT INTO memory_changes(op_id,scope_id,caller_id,request_digest,action,affected_ids,versions,result,inverse,created_at)
 VALUES(?,?,?,?,?,?,?,?,?,?)",params![op,s,caller,hash,action,json!(ids).to_string(),versions.to_string(),result.to_string(),(!inverse.is_null()).then(||inverse.to_string()),now()])?;
    result["seq"] = json!(db.last_insert_rowid());
    result["versions"] = versions;
    result["affected_ids"] = json!(ids);
    result["op_id"] = json!(op);
    result["replayed"] = json!(false);
    enrich(db, s, action, result)
}
fn enrich(db: &Connection, s: &str, action: &str, mut v: V) -> R<V> {
    if action.ends_with("_scope") {
        v["scope"] = scope(db, s)?
    }
    if action == "reschedule" {
        if let Ok(m) = record(db, s, string(&v, "memory_id")?) {
            v["event"] = m["event"].clone()
        }
    }
    Ok(v)
}
fn event(db: &Connection, id: &str, e: &V, old: &V) -> R<()> {
    if !e.is_object()
        || ["start_date", "end_date", "due_date", "zone"]
            .iter()
            .any(|k| !e[k].is_null() && !e[k].is_string())
    {
        return Err(invalid());
    }
    let start = e["start_date"].as_str();
    let end = e["end_date"].as_str();
    let due = e["due_date"].as_str();
    let zone = e["zone"].as_str();
    match (start, end, due, zone) {
        (None, None, None, None) if old.is_null() => (),
        (Some(a), Some(b), None, Some(z)) if a <= b => {
            date(a, z).map_err(|_| invalid())?;
            date(b, z).map_err(|_| invalid())?;
        }
        (None, None, Some(d), Some(z)) if old["route_open"].is_null() => {
            date(d, z).map_err(|_| invalid())?
        }
        _ => return Err(invalid()),
    }
    db.execute("INSERT INTO memory_events(memory_id,start_date,end_date,due_date,zone) VALUES(?,?,?,?,?)
 ON CONFLICT(memory_id) DO UPDATE SET start_date=excluded.start_date,end_date=excluded.end_date,due_date=excluded.due_date,zone=excluded.zone",params![id,start,end,due,zone])?;
    Ok(())
}
fn bump(db: &Connection, id: &str) -> R<()> {
    db.execute(
        "UPDATE memories SET version=version+1,updated_at=? WHERE id=?",
        params![now(), id],
    )?;
    Ok(())
}
fn prior(db: &Connection, s: &str, r: &V) -> R<V> {
    let m = record(db, s, string(r, "memory_id")?)?;
    let version = num(&m, "version")?;
    if num(r, "expected_version")? != version {
        return Err(conflict(version));
    }
    if m["status"] != "active" && !(m["status"] == "expired" && r["action"] == "forget") {
        return Err(err("invalidState"));
    }
    Ok(m)
}
fn insert(db: &Connection, id: &str, m: &V) -> R<()> {
    let title = string(m, "title")?;
    let body = string(m, "body")?;
    if title.len() > 512 || body.chars().count() > 1000 {
        return Err(invalid());
    }
    db.execute("INSERT INTO memories(id,scope_id,kind,semantic_key,title,body,assertion_type,confirmation,visibility,supersedes_id,reason,created_at,updated_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",params![id,string(m,"scope_id")?,string(m,"kind")?,m["semantic_key"].as_str(),title,body,string(m,"assertion_type")?,string(m,"confirmation")?,visibility(m)?,m["supersedes_id"].as_str(),m["reason"].as_str(),now(),now()])?;
    Ok(())
}
fn strip_punct(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn has_negation(text: &str) -> bool {
    if text
        .chars()
        .any(|c| matches!(c, '不' | '没' | '别' | '勿' | '非'))
    {
        return true;
    }
    text.split(|c: char| !c.is_ascii_alphanumeric() && c != '\'')
        .map(str::to_ascii_lowercase)
        .any(|w| {
            matches!(
                w.as_str(),
                "no" | "not" | "never" | "none" | "don't" | "doesn't" | "won't" | "avoid"
            )
        })
}

fn digit_tokens(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch.is_ascii_digit() {
            cur.push(ch);
        } else if !cur.is_empty() {
            tokens.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

fn ascii_content_words(text: &str) -> std::collections::HashSet<String> {
    text.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| w.len() >= 2 && !w.bytes().all(|b| b.is_ascii_digit()))
        .map(str::to_ascii_lowercase)
        .filter(|w| {
            !matches!(
                w.as_str(),
                "to" | "for"
                    | "the"
                    | "and"
                    | "or"
                    | "in"
                    | "on"
                    | "of"
                    | "is"
                    | "be"
                    | "my"
                    | "we"
                    | "use"
                    | "using"
                    | "with"
                    | "prefer"
                    | "decided"
                    | "decide"
                    | "like"
                    | "want"
                    | "will"
                    | "always"
            )
        })
        .collect()
}

fn has_cjk(text: &str) -> bool {
    text.chars().any(|c| ('\u{3400}'..='\u{9FFF}').contains(&c))
}

fn similar_extraction_body(existing: &str, candidate: &str) -> bool {
    if has_negation(existing) != has_negation(candidate) {
        return false;
    }
    let da = digit_tokens(existing);
    let db = digit_tokens(candidate);
    if (!da.is_empty() || !db.is_empty()) && da != db {
        return false;
    }
    let wa = ascii_content_words(existing);
    let wb = ascii_content_words(candidate);
    if !wa.is_empty() && !wb.is_empty() && !wa.is_subset(&wb) && !wb.is_subset(&wa) {
        return false;
    }
    let a = strip_punct(existing);
    let b = strip_punct(candidate);
    if a == b {
        return true;
    }
    let (short, long) = if a.chars().count() <= b.chars().count() {
        (&a, &b)
    } else {
        (&b, &a)
    };
    if short.chars().count() >= 6 && long.contains(short.as_str()) {
        return true;
    }
    !has_cjk(existing)
        && !has_cjk(candidate)
        && wa.len().min(wb.len()) >= 3
        && (wa.is_subset(&wb) || wb.is_subset(&wa))
}

type Outcome = (Vec<String>, V, V);
fn store(db: &Connection, s: &str, r: &V, auto: Option<&str>) -> R<Outcome> {
    let kind = string(r, "kind")?;
    if !matches!(kind, "event" | "decision" | "preference")
        || (kind != "event" && !r["event"].is_null())
    {
        return Err(invalid());
    }
    let body = string(r, "body")?;
    let key = if r["semantic_key"].is_null() {
        None
    } else {
        Some(string(r, "semantic_key")?)
    };
    if key == Some("trip") || key.is_some_and(|k| k.len() > 128) {
        return Err(invalid());
    }
    let o = resolve(db, s, r, body, auto.is_some())?;
    if r.get("memory_id").is_some() {
        let m = prior(db, s, r)?;
        let id = string(&m, "id")?;
        if m["kind"] != kind
            || m["body"] != body
            || m["semantic_key"] == "trip"
            || m["confirmation"] != "confirmed"
            || o.actor != "import"
        {
            return Err(invalid());
        }
        let exists = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM memory_evidence WHERE memory_id=? AND fingerprint=?)",
            params![id, o.fingerprint],
            |row| row.get::<_, bool>(0),
        )?;
        let inverse = if exists {
            V::Null
        } else {
            let eid = attach(db, id, &o)?;
            bump(db, id)?;
            json!({"detach":eid})
        };
        return Ok((
            vec![id.into()],
            json!({"memory_id":id,"confirmation":"confirmed","outcome":if exists{"duplicate"}else{"evidence_added"}}),
            inverse,
        ));
    }
    // Native extraction can repeat a prior fact with a different label or source.
    // Keep the first record and its evidence intact. External proposals stay separate.
    let extraction = r["context_origins"].is_array() && key.is_none();
    let mut st = db.prepare(
        "SELECT m.id,m.body,m.confirmation,EXISTS(
            SELECT 1 FROM memory_evidence v WHERE v.memory_id=m.id AND v.fingerprint=?4)
         FROM memories m WHERE m.scope_id=?1 AND m.semantic_key IS ?3
         AND m.status='active' AND m.confirmation!='rejected' AND (
            (m.kind=?2 AND (?3 IS NOT NULL OR EXISTS(
                SELECT 1 FROM memory_evidence v WHERE v.memory_id=m.id AND v.fingerprint=?4)))
            OR (?5 AND (m.kind='event')=(?2='event') AND EXISTS(
                SELECT 1 FROM memory_evidence v JOIN memory_sources src ON src.id=v.source_id
                WHERE v.memory_id=m.id AND src.kind='turn' AND v.actor_kind IN ('user','rule')))
         )",
    )?;
    let mut rows = st.query(params![s, kind, key, o.fingerprint, extraction])?;
    let normalized = normalize(body);
    let mut clash = false;
    while let Some(row) = rows.next()? {
        let existing_body: String = row.get(1)?;
        let same_body = normalize(&existing_body) == normalized
            || (extraction && similar_extraction_body(&existing_body, body));
        if extraction && !same_body {
            continue;
        }
        let id: String = row.get(0)?;
        let confirmation: String = row.get(2)?;
        let current = record(db, s, &id)?;
        if current["status"] == "expired" {
            db.execute(
                "UPDATE memories SET status='expired',version=version+1 WHERE id=?",
                [&id],
            )?;
            super::logged(db, s, "expired", &id, V::Null)?;
            continue;
        }
        let same_event = ["due_date", "zone", "start_date", "end_date"]
            .iter()
            .all(|k| current["event"][k] == r["event"][k]);
        if same_body && same_event {
            let duplicate = extraction || row.get::<_, bool>(3)?;
            let mut inverse = V::Null;
            if !duplicate {
                let eid = attach(db, &id, &o)?;
                if visibility(r)? == "local_only" {
                    db.execute(
                        "UPDATE memories SET visibility='local_only' WHERE id=?",
                        [&id],
                    )?;
                }
                bump(db, &id)?;
                inverse = json!({"detach":eid});
            }
            let result = json!({"memory_id":id,"confirmation":confirmation,"outcome":if duplicate{"duplicate"}else{"evidence_added"}});
            return Ok((vec![id], result, inverse));
        }
        clash |= confirmation == "confirmed" && key.is_some();
    }
    let id = match auto {
        Some(v) => v.to_owned(),
        None => uid(db)?,
    };
    let confirmation = if !clash && o.explicit {
        "confirmed"
    } else {
        "pending"
    };
    let m = json!({"scope_id":s,"kind":kind,"semantic_key":key,"title":string(r,"title")?,"body":body,
 "assertion_type":o.assertion,"confirmation":confirmation,"visibility":visibility(r)?});
    insert(db, &id, &m)?;
    if kind == "event" {
        let mut e = r["event"].clone();
        if e.is_null() {
            e = json!({})
        }
        event(db, &id, &e, &V::Null)?;
    }
    attach(db, &id, &o)?;
    if let Some(context) = r["context_origins"].as_array() {
        if context.len() > 3 { return Err(invalid()); }
        for source in context {
            let extra = resolve(db, s, &json!({"op_id":r["op_id"], "origin":source}), body, false)?;
            if source["kind"] != "turn" || extra.session != o.session { return Err(invalid()); }
            attach(db, &id, &extra)?;
        }
    }
    let result = json!({"memory_id":id,"outcome":if clash{"pending_conflict"}else{"created"},"confirmation":confirmation});
    Ok((vec![id], result, json!({"withdraw":true})))
}

fn undo(db: &Connection, s: &str, r: &V) -> R<Outcome> {
    let seq = num(r, "target_seq")?;
    let bad = || err("undoConflict");
    let (ids,vers,inv):(String,String,String)=db.query_row("SELECT affected_ids,versions,inverse FROM memory_changes WHERE seq=? AND scope_id=? AND inverse IS NOT NULL",params![seq,s],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or_else(bad)?;
    let ids: Vec<String> = serde_json::from_str(&ids).map_err(|_| bad())?;
    let inv = decode(inv)?;
    let versions = decode(vers)?;
    if r["expected_versions"] != versions {
        return Err(bad());
    }
    for id in &ids {
        let m = record(db, s, id).map_err(|_| bad())?;
        if m["version"] != versions[id]
            || m["status"] == "expired"
            || !db.query_row(
                "SELECT EXISTS(SELECT 1 FROM memory_evidence WHERE memory_id=?)",
                [id],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Err(bad());
        }
    }
    let id = ids.first().ok_or_else(bad)?;
    if inv["withdraw"] == true {
        db.execute("UPDATE memories SET status='withdrawn' WHERE id=?", [id])?;
    } else if let Some(eid) = inv["detach"].as_str() {
        if db.execute(
            "DELETE FROM memory_evidence WHERE id=? AND memory_id=?",
            params![eid, id],
        )? != 1
        {
            return Err(bad());
        }
        origin::times(db, id)?;
    } else if inv["restore"] == true {
        let new_id = ids.get(1).ok_or_else(bad)?;
        db.execute(
            "UPDATE memories SET status='withdrawn' WHERE id=?",
            [new_id],
        )?;
        db.execute("UPDATE memories SET status='active' WHERE id=?", [id])
            .map_err(|_| bad())?;
    } else if inv["pending"] == true {
        db.execute(
            "UPDATE memories SET confirmation='pending' WHERE id=?",
            [id],
        )?;
        if let Some(eid) = inv["reply"].as_str() {
            db.execute("DELETE FROM memory_evidence WHERE id=?", [eid])?;
            origin::times(db, id)?;
        }
    } else if !inv["event"].is_null() {
        if query::expired(&inv["event"]) {
            return Err(bad());
        }
        event(db, id, &inv["event"], &V::Null)?;
        if inv["trip"] == true {
            db.execute(
                "UPDATE memory_events SET route_open=?,asked_at=? WHERE memory_id=?",
                params![
                    inv["event"]["route_open"].as_i64(),
                    inv["event"]["asked_at"].as_i64(),
                    id
                ],
            )?;
        }
    } else {
        return Err(bad());
    }
    for id in &ids {
        bump(db, id)?;
    }
    db.execute("UPDATE memory_changes SET inverse=NULL WHERE seq=?", [seq])?;
    Ok((ids, json!({"reversed_seq":seq}), V::Null))
}

fn edit(db: &Connection, s: &str, r: &V, action: &str) -> R<Outcome> {
    let m = prior(db, s, r)?;
    let id = string(&m, "id")?;
    let trip = m["semantic_key"] == "trip";
    let pending = m["confirmation"] == "pending";
    let mut inverse = V::Null;
    let mut result = json!({"memory_id":id});
    let mut ids = vec![id.to_owned()];
    match action {
        "correct" if !pending && !trip && m["confirmation"] == "confirmed" => {
            let new_id = uid(db)?;
            let body = string(r, "body")?;
            let o = resolve(db, s, r, body, false)?;
            if !o.explicit {
                return Err(invalid());
            }
            let mut next = m.clone();
            if db.query_row("SELECT EXISTS(SELECT 1 FROM memory_evidence v JOIN memory_sources s ON v.source_id=s.id WHERE v.memory_id=? AND s.visibility='local_only')",[id],|r|r.get::<_,bool>(0))?{next["visibility"]=json!("local_only");}
            next["title"] = json!(string(r, "title")?);
            next["body"] = json!(body);
            next["reason"] = r["reason"].clone();
            next["supersedes_id"] = json!(id);
            next["assertion_type"] = json!("user_stated");
            db.execute("UPDATE memories SET status='superseded' WHERE id=?", [id])?;
            insert(db, &new_id, &next)?;
            if m["kind"] == "event" {
                event(db, &new_id, &m["event"], &V::Null)?
            }
            attach(db, &new_id, &o)?;
            inverse = json!({"restore":true});
            result = json!({"previous_id":id,"memory_id":new_id});
            ids.push(new_id);
        }
        "confirm" if pending => {
            let mut reply = V::Null;
            if trip {
                let mut x = r.clone();
                x["origin"] = r["reply"].clone();
                let o = resolve(db, s, &x, "", false)?;
                let chat:String=db.query_row("SELECT session_id FROM memory_evidence WHERE memory_id=? ORDER BY rowid LIMIT 1",[id],|row|row.get(0))?;
                let step = num(&m["event"], "asked_at")? + 1;
                if !crate::memory::valid_reply(&crate::memory::question(
                    db,
                    chat.parse().map_err(|_| invalid())?,
                    step.try_into().map_err(|_| invalid())?,
                )?) {
                    return Err(invalid());
                }
                if o.locator["role"] != "user"
                    || r["reply"]["native_key"] != format!("{chat}:{step}")
                    || r["reply"]["kind"] != "turn"
                {
                    return Err(invalid());
                }
                reply = json!(attach(db, id, &o)?);
            }
            db.execute(
                "UPDATE memories SET confirmation='confirmed' WHERE id=?",
                [id],
            )?;
            inverse = json!({"pending":true,"reply":reply});
            result["confirmation"] = json!("confirmed");
        }
        "reject" if pending => {
            suppress(db, s, &m, "rejected")?;
            db.execute(
                "UPDATE memories SET confirmation='rejected' WHERE id=?",
                [id],
            )?;
            result["confirmation"] = json!("rejected");
        }
        "reschedule" if m["kind"] == "event" && m["confirmation"] == "confirmed" => {
            if let (Some(d), Some(z)) =
                (r["event"]["due_date"].as_str(), r["event"]["zone"].as_str())
            {
                if d < Utc::now()
                    .with_timezone(&z.parse::<chrono_tz::Tz>().map_err(|_| invalid())?)
                    .date_naive()
                    .to_string()
                    .as_str()
                {
                    return Err(invalid());
                }
            }
            if query::expired(&r["event"]) {
                return Err(invalid());
            }
            event(db, id, &r["event"], &m["event"])?;
            inverse = json!({"event":m["event"]});
        }
        "forget" => {
            suppress(db, s, &m, "forgotten")?;
            db.execute("UPDATE memory_changes SET inverse=NULL WHERE scope_id=? AND ? IN (SELECT value FROM json_each(affected_ids))",params![s,id])?;
            db.execute("UPDATE memories SET status='forgotten',title='',body='',reason=NULL,semantic_key=NULL WHERE id=?",[id])?;
            db.execute("DELETE FROM memory_events WHERE memory_id=?", [id])?;
            db.execute("DELETE FROM memory_evidence WHERE memory_id=?", [id])?;
            result = json!({"forgotten_id":id});
        }
        _ => return Err(err("invalidState")),
    }
    bump(db, id)?;
    Ok((ids, result, inverse))
}

pub fn run(
    db: &Connection,
    r: &V,
    scope_id: &str,
    caller: &str,
    auto: Option<&str>,
) -> R<V> {
    let action = string(r, "action")?;
    let op = string(r, "op_id")?;
    if op.len() > 160 {
        return Err(invalid());
    }
    let mut canonical = r.clone();
    for k in ["call_id", "tool_call_id", "request_time"] {
        canonical.as_object_mut().ok_or_else(invalid)?.remove(k);
    }
    let hash = digest(&canonical);
    let replay=db.query_row("SELECT scope_id,seq,request_digest,result,affected_ids,versions FROM memory_changes WHERE caller_id=?1 AND op_id=?2 AND (scope_id=?3 OR (?4='create_scope' AND action='create_scope'))",params![caller,op,scope_id,action],
 |row|Ok((row.get::<_,String>(0)?,row.get::<_,i64>(1)?,row.get::<_,String>(2)?,row.get::<_,String>(3)?,row.get::<_,String>(4)?,row.get::<_,String>(5)?))).optional()?;
    if let Some((s, seq, prior, res, ids, versions)) = replay {
        if prior != hash {
            return Err(err("operationConflict"));
        }
        let mut v = decode(res)?;
        v["seq"] = json!(seq);
        v["op_id"] = json!(op);
        v["affected_ids"] = decode(ids)?;
        v["versions"] = decode(versions)?;
        v["replayed"] = json!(true);
        return enrich(db, &s, action, v);
    }
    let mut s = scope_id.to_owned();
    let (ids, result, inverse) = match action {
        "create_scope" => {
            s = uid(db)?;
            db.execute("INSERT INTO memory_scopes(id,kind,label,visibility,salt) VALUES(?,'project',?,?,hex(randomblob(32)))",params![s,string(r,"label")?,visibility(r)?])?;
            (vec![], json!({}), V::Null)
        }
        "update_scope" => {
            let old = scope(db, &s)?;
            let v = num(&old, "revision")?;
            if num(r, "expected_revision")? != v {
                return Err(conflict(v));
            }
            if r["label"].is_null() && r["visibility"].is_null() {
                return Err(invalid());
            }
            let label = if r["label"].is_null() {
                string(&old, "label")?
            } else {
                string(r, "label")?
            };
            let vis = if r["visibility"].is_null() {
                visibility(&old)?
            } else {
                visibility(r)?
            };
            db.execute(
                "UPDATE memory_scopes SET label=?,visibility=?,revision=revision+1 WHERE id=?",
                params![label, vis, s],
            )?;
            db.execute(
                "UPDATE memory_changes SET inverse=NULL WHERE scope_id=?",
                [&s],
            )?;
            (vec![], json!({}), V::Null)
        }
        "store" if caller.starts_with("mcp:") => proposal(db, &s, r, caller)?,
        "store" => store(db, &s, r, auto)?,
        "undo" => undo(db, &s, r)?,
        _ => edit(db, &s, r, action)?,
    };
    log(
        db,
        &s,
        caller,
        op,
        &hash,
        action,
        &ids.iter().map(String::as_str).collect::<Vec<_>>(),
        result,
        inverse,
    )
}

// External input never participates in desktop deduplication or changes a fact.
fn proposal(db: &Connection, s: &str, r: &V, caller: &str) -> R<Outcome> {
    let id = uid(db)?;
    let sid = uid(db)?;
    let op = string(r, "op_id")?;
    let client = string(r, "client")?;
    let body = string(r, "body")?;
    let kind = string(r, "kind")?;
    if !matches!(kind, "decision" | "preference" | "event") {
        return Err(invalid());
    }
    let title = body.chars().take(48).collect::<String>();
    let record = json!({"scope_id":s,"kind":kind,"title":title,"body":body,"assertion_type":"suggested","confirmation":"pending"});
    insert(db, &id, &record)?;
    if kind == "event" {
        event(db, &id, &json!({}), &V::Null)?;
    }
    let rev = digest(&json!([caller, op, body]));
    db.execute(
        "INSERT INTO memory_sources(id,scope_id,kind,native_key,revision) VALUES(?,?,'agent',?,?)",
        params![sid, s, client, rev],
    )?;
    let o = origin::Origin {
        id: sid,
        locator: json!({}),
        actor: "agent",
        observed: Some(now()),
        session: Some(op.into()),
        assertion: "suggested",
        explicit: false,
        fingerprint: rev,
    };
    let eid = attach(db, &id, &o)?;
    db.execute(
        "UPDATE memory_evidence SET agent_id=? WHERE id=?",
        params![caller, eid],
    )?;
    Ok((
        vec![id.clone()],
        json!({"memory_id":id,"confirmation":"pending","outcome":"created"}),
        json!({"withdraw":true}),
    ))
}
