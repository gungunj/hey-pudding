//! Continuous Wiki maintenance (v4 Phase 4B):
//! - Minimal local review clues (zero raw prompt/reply text, skipped under `noRecord`)
//! - Source-grounded omission and conflict diagnosis
//! - Targeted diff drafts with at-most-one retry
//! - Manual-edit protection, base-version conflict detection, and rejection suppression
//! - Same-transaction invalidation on memory forget or material deletion
use crate::memory::service::{conflict, err, invalid, now, uid, R};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IssueType {
    Omission,
    Conflict,
    SourceUpdated,
}

impl IssueType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Omission => "omission",
            Self::Conflict => "conflict",
            Self::SourceUpdated => "source_updated",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "omission" => Some(Self::Omission),
            "conflict" => Some(Self::Conflict),
            "source_updated" => Some(Self::SourceUpdated),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReviewClueInput {
    pub scope_id: String,
    pub page_id: String,
    pub base_version: i64,
    pub evidence_ref: String,
    pub issue_type: IssueType,
    pub rule_version: String,
    pub no_record: bool,
}

/// Records a minimal local review clue emitted by read-only retrieval.
/// Skips silently when `no_record` is true and never stores raw prompt/reply text.
pub fn record_review_clue(db: &Connection, input: &ReviewClueInput) -> R<Option<String>> {
    if input.no_record {
        return Ok(None);
    }
    if input.page_id.trim().is_empty()
        || input.evidence_ref.trim().is_empty()
        || input.base_version < 1
    {
        return Err(invalid());
    }
    let id = format!("clue_{}", uid(db)?);
    db.execute(
        "INSERT INTO wiki_review_clues(id,scope_id,page_id,base_version,evidence_ref,issue_type,rule_version,status,created_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,'open',?8)",
        params![
            id,
            input.scope_id,
            input.page_id,
            input.base_version,
            input.evidence_ref,
            input.issue_type.as_str(),
            if input.rule_version.trim().is_empty() {
                "v1"
            } else {
                input.rule_version.trim()
            },
            now(),
        ],
    )?;
    Ok(Some(id))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiagnosisFinding {
    pub issue_type: IssueType,
    pub missing_terms: Vec<String>,
}

const CONDITION_MARKERS: &[&str] = &[
    "production",
    "local",
    "only",
    "except",
    "offline",
    "prod",
    "dev",
    "仅",
    "只",
    "生产",
    "本地",
    "例外",
    "离线",
];

const NEGATION_MARKERS: &[&str] = &[
    "not ", "never", "do not", "don't", "cannot", "can't", "no longer", "不要", "不能", "不再",
    "禁止", "不",
];

fn extract_critical_tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lower = text.to_lowercase();
    for marker in CONDITION_MARKERS {
        if lower.contains(marker) {
            out.push((*marker).to_owned());
        }
    }
    // Capture numeric/unit tokens (e.g. 0.4mm, 240, 2026-12-26, 16mib).
    for raw in text.split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '(' | ')' | '，' | '。' | '；')) {
        let tok = raw.trim_matches(|c: char| matches!(c, '.' | ':' | '"' | '\'' | '`'));
        if tok.chars().any(|c| c.is_ascii_digit()) && tok.len() <= 32 {
            let norm = tok.to_lowercase();
            if !out.contains(&norm) {
                out.push(norm);
            }
        }
    }
    out
}

fn has_negation(text: &str) -> bool {
    let lower = text.to_lowercase();
    NEGATION_MARKERS.iter().any(|m| lower.contains(m))
}

