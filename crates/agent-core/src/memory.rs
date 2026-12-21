//! Desktop personal memory. All changes share the transaction of their source turns.
pub mod chunks;
pub mod compaction;
pub mod evidence;
pub mod semantic;
pub mod service;
use chrono::{NaiveDate, Utc};
use chrono_tz::Tz;
use rusqlite::{params, Connection, OptionalExtension, Result, Transaction};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const INVALID: rusqlite::Error = rusqlite::Error::InvalidQuery;

pub fn initialize(db: &mut Connection) -> Result<()> {
    crate::migrations::run(db)
}

#[derive(Deserialize)]
pub struct Source {
    chat: u32,
    step: u32,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Change {
    Store {
        id: String,
        category: String,
        text: String,
        source: Source,
        due: Option<String>,
        zone: Option<String>,
    },
    Move {
        expected_version: i64,
        id: String,
        due: String,
        zone: String,
    },
    Forget {
        expected_version: i64,
        id: String,
    },
    Trip {
        source: Source,
        start: String,
        end: String,
        zone: String,
        route_open: bool,
        confirmed: bool,
        asked_at: Option<u32>,
        version: Option<i64>,
        #[serde(default)]
        note: Option<String>,
    },
    ClearTrip {
        id: String,
        expected_version: i64,
    },
}

fn date(value: &str, zone: &str) -> Result<()> {
    if zone.parse::<Tz>().is_err()
        || value.len() != 10
        || NaiveDate::parse_from_str(value, "%Y-%m-%d").is_err()
    {
        return Err(INVALID);
    }
    Ok(())
}

fn question(db: &Connection, chat: u32, step: u32) -> Result<String> {
    db.query_row(
        "SELECT json_extract(body,'$.question') FROM turns WHERE chat=? AND step=?",
        params![chat, step],
        |r| r.get(0),
    )
}

fn turn_is_no_record(db: &Connection, chat: u32, step: u32) -> Result<bool> {
    db.query_row(
        "SELECT coalesce(json_extract(body,'$.noRecord'),0)=1 FROM turns WHERE chat=? AND step=?",
        params![chat, step],
        |r| r.get(0),
    )
}

fn evidence(db: &Connection, scope: &str, id: &str, source: &Source, text: &str) -> Result<()> {
    let key = format!("{}:{}", source.chat, source.step);
    let origin = format!("turn:{scope}:{key}");
    let revision = format!(
        "{:x}",
        Sha256::digest(question(db, source.chat, source.step)?)
    );
    db.execute(
        "INSERT INTO memory_sources(id,scope_id,kind,native_key,revision,chat,step)
        VALUES(?,?,'turn',?,?,?,?) ON CONFLICT(scope_id,kind,native_key,revision) DO NOTHING",
        params![origin, scope, key, revision, source.chat, source.step],
    )?;
    let locator = json!({"role":"user"}).to_string();
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(json!([origin, revision, locator, text]).to_string())
    );
    db.execute("INSERT INTO memory_evidence(id,memory_id,source_id,locator,actor_kind,session_id,fingerprint,observed_at)
        SELECT ?,?,?,?,'rule',?,?,json_extract(body,'$.created') FROM turns WHERE chat=? AND step=?",
        params![format!("e:{id}"),id,origin,locator,source.chat.to_string(),fingerprint,source.chat,source.step])?;
    Ok(())
}

