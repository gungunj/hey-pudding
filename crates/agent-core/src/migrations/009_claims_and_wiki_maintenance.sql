-- v4 Phase 4A & 4B: Structured claim metadata and continuous Wiki maintenance tables.

CREATE TABLE claim_details(
    memory_id TEXT PRIMARY KEY NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    subject TEXT NOT NULL,
    predicate TEXT NOT NULL,
    value TEXT NOT NULL,
    condition_text TEXT NOT NULL DEFAULT '',
    speaker_attribution TEXT NOT NULL DEFAULT 'user'
        CHECK(speaker_attribution IN ('user','third_party','assistant','fictional')),
    epistemic_modality TEXT NOT NULL DEFAULT 'confirmed'
        CHECK(epistemic_modality IN ('occurred','intended','open','confirmed','inferred')),
    lifecycle TEXT NOT NULL DEFAULT 'durable_conditional'
        CHECK(lifecycle IN ('durable_conditional','event_instance','open_issue','preference','derived_observation')),
    entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL DEFAULT(unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX idx_claim_details_lookup
    ON claim_details(scope_id,lower(subject),lower(predicate),lower(condition_text));

-- Zero-leak forget: clear structured claim metadata in the same transaction.
CREATE TRIGGER claim_cleanup_forgotten_memory AFTER UPDATE OF status ON memories
 WHEN new.status='forgotten' BEGIN
    DELETE FROM claim_details WHERE memory_id=new.id;
END;

-- Minimal local review clues emitted by read-only retrieval (never stores raw prompt/reply text).
CREATE TABLE wiki_review_clues(
    id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    page_id TEXT NOT NULL REFERENCES wiki_pages(page_id) ON DELETE CASCADE,
    base_version INTEGER NOT NULL,
    evidence_ref TEXT NOT NULL,
    issue_type TEXT NOT NULL CHECK(issue_type IN ('omission','conflict','source_updated')),
    rule_version TEXT NOT NULL DEFAULT 'v1',
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','invalidated')),
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX idx_wiki_review_clues_page ON wiki_review_clues(scope_id,page_id,status);

-- Targeted diff drafts with manual-edit protection and base-version conflict checks.
CREATE TABLE wiki_maintenance_proposals(
    id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    page_id TEXT NOT NULL REFERENCES wiki_pages(page_id) ON DELETE CASCADE,
    base_version INTEGER NOT NULL,
    issue_type TEXT NOT NULL CHECK(issue_type IN ('omission','conflict','source_updated')),
    evidence_ref TEXT NOT NULL,
    evidence_version TEXT NOT NULL,
    section_anchor TEXT NOT NULL DEFAULT '',
    original_excerpt TEXT NOT NULL,
    proposed_diff TEXT NOT NULL,
    manual_protected INTEGER NOT NULL DEFAULT 1 CHECK(manual_protected IN (0,1)),
    retry_count INTEGER NOT NULL DEFAULT 0 CHECK(retry_count>=0 AND retry_count<=1),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','applied','rejected','stale','invalidated')),
    created_at INTEGER NOT NULL DEFAULT(unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX idx_wiki_proposals_page ON wiki_maintenance_proposals(scope_id,page_id,status);
CREATE INDEX idx_wiki_proposals_evidence ON wiki_maintenance_proposals(scope_id,evidence_ref,status);

-- Rejection suppression keyed by (scope_id, page_id, issue_type, evidence_version).
CREATE TABLE wiki_rejected_notices(
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    page_id TEXT NOT NULL REFERENCES wiki_pages(page_id) ON DELETE CASCADE,
    issue_type TEXT NOT NULL CHECK(issue_type IN ('omission','conflict','source_updated')),
    evidence_version TEXT NOT NULL,
    rejected_at INTEGER NOT NULL DEFAULT(unixepoch()),
    PRIMARY KEY(scope_id,page_id,issue_type,evidence_version)
);

-- Synchronous invalidation propagation when underlying memories or materials are withdrawn.
CREATE TRIGGER wiki_maint_invalidate_forgotten_memory AFTER UPDATE OF status ON memories
 WHEN new.status='forgotten' BEGIN
    UPDATE wiki_review_clues SET status='invalidated'
     WHERE scope_id=new.scope_id AND evidence_ref=('memory:' || new.id) AND status='open';
    UPDATE wiki_maintenance_proposals SET status='invalidated', updated_at=unixepoch()
     WHERE scope_id=new.scope_id AND evidence_ref=('memory:' || new.id) AND status='pending';
END;

CREATE TRIGGER wiki_maint_invalidate_deleted_material AFTER DELETE ON materials BEGIN
    UPDATE wiki_review_clues SET status='invalidated'
     WHERE evidence_ref=('material:' || old.id) AND status='open';
    UPDATE wiki_maintenance_proposals SET status='invalidated', updated_at=unixepoch()
     WHERE evidence_ref=('material:' || old.id) AND status='pending';
END;

PRAGMA user_version=9;
