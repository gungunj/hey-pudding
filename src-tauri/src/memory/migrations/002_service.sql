ALTER TABLE memory_scopes ADD COLUMN salt TEXT;
UPDATE memory_scopes SET salt=hex(randomblob(32));
INSERT INTO memory_scopes(id,kind,label,salt) VALUES('global','global','Global',hex(randomblob(32)));
ALTER TABLE chats ADD COLUMN scope_id TEXT NOT NULL DEFAULT 'personal';
ALTER TABLE memories ADD COLUMN reason TEXT;
ALTER TABLE memory_sources ADD COLUMN suppression_key TEXT;
CREATE TABLE memory_changes(
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 op_id TEXT NOT NULL, scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
 caller_id TEXT NOT NULL, request_digest TEXT NOT NULL, action TEXT NOT NULL,
 affected_ids TEXT NOT NULL CHECK(json_valid(affected_ids)),
 versions TEXT NOT NULL CHECK(json_valid(versions)),
 result TEXT NOT NULL CHECK(json_valid(result)),
 inverse TEXT CHECK(json_valid(inverse)), created_at INTEGER NOT NULL,
 UNIQUE(scope_id,caller_id,op_id)
);
CREATE UNIQUE INDEX create_once ON memory_changes(caller_id,op_id) WHERE action='create_scope';
CREATE INDEX scope_log ON memory_changes(scope_id,seq);
CREATE TABLE memory_suppressions(
 scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
 origin_digest TEXT NOT NULL, locator_digest TEXT NOT NULL, claim_digest TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('rejected','forgotten')), created_at INTEGER NOT NULL,
 PRIMARY KEY(scope_id,origin_digest,locator_digest,claim_digest)
);
DROP TRIGGER last_evidence;
CREATE TRIGGER source_lost BEFORE DELETE ON memory_sources BEGIN
 DELETE FROM memory_suppressions WHERE scope_id=old.scope_id AND origin_digest=old.suppression_key;
 UPDATE memories SET version=version+1,updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER),
   (first_seen_at,last_seen_at)=(SELECT min(observed_at),max(observed_at) FROM memory_evidence e
        WHERE e.memory_id=memories.id AND e.source_id<>old.id),
   status=CASE WHEN EXISTS(SELECT 1 FROM memory_evidence e WHERE e.memory_id=memories.id AND e.source_id<>old.id)
     THEN status ELSE 'withdrawn' END
   WHERE id IN (SELECT memory_id FROM memory_evidence WHERE source_id=old.id) AND status!='forgotten';
 UPDATE memory_changes SET inverse=NULL WHERE scope_id=old.scope_id AND inverse IS NOT NULL AND EXISTS(
   SELECT 1 FROM json_each(affected_ids) j JOIN memory_evidence e ON e.memory_id=j.value WHERE e.source_id=old.id);
 INSERT INTO memory_changes(op_id,scope_id,caller_id,request_digest,action,affected_ids,versions,result,created_at)
   SELECT hex(randomblob(16)),old.scope_id,'host','','source_removed',json_group_array(m.id),
     json_group_object(m.id,m.version),'{}',CAST(unixepoch('subsec')*1000 AS INTEGER)
   FROM memories m JOIN memory_evidence e ON e.memory_id=m.id WHERE e.source_id=old.id HAVING count(*)>0;
 DELETE FROM memory_events WHERE memory_id IN (SELECT id FROM memories WHERE status='withdrawn'
    AND id IN (SELECT memory_id FROM memory_evidence WHERE source_id=old.id));
 UPDATE memories SET title='',body='',reason=NULL WHERE status='withdrawn'
    AND id IN (SELECT memory_id FROM memory_evidence WHERE source_id=old.id);
END;
CREATE TRIGGER material_changed AFTER UPDATE OF body ON materials WHEN old.body!=new.body BEGIN
 DELETE FROM memory_sources WHERE kind='material' AND native_key=old.id;
END;
CREATE TRIGGER material_lost AFTER DELETE ON materials BEGIN
 DELETE FROM memory_sources WHERE kind='material' AND native_key=old.id;
END;
CREATE TRIGGER wiki_lost AFTER DELETE ON wiki_revisions BEGIN
 DELETE FROM memory_sources WHERE kind='wiki' AND native_key=old.page AND revision=CAST(old.version AS TEXT);
END;
PRAGMA user_version=2;
