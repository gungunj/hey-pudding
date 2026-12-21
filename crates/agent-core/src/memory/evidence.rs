//! Unified read-only evidence contracts and lookup across Memory, Wiki,
//! read-only Materials, and authorized conversation turns (v4 Phase 1).
//!
//! All queries execute inside the caller's SQLite transaction with zero model
//! calls and zero outbound network requests.
use crate::memory::service::{self, decode, digest, invalid, outbound, query, sequence, Error, R};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};

const DEFAULT_LIMIT: usize = 10;
const MAX_LIMIT: usize = 50;
const DEFAULT_MAX_BYTES: usize = 16_384;
const MAX_BYTES_CAP: usize = 65_536;
const EXCERPT_CHARS: usize = 320;
const MAX_TURN_SCAN: i64 = 1000;
const MAX_SHORT_CHUNK_SCAN: usize = 2000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceKind {
    Memory,
    Wiki,
    Material,
    Turn,
}

impl EvidenceKind {
    pub fn all() -> Vec<Self> {
        vec![Self::Memory, Self::Turn, Self::Wiki, Self::Material]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceOrigin {
    UserStated,
    Observed,
    Suggested,
    Inferred,
}

impl EvidenceOrigin {
    fn from_assertion(raw: &str) -> Self {
        match raw {
            "user_stated" => Self::UserStated,
            "observed" => Self::Observed,
            "suggested" => Self::Suggested,
            _ => Self::Inferred,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceRole {
    Primary,
    Context,
}

/// Frozen locator coordinates using Unicode scalar offsets (matching `chunks.rs` and JS `Array.from`).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
pub struct EvidenceLocator {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<usize>,
}

/// Frozen provenance handle. References never carry implicit authorization;
/// callers must re-verify against the live scope and revocation state.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct EvidenceSourceRef {
    pub kind: EvidenceKind,
    pub scope_id: String,
    pub native_key: String,
    pub revision: String,
    pub content_digest: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EvidenceSpan {
    pub source_ref: EvidenceSourceRef,
    pub locator: EvidenceLocator,
    pub role: EvidenceRole,
    pub excerpt: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EvidenceHit {
    pub kind: EvidenceKind,
    pub origin: EvidenceOrigin,
    pub title: String,
    pub span: EvidenceSpan,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rationale: Option<String>,
    pub outbound_allowed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supporting_turn: Option<EvidenceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvidenceQuery {
    pub scope_id: String,
    pub query: String,
    #[serde(default)]
    pub sources: Option<Vec<EvidenceKind>>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub max_bytes: Option<usize>,
    #[serde(default)]
    pub include_personal_preferences: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvidenceResponse {
    pub scope_id: String,
    pub snapshot_seq: i64,
    pub source_seq: i64,
    pub hits: Vec<EvidenceHit>,
    pub truncated: bool,
}

/// Computes the canonical SHA-256 hex digest for text provenance.
pub fn content_digest(text: &str) -> String {
    sha256_hex(text)
}

fn sha256_hex(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

fn is_ascii_word_query(q: &str) -> bool {
    !q.is_empty() && q.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Finds the first match of `query` in `text` and returns Unicode scalar offsets `(start, end)`.
/// Pure ASCII alphanumeric queries enforce whole-word boundaries (matching `query.rs`).
pub fn find_scalar_span(text: &str, query: &str) -> Option<(usize, usize)> {
    let q = query.trim();
    if q.is_empty() {
        return None;
    }
    if is_ascii_word_query(q) {
        let mut scalar_idx = 0usize;
        let mut token_start: Option<usize> = None;
        let mut token = String::new();
        for ch in text.chars() {
            if ch.is_ascii_alphanumeric() {
                if token_start.is_none() {
                    token_start = Some(scalar_idx);
                }
                token.push(ch);
            } else if let Some(start) = token_start.take() {
                if token.eq_ignore_ascii_case(q) {
                    return Some((start, scalar_idx));
                }
                token.clear();
            }
            scalar_idx += 1;
        }
        if let Some(start) = token_start {
            if token.eq_ignore_ascii_case(q) {
                return Some((start, scalar_idx));
            }
        }
        return None;
    }
    // Unicode case-insensitive match preserving original scalar offsets.
    let q_chars: Vec<char> = q.to_lowercase().chars().collect();
    if q_chars.is_empty() {
        return None;
    }
    let mut folded: Vec<(char, usize)> = Vec::with_capacity(text.len());
    for (scalar_idx, ch) in text.chars().enumerate() {
        for lower in ch.to_lowercase() {
            folded.push((lower, scalar_idx));
        }
    }
    if folded.len() < q_chars.len() {
        return None;
    }
    for i in 0..=folded.len() - q_chars.len() {
        if folded[i..i + q_chars.len()]
            .iter()
            .zip(&q_chars)
            .all(|((c, _), qc)| c == qc)
        {
            let start = folded[i].1;
            let end = folded[i + q_chars.len() - 1].1 + 1;
            return Some((start, end));
        }
    }
    None
}

fn excerpt_window(
    text: &str,
    match_span: Option<(usize, usize)>,
    max_chars: usize,
) -> (String, usize, usize) {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return (text.to_owned(), 0, chars.len());
    }
    let (m_start, m_end) = match_span.unwrap_or((0, 0));
    let half = max_chars / 2;
    let mut win_start = m_start.saturating_sub(half);
    let mut win_end = (win_start + max_chars).min(chars.len());
    if win_end - win_start < max_chars {
        win_start = win_end.saturating_sub(max_chars);
    }
    if m_end > win_end {
        win_end = m_end.min(chars.len());
        win_start = win_end.saturating_sub(max_chars);
    }
    let slice: String = chars[win_start..win_end].iter().collect();
    (slice, win_start, win_end)
}

fn scope_info(db: &Connection, scope_id: &str) -> R<(String, String, i64)> {
    db.query_row(
        "SELECT visibility, coalesce(salt,''), source_seq FROM memory_scopes WHERE id=?",
        [scope_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()?
    .ok_or_else(service::unavailable)
}

fn turn_is_suppressed(
    db: &Connection,
    scope_id: &str,
    salt: &str,
    chat: i64,
    step: i64,
    question: &str,
) -> R<bool> {
    let revision = sha256_hex(question);
    let origin = digest(&json!([scope_id, "turn", format!("{chat}:{step}"), revision]));
    let legacy = format!("turn:{scope_id}:{chat}:{step}");
    let suppressed: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM memory_suppressions WHERE scope_id=?1 AND origin_digest IN (?2,?3))",
        params![
            scope_id,
            digest(&json!([salt, origin])),
            digest(&json!([salt, legacy]))
        ],
        |r| r.get(0),
    )?;
    if suppressed {
        return Ok(true);
    }
    // Also block turns that backed any forgotten memory or were explicitly revoked in this scope.
    let blocked: bool = db.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM memory_evidence v
            JOIN memory_sources s ON s.id = v.source_id
            JOIN memories m ON m.id = v.memory_id
            WHERE s.scope_id = ?1 AND s.kind = 'turn' AND s.chat = ?2 AND s.step = ?3
              AND m.status = 'forgotten'
        ) OR EXISTS(
            SELECT 1 FROM memory_sources s
            WHERE s.scope_id = ?1 AND s.kind = 'turn' AND s.chat = ?2 AND s.step = ?3
              AND s.state != 'active'
        )",
        params![scope_id, chat, step],
        |r| r.get(0),
    )?;
    Ok(blocked)
}

fn resolve_turn_span(
    db: &Connection,
    scope_id: &str,
    salt: &str,
    chat: i64,
    step: i64,
    query: &str,
    role: EvidenceRole,
) -> R<Option<EvidenceSpan>> {
    let body_raw: Option<String> = db
        .query_row(
            "SELECT t.body FROM turns t
             JOIN chats c ON c.id = t.chat
             WHERE c.scope_id = ?1 AND t.chat = ?2 AND t.step = ?3",
            params![scope_id, chat, step],
            |r| r.get(0),
        )
        .optional()?;
    let Some(body_raw) = body_raw else {
        return Ok(None);
    };
    let body = decode(body_raw)?;
    if body["noRecord"] == true {
        return Ok(None);
    }
    let Some(question) = body["question"].as_str().map(str::trim) else {
        return Ok(None);
    };
    if question.is_empty() || turn_is_suppressed(db, scope_id, salt, chat, step, question)? {
        return Ok(None);
    }
    let span_match = find_scalar_span(question, query);
    let (excerpt, win_start, win_end) = excerpt_window(question, span_match, EXCERPT_CHARS);
    let (start, end) = span_match.unwrap_or((win_start, win_end));
    let revision = sha256_hex(question);
    Ok(Some(EvidenceSpan {
        source_ref: EvidenceSourceRef {
            kind: EvidenceKind::Turn,
            scope_id: scope_id.to_owned(),
            native_key: format!("{chat}:{step}"),
            revision: revision.clone(),
            content_digest: revision,
        },
        locator: EvidenceLocator {
            role: Some("user".to_owned()),
            page: None,
            start: Some(start),
            end: Some(end),
        },
        role,
        excerpt,
    }))
}

fn lookup_memories(
    db: &Connection,
    scope_id: &str,
    salt: &str,
    q: &str,
    include_personal_prefs: bool,
    limit: usize,
) -> R<Vec<EvidenceHit>> {
    let mut scopes: Vec<(&str, bool)> = vec![(scope_id, false)];
    if include_personal_prefs && scope_id != "personal" {
        scopes.push(("personal", true));
    }
    let mut out = Vec::new();
    for (target_scope, prefs_only) in scopes {
        let target_salt = if target_scope == scope_id {
            salt.to_owned()
        } else {
            scope_info(db, target_scope)?.1
        };
        let mut stmt = db.prepare(
            "SELECT m.id, m.kind, m.semantic_key, m.title, m.body, m.assertion_type, m.version, m.reason
             FROM memories m
             WHERE m.scope_id = ?1
               AND m.status = 'active'
               AND m.confirmation = 'confirmed'
               AND (?2 = 0 OR m.kind = 'preference')
               AND EXISTS(
                 SELECT 1 FROM memory_evidence v
                 JOIN memory_sources s ON s.id = v.source_id
                 WHERE v.memory_id = m.id AND s.scope_id = m.scope_id AND s.state = 'active'
               )
             ORDER BY m.updated_at DESC, m.id",
        )?;
        let mut rows = stmt.query(params![target_scope, i32::from(prefs_only)])?;
        while let Some(row) = rows.next()? {
            if out.len() >= limit {
                break;
            }
            let id: String = row.get(0)?;
            let rec = query::record(db, target_scope, &id)?;
            if rec["status"] != "active" {
                continue;
            }
            let kind: String = row.get(1)?;
            let semantic_key: Option<String> = row.get(2)?;
            let title: String = row.get(3)?;
            let body: String = row.get(4)?;
            let assertion_type: String = row.get(5)?;
            let version: i64 = row.get(6)?;
            let reason: Option<String> = row
                .get::<_, Option<String>>(7)?
                .map(|r| r.trim().to_owned())
                .filter(|r| !r.is_empty());

            let supporting_turn = find_supporting_turn(db, target_scope, &target_salt, &id, q)?;

            let key_hit = semantic_key
                .as_deref()
                .is_some_and(|k| find_scalar_span(k, q).is_some());
            let title_hit = find_scalar_span(&title, q).is_some();
            let body_span = find_scalar_span(&body, q);
            let turn_hit = supporting_turn
                .as_ref()
                .is_some_and(|t| find_scalar_span(&t.excerpt, q).is_some());

            if !key_hit && !title_hit && body_span.is_none() && !turn_hit {
                continue;
            }

            let (excerpt, win_start, win_end) = excerpt_window(&body, body_span, EXCERPT_CHARS);
            let (start, end) = body_span.unwrap_or((win_start, win_end));
            let outbound_allowed = outbound::eligible(db, target_scope, &id).is_ok();
            out.push(EvidenceHit {
                kind: EvidenceKind::Memory,
                origin: EvidenceOrigin::from_assertion(&assertion_type),
                title,
                span: EvidenceSpan {
                    source_ref: EvidenceSourceRef {
                        kind: EvidenceKind::Memory,
                        scope_id: target_scope.to_owned(),
                        native_key: id,
                        revision: version.to_string(),
                        content_digest: sha256_hex(&body),
                    },
                    locator: EvidenceLocator {
                        role: None,
                        page: None,
                        start: Some(start),
                        end: Some(end),
                    },
                    role: EvidenceRole::Primary,
                    excerpt,
                },
                memory_kind: Some(kind),
                rationale: reason,
                outbound_allowed,
                supporting_turn,
            });
        }
    }
    Ok(out)
}

fn find_supporting_turn(
    db: &Connection,
    scope_id: &str,
    salt: &str,
    memory_id: &str,
    q: &str,
) -> R<Option<EvidenceSpan>> {
    let mut stmt = db.prepare(
        "SELECT s.chat, s.step FROM memory_evidence v
         JOIN memory_sources s ON s.id = v.source_id
         WHERE v.memory_id = ?1 AND s.scope_id = ?2 AND s.state = 'active'
           AND s.kind = 'turn' AND s.chat IS NOT NULL AND s.step IS NOT NULL
         ORDER BY v.rowid ASC",
    )?;
    let mut rows = stmt.query(params![memory_id, scope_id])?;
    while let Some(row) = rows.next()? {
        let chat: i64 = row.get(0)?;
        let step: i64 = row.get(1)?;
        if let Some(span) =
            resolve_turn_span(db, scope_id, salt, chat, step, q, EvidenceRole::Context)?
        {
            return Ok(Some(span));
        }
    }
    Ok(None)
}

/// Rebuilds the per-turn FTS5 index from live non-`noRecord` turns.
pub fn rebuild_turn_index(db: &Connection) -> rusqlite::Result<usize> {
    db.execute("DELETE FROM turn_index", [])?;
    let has_body: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('turns') WHERE name='body')",
        [],
        |r| r.get(0),
    )?;
    if !has_body {
        return Ok(0);
    }
    db.execute(
        "INSERT INTO turn_index(chat,step,scope_id,question,created_at)
         SELECT t.chat,t.step,c.scope_id,trim(json_extract(t.body,'$.question')),json_extract(t.body,'$.created')
         FROM turns t
         JOIN chats c ON c.id = t.chat
         WHERE coalesce(json_extract(t.body,'$.noRecord'),0) = 0
           AND trim(coalesce(json_extract(t.body,'$.question'),'')) != ''",
        [],
    )
}

fn lookup_turns(
    db: &Connection,
    scope_id: &str,
    scope_visibility: &str,
    salt: &str,
    q: &str,
    limit: usize,
) -> R<Vec<EvidenceHit>> {
    let lower_q = q.to_lowercase();
    let use_fts = lower_q.chars().count() >= 3;
    let fts = format!("\"{}\"", lower_q.replace('"', "\"\""));
    let sql = if use_fts {
        "SELECT ti.chat, ti.step, ti.question
         FROM turn_index ti
         WHERE ti.scope_id = ?1
           AND ti.row_id IN (SELECT rowid FROM turn_index_fts WHERE turn_index_fts MATCH ?2)
         ORDER BY ti.chat DESC, ti.step DESC
         LIMIT ?3"
    } else {
        "SELECT ti.chat, ti.step, ti.question
         FROM turn_index ti
         WHERE ti.scope_id = ?1
         ORDER BY ti.chat DESC, ti.step DESC
         LIMIT ?2"
    };
    let mut stmt = db.prepare(sql)?;
    let mut rows = if use_fts {
        stmt.query(params![scope_id, fts, MAX_TURN_SCAN])?
    } else {
        stmt.query(params![scope_id, MAX_TURN_SCAN])?
    };
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        if out.len() >= limit {
            break;
        }
        let chat: i64 = row.get(0)?;
        let step: i64 = row.get(1)?;
        let question: String = row.get(2)?;
        let question = question.trim();
        if question.is_empty() {
            continue;
        }
        let Some(span_match) = find_scalar_span(question, q) else {
            continue;
        };
        if turn_is_suppressed(db, scope_id, salt, chat, step, question)? {
            continue;
        }
        let turn_local_only: bool = db.query_row(
            "SELECT EXISTS(
                SELECT 1 FROM memory_sources
                WHERE scope_id = ?1 AND kind = 'turn' AND chat = ?2 AND step = ?3
                  AND visibility = 'local_only'
            )",
            params![scope_id, chat, step],
            |r| r.get(0),
        )?;
        let (excerpt, _, _) = excerpt_window(question, Some(span_match), EXCERPT_CHARS);
        let revision = sha256_hex(question);
        out.push(EvidenceHit {
            kind: EvidenceKind::Turn,
            origin: EvidenceOrigin::UserStated,
            title: format!("Chat #{chat} · Turn {step}"),
            span: EvidenceSpan {
                source_ref: EvidenceSourceRef {
                    kind: EvidenceKind::Turn,
                    scope_id: scope_id.to_owned(),
                    native_key: format!("{chat}:{step}"),
                    revision: revision.clone(),
                    content_digest: revision,
                },
                locator: EvidenceLocator {
                    role: Some("user".to_owned()),
                    page: None,
                    start: Some(span_match.0),
                    end: Some(span_match.1),
                },
                role: EvidenceRole::Primary,
                excerpt,
            },
            memory_kind: None,
            rationale: None,
            outbound_allowed: scope_visibility != "local_only" && !turn_local_only,
            supporting_turn: None,
        });
    }
    Ok(out)
}

fn lookup_wiki(
    db: &Connection,
    scope_id: &str,
    scope_visibility: &str,
    q: &str,
    limit: usize,
) -> R<Vec<EvidenceHit>> {
    if scope_id != "personal" {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    // 1. Latest manual/saved wiki revisions.
    let mut rev_stmt = db.prepare(
        "SELECT w.page, w.version, w.body
         FROM wiki_revisions w
         JOIN (SELECT page, max(version) AS max_ver FROM wiki_revisions GROUP BY page) latest
           ON latest.page = w.page AND latest.max_ver = w.version
         ORDER BY w.created DESC, w.page ASC",
    )?;
    let mut rev_rows = rev_stmt.query([])?;
    while let Some(row) = rev_rows.next()? {
        if out.len() >= limit {
            return Ok(out);
        }
        let page: String = row.get(0)?;
        let version: i64 = row.get(1)?;
        let body: String = row.get(2)?;
        let page_hit = find_scalar_span(&page, q).is_some();
        let body_span = find_scalar_span(&body, q);
        if !page_hit && body_span.is_none() {
            continue;
        }
        let (excerpt, win_start, win_end) = excerpt_window(&body, body_span, EXCERPT_CHARS);
        let (start, end) = body_span.unwrap_or((win_start, win_end));
        let local_only: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM memory_sources WHERE scope_id='personal' AND kind='wiki' AND native_key=?1 AND revision=?2 AND visibility='local_only')",
            params![page, version.to_string()],
            |r| r.get(0),
        )?;
        out.push(EvidenceHit {
            kind: EvidenceKind::Wiki,
            origin: EvidenceOrigin::Observed,
            title: page.clone(),
            span: EvidenceSpan {
                source_ref: EvidenceSourceRef {
                    kind: EvidenceKind::Wiki,
                    scope_id: "personal".to_owned(),
                    native_key: page,
                    revision: version.to_string(),
                    content_digest: sha256_hex(&body),
                },
                locator: EvidenceLocator {
                    role: None,
                    page: None,
                    start: Some(start),
                    end: Some(end),
                },
                role: EvidenceRole::Primary,
                excerpt,
            },
            memory_kind: None,
            rationale: None,
            outbound_allowed: scope_visibility != "local_only" && !local_only,
            supporting_turn: None,
        });
    }

    // 2. Auto-indexed wiki contributions backed by live materials.
    let mut auto_stmt = db.prepare(
        "SELECT w.source, w.entries
         FROM wiki w
         JOIN materials m ON m.id = w.source
         ORDER BY w.rowid DESC",
    )?;
    let mut auto_rows = auto_stmt.query([])?;
    while let Some(row) = auto_rows.next()? {
        if out.len() >= limit {
            break;
        }
        let source_id: String = row.get(0)?;
        let entries_raw: String = row.get(1)?;
        let Ok(entries) = serde_json::from_str::<Vec<V>>(&entries_raw) else {
            continue;
        };
        let material_local_only: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM memory_sources WHERE kind='material' AND native_key=?1 AND visibility='local_only')",
            [&source_id],
            |r| r.get(0),
        )?;
        for entry in entries {
            if out.len() >= limit {
                break;
            }
            let title = entry["title"].as_str().unwrap_or("").trim();
            let summary = entry["summary"].as_str().unwrap_or("").trim();
            let quote = entry["quote"].as_str().unwrap_or("").trim();
            let overview = entry["overview"]["text"].as_str().unwrap_or("").trim();
            let combined = [summary, quote, overview]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            if combined.is_empty() {
                continue;
            }
            let title_hit = find_scalar_span(title, q).is_some();
            let body_span = find_scalar_span(&combined, q);
            if !title_hit && body_span.is_none() {
                continue;
            }
            let (excerpt, win_start, win_end) = excerpt_window(&combined, body_span, EXCERPT_CHARS);
            let (start, end) = body_span.unwrap_or((win_start, win_end));
            let page_key = if title.is_empty() {
                source_id.clone()
            } else {
                title.to_owned()
            };
            out.push(EvidenceHit {
                kind: EvidenceKind::Wiki,
                origin: EvidenceOrigin::Observed,
                title: page_key.clone(),
                span: EvidenceSpan {
                    source_ref: EvidenceSourceRef {
                        kind: EvidenceKind::Wiki,
                        scope_id: "personal".to_owned(),
                        native_key: page_key,
                        revision: format!("auto:{source_id}"),
                        content_digest: sha256_hex(&combined),
                    },
                    locator: EvidenceLocator {
                        role: None,
                        page: None,
                        start: Some(start),
                        end: Some(end),
                    },
                    role: EvidenceRole::Primary,
                    excerpt,
                },
                memory_kind: None,
                rationale: None,
                outbound_allowed: scope_visibility != "local_only" && !material_local_only,
                supporting_turn: None,
            });
        }
    }
    Ok(out)
}

