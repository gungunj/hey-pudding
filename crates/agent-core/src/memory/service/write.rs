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
    // Attach independent evidence only for exact matches. External proposals stay separate.
    let extraction = (auto.is_some() || r["context_origins"].is_array()) && key.is_none();
    if extraction && kind == "preference" {
        let mut one_off = review::is_one_off_exception(body);
        if !one_off && r["origin"]["kind"] == "turn" {
            if let Some((a, b)) = r["origin"]["native_key"]
                .as_str()
                .and_then(|k| k.split_once(':'))
            {
                if let (Ok(chat), Ok(step)) = (a.parse::<u32>(), b.parse::<u32>()) {
                    if let Ok(Some(Some(q))) = db
                        .query_row(
                            "SELECT json_extract(t.body,'$.question') FROM turns t JOIN chats c ON c.id=t.chat WHERE c.scope_id=? AND t.chat=? AND t.step=?",
                            params![s, chat, step],
                            |row| row.get::<_, Option<String>>(0),
                        )
                        .optional()
                    {
                        one_off = review::is_one_off_exception(&q);
                    }
                }
            }
        }
        if one_off {
            return Err(invalid());
        }
    }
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
        let same_body = normalize(&existing_body) == normalized;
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
            super::logged(db, s, "expired", &id, V::Null, None)?;
            continue;
        }
        let same_event = ["due_date", "zone", "start_date", "end_date"]
            .iter()
            .all(|k| current["event"][k] == r["event"][k]);
        if same_body && same_event {
            let duplicate = row.get::<_, bool>(3)?;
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
    let review = if extraction {
        review::related(db, s, r)?
    } else {
        None
    };
    let confirmation = if !clash && review.is_none() && o.explicit {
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
        if context.len() > 3 {
            return Err(invalid());
        }
        for source in context {
            let extra = resolve(
                db,
                s,
                &json!({"op_id":r["op_id"], "origin":source}),
                body,
                false,
            )?;
            if source["kind"] != "turn" || extra.session != o.session {
                return Err(invalid());
            }
            attach(db, &id, &extra)?;
        }
    }
    let mut after = json!({"body": body});
    if kind == "event" && !r["event"].is_null() {
        after["event"] = r["event"].clone();
    }
    let result = json!({"memory_id":id,"outcome":if clash{"pending_conflict"}else if review.is_some(){"pending_review"}else{"created"},"confirmation":confirmation,"after":after});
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
    if inv["merged"] == true {
        let old = ids.get(1).ok_or_else(bad)?;
        let merged = ids.get(2).ok_or_else(bad)?;
        db.execute(
            "UPDATE memories SET status='withdrawn' WHERE id=?",
            [merged],
        )?;
        db.execute(
            "UPDATE memories SET status='active' WHERE id IN (?,?)",
            params![id, old],
        )
        .map_err(|_| bad())?;
    } else if inv["separate"] == true {
        db.execute(
            "UPDATE memories SET confirmation='pending',semantic_key=? WHERE id=?",
            params![inv["key"].as_str(), id],
        )?;
    } else if inv["withdraw"] == true {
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
                "UPDATE memory_events SET route_open=?,asked_at=?,note=? WHERE memory_id=?",
                params![
                    inv["event"]["route_open"].as_i64(),
                    inv["event"]["asked_at"].as_i64(),
                    inv["event"]["note"].as_str(),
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
        "resolve_review" if pending && !trip => {
            let pair = review::related(db, s, &m)?.ok_or_else(unavailable)?;
            let old = &pair["memory"];
            let old_id = string(old, "id")?;
            if old_id != string(r, "related_id")? || old["version"] != r["related_version"] {
                return Err(conflict(num(old, "version")?));
            }
            match string(r, "choice")? {
                "separate" => {
                    // Only one confirmed claim can own a semantic key.
                    db.execute(
                        "UPDATE memories SET confirmation='confirmed',semantic_key=NULL WHERE id=?",
                        [id],
                    )?;
                    inverse = json!({"separate":true,"key":m["semantic_key"]});
                    result["choice"] = json!("separate");
                    result["after"] = json!({"body": m["body"]});
                }
                "ignore" => {
                    // Leave shared source turns available to other memories.
                    db.execute("UPDATE memories SET status='withdrawn' WHERE id=?", [id])?;
                    result["choice"] = json!("ignore");
                }
                choice @ ("merge" | "replace") => {
                    let body = if r.get("body").is_some() && !r["body"].is_null() {
                        string(r, "body")?
                    } else if choice == "replace" {
                        string(&m, "body")?
                    } else {
                        return Err(invalid());
                    };
                    let new_id = uid(db)?;
                    let mut next = m.clone();
                    next["body"] = json!(body);
                    next["title"] = json!(body.chars().take(48).collect::<String>());
                    next["supersedes_id"] = json!(old_id);
                    next["confirmation"] = json!("confirmed");
                    next["assertion_type"] = json!("user_stated");
                    let restricted = if choice == "merge" {
                        db.query_row("SELECT EXISTS(SELECT 1 FROM memory_evidence v JOIN memory_sources src ON src.id=v.source_id WHERE v.memory_id IN (?,?) AND src.visibility='local_only')",params![id,old_id],|row|row.get::<_,bool>(0))?
                            || old["visibility"] == "local_only"
                            || m["visibility"] == "local_only"
                    } else {
                        db.query_row("SELECT EXISTS(SELECT 1 FROM memory_evidence v JOIN memory_sources src ON src.id=v.source_id WHERE v.memory_id=? AND src.visibility='local_only')",params![id],|row|row.get::<_,bool>(0))?
                            || m["visibility"] == "local_only"
                    };
                    next["visibility"] = json!(if restricted {
                        "local_only"
                    } else {
                        "private"
                    });
                    let turn_key: Option<String> = db
                        .query_row(
                            "SELECT src.native_key FROM memory_evidence v JOIN memory_sources src ON src.id=v.source_id
                             WHERE v.memory_id=? AND src.kind='turn' AND src.state='active' ORDER BY v.rowid LIMIT 1",
                            [id],
                            |row| row.get(0),
                        )
                        .optional()?;
                    db.execute(
                        "UPDATE memories SET status='superseded' WHERE id IN (?,?)",
                        params![id, old_id],
                    )?;
                    insert(db, &new_id, &next)?;
                    let mut new_event = V::Null;
                    if m["kind"] == "event" {
                        let event_from = if r.get("event_from").is_some() && !r["event_from"].is_null() {
                            string(r, "event_from")?
                        } else if choice == "replace" {
                            "candidate"
                        } else {
                            return Err(invalid());
                        };
                        let source = match event_from {
                            "existing" => old,
                            "candidate" => &m,
                            _ => return Err(invalid()),
                        };
                        event(db, &new_id, &source["event"], &V::Null)?;
                        new_event = source["event"].clone();
                    }
                    if choice == "merge" {
                        db.execute("INSERT INTO memory_evidence(id,memory_id,source_id,locator,actor_kind,agent_id,session_id,fingerprint,observed_at)
                         SELECT lower(hex(randomblob(16))),?1,source_id,locator,actor_kind,agent_id,session_id,fingerprint,observed_at
                         FROM memory_evidence WHERE memory_id IN (?2,?3)
                         ON CONFLICT(memory_id,fingerprint) DO NOTHING",params![new_id,id,old_id])?;
                    } else {
                        db.execute("INSERT INTO memory_evidence(id,memory_id,source_id,locator,actor_kind,agent_id,session_id,fingerprint,observed_at)
                         SELECT lower(hex(randomblob(16))),?1,source_id,locator,actor_kind,agent_id,session_id,fingerprint,observed_at
                         FROM memory_evidence WHERE memory_id=?2
                         ON CONFLICT(memory_id,fingerprint) DO NOTHING",params![new_id,id])?;
                    }
                    origin::times(db, &new_id)?;
                    bump(db, old_id)?;
                    inverse = json!({"merged":true});
                    let mut before = json!({"body": old["body"]});
                    let mut after = json!({"body": body});
                    if m["kind"] == "event" {
                        before["event"] = old["event"].clone();
                        after["event"] = new_event;
                    }
                    result = json!({
                        "memory_id": new_id,
                        "previous_id": old_id,
                        "choice": choice,
                        "before": before,
                        "after": after,
                    });
                    if let Some(tk) = turn_key {
                        result["turn_key"] = json!(tk);
                    }
                    ids.extend([old_id.to_owned(), new_id]);
                }
                _ => return Err(invalid()),
            }
        }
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
            result = json!({
                "previous_id": id,
                "memory_id": new_id,
                "before": { "body": m["body"] },
                "after": { "body": body },
            });
            if r["origin"]["kind"] == "turn" {
                result["turn_key"] = r["origin"]["native_key"].clone();
            }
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
            let mut after = json!({"body": m["body"]});
            if !m["event"].is_null() {
                after["event"] = m["event"].clone();
            }
            result["after"] = after;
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
            let updated_event = record(db, s, id)?["event"].clone();
            result["before"] = json!({"event": m["event"]});
            result["after"] = json!({"event": updated_event});
            inverse = json!({"event":m["event"]});
        }
        "forget" => {
            // Walk superseded ancestors and scrub any that are orphaned once this record is forgotten.
            let mut next_ancestor = m["supersedes_id"].as_str().map(str::to_owned);
            let mut targets = vec![(id.to_owned(), m.clone())];
            let mut depth = 0;
            while let Some(anc_id) = next_ancestor.take() {
                if depth >= 20 {
                    break;
                }
                depth += 1;
                if let Ok(anc) = record(db, s, &anc_id) {
                    if anc["status"] == "superseded" {
                        let parent = anc["supersedes_id"].as_str().map(str::to_owned);
                        targets.push((anc_id, anc));
                        next_ancestor = parent;
                    }
                }
            }
            let mut first = true;
            for (target_id, target_mem) in targets {
                if !first {
                    let still_referenced: bool = db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM memories WHERE supersedes_id=? AND status!='forgotten')",
                        [&target_id],
                        |row| row.get(0),
                    )?;
                    if still_referenced {
                        break;
                    }
                }
                first = false;
                suppress(db, s, &target_mem, "forgotten")?;
                db.execute(
                    "UPDATE memory_changes SET inverse=NULL,result='{\"redacted\":true}' WHERE scope_id=? AND ? IN (SELECT value FROM json_each(affected_ids))",
                    params![s, target_id],
                )?;
                db.execute(
                    "UPDATE memories SET status='forgotten',title='',body='',reason=NULL,semantic_key=NULL,supersedes_id=NULL WHERE id=?",
                    [&target_id],
                )?;
                db.execute("DELETE FROM memory_events WHERE memory_id=?", [&target_id])?;
                db.execute("DELETE FROM memory_evidence WHERE memory_id=?", [&target_id])?;
            }
            result = json!({"forgotten_id":id});
        }
        _ => return Err(err("invalidState")),
    }
    bump(db, id)?;
    Ok((ids, result, inverse))
}

pub fn run(db: &Connection, r: &V, scope_id: &str, caller: &str, auto: Option<&str>) -> R<V> {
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
    let (ids, mut result, inverse) = match action {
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
    // Only the primary origin owns a write. Context evidence can belong to older turns.
    if action == "store" && r["origin"]["kind"] == "turn" && !inverse.is_null() {
        result["turn_key"] = r["origin"]["native_key"].clone();
    }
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
