CREATE TABLE memory_scopes(
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('personal','global','project')),
    label TEXT NOT NULL CHECK(length(trim(label))>0),
    visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('local_only','private','shared')),
    revision INTEGER NOT NULL DEFAULT 1
);
INSERT INTO memory_scopes(id,kind,label) VALUES('personal','personal','Personal');

CREATE TABLE memories(
    row_id INTEGER PRIMARY KEY,
    id TEXT UNIQUE NOT NULL CHECK(length(id)>0),
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    kind TEXT NOT NULL CHECK(kind IN ('decision','preference','event')),
    semantic_key TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    assertion_type TEXT NOT NULL CHECK(assertion_type IN ('user_stated','observed','inferred','suggested')),
    confirmation TEXT NOT NULL DEFAULT 'pending' CHECK(confirmation IN ('pending','confirmed','rejected')),
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded','expired','withdrawn','forgotten')),
    visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('local_only','private','shared')),
    version INTEGER NOT NULL DEFAULT 1,
    supersedes_id TEXT REFERENCES memories(id),
    first_seen_at INTEGER,
    last_seen_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX memory_lookup ON memories(scope_id,status,confirmation,kind,updated_at);
CREATE UNIQUE INDEX current_claim ON memories(scope_id,kind,semantic_key)
    WHERE status='active' AND confirmation='confirmed' AND semantic_key IS NOT NULL;

CREATE TABLE memory_sources(
    id TEXT PRIMARY KEY NOT NULL,
    scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
    kind TEXT NOT NULL,
    native_key TEXT NOT NULL,
    revision TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('local_only','private','shared')),
    state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','removed')),
    chat INTEGER, step INTEGER,
    FOREIGN KEY(chat,step) REFERENCES turns(chat,step) ON DELETE CASCADE,
    CHECK(kind!='turn' OR (chat IS NOT NULL AND step IS NOT NULL)),
    UNIQUE(scope_id,kind,native_key,revision)
);
CREATE TABLE memory_evidence(
    id TEXT PRIMARY KEY NOT NULL,
    memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES memory_sources(id) ON DELETE CASCADE,
    locator TEXT NOT NULL CHECK(json_valid(locator)),
    actor_kind TEXT NOT NULL,
    agent_id TEXT, session_id TEXT,
    fingerprint TEXT NOT NULL,
    observed_at INTEGER,
    UNIQUE(memory_id,fingerprint)
);
CREATE INDEX evidence_origin ON memory_evidence(source_id);
CREATE TRIGGER check_scope BEFORE INSERT ON memory_evidence
WHEN (SELECT scope_id FROM memories WHERE id=new.memory_id)
    IS NOT (SELECT scope_id FROM memory_sources WHERE id=new.source_id)
BEGIN SELECT RAISE(ABORT,'scope mismatch'); END;

CREATE TABLE memory_events(
    memory_id TEXT PRIMARY KEY NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    start_date TEXT, end_date TEXT, due_date TEXT, zone TEXT,
    route_open INTEGER CHECK(route_open IN (0,1)),
    asked_at INTEGER CHECK(asked_at>=0),
    CHECK((start_date IS NULL AND end_date IS NULL) OR
          (start_date IS NOT NULL AND end_date IS NOT NULL AND start_date<=end_date AND due_date IS NULL)),
    CHECK((start_date IS NULL AND due_date IS NULL) OR zone IS NOT NULL)
);

CREATE VIRTUAL TABLE memories_fts USING fts5(title,body,tokenize='trigram');
CREATE TRIGGER memory_insert AFTER INSERT ON memories
WHEN new.status='active' AND new.confirmation='confirmed'
BEGIN INSERT INTO memories_fts(rowid,title,body) VALUES(new.row_id,new.title,new.body); END;
CREATE TRIGGER memory_update AFTER UPDATE OF status,confirmation,title,body ON memories
BEGIN
    DELETE FROM memories_fts WHERE rowid=old.row_id;
    INSERT INTO memories_fts(rowid,title,body)
        SELECT new.row_id,new.title,new.body WHERE new.status='active' AND new.confirmation='confirmed';
END;
CREATE TRIGGER memory_delete AFTER DELETE ON memories
BEGIN DELETE FROM memories_fts WHERE rowid=old.row_id; END;
CREATE TRIGGER last_evidence AFTER DELETE ON memory_evidence
WHEN NOT EXISTS(SELECT 1 FROM memory_evidence WHERE memory_id=old.memory_id)
BEGIN DELETE FROM memories WHERE id=old.memory_id; END;
PRAGMA user_version=1;
