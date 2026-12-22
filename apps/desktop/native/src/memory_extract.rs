//! Background LLM memory extraction bound strictly to user turns with undo support.
pub(crate) mod permission;
use crate::{
    providers::{completion::Completion, Profile},
    storage::{self, Storage},
};
use agent_core::context::gate::{
    GateDecision, ModelCallKind, OutboundModelRequest, RunApproval, SourceRef,
};
use agent_core::memory::claims::{
    store_claim, ClaimInput, ClaimLifecycle, EpistemicModality, SpeakerAttribution,
};
use agent_core::memory::service::execute;
use chrono::NaiveDate;
pub use permission::Permissions;
pub(crate) use permission::Receipt;
use permission::Source;
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::State;

const SYSTEM_PROMPT: &str = "\
You extract durable personal memories ONLY from the Current user message.
Return JSON only with shape: {\"memories\":[{\"kind\":\"event|decision|preference\",\"title\":\"short title\",\"body\":\"concise self-contained fact\",\"due\":\"YYYY-MM-DD or null\"}]}.
Rules:
- Extract ONLY concrete facts newly stated or changed in the Current user message: dated plans/trips/deadlines/tasks (event), choices/decisions (decision), or personal tastes/habits (preference).
- Prior user messages are ALREADY PROCESSED read-only context. Use them ONLY to resolve pronouns or missing details in the Current user message (e.g. combining a prior destination with a new duration).
- NEVER output any fact that only appears in Prior user messages or matches an Already saved memory unless the Current user message adds a new detail or changes it.
- Emit each distinct new fact at most once, choosing the single best kind (never emit the same fact as both decision and preference).
- Do NOT emit one-off exceptions for a single trip or occasion (e.g. \"Train this time\", \"这次坐高铁\", \"this weekend only\") as a general preference.
- Ignore greetings, filler, general knowledge questions, or speculation. Return {\"memories\":[]} when nothing new is worth remembering.
- Keep title under 24 chars and body concise in the user's language. Return at most 2 items.";

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct ExtractedMemory {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub version: i64,
    #[serde(default)]
    pub pending: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ClaimFields {
    pub subject: String,
    pub predicate: String,
    pub value: String,
    pub condition: String,
    pub speaker: SpeakerAttribution,
    pub modality: EpistemicModality,
    pub lifecycle: ClaimLifecycle,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Candidate {
    pub kind: String,
    pub title: String,
    pub body: String,
    pub due: Option<String>,
    pub claim: Option<ClaimFields>,
}

pub(crate) fn should_skip(question: &str) -> bool {
    question.trim().chars().count() < 4
}

fn unwrap_json(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = rest.split_once('\n').map(|(_, body)| body).unwrap_or(rest);
        if let Some(inner) = after_lang.strip_suffix("```") {
            return inner.trim();
        }
    }
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        return trimmed;
    }
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if start < end {
            return &trimmed[start..=end];
        }
    }
    if let (Some(start), Some(end)) = (trimmed.find('['), trimmed.rfind(']')) {
        if start < end {
            return &trimmed[start..=end];
        }
    }
    trimmed
}

fn valid_due(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.len() == 10 && NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok() {
        Some(s.to_owned())
    } else {
        None
    }
}

pub(crate) fn parse_candidates(raw: &str) -> Vec<Candidate> {
    let slice = unwrap_json(raw);
    let Ok(parsed) = serde_json::from_str::<Value>(slice) else {
        return Vec::new();
    };
    let items = if let Some(arr) = parsed.as_array() {
        arr
    } else if let Some(arr) = parsed.get("memories").and_then(Value::as_array) {
        arr
    } else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        if out.len() >= 2 {
            break;
        }
        let Some(kind) = item.get("kind").and_then(Value::as_str) else {
            continue;
        };
        if !matches!(kind, "event" | "decision" | "preference" | "claim") {
            continue;
        }
        let title = item
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default();
        let body = item
            .get("body")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default();
        if title.is_empty()
            || title.chars().count() > 120
            || body.is_empty()
            || body.chars().count() > 500
        {
            continue;
        }
        let speaker = item
            .get("speaker")
            .and_then(Value::as_str)
            .and_then(SpeakerAttribution::parse)
            .unwrap_or(SpeakerAttribution::User);
        let modality = item
            .get("modality")
            .and_then(Value::as_str)
            .and_then(EpistemicModality::parse)
            .unwrap_or(EpistemicModality::Confirmed);
        let default_lifecycle = match kind {
            "event" => ClaimLifecycle::EventInstance,
            "preference" => ClaimLifecycle::Preference,
            _ => ClaimLifecycle::DurableConditional,
        };
        let lifecycle = item
            .get("lifecycle")
            .and_then(Value::as_str)
            .and_then(ClaimLifecycle::parse)
            .unwrap_or(default_lifecycle);
        if speaker != SpeakerAttribution::User
            && (kind == "preference" || lifecycle == ClaimLifecycle::Preference)
        {
            continue;
        }
        let claim = match (
            item.get("subject").and_then(Value::as_str).map(str::trim),
            item.get("predicate").and_then(Value::as_str).map(str::trim),
            item.get("value").and_then(Value::as_str).map(str::trim),
        ) {
            (Some(s), Some(p), Some(v)) if !s.is_empty() && !p.is_empty() && !v.is_empty() => {
                Some(ClaimFields {
                    subject: s.to_owned(),
                    predicate: p.to_owned(),
                    value: v.to_owned(),
                    condition: item
                        .get("condition")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or_default()
                        .to_owned(),
                    speaker,
                    modality,
                    lifecycle,
                })
            }
            _ if kind == "claim" => continue,
            _ => None,
        };
        let resolved_kind = if kind == "claim" {
            lifecycle.compat_memory_kind()
        } else {
            kind
        };
        let due = item
            .get("due")
            .and_then(Value::as_str)
            .and_then(valid_due)
            .filter(|_| resolved_kind == "event");
        out.push(Candidate {
            kind: resolved_kind.to_owned(),
            title: title.to_owned(),
            body: body.to_owned(),
            due,
            claim,
        });
    }
    out
}

#[cfg(test)]
pub(crate) fn build_user_prompt(prior_user_msgs: &[String], current_question: &str) -> String {
    build_user_prompt_with_saved(prior_user_msgs, &[], current_question)
}

pub(crate) fn build_user_prompt_with_saved(
    prior_user_msgs: &[String],
    saved_memories: &[(String, String)],
    current_question: &str,
) -> String {
    let mut out = String::new();
    if !prior_user_msgs.is_empty() {
        out.push_str(
            "Prior user messages (context only, already processed — do NOT extract standalone facts from these):\n",
        );
        for msg in prior_user_msgs {
            out.push_str("- ");
            out.push_str(msg.trim());
            out.push('\n');
        }
        out.push('\n');
    }
    if !saved_memories.is_empty() {
        out.push_str("Already saved from those prior messages (do NOT repeat unless changed):\n");
        for (kind, body) in saved_memories {
            out.push_str("- [");
            out.push_str(kind.trim());
            out.push_str("] ");
            out.push_str(body.trim());
            out.push('\n');
        }
        out.push('\n');
    }
    out.push_str("Current user message (extract ONLY new or updated facts from this message):\n");
    out.push_str(current_question.trim());
    out
}

fn prior_saved_memories(
    db: &Connection,
    scope: &str,
    chat: i64,
    prior_steps: &[i64],
) -> Vec<(String, String)> {
    if prior_steps.is_empty() {
        return Vec::new();
    }
    let s0 = prior_steps.first().copied().unwrap_or(-1);
    let s1 = prior_steps.get(1).copied().unwrap_or(-1);
    let s2 = prior_steps.get(2).copied().unwrap_or(-1);
    let Ok(mut stmt) = db.prepare(
        "SELECT m.kind, m.body
         FROM memories m
         WHERE m.scope_id = ?1
           AND m.status = 'active'
           AND m.confirmation != 'rejected'
           AND m.version = 1
           AND EXISTS (
               SELECT 1 FROM memory_evidence v
               JOIN memory_sources src ON src.id = v.source_id
               WHERE v.memory_id = m.id
                 AND src.kind = 'turn'
                 AND src.chat = ?2
                 AND src.step IN (?3, ?4, ?5)
           )
           AND NOT EXISTS (
               SELECT 1 FROM memory_evidence v
               JOIN memory_sources src ON src.id = v.source_id
               WHERE v.memory_id = m.id
                 AND (
                     src.state != 'active'
                     OR src.kind != 'turn'
                     OR src.chat != ?2
                     OR src.step NOT IN (?3, ?4, ?5)
                 )
           )
         ORDER BY m.row_id ASC
         LIMIT 6",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map(params![scope, chat, s0, s1, s2], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    }) else {
        return Vec::new();
    };
    rows.filter_map(Result::ok).collect()
}

fn memory_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "memories": {
                "type": "array",
                "maxItems": 2,
                "items": {
                    "type": "object",
                    "properties": {
                        "kind": { "type": "string", "enum": ["event", "decision", "preference"] },
                        "title": { "type": "string" },
                        "body": { "type": "string" },
                        "due": { "type": ["string", "null"] }
                    },
                    "required": ["kind", "title", "body"]
                }
            }
        },
        "required": ["memories"]
    })
}

