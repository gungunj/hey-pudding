use super::*;

pub(super) struct Origin {
    pub id: String,
    pub locator: V,
    pub actor: &'static str,
    pub observed: Option<i64>,
    pub session: Option<String>,
    pub assertion: &'static str,
    pub explicit: bool,
    pub fingerprint: String,
}
pub(super) fn normalize(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}
fn sha(text: &str) -> String {
    format!("{:x}", Sha256::digest(text))
}
pub(super) fn resolve(db: &Connection, s: &str, r: &V, body: &str, rule: bool) -> R<Origin> {
    let o = &r["origin"];
    let op = string(r, "op_id")?;
    let kind = if o.is_null() {
        "user_action"
    } else {
        string(o, "kind")?
    };
    let key = if kind == "user_action" {
        op
    } else {
        string(o, "native_key")?
    };
    let mut loc = o["locator"].clone();
    if loc.is_null() {
        loc = json!({})
    }
    if !loc.is_object()
        || loc.as_object().is_some_and(|v| {
            v.keys()
                .any(|k| !matches!(k.as_str(), "role" | "start" | "end"))
        })
    {
        return Err(invalid());
    }
    let mut session = None;
    let mut observed = None;
    let mut actor = if rule { "rule" } else { "user" };
    let mut assertion = "user_stated";
    let mut explicit = true;
    let mut point = None;
    let (revision, text) = match kind {
        "turn" => {
            let (a, b) = key.split_once(':').ok_or_else(invalid)?;
            let chat = a.parse::<u32>().map_err(|_| invalid())?;
            let step = b.parse::<u32>().map_err(|_| invalid())?;
            if key != format!("{chat}:{step}") {
                return Err(invalid());
            }
            let turn=decode(db.query_row("SELECT t.body FROM turns t JOIN chats c ON c.id=t.chat WHERE c.scope_id=? AND chat=? AND step=?",params![s,chat,step],|r|r.get(0)).optional()?.ok_or_else(unavailable)?)?;
            if rule && turn["noRecord"] == true {
                return Err(err("invalidState"));
            }
            let field = match string(&loc, "role")? {
                "user" => "question",
                "assistant" => {
                    actor = "agent";
                    assertion = "suggested";
                    explicit = false;
                    "answer"
                }
                _ => return Err(invalid()),
            };
            let text = turn[field].as_str().ok_or_else(invalid)?.to_owned();
            if rule {
                // The date parser may remove a single date from the user's clause.
                let raw = normalize(&text);
                let claim = normalize(body);
                let stripped = if r["kind"] == "event" && !r["event"]["due_date"].is_null() {
                    let mut stripped = raw.clone();
                    for token in [
                        "今天",
                        "明天",
                        "后天",
                        "today",
                        "tomorrow",
                        "下周一",
                        "下周二",
                        "下周三",
                        "下周四",
                        "下周五",
                        "下周六",
                        "下周日",
                        "下周天",
                        "周一",
                        "周二",
                        "周三",
                        "周四",
                        "周五",
                        "周六",
                        "周日",
                        "周天",
                        string(&r["event"], "due_date")?,
                    ] {
                        if normalize(&raw.replace(token, "")).contains(&claim) {
                            stripped = claim.clone();
                            break;
                        }
                    }
                    stripped
                } else {
                    raw
                };
                if !stripped.contains(&claim) {
                    return Err(invalid());
                }
            }
            if !normalize(&text).contains(&normalize(body)) && !rule {
                explicit = false;
                assertion = "inferred"
            }
            observed = turn["created"].as_i64();
            session = Some(a.into());
            point = Some((chat, step));
            (sha(&text), text)
        }
        "material" => {
            let bytes: Vec<u8> = db
                .query_row(
                    "SELECT body FROM materials WHERE id=? AND kind='text'",
                    [key],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(unavailable)?;
            let text = String::from_utf8(bytes).map_err(|_| invalid())?;
            actor = "import";
            assertion = "observed";
            explicit = false;
            (sha(&text), text)
        }
        "wiki" => {
            let rev = string(o, "revision")?;
            let text: String = db
                .query_row(
                    "SELECT body FROM wiki_revisions WHERE page=? AND CAST(version AS TEXT)=?",
                    params![key, rev],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(unavailable)?;
            actor = "import";
            assertion = "observed";
            explicit = false;
            (rev.into(), text)
        }
        "user_action" if o.is_null() => {
            observed = Some(now());
            (sha(op), body.to_owned())
        }
        _ => return Err(unavailable()),
    };
    if !rule && kind != "user_action" && string(o, "revision")? != revision {
        return Err(unavailable());
    }
    if !loc["page"].is_null() || (kind != "turn" && !loc["role"].is_null()) {
        return Err(invalid());
    }
    if !loc["start"].is_null() || !loc["end"].is_null() {
        let a = num(&loc, "start")? as usize;
        let b = num(&loc, "end")? as usize;
        if a >= b || b > text.chars().count() {
            return Err(invalid());
        }
        let part = text.chars().skip(a).take(b - a).collect::<String>();
        if kind == "turn" && explicit && !normalize(&part).contains(&normalize(body)) {
            explicit = false;
            assertion = "inferred"
        }
    }
    let id = digest(&json!([s, kind, key, revision]));
    let fingerprint = digest(&json!([id, loc, normalize(body)]));
    let salt: String = db.query_row("SELECT salt FROM memory_scopes WHERE id=?", [s], |r| {
        r.get(0)
    })?;
    if (rule||actor!="user")&&db.query_row("SELECT EXISTS(SELECT 1 FROM memory_suppressions WHERE scope_id=? AND origin_digest=? AND locator_digest=? AND claim_digest=?)",params![s,digest(&json!([salt,id])),digest(&loc),digest(&json!([salt,normalize(body)]))],|r|r.get::<_,bool>(0))? {return Err(err("invalidState"))}
    db.execute(
        "INSERT INTO memory_sources(id,scope_id,kind,native_key,revision,chat,step,visibility)
 VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(scope_id,kind,native_key,revision) DO NOTHING",
        params![
            id,
            s,
            kind,
            key,
            revision,
            point.map(|p| p.0),
            point.map(|p| p.1),
            if matches!(kind, "material" | "wiki") {
                "local_only"
            } else {
                "private"
            }
        ],
    )?;
    let id:String=db.query_row("SELECT id FROM memory_sources WHERE scope_id=? AND kind=? AND native_key=? AND revision=? AND state='active'",params![s,kind,key,revision],|r|r.get(0)).optional()?.ok_or_else(unavailable)?;
    if matches!(kind, "material" | "wiki") {
        db.execute(
            "UPDATE memory_sources SET visibility='local_only' WHERE id=?",
            [&id],
        )?;
        crate::memory::chunks::index(db, &id, &text, false)?;
    }
    Ok(Origin {
        id,
        locator: loc,
        actor,
        observed,
        session,
        assertion,
        explicit,
        fingerprint,
    })
}

pub(super) fn attach(db: &Connection, id: &str, o: &Origin) -> R<String> {
    let eid = uid(db)?;
    db.execute("INSERT INTO memory_evidence(id,memory_id,source_id,locator,actor_kind,session_id,fingerprint,observed_at)
 VALUES(?,?,?,?,?,?,?,?)",params![eid,id,o.id,o.locator.to_string(),o.actor,o.session,o.fingerprint,o.observed])?;
    times(db, id)?;
    Ok(eid)
}
pub(super) fn times(db: &Connection, id: &str) -> R<()> {
    db.execute("UPDATE memories SET (first_seen_at,last_seen_at)=(SELECT min(observed_at),max(observed_at) FROM memory_evidence WHERE memory_id=?1) WHERE id=?1",[id])?;
    Ok(())
}
pub(super) fn suppress(db: &Connection, s: &str, m: &V, reason: &str) -> R<()> {
    let salt: String = db.query_row("SELECT salt FROM memory_scopes WHERE id=?", [s], |r| {
        r.get(0)
    })?;
    let mut st = db.prepare("SELECT source_id,locator FROM memory_evidence WHERE memory_id=?")?;
    let mut rows = st.query([string(m, "id")?])?;
    while let Some(row) = rows.next()? {
        let source: String = row.get(0)?;
        let loc = decode(row.get(1)?)?;
        db.execute(
            "UPDATE memory_sources SET suppression_key=? WHERE id=?",
            params![digest(&json!([salt, source])), source],
        )?;
        db.execute(
            "INSERT OR REPLACE INTO memory_suppressions VALUES(?,?,?,?,?,?)",
            params![
                s,
                digest(&json!([salt, source])),
                digest(&loc),
                digest(&json!([salt, normalize(string(m, "body")?)])),
                reason,
                now()
            ],
        )?;
    }
    Ok(())
}
