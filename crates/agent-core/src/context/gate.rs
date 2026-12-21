//! Synchronous SecurityGate contract and run-scoped outbound approval checks.
use crate::memory::service::sequence;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ContentOrigin {
    User,
    Memory,
    Wiki,
    Tool,
    Summary,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum SourceRef {
    Turn {
        chat: i64,
        step: i64,
    },
    Memory {
        scope_id: String,
        id: String,
        version: i64,
    },
    Wiki {
        page: String,
        version: Option<i64>,
        material_ids: Vec<String>,
    },
    Material {
        id: String,
    },
    Summary {
        id: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModelCallKind {
    ChatTurn,
    CompactionSummary,
    MemoryExtraction,
    RetrievalPlanning,
    WikiMaintenance,
}

#[derive(Debug, Clone)]
pub struct TaggedMessage {
    pub origin: ContentOrigin,
    pub content: String,
    pub sources: Vec<SourceRef>,
}

#[derive(Debug, Clone)]
pub struct OutboundModelRequest {
    pub kind: ModelCallKind,
    pub destination: String,
    pub is_local: bool,
    pub messages: Vec<TaggedMessage>,
    pub active_sources: Vec<SourceRef>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolPermission {
    Read,
    Outbound,
    Write,
}

#[derive(Debug, Clone)]
pub struct ToolCallRequest {
    pub tool_name: String,
    pub permission: ToolPermission,
    pub arguments: Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GateDecision {
    Allow,
    RequireUserApproval { added_sources: Vec<SourceRef> },
    Deny { reason: &'static str },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScreenOutcome {
    Pass,
    Redacted(String),
    Block { reason: &'static str },
}

/// Tracks run-scoped outbound approvals and re-verifies provenance fail-closed.
#[derive(Debug, Clone)]
pub struct RunApproval {
    pub scope_id: String,
    pub scope_seq: i64,
    approved_sources: HashSet<SourceRef>,
    compaction_approved: bool,
    extraction: Option<(String, Vec<SourceRef>)>,
}

impl RunApproval {
    pub fn new(scope_id: String, scope_seq: i64) -> Self {
        Self {
            scope_id,
            scope_seq,
            approved_sources: HashSet::new(),
            compaction_approved: false,
            extraction: None,
        }
    }

    /// Captures the current sequence for a scope to bind this run's approval state.
    pub fn capture(db: &Connection, scope_id: String) -> rusqlite::Result<Self> {
        let scope_seq = sequence(db, &scope_id)?;
        Ok(Self::new(scope_id, scope_seq))
    }

    pub fn grant(&mut self, kind: ModelCallKind, sources: impl IntoIterator<Item = SourceRef>) {
        if kind == ModelCallKind::CompactionSummary {
            self.compaction_approved = true;
        }
        self.approved_sources.extend(sources);
    }

    pub fn grant_extraction(&mut self, destination: String, sources: Vec<SourceRef>) {
        self.extraction = Some((destination, sources));
    }

    pub fn authorize_model_call(
        &self,
        db: &Connection,
        req: &OutboundModelRequest,
    ) -> GateDecision {
        if req.kind == ModelCallKind::MemoryExtraction {
            let allowed = self
                .extraction
                .as_ref()
                .is_some_and(|(destination, sources)| {
                    destination == &req.destination
                        && sources == &req.active_sources
                        && !sources.is_empty()
                });
            if !allowed {
                return GateDecision::Deny {
                    reason: "extractionDenied",
                };
            }
        }
        if matches!(
            req.kind,
            ModelCallKind::RetrievalPlanning | ModelCallKind::WikiMaintenance
        ) {
            // Planning and Wiki maintenance never reuse chat/extraction grants.
            // Cloud planning is disallowed in v4 Phase 2.
            if !req.is_local {
                return GateDecision::Deny {
                    reason: "cloudPlanningDisabled",
                };
            }
        }
        for source in &req.active_sources {
            if let Err(reason) = verify_source(db, source, req.is_local) {
                return GateDecision::Deny { reason };
            }
        }
        if req.is_local {
            return GateDecision::Allow;
        }
        let current_seq = match sequence(db, &self.scope_id) {
            Ok(seq) => seq,
            Err(_) => {
                return GateDecision::Deny {
                    reason: "storageError",
                }
            }
        };
        if current_seq != self.scope_seq {
            return GateDecision::Deny {
                reason: "scopeChanged",
            };
        }
        if req.kind == ModelCallKind::MemoryExtraction {
            return GateDecision::Allow;
        }
        let added_sources: Vec<SourceRef> = req
            .active_sources
            .iter()
            .filter(|s| !self.approved_sources.contains(*s))
            .cloned()
            .collect();
        if (req.kind == ModelCallKind::CompactionSummary && !self.compaction_approved)
            || !added_sources.is_empty()
        {
            return GateDecision::RequireUserApproval { added_sources };
        }
        GateDecision::Allow
    }
}

fn verify_source(db: &Connection, source: &SourceRef, is_local: bool) -> Result<(), &'static str> {
    match source {
        SourceRef::Turn { chat, step } => {
            let exists: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM turns WHERE chat=?1 AND step=?2)",
                    params![chat, step],
                    |r| r.get(0),
                )
                .map_err(|_| "storageError")?;
            exists.then_some(()).ok_or("sourceUnavailable")
        }
        SourceRef::Summary { id } => {
            let status: Option<String> = db
                .query_row(
                    "SELECT status FROM session_summaries WHERE id=?1",
                    [id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|_| "storageError")?;
            match status.as_deref() {
                Some("active") => Ok(()),
                Some("stale") | Some("purged") => Err("summaryInvalidated"),
                _ => Err("sourceUnavailable"),
            }
        }
        SourceRef::Memory {
            scope_id,
            id,
            version,
        } => {
            let row: Option<(String, String, String, i64, String)> = db
                .query_row(
                    "SELECT m.status,m.confirmation,m.visibility,m.version,s.visibility
                     FROM memories m JOIN memory_scopes s ON s.id=m.scope_id
                     WHERE m.scope_id=?1 AND m.id=?2",
                    params![scope_id, id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()
                .map_err(|_| "storageError")?;
            let Some((status, confirmation, visibility, current_ver, scope_vis)) = row else {
                return Err("sourceUnavailable");
            };
            if status != "active" || confirmation != "confirmed" || current_ver != *version {
                return Err("sourceUnavailable");
            }
            if !is_local && (visibility == "local_only" || scope_vis == "local_only") {
                return Err("localOnlySource");
            }
            Ok(())
        }
        SourceRef::Material { id } => verify_material(db, id, is_local),
        SourceRef::Wiki {
            page,
            version,
            material_ids,
        } => {
            if let Some(ver) = version {
                let current: Option<i64> = db
                    .query_row(
                        "SELECT max(version) FROM wiki_revisions WHERE page=?1",
                        [page],
                        |r| r.get(0),
                    )
                    .map_err(|_| "storageError")?;
                if current != Some(*ver) {
                    return Err("sourceUnavailable");
                }
            } else if material_ids.is_empty() {
                return Err("sourceUnavailable");
            }
            for mat_id in material_ids {
                verify_material(db, mat_id, is_local)?;
            }
            Ok(())
        }
    }
}

fn verify_material(db: &Connection, id: &str, is_local: bool) -> Result<(), &'static str> {
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM materials WHERE id=?1)",
            [id],
            |r| r.get(0),
        )
        .map_err(|_| "storageError")?;
    if !exists {
        return Err("sourceUnavailable");
    }
    if !is_local {
        let local_only: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM memory_sources WHERE kind='material' AND native_key=?1 AND visibility='local_only')",
                [id],
                |r| r.get(0),
            )
            .map_err(|_| "storageError")?;
        if local_only {
            return Err("localOnlySource");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::compaction::{record_summary, NewSummary, SourceKind, SummarySource};
    use crate::memory::service::execute;
    use crate::storage::open;
    use serde_json::json;

    fn call(db: &mut Connection, req: Value) -> Value {
        execute(db, &req).unwrap_or_else(|e| panic!("{req}: {e:?}"))
    }

    fn seed_memory(db: &mut Connection, op: &str, body: &str) -> String {
        call(
            db,
            json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": op,
                "kind": "preference",
                "title": "Pref",
                "body": body
            }),
        )["memory_id"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    fn seed_summary(db: &Connection, id: &str, mem_id: &str) {
        db.execute("INSERT OR IGNORE INTO chats(id,draft) VALUES(1,'')", [])
            .unwrap();
        record_summary(
            db,
            &NewSummary {
                id: id.into(),
                chat: 1,
                scope_id: "personal".into(),
                start_step: 1,
                end_step: 10,
                parent_summary_id: None,
                body: "Summary body".into(),
                token_estimate: 6,
                model: "local".into(),
                sources: vec![SummarySource {
                    kind: SourceKind::Memory,
                    id: mem_id.into(),
                    version: Some("1".into()),
                }],
            },
        )
        .unwrap();
    }

    fn request(
        kind: ModelCallKind,
        is_local: bool,
        sources: Vec<SourceRef>,
    ) -> OutboundModelRequest {
        OutboundModelRequest {
            kind,
            destination: if is_local {
                "http://127.0.0.1:11434".into()
            } else {
                "https://api.openai.com".into()
            },
            is_local,
            messages: vec![],
            active_sources: sources,
        }
    }

    #[test]
    fn cloud_compaction_and_new_tool_sources_require_approval() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        let mem1 = seed_memory(&mut db, "m1", "Short replies");
        let mem2 = seed_memory(&mut db, "m2", "Use SQLite");
        db.execute(
            "INSERT INTO materials(id,name,kind,body) VALUES('doc-1','notes.md','text',?)",
            [b"doc"],
        )
        .unwrap();

        let ref1 = SourceRef::Memory {
            scope_id: "personal".into(),
            id: mem1,
            version: 1,
        };
        let ref2 = SourceRef::Memory {
            scope_id: "personal".into(),
            id: mem2,
            version: 1,
        };
        let mat_ref = SourceRef::Material { id: "doc-1".into() };

        let mut approval = RunApproval::capture(&db, "personal".into()).unwrap();

        // Cloud compaction requires explicit approval even with no sources.
        let compact_req = request(ModelCallKind::CompactionSummary, false, vec![ref1.clone()]);
        assert_eq!(
            approval.authorize_model_call(&db, &compact_req),
            GateDecision::RequireUserApproval {
                added_sources: vec![ref1.clone()]
            }
        );

        approval.grant(ModelCallKind::CompactionSummary, [ref1.clone()]);
        assert_eq!(
            approval.authorize_model_call(&db, &compact_req),
            GateDecision::Allow
        );

        // Same approved source set reuses approval for follow-up chat call.
        let chat_req = request(ModelCallKind::ChatTurn, false, vec![ref1.clone()]);
        assert_eq!(
            approval.authorize_model_call(&db, &chat_req),
            GateDecision::Allow
        );

        // Newly retrieved memory or material triggers re-approval listing only new sources.
        let expanded = request(
            ModelCallKind::ChatTurn,
            false,
            vec![ref1, ref2.clone(), mat_ref.clone()],
        );
        assert_eq!(
            approval.authorize_model_call(&db, &expanded),
            GateDecision::RequireUserApproval {
                added_sources: vec![ref2, mat_ref]
            }
        );
    }

    #[test]
    fn forgetting_memory_or_purging_summary_fails_closed() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        let mem = seed_memory(&mut db, "forget-1", "SECRET_ITEM");
        seed_summary(&db, "S1", &mem);

        let mem_ref = SourceRef::Memory {
            scope_id: "personal".into(),
            id: mem.clone(),
            version: 1,
        };
        let sum_ref = SourceRef::Summary { id: "S1".into() };

        let mut approval = RunApproval::capture(&db, "personal".into()).unwrap();
        approval.grant(ModelCallKind::ChatTurn, [mem_ref.clone(), sum_ref.clone()]);
        assert_eq!(
            approval.authorize_model_call(
                &db,
                &request(
                    ModelCallKind::ChatTurn,
                    false,
                    vec![mem_ref.clone(), sum_ref.clone()]
                )
            ),
            GateDecision::Allow
        );

        call(
            &mut db,
            json!({
                "action": "forget",
                "scope_id": "personal",
                "op_id": "forget-op",
                "memory_id": mem,
                "expected_version": 1
            }),
        );

        assert_eq!(
            approval
                .authorize_model_call(&db, &request(ModelCallKind::ChatTurn, false, vec![sum_ref])),
            GateDecision::Deny {
                reason: "summaryInvalidated"
            }
        );
        assert_eq!(
            approval
                .authorize_model_call(&db, &request(ModelCallKind::ChatTurn, false, vec![mem_ref])),
            GateDecision::Deny {
                reason: "sourceUnavailable"
            }
        );
    }

    #[test]
    fn local_model_allows_verified_sources_but_still_blocks_purged_summary() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();
        let mem = seed_memory(&mut db, "local-1", "Local secret");
        seed_summary(&db, "S-local", &mem);

        let mem_ref = SourceRef::Memory {
            scope_id: "personal".into(),
            id: mem.clone(),
            version: 1,
        };
        let sum_ref = SourceRef::Summary {
            id: "S-local".into(),
        };

        let approval = RunApproval::capture(&db, "personal".into()).unwrap();
        assert_eq!(
            approval.authorize_model_call(
                &db,
                &request(
                    ModelCallKind::ChatTurn,
                    true,
                    vec![mem_ref.clone(), sum_ref.clone()]
                )
            ),
            GateDecision::Allow
        );

        call(
            &mut db,
            json!({
                "action": "forget",
                "scope_id": "personal",
                "op_id": "local-forget",
                "memory_id": mem,
                "expected_version": 1
            }),
        );

        assert_eq!(
            approval
                .authorize_model_call(&db, &request(ModelCallKind::ChatTurn, true, vec![sum_ref])),
            GateDecision::Deny {
                reason: "summaryInvalidated"
            }
        );
        assert_eq!(
            approval
                .authorize_model_call(&db, &request(ModelCallKind::ChatTurn, true, vec![mem_ref])),
            GateDecision::Deny {
                reason: "sourceUnavailable"
            }
        );
    }
}