fn chat_scope(db: &Connection, chat: u32) -> Result<String> {
    db.query_row("SELECT scope_id FROM chats WHERE id=?", [chat], |r| {
        r.get(0)
    })
}
fn valid_reply(text: &str) -> bool {
    let q = text
        .trim_end_matches(['。', '！', '.', '!', ' '])
        .to_lowercase()
        .replace(['，', ',', ' '], "");
    matches!(
        q.as_str(),
        "yes"
            | "yesplease"
            | "sure"
            | "rememberit"
            | "对"
            | "是"
            | "是的"
            | "好"
            | "好的"
            | "好呀"
            | "好啊"
            | "可以"
            | "没错"
            | "记住"
            | "记住吧"
            | "帮我记"
            | "帮我记住"
            | "帮我记着"
            | "帮我记下"
            | "帮我记下来"
            | "帮我记吧"
            | "帮我记来"
            | "帮我记住吧"
            | "帮我记着吧"
            | "帮我记下吧"
            | "帮我记住来"
            | "帮我记着来"
            | "周六去周日回"
            | "周六去周日回来"
    ) || q
        .strip_prefix('对')
        .is_some_and(|v| v == "对" || (!v.is_empty() && !v.starts_with('对') && valid_reply(v)))
}
pub fn apply(
    db: &Transaction,
    changes: Vec<Change>,
    added: &std::collections::HashSet<(i64, i64)>,
) -> Result<()> {
    if changes.is_empty() {
        return Ok(());
    }
    let now = Utc::now().timestamp_millis();
    for change in changes {
        match change {
            Change::Store {
                id,
                category,
                text,
                source,
                due,
                zone,
            } => {
                // Automatic extraction can only refer to a turn committed in this patch.
                if !added.contains(&(source.chat.into(), source.step.into()))
                    || turn_is_no_record(db, source.chat, source.step)?
                    || !id.starts_with(&format!("{}-{}-", source.chat, source.step))
                    || text.trim().is_empty()
                    || text.chars().count() > 240
                {
                    return Err(INVALID);
                }
                let scope = chat_scope(db, source.chat)?;
                let mut request = json!({"scope_id":scope,"action":"store","op_id":id,"kind":category,
                    "title":text.chars().take(48).collect::<String>(),"body":text,
                    "origin":{"kind":"turn","native_key":format!("{}:{}",source.chat,source.step),"locator":{"role":"user"}}});
                if category == "event" {
                    request["event"] = json!({"due_date":due,"zone":zone})
                }
                service::automatic(db, &scope, &request, &id).map_err(|_| INVALID)?;
            }
            Change::Move {
                id,
                due,
                zone,
                expected_version,
            } => {
                service::host_edit(
                    db,
                    &service::selected(db)?,
                    json!({"action":"reschedule","memory_id":id,"expected_version":expected_version,"event":{"due_date":due,"zone":zone}}),
                )?;
            }
            Change::Forget {
                id,
                expected_version,
            }
            | Change::ClearTrip {
                id,
                expected_version,
            } => {
                service::host_edit(
                    db,
                    &service::selected(db)?,
                    json!({"action":"forget","memory_id":id,"expected_version":expected_version}),
                )?;
            }
            Change::Trip {
                source,
                start,
                end,
                zone,
                route_open,
                confirmed,
                asked_at,
                version,
                note,
            } => {
                date(&start, &zone)?;
                date(&end, &zone)?;
                let clean_note = match note {
                    Some(raw) => {
                        let trimmed = raw.trim();
                        if trimmed.is_empty()
                            || trimmed.chars().count() > 240
                            || trimmed.contains('\0')
                        {
                            return Err(INVALID);
                        }
                        Some(trimmed.to_owned())
                    }
                    None => None,
                };
                if turn_is_no_record(db, source.chat, source.step)? {
                    return Err(INVALID);
                }
                if let Some(step) = asked_at {
                    question(db, source.chat, step)?;
                }
                let id = format!("trip:{}:{}", source.chat, source.step);
                let scope = chat_scope(db, source.chat)?;
                let body = question(db, source.chat, source.step)?;
                let confirmation = if confirmed { "confirmed" } else { "pending" };
                let old=db.query_row("SELECT version,confirmation FROM memories WHERE id=? AND scope_id=? AND status='active' AND confirmation!='rejected'",params![id,scope],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?))).optional()?;
                if old.as_ref().map(|v| v.0) != version {
                    return Err(INVALID);
                }
                let mut turn_key = None;
                if confirmed && old.as_ref().is_none_or(|v| v.1 != "confirmed") {
                    let reply = asked_at
                        .unwrap_or(source.step)
                        .checked_add(1)
                        .ok_or(INVALID)?;
                    if old.is_some() {
                        let stored_ask: Option<u32> = db.query_row(
                            "SELECT asked_at FROM memory_events WHERE memory_id=?",
                            [&id],
                            |r| r.get(0),
                        )?;
                        if stored_ask != asked_at {
                            return Err(INVALID);
                        }
                    }
                    turn_key = Some(format!("{}:{reply}", source.chat));
                    if !added.contains(&(source.chat.into(), reply.into()))
                        || turn_is_no_record(db, source.chat, reply)?
                        || !valid_reply(&question(db, source.chat, reply)?)
                    {
                        return Err(INVALID);
                    }
                }
                let before = if old.is_some() {
                    Some(service::event_snapshot(db, &id)?)
                } else {
                    None
                };
                if old.is_none() {
                    if !added.contains(&(source.chat.into(), source.step.into())) {
                        return Err(INVALID);
                    }
                    turn_key = Some(format!("{}:{}", source.chat, source.step));
                    db.execute("UPDATE memories SET status='withdrawn',version=version+1 WHERE scope_id=? AND semantic_key='trip' AND status='active'",[&scope])?;
                    db.execute("INSERT INTO memories(id,scope_id,kind,semantic_key,title,body,assertion_type,confirmation,created_at,updated_at)
                    VALUES(?,?,'event','trip','',?,'user_stated',?,?,?)",params![id,scope,body,confirmation,now,now])?;
                    evidence(db, &scope, &id, &source, &body)?;
                } else {
                    db.execute("UPDATE memories SET confirmation=?,updated_at=?,version=version+1 WHERE id=?",params![confirmation,now,id])?;
                }
                // A manual edit has no chat turn. Only a new local reply can claim an update.
                let mut linked_turn: Option<Source> = None;
                if turn_key.is_none() {
                    for &(chat, step) in added {
                        let linked: bool = db.query_row(
                            "SELECT EXISTS(SELECT 1 FROM turns t JOIN chats c ON c.id=t.chat
                             WHERE t.chat=? AND t.step=? AND c.scope_id=?
                             AND json_extract(t.body,'$.local')=1
                             AND coalesce(json_extract(t.body,'$.noRecord'),0)=0
                             AND json_extract(t.body,'$.context.tripChangeId')=?)",
                            params![chat, step, scope, id], |r| r.get(0),
                        )?;
                        if linked {
                            if turn_key.replace(format!("{chat}:{step}")).is_some() {
                                return Err(INVALID);
                            }
                            linked_turn = Some(Source {
                                chat: chat.try_into().map_err(|_| INVALID)?,
                                step: step.try_into().map_err(|_| INVALID)?,
                            });
                        }
                    }
                }
                if let Some(ref extra) = linked_turn {
                    if old.is_some() {
                        let text = question(db, extra.chat, extra.step)?;
                        let key = format!("{}:{}", extra.chat, extra.step);
                        let origin = format!("turn:{scope}:{key}");
                        let revision = format!("{:x}", Sha256::digest(&text));
                        db.execute(
                            "INSERT INTO memory_sources(id,scope_id,kind,native_key,revision,chat,step)
                             VALUES(?,?,'turn',?,?,?,?) ON CONFLICT(scope_id,kind,native_key,revision) DO NOTHING",
                            params![origin, scope, key, revision, extra.chat, extra.step],
                        )?;
                        let locator = json!({"role":"user"}).to_string();
                        let fingerprint = format!(
                            "{:x}",
                            Sha256::digest(json!([origin, revision, locator, text]).to_string())
                        );
                        db.execute(
                            "INSERT INTO memory_evidence(id,memory_id,source_id,locator,actor_kind,session_id,fingerprint,observed_at)
                             SELECT ?,?,?,?,'user',?,?,json_extract(body,'$.created') FROM turns WHERE chat=? AND step=?
                             ON CONFLICT(memory_id,fingerprint) DO NOTHING",
                            params![format!("e:{id}:{}:{}", extra.chat, extra.step), id, origin, locator, extra.chat.to_string(), fingerprint, extra.chat, extra.step],
                        )?;
                    }
                }
                let dates_changed = before.as_ref().is_some_and(|e| {
                    e["start_date"].as_str() != Some(start.as_str())
                        || e["end_date"].as_str() != Some(end.as_str())
                        || e["zone"].as_str() != Some(zone.as_str())
                });
                let action = if old.is_none() {
                    "store"
                } else if old.as_ref().is_some_and(|v| v.1 == "pending") && confirmed {
                    "confirm"
                } else if dates_changed {
                    "reschedule"
                } else {
                    "update_plan"
                };
                db.execute("INSERT INTO memory_events(memory_id,start_date,end_date,zone,route_open,asked_at,note) VALUES(?,?,?,?,?,?,?)
                    ON CONFLICT(memory_id) DO UPDATE SET start_date=excluded.start_date,end_date=excluded.end_date,
                    zone=excluded.zone,route_open=excluded.route_open,asked_at=excluded.asked_at,note=excluded.note",
                    params![id,start,end,zone,route_open,asked_at,clean_note])?;
                let after_event = service::event_snapshot(db, &id)?;
                let mut detail = json!({
                    "memory_id": id,
                    "turn_key": turn_key,
                    "after": { "body": body, "event": after_event },
                });
                if let Some(ref prev) = before {
                    detail["before"] = json!({ "event": prev });
                }
                service::logged_detail(
                    db,
                    &scope,
                    action,
                    &id,
                    detail,
                    match before {
                        None => json!({"withdraw":true}),
                        Some(_) if old.as_ref().is_some_and(|v| v.1 == "pending") && confirmed => {
                            json!({"pending":true})
                        }
                        Some(event) => json!({"event":event,"trip":true}),
                    },
                )
                .map_err(|_| INVALID)?;
            }
        }
    }
    db.execute("DELETE FROM memory_sources WHERE NOT (kind='material' AND scope_id='personal') AND suppression_key IS NULL AND NOT EXISTS(SELECT 1 FROM memory_evidence WHERE source_id=memory_sources.id)",[])?;
    Ok(())
}