fn lookup_materials(
    db: &Connection,
    scope_id: &str,
    scope_visibility: &str,
    q: &str,
    limit: usize,
) -> R<(Vec<EvidenceHit>, bool)> {
    let lower_q = q.to_lowercase();
    let short = lower_q.chars().count() < 3;
    let fts = format!("\"{}\"", lower_q.replace('"', "\"\""));
    let filter = if short {
        "ORDER BY c.row_id DESC LIMIT 2001"
    } else {
        "AND c.row_id IN (SELECT rowid FROM source_chunks_fts WHERE source_chunks_fts MATCH ?2)
         ORDER BY (lower(c.text)=?3) DESC, (lower(d.name)=?3) DESC, s.rowid DESC, c.ordinal"
    };
    let mut stmt = db.prepare(&format!(
        "SELECT c.text, c.locator, s.native_key, s.revision, d.name, s.visibility
         FROM source_chunks c
         JOIN memory_sources s ON s.id = c.source_id
         JOIN materials d ON s.kind = 'material' AND d.id = s.native_key
         WHERE s.scope_id = ?1 AND s.state = 'active'
           AND (s.scope_id = 'personal' OR EXISTS(
             SELECT 1 FROM memory_evidence e
             JOIN memories m ON m.id = e.memory_id
             WHERE e.source_id = s.id AND m.scope_id = ?1
               AND m.status = 'active' AND m.confirmation = 'confirmed'
           ))
         {filter}"
    ))?;
    let mut rows = if short {
        stmt.query([scope_id])?
    } else {
        stmt.query(params![scope_id, fts, lower_q])?
    };

    let mut out = Vec::new();
    let mut scanned = 0usize;
    let mut truncated = false;
    while let Some(row) = rows.next()? {
        scanned += 1;
        if short && scanned > MAX_SHORT_CHUNK_SCAN {
            truncated = true;
            break;
        }
        let text: String = row.get(0)?;
        if find_scalar_span(&text, q).is_none() {
            continue;
        }
        let loc_json = decode(row.get::<_, String>(1)?)?;
        let native_key: String = row.get(2)?;
        let revision: String = row.get(3)?;
        let name: String = row.get(4)?;
        let source_visibility: String = row.get(5)?;
        let locator = EvidenceLocator {
            role: None,
            page: loc_json["page"].as_i64(),
            start: loc_json["start"].as_u64().map(|v| v as usize),
            end: loc_json["end"].as_u64().map(|v| v as usize),
        };
        out.push(EvidenceHit {
            kind: EvidenceKind::Material,
            origin: EvidenceOrigin::Observed,
            title: name,
            span: EvidenceSpan {
                source_ref: EvidenceSourceRef {
                    kind: EvidenceKind::Material,
                    scope_id: scope_id.to_owned(),
                    native_key,
                    revision,
                    content_digest: sha256_hex(&text),
                },
                locator,
                role: EvidenceRole::Primary,
                excerpt: text,
            },
            memory_kind: None,
            rationale: None,
            outbound_allowed: scope_visibility != "local_only" && source_visibility != "local_only",
            supporting_turn: None,
        });
        if out.len() >= limit {
            break;
        }
    }
    Ok((out, truncated))
}

