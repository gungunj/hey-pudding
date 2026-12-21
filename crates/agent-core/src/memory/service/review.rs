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

fn has_ascii_word(lower: &str, word: &str) -> bool {
    lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|token| token == word)
}

fn facet(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    const TRANSPORT_CJK: &[&str] = &[
        "自驾", "开车", "驾车", "高铁", "动车", "火车", "列车", "飞机", "航班", "大巴", "客车",
        "地铁", "公交", "打车", "网约车", "骑行", "步行",
    ];
    const TRANSPORT_EN: &[&str] = &[
        "drive", "driving", "car", "train", "rail", "flight", "fly", "plane", "bus", "subway",
        "metro", "taxi", "bike", "walk",
    ];
    if TRANSPORT_CJK.iter().any(|w| lower.contains(w))
        || TRANSPORT_EN.iter().any(|w| has_ascii_word(&lower, w))
    {
        return Some("transport");
    }
    const REPLY_CJK: &[&str] = &[
        "简洁", "简短", "精炼", "简明", "详细", "详尽", "长回复", "短回复",
    ];
    const REPLY_EN: &[&str] = &[
        "concise", "brief", "short", "detailed", "verbose", "thorough", "long",
    ];
    if REPLY_CJK.iter().any(|w| lower.contains(w))
        || REPLY_EN.iter().any(|w| has_ascii_word(&lower, w))
    {
        return Some("reply_style");
    }
    const LANG_CJK: &[&str] = &["中文", "英文", "英语", "日文", "日语"];
    const LANG_EN: &[&str] = &["chinese", "english", "japanese"];
    if LANG_CJK.iter().any(|w| lower.contains(w))
        || LANG_EN.iter().any(|w| has_ascii_word(&lower, w))
    {
        return Some("language");
    }
    const LODGING_CJK: &[&str] = &["酒店", "民宿", "青旅", "露营"];
    const LODGING_EN: &[&str] = &["hotel", "hostel", "airbnb", "homestay", "camping"];
    if LODGING_CJK.iter().any(|w| lower.contains(w))
        || LODGING_EN.iter().any(|w| has_ascii_word(&lower, w))
    {
        return Some("lodging");
    }
    None
}

fn strip_boilerplate(text: &str) -> String {
    let mut s = strip_punct(text);
    const PREFIXES: &[&str] = &[
        "个人偏好",
        "项目决策",
        "我个人",
        "我更喜欢",
        "我平时",
        "我通常",
        "我一般",
        "我喜欢",
        "我偏好",
        "我习惯",
        "我们决定",
        "preference",
        "decision",
        "iusually",
        "igenerally",
        "iprefer",
        "ilike",
        "偏好",
        "决策",
        "决定",
    ];
    for _ in 0..3 {
        let mut changed = false;
        for prefix in PREFIXES {
            if let Some(rest) = s.strip_prefix(prefix) {
                if !rest.is_empty() {
                    s = rest.to_owned();
                    changed = true;
                    break;
                }
            }
        }
        if !changed {
            break;
        }
    }
    s
}

pub(super) fn is_one_off_exception(text: &str) -> bool {
    let lower = text.to_lowercase();
    const ONE_OFF_CJK: &[&str] = &["这次", "这趟", "本次", "这周末", "临时", "仅这次", "只这一次"];
    const ONE_OFF_EN: &[&str] = &[
        "this time",
        "this trip",
        "this weekend",
        "just this once",
        "for this trip",
        "this once",
    ];
    const GENERAL_CJK: &[&str] = &[
        "以后都", "今后都", "从现在开始", "以后改", "通常", "平时", "一般都", "长期",
    ];
    const GENERAL_EN: &[&str] = &[
        "from now on",
        "in general",
        "usually",
        "normally",
        "always",
    ];
    let has_one_off = ONE_OFF_CJK.iter().any(|w| lower.contains(w))
        || ONE_OFF_EN.iter().any(|w| lower.contains(w));
    let has_general = GENERAL_CJK.iter().any(|w| lower.contains(w))
        || GENERAL_EN.iter().any(|w| lower.contains(w));
    has_one_off && !has_general
}

fn cjk_bigrams(text: &str) -> std::collections::HashSet<(char, char)> {
    let chars: Vec<char> = text
        .chars()
        .filter(|c| ('\u{3400}'..='\u{9FFF}').contains(c))
        .collect();
    chars.windows(2).map(|w| (w[0], w[1])).collect()
}

fn relation(a: &str, b: &str) -> Option<&'static str> {
    let left = strip_boilerplate(a);
    let right = strip_boilerplate(b);
    let wa = ascii_content_words(a);
    let wb = ascii_content_words(b);
    let shared = wa.intersection(&wb).count();
    let same = normalize(a) == normalize(b);
    if !same {
        if let (Some(fa), Some(fb)) = (facet(a), facet(b)) {
            if fa == fb {
                return Some("conflict");
            }
        }
    }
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
    let ba = cjk_bigrams(&left);
    let bb = cjk_bigrams(&right);
    let shared_cjk = ba.intersection(&bb).count();
    let same_topic = (has_cjk(a)
        && has_cjk(b)
        && (prefix >= 4
            || (shared_cjk >= 2 && shared_cjk * 2 >= ba.len().max(bb.len()))
            || (changed && without_modifiers(&left) == without_modifiers(&right))))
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
