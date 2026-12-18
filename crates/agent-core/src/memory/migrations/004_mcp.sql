CREATE TABLE mcp_grants(
 id TEXT PRIMARY KEY, scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
 token_hash TEXT NOT NULL UNIQUE, client TEXT NOT NULL,
 can_read INTEGER NOT NULL, can_suggest INTEGER NOT NULL,
 created INTEGER NOT NULL, CHECK(can_read OR can_suggest)
);
CREATE TABLE mcp_shares(
 scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
 kind TEXT NOT NULL CHECK(kind IN ('memory','document')),
 item TEXT NOT NULL, revision TEXT NOT NULL,
 PRIMARY KEY(scope_id,kind,item)
);
CREATE TRIGGER mcp_unshare_source AFTER DELETE ON memory_sources BEGIN
 DELETE FROM mcp_shares WHERE kind='document' AND item=old.id;
END;
CREATE TRIGGER mcp_unshare_memory AFTER UPDATE OF version,status,confirmation,visibility ON memories BEGIN
 DELETE FROM mcp_shares WHERE kind='memory' AND item=old.id;
END;
CREATE TRIGGER mcp_scope_closed AFTER UPDATE OF visibility ON memory_scopes WHEN new.visibility!='shared' BEGIN
 DELETE FROM mcp_grants WHERE scope_id=new.id;
 DELETE FROM mcp_shares WHERE scope_id=new.id;
END;
CREATE TRIGGER mcp_source_restricted AFTER UPDATE OF visibility,state ON memory_sources
 WHEN new.visibility='local_only' OR new.state!='active' BEGIN
 DELETE FROM mcp_shares WHERE kind='memory' AND item IN
   (SELECT memory_id FROM memory_evidence WHERE source_id=new.id);
 DELETE FROM mcp_shares WHERE kind='document' AND item IN
   (SELECT id FROM memory_sources WHERE kind='material' AND native_key=new.native_key AND new.kind='material');
END;
PRAGMA user_version=4;
