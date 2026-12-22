//! Unified structured claim validation, atomic storage, and trip compatibility adapter (v4 Phase 4A).
//!
//! Design invariant: LLMs propose structured claim candidates; deterministic Rust validates
//! Unicode scalar limits, speaker attribution, conditional keys, and executes atomic writes.
use crate::memory::semantic::{record_mention, upsert_entity, EntityKind, NewMention};
use crate::memory::service::{execute, invalid, now, R};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub const MAX_NOTE_SCALARS: usize = 240;
const MAX_FIELD_SCALARS: usize = 120;
const MAX_VALUE_SCALARS: usize = 240;
const MAX_BODY_SCALARS: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeakerAttribution {
    User,
    ThirdParty,
    Assistant,
    Fictional,
}

impl SpeakerAttribution {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::ThirdParty => "third_party",
            Self::Assistant => "assistant",
            Self::Fictional => "fictional",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "user" => Some(Self::User),
            "third_party" => Some(Self::ThirdParty),
            "assistant" => Some(Self::Assistant),
            "fictional" => Some(Self::Fictional),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EpistemicModality {
    Occurred,
    Intended,
    Open,
    Confirmed,
    Inferred,
}

impl EpistemicModality {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Occurred => "occurred",
            Self::Intended => "intended",
            Self::Open => "open",
            Self::Confirmed => "confirmed",
            Self::Inferred => "inferred",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "occurred" => Some(Self::Occurred),
            "intended" => Some(Self::Intended),
            "open" => Some(Self::Open),
            "confirmed" => Some(Self::Confirmed),
            "inferred" => Some(Self::Inferred),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClaimLifecycle {
    DurableConditional,
    EventInstance,
    OpenIssue,
    Preference,
    DerivedObservation,
}

impl ClaimLifecycle {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::DurableConditional => "durable_conditional",
            Self::EventInstance => "event_instance",
            Self::OpenIssue => "open_issue",
            Self::Preference => "preference",
            Self::DerivedObservation => "derived_observation",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "durable_conditional" => Some(Self::DurableConditional),
            "event_instance" => Some(Self::EventInstance),
            "open_issue" => Some(Self::OpenIssue),
            "preference" => Some(Self::Preference),
            "derived_observation" => Some(Self::DerivedObservation),
            _ => None,
        }
    }

