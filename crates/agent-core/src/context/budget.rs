use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Deserialize)]
pub struct Turn {
    pub question: String,
    pub answer: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Reference {
    Trip {
        start: String,
        end: String,
        zone: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    Memory {
        category: String,
        excerpt: String,
    },
    Wiki {
        title: String,
        excerpt: String,
        version: Option<u64>,
    },
}

pub struct Context {
    pub recent: Vec<Turn>,
    pub input: String,
}

pub fn build(
    history: Vec<Turn>,
    question: String,
    references: Vec<Reference>,
) -> Result<Context, &'static str> {
    if question.trim().is_empty() || question.len() > 16_000 {
        return Err("inputLimit");
    }
    let mut trip = false;
    let mut memories = Vec::new();
    let mut titles = Vec::new();
    let mut excerpt_bytes = 0;
    for source in &references {
        match source {
            Reference::Trip {
                start,
                end,
                zone,
                note,
            } if !trip
                && start.len() == 10
                && end.len() == 10
                && start <= end
                && !zone.is_empty()
                && zone.len() <= 128
                && note
                    .as_deref()
                    .is_none_or(|n| !n.trim().is_empty() && n.len() <= 480) =>
            {
                trip = true
            }
            Reference::Memory { category, excerpt }
                if matches!(category.as_str(), "decision" | "event" | "preference")
                    && memories.len() < 2
                    && !memories.contains(&(category, excerpt))
                    && !excerpt.trim().is_empty()
                    && excerpt.len() <= 1200 =>
            {
                memories.push((category, excerpt));
            }
            Reference::Wiki { title, excerpt, .. }
                if titles.len() < 2
                    && !titles.contains(&title)
                    && !title.trim().is_empty()
                    && title.len() <= 512
                    && !excerpt.trim().is_empty()
                    && excerpt_bytes + excerpt.len() <= 6000 =>
            {
                titles.push(title);
                excerpt_bytes += excerpt.len();
            }
            _ => return Err("referenceError"),
        }
    }
    // User material stays in a user message. Never interpolate it into the system role.
    let input = if references.is_empty() {
        question
    } else {
        json!({"question":question,"references":references}).to_string()
    };
    let mut budget = 24_000usize.checked_sub(input.len()).ok_or("inputLimit")?;
    let mut recent = vec![];
    for turn in history.into_iter().rev().take(6) {
        let size = turn.question.len() + turn.answer.len();
        if size > budget {
            break;
        }
        budget -= size;
        recent.push(turn);
    }
    recent.reverse();
    Ok(Context { recent, input })
}