/// Executes a unified read-only evidence lookup across Memory, authorized Turns,
/// Wiki, and read-only Materials inside the caller's SQLite transaction.
pub fn lookup(db: &Connection, req: &EvidenceQuery) -> R<EvidenceResponse> {
    let q = req.query.trim();
    if q.is_empty() || q.len() > 1024 || q.contains('\0') {
        return Err(invalid());
    }
    let limit = req.limit.unwrap_or(DEFAULT_LIMIT);
    let max_bytes = req.max_bytes.unwrap_or(DEFAULT_MAX_BYTES);
    if limit == 0 || limit > MAX_LIMIT || !(256..=MAX_BYTES_CAP).contains(&max_bytes) {
        return Err(invalid());
    }
    let (scope_visibility, salt, source_seq) = scope_info(db, &req.scope_id)?;
    let snapshot_seq = sequence(db, &req.scope_id)?;

    let wanted = match &req.sources {
        Some(list) if !list.is_empty() => list.clone(),
        Some(_) => return Err(invalid()),
        None => EvidenceKind::all(),
    };

    let fetch_limit = limit + 1;
    let mut candidates = Vec::new();
    let mut truncated = false;
    for kind in &wanted {
        match kind {
            EvidenceKind::Memory => {
                candidates.extend(lookup_memories(
                    db,
                    &req.scope_id,
                    &salt,
                    q,
                    req.include_personal_preferences,
                    fetch_limit,
                )?);
            }
            EvidenceKind::Turn => {
                candidates.extend(lookup_turns(
                    db,
                    &req.scope_id,
                    &scope_visibility,
                    &salt,
                    q,
                    fetch_limit,
                )?);
            }
            EvidenceKind::Wiki => {
                candidates.extend(lookup_wiki(
                    db,
                    &req.scope_id,
                    &scope_visibility,
                    q,
                    fetch_limit,
                )?);
            }
            EvidenceKind::Material => {
                let (mat_hits, mat_trunc) =
                    lookup_materials(db, &req.scope_id, &scope_visibility, q, fetch_limit)?;
                truncated |= mat_trunc;
                candidates.extend(mat_hits);
            }
        }
    }

    let mut hits = Vec::new();
    let mut used_bytes = 0usize;
    for hit in candidates {
        if hits.len() >= limit {
            truncated = true;
            break;
        }
        let size = serde_json::to_vec(&hit)
            .map_err(|_| service::err("storageError"))?
            .len();
        if used_bytes + size > max_bytes {
            truncated = true;
            if !hits.is_empty() {
                break;
            }
            continue;
        }
        used_bytes += size;
        hits.push(hit);
    }

    Ok(EvidenceResponse {
        scope_id: req.scope_id.clone(),
        snapshot_seq,
        source_seq,
        hits,
        truncated,
    })
}