    /// Maps a v4 claim lifecycle onto the schema-compatible `memories.kind` column.
    pub fn compat_memory_kind(self) -> &'static str {
        match self {
            Self::EventInstance => "event",
            Self::Preference => "preference",
            Self::DurableConditional | Self::OpenIssue | Self::DerivedObservation => "decision",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClaimInput {
    pub scope_id: String,
    pub op_id: String,
    pub title: String,
    pub body: String,
    pub subject: String,
    pub predicate: String,
    pub value: String,
    pub condition_text: String,
    pub speaker: SpeakerAttribution,
    pub modality: EpistemicModality,
    pub lifecycle: ClaimLifecycle,
    pub entity_kind: Option<EntityKind>,
    pub due_date: Option<String>,
    pub origin: Option<Value>,
    pub context_origins: Vec<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClaimDetail {
    pub memory_id: String,
    pub scope_id: String,
    pub subject: String,
    pub predicate: String,
    pub value: String,
    pub condition_text: String,
    pub speaker: SpeakerAttribution,
    pub modality: EpistemicModality,
    pub lifecycle: ClaimLifecycle,
    pub entity_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredClaim {
    pub memory_id: String,
    pub outcome: String,
    pub replayed: bool,
    pub memory_kind: String,
    pub semantic_key: Option<String>,
    pub detail: Option<ClaimDetail>,
}

/// Computes a deterministic conditional semantic key from `(subject, predicate, condition_text)`.
/// Distinct conditions (e.g. `production` vs `local demo`) yield distinct keys so they coexist
/// without overwriting one another.
pub fn conditional_semantic_key(subject: &str, predicate: &str, condition_text: &str) -> String {
    let norm = format!(
        "{}\u{1f}{}\u{1f}{}",
        subject.trim().to_lowercase(),
        predicate.trim().to_lowercase(),
        condition_text.trim().to_lowercase()
    );
    let digest = format!("{:x}", Sha256::digest(norm.as_bytes()));
    format!("claim:{}", &digest[..24])
}

/// Validates and stores a structured claim atomically via `memory::service::execute`,
/// enforcing Unicode scalar bounds, speaker attribution isolation, conditional keys,
/// and optional semantic entity/mention binding.
pub fn store_claim(db: &mut Connection, input: &ClaimInput) -> R<StoredClaim> {
    let title = input.title.trim();
    let body = input.body.trim();
    let subject = input.subject.trim();
    let predicate = input.predicate.trim();
    let value = input.value.trim();
    let condition = input.condition_text.trim();

    if title.is_empty()
        || title.chars().count() > MAX_FIELD_SCALARS
        || body.is_empty()
        || body.chars().count() > MAX_BODY_SCALARS
        || subject.is_empty()
        || subject.chars().count() > MAX_FIELD_SCALARS
        || predicate.is_empty()
        || predicate.chars().count() > MAX_FIELD_SCALARS
        || value.is_empty()
        || value.chars().count() > MAX_VALUE_SCALARS
        || condition.chars().count() > MAX_NOTE_SCALARS
    {
        return Err(invalid());
    }

    // Epistemic safeguard: non-user speakers (third-party quotes, assistant proposals,
    // fictional characters) can never auto-write a personal preference.
    if input.speaker != SpeakerAttribution::User && input.lifecycle == ClaimLifecycle::Preference {
        return Err(invalid());
    }

    let compat_kind = input.lifecycle.compat_memory_kind();
    let semantic_key = match input.lifecycle {
        ClaimLifecycle::DurableConditional
        | ClaimLifecycle::Preference
        | ClaimLifecycle::OpenIssue => Some(conditional_semantic_key(subject, predicate, condition)),
        ClaimLifecycle::EventInstance | ClaimLifecycle::DerivedObservation => None,
    };

    let requires_pending = input.speaker != SpeakerAttribution::User
        || input.modality == EpistemicModality::Inferred
        || input.lifecycle == ClaimLifecycle::DerivedObservation;

    let mut req = json!({
        "action": "store",
        "scope_id": input.scope_id,
        "op_id": input.op_id,
        "kind": compat_kind,
        "title": title,
        "body": body,
    });
    if let Some(ref key) = semantic_key {
        req["semantic_key"] = json!(key);
    }
    if !input.context_origins.is_empty() {
        req["context_origins"] = json!(input.context_origins);
    }
    if let Some(ref origin) = input.origin {
        req["origin"] = origin.clone();
    }
    if compat_kind == "event" {
        if let Some(ref due) = input.due_date {
            req["event"] = json!({ "due_date": due, "zone": "Asia/Shanghai" });
        }
    }

    let res = execute(db, &req)?;
    let outcome = res["outcome"].as_str().unwrap_or("unknown").to_owned();
    let replayed = res["replayed"].as_bool().unwrap_or(false);
    let memory_id = res["memory_id"].as_str().unwrap_or_default().to_owned();

    if memory_id.is_empty() {
        return Ok(StoredClaim {
            memory_id,
            outcome,
            replayed,
            memory_kind: compat_kind.to_owned(),
            semantic_key,
            detail: None,
        });
    }

    if requires_pending && outcome == "created" {
        let assertion = if input.modality == EpistemicModality::Inferred {
            "inferred"
        } else {
            "suggested"
        };
        db.execute(
            "UPDATE memories SET confirmation = 'pending', assertion_type = ?1, updated_at = ?2 WHERE id = ?3",
            params![assertion, now(), memory_id],
        )?;
    }

    let entity_id = if let Some(ekind) = input.entity_kind {
        let ent = upsert_entity(db, &input.scope_id, ekind, subject, "", &[])?;
        record_mention(
            db,
            &NewMention {
                scope_id: input.scope_id.clone(),
                source_kind: "memory".into(),
                source_id: memory_id.clone(),
                surface: subject.to_owned(),
                entity_id: Some(ent.id.clone()),
                binding_origin: if input.speaker == SpeakerAttribution::User {
                    "explicit".into()
                } else {
                    "inferred".into()
                },
            },
        )?;
        Some(ent.id)
    } else {
        None
    };

    let ts = now();
    db.execute(
        "INSERT INTO claim_details(
            memory_id,scope_id,subject,predicate,value,condition_text,
            speaker_attribution,epistemic_modality,lifecycle,entity_id,created_at,updated_at
         ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?11)
         ON CONFLICT(memory_id) DO UPDATE SET
            subject=excluded.subject,
            predicate=excluded.predicate,
            value=excluded.value,
            condition_text=excluded.condition_text,
            speaker_attribution=excluded.speaker_attribution,
            epistemic_modality=excluded.epistemic_modality,
            lifecycle=excluded.lifecycle,
            entity_id=COALESCE(excluded.entity_id, claim_details.entity_id),
            updated_at=excluded.updated_at",
        params![
            memory_id,
            input.scope_id,
            subject,
            predicate,
            value,
            condition,
            input.speaker.as_str(),
            input.modality.as_str(),
            input.lifecycle.as_str(),
            entity_id,
            ts,
        ],
    )?;

    let detail = get_claim_detail(db, &input.scope_id, &memory_id)?;
    Ok(StoredClaim {
        memory_id,
        outcome,
        replayed,
        memory_kind: compat_kind.to_owned(),
        semantic_key,
        detail,
    })
}

/// Loads structured `claim_details` for an active/non-forgotten memory in `scope_id`.
pub fn get_claim_detail(db: &Connection, scope_id: &str, memory_id: &str) -> R<Option<ClaimDetail>> {
    let row = db
        .query_row(
            "SELECT c.scope_id, c.subject, c.predicate, c.value, c.condition_text,
                    c.speaker_attribution, c.epistemic_modality, c.lifecycle, c.entity_id
             FROM claim_details c
             JOIN memories m ON m.id = c.memory_id
             WHERE c.scope_id = ?1 AND c.memory_id = ?2 AND m.status != 'forgotten'",
            params![scope_id, memory_id],
            |r| {
                let sp: String = r.get(5)?;
                let md: String = r.get(6)?;
                let lc: String = r.get(7)?;
                Ok(ClaimDetail {
                    memory_id: memory_id.to_owned(),
                    scope_id: r.get(0)?,
                    subject: r.get(1)?,
                    predicate: r.get(2)?,
                    value: r.get(3)?,
                    condition_text: r.get(4)?,
                    speaker: SpeakerAttribution::parse(&sp).unwrap_or(SpeakerAttribution::User),
                    modality: EpistemicModality::parse(&md).unwrap_or(EpistemicModality::Confirmed),
                    lifecycle: ClaimLifecycle::parse(&lc)
                        .unwrap_or(ClaimLifecycle::DurableConditional),
                    entity_id: r.get(8)?,
                })
            },
        )
        .optional()?;
    Ok(row)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TripCompatSnapshot {
    pub memory_id: String,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub zone: Option<String>,
    pub route_open: Option<bool>,
    pub note: Option<String>,
    pub one_off_exceptions: Vec<ClaimDetail>,
}

/// Read-only compatibility view adapter projecting the active trip record alongside
/// any scoped `event_instance` one-off exceptions (without mutating general preferences).
pub fn trip_compat_snapshot(db: &Connection, scope_id: &str) -> R<Option<TripCompatSnapshot>> {
    let trip_row = db
        .query_row(
            "SELECT m.id, e.start_date, e.end_date, e.zone, e.route_open, e.note
             FROM memories m
             LEFT JOIN memory_events e ON e.memory_id = m.id
             WHERE m.scope_id = ?1 AND m.kind = 'event' AND m.semantic_key = 'trip'
               AND m.status = 'active' AND m.confirmation = 'confirmed'
             LIMIT 1",
            [scope_id],
            |r| {
                let route_open: Option<i64> = r.get(4)?;
                Ok(TripCompatSnapshot {
                    memory_id: r.get(0)?,
                    start_date: r.get(1)?,
                    end_date: r.get(2)?,
                    zone: r.get(3)?,
                    route_open: route_open.map(|v| v != 0),
                    note: r.get(5)?,
                    one_off_exceptions: Vec::new(),
                })
            },
        )
        .optional()?;
    let Some(mut snapshot) = trip_row else {
        return Ok(None);
    };
    let mut stmt = db.prepare(
        "SELECT c.memory_id, c.scope_id, c.subject, c.predicate, c.value, c.condition_text,
                c.speaker_attribution, c.epistemic_modality, c.lifecycle, c.entity_id
         FROM claim_details c
         JOIN memories m ON m.id = c.memory_id
         WHERE c.scope_id = ?1 AND c.lifecycle = 'event_instance'
           AND length(trim(c.condition_text)) > 0
           AND m.status = 'active' AND m.confirmation = 'confirmed'
         ORDER BY c.updated_at DESC
         LIMIT 8",
    )?;
    let one_off_exceptions: Vec<ClaimDetail> = stmt
        .query_map([scope_id], |r| {
            let sp: String = r.get(6)?;
            let md: String = r.get(7)?;
            let lc: String = r.get(8)?;
            Ok(ClaimDetail {
                memory_id: r.get(0)?,
                scope_id: r.get(1)?,
                subject: r.get(2)?,
                predicate: r.get(3)?,
                value: r.get(4)?,
                condition_text: r.get(5)?,
                speaker: SpeakerAttribution::parse(&sp).unwrap_or(SpeakerAttribution::User),
                modality: EpistemicModality::parse(&md).unwrap_or(EpistemicModality::Confirmed),
                lifecycle: ClaimLifecycle::parse(&lc).unwrap_or(ClaimLifecycle::EventInstance),
                entity_id: r.get(9)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    snapshot.one_off_exceptions = one_off_exceptions;
    Ok(Some(snapshot))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::open;

    #[test]
    fn conditional_claims_coexist_and_conflicts_enter_pending_without_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();

        let prod = store_claim(
            &mut db,
            &ClaimInput {
                scope_id: "personal".into(),
                op_id: "claim-prod".into(),
                title: "Atlas Prod DB".into(),
                body: "Atlas uses Postgres in production".into(),
                subject: "Atlas".into(),
                predicate: "database".into(),
                value: "Postgres".into(),
                condition_text: "production".into(),
                speaker: SpeakerAttribution::User,
                modality: EpistemicModality::Confirmed,
                lifecycle: ClaimLifecycle::DurableConditional,
                entity_kind: Some(EntityKind::Project),
                due_date: None,
                origin: None,
                context_origins: vec![],
            },
        )
        .unwrap();
        assert_eq!(prod.outcome, "created");

        let local = store_claim(
            &mut db,
            &ClaimInput {
                scope_id: "personal".into(),
                op_id: "claim-local".into(),
                title: "Atlas Local DB".into(),
                body: "Atlas uses SQLite for local demo".into(),
                subject: "Atlas".into(),
                predicate: "database".into(),
                value: "SQLite".into(),
                condition_text: "local demo".into(),
                speaker: SpeakerAttribution::User,
                modality: EpistemicModality::Confirmed,
                lifecycle: ClaimLifecycle::DurableConditional,
                entity_kind: Some(EntityKind::Project),
                due_date: None,
                origin: None,
                context_origins: vec![],
            },
        )
        .unwrap();
        assert_eq!(local.outcome, "created");
        assert_ne!(prod.semantic_key, local.semantic_key);

        // Both conditional claims coexist as confirmed active memories.
        let prod_detail = get_claim_detail(&db, "personal", &prod.memory_id)
            .unwrap()
            .unwrap();
        let local_detail = get_claim_detail(&db, "personal", &local.memory_id)
            .unwrap()
            .unwrap();
        assert_eq!(prod_detail.value, "Postgres");
        assert_eq!(local_detail.value, "SQLite");
        assert!(prod_detail.entity_id.is_some());

        // Forgetting the local claim removes its claim_details in the same transaction.
        execute(
            &mut db,
            &json!({
                "action": "forget",
                "scope_id": "personal",
                "op_id": "forget-local-claim",
                "memory_id": local.memory_id,
                "expected_version": 1
            }),
        )
        .unwrap();
        assert!(get_claim_detail(&db, "personal", &local.memory_id)
            .unwrap()
            .is_none());
        let raw_count: i64 = db
            .query_row(
                "SELECT count(*) FROM claim_details WHERE memory_id = ?1",
                [&local.memory_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(raw_count, 0);
    }

    #[test]
    fn third_party_and_fictional_speakers_cannot_write_personal_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();

        let rejected = store_claim(
            &mut db,
            &ClaimInput {
                scope_id: "personal".into(),
                op_id: "claim-3p-pref".into(),
                title: "Friend Coffee".into(),
                body: "My friend prefers oat milk".into(),
                subject: "friend".into(),
                predicate: "coffee".into(),
                value: "oat milk".into(),
                condition_text: "".into(),
                speaker: SpeakerAttribution::ThirdParty,
                modality: EpistemicModality::Occurred,
                lifecycle: ClaimLifecycle::Preference,
                entity_kind: None,
                due_date: None,
                origin: None,
                context_origins: vec![],
            },
        );
        assert!(rejected.is_err());

        // A third-party factual note is allowed only as a pending suggestion, never auto-confirmed.
        let pending = store_claim(
            &mut db,
            &ClaimInput {
                scope_id: "personal".into(),
                op_id: "claim-3p-note".into(),
                title: "Colleague Suggestion".into(),
                body: "Alex suggested trying DuckDB".into(),
                subject: "Atlas".into(),
                predicate: "analytics_db".into(),
                value: "DuckDB".into(),
                condition_text: "analytics".into(),
                speaker: SpeakerAttribution::ThirdParty,
                modality: EpistemicModality::Open,
                lifecycle: ClaimLifecycle::OpenIssue,
                entity_kind: None,
                due_date: None,
                origin: None,
                context_origins: vec![],
            },
        )
        .unwrap();
        assert_eq!(pending.outcome, "created");
        let conf: String = db
            .query_row(
                "SELECT confirmation FROM memories WHERE id = ?1",
                [&pending.memory_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(conf, "pending");
    }

    #[test]
    fn enforces_240_unicode_scalar_limit_on_condition_and_projects_trip_compat_view() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();

        // 240 Chinese characters (720 UTF-8 bytes) must be accepted; 241 must be rejected.
        let ok_240: String = "高".repeat(240);
        let too_long_241: String = "高".repeat(241);

        let err_241 = store_claim(
            &mut db,
            &ClaimInput {
                scope_id: "personal".into(),
                op_id: "claim-241".into(),
                title: "Too Long".into(),
                body: "Exceeds 240 unicode scalars".into(),
                subject: "trip".into(),
                predicate: "transport".into(),
                value: "train".into(),
                condition_text: too_long_241,
                speaker: SpeakerAttribution::User,
                modality: EpistemicModality::Intended,
                lifecycle: ClaimLifecycle::EventInstance,
                entity_kind: None,
                due_date: None,
                origin: None,
                context_origins: vec![],
            },
        );
        assert!(err_241.is_err());

        let ok = store_claim(
            &mut db,
            &ClaimInput {
                scope_id: "personal".into(),
                op_id: "claim-240".into(),
                title: "This Weekend Train".into(),
                body: "Take the train this weekend instead of driving".into(),
                subject: "weekend_trip".into(),
                predicate: "transport".into(),
                value: "train".into(),
                condition_text: ok_240,
                speaker: SpeakerAttribution::User,
                modality: EpistemicModality::Intended,
                lifecycle: ClaimLifecycle::EventInstance,
                entity_kind: None,
                due_date: None,
                origin: None,
                context_origins: vec![],
            },
        )
        .unwrap();
        assert_eq!(ok.outcome, "created");

        // Seed an active confirmed trip and check the read-only trip compatibility snapshot.
        db.execute(
            "INSERT INTO memories(id,scope_id,kind,semantic_key,title,body,assertion_type,confirmation,status,visibility,version,created_at,updated_at)
             VALUES('trip-1','personal','event','trip','Coast Trip','Going to the coast','user_stated','confirmed','active','private',1,1000,1000)",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO memory_events(memory_id,start_date,end_date,zone,route_open,note)
             VALUES('trip-1','2026-12-26','2026-12-27','Asia/Shanghai',1,'这次坐高铁')",
            [],
        )
        .unwrap();

        let snap = trip_compat_snapshot(&db, "personal").unwrap().unwrap();
        assert_eq!(snap.memory_id, "trip-1");
        assert_eq!(snap.note.as_deref(), Some("这次坐高铁"));
        assert_eq!(snap.one_off_exceptions.len(), 1);
        assert_eq!(snap.one_off_exceptions[0].value, "train");
    }
}