fn persist_candidates(
    db: &mut Connection,
    chat: i64,
    step: i64,
    scope_id: &str,
    question: &str,
    candidates: &[Candidate],
    context: &[Value],
) -> Vec<ExtractedMemory> {
    let revision = format!("{:x}", Sha256::digest(question.as_bytes()));
    let mut created = Vec::new();
    for (idx, cand) in candidates.iter().enumerate() {
        let origin = json!({
            "kind": "turn",
            "native_key": format!("{chat}:{step}"),
            "revision": revision,
            "locator": { "role": "user" }
        });
        let op_id = format!("llm-extract:{chat}:{step}:{idx}");
        if let Some(ref cf) = cand.claim {
            match store_claim(
                db,
                &ClaimInput {
                    scope_id: scope_id.to_owned(),
                    op_id,
                    title: cand.title.clone(),
                    body: cand.body.clone(),
                    subject: cf.subject.clone(),
                    predicate: cf.predicate.clone(),
                    value: cf.value.clone(),
                    condition_text: cf.condition.clone(),
                    speaker: cf.speaker,
                    modality: cf.modality,
                    lifecycle: cf.lifecycle,
                    entity_kind: None,
                    due_date: cand.due.clone(),
                    origin: Some(origin),
                    context_origins: context.to_vec(),
                },
            ) {
                Ok(stored)
                    if matches!(
                        stored.outcome.as_str(),
                        "created" | "pending_review" | "pending_conflict"
                    ) && !stored.replayed
                        && !stored.memory_id.is_empty() =>
                {
                    created.push(ExtractedMemory {
                        id: stored.memory_id,
                        kind: stored.memory_kind,
                        title: cand.title.clone(),
                        body: cand.body.clone(),
                        version: 1,
                        pending: stored.outcome != "created",
                    });
                }
                Ok(_) => {}
                Err(e) => {
                    eprintln!("[memory_extract] claim store rejected: {}", e.code);
                }
            }
            continue;
        }
        let mut req = json!({
            "action": "store",
            "scope_id": scope_id,
            "op_id": op_id,
            "context_origins": context,
            "kind": cand.kind,
            "title": cand.title,
            "body": cand.body,
            "origin": origin
        });
        if cand.kind == "event" {
            if let Some(due) = &cand.due {
                req["event"] = json!({ "due_date": due, "zone": "Asia/Shanghai" });
            }
        }
        match execute(db, &req) {
            Ok(res)
                if matches!(
                    res["outcome"].as_str(),
                    Some("created" | "pending_review" | "pending_conflict")
                ) && res["replayed"] != true =>
            {
                if let Some(id) = res["memory_id"].as_str() {
                    created.push(ExtractedMemory {
                        id: id.to_owned(),
                        kind: cand.kind.clone(),
                        title: cand.title.clone(),
                        body: cand.body.clone(),
                        version: 1,
                        pending: res["outcome"] != "created",
                    });
                }
            }
            Ok(_) => {}
            Err(e) => {
                eprintln!("[memory_extract] store rejected: {}", e.code);
            }
        }
    }
    created
}