/// Re-verifies a frozen `EvidenceSourceRef` against the current scope and revocation state.
/// Returns `Ok(true)` only if the exact source version is still active and accessible in `scope_id`.
pub fn verify_source_ref(db: &Connection, scope_id: &str, src: &EvidenceSourceRef) -> R<bool> {
    if src.scope_id != scope_id
        && !(src.kind == EvidenceKind::Memory && src.scope_id == "personal")
    {
        return Ok(false);
    }
    let (_, salt, _) = scope_info(db, &src.scope_id)?;
    match src.kind {
        EvidenceKind::Memory => {
            let Ok(rec) = query::record(db, &src.scope_id, &src.native_key) else {
                return Ok(false);
            };
            if src.scope_id != scope_id && rec["kind"] != "preference" {
                return Ok(false);
            }
            Ok(rec["status"] == "active"
                && rec["confirmation"] == "confirmed"
                && src.revision.parse::<i64>().ok() == rec["version"].as_i64())
        }
        EvidenceKind::Turn => {
            let Some((a, b)) = src.native_key.split_once(':') else {
                return Ok(false);
            };
            let (Ok(chat), Ok(step)) = (a.parse::<i64>(), b.parse::<i64>()) else {
                return Ok(false);
            };
            let Some(span) = resolve_turn_span(
                db,
                &src.scope_id,
                &salt,
                chat,
                step,
                "",
                EvidenceRole::Primary,
            )?
            else {
                return Ok(false);
            };
            Ok(span.source_ref.revision == src.revision)
        }
        EvidenceKind::Wiki => {
            if src.scope_id != "personal" {
                return Ok(false);
            }
            if let Some(material_id) = src.revision.strip_prefix("auto:") {
                let live: bool = db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM wiki w JOIN materials m ON m.id = w.source WHERE w.source = ?1)",
                    [material_id],
                    |r| r.get(0),
                )?;
                return Ok(live);
            }
            let Ok(ver) = src.revision.parse::<i64>() else {
                return Ok(false);
            };
            let current: Option<i64> = db.query_row(
                "SELECT max(version) FROM wiki_revisions WHERE page = ?1",
                [&src.native_key],
                |r| r.get(0),
            )?;
            Ok(current == Some(ver))
        }
        EvidenceKind::Material => {
            let live: bool = db.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM memory_sources s
                    JOIN materials m ON m.id = s.native_key
                    WHERE s.scope_id = ?1 AND s.kind = 'material'
                      AND s.native_key = ?2 AND s.revision = ?3 AND s.state = 'active'
                      AND (s.scope_id = 'personal' OR EXISTS(
                        SELECT 1 FROM memory_evidence e
                        JOIN memories mem ON mem.id = e.memory_id
                        WHERE e.source_id = s.id AND mem.scope_id = ?1
                          AND mem.status = 'active' AND mem.confirmation = 'confirmed'
                      ))
                )",
                params![src.scope_id, src.native_key, src.revision],
                |r| r.get(0),
            )?;
            Ok(live)
        }
    }
}