/// Deterministic source-grounded diagnosis comparing an authorized source assertion
/// against the current Wiki page body for omitted conditions/numbers or polarity conflicts.
pub fn diagnose_source_against_wiki(
    source_assertion: &str,
    wiki_body: &str,
) -> Option<DiagnosisFinding> {
    let src = source_assertion.trim();
    if src.is_empty() {
        return None;
    }
    let wiki_lower = wiki_body.to_lowercase();
    let src_neg = has_negation(src);
    let wiki_neg = has_negation(wiki_body);
    if src_neg != wiki_neg && !wiki_body.trim().is_empty() {
        return Some(DiagnosisFinding {
            issue_type: IssueType::Conflict,
            missing_terms: Vec::new(),
        });
    }
    let critical = extract_critical_tokens(src);
    let missing: Vec<String> = critical
        .into_iter()
        .filter(|tok| !wiki_lower.contains(tok))
        .collect();
    if !missing.is_empty() {
        return Some(DiagnosisFinding {
            issue_type: IssueType::Omission,
            missing_terms: missing,
        });
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposalInput {
    pub scope_id: String,
    pub page_id: String,
    pub base_version: i64,
    pub issue_type: IssueType,
    pub evidence_ref: String,
    pub evidence_version: String,
    pub section_anchor: String,
    pub original_excerpt: String,
    pub proposed_diff: String,
    pub manual_protected: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ProposalOutcome {
    Created { proposal_id: String },
    Suppressed,
}

/// Creates a targeted diff proposal unless the same `(scope_id, page_id, issue_type, evidence_version)`
/// was already rejected by the user.
pub fn create_proposal(db: &Connection, input: &ProposalInput) -> R<ProposalOutcome> {
    if input.page_id.trim().is_empty()
        || input.evidence_ref.trim().is_empty()
        || input.evidence_version.trim().is_empty()
        || input.proposed_diff.trim().is_empty()
        || input.base_version < 1
    {
        return Err(invalid());
    }
    let suppressed: bool = db.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM wiki_rejected_notices
            WHERE scope_id = ?1 AND page_id = ?2 AND issue_type = ?3 AND evidence_version = ?4
        )",
        params![
            input.scope_id,
            input.page_id,
            input.issue_type.as_str(),
            input.evidence_version,
        ],
        |r| r.get(0),
    )?;
    if suppressed {
        return Ok(ProposalOutcome::Suppressed);
    }
    let id = format!("prop_{}", uid(db)?);
    let ts = now();
    db.execute(
        "INSERT INTO wiki_maintenance_proposals(
            id,scope_id,page_id,base_version,issue_type,evidence_ref,evidence_version,
            section_anchor,original_excerpt,proposed_diff,manual_protected,retry_count,
            status,created_at,updated_at
         ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,0,'pending',?12,?12)",
        params![
            id,
            input.scope_id,
            input.page_id,
            input.base_version,
            input.issue_type.as_str(),
            input.evidence_ref,
            input.evidence_version,
            input.section_anchor.trim(),
            input.original_excerpt,
            input.proposed_diff,
            i32::from(input.manual_protected),
            ts,
        ],
    )?;
    Ok(ProposalOutcome::Created { proposal_id: id })
}

