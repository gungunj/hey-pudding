CREATE TABLE IF NOT EXISTS workspace(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    revision INTEGER NOT NULL,
    state TEXT NOT NULL
);
INSERT OR IGNORE INTO workspace VALUES(1,0,'{}');
CREATE TABLE IF NOT EXISTS materials(
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    body BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS vault(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    root TEXT NOT NULL,
    identity TEXT NOT NULL,
    token TEXT NOT NULL,
    skipped INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS vault_files(
    source TEXT PRIMARY KEY REFERENCES materials(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS vault_exports(
    page TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    hash TEXT NOT NULL,
    updated INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TABLE IF NOT EXISTS wiki_revisions(
    page TEXT NOT NULL,
    version INTEGER NOT NULL,
    body TEXT NOT NULL,
    created INTEGER NOT NULL DEFAULT(unixepoch()),
    PRIMARY KEY(page,version)
);
CREATE TABLE IF NOT EXISTS wiki(
    source TEXT PRIMARY KEY REFERENCES materials(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    entries TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chats(
    id INTEGER PRIMARY KEY,
    draft TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS turns(
    chat INTEGER REFERENCES chats(id) ON DELETE CASCADE,
    step INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(chat,step)
);
