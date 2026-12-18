CREATE TABLE source_chunks(
 row_id INTEGER PRIMARY KEY,
 source_id TEXT NOT NULL REFERENCES memory_sources(id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL,
 locator TEXT NOT NULL CHECK(json_valid(locator)),
 text TEXT NOT NULL,
 splitter_version INTEGER NOT NULL DEFAULT 1,
 UNIQUE(source_id,ordinal)
);
CREATE VIRTUAL TABLE source_chunks_fts USING fts5(text,tokenize='trigram');
ALTER TABLE memory_scopes ADD COLUMN source_seq INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER chunk_insert AFTER INSERT ON source_chunks BEGIN
 INSERT INTO source_chunks_fts(rowid,text) VALUES(new.row_id,new.text);
 UPDATE memory_scopes SET source_seq=source_seq+1 WHERE id=(SELECT scope_id FROM memory_sources WHERE id=new.source_id);
END;
CREATE TRIGGER chunk_delete AFTER DELETE ON source_chunks BEGIN
 DELETE FROM source_chunks_fts WHERE rowid=old.row_id;
END;
CREATE TRIGGER chunk_update AFTER UPDATE OF text ON source_chunks BEGIN
 UPDATE source_chunks_fts SET text=new.text WHERE rowid=new.row_id;
 UPDATE memory_scopes SET source_seq=source_seq+1 WHERE id=(SELECT scope_id FROM memory_sources WHERE id=new.source_id);
END;
CREATE TRIGGER chunk_source_deleted BEFORE DELETE ON memory_sources WHEN old.kind IN ('material','wiki') BEGIN
 UPDATE memory_scopes SET source_seq=source_seq+1 WHERE id=old.scope_id;
END;
CREATE TRIGGER chunk_source_revoked AFTER UPDATE OF state ON memory_sources WHEN new.state='removed' BEGIN
 DELETE FROM source_chunks WHERE source_id=new.id;
 UPDATE memory_scopes SET source_seq=source_seq+1 WHERE id=new.scope_id;
END;
PRAGMA user_version=3;
