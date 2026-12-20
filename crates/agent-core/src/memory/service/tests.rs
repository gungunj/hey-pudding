use super::*;
use crate::storage::open;
fn call(db: &mut Connection, r: V) -> V {
    execute(db, &r).unwrap_or_else(|e| panic!("{r}: {e:?}"))
}
fn claim(s: &str) -> V {
    json!({"action":"store","scope_id":s,"op_id":"w1","kind":"decision","title":"数据库","semantic_key":"db.engine","body":"离线 SQLite"})
}
fn inspect(db: &mut Connection, id: &V) -> V {
    call(
        db,
        json!({"action":"inspect","scope_id":"personal","memory_id":id}),
    )
}

#[test]
fn retry_merge_delete_forget_and_rebuild() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = open(dir.path()).unwrap();
    let mut r = claim("personal");
    let first = call(&mut db, r.clone());
    let id = &first["memory_id"];
    r["tool_call_id"] = json!("another");
    for _ in 0..3 {
        let replay = call(&mut db, r.clone());
        assert_eq!(replay["seq"], first["seq"]);
        assert_eq!(replay["replayed"], true);
    }
    r["body"] = json!("tampered");
    assert_eq!(execute(&mut db, &r).unwrap_err().code, "operationConflict");
    db.execute(
        "INSERT INTO materials VALUES('doc','requirements.md','text',?)",
        [b"SQLite"],
    )
    .unwrap();
    r = claim("personal");
    r["op_id"] = json!("second");
    r["origin"] = json!({"kind":"material","native_key":"doc","revision":format!("{:x}",Sha256::digest("SQLite")),"locator":{"start":0,"end":6}});
    let second = call(&mut db, r.clone());
    assert_eq!(second["outcome"], "evidence_added");
    assert!(outbound::eligible(&db, "personal", id.as_str().unwrap()).is_err());
    r["op_id"] = json!("third");
    assert_eq!(call(&mut db, r.clone())["outcome"], "duplicate");
    assert_eq!(
        inspect(&mut db, id)["evidence"].as_array().unwrap().len(),
        2
    );
    for q in ["数据库", "离线", "SQLite", "db.engine"] {
        let v = call(
            &mut db,
            json!({"action":"fetch","scope_id":"personal","query":q}),
        );
        assert_eq!(v["hits"][0]["citations"].as_array().unwrap().len(), 2);
    }
    db.execute("DELETE FROM materials", []).unwrap();
    let detail = inspect(&mut db, id);
    assert_eq!(detail["evidence"].as_array().unwrap().len(), 1);
    assert_eq!(detail["memory"]["version"], 3);
    assert_eq!(detail["history"][0]["action"], "source_removed");
    call(
        &mut db,
        json!({"action":"forget","scope_id":"personal","op_id":"forget","memory_id":id,"expected_version":3}),
    );
    drop(db);
    let mut db = open(dir.path()).unwrap();
    db.execute_batch("DELETE FROM memories_fts; INSERT INTO memories_fts(rowid,title,body) SELECT row_id,title,body FROM memories WHERE status='active' AND confirmation='confirmed'").unwrap();
    assert_eq!(
        call(&mut db, json!({"action":"fetch","scope_id":"personal"}))["hits"],
        json!([])
    );
    assert_eq!(
        execute(
            &mut db,
            &json!({"action":"inspect","scope_id":"personal","memory_id":id})
        )
        .unwrap_err()
        .code,
        "unavailable"
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM memory_suppressions", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}
#[test]
fn concurrent_correction_then_undo() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = open(dir.path()).unwrap();
    let id = call(&mut db, claim("personal"))["memory_id"].clone();
    let edit = json!({"action":"correct","scope_id":"personal","memory_id":id,"expected_version":1,"body":"PostgreSQL","title":"Database"});
    let gate = std::sync::Arc::new(std::sync::Barrier::new(2));
    let handles: Vec<_> = (0..2)
        .map(|i| {
            let mut c = open(dir.path()).unwrap();
            let mut r = edit.clone();
            let g = gate.clone();
            std::thread::spawn(move || {
                r["op_id"] = json!(format!("edit{i}"));
                g.wait();
                execute(&mut c, &r)
            })
        })
        .collect();
    let mut res: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    res.sort_by_key(|v| v.is_ok());
    assert_eq!(res.remove(0).unwrap_err().code, "versionConflict");
    let ok = res.remove(0).unwrap();
    let new = &ok["memory_id"];
    assert_eq!(inspect(&mut db, new)["memory"]["supersedes_id"], id);
    let current = call(&mut db, json!({"action":"fetch","scope_id":"personal"}));
    assert_eq!(current["hits"].as_array().unwrap().len(), 1);
    assert_eq!(current["hits"][0]["memory_id"], *new);
    let mut undo = json!({"action":"undo","scope_id":"personal","op_id":"undo","target_seq":ok["seq"],"expected_versions":ok["versions"]});
    call(&mut db, undo.clone());
    undo["op_id"] = json!("undo2");
    assert_eq!(execute(&mut db, &undo).unwrap_err().code, "undoConflict");
    assert_eq!(inspect(&mut db, &id)["memory"]["version"], 3);
}
#[test]
fn permissions_conflicts_review_and_paging() {
    let d = tempfile::tempdir().unwrap();
    let mut db = open(d.path()).unwrap();
    let space = call(
        &mut db,
        json!({"action":"create_scope","op_id":"space","label":"Atlas"}),
    );
    let s = space["scope"]["id"].as_str().unwrap();
    let first = call(&mut db, claim(s));
    let mut r = claim(s);
    r["op_id"] = json!("w2");
    r["body"] = json!("different");
    let pending = call(&mut db, r);
    assert_eq!(pending["outcome"], "pending_conflict");
    assert_eq!(
        call(&mut db, json!({"action":"fetch","scope_id":s}))["hits"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let mut review = json!({"action":"fetch","scope_id":s,"purpose":"review","limit":1});
    let p = call(&mut db, review.clone());
    review["cursor"] = p["next_cursor"].clone();
    assert_ne!(
        p["hits"][0]["memory_id"],
        call(&mut db, review.clone())["hits"][0]["memory_id"]
    );
    call(
        &mut db,
        json!({"action":"update_scope","scope_id":s,"op_id":"policy","visibility":"local_only","expected_revision":1}),
    );
    assert_eq!(execute(&mut db, &review).unwrap_err().code, "cursorExpired");
    for req in [
        json!({"action":"inspect","scope_id":"global","memory_id":first["memory_id"]}),
        json!({"action":"fetch","scope_id":s,"caller_id":"spoof"}),
        json!({"action":"fetch","scope_id":"unknown"}),
    ] {
        assert!(execute(&mut db, &req).is_err())
    }
    call(
        &mut db,
        json!({"action":"reject","scope_id":s,"op_id":"reject","memory_id":pending["memory_id"],"expected_version":1}),
    );
    let changes = call(
        &mut db,
        json!({"action":"changes_since","scope_id":s,"after_seq":p["snapshot_seq"]}),
    );
    assert_eq!(changes["changes"].as_array().unwrap().len(), 2);
    assert_eq!(
        call(
            &mut db,
            json!({"action":"fetch","scope_id":s,"max_bytes":20})
        )["hits"],
        json!([])
    );
}

#[test]
fn host_rechecks_scope_dependencies_and_revoke_before_send() {
    use crate::context::Reference;
    let dir = tempfile::tempdir().unwrap();
    let mut db = open(dir.path()).unwrap();
    db.execute_batch(
        "INSERT INTO chats(id,draft) VALUES(0,''); UPDATE workspace SET state='{\"selected\":0}';",
    )
    .unwrap();
    let first = call(&mut db, claim("personal"));
    let id = &first["memory_id"];
    let refs = vec![Reference::Memory {
        category: "decision".into(),
        excerpt: "离线 SQLite".into(),
    }];
    let binding = json!({"chat":0,"scope_id":"personal","references":[{"id":id,"version":1,"scope_id":"personal"}]});
    let guard = outbound::bind(&db, &binding, &refs, &mut vec![]).unwrap();
    let forged = vec![Reference::Memory {
        category: "decision".into(),
        excerpt: "substitute".into(),
    }];
    assert!(outbound::bind(&db, &binding, &forged, &mut vec![]).is_err());
    assert!(execute_bound(
        &mut db,
        &json!({"action":"fetch","scope_id":"global"}),
        true
    )
    .is_err());
    assert!(execute_bound(&mut db, &claim("global"), true).is_err());
    call(
        &mut db,
        json!({"action":"update_scope","scope_id":"personal","op_id":"policy","expected_revision":1,"visibility":"local_only"}),
    );
    assert!(guard.check(&db).is_err());
    assert!(outbound::bind(&db, &binding, &refs, &mut vec![]).is_err());
    assert_eq!(
        call(&mut db, json!({"action":"fetch","scope_id":"personal"}))["hits"][0]["outbound"],
        false
    );
}

#[test]
fn pending_suggestion_versioned_events_and_undo_conflict() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = open(dir.path()).unwrap();
    db.execute_batch("INSERT INTO chats(id,draft) VALUES(0,''); INSERT INTO turns VALUES(0,0,'{\"question\":\"How?\",\"answer\":\"Review\"}');").unwrap();
    let origin = json!({"kind":"turn","native_key":"0:0","locator":{"role":"assistant"},"revision":format!("{:x}",Sha256::digest("Review"))});
    let stored = call(
        &mut db,
        json!({"action":"store","scope_id":"personal","op_id":"suggest","title":"Review","body":"Review","kind":"event","origin":origin}),
    );
    let id = &stored["memory_id"];
    assert_eq!(stored["confirmation"], "pending");
    assert_eq!(
        call(&mut db, json!({"action":"fetch","scope_id":"personal"}))["hits"],
        json!([])
    );
    let confirm = call(
        &mut db,
        json!({"action":"confirm","op_id":"confirm","scope_id":"personal","expected_version":1,"memory_id":id}),
    );
    let moved = call(
        &mut db,
        json!({"action":"reschedule","op_id":"move","scope_id":"personal","expected_version":2,"memory_id":id,"event":{"due_date":"2099-03-30","zone":"Asia/Shanghai"}}),
    );
    assert_eq!(moved["event"]["due_date"], "2099-03-30");
    let undo = |target: &V, op: &str| json!({"action":"undo","op_id":op,"scope_id":"personal","target_seq":target["seq"],"expected_versions":target["versions"]});
    assert_eq!(
        execute(&mut db, &undo(&confirm, "stale")).unwrap_err().code,
        "undoConflict"
    );
    call(&mut db, undo(&moved, "undo"));
    let detail = inspect(&mut db, id);
    assert_eq!(detail["memory"]["assertion_type"], "suggested");
    assert!(detail["memory"]["event"]["due_date"].is_null());
}

#[test]
fn scoped_turn_cannot_be_reused_and_rejected_evidence_is_suppressed() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = open(dir.path()).unwrap();
    db.execute_batch("INSERT INTO chats(id,draft) VALUES(0,''); INSERT INTO turns VALUES(0,0,'{\"question\":\"How?\",\"answer\":\"Review\"}');").unwrap();
    let origin = json!({"kind":"turn","native_key":"0:0","locator":{"role":"assistant"},"revision":format!("{:x}",Sha256::digest("Review"))});
    let mut r = json!({"action":"store","scope_id":"global","op_id":"suggest","title":"Review","body":"Review","kind":"decision","origin":origin});
    assert_eq!(execute(&mut db, &r).unwrap_err().code, "unavailable");
    r["scope_id"] = json!("personal");
    let id = call(&mut db, r.clone())["memory_id"].clone();
    call(
        &mut db,
        json!({"action":"reject","op_id":"reject","scope_id":"personal","expected_version":1,"memory_id":id}),
    );
    r["op_id"] = json!("retry");
    assert_eq!(execute(&mut db, &r).unwrap_err().code, "invalidState");
    db.execute("DELETE FROM chats", []).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM memory_suppressions", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn quoted_literal_budget_and_short_search() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = open(dir.path()).unwrap();
    let mut req = claim("personal");
    req["body"] = json!("SQLite \"OR\" 离线".repeat(40));
    call(&mut db, req);
    for q in ["\"OR\"", "离线", "SQLite"] {
        let response = call(
            &mut db,
            json!({"action":"fetch","scope_id":"personal","query":q,"max_bytes":512}),
        );
        assert_eq!(response["hits"].as_array().unwrap().len(), 1);
        assert!(response["hits"].to_string().len() <= 512);
        assert_eq!(response["truncated"], true);
    }
}