// Re-read only exact turns attested by the native chat harness. A model name,
// a caller-supplied profile or membership in the same chat cannot grant access.
impl Source {
    fn read(&self, db: &Connection) -> Option<String> {
        let r = &self.receipt;
        if r.cancel.is_cancelled() {
            return None;
        }
        let (body,salt):(String,String)=db.query_row(
            "SELECT t.body,s.salt FROM turns t JOIN chats c ON c.id=t.chat
             JOIN memory_scopes s ON s.id=c.scope_id
             WHERE t.chat=?1 AND t.step=?2 AND c.scope_id=?3
             AND t.chat=(SELECT json_extract(state,'$.selected') FROM workspace)
             AND NOT EXISTS(SELECT 1 FROM memory_sources m WHERE m.chat=t.chat AND m.step=t.step
              AND (m.state!='active' OR m.suppression_key IS NOT NULL))",
            params![r.chat,self.step,r.scope],|row|Ok((row.get(0)?,row.get(1)?))).ok()?;
        let turn: Value = serde_json::from_str(&body).ok()?;
        let question = turn["question"].as_str()?;
        if turn["noRecord"] == true
            || turn["extractionId"] != r.id
            || turn["model"] != r.profile.model
            || turn["local"] == true
            || format!("{:x}", Sha256::digest(question)) != r.revision
        {
            return None;
        }
        use agent_core::memory::service::digest;
        let origin = digest(&json!([
            r.scope,
            "turn",
            format!("{}:{}", r.chat, self.step),
            r.revision
        ]));
        let blocked:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM memory_suppressions WHERE scope_id=? AND origin_digest IN (?,?))",
            params![r.scope,digest(&json!([salt,origin])),digest(&json!([salt,format!("turn:{}:{}:{}",r.scope,r.chat,self.step)]))],|row|row.get(0)).ok()?;
        (!blocked).then(|| question.to_owned())
    }
}

