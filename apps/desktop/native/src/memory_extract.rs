//! Background LLM memory extraction bound strictly to user turns with undo support.
use crate::{
    providers::{completion::Completion, Profile},
    storage::{self, Storage},
};
use agent_core::memory::service::execute;
use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::State;

const SYSTEM_PROMPT: &str = "\
You extract durable personal memories strictly from the user's own messages.
Return JSON only with shape: {\"memories\":[{\"kind\":\"event|decision|preference\",\"title\":\"short title\",\"body\":\"concise self-contained fact\",\"due\":\"YYYY-MM-DD or null\"}]}.
Rules:
- Only capture concrete user plans, trips, tasks, decisions, or personal preferences stated by the user.
- Use prior user messages only to resolve details missing from the current message (e.g. combining destination + duration).
- Ignore greetings, filler, general knowledge questions, or speculation.
- Return {\"memories\":[]} when nothing is worth remembering.
- Keep title under 24 chars and body concise in the user's language. Return at most 2 items.";

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct ExtractedMemory {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub version: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Candidate {
    pub kind: String,
    pub title: String,
    pub body: String,
    pub due: Option<String>,
}

pub(crate) fn should_skip(question: &str) -> bool {
    question.trim().chars().count() < 4
}

fn unwrap_json(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = rest
            .split_once('\n')
            .map(|(_, body)| body)
            .unwrap_or(rest);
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
        if !matches!(kind, "event" | "decision" | "preference") {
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
        let due = item
            .get("due")
            .and_then(Value::as_str)
            .and_then(valid_due)
            .filter(|_| kind == "event");
        out.push(Candidate {
            kind: kind.to_owned(),
            title: title.to_owned(),
            body: body.to_owned(),
            due,
        });
    }
    out
}

pub(crate) fn build_user_prompt(prior_user_msgs: &[String], current_question: &str) -> String {
    let mut out = String::new();
    if !prior_user_msgs.is_empty() {
        out.push_str("Prior user messages in this chat:\n");
        for msg in prior_user_msgs {
            out.push_str("- ");
            out.push_str(msg.trim());
            out.push('\n');
        }
        out.push('\n');
    }
    out.push_str("Current user message:\n");
    out.push_str(current_question.trim());
    out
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

pub(crate) fn persist_candidates(
    db: &mut Connection,
    chat: i64,
    step: i64,
    scope_id: &str,
    question: &str,
    candidates: &[Candidate],
) -> Vec<ExtractedMemory> {
    let revision = format!("{:x}", Sha256::digest(question.as_bytes()));
    let mut created = Vec::new();
    for (idx, cand) in candidates.iter().enumerate() {
        let mut req = json!({
            "action": "store",
            "scope_id": scope_id,
            "op_id": format!("llm-extract:{chat}:{step}:{idx}"),
            "kind": cand.kind,
            "title": cand.title,
            "body": cand.body,
            "origin": {
                "kind": "turn",
                "native_key": format!("{chat}:{step}"),
                "revision": revision,
                "locator": { "role": "user" }
            }
        });
        if cand.kind == "event" {
            if let Some(due) = &cand.due {
                req["event"] = json!({ "due_date": due, "zone": "Asia/Shanghai" });
            }
        }
        match execute(db, &req) {
            Ok(res) if res["outcome"] == "created" && res["replayed"] != true => {
                if let Some(id) = res["memory_id"].as_str() {
                    created.push(ExtractedMemory {
                        id: id.to_owned(),
                        kind: cand.kind.clone(),
                        title: cand.title.clone(),
                        body: cand.body.clone(),
                        version: 1,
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

fn read_turn_context(
    db: &Connection,
    chat: i64,
    step: i64,
) -> rusqlite::Result<Option<(Vec<String>, String)>> {
    let body: Option<String> = db
        .query_row(
            "SELECT body FROM turns WHERE chat=?1 AND step=?2",
            params![chat, step],
            |r| r.get(0),
        )
        .optional()?;
    let Some(body) = body else {
        return Ok(None);
    };
    let parsed: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    let Some(question) = parsed
        .get("question")
        .and_then(Value::as_str)
        .map(str::to_owned)
    else {
        return Ok(None);
    };
    let mut stmt = db.prepare(
        "SELECT json_extract(body,'$.question') FROM turns
         WHERE chat=?1 AND step<?2 AND json_extract(body,'$.question') IS NOT NULL
         ORDER BY step DESC LIMIT 3",
    )?;
    let mut prior: Vec<String> = stmt
        .query_map(params![chat, step], |r| r.get(0))?
        .filter_map(std::result::Result::ok)
        .collect();
    prior.reverse();
    Ok(Some((prior, question)))
}

#[tauri::command]
pub async fn extract_turn_memories(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
    profile: Profile,
    chat: i64,
    step: i64,
    scope_id: String,
) -> Result<Vec<ExtractedMemory>, &'static str> {
    storage::require_main_window(&window, "storageError")?;
    if profile.provider == "demo" || profile.validate().is_err() {
        return Ok(Vec::new());
    }
    let context = storage
        .with_db(&window, "storageError", |db| {
            read_turn_context(db, chat, step).map_err(|_| "storageError")
        })?;
    let Some((prior, question)) = context else {
        return Ok(Vec::new());
    };
    if should_skip(&question) {
        return Ok(Vec::new());
    }
    let prompt = build_user_prompt(&prior, &question);
    let mut client = match Completion::new(&profile).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[memory_extract] completion init failed: {e}");
            return Ok(Vec::new());
        }
    };
    let raw = match client
        .generate(SYSTEM_PROMPT, &prompt, Some(memory_schema()), 512)
        .await
    {
        Ok(text) => text,
        Err(e) => {
            eprintln!("[memory_extract] completion failed: {e}");
            return Ok(Vec::new());
        }
    };
    let candidates = parse_candidates(&raw);
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    storage.with_db_mut(
        &window,
        || "storageError",
        || "storageError",
        || "storageError",
        |db| Ok(persist_candidates(db, chat, step, &scope_id, &question, &candidates)),
    )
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
        db.execute(
            "INSERT INTO turns(chat,step,body) VALUES(0,1,?1)",
            [&body],
        )
        .unwrap();
        let cands = vec![Candidate {
            kind: "event".into(),
            title: "香港 3 天旅行".into(),
            body: "和伴侣从杭州去香港旅游约 3 天".into(),
            due: None,
        }];
        let created = persist_candidates(&mut db, 0, 1, "personal", question, &cands);
        assert_eq!(created.len(), 1);
        assert_eq!(created[0].title, "香港 3 天旅行");

        // Re-running with the same op_id does not create a duplicate.
        let retry = persist_candidates(&mut db, 0, 1, "personal", question, &cands);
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