pub fn project(db: &Connection, state: &mut Value) -> Result<()> {
    let scope = service::selected(db)?;
    state["memorySeq"] = json!(service::sequence(db, &scope)?);
    let mut stmt=db.prepare("SELECT m.id,m.kind,m.body,s.chat,s.step,e.due_date,e.zone,e.start_date,e.end_date,e.route_open,e.asked_at,m.confirmation,m.version,m.semantic_key,(m.visibility!='local_only' AND
        (SELECT visibility FROM memory_scopes WHERE id=m.scope_id)!='local_only'
        AND NOT EXISTS (SELECT 1 FROM memory_evidence ev JOIN memory_sources origin ON origin.id=ev.source_id
        WHERE ev.memory_id=m.id AND (origin.visibility='local_only' OR origin.state!='active' OR origin.kind NOT IN ('turn','user_action')))),e.note
        FROM memories m JOIN memory_sources s ON s.id=(SELECT v.source_id FROM memory_evidence v JOIN memory_sources src ON src.id=v.source_id WHERE v.memory_id=m.id AND src.state='active' ORDER BY (src.kind='turn') DESC,v.rowid LIMIT 1)
        LEFT JOIN memory_events e ON e.memory_id=m.id
        WHERE m.scope_id=? AND m.status='active'
        AND (m.confirmation='confirmed' OR (m.semantic_key='trip' AND m.confirmation='pending'))
        ORDER BY m.row_id DESC")?;
    let mut rows = stmt.query([scope])?;
    let mut memories = vec![];
    while let Some(row) = rows.next()? {
        let source = row
            .get::<_, Option<u32>>(3)?
            .map(|chat| json!({"chat":chat,"step":row.get::<_,Option<u32>>(4).ok().flatten()}));
        let version = row.get::<_, i64>(12)?;
        if let Some(end) = row.get::<_, Option<String>>(8)? {
            let tz = row
                .get::<_, String>(6)?
                .parse::<chrono_tz::Tz>()
                .map_err(|_| INVALID)?;
            if end < Utc::now().with_timezone(&tz).date_naive().to_string() {
                continue;
            }
        }
        if row.get::<_, Option<String>>(13)?.as_deref() == Some("trip") {
            let start = row.get::<_, String>(7)?;
            let mut trip = json!({"source":source,"version":version,"start":start,"end":row.get::<_,String>(8)?,
                "zone":row.get::<_,String>(6)?,"routeOpen":row.get::<_,bool>(9)?,
                "confirmed":row.get::<_,String>(11)?=="confirmed"});
            if let Some(step) = row.get::<_, Option<u32>>(10)? {
                trip["askedAt"] = json!(step);
            }
            if let Some(note) = row.get::<_, Option<String>>(15)? {
                if !note.trim().is_empty() {
                    trip["note"] = json!(note);
                }
            }
            trip["outbound"] = json!(row.get::<_, bool>(14)?);
            state["trip"] = trip;
        } else {
            let mut item = json!({"id":row.get::<_,String>(0)?,"category":row.get::<_,String>(1)?,
                "text":row.get::<_,String>(2)?,"source":source,"version":version});
            item["outbound"] = json!(row.get::<_, bool>(14)?);
            if let Some(due) = row.get::<_, Option<String>>(5)? {
                item["due"] = json!(due);
                item["zone"] = json!(row.get::<_, String>(6)?);
            }
            memories.push(item);
        }
    }
    state["memories"] = Value::Array(memories);
    Ok(())
}
