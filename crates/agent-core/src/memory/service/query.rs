use super::*;

pub fn record(db: &Connection, s: &str, id: &str) -> R<V> {
    let mut v=decode(db.query_row("SELECT json_object('id',m.id,'scope_id',scope_id,'kind',kind,'semantic_key',semantic_key,
 'title',title,'body',body,'assertion_type',assertion_type,'confirmation',confirmation,'status',status,
 'visibility',visibility,'version',version,'supersedes_id',supersedes_id,'reason',reason,'first_seen_at',first_seen_at,
 'last_seen_at',last_seen_at,'created_at',created_at,'updated_at',updated_at,'event',
 CASE WHEN e.memory_id IS NOT NULL THEN json_object('start_date',start_date,'end_date',end_date,'due_date',due_date,'zone',zone,'route_open',json(CASE route_open WHEN 1 THEN 'true' WHEN 0 THEN 'false' ELSE 'null' END),'asked_at',asked_at,'note',note) END)
 FROM memories m LEFT JOIN memory_events e ON e.memory_id=m.id WHERE m.scope_id=? AND m.id=? AND status!='forgotten'",
 params![s,id],|r|r.get(0)).optional()?.ok_or_else(unavailable)?)?;
    if expired(&v["event"]) {
        v["status"] = json!("expired")
    }
    Ok(v)
}
pub(super) fn expired(e: &V) -> bool {
    if let Some(end) = e["end_date"].as_str() {
        return e["zone"]
            .as_str()
            .and_then(|z| z.parse::<chrono_tz::Tz>().ok())
            .is_none_or(|tz| {
                Utc::now()
                    .with_timezone(&tz)
                    .date_naive()
                    .to_string()
                    .as_str()
                    > end
            });
    }
    false
}
fn evidence(db: &Connection, s: &str, id: &str, full: bool) -> R<Vec<V>> {
    let mut st=db.prepare("SELECT json_object('source_id',s.id,'kind',s.kind,'native_key',s.native_key,'revision',s.revision,'locator',json(v.locator)),
 v.id,v.actor_kind,v.session_id,v.observed_at FROM memory_evidence v JOIN memory_sources s ON s.id=v.source_id
 WHERE v.memory_id=? AND s.scope_id=? AND s.state='active' ORDER BY v.rowid")?;
    let mut rows = st.query(params![id, s])?;
    let mut out = vec![];
    while let Some(row) = rows.next()? {
        let mut v = decode(row.get(0)?)?;
        if full {
            v["id"] = json!(row.get::<_, String>(1)?);
            v["actor_kind"] = json!(row.get::<_, String>(2)?);
            v["session_id"] = json!(row.get::<_, Option<String>>(3)?);
            v["observed_at"] = json!(row.get::<_, Option<i64>>(4)?);
        }
        out.push(v)
    }
    Ok(out)
}
fn page(r: &V, k: &str, default: i64, max: i64) -> R<i64> {
    if r.get(k).is_none() {
        return Ok(default);
    }
    let n = num(r, k)?;
    if n == 0 || n > max {
        return Err(invalid());
    }
    Ok(n)
}
fn history(db: &Connection, s: &str, ids: Option<&[String]>, bound: i64, limit: i64) -> R<Vec<V>> {
    let ids_json = ids.map(|v| json!(v).to_string());
    let mut st=db.prepare("SELECT json_object('seq',seq,'action',action,'caller_id',caller_id,'affected_ids',json(affected_ids),'versions',json(versions),'before',json_extract(result,'$.before'),'after',json_extract(result,'$.after'),'choice',json_extract(result,'$.choice'),'turn_key',json_extract(result,'$.turn_key'),'created_at',created_at,'undoable',json(CASE WHEN inverse IS NULL THEN 'false' ELSE 'true' END))
 FROM memory_changes WHERE scope_id=?1 AND ((?2 IS NULL AND seq>?3) OR (?2 IS NOT NULL AND seq<?3 AND EXISTS(SELECT 1 FROM json_each(affected_ids) a JOIN json_each(?2) b ON a.value=b.value)))
 ORDER BY CASE WHEN ?2 IS NULL THEN seq ELSE -seq END LIMIT ?4")?;
    let rows = st.query_map(params![s, ids_json, bound, limit + 1], |r| r.get(0))?;
    rows.map(|x| decode(x?)).collect()
}
pub(super) fn changes(db: &Connection, r: &V, s: &str) -> R<V> {
    let n = page(r, "limit", 50, 200)?;
    let after = num(r, "after_seq")?;
    if after > sequence(db, s)? {
        return Err(err("cursorExpired"));
    }
    let mut rows = history(db, s, None, after, n)?;
    let more = rows.len() > n as usize;
    rows.truncate(n as usize);
    let next = rows
        .last()
        .map(|r| r["seq"].as_i64().unwrap_or(after))
        .unwrap_or(after);
    Ok(json!({"changes":rows,"next_seq":next,"has_more":more}))
}
pub(super) fn inspect(db: &Connection, r: &V, s: &str) -> R<V> {
    let id = string(r, "memory_id")?;
    let m = record(db, s, id)?;
    let n = page(r, "history_limit", 20, 100)?;
    let before = if r.get("before_seq").is_some() {
        num(r, "before_seq")?
    } else {
        i64::MAX
    };
    let mut chain = vec![id.to_owned()];
    let mut cursor_id = m["supersedes_id"].as_str().map(str::to_owned);
    while let Some(anc_id) = cursor_id.take() {
        if chain.len() >= 10 || chain.contains(&anc_id) {
            break;
        }
        if let Ok(anc) = record(db, s, &anc_id) {
            chain.push(anc_id);
            cursor_id = anc["supersedes_id"].as_str().map(str::to_owned);
        }
    }
    let mut rows = history(db, s, Some(&chain), before, n)?;
    let mut out = json!({"memory":m,"evidence":evidence(db,s,id,true)?});
    if m["confirmation"] == "pending" && m["status"] == "active" {
        if let Some(mut pair) = review::related(db, s, &m)? {
            pair["evidence"] = json!(evidence(db, s, string(&pair["memory"], "id")?, true)?);
            out["related"] = pair;
        }
    }
    if rows.len() > n as usize {
        rows.pop();
        out["next_before_seq"] = rows[n as usize - 1]["seq"].clone();
    }
    out["history"] = json!(rows);
    Ok(out)
}

fn first_turn_source(db: &Connection, scope: &str, id: &str) -> R<Option<V>> {
    let row: Option<(i64, i64)> = db
        .query_row(
            "SELECT s.chat, s.step FROM memory_evidence v
             JOIN memory_sources s ON s.id = v.source_id
             WHERE v.memory_id = ? AND s.scope_id = ? AND s.state = 'active' AND s.kind = 'turn'
               AND s.chat IS NOT NULL AND s.step IS NOT NULL
             ORDER BY v.rowid LIMIT 1",
            params![id, scope],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(row.map(|(chat, step)| json!({"chat": chat, "step": step})))
}

fn resolve_memory_at_version(db: &Connection, current_scope: &str, item: &V) -> R<V> {
    let id = string(item, "id")?;
    let item_scope = item["scope_id"].as_str().unwrap_or(current_scope);
    let expected_version = item["version"].as_i64().filter(|v| *v > 0);
    if item_scope != current_scope && item_scope != "personal" {
        return Ok(json!({
            "id": id,
            "scope_id": item_scope,
            "status": "unavailable",
            "version": expected_version
        }));
    }
    let row: Option<V> = db
        .query_row(
            "SELECT json_object(
                'id', m.id,
                'scope_id', m.scope_id,
                'kind', m.kind,
                'semantic_key', m.semantic_key,
                'title', m.title,
                'body', m.body,
                'confirmation', m.confirmation,
                'status', m.status,
                'version', m.version,
                'event', CASE WHEN e.memory_id IS NOT NULL THEN json_object(
                    'start_date', e.start_date,
                    'end_date', e.end_date,
                    'due_date', e.due_date,
                    'zone', e.zone,
                    'route_open', json(CASE e.route_open WHEN 1 THEN 'true' WHEN 0 THEN 'false' ELSE 'null' END),
                    'note', e.note
                ) END
            )
            FROM memories m LEFT JOIN memory_events e ON e.memory_id = m.id
            WHERE m.scope_id = ? AND m.id = ?",
            params![item_scope, id],
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .map(decode)
        .transpose()?;
    let Some(mut m) = row else {
        return Ok(json!({
            "id": id,
            "scope_id": item_scope,
            "status": "forgotten",
            "version": expected_version
        }));
    };
    if item_scope != current_scope && m["kind"] != "preference" {
        return Ok(json!({
            "id": id,
            "scope_id": item_scope,
            "status": "unavailable",
            "version": expected_version
        }));
    }
    // Never leak body, title, or event data for a forgotten memory.
    if m["status"] == "forgotten" {
        return Ok(json!({
            "id": id,
            "scope_id": item_scope,
            "status": "forgotten",
            "version": expected_version
        }));
    }
    if expired(&m["event"]) {
        m["status"] = json!("expired");
    }
    let current_version = num(&m, "version")?;
    let is_current = expected_version.is_none_or(|v| v == current_version)
        && (expected_version.is_some() || m["status"] == "active");
    if is_current {
        let source = first_turn_source(db, item_scope, id)?;
        return Ok(json!({
            "id": id,
            "scope_id": item_scope,
            "status": if m["status"] == "expired" { "expired" } else { "current" },
            "kind": m["kind"],
            "title": m["title"],
            "body": m["body"],
            "version": current_version,
            "confirmation": m["confirmation"],
            "event": m["event"],
            "source": source
        }));
    }
    let want = expected_version.unwrap_or(current_version);
    if m["status"] == "superseded" && current_version == want + 1 {
        let source = first_turn_source(db, item_scope, id)?;
        return Ok(json!({
            "id": id,
            "scope_id": item_scope,
            "status": "historical",
            "kind": m["kind"],
            "title": m["title"],
            "body": m["body"],
            "version": want,
            "current_version": current_version,
            "confirmation": m["confirmation"],
            "event": m["event"],
            "source": source
        }));
    }
    // Check if the immediately following reschedule holds the historical event snapshot.
    let mut stmt = db.prepare(
        "SELECT versions, inverse FROM memory_changes
         WHERE scope_id = ?1 AND action = 'reschedule' AND inverse IS NOT NULL
           AND ?2 IN (SELECT value FROM json_each(affected_ids))
         ORDER BY seq ASC",
    )?;
    let mut rows = stmt.query(params![item_scope, id])?;
    while let Some(row) = rows.next()? {
        let versions = decode(row.get::<_, String>(0)?)?;
        if versions.get(id).and_then(V::as_i64) != Some(want + 1) {
            continue;
        }
        let inv = decode(row.get::<_, String>(1)?)?;
        if inv["event"].is_object() {
            let source = first_turn_source(db, item_scope, id)?;
            return Ok(json!({
                "id": id,
                "scope_id": item_scope,
                "status": "historical",
                "kind": m["kind"],
                "title": m["title"],
                "body": m["body"],
                "version": want,
                "current_version": current_version,
                "confirmation": m["confirmation"],
                "event": inv["event"],
                "source": source
            }));
        }
    }
    // Never substitute current content when the historical version cannot be reconstructed.
    Ok(json!({
        "id": id,
        "scope_id": item_scope,
        "status": "unavailable",
        "kind": m["kind"],
        "version": want,
        "current_version": current_version
    }))
}

pub(super) fn turn_context(db: &Connection, r: &V, s: &str) -> R<V> {
    let chat = num(r, "chat")?;
    let step = num(r, "step")?;
    let read_list = |key: &str| -> R<Vec<V>> {
        let Some(arr) = r.get(key) else {
            return Ok(vec![]);
        };
        if arr.is_null() {
            return Ok(vec![]);
        }
        let list = arr.as_array().ok_or_else(invalid)?;
        if list.len() > 20 {
            return Err(invalid());
        }
        let mut out = Vec::with_capacity(list.len());
        for item in list {
            out.push(resolve_memory_at_version(db, s, item)?);
        }
        Ok(out)
    };
    let sent_memories = read_list("sent_memories")?;
    let local_memories = read_list("local_memories")?;

    // Evidence can be reused across turns. Bind undo to the original receipt,
    // never to the most recent edit of the same memory.
    let mut stmt = db.prepare(
        "SELECT m.id, log.seq, log.versions, log.inverse IS NOT NULL, log.action,
                json_extract(log.result,'$.outcome')
         FROM memory_changes log
         JOIN memories m ON m.id=json_extract(log.result,'$.memory_id') AND m.scope_id=log.scope_id
         JOIN chats c ON c.id=?2 AND c.scope_id=log.scope_id
         JOIN turns t ON t.chat=c.id AND t.step=?3
         WHERE log.scope_id=?1 AND json_extract(log.result,'$.turn_key')=?4
           AND coalesce(json_extract(t.body,'$.noRecord'),0)=0
           AND m.status IN ('active','superseded') AND m.confirmation!='rejected'
         ORDER BY log.seq DESC LIMIT 50",
    )?;
    let mut rows = stmt.query(params![s, chat, step, format!("{chat}:{step}")])?;
    let mut changes = vec![];
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let m = record(db, s, &id)?;
        let versions = decode(row.get(2)?)?;
        let action: String = row.get(4)?;
        let outcome: Option<String> = row.get(5)?;
        let change_kind = if m["confirmation"] == "pending" && m["status"] == "active" {
            "pending"
        } else if action == "store" && outcome.as_deref() != Some("evidence_added") {
            "created"
        } else {
            "updated"
        };
        let can_undo = row.get::<_, bool>(3)?
            && m["status"] == "active"
            && versions.get(&id) == m.get("version");
        let undo_seq = can_undo.then_some(row.get::<_, i64>(1)?);
        let undo_versions = can_undo.then_some(versions);
        changes.push(json!({
            "id": id,
            "scope_id": s,
            "change_kind": change_kind,
            "kind": m["kind"],
            "title": m["title"],
            "body": m["body"],
            "version": m["version"],
            "confirmation": m["confirmation"],
            "status": m["status"],
            "event": m["event"],
            "source": {"chat": chat, "step": step},
            "undo_seq": undo_seq,
            "undo_versions": undo_versions
        }));
    }
    Ok(json!({
        "sent_memories": sent_memories,
        "local_memories": local_memories,
        "changes": changes
    }))
}
pub(super) fn fetch(db: &Connection, r: &V, space: &V) -> R<V> {
    let s = string(space, "id")?;
    let seq = sequence(db, s)?;
    let review = r["purpose"] == "review";
    let max_limit = if review { 50 } else { 5 };
    let max_budget = if review { 32768 } else { 8192 };
    let n = page(r, "limit", 5, max_limit)? as usize;
    let mut budget = (page(r, "max_bytes", 8192, max_budget)? as usize).saturating_sub(2);
    let q = r["query"].as_str().unwrap_or("").trim().to_lowercase();
    let target = match r.get("target") {
        None => "memory",
        Some(value) => value.as_str().ok_or_else(invalid)?,
    };
    let sources = target != "memory";
    let filter = match r.get("filter") {
        None | Some(V::Null) => None,
        Some(value) => {
            let f = value.as_str().ok_or_else(invalid)?;
            if !review || !matches!(f, "all" | "ongoing" | "pending" | "recent") {
                return Err(invalid());
            }
            Some(f)
        }
    };
    if q.len() > 1024
        || q.contains('\0')
        || !matches!(target, "memory" | "source" | "both")
        || (sources
            && (q.is_empty() || r["personal_preferences"] == true || r.get("ids").is_some()))
        || !matches!(r["purpose"].as_str(), None | Some("recall" | "review"))
    {
        return Err(invalid());
    }
    let pending_only = r["pending_only"] == true || filter == Some("pending");
    if pending_only && (!review || sources) {
        return Err(invalid());
    }
    let ongoing_only = filter == Some("ongoing");
    let recent_only = filter == Some("recent");
    let mut base = r.clone();
    let cursor = base.as_object_mut().ok_or_else(invalid)?.remove("cursor");
    let generation: i64 = if sources {
        db.query_row(
            "SELECT source_seq FROM memory_scopes WHERE id=?",
            [s],
            |r| r.get(0),
        )?
    } else {
        0
    };
    let token = digest(&json!([base, seq, space["revision"], generation]));
    let mut source_offset = 0usize;
    let mut offset = 0usize;
    if let Some(c) = cursor {
        let (left, right) = c
            .as_str()
            .and_then(|v| v.strip_prefix(&(token.clone() + ":")))
            .and_then(|v| v.split_once(':'))
            .ok_or_else(|| err("cursorExpired"))?;
        let parse = |v: &str| {
            v.parse::<usize>()
                .ok()
                .filter(|n| *n <= 1_000_000)
                .ok_or_else(|| err("cursorExpired"))
        };
        offset = parse(left)?;
        source_offset = parse(right)?;
    }
    let kinds = if r["kinds"].is_null() {
        json!(["decision", "preference", "event"])
    } else {
        r["kinds"].clone()
    };
    if !kinds.as_array().is_some_and(|a| {
        a.iter()
            .all(|v| matches!(v.as_str(), Some("decision" | "preference" | "event")))
    }) {
        return Err(invalid());
    }
    if r.get("ids").is_some() && !r["ids"].is_array() {
        return Err(invalid());
    }
    let ids = r["ids"].as_array().map(|v| json!(v).to_string());
    let long = q.chars().count() >= 3;
    let fts = format!("\"{}\"", q.replace('"', "\"\""));
    let short = !long && !q.is_empty();
    let cap = if short { 2000 } else { -1 };
    let mut hits = vec![];
    let mut out = json!({"snapshot_seq":seq,"passages":[],"truncated":false});
    if review {
        let count:i64=db.query_row("SELECT count(*) FROM memories m WHERE scope_id=? AND status='active' AND confirmation='pending' AND EXISTS(SELECT 1 FROM memory_evidence WHERE memory_id=m.id)",[s],|row|row.get(0))?;
        out["pending_count"] = json!(count);
    }
    let mut more_sources = false;
    let mut passages = vec![];
    if sources {
        budget = budget.saturating_sub(2);
        let max = if target == "both" && n > 1 { n / 2 } else { n };
        let matches = passages_for(db, s, &q, source_offset, max + 1)?;
        out["truncated"] = json!(matches.1);
        for mut passage in matches.0 {
            if passages.len() == max {
                more_sources = true;
                break;
            }
            let available = budget.saturating_sub(usize::from(!passages.is_empty()));
            let body = passage["excerpt"].as_str().ok_or_else(invalid)?.to_owned();
            let mut end = body.len();
            while passage.to_string().len() > available && end > 0 {
                end = end.saturating_sub(passage.to_string().len() - available);
                while !body.is_char_boundary(end) {
                    end -= 1;
                }
                passage["excerpt"] = json!(&body[..end]);
                out["truncated"] = json!(true);
            }
            if end == 0 {
                if !passages.is_empty() {
                    more_sources = true;
                    break;
                }
                source_offset += 1;
                continue;
            }
            if end < body.len() {
                let start = passage["citation"]["locator"]["start"]
                    .as_u64()
                    .ok_or_else(invalid)?;
                passage["citation"]["locator"]["end"] =
                    json!(start + body[..end].chars().count() as u64);
            }
            budget = available - passage.to_string().len();
            passages.push(passage);
            source_offset += 1;
        }
    }
    let mut more_memories = false;
    let memory_limit = n - passages.len();
    if target != "source" {
        let mut stmt=db.prepare("WITH candidates AS MATERIALIZED (
 SELECT m.id,m.title,m.body,m.kind,m.version,m.confirmation,m.semantic_key,m.updated_at,m.row_id,m.supersedes_id
 FROM memories m WHERE scope_id=?1 AND (?9 IS NULL OR m.id IN (SELECT value FROM json_each(?9))) AND status='active' AND ((NOT ?10 AND confirmation='confirmed') OR (?2 AND confirmation='pending'))
 AND kind IN (SELECT value FROM json_each(?3))
 AND (NOT ?11 OR (m.confirmation='confirmed' AND m.kind='event'))
 AND (NOT ?12 OR m.version>1 OR m.supersedes_id IS NOT NULL OR EXISTS(SELECT 1 FROM memory_changes c WHERE c.scope_id=m.scope_id AND c.action IN ('reschedule','correct','resolve_review','confirm','undo','update_plan') AND m.id IN (SELECT value FROM json_each(c.affected_ids))))
 AND EXISTS(SELECT 1 FROM memory_evidence v WHERE v.memory_id=m.id)
 ORDER BY updated_at DESC,id LIMIT ?4)
 SELECT id,title,body,kind,version,confirmation FROM candidates
 WHERE ?5='' OR lower(semantic_key)=?5 OR
 (CASE WHEN ?6 AND confirmation='confirmed' THEN row_id IN (SELECT rowid FROM memories_fts WHERE memories_fts MATCH ?7)
 ELSE instr(lower(title),?5)>0 OR instr(lower(body),?5)>0 END)
 OR EXISTS(SELECT 1 FROM memory_evidence v JOIN memory_sources src ON src.id=v.source_id JOIN turns t ON t.chat=src.chat AND t.step=src.step WHERE v.memory_id=candidates.id AND src.kind='turn' AND src.state='active' AND instr(lower(json_extract(t.body,'$.question')),?5)>0)
 ORDER BY coalesce(lower(semantic_key)=?5,0) DESC,(lower(title)=?5) DESC,(instr(lower(body),?5)>0) DESC,updated_at DESC,id
 LIMIT -1 OFFSET ?8")?;
        let mut rows = stmt.query(params![
            s,
            review,
            kinds.to_string(),
            cap,
            q,
            long,
            fts,
            offset as i64,
            ids,
            pending_only,
            ongoing_only,
            recent_only
        ])?;
        if short && db.query_row("SELECT EXISTS(SELECT 1 FROM memories WHERE scope_id=?1 AND status='active' AND ((NOT ?4 AND confirmation='confirmed') OR (?2 AND confirmation='pending')) AND kind IN (SELECT value FROM json_each(?3)) LIMIT 1 OFFSET 2000)",params![s,review,kinds.to_string(),pending_only],|r|r.get::<_,bool>(0))? {out["truncated"]=json!(true);}
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let m = record(db, s, &id)?;
            if m["status"] != "active" {
                offset += 1;
                continue;
            }
            // A Latin search term must match a whole token, not part of another name.
            if !q.is_empty()
                && q.bytes().all(|c| c.is_ascii_alphanumeric())
                && m["semantic_key"]
                    .as_str()
                    .is_none_or(|k| !k.eq_ignore_ascii_case(&q))
                && !["title", "body"]
                    .iter()
                    .filter_map(|k| m[k].as_str())
                    .any(|v| {
                        v.split(|ch: char| !ch.is_ascii_alphanumeric())
                            .any(|t| t.eq_ignore_ascii_case(&q))
                    })
                && !turn_text_matches_latin(db, &id, &q)?
            {
                offset += 1;
                continue;
            }
            if hits.len() == memory_limit {
                more_memories = true;
                out["truncated"] = json!(true);
                break;
            }
            if !hits.is_empty() {
                budget = budget.saturating_sub(1)
            }
            let mut hit = json!({"memory_id":id,"version":m["version"],"title":m["title"],"kind":m["kind"],"status":"active","confirmation":m["confirmation"],"citations":evidence(db,s,&id,false)?,"excerpt":""});
            if review {
                hit["updated_at"] = m["updated_at"].clone();
                if !m["semantic_key"].is_null() {
                    hit["semantic_key"] = m["semantic_key"].clone();
                }
                if !m["event"].is_null() {
                    hit["event"] = m["event"].clone();
                }
            }
            // Full provenance is available via inspect. Long evidence lists
            // must not push an item beyond the review page byte budget.
            if review && hit["citations"].as_array().is_some_and(|v| v.len() > 5) {
                let citations = hit["citations"].as_array_mut().ok_or_else(invalid)?;
                let count = citations.len();
                citations.truncate(5);
                hit["evidence_count"] = json!(count);
            }
            hit["outbound"] = json!(super::outbound::eligible(db, s, &id).is_ok());
            let body = m["body"].as_str().ok_or_else(invalid)?;
            if hit.to_string().len() >= budget {
                out["truncated"] = json!(true);
                if !hits.is_empty() || !passages.is_empty() {
                    more_memories = true;
                    break;
                }
                offset += 1;
                continue;
            }
            let mut end = body.len().min(budget);
            loop {
                while !body.is_char_boundary(end) {
                    end -= 1
                }
                hit["excerpt"] = json!(&body[..end]);
                let size = hit.to_string().len();
                if size <= budget {
                    budget -= size;
                    break;
                }
                end = end.saturating_sub(size - budget);
            }
            if end < body.len() {
                out["truncated"] = json!(true)
            }
            hits.push(hit);
            offset += 1;
        }
    }
    if more_sources || more_memories {
        out["truncated"] = json!(true);
        out["next_cursor"] = json!(format!("{token}:{offset}:{source_offset}"));
    }
    out["passages"] = json!(passages);
    out["hits"] = json!(hits);
    Ok(out)
}

fn turn_text_matches_latin(db: &Connection, id: &str, q: &str) -> R<bool> {
    let mut stmt = db.prepare(
        "SELECT json_extract(t.body,'$.question') FROM memory_evidence v
         JOIN memory_sources src ON src.id=v.source_id
         JOIN turns t ON t.chat=src.chat AND t.step=src.step
         WHERE v.memory_id=? AND src.kind='turn' AND src.state='active'",
    )?;
    let mut rows = stmt.query([id])?;
    while let Some(row) = rows.next()? {
        if let Some(text) = row.get::<_, Option<String>>(0)? {
            if text
                .split(|ch: char| !ch.is_ascii_alphanumeric())
                .any(|t| t.eq_ignore_ascii_case(q))
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn passages_for(
    db: &Connection,
    s: &str,
    q: &str,
    offset: usize,
    limit: usize,
) -> R<(Vec<V>, bool)> {
    let short = q.chars().count() < 3;
    let fts = format!("\"{}\"", q.replace('"', "\"\""));
    // Keep MATCH on the indexed path. Short queries only inspect a bounded
    // set of recent chunks after filtering their scope and evidence.
    let filter = if short {
        "ORDER BY c.row_id DESC LIMIT 2001"
    } else {
        "AND c.row_id IN (SELECT rowid FROM source_chunks_fts WHERE source_chunks_fts MATCH ?2)
         ORDER BY (lower(c.text)=?3) DESC, (lower(d.name)=?3) DESC, s.rowid DESC,c.ordinal"
    };
    let mut stmt=db.prepare(&format!("SELECT c.text,c.locator,s.id,s.kind,s.native_key,s.revision,coalesce(d.name,s.native_key),c.ordinal,coalesce(d.kind,'wiki')
        FROM source_chunks c JOIN memory_sources s ON s.id=c.source_id
        LEFT JOIN materials d ON s.kind='material' AND d.id=s.native_key
        WHERE s.scope_id=?1 AND s.state='active'
          AND (d.id IS NOT NULL OR (s.kind='wiki' AND EXISTS(SELECT 1 FROM wiki_revisions w WHERE w.page=s.native_key AND CAST(w.version AS TEXT)=s.revision)))
          AND ((s.scope_id='personal' AND s.kind='material') OR EXISTS(
            SELECT 1 FROM memory_evidence e JOIN memories m ON m.id=e.memory_id
            WHERE e.source_id=s.id AND m.scope_id=?1 AND m.status='active' AND m.confirmation='confirmed'))
          {filter}"))?;
    let mut rows = if short {
        stmt.query([s])?
    } else {
        stmt.query(params![s, fts, q])?
    };
    let mut found = vec![];
    let mut scanned = 0;
    let mut skipped = 0;
    let mut last: Option<(String, String, i64)> = None;
    let latin = q.bytes().all(|c| c.is_ascii_alphanumeric());
    while let Some(row) = rows.next()? {
        scanned += 1;
        if short && scanned > 2000 {
            return Ok((found, true));
        }
        let text: String = row.get(0)?;
        if latin {
            if !text
                .split(|c: char| !c.is_ascii_alphanumeric())
                .any(|word| word.eq_ignore_ascii_case(q))
            {
                continue;
            }
        } else if short && !text.to_lowercase().contains(q) {
            continue;
        }
        // Consecutive identical hits in one source (e.g. repeated OCR headers)
        // get one citation per page. Deduplicate before applying cursor offsets.
        let locator = decode(row.get(1)?)?;
        let source: String = row.get(2)?;
        let ordinal: i64 = row.get(7)?;
        let signature = digest(&json!([source, locator["page"], text]));
        let duplicate = last.as_ref().is_some_and(|(key, previous, n)| {
            *key == source && *previous == signature && n.abs_diff(ordinal) == 1
        });
        last = Some((source.clone(), signature, ordinal));
        if duplicate {
            continue;
        }
        if skipped < offset {
            skipped += 1;
            continue;
        }
        found.push(json!({
            "format":row.get::<_,String>(8)?, "excerpt":text,
            "title":row.get::<_,String>(6)?, "ordinal":ordinal,
            "citation":{"locator":locator, "source_id":source,
                "kind":row.get::<_,String>(3)?, "native_key":row.get::<_,String>(4)?,
                "revision":row.get::<_,String>(5)?}
        }));
        if found.len() == limit {
            break;
        }
    }
    Ok((found, false))
}