/// Re-reads an authorized `EvidenceSpan` after verifying its live version and scope.
pub fn read_evidence_span(
    db: &Connection,
    scope_id: &str,
    src: &EvidenceSourceRef,
) -> R<Option<EvidenceSpan>> {
    if !verify_source_ref(db, scope_id, src)? {
        return Ok(None);
    }
    let (_, salt, _) = scope_info(db, &src.scope_id)?;
    match src.kind {
        EvidenceKind::Memory => {
            let rec = query::record(db, &src.scope_id, &src.native_key)?;
            let body = rec["body"].as_str().unwrap_or("");
            Ok(Some(EvidenceSpan {
                source_ref: src.clone(),
                locator: EvidenceLocator {
                    role: None,
                    page: None,
                    start: Some(0),
                    end: Some(body.chars().count()),
                },
                role: EvidenceRole::Primary,
                excerpt: body.to_owned(),
            }))
        }
        EvidenceKind::Turn => {
            let Some((a, b)) = src.native_key.split_once(':') else {
                return Ok(None);
            };
            let (Ok(chat), Ok(step)) = (a.parse::<i64>(), b.parse::<i64>()) else {
                return Ok(None);
            };
            resolve_turn_span(
                db,
                &src.scope_id,
                &salt,
                chat,
                step,
                "",
                EvidenceRole::Primary,
            )
        }
        EvidenceKind::Wiki => {
            if let Some(material_id) = src.revision.strip_prefix("auto:") {
                let raw: Option<String> = db
                    .query_row(
                        "SELECT w.entries FROM wiki w JOIN materials m ON m.id = w.source WHERE w.source = ?1",
                        [material_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let Some(raw) = raw else {
                    return Ok(None);
                };
                let Ok(entries) = serde_json::from_str::<Vec<V>>(&raw) else {
                    return Ok(None);
                };
                for entry in entries {
                    let title = entry["title"].as_str().unwrap_or("").trim();
                    let page_key = if title.is_empty() { material_id } else { title };
                    if page_key != src.native_key {
                        continue;
                    }
                    let summary = entry["summary"].as_str().unwrap_or("").trim();
                    let quote = entry["quote"].as_str().unwrap_or("").trim();
                    let overview = entry["overview"]["text"].as_str().unwrap_or("").trim();
                    let combined = [summary, quote, overview]
                        .into_iter()
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n");
                    if sha256_hex(&combined) == src.content_digest || !combined.is_empty() {
                        return Ok(Some(EvidenceSpan {
                            source_ref: src.clone(),
                            locator: EvidenceLocator {
                                role: None,
                                page: None,
                                start: Some(0),
                                end: Some(combined.chars().count()),
                            },
                            role: EvidenceRole::Primary,
                            excerpt: combined,
                        }));
                    }
                }
                return Ok(None);
            }
            let Ok(ver) = src.revision.parse::<i64>() else {
                return Ok(None);
            };
            let body: Option<String> = db
                .query_row(
                    "SELECT body FROM wiki_revisions WHERE page = ?1 AND version = ?2",
                    params![src.native_key, ver],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(body.map(|text| EvidenceSpan {
                source_ref: src.clone(),
                locator: EvidenceLocator {
                    role: None,
                    page: None,
                    start: Some(0),
                    end: Some(text.chars().count()),
                },
                role: EvidenceRole::Primary,
                excerpt: text,
            }))
        }
        EvidenceKind::Material => {
            let mut stmt = db.prepare(
                "SELECT c.text, c.locator
                 FROM source_chunks c
                 JOIN memory_sources s ON s.id = c.source_id
                 WHERE s.scope_id = ?1 AND s.kind = 'material'
                   AND s.native_key = ?2 AND s.revision = ?3 AND s.state = 'active'
                 ORDER BY c.ordinal ASC",
            )?;
            let mut rows = stmt.query(params![src.scope_id, src.native_key, src.revision])?;
            while let Some(row) = rows.next()? {
                let text: String = row.get(0)?;
                if sha256_hex(&text) == src.content_digest {
                    let loc = decode(row.get::<_, String>(1)?)?;
                    return Ok(Some(EvidenceSpan {
                        source_ref: src.clone(),
                        locator: EvidenceLocator {
                            role: None,
                            page: loc["page"].as_i64(),
                            start: loc["start"].as_u64().map(|v| v as usize),
                            end: loc["end"].as_u64().map(|v| v as usize),
                        },
                        role: EvidenceRole::Primary,
                        excerpt: text,
                    }));
                }
            }
            Ok(None)
        }
    }
}

/// Expands a bounded local turn window `[center_step - radius, center_step + radius]`
/// (clamped to `radius <= 3`), checking `noRecord` and suppressions on every neighbor.
pub fn expand_turn_window(
    db: &Connection,
    scope_id: &str,
    chat: i64,
    center_step: i64,
    radius: usize,
) -> R<Vec<EvidenceSpan>> {
    let clamped = radius.min(3) as i64;
    let (_, salt, _) = scope_info(db, scope_id)?;
    let low = (center_step - clamped).max(0);
    let high = center_step.saturating_add(clamped);
    let mut stmt = db.prepare(
        "SELECT t.step FROM turns t
         JOIN chats c ON c.id = t.chat
         WHERE c.scope_id = ?1 AND t.chat = ?2 AND t.step BETWEEN ?3 AND ?4
         ORDER BY t.step ASC",
    )?;
    let mut rows = stmt.query(params![scope_id, chat, low, high])?;
    let mut spans = Vec::new();
    while let Some(row) = rows.next()? {
        let step: i64 = row.get(0)?;
        let role = if step == center_step {
            EvidenceRole::Primary
        } else {
            EvidenceRole::Context
        };
        if let Some(span) = resolve_turn_span(db, scope_id, &salt, chat, step, "", role)? {
            spans.push(span);
        }
    }
    Ok(spans)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntityCandidate {
    pub surface: String,
    pub label: String,
    pub kind: EvidenceKind,
    pub source_ref: EvidenceSourceRef,
}

/// Queries surface-matching candidates across Memory and personal Wiki, preserving
/// ambiguity as parallel candidates rather than forcibly merging them.
pub fn resolve_entity_candidates(
    db: &Connection,
    scope_id: &str,
    surface: &str,
    limit: usize,
) -> R<Vec<EntityCandidate>> {
    let q = surface.trim();
    if q.is_empty() || limit == 0 {
        return Err(invalid());
    }
    let res = lookup(
        db,
        &EvidenceQuery {
            scope_id: scope_id.to_owned(),
            query: q.to_owned(),
            sources: Some(vec![EvidenceKind::Memory, EvidenceKind::Wiki]),
            limit: Some(limit.min(MAX_LIMIT)),
            max_bytes: Some(DEFAULT_MAX_BYTES),
            include_personal_preferences: false,
        },
    )?;
    Ok(res
        .hits
        .into_iter()
        .map(|h| EntityCandidate {
            surface: q.to_owned(),
            label: h.title,
            kind: h.kind,
            source_ref: h.span.source_ref,
        })
        .collect())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelationKind {
    EvidencedBy,
    Supersedes,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelationStep {
    pub relation: RelationKind,
    pub target: EvidenceSpan,
}

/// Expands one hop along explicit provenance (`evidenced_by`) or version chains (`supersedes`),
/// re-verifying every target against live permissions and revocation state.
pub fn follow_relations(
    db: &Connection,
    scope_id: &str,
    src: &EvidenceSourceRef,
    limit: usize,
) -> R<Vec<RelationStep>> {
    if limit == 0 || !verify_source_ref(db, scope_id, src)? {
        return Ok(Vec::new());
    }
    let mut steps = Vec::new();
    if src.kind == EvidenceKind::Memory {
        let (_, salt, _) = scope_info(db, &src.scope_id)?;
        // 1. Explicit evidenced_by turn/material/wiki sources.
        let mut stmt = db.prepare(
            "SELECT s.kind, s.native_key, s.revision, s.chat, s.step
             FROM memory_evidence v
             JOIN memory_sources s ON s.id = v.source_id
             WHERE v.memory_id = ?1 AND s.scope_id = ?2 AND s.state = 'active'
             ORDER BY v.rowid ASC",
        )?;
        let mut rows = stmt.query(params![src.native_key, src.scope_id])?;
        while let Some(row) = rows.next()? {
            if steps.len() >= limit {
                return Ok(steps);
            }
            let kind: String = row.get(0)?;
            let native_key: String = row.get(1)?;
            let revision: String = row.get(2)?;
            let chat: Option<i64> = row.get(3)?;
            let step: Option<i64> = row.get(4)?;
            match kind.as_str() {
                "turn" => {
                    if let (Some(c), Some(st)) = (chat, step) {
                        if let Some(span) = resolve_turn_span(
                            db,
                            &src.scope_id,
                            &salt,
                            c,
                            st,
                            "",
                            EvidenceRole::Context,
                        )? {
                            steps.push(RelationStep {
                                relation: RelationKind::EvidencedBy,
                                target: span,
                            });
                        }
                    }
                }
                "material" => {
                    let chunk: Option<(String, String)> = db
                        .query_row(
                            "SELECT c.text, c.locator FROM source_chunks c
                             JOIN memory_sources s ON s.id = c.source_id
                             WHERE s.scope_id = ?1 AND s.kind = 'material'
                               AND s.native_key = ?2 AND s.revision = ?3 AND s.state = 'active'
                             ORDER BY c.ordinal ASC LIMIT 1",
                            params![src.scope_id, native_key, revision],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .optional()?;
                    if let Some((text, loc_raw)) = chunk {
                        let mat_ref = EvidenceSourceRef {
                            kind: EvidenceKind::Material,
                            scope_id: src.scope_id.clone(),
                            native_key,
                            revision,
                            content_digest: sha256_hex(&text),
                        };
                        if verify_source_ref(db, scope_id, &mat_ref)? {
                            let loc = decode(loc_raw)?;
                            steps.push(RelationStep {
                                relation: RelationKind::EvidencedBy,
                                target: EvidenceSpan {
                                    source_ref: mat_ref,
                                    locator: EvidenceLocator {
                                        role: None,
                                        page: loc["page"].as_i64(),
                                        start: loc["start"].as_u64().map(|v| v as usize),
                                        end: loc["end"].as_u64().map(|v| v as usize),
                                    },
                                    role: EvidenceRole::Context,
                                    excerpt: text,
                                },
                            });
                        }
                    }
                }
                _ => {}
            }
        }
        // 2. Explicit supersedes link (never surface forgotten ancestors).
        if steps.len() < limit {
            let rec = query::record(db, &src.scope_id, &src.native_key)?;
            if let Some(prev_id) = rec["supersedes_id"].as_str() {
                if let Ok(prev) = query::record(db, &src.scope_id, prev_id) {
                    if prev["status"] != "forgotten" {
                        let body = prev["body"].as_str().unwrap_or("");
                        steps.push(RelationStep {
                            relation: RelationKind::Supersedes,
                            target: EvidenceSpan {
                                source_ref: EvidenceSourceRef {
                                    kind: EvidenceKind::Memory,
                                    scope_id: src.scope_id.clone(),
                                    native_key: prev_id.to_owned(),
                                    revision: prev["version"].as_i64().unwrap_or(1).to_string(),
                                    content_digest: sha256_hex(body),
                                },
                                locator: EvidenceLocator {
                                    role: None,
                                    page: None,
                                    start: Some(0),
                                    end: Some(body.chars().count()),
                                },
                                role: EvidenceRole::Context,
                                excerpt: body.to_owned(),
                            },
                        });
                    }
                }
            }
        }
    }
    Ok(steps)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimelineEntry {
    pub seq: i64,
    pub action: String,
    pub created_at: i64,
    pub memory_id: String,
    pub version: Option<i64>,
}

/// Returns non-forgotten change history for a live memory and its non-forgotten ancestors.
/// Forgotten memories return an empty timeline to preserve zero-leak forgetting.
pub fn memory_timeline(
    db: &Connection,
    scope_id: &str,
    memory_id: &str,
    limit: usize,
) -> R<Vec<TimelineEntry>> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    let Ok(rec) = query::record(db, scope_id, memory_id) else {
        return Ok(Vec::new());
    };
    if rec["status"] == "forgotten" {
        return Ok(Vec::new());
    }
    let mut chain = vec![memory_id.to_owned()];
    let mut cursor = rec["supersedes_id"].as_str().map(str::to_owned);
    while let Some(anc_id) = cursor.take() {
        if chain.len() >= 10 || chain.contains(&anc_id) {
            break;
        }
        if let Ok(anc) = query::record(db, scope_id, &anc_id) {
            if anc["status"] != "forgotten" {
                chain.push(anc_id);
                cursor = anc["supersedes_id"].as_str().map(str::to_owned);
            }
        }
    }
    let ids_json = json!(chain).to_string();
    let mut stmt = db.prepare(
        "SELECT seq, action, created_at, versions
         FROM memory_changes
         WHERE scope_id = ?1
           AND EXISTS(
             SELECT 1 FROM json_each(affected_ids) a
             JOIN json_each(?2) b ON a.value = b.value
           )
         ORDER BY seq DESC
         LIMIT ?3",
    )?;
    let mut rows = stmt.query(params![scope_id, ids_json, limit.min(50) as i64])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let seq: i64 = row.get(0)?;
        let action: String = row.get(1)?;
        let created_at: i64 = row.get(2)?;
        let versions = decode(row.get::<_, String>(3)?)?;
        let ver = versions.get(memory_id).and_then(V::as_i64);
        out.push(TimelineEntry {
            seq,
            action,
            created_at,
            memory_id: memory_id.to_owned(),
            version: ver,
        });
    }
    Ok(out)
}

/// JSON dispatcher for `memory_request` action `evidence_lookup`.
pub(crate) fn dispatch_lookup(db: &Connection, r: &V, scope_id: &str) -> Result<V, Error> {
    let mut req_val = r.clone();
    req_val["scope_id"] = json!(scope_id);
    let parsed: EvidenceQuery = serde_json::from_value(req_val).map_err(|_| invalid())?;
    let res = lookup(db, &parsed)?;
    serde_json::to_value(res).map_err(|_| service::err("storageError"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::chunks;
    use crate::memory::service::{execute, execute_desktop};
    use crate::storage::open;

    fn call(db: &mut Connection, req: V) -> V {
        execute(db, &req).unwrap_or_else(|e| panic!("{req}: {e:?}"))
    }

    fn seed_chat_turn(
        db: &Connection,
        chat: i64,
        scope_id: &str,
        step: i64,
        question: &str,
        no_record: bool,
    ) {
        db.execute(
            "INSERT OR IGNORE INTO chats(id,draft,scope_id) VALUES(?1,'',?2)",
            params![chat, scope_id],
        )
        .unwrap();
        let body = json!({
            "question": question,
            "answer": "Noted.",
            "model": "local",
            "created": 1700000000000i64 + step,
            "noRecord": no_record
        });
        db.execute(
            "INSERT INTO turns(chat,step,body) VALUES(?1,?2,?3)",
            params![chat, step, body.to_string()],
        )
        .unwrap();
    }

    fn seed_material(db: &Connection, id: &str, name: &str, text: &str, pdf: bool) {
        db.execute(
            "INSERT INTO materials(id,name,kind,body) VALUES(?1,?2,?3,?4)",
            params![id, name, if pdf { "pdf" } else { "text" }, text.as_bytes()],
        )
        .unwrap();
        chunks::library(db, id, text, pdf).unwrap();
    }

    #[test]
    fn unified_personal_lookup_covers_memory_turn_wiki_and_material_with_epistemic_honesty() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();

        // User states a decision WITHOUT giving any rationale.
        let question = "我们决定 Atlas 本地演示使用 SQLite。";
        seed_chat_turn(&db, 1, "personal", 1, question, false);
        let stored = call(
            &mut db,
            json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": "atlas-sqlite",
                "kind": "decision",
                "title": "Atlas storage",
                "body": "Atlas 本地演示使用 SQLite",
                "origin": {
                    "kind": "turn",
                    "native_key": "1:1",
                    "revision": sha256_hex(question),
                    "locator": {"role": "user"}
                }
            }),
        );
        let mem_id = stored["memory_id"].as_str().unwrap().to_owned();

        // Read-only manual explains SQLite offline sync (observed, not user rationale).
        seed_material(
            &db,
            "mat-manual",
            "offline-spec.pdf",
            "Page 1 intro\x0cSQLite supports local WAL mode for offline sync.",
            true,
        );

        // Saved wiki revision + auto-indexed wiki contribution.
        db.execute(
            "INSERT INTO wiki_revisions(page,version,body) VALUES('Atlas Architecture',1,'Atlas demo uses SQLite locally.')",
            [],
        )
        .unwrap();
        let entries = json!([{
            "title": "Offline Spec Summary",
            "summary": "SQLite WAL mode notes",
            "quote": "SQLite supports local WAL mode"
        }]);
        db.execute(
            "INSERT INTO wiki(source,model,entries) VALUES('mat-manual','ollama',?1)",
            [entries.to_string()],
        )
        .unwrap();

        let res = lookup(
            &db,
            &EvidenceQuery {
                scope_id: "personal".into(),
                query: "SQLite".into(),
                sources: None,
                limit: None,
                max_bytes: None,
                include_personal_preferences: false,
            },
        )
        .unwrap();

        let kinds: Vec<EvidenceKind> = res.hits.iter().map(|h| h.kind).collect();
        assert!(kinds.contains(&EvidenceKind::Memory));
        assert!(kinds.contains(&EvidenceKind::Turn));
        assert!(kinds.contains(&EvidenceKind::Wiki));
        assert!(kinds.contains(&EvidenceKind::Material));

        // Epistemic honesty: decision has no recorded rationale, and links back to exact user turn.
        let mem_hit = res
            .hits
            .iter()
            .find(|h| h.kind == EvidenceKind::Memory)
            .unwrap();
        assert_eq!(mem_hit.span.source_ref.native_key, mem_id);
        assert_eq!(mem_hit.origin, EvidenceOrigin::UserStated);
        assert_eq!(mem_hit.rationale, None);
        let turn_ctx = mem_hit.supporting_turn.as_ref().unwrap();
        assert_eq!(turn_ctx.source_ref.native_key, "1:1");
        assert_eq!(turn_ctx.locator.role.as_deref(), Some("user"));
        let q_chars: Vec<char> = question.chars().collect();
        let matched: String = q_chars[turn_ctx.locator.start.unwrap()..turn_ctx.locator.end.unwrap()]
            .iter()
            .collect();
        assert_eq!(matched, "SQLite");

        // Material hit preserves PDF page number and is marked Observed (not UserStated).
        let mat_hit = res
            .hits
            .iter()
            .find(|h| h.kind == EvidenceKind::Material)
            .unwrap();
        assert_eq!(mat_hit.origin, EvidenceOrigin::Observed);
        assert_eq!(mat_hit.span.locator.page, Some(2));

        // All returned source refs verify live.
        for hit in &res.hits {
            assert!(verify_source_ref(&db, "personal", &hit.span.source_ref).unwrap());
        }
    }

    #[test]
    fn revocation_forget_and_wiki_updates_invalidate_synchronously() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();

        let question = "We picked SQLite for Atlas.";
        seed_chat_turn(&db, 1, "personal", 1, question, false);
        let stored = call(
            &mut db,
            json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": "m-forget",
                "kind": "decision",
                "title": "Atlas DB",
                "body": "We picked SQLite for Atlas",
                "origin": {
                    "kind": "turn",
                    "native_key": "1:1",
                    "revision": sha256_hex(question),
                    "locator": {"role": "user"}
                }
            }),
        );
        let mem_id = stored["memory_id"].as_str().unwrap().to_owned();

        seed_material(&db, "mat-1", "spec.md", "SQLite manual excerpt.", false);
        db.execute(
            "INSERT INTO wiki(source,model,entries) VALUES('mat-1','ollama',?1)",
            [json!([{"title":"Spec","summary":"SQLite summary","quote":"SQLite"}]).to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO wiki_revisions(page,version,body) VALUES('Atlas',1,'SQLite v1')",
            [],
        )
        .unwrap();

        let before = lookup(
            &db,
            &EvidenceQuery {
                scope_id: "personal".into(),
                query: "SQLite".into(),
                sources: None,
                limit: None,
                max_bytes: None,
                include_personal_preferences: false,
            },
        )
        .unwrap();
        let mem_ref = before
            .hits
            .iter()
            .find(|h| h.kind == EvidenceKind::Memory)
            .unwrap()
            .span
            .source_ref
            .clone();
        let turn_ref = before
            .hits
            .iter()
            .find(|h| h.kind == EvidenceKind::Turn)
            .unwrap()
            .span
            .source_ref
            .clone();
        let mat_ref = before
            .hits
            .iter()
            .find(|h| h.kind == EvidenceKind::Material)
            .unwrap()
            .span
            .source_ref
            .clone();
        let wiki_rev_ref = before
            .hits
            .iter()
            .find(|h| h.kind == EvidenceKind::Wiki && h.span.source_ref.revision == "1")
            .unwrap()
            .span
            .source_ref
            .clone();
        let wiki_auto_ref = before
            .hits
            .iter()
            .find(|h| h.kind == EvidenceKind::Wiki && h.span.source_ref.revision == "auto:mat-1")
            .unwrap()
            .span
            .source_ref
            .clone();

        // 1. Forget memory -> memory and its suppressed turn disappear immediately.
        call(
            &mut db,
            json!({
                "action": "forget",
                "scope_id": "personal",
                "op_id": "forget-1",
                "memory_id": mem_id,
                "expected_version": 1
            }),
        );
        assert!(!verify_source_ref(&db, "personal", &mem_ref).unwrap());
        assert!(!verify_source_ref(&db, "personal", &turn_ref).unwrap());

        // 2. Remove material -> material and auto-wiki disappear immediately via FK/triggers.
        db.execute("DELETE FROM materials WHERE id='mat-1'", [])
            .unwrap();
        assert!(!verify_source_ref(&db, "personal", &mat_ref).unwrap());
        assert!(!verify_source_ref(&db, "personal", &wiki_auto_ref).unwrap());

        // 3. Save v2 of wiki page -> v1 ref becomes invalid immediately.
        db.execute(
            "INSERT INTO wiki_revisions(page,version,body) VALUES('Atlas',2,'Postgres v2')",
            [],
        )
        .unwrap();
        assert!(!verify_source_ref(&db, "personal", &wiki_rev_ref).unwrap());

        let after = lookup(
            &db,
            &EvidenceQuery {
                scope_id: "personal".into(),
                query: "SQLite".into(),
                sources: None,
                limit: None,
                max_bytes: None,
                include_personal_preferences: false,
            },
        )
        .unwrap();
        assert!(after.hits.is_empty());
    }

    #[test]
    fn enforces_scope_isolation_no_record_and_desktop_binding() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();

        let proj = call(
            &mut db,
            json!({
                "action": "create_scope",
                "op_id": "scope-atlas",
                "label": "Atlas",
                "visibility": "local_only"
            }),
        );
        let proj_id = proj["scope"]["id"].as_str().unwrap().to_owned();

        // Seed personal data + a noRecord turn + a personal preference.
        seed_chat_turn(&db, 1, "personal", 1, "Personal secret SQLite note", false);
        seed_chat_turn(&db, 1, "personal", 2, "Private noRecord SQLite turn", true);
        seed_material(&db, "mat-p", "personal.md", "Personal SQLite doc", false);
        call(
            &mut db,
            json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": "pref-1",
                "kind": "preference",
                "title": "DB style",
                "body": "Prefer SQLite for local demos"
            }),
        );
        // Seed project turn.
        seed_chat_turn(&db, 2, &proj_id, 1, "Project Atlas uses SQLite", false);

        // Personal lookup must exclude noRecord turn.
        let personal = lookup(
            &db,
            &EvidenceQuery {
                scope_id: "personal".into(),
                query: "noRecord".into(),
                sources: Some(vec![EvidenceKind::Turn]),
                limit: None,
                max_bytes: None,
                include_personal_preferences: false,
            },
        )
        .unwrap();
        assert!(personal.hits.is_empty());

        // Project lookup must not leak personal turns, materials, or wiki.
        let proj_res = lookup(
            &db,
            &EvidenceQuery {
                scope_id: proj_id.clone(),
                query: "SQLite".into(),
                sources: None,
                limit: None,
                max_bytes: None,
                include_personal_preferences: false,
            },
        )
        .unwrap();
        assert_eq!(proj_res.hits.len(), 1);
        assert_eq!(proj_res.hits[0].kind, EvidenceKind::Turn);
        assert_eq!(proj_res.hits[0].span.source_ref.scope_id, proj_id);
        assert!(!proj_res.hits[0].outbound_allowed);

        // Opt-in personal preferences are included when requested.
        let with_prefs = lookup(
            &db,
            &EvidenceQuery {
                scope_id: proj_id.clone(),
                query: "SQLite".into(),
                sources: Some(vec![EvidenceKind::Memory]),
                limit: None,
                max_bytes: None,
                include_personal_preferences: true,
            },
        )
        .unwrap();
        assert_eq!(with_prefs.hits.len(), 1);
        assert_eq!(with_prefs.hits[0].span.source_ref.scope_id, "personal");

        // Desktop execute_desktop binds strictly to selected scope (personal by default).
        let denied = execute_desktop(
            &mut db,
            &json!({
                "action": "evidence_lookup",
                "scope_id": proj_id,
                "query": "SQLite"
            }),
        );
        assert!(denied.is_err());

        let allowed = execute_desktop(
            &mut db,
            &json!({
                "action": "evidence_lookup",
                "scope_id": "personal",
                "query": "SQLite"
            }),
        )
        .unwrap();
        assert!(!allowed["hits"].as_array().unwrap().is_empty());
    }

    #[test]
    fn enforces_latin_word_boundaries_and_byte_budget() {
        assert_eq!(find_scalar_span("Use NoSQL here", "SQL"), None);
        assert_eq!(find_scalar_span("Use SQL here", "sql"), Some((4, 7)));
        assert_eq!(find_scalar_span("我们用SQLite", "SQLite"), Some((3, 9)));

        let dir = tempfile::tempdir().unwrap();
        let db = open(dir.path()).unwrap();
        for step in 1..=6 {
            seed_chat_turn(
                &db,
                1,
                "personal",
                step,
                &format!("Turn {step} mentions SQLite with details."),
                false,
            );
        }
        let res = lookup(
            &db,
            &EvidenceQuery {
                scope_id: "personal".into(),
                query: "SQLite".into(),
                sources: Some(vec![EvidenceKind::Turn]),
                limit: Some(2),
                max_bytes: Some(16_384),
                include_personal_preferences: false,
            },
        )
        .unwrap();
        assert_eq!(res.hits.len(), 2);
        assert!(res.truncated);
    }
}