struct Extraction {
    sources: Vec<Source>,
    approval: RunApproval,
    request: OutboundModelRequest,
    question: String,
    prompt: String,
}
impl Extraction {
    fn prepare(db: &Connection, current: Source, mut prior: Vec<Source>) -> Option<Self> {
        let local = current.receipt.profile.local();
        let question = current.read(db)?;
        if should_skip(&question) {
            return None;
        }
        let r = &current.receipt;
        let mut approval = RunApproval::capture(db, r.scope.clone()).ok()?;
        prior.sort_by_key(|s| s.step);
        let mut history = Vec::new();
        prior.retain(|source| {
            if let Some(text) = source.read(db) {
                history.push(text);
                true
            } else {
                false
            }
        });
        let steps: Vec<i64> = prior.iter().map(|s| s.step).collect();
        let saved = prior_saved_memories(db, &r.scope, r.chat, &steps);
        let prompt = build_user_prompt_with_saved(&history, &saved, &question);
        let destination = r.profile.destination();
        prior.push(current);
        let sources: Vec<_> = prior
            .iter()
            .map(|s| SourceRef::Turn {
                chat: s.receipt.chat,
                step: s.step,
            })
            .collect();
        approval.grant_extraction(destination.clone(), sources.clone());
        let request = OutboundModelRequest {
            kind: ModelCallKind::MemoryExtraction,
            destination,
            is_local: local,
            messages: vec![],
            active_sources: sources,
        };
        Some(Self {
            sources: prior,
            approval,
            request,
            question,
            prompt,
        })
    }
    fn allowed(&self, db: &Connection) -> bool {
        self.sources
            .iter()
            .all(|s| s.read(db).is_some())
            && self.approval.authorize_model_call(db, &self.request) == GateDecision::Allow
    }
    fn store(&self, db: &mut Connection, candidates: &[Candidate]) -> Vec<ExtractedMemory> {
        if !self.allowed(db) {
            return vec![];
        }
        let Some((current, prior)) = self.sources.split_last() else {
            return vec![];
        };
        let r = &current.receipt;
        let origins: Vec<_> = prior
            .iter()
            .map(|s| {
                json!({
                    "kind":"turn","native_key":format!("{}:{}",r.chat,s.step),
                    "revision":s.receipt.revision,"locator":{"role":"user"}
                })
            })
            .collect();
        persist_candidates(
            db,
            r.chat,
            current.step,
            &r.scope,
            &self.question,
            candidates,
            &origins,
        )
    }
}