#[test]
fn expiration_removes_index_and_keeps_overdue_tasks() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = open(dir.path()).unwrap();
    for (op, event) in [
        (
            "past",
            json!({"start_date":"2000-01-01","end_date":"2000-01-02","zone":"Pacific/Auckland"}),
        ),
        (
            "overdue",
            json!({"due_date":"2000-01-01","zone":"Asia/Shanghai"}),
        ),
    ] {
        call(
            &mut db,
            json!({"action":"store","scope_id":"personal","op_id":op,"kind":"event","body":op,"title":op,"event":event}),
        );
    }
    let p = call(&mut db, json!({"action":"fetch","scope_id":"personal"}));
    assert_eq!(p["hits"].as_array().unwrap().len(), 1);
    assert_eq!(p["hits"][0]["title"], "overdue");
    assert_eq!(
        db.query_row("SELECT count(*) FROM memories_fts", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn busy_is_retryable_without_consuming_an_operation() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = open(dir.path()).unwrap();
    let mut b = open(dir.path()).unwrap();
    let lock = a
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    b.busy_timeout(std::time::Duration::from_millis(10))
        .unwrap();
    let error = execute(&mut b, &claim("personal")).unwrap_err();
    assert!(error.retryable);
    assert_eq!(error.code, "busy");
    drop(lock);
    assert_eq!(call(&mut b, claim("personal"))["replayed"], false);
}

#[test]
fn passages_scope_offsets_paging_and_removal() {
    let mut db = crate::storage::initialize(Connection::open_in_memory().unwrap()).unwrap();
    let text = "☀️\r\n离线 SQLite\n离线数据库\nSQLiteCloud";
    db.execute(
        "INSERT INTO materials VALUES('doc','需求.md','text',?)",
        [text.as_bytes()],
    )
    .unwrap();
    crate::memory::chunks::backfill(&db).unwrap();
    crate::memory::chunks::backfill(&db).unwrap();
    let q =
        json!({"action":"fetch","scope_id":"personal","target":"both","query":"离线","limit":2});
    call(&mut db, claim("personal"));
    let page = call(&mut db, q.clone());
    assert_eq!(page["hits"].as_array().unwrap().len(), 1);
    assert_eq!(
        page["passages"][0]["citation"]["locator"],
        json!({"start":14,"end":19})
    );
    let mut next = q.clone();
    next["cursor"] = page["next_cursor"].clone();
    assert_eq!(
        call(&mut db, next.clone())["passages"][0]["excerpt"],
        "离线 SQLite"
    );
    let source = json!({"action":"fetch","scope_id":"personal","target":"source","query":"SQLite"});
    assert_eq!(
        call(&mut db, source.clone())["passages"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let project = call(
        &mut db,
        json!({"action":"create_scope","op_id":"proj","label":"Atlas"}),
    );
    let s = project["scope"]["id"].as_str().unwrap();
    let mut scoped = source.clone();
    scoped["scope_id"] = json!(s);
    assert_eq!(call(&mut db, scoped.clone())["passages"], json!([]));
    let first = call(&mut db, claim(s));
    let mut second = claim(s);
    second["op_id"] = json!("add");
    second["origin"] = json!({"kind":"material","native_key":"doc","revision":format!("{:x}",Sha256::digest(text)),"locator":{"start":4,"end":13}});
    call(&mut db, second);
    assert_eq!(
        call(&mut db, scoped.clone())["passages"][0]["excerpt"],
        "离线 SQLite"
    );
    call(
        &mut db,
        json!({"action":"forget","scope_id":s,"op_id":"del","memory_id":first["memory_id"],"expected_version":2}),
    );
    assert_eq!(call(&mut db, scoped)["passages"], json!([]));
    db.execute("DELETE FROM materials", []).unwrap();
    assert_eq!(call(&mut db, source)["passages"], json!([]));
    assert_eq!(execute(&mut db, &next).unwrap_err().code, "cursorExpired");
    assert_eq!(
        db.query_row("SELECT count(*) FROM source_chunks_fts", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn passages_pdf_pages_unicode_and_literal_budget() {
    let mut db = crate::storage::initialize(Connection::open_in_memory().unwrap()).unwrap();
    db.execute(
        "INSERT INTO materials VALUES('pdf','notes.pdf','pdf',?)",
        [b"%PDF-1"],
    )
    .unwrap();
    let text = format!("开篇\x0c\x0c{}\n原文 \"OR\" 方案", "海".repeat(801));
    crate::memory::chunks::library(&db, "pdf", &text, true).unwrap();
    let q = json!({"action":"fetch","scope_id":"personal","target":"source","query":"海海海","max_bytes":500});
    let result = call(&mut db, q);
    let first = &result["passages"][0];
    assert_eq!(first["citation"]["locator"]["page"], 3);
    assert_eq!(first["citation"]["locator"]["start"], 4);
    assert_eq!(result["truncated"], true);
    assert!(result["passages"].to_string().len() <= 500);
    assert_eq!(
        first["excerpt"].as_str().unwrap().chars().count() as u64 + 4,
        first["citation"]["locator"]["end"].as_u64().unwrap()
    );
    let mut r = json!({"action":"fetch","scope_id":"personal","target":"source","query":"\"OR\""});
    assert_eq!(
        call(&mut db, r.clone())["passages"][0]["excerpt"],
        "原文 \"OR\" 方案"
    );
    crate::memory::chunks::library(&db, "pdf", "new version", true).unwrap();
    assert_eq!(call(&mut db, r.clone())["passages"], json!([]));
    r["personal_preferences"] = json!(true);
    assert!(execute(&mut db, &r).is_err());
}

#[test]
fn passages_backfill_v2_and_invalidate_edited_sources() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "PRAGMA foreign_keys=ON;
        CREATE TABLE workspace(revision INTEGER,state TEXT);
        INSERT INTO workspace VALUES(1,'{}');
        CREATE TABLE chats(id INTEGER PRIMARY KEY);
        CREATE TABLE turns(chat INTEGER,step INTEGER,PRIMARY KEY(chat,step));
        CREATE TABLE materials(id TEXT PRIMARY KEY,name TEXT,kind TEXT,body BLOB);
        CREATE TABLE wiki_revisions(page TEXT,version INTEGER,body TEXT);",
    )
    .unwrap();
    db.execute_batch(include_str!("../../migrations/001_schema.sql"))
        .unwrap();
    db.execute_batch(include_str!("../../migrations/002_service.sql"))
        .unwrap();
    db.execute(
        "INSERT INTO materials VALUES('doc','title','text',?)",
        [b"SQLite"],
    )
    .unwrap();
    crate::memory::initialize(&mut db).unwrap();
    crate::memory::initialize(&mut db).unwrap();
    let r = json!({"action":"fetch","scope_id":"personal","target":"source","query":"SQLite"});
    assert_eq!(
        call(&mut db, r.clone())["passages"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    db.execute("UPDATE materials SET body=?", [b"Postgres"])
        .unwrap();
    assert_eq!(call(&mut db, r.clone())["passages"], json!([]));
    crate::memory::chunks::backfill(&db).unwrap();
    assert_eq!(call(&mut db, r)["passages"], json!([]));
    let q = json!({"action":"fetch","scope_id":"personal","target":"source","query":"Postgres"});
    assert_eq!(call(&mut db, q)["passages"][0]["excerpt"], "Postgres");
}

#[test]
fn passages_do_not_cross_the_preferences_exception_or_revocation() {
    let mut db = crate::storage::initialize(Connection::open_in_memory().unwrap()).unwrap();
    let body = "Atlas\nAtlas\nAtlas";
    db.execute(
        "INSERT INTO materials VALUES('doc','atlas.md','text',?)",
        [body.as_bytes()],
    )
    .unwrap();
    crate::memory::chunks::library(&db, "doc", body, false).unwrap();
    let r = json!({"action":"fetch","scope_id":"personal","target":"source","query":"Atlas"});
    assert_eq!(
        execute_bound(&mut db, &r, true).unwrap()["passages"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    db.execute_batch(
        "INSERT INTO chats(id,draft,scope_id) VALUES(7,'','global');
        UPDATE workspace SET state=json_object('selected',7);",
    )
    .unwrap();
    let mut forged = r.clone();
    forged["personal_preferences"] = json!(true);
    forged["kinds"] = json!(["preference"]);
    assert_eq!(
        execute_bound(&mut db, &forged, true).unwrap_err().code,
        "unavailable"
    );
    db.execute("UPDATE memory_sources SET state='removed'", [])
        .unwrap();
    assert_eq!(call(&mut db, r)["passages"], json!([]));
    assert_eq!(
        db.query_row("SELECT count(*) FROM source_chunks_fts", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn pending_review_merges_across_agents_with_version_checks_and_undo() {
    let temp = tempfile::tempdir().unwrap();
    let mut db = open(temp.path()).unwrap();
    let old = call(
        &mut db,
        json!({"action":"store","op_id":"coast","scope_id":"personal","kind":"decision","title":"Coast","body":"going to the coast","visibility":"local_only"}),
    );
    for i in 0..6 {
        write::run(&db,&json!({"action":"store","op_id":format!("agent-{i}"),"client":"Test Agent","kind":"decision","body":format!("going to the coast for {i} days")}),"personal","mcp:synthetic",None).unwrap();
    }
    let mut query =
        json!({"action":"fetch","purpose":"review","pending_only":true,"scope_id":"personal"});
    let page = call(&mut db, query.clone());
    assert_eq!(page["pending_count"], 6);
    query["cursor"] = page["next_cursor"].clone();
    assert_eq!(call(&mut db, query)["hits"].as_array().unwrap().len(), 1);
    let id = &page["hits"][0]["memory_id"];
    let pair = inspect(&mut db, id);
    assert_eq!(pair["related"]["memory"]["id"], old["memory_id"]);
    assert_eq!(pair["evidence"][0]["native_key"], "Test Agent");
    let mut merge = json!({"action":"resolve_review","op_id":"merge","scope_id":"personal","memory_id":id,"expected_version":1,"related_id":old["memory_id"],"related_version":2,"choice":"merge","body":pair["memory"]["body"]});
    assert_eq!(
        execute(&mut db, &merge).unwrap_err().code,
        "versionConflict"
    );
    merge["related_version"] = json!(1);
    let merged = call(&mut db, merge.clone());
    assert_eq!(call(&mut db, merge)["replayed"], true);
    let detail = inspect(&mut db, &merged["memory_id"]);
    assert_eq!(detail["memory"]["visibility"], "local_only");
    assert_eq!(detail["evidence"].as_array().unwrap().len(), 2);
    assert_eq!(detail["memory"]["confirmation"], "confirmed");
    assert_eq!(inspect(&mut db, id)["memory"]["status"], "superseded");
    call(
        &mut db,
        json!({"action":"undo","scope_id":"personal","op_id":"undo-merge","target_seq":merged["seq"],"expected_versions":merged["versions"]}),
    );
    assert_eq!(inspect(&mut db, id)["memory"]["status"], "active");
    assert_eq!(
        inspect(&mut db, &old["memory_id"])["memory"]["status"],
        "active"
    );
    assert_eq!(
        inspect(&mut db, &merged["memory_id"])["memory"]["status"],
        "withdrawn"
    );
}

#[test]
fn keyed_conflict_can_be_kept_separately_or_dismissed_after_undo() {
    let temp = tempfile::tempdir().unwrap();
    let mut db = open(temp.path()).unwrap();
    let old = call(&mut db, claim("personal"));
    let mut r = claim("personal");
    r["op_id"] = json!("alternative");
    r["body"] = json!("Postgres");
    let new = call(&mut db, r);
    assert_eq!(
        inspect(&mut db, &new["memory_id"])["related"]["reason"],
        "conflict"
    );
    let mut resolve = json!({"action":"resolve_review","scope_id":"personal","op_id":"keep","memory_id":new["memory_id"],"expected_version":1,"related_id":old["memory_id"],"related_version":1,"choice":"separate"});
    let kept = call(&mut db, resolve.clone());
    assert_eq!(
        inspect(&mut db, &new["memory_id"])["memory"]["confirmation"],
        "confirmed"
    );
    call(
        &mut db,
        json!({"action":"undo","scope_id":"personal","op_id":"undo-keep","target_seq":kept["seq"],"expected_versions":kept["versions"]}),
    );
    resolve["expected_version"] = json!(3);
    resolve["op_id"] = json!("ignore");
    resolve["choice"] = json!("ignore");
    call(&mut db, resolve);
    assert_eq!(
        inspect(&mut db, &new["memory_id"])["memory"]["status"],
        "withdrawn"
    );
    assert_eq!(inspect(&mut db, &old["memory_id"])["memory"]["version"], 1);
    let page = call(
        &mut db,
        json!({"action":"fetch","scope_id":"personal","purpose":"review","pending_only":true}),
    );
    assert_eq!(page["pending_count"], 0);
    assert_eq!(page["hits"], json!([]));
}

#[test]
fn review_preserves_the_selected_event_schedule() {
    let temp = tempfile::tempdir().unwrap();
    let mut db = open(temp.path()).unwrap();
    let mut r = json!({"action":"store","kind":"event","scope_id":"personal","op_id":"first","title":"Atlas","body":"Submit Atlas","event":{"due_date":"2099-04-01","zone":"Asia/Shanghai"}});
    let first = call(&mut db, r.clone());
    r["event"]["due_date"] = json!("2099-04-02");
    r["op_id"] = json!("next");
    r["context_origins"] = json!([]);
    let second = call(&mut db, r);
    let id = &second["memory_id"];
    assert_eq!(inspect(&mut db, id)["related"]["reason"], "conflict");
    let merged = call(
        &mut db,
        json!({"action":"resolve_review","op_id":"select-date","scope_id":"personal","memory_id":id,"expected_version":1,"related_id":first["memory_id"],"related_version":1,"choice":"merge","body":"Submit Atlas","event_from":"existing"}),
    );
    let detail = inspect(&mut db, &merged["memory_id"]);
    assert_eq!(detail["memory"]["event"]["due_date"], "2099-04-01");
    assert_eq!(detail["memory"]["event"]["zone"], "Asia/Shanghai");
}

#[test]
fn turn_context_resolves_versions_forgets_cleanly_guards_scopes_and_classifies_changes() {
    let temp = tempfile::tempdir().unwrap();
    let mut db = open(temp.path()).unwrap();
    let atlas = call(
        &mut db,
        json!({"action":"create_scope","op_id":"scope-atlas","label":"Atlas","visibility":"private"}),
    );
    let atlas_id = atlas["scope"]["id"].as_str().unwrap().to_owned();
    let pref = call(
        &mut db,
        json!({"action":"store","scope_id":"personal","op_id":"pref-1","kind":"preference","title":"Drive","body":"Usually drive"}),
    );
    let pref_id = pref["memory_id"].as_str().unwrap().to_owned();
    let secret = call(
        &mut db,
        json!({"action":"store","scope_id":"personal","op_id":"sec-1","kind":"decision","title":"Secret","body":"Personal only secret"}),
    );
    let secret_id = secret["memory_id"].as_str().unwrap().to_owned();
    let event = call(
        &mut db,
        json!({"action":"store","scope_id":"personal","op_id":"ev-1","kind":"event","title":"Trip","body":"Coastal weekend","event":{"due_date":"2099-06-01","zone":"Asia/Shanghai"}}),
    );
    let ev_id = event["memory_id"].as_str().unwrap().to_owned();

    // Cross-scope guard: project scope can read personal preference, never personal decision.
    let cross = call(
        &mut db,
        json!({
            "action": "turn_context",
            "scope_id": atlas_id,
            "chat": 0,
            "step": 0,
            "sent_memories": [
                {"id": pref_id, "scope_id": "personal", "version": 1},
                {"id": secret_id, "scope_id": "personal", "version": 1}
            ]
        }),
    );
    assert_eq!(cross["sent_memories"][0]["status"], "current");
    assert_eq!(cross["sent_memories"][0]["body"], "Usually drive");
    assert_eq!(cross["sent_memories"][1]["status"], "unavailable");
    assert!(cross["sent_memories"][1].get("body").is_none());

    // Reschedule v1 -> v2 preserves historical v1 snapshot.
    call(
        &mut db,
        json!({"action":"reschedule","scope_id":"personal","op_id":"rs-1","memory_id":ev_id,"expected_version":1,"event":{"due_date":"2099-06-08","zone":"Asia/Shanghai"}}),
    );
    let hist = call(
        &mut db,
        json!({
            "action": "turn_context",
            "scope_id": "personal",
            "chat": 0,
            "step": 0,
            "sent_memories": [{"id": ev_id, "scope_id": "personal", "version": 1}]
        }),
    );
    assert_eq!(hist["sent_memories"][0]["status"], "historical");
    assert_eq!(hist["sent_memories"][0]["event"]["due_date"], "2099-06-01");

    // Second reschedule clears ability to reconstruct v1 without snapshot -> unavailable with no body/event.
    let rs2 = call(
        &mut db,
        json!({"action":"reschedule","scope_id":"personal","op_id":"rs-2","memory_id":ev_id,"expected_version":2,"event":{"due_date":"2099-06-15","zone":"Asia/Shanghai"}}),
    );
    db.execute(
        "UPDATE memory_changes SET inverse=NULL WHERE seq=?",
        [rs2["seq"].as_i64().unwrap() - 1],
    )
    .unwrap();
    let unavail = call(
        &mut db,
        json!({
            "action": "turn_context",
            "scope_id": "personal",
            "chat": 0,
            "step": 0,
            "sent_memories": [{"id": ev_id, "scope_id": "personal", "version": 1}]
        }),
    );
    assert_eq!(unavail["sent_memories"][0]["status"], "unavailable");
    assert!(unavail["sent_memories"][0].get("body").is_none());
    assert!(unavail["sent_memories"][0].get("event").is_none());

    // Correct marks old record superseded -> historical at original version.
    call(
        &mut db,
        json!({"action":"correct","scope_id":"personal","op_id":"corr-1","memory_id":pref_id,"expected_version":1,"title":"Train","body":"Prefer high-speed rail"}),
    );
    let sup = call(
        &mut db,
        json!({
            "action": "turn_context",
            "scope_id": "personal",
            "chat": 0,
            "step": 0,
            "sent_memories": [{"id": pref_id, "scope_id": "personal", "version": 1}]
        }),
    );
    assert_eq!(sup["sent_memories"][0]["status"], "historical");
    assert_eq!(sup["sent_memories"][0]["body"], "Usually drive");

    // Created / pending classification and zero-leak forget on turn-linked memories.
    db.execute("INSERT INTO chats(id,draft,scope_id) VALUES(0,'','personal')", [])
        .unwrap();
    let q0 = "We decided Atlas uses SQLite";
    let t0 = json!({"question": q0, "answer": "ok", "created": 100}).to_string();
    db.execute("INSERT INTO turns(chat,step,body) VALUES(0,0,?)", [&t0])
        .unwrap();
    let q1 = "We decided Atlas uses SQLite and Postgres";
    let t1 = json!({"question": q1, "answer": "ok", "created": 200}).to_string();
    db.execute("INSERT INTO turns(chat,step,body) VALUES(0,1,?)", [&t1])
        .unwrap();
    let rev0 = format!("{:x}", Sha256::digest(q0));
    let rev1 = format!("{:x}", Sha256::digest(q1));
    let created = call(
        &mut db,
        json!({
            "action": "store",
            "scope_id": "personal",
            "op_id": "t0-store",
            "kind": "decision",
            "title": "DB",
            "body": q0,
            "origin": {"kind":"turn","native_key":"0:0","revision":rev0,"locator":{"role":"user"}}
        }),
    );
    let cid = created["memory_id"].as_str().unwrap().to_owned();
    let pending = call(
        &mut db,
        json!({
            "action": "store",
            "scope_id": "personal",
            "op_id": "t1-store",
            "context_origins": [],
            "kind": "decision",
            "title": "DB",
            "body": q1,
            "origin": {"kind":"turn","native_key":"0:1","revision":rev1,"locator":{"role":"user"}}
        }),
    );
    assert_eq!(pending["confirmation"], "pending");

    let c0 = call(
        &mut db,
        json!({"action":"turn_context","scope_id":"personal","chat":0,"step":0}),
    );
    assert_eq!(c0["changes"].as_array().unwrap().len(), 1);
    assert_eq!(c0["changes"][0]["change_kind"], "created");
    assert!(c0["changes"][0]["undo_seq"].is_number());

    let c1 = call(
        &mut db,
        json!({"action":"turn_context","scope_id":"personal","chat":0,"step":1}),
    );
    assert_eq!(c1["changes"].as_array().unwrap().len(), 1);
    assert_eq!(c1["changes"][0]["change_kind"], "pending");

    // Forget removes memory from turn changes and returns zero content in sent_memories.
    call(
        &mut db,
        json!({"action":"forget","scope_id":"personal","op_id":"fg-1","memory_id":cid,"expected_version":1}),
    );
    let after_forget = call(
        &mut db,
        json!({
            "action": "turn_context",
            "scope_id": "personal",
            "chat": 0,
            "step": 0,
            "sent_memories": [{"id": cid, "scope_id": "personal", "version": 1}]
        }),
    );
    assert_eq!(after_forget["changes"], json!([]));
    assert_eq!(after_forget["sent_memories"][0]["status"], "forgotten");
    assert!(after_forget["sent_memories"][0].get("body").is_none());
    assert!(after_forget["sent_memories"][0].get("title").is_none());
    assert!(after_forget["sent_memories"][0].get("event").is_none());
}
