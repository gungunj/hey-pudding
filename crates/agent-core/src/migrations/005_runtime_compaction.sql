CREATE TABLE session_summaries(
    id TEXT PRIMARY KEY,
    chat INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    start_step INTEGER NOT NULL,
    end_step INTEGER NOT NULL,
    parent_summary_id TEXT REFERENCES session_summaries(id),
    body TEXT NOT NULL,
    token_estimate INTEGER NOT NULL,
    model TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('active','stale','purged')),
    invalidation_reason TEXT,
    created_at INTEGER NOT NULL DEFAULT(unixepoch()),
    invalidated_at INTEGER,
    CHECK(start_step<=end_step)
);
CREATE INDEX idx_session_summaries_chat_active
    ON session_summaries(chat,status,end_step DESC);
CREATE TABLE summary_sources(
    summary_id TEXT NOT NULL REFERENCES session_summaries(id) ON DELETE CASCADE,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('turn','memory','wiki','material')),
    source_id TEXT NOT NULL,
    source_version TEXT,
    PRIMARY KEY(summary_id,source_kind,source_id)
);
CREATE INDEX idx_summary_sources_lookup
    ON summary_sources(source_kind,source_id);
CREATE TRIGGER summary_purge_forgotten_memory AFTER UPDATE OF status ON memories
 WHEN new.status='forgotten' BEGIN
 UPDATE session_summaries
  SET status='purged',body='',invalidation_reason='memory_forgotten',invalidated_at=unixepoch()
  WHERE id IN (SELECT summary_id FROM summary_sources WHERE source_kind='memory' AND source_id=new.id);
END;
CREATE TRIGGER summary_stale_updated_memory AFTER UPDATE OF status,version,body,title ON memories
 WHEN new.status='superseded' OR (new.status='active' AND old.version!=new.version) BEGIN
 UPDATE session_summaries
  SET status='stale',invalidation_reason='source_updated',invalidated_at=unixepoch()
  WHERE status='active'
   AND id IN (SELECT summary_id FROM summary_sources WHERE source_kind='memory' AND source_id=new.id);
END;
CREATE TRIGGER summary_purge_deleted_material AFTER DELETE ON materials BEGIN
 UPDATE session_summaries
  SET status='purged',body='',invalidation_reason='material_deleted',invalidated_at=unixepoch()
  WHERE id IN (SELECT summary_id FROM summary_sources WHERE source_kind='material' AND source_id=old.id);
END;
CREATE TRIGGER summary_purge_restricted_source AFTER UPDATE OF state,visibility ON memory_sources
 WHEN new.state!='active' OR new.visibility='local_only' BEGIN
 UPDATE session_summaries
  SET status='purged',body='',invalidation_reason='source_restricted',invalidated_at=unixepoch()
  WHERE id IN (
   SELECT summary_id FROM summary_sources
   WHERE (new.kind='turn' AND source_kind='turn' AND source_id=new.native_key)
      OR (new.kind='material' AND source_kind='material' AND source_id=new.native_key)
  );
END;
PRAGMA user_version=5;