/// Allows at most one targeted diff retry on a pending proposal before stopping for manual side-by-side review.
pub fn retry_proposal_once(
    db: &Connection,
    scope_id: &str,
    proposal_id: &str,
    revised_diff: &str,
) -> R<()> {
    if revised_diff.trim().is_empty() {
        return Err(invalid());
    }
    let (retry_count, status): (i64, String) = db
        .query_row(
            "SELECT retry_count, status FROM wiki_maintenance_proposals
             WHERE id = ?1 AND scope_id = ?2",
            params![proposal_id, scope_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| err("unavailable"))?;
    if status != "pending" || retry_count >= 1 {
        return Err(err("invalidState"));
    }
    db.execute(
        "UPDATE wiki_maintenance_proposals
         SET proposed_diff = ?1, retry_count = retry_count + 1, updated_at = ?2
         WHERE id = ?3 AND scope_id = ?4",
        params![revised_diff, now(), proposal_id, scope_id],
    )?;
    Ok(())
}

/// Rejects a pending proposal and suppresses repeated notices for the same
/// `(scope_id, page_id, issue_type, evidence_version)` key.
pub fn reject_proposal(db: &Connection, scope_id: &str, proposal_id: &str) -> R<()> {
    let (page_id, issue_type, evidence_version, status): (String, String, String, String) = db
        .query_row(
            "SELECT page_id, issue_type, evidence_version, status
             FROM wiki_maintenance_proposals
             WHERE id = ?1 AND scope_id = ?2",
            params![proposal_id, scope_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?
        .ok_or_else(|| err("unavailable"))?;
    if status != "pending" {
        return Err(err("invalidState"));
    }
    let ts = now();
    db.execute(
        "UPDATE wiki_maintenance_proposals SET status = 'rejected', updated_at = ?1
         WHERE id = ?2 AND scope_id = ?3",
        params![ts, proposal_id, scope_id],
    )?;
    db.execute(
        "INSERT OR REPLACE INTO wiki_rejected_notices(scope_id,page_id,issue_type,evidence_version,rejected_at)
         VALUES(?1,?2,?3,?4,?5)",
        params![scope_id, page_id, issue_type, evidence_version, ts],
    )?;
    Ok(())
}

/// Applies a pending diff proposal to `wiki_revisions` while enforcing:
/// 1. Base-version conflict detection (marks proposal `stale` and returns `conflict` on drift).
/// 2. Manual-edit protection (`manual_protected = 1` requires `user_approved = true`).
/// 3. Optional scoped auto-refresh for pure unedited summaries (`allow_scoped_auto_refresh = true`).
pub fn apply_proposal(
    db: &Connection,
    scope_id: &str,
    proposal_id: &str,
    new_body: &str,
    user_approved: bool,
    allow_scoped_auto_refresh: bool,
) -> R<i64> {
    if new_body.trim().is_empty() {
        return Err(invalid());
    }
    let (page_id, base_version, manual_protected, status): (String, i64, i64, String) = db
        .query_row(
            "SELECT page_id, base_version, manual_protected, status
             FROM wiki_maintenance_proposals
             WHERE id = ?1 AND scope_id = ?2",
            params![proposal_id, scope_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?
        .ok_or_else(|| err("unavailable"))?;
    if status != "pending" {
        return Err(err("invalidState"));
    }
    if manual_protected != 0 && !user_approved {
        return Err(err("invalidState"));
    }
    if manual_protected == 0 && !user_approved && !allow_scoped_auto_refresh {
        return Err(err("invalidState"));
    }

    let title: String = db
        .query_row(
            "SELECT title FROM wiki_pages WHERE page_id = ?1 AND scope_id = ?2",
            params![page_id, scope_id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| err("unavailable"))?;
    let live_version: i64 = db
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM wiki_revisions WHERE page = ?1",
            [&title],
            |r| r.get(0),
        )?;
    if live_version != base_version {
        db.execute(
            "UPDATE wiki_maintenance_proposals SET status = 'stale', updated_at = ?1
             WHERE id = ?2 AND scope_id = ?3",
            params![now(), proposal_id, scope_id],
        )?;
        return Err(conflict(live_version));
    }

    let next_version = live_version + 1;
    db.execute(
        "INSERT INTO wiki_revisions(page,version,body) VALUES(?1,?2,?3)",
        params![title, next_version, new_body],
    )?;
    db.execute(
        "UPDATE wiki_maintenance_proposals SET status = 'applied', updated_at = ?1
         WHERE id = ?2 AND scope_id = ?3",
        params![now(), proposal_id, scope_id],
    )?;
    Ok(next_version)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::semantic::ensure_wiki_page_id;
    use crate::memory::service::execute;
    use crate::storage::open;
    use serde_json::json;

    #[test]
    fn diagnoses_omitted_conditions_and_polarity_conflicts() {
        let omit = diagnose_source_against_wiki(
            "Atlas uses SQLite for local demo only and 0.4mm tolerance",
            "Atlas uses SQLite.",
        )
        .unwrap();
        assert_eq!(omit.issue_type, IssueType::Omission);
        assert!(omit.missing_terms.contains(&"local".to_owned()));
        assert!(omit.missing_terms.contains(&"only".to_owned()));
        assert!(omit.missing_terms.contains(&"0.4mm".to_owned()));

        let conf = diagnose_source_against_wiki(
            "Do not use SQLite in production",
            "Use SQLite in production",
        )
        .unwrap();
        assert_eq!(conf.issue_type, IssueType::Conflict);
    }

    #[test]
    fn protects_manual_edits_detects_base_version_conflict_and_suppresses_rejections() {
        let dir = tempfile::tempdir().unwrap();
        let db = open(dir.path()).unwrap();

        let page_id = ensure_wiki_page_id(&db, "Atlas DB").unwrap();
        db.execute(
            "INSERT INTO wiki_revisions(page,version,body) VALUES('Atlas DB',1,'Atlas uses SQLite.')",
            [],
        )
        .unwrap();

        // Manual-protected proposal cannot be auto-applied without user approval.
        let ProposalOutcome::Created { proposal_id } = create_proposal(
            &db,
            &ProposalInput {
                scope_id: "personal".into(),
                page_id: page_id.clone(),
                base_version: 1,
                issue_type: IssueType::Omission,
                evidence_ref: "memory:m1".into(),
                evidence_version: "v1".into(),
                section_anchor: "Storage".into(),
                original_excerpt: "SQLite for local demo only".into(),
                proposed_diff: "+ Scope: local demo only".into(),
                manual_protected: true,
            },
        )
        .unwrap() else {
            panic!("expected proposal creation");
        };

        // At most one targeted retry is permitted.
        retry_proposal_once(&db, "personal", &proposal_id, "+ Scope: local demo only (v2)")
            .unwrap();
        assert!(retry_proposal_once(&db, "personal", &proposal_id, "+ third try").is_err());

        // Auto-apply is rejected when manual_protected = true.
        assert!(apply_proposal(
            &db,
            "personal",
            &proposal_id,
            "Atlas uses SQLite for local demo only.",
            false,
            true
        )
        .is_err());

        // Simulate concurrent user edit advancing wiki_revisions to v2 -> base_version conflict!
        db.execute(
            "INSERT INTO wiki_revisions(page,version,body) VALUES('Atlas DB',2,'User edited body.')",
            [],
        )
        .unwrap();
        let err = apply_proposal(
            &db,
            "personal",
            &proposal_id,
            "Atlas uses SQLite for local demo only.",
            true,
            false,
        )
        .unwrap_err();
        assert_eq!(err.code, "versionConflict");

        // Rejecting a new proposal suppresses duplicate notices for the same evidence_version.
        let ProposalOutcome::Created { proposal_id: p2 } = create_proposal(
            &db,
            &ProposalInput {
                scope_id: "personal".into(),
                page_id: page_id.clone(),
                base_version: 2,
                issue_type: IssueType::Omission,
                evidence_ref: "memory:m1".into(),
                evidence_version: "v1".into(),
                section_anchor: "Storage".into(),
                original_excerpt: "SQLite for local demo only".into(),
                proposed_diff: "+ Scope: local demo only".into(),
                manual_protected: true,
            },
        )
        .unwrap() else {
            panic!("expected p2");
        };
        reject_proposal(&db, "personal", &p2).unwrap();

        let suppressed = create_proposal(
            &db,
            &ProposalInput {
                scope_id: "personal".into(),
                page_id: page_id.clone(),
                base_version: 2,
                issue_type: IssueType::Omission,
                evidence_ref: "memory:m1".into(),
                evidence_version: "v1".into(),
                section_anchor: "Storage".into(),
                original_excerpt: "SQLite for local demo only".into(),
                proposed_diff: "+ Scope: local demo only".into(),
                manual_protected: true,
            },
        )
        .unwrap();
        assert_eq!(suppressed, ProposalOutcome::Suppressed);

        // New evidence_version bypasses suppression cleanly.
        let fresh = create_proposal(
            &db,
            &ProposalInput {
                scope_id: "personal".into(),
                page_id,
                base_version: 2,
                issue_type: IssueType::Omission,
                evidence_ref: "memory:m1".into(),
                evidence_version: "v2".into(),
                section_anchor: "Storage".into(),
                original_excerpt: "Updated evidence".into(),
                proposed_diff: "+ Updated".into(),
                manual_protected: false,
            },
        )
        .unwrap();
        assert!(matches!(fresh, ProposalOutcome::Created { .. }));
    }

    #[test]
    fn no_record_skips_clue_and_forget_invalidates_clues_and_proposals_synchronously() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();

        let page_id = ensure_wiki_page_id(&db, "Atlas DB").unwrap();
        db.execute(
            "INSERT INTO wiki_revisions(page,version,body) VALUES('Atlas DB',1,'Initial body.')",
            [],
        )
        .unwrap();

        // no_record = true skips recording any clue.
        let skipped = record_review_clue(
            &db,
            &ReviewClueInput {
                scope_id: "personal".into(),
                page_id: page_id.clone(),
                base_version: 1,
                evidence_ref: "memory:any".into(),
                issue_type: IssueType::Omission,
                rule_version: "v1".into(),
                no_record: true,
            },
        )
        .unwrap();
        assert!(skipped.is_none());

        let stored = execute(
            &mut db,
            &json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": "wm-mem",
                "kind": "decision",
                "title": "Atlas Local",
                "body": "Use SQLite locally"
            }),
        )
        .unwrap();
        let mem_id = stored["memory_id"].as_str().unwrap().to_owned();
        let ev_ref = format!("memory:{mem_id}");

        let clue_id = record_review_clue(
            &db,
            &ReviewClueInput {
                scope_id: "personal".into(),
                page_id: page_id.clone(),
                base_version: 1,
                evidence_ref: ev_ref.clone(),
                issue_type: IssueType::Omission,
                rule_version: "v1".into(),
                no_record: false,
            },
        )
        .unwrap()
        .unwrap();
        let ProposalOutcome::Created { proposal_id } = create_proposal(
            &db,
            &ProposalInput {
                scope_id: "personal".into(),
                page_id,
                base_version: 1,
                issue_type: IssueType::Omission,
                evidence_ref: ev_ref,
                evidence_version: "1".into(),
                section_anchor: "Storage".into(),
                original_excerpt: "Use SQLite locally".into(),
                proposed_diff: "+ Local only".into(),
                manual_protected: false,
            },
        )
        .unwrap() else {
            panic!("expected proposal");
        };

        // Forgetting the memory invalidates both the clue and pending proposal in the same transaction.
        execute(
            &mut db,
            &json!({
                "action": "forget",
                "scope_id": "personal",
                "op_id": "wm-forget",
                "memory_id": mem_id,
                "expected_version": 1
            }),
        )
        .unwrap();

        let clue_status: String = db
            .query_row(
                "SELECT status FROM wiki_review_clues WHERE id = ?1",
                [&clue_id],
                |r| r.get(0),
            )
            .unwrap();
        let prop_status: String = db
            .query_row(
                "SELECT status FROM wiki_maintenance_proposals WHERE id = ?1",
                [&proposal_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(clue_status, "invalidated");
        assert_eq!(prop_status, "invalidated");
    }
}