#[tauri::command]
pub async fn extract_turn_memories(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
    permissions: State<'_, Permissions>,
    id: String,
    chat: i64,
    step: i64,
    scope_id: String,
) -> Result<Vec<ExtractedMemory>, &'static str> {
    let db = storage.shared_db(&window, "storageError")?;
    let receipt = {
        let conn = db.lock().map_err(|_| "storageError")?;
        permissions.take(&conn, &id, chat, step, &scope_id)
    };
    let Some((current, prior)) = receipt else {
        return Ok(vec![]);
    };
    let profile = current.receipt.profile.clone();
    let cancel = current.receipt.cancel.clone();
    let job = {
        let conn = db.lock().map_err(|_| "storageError")?;
        Extraction::prepare(&conn, current, prior)
    };
    let Some(job) = job else { return Ok(vec![]) };
    let generate = async {
        let mut client = Completion::new(&profile).await?;
        client
            .generate_checked(
                SYSTEM_PROMPT,
                &job.prompt,
                Some(memory_schema()),
                512,
                || {
                    let conn = db.lock().map_err(|_| "storageError")?;
                    job.allowed(&conn).then_some(()).ok_or("extractionDenied")
                },
            )
            .await
    };
    let raw = tokio::select! {
        biased;
        _=cancel.cancelled()=>return Ok(vec![]),
        result=generate=>match result {Ok(text)=>text,Err(_)=>return Ok(vec![])},
    };
    let candidates = parse_candidates(&raw);
    let mut conn = db.lock().map_err(|_| "storageError")?;
    Ok(permissions.store(&job, &mut conn, &candidates))
}

#[cfg(test)]
mod tests {
    use super::*;
    use agent_core::storage::open;

    #[test]
    fn parse_candidates_handles_fenced_json_and_filters_invalid() {
        let raw = "Sure!\n```json\n{\"memories\":[\
            {\"kind\":\"event\",\"title\":\"香港旅行\",\"body\":\"计划和伴侣从杭州去香港玩约3天\",\"due\":\"2027-01-10\"},\
            {\"kind\":\"invalid\",\"title\":\"x\",\"body\":\"y\"},\
            {\"kind\":\"preference\",\"title\":\"  \",\"body\":\"ignored\"},\
            {\"kind\":\"decision\",\"title\":\"数据库\",\"body\":\"采用 SQLite\",\"due\":\"not-a-date\"},\
            {\"kind\":\"preference\",\"title\":\"第三条\",\"body\":\"超过两条上限\"}\
        ]}\n```";
        let items = parse_candidates(raw);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].kind, "event");
        assert_eq!(items[0].title, "香港旅行");
        assert_eq!(items[0].due.as_deref(), Some("2027-01-10"));
        assert_eq!(items[1].kind, "decision");
        assert_eq!(items[1].due, None);
    }

    #[test]
    fn should_skip_trivial_greetings_and_keep_travel_plan() {
        assert!(should_skip("在吗"));
        assert!(should_skip(" ok "));
        assert!(!should_skip("我想去香港旅游"));
        assert!(!should_skip("情侣 从杭州去 大概3天吧"));
    }

    #[test]
    fn persist_candidates_binds_turn_provenance_and_supports_forget() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        db.execute("INSERT INTO chats(id,draft) VALUES(0,'')", [])
            .unwrap();
        let question = "情侣 从杭州去香港大概3天";
        let body = json!({ "question": question, "answer": "好的", "model": "mock" }).to_string();
        db.execute("INSERT INTO turns(chat,step,body) VALUES(0,1,?1)", [&body])
            .unwrap();
        let cands = vec![Candidate {
            kind: "event".into(),
            title: "香港 3 天旅行".into(),
            body: "和伴侣从杭州去香港旅游约 3 天".into(),
            due: None,
            claim: None,
        }];
        let created = persist_candidates(&mut db, 0, 1, "personal", question, &cands, &[]);
        assert_eq!(created.len(), 1);
        assert_eq!(created[0].title, "香港 3 天旅行");

        // Re-running with the same op_id does not create a duplicate.
        let retry = persist_candidates(&mut db, 0, 1, "personal", question, &cands, &[]);
        assert!(retry.is_empty());

        // Undo via forget clears the record cleanly.
        let res = execute(
            &mut db,
            &json!({
                "action": "forget",
                "scope_id": "personal",
                "op_id": "undo-llm-1",
                "memory_id": created[0].id,
                "expected_version": created[0].version
            }),
        )
        .unwrap();
        assert_eq!(res["forgotten_id"], created[0].id);
    }
}
