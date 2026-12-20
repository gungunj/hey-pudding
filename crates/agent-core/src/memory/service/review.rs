//! Local comparison suggestions never update a claim on their own.
use super::*;
use origin::normalize;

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

fn relation(a: &str, b: &str) -> Option<&'static str> {
    let left = strip_punct(a);
    let right = strip_punct(b);
    let wa = ascii_content_words(a);
    let wb = ascii_content_words(b);
    let shared = wa.intersection(&wb).count();
    let same = normalize(a) == normalize(b);
    let contained = left.chars().count().min(right.chars().count()) >= 4
        && (left.contains(&right) || right.contains(&left));
    let prefix = left
        .chars()
        .zip(right.chars())
        .take_while(|(a, b)| a == b)
        .count();
    let changed = has_negation(a) != has_negation(b) || digit_tokens(a) != digit_tokens(b);
    let without_modifiers = |text: &str| {
        text.chars()
            .filter(|c| !c.is_ascii_digit() && !matches!(c, '不' | '没' | '别' | '勿' | '非'))
            .collect::<String>()
    };
    let same_topic = (has_cjk(a)
        && has_cjk(b)
        && (prefix >= 4 || (changed && without_modifiers(&left) == without_modifiers(&right))))
        || (shared >= 2 && shared * 2 >= wa.len().max(wb.len()))
        || (changed && shared > 0 && (wa.is_subset(&wb) || wb.is_subset(&wa)));
    if same || (contained && !changed) {
        Some("duplicate")
    } else if same_topic || contained {
        Some("conflict")
    } else {
        None
    }
}

// Pending proposals (including MCP) can be compared with a confirmed item
// or an older proposal. Never create a cycle between two pending items.
pub(super) fn related(db: &Connection, s: &str, m: &V) -> R<Option<V>> {
    if m["semantic_key"] == "trip" {
        return Ok(None);
    }
    let mut stmt=db.prepare("SELECT id,body FROM memories
      WHERE scope_id=?1 AND status='active' AND id IS NOT ?2
        AND (confirmation='confirmed' OR (confirmation='pending' AND row_id < coalesce((SELECT row_id FROM memories WHERE id=?2),9223372036854775807)))
        AND semantic_key IS ?3 AND ((?3 IS NULL AND (kind='event')=(?4='event')) OR kind=?4)
        AND EXISTS(SELECT 1 FROM memory_evidence WHERE memory_id=memories.id)
      ORDER BY confirmation='confirmed' DESC,row_id DESC")?;
    let mut rows = stmt.query(params![
        s,
        m["id"].as_str(),
        m["semantic_key"].as_str(),
        string(m, "kind")?
    ])?;
    let body = string(m, "body")?;
    while let Some(row) = rows.next()? {
        let other: String = row.get(1)?;
        let Some(mut reason) = (if m["semantic_key"].is_string() {
            Some("conflict")
        } else {
            relation(&other, body)
        }) else {
            continue;
        };
        let old = query::record(db, s, &row.get::<_, String>(0)?)?;
        if old["status"] != "active" {
            continue;
        }
        if ["due_date", "start_date", "end_date", "zone"]
            .iter()
            .any(|k| m["event"][k] != old["event"][k])
        {
            reason = "conflict";
        }
        return Ok(Some(json!({"reason":reason,"memory":old})));
    }
    Ok(None)
}
