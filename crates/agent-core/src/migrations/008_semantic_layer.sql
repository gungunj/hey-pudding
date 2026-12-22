CREATE TABLE wiki_pages(
    page_id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL DEFAULT 'personal' REFERENCES memory_scopes(id),
    title TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL DEFAULT(unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT(unixepoch())
);

CREATE TABLE entities(
    id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    entity_kind TEXT NOT NULL CHECK(entity_kind IN ('concept','product_model','personal_instance','project','person','other')),
    canonical_name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded','removed')),
    created_at INTEGER NOT NULL DEFAULT(unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE UNIQUE INDEX idx_entities_scope_kind_name
    ON entities(scope_id,entity_kind,lower(canonical_name))
    WHERE status='active';

CREATE TABLE entity_aliases(
    entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    alias TEXT NOT NULL,
    PRIMARY KEY(entity_id,alias)
);
CREATE INDEX idx_entity_aliases_lookup ON entity_aliases(lower(alias));

CREATE TABLE semantic_mentions(
    id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    source_kind TEXT NOT NULL CHECK(source_kind IN ('memory','wiki','material','turn')),
    source_id TEXT NOT NULL,
    surface TEXT NOT NULL,
    entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
    binding_origin TEXT NOT NULL CHECK(binding_origin IN ('explicit','user','inferred')),
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX idx_semantic_mentions_source ON semantic_mentions(scope_id,source_kind,source_id);

CREATE TABLE topics(
    id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    label TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
    updated_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE UNIQUE INDEX idx_topics_scope_label ON topics(scope_id,lower(label));

CREATE TABLE topic_members(
    topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    target_kind TEXT NOT NULL CHECK(target_kind IN ('memory','wiki','material','entity')),
    target_id TEXT NOT NULL,
    origin TEXT NOT NULL CHECK(origin IN ('explicit','auto')),
    PRIMARY KEY(topic_id,target_kind,target_id)
);
CREATE INDEX idx_topic_members_target ON topic_members(target_kind,target_id);

CREATE TABLE knowledge_edges(
    id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    src_kind TEXT NOT NULL CHECK(src_kind IN ('memory','wiki','material','source','entity')),
    src_id TEXT NOT NULL,
    dst_kind TEXT NOT NULL CHECK(dst_kind IN ('memory','wiki','material','source','entity')),
    dst_id TEXT NOT NULL,
    relation TEXT NOT NULL CHECK(relation IN ('evidenced_by','links_to','relates_to','depends_on','supersedes','conflicts_with')),
    origin TEXT NOT NULL CHECK(origin IN ('deterministic','user','suggested')),
    evidence_id TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','rejected','removed')),
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX idx_knowledge_edges_src ON knowledge_edges(scope_id,src_kind,src_id,status);
CREATE INDEX idx_knowledge_edges_dst ON knowledge_edges(scope_id,dst_kind,dst_id,status);

CREATE TABLE derivations(
    id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    artifact_kind TEXT NOT NULL CHECK(artifact_kind IN ('memory','wiki','material','turn','summary')),
    artifact_id TEXT NOT NULL,
    artifact_version TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('memory','wiki','material','turn','summary')),
    source_id TEXT NOT NULL,
    source_version TEXT NOT NULL,
    method TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'primary',
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','invalidated')),
    created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX idx_derivations_artifact ON derivations(scope_id,artifact_kind,artifact_id,artifact_version,status);
CREATE INDEX idx_derivations_source ON derivations(scope_id,source_kind,source_id,status);

-- Same-transaction cascade cleanup on memory forget and material deletion.
CREATE TRIGGER semantic_cleanup_forgotten_memory AFTER UPDATE OF status ON memories
 WHEN new.status='forgotten' BEGIN
    DELETE FROM knowledge_edges
     WHERE scope_id=new.scope_id
       AND ((src_kind='memory' AND src_id=new.id)
         OR (dst_kind='memory' AND dst_id=new.id)
         OR evidence_id=new.id);
    DELETE FROM topic_members WHERE target_kind='memory' AND target_id=new.id;
    DELETE FROM semantic_mentions
     WHERE scope_id=new.scope_id AND source_kind='memory' AND source_id=new.id;
    UPDATE derivations SET status='invalidated'
     WHERE scope_id=new.scope_id
       AND ((artifact_kind='memory' AND artifact_id=new.id)
         OR (source_kind='memory' AND source_id=new.id));
END;

CREATE TRIGGER semantic_cleanup_deleted_material AFTER DELETE ON materials BEGIN
    DELETE FROM knowledge_edges
     WHERE (src_kind='material' AND src_id=old.id)
        OR (dst_kind='material' AND dst_id=old.id)
        OR evidence_id=old.id;
    DELETE FROM topic_members WHERE target_kind='material' AND target_id=old.id;
    DELETE FROM semantic_mentions WHERE source_kind='material' AND source_id=old.id;
    UPDATE derivations SET status='invalidated'
     WHERE (artifact_kind='material' AND artifact_id=old.id)
        OR (source_kind='material' AND source_id=old.id);
END;

PRAGMA user_version=8;
