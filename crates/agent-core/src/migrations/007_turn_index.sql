CREATE TABLE turn_index(
    row_id INTEGER PRIMARY KEY,
    chat INTEGER NOT NULL,
    step INTEGER NOT NULL,
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    question TEXT NOT NULL,
    created_at INTEGER,
    UNIQUE(chat,step),
    FOREIGN KEY(chat,step) REFERENCES turns(chat,step) ON DELETE CASCADE
);
CREATE INDEX idx_turn_index_scope ON turn_index(scope_id,chat DESC,step DESC);
CREATE VIRTUAL TABLE turn_index_fts USING fts5(question,tokenize='trigram');
CREATE TRIGGER turn_index_insert AFTER INSERT ON turn_index BEGIN
    INSERT INTO turn_index_fts(rowid,question) VALUES(new.row_id,new.question);
END;
CREATE TRIGGER turn_index_delete AFTER DELETE ON turn_index BEGIN
    DELETE FROM turn_index_fts WHERE rowid=old.row_id;
END;
CREATE TRIGGER turn_index_update AFTER UPDATE OF question ON turn_index BEGIN
    UPDATE turn_index_fts SET question=new.question WHERE rowid=new.row_id;
END;
CREATE TRIGGER turns_index_after_insert AFTER INSERT ON turns
 WHEN coalesce(json_extract(new.body,'$.noRecord'),0)=0
  AND trim(coalesce(json_extract(new.body,'$.question'),''))!='' BEGIN
    INSERT OR REPLACE INTO turn_index(chat,step,scope_id,question,created_at)
    SELECT new.chat,new.step,c.scope_id,trim(json_extract(new.body,'$.question')),json_extract(new.body,'$.created')
    FROM chats c WHERE c.id=new.chat;
END;
CREATE TRIGGER turns_index_after_update AFTER UPDATE ON turns BEGIN
    DELETE FROM turn_index WHERE chat=old.chat AND step=old.step;
    INSERT OR REPLACE INTO turn_index(chat,step,scope_id,question,created_at)
    SELECT new.chat,new.step,c.scope_id,trim(json_extract(new.body,'$.question')),json_extract(new.body,'$.created')
    FROM chats c
    WHERE c.id=new.chat
      AND coalesce(json_extract(new.body,'$.noRecord'),0)=0
      AND trim(coalesce(json_extract(new.body,'$.question'),''))!='';
END;
CREATE TRIGGER chats_scope_update AFTER UPDATE OF scope_id ON chats BEGIN
    UPDATE turn_index SET scope_id=new.scope_id WHERE chat=new.id;
END;
PRAGMA user_version=7;
