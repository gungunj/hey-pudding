//! Only successful chat calls can issue a one-use extraction receipt.
//! Global preferences persist outside workspace backups. Receipts never leave Rust.
use super::*;
use std::{
    collections::VecDeque,
    fs,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
struct Session {
    cancel: CancellationToken,
    pending: VecDeque<Receipt>,
    recent: VecDeque<Source>,
}

pub struct Permissions {
    dir: PathBuf,
    session: Mutex<Session>,
}
#[derive(Clone)]
pub(crate) struct Receipt {
    pub(super) id: String,
    pub(super) profile: Profile,
    pub(super) scope: String,
    pub(super) chat: i64,
    pub(super) revision: String,
    expires: Instant,
    pub(super) cancel: CancellationToken,
}

#[derive(Clone)]
pub(super) struct Source {
    pub step: i64,
    pub receipt: Receipt,
}

impl Permissions {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir: dir.join("memory-grants"),
            session: Mutex::default(),
        }
    }
    fn choice(&self) -> Result<bool, &'static str> {
        match fs::read(self.dir.join("global")) {
            Ok(bytes) if bytes == b"enabled" => Ok(true),
            Ok(bytes) if bytes == b"disabled" => Ok(false),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => self.legacy_default(),
            _ => Err("storageError"),
        }
    }

    // Honor an existing opt-out until the first explicit global choice.
    fn legacy_default(&self) -> Result<bool, &'static str> {
        let files = match fs::read_dir(&self.dir) {
            Ok(files) => files,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(true),
            Err(_) => return Err("storageError"),
        };
        for entry in files {
            let entry = entry.map_err(|_| "storageError")?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.len() == 64
                && name.bytes().all(|b| b.is_ascii_hexdigit())
                && fs::read(entry.path()).map_err(|_| "storageError")? != b"enabled"
            {
                return Ok(false);
            }
        }
        Ok(true)
    }
    // Drop stale history and cancel pending completions on credential changes.
    pub(crate) fn invalidate(&self) {
        let mut s = self.session.lock().unwrap_or_else(|e| e.into_inner());
        s.cancel.cancel();
        *s = Session::default();
    }
    pub(crate) fn set(&self, enabled: bool) -> Result<(), &'static str> {
        let mut s = self.session.lock().map_err(|_| "storageError")?;
        fs::create_dir_all(&self.dir).map_err(|_| "storageError")?;
        let mut tmp = tempfile::NamedTempFile::new_in(&self.dir).map_err(|_| "storageError")?;
        use std::io::Write;
        tmp.write_all(if enabled { b"enabled" } else { b"disabled" })
            .map_err(|_| "storageError")?;
        tmp.persist(self.dir.join("global"))
            .map_err(|_| "storageError")?;
        if !enabled {
            s.cancel.cancel();
            *s = Session::default();
        }
        Ok(())
    }
    pub(crate) fn prepare(
        &self,
        p: &Profile,
        id: &str,
        scope: &str,
        chat: i64,
        question: &str,
    ) -> Option<Receipt> {
        let s = self.session.lock().ok()?;
        if p.validate().is_err() || self.choice() != Ok(true) {
            return None;
        }
        Some(Receipt {
            id: id.into(),
            profile: p.clone(),
            scope: scope.into(),
            chat,
            revision: format!("{:x}", Sha256::digest(question)),
            expires: Instant::now() + Duration::from_secs(600),
            cancel: s.cancel.child_token(),
        })
    }
    pub(crate) fn completed(&self, r: Receipt) {
        if let Ok(mut s) = self.session.lock() {
            if r.cancel.is_cancelled() {
                return;
            }
            if s.pending.len() >= 16 {
                s.pending.pop_front();
            }
            s.pending.push_back(r);
        }
    }
    // Serialize the final authorization check and write against revocation.
    pub(super) fn store(
        &self,
        job: &Extraction,
        db: &mut Connection,
        items: &[Candidate],
    ) -> Vec<ExtractedMemory> {
        let Ok(_session) = self.session.lock() else {
            return vec![];
        };
        job.store(db, items)
    }

    pub(super) fn take(
        &self,
        db: &Connection,
        id: &str,
        chat: i64,
        step: i64,
        scope: &str,
    ) -> Option<(Source, Vec<Source>)> {
        let mut s = self.session.lock().ok()?;
        let index = s
            .pending
            .iter()
            .position(|r| r.id == id && r.chat == chat && r.scope == scope)?;
        let receipt = s.pending.remove(index)?;
        if receipt.cancel.is_cancelled()
            || receipt.expires <= Instant::now()
            || self.choice() != Ok(true)
        {
            return None;
        }
        let prior = s
            .recent
            .iter()
            .filter(|src| {
                let r = &src.receipt;
                r.chat == chat
                    && r.scope == scope
                    && src.step < step
                    && src.step >= step.saturating_sub(3)
            })
            .cloned()
            .collect();
        let source = Source { step, receipt };
        source.read(db, source.receipt.profile.local())?;
        if s.recent.len() >= 32 {
            s.recent.pop_front();
        }
        s.recent.push_back(source.clone());
        Some((source, prior))
    }
}

#[tauri::command]
pub fn memory_extraction_permission(
    window: tauri::WebviewWindow,
    permissions: State<'_, Permissions>,
    enabled: Option<bool>,
) -> Result<bool, &'static str> {
    storage::require_main_window(&window, "storageError")?;
    if let Some(value) = enabled {
        permissions.set(value)?;
    }
    permissions.choice()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn profile(service: &str) -> Profile {
        Profile {
            provider: "custom".into(),
            base: format!("https://{service}.example.org/v1"),
            model: "sample".into(),
            session_only: false,
        }
    }
    fn db() -> Connection {
        let db = agent_core::storage::initialize(Connection::open_in_memory().unwrap()).unwrap();
        db.execute("INSERT INTO chats(id,draft) VALUES(0,'')", [])
            .unwrap();
        db.execute("UPDATE workspace SET state=json_object('selected',0)", [])
            .unwrap();
        db
    }
    fn record(
        db: &Connection,
        permissions: &Permissions,
        p: &Profile,
        step: i64,
        question: &str,
    ) -> Option<Extraction> {
        let id = format!("run-{step}");
        let body = json!({"extractionId":id,"model":p.model,"question":question,"answer":"unused"});
        db.execute(
            "INSERT INTO turns(chat,step,body) VALUES(0,?,?)",
            params![step, body.to_string()],
        )
        .unwrap();
        let receipt = permissions.prepare(p, &id, "personal", 0, question)?;
        permissions.completed(receipt);
        let (current, prior) = permissions.take(db, &id, 0, step, "personal")?;
        Extraction::prepare(db, current, prior)
    }
    #[test]
    fn default_on_preserves_legacy_opt_out_until_global_override() {
        let dir = tempfile::tempdir().unwrap();
        let policy = Permissions::new(dir.path().into());
        assert_eq!(policy.choice(), Ok(true));
        fs::create_dir_all(&policy.dir).unwrap();
        fs::write(policy.dir.join("a".repeat(64)), b"enabled").unwrap();
        assert_eq!(policy.choice(), Ok(true));
        fs::write(policy.dir.join("b".repeat(64)), b"disabled").unwrap();
        assert_eq!(policy.choice(), Ok(false));
        policy.set(true).unwrap();
        assert_eq!(Permissions::new(dir.path().into()).choice(), Ok(true));
        policy.set(false).unwrap();
        assert_eq!(Permissions::new(dir.path().into()).choice(), Ok(false));
    }

    #[test]
    fn global_choice_shares_recent_questions_across_models_without_backfill() {
        let dir = tempfile::tempdir().unwrap();
        let db = db();
        let a = profile("first");
        let b = profile("second");
        let policy = Permissions::new(dir.path().into());
        policy.set(false).unwrap();
        assert!(record(&db, &policy, &a, 0, "before consent").is_none());
        policy.set(true).unwrap();
        record(&db, &policy, &a, 1, "first only").unwrap();
        record(&db, &policy, &b, 2, "second only").unwrap();
        let local = Profile {
            provider: "ollama".into(),
            base: crate::providers::LOCAL.into(),
            ..a.clone()
        };
        record(&db, &policy, &local, 3, "local only").unwrap();
        let mut job = record(&db, &policy, &a, 4, "current question").unwrap();
        assert_eq!(
            job.prompt,
            build_user_prompt(
                &[
                    "first only".into(),
                    "second only".into(),
                    "local only".into()
                ],
                "current question"
            )
        );
        assert!(job.allowed(&db));
        assert!(policy.take(&db, "run-4", 0, 4, "personal").is_none());
        job.request.destination = b.destination();
        assert!(!job.allowed(&db));
        job.request.destination = a.destination();
        job.request.active_sources.pop();
        assert!(!job.allowed(&db));
    }
    #[test]
    fn revoked_and_replaced_sources_block_retries_and_late_writes() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = db();
        let a = profile("first");
        let policy = Permissions::new(dir.path().into());
        policy.set(true).unwrap();
        let job = record(&db, &policy, &a, 0, "trip to the coast").unwrap();
        assert!(job.allowed(&db));
        policy.set(false).unwrap();
        policy.set(true).unwrap();
        assert!(!job.allowed(&db));
        let candidates =
            parse_candidates(r#"[{"kind":"decision","title":"Trip","body":"trip to the coast"}]"#);
        assert!(job.store(&mut db, &candidates).is_empty());
        let next = record(&db, &policy, &a, 1, "next question").unwrap();
        assert!(!next.prompt.contains("trip to the coast"));
        db.execute(
            "UPDATE turns SET body=json_set(body,'$.question','changed') WHERE step=1",
            [],
        )
        .unwrap();
        assert!(!next.allowed(&db));
        let last = record(&db, &policy, &a, 2, "last question").unwrap();
        db.execute("DELETE FROM turns WHERE step=2", []).unwrap();
        assert!(!last.allowed(&db));
        assert!(last.store(&mut db, &candidates).is_empty());
    }
    #[test]
    fn multiple_authorized_turns_are_recorded_as_sources() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = db();
        let policy = Permissions::new(dir.path().into());
        let p = profile("first");
        record(&db, &policy, &p, 0, "going to the coast").unwrap();
        let job = record(&db, &policy, &p, 1, "for three days").unwrap();
        let candidates = parse_candidates(
            r#"[{"kind":"decision","title":"Trip","body":"going to the coast for three days"}]"#,
        );
        let saved = job.store(&mut db, &candidates);
        assert_eq!(saved.len(), 1);
        let count: i64 = db
            .query_row(
                "SELECT count(*) FROM memory_evidence WHERE memory_id=?",
                [&saved[0].id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 2);
        let after = record(&db, &policy, &p, 2, "a different trip").unwrap();
        assert!(after.allowed(&db));
        execute(&mut db,&json!({"action":"forget","scope_id":"personal","op_id":"forget-1","memory_id":saved[0].id,"expected_version":1})).unwrap();
        assert!(!after.allowed(&db));
        let next = record(&db, &policy, &p, 3, "other message").unwrap();
        assert!(!next.prompt.contains("coast"));
    }
    #[test]
    fn switch_keeps_original_job_and_deduplicates_across_labels_and_turns() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = db();
        let policy = Permissions::new(dir.path().into());
        let a = profile("first");
        let b = profile("second");
        let first = record(&db, &policy, &a, 0, "choose navy").unwrap();
        assert_eq!(first.request.destination, a.destination());
        let items = parse_candidates(
            r#"[{"kind":"decision","title":"Theme","body":"Use navy"},
            {"kind":"preference","title":"Color","body":"use   NAVY"}]"#,
        );
        assert_eq!(first.store(&mut db, &items).len(), 1);
        let next = record(&db, &policy, &b, 1, "navy again").unwrap();
        assert_eq!(next.request.destination, b.destination());
        assert!(next.store(&mut db, &items[1..]).is_empty());
        let events = parse_candidates(
            r#"[{"kind":"event","title":"Theme","body":"Use navy","due":"2099-01-01"},
            {"kind":"event","title":"Theme","body":"Use navy","due":"2099-01-02"}]"#,
        );
        let third = record(&db, &policy, &a, 2, "on two dates").unwrap();
        // A second schedule is kept for review without a second chat notice.
        assert_eq!(third.store(&mut db, &events).len(), 1);
        assert_eq!(db.query_row("SELECT count(*) FROM memory_evidence v JOIN memories m ON m.id=v.memory_id WHERE m.kind='decision'", [], |r|r.get::<_,i64>(0)).unwrap(),2);
        assert_eq!(
            db.query_row("SELECT count(*) FROM memories", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            3
        );
    }

    #[test]
    fn local_only_source_is_excluded_from_cloud_history_after_switch() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = db();
        let policy = Permissions::new(dir.path().into());
        let local = Profile {
            provider: "ollama".into(),
            base: crate::providers::LOCAL.into(),
            ..profile("local")
        };
        let first = record(&db, &policy, &local, 0, "private theme").unwrap();
        let items = parse_candidates(r#"[{"kind":"decision","title":"Theme","body":"Use navy"}]"#);
        assert_eq!(first.store(&mut db, &items).len(), 1);
        db.execute("UPDATE memory_sources SET visibility='local_only'", [])
            .unwrap();
        let next = record(&db, &policy, &profile("cloud"), 1, "new question").unwrap();
        assert!(!next.prompt.contains("private theme"));
        assert!(next.allowed(&db));
    }

    #[test]
    fn credential_change_and_local_only_scope_invalidate_cloud_extraction() {
        let dir = tempfile::tempdir().unwrap();
        let db = db();
        let policy = Permissions::new(dir.path().into());
        let p = profile("first");
        let job = record(&db, &policy, &p, 0, "new question").unwrap();
        policy.invalidate();
        assert!(!job.allowed(&db));
        db.execute(
            "UPDATE memory_scopes SET visibility='local_only' WHERE id='personal'",
            [],
        )
        .unwrap();
        assert!(record(&db, &policy, &p, 1, "private question").is_none());
    }

    #[test]
    fn similar_memories_stay_in_review_without_chat_notices() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = db();
        let policy = Permissions::new(dir.path().into());
        let p = profile("first");

        let first = record(&db, &policy, &p, 0, "我决定以后界面统一采用深蓝色主题，视觉更舒服").unwrap();
        let c1 = parse_candidates(
            r#"[{"kind":"decision","title":"主题","body":"决定以后界面统一采用深蓝色主题，视觉更舒服"}]"#,
        );
        assert_eq!(first.store(&mut db, &c1).len(), 1);

        let second = record(&db, &policy, &p, 1, "我偏好极简排版").unwrap();
        let c2 = parse_candidates(
            r#"[{"kind":"preference","title":"深蓝主题","body":"界面统一采用深蓝色主题，视觉更舒服"}]"#,
        );
        assert!(second.store(&mut db, &c2).is_empty());

        assert_eq!(db.query_row("SELECT count(*) FROM memories WHERE confirmation='pending'",[],|r|r.get::<_,i64>(0)).unwrap(),1);

        // Preserve changed details, negation, values and direction for comparison.
        let pairs = [
            ("界面采用深蓝色主题", "界面采用浅蓝色主题"),
            ("数据库采用 SQLite", "数据库采用 Postgres"),
            ("日志保留三十天", "日志不保留三十天"),
            ("去香港玩3天", "去香港玩5天"),
            ("决定下周去北京", "决定下周去北京出差三天"),
            ("going to the coast", "going to the coast for three days"),
            ("Move files from staging to production", "Move files from production to staging"),
            ("喜欢咖啡", "不喜欢咖啡"),
        ];
        let mut step = 2;
        for (a, b) in pairs {
            let ja = record(&db, &policy, &p, step, a).unwrap();
            let ca = parse_candidates(&serde_json::json!([{"kind":"decision","title":"A","body":a}]).to_string());
            assert_eq!(ja.store(&mut db, &ca).len(), 1, "failed storing {a}");
            step += 1;
            let jb = record(&db, &policy, &p, step, b).unwrap();
            let cb = parse_candidates(&serde_json::json!([{"kind":"decision","title":"B","body":b}]).to_string());
            assert!(jb.store(&mut db, &cb).is_empty(), "unexpected notice for {b}");
            let id:String=db.query_row("SELECT id FROM memories WHERE body=? AND confirmation='pending'",[b],|r|r.get(0)).unwrap();
            let detail=execute(&mut db,&json!({"action":"inspect","scope_id":"personal","memory_id":id})).unwrap();
            assert_eq!(detail["related"]["memory"]["body"],a);
            assert_eq!(detail["memory"]["body"],b);
            step += 1;
        }
    }

    #[test]
    fn prompt_includes_only_unedited_non_local_only_prior_memories_for_cloud() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = db();
        let policy = Permissions::new(dir.path().into());
        let local = Profile {
            provider: "ollama".into(),
            base: crate::providers::LOCAL.into(),
            ..profile("local")
        };
        let cloud = profile("cloud");

        let j0 = record(&db, &policy, &local, 0, "偏好深蓝色主题").unwrap();
        let c0 = parse_candidates(r#"[{"kind":"preference","title":"主题","body":"偏好深蓝色主题"}]"#);
        let s0 = j0.store(&mut db, &c0);
        assert_eq!(s0.len(), 1);

        let j1 = record(&db, &policy, &local, 1, "已经改过的旧偏好").unwrap();
        let c1 = parse_candidates(r#"[{"kind":"preference","title":"旧偏好","body":"已经改过的旧偏好"}]"#);
        let s1 = j1.store(&mut db, &c1);
        assert_eq!(s1.len(), 1);
        db.execute("UPDATE memories SET version=2 WHERE id=?", [&s1[0].id])
            .unwrap();

        let j2 = record(&db, &policy, &local, 2, "仅本地的私密偏好").unwrap();
        let c2 = parse_candidates(r#"[{"kind":"preference","title":"私密","body":"仅本地的私密偏好"}]"#);
        let s2 = j2.store(&mut db, &c2);
        assert_eq!(s2.len(), 1);
        db.execute("UPDATE memories SET visibility='local_only' WHERE id=?", [&s2[0].id])
            .unwrap();

        let next = record(&db, &policy, &cloud, 3, "新的排版要求").unwrap();
        let saved_section = next
            .prompt
            .split("Already saved from those prior messages (do NOT repeat unless changed):\n")
            .nth(1)
            .and_then(|s| s.split("\n\nCurrent user message").next())
            .expect("missing saved section");
        assert!(saved_section.contains("- [preference] 偏好深蓝色主题"));
        assert!(!saved_section.contains("已经改过的旧偏好"));
        assert!(!saved_section.contains("仅本地的私密偏好"));

        // Marking turn 0 source local_only excludes both its text and its memory from cloud.
        db.execute("UPDATE memory_sources SET visibility='local_only' WHERE chat=0 AND step=0", [])
            .unwrap();
        let after = record(&db, &policy, &cloud, 4, "下周三开会").unwrap();
        assert!(!after.prompt.contains("偏好深蓝色主题"));
    }

    #[test]
    fn no_record_turn_is_rejected_and_excluded_from_subsequent_history() {
        let dir = tempfile::tempdir().unwrap();
        let db = db();
        let policy = Permissions::new(dir.path().into());
        let p = profile("first");
        let hidden = "secret-no-record-fact";
        let id = "run-0";
        let body = json!({
            "extractionId": id,
            "model": p.model,
            "question": hidden,
            "answer": "ok",
            "noRecord": true
        });
        db.execute(
            "INSERT INTO turns(chat,step,body) VALUES(0,0,?)",
            [body.to_string()],
        )
        .unwrap();
        let receipt = policy.prepare(&p, id, "personal", 0, hidden).unwrap();
        policy.completed(receipt);
        assert!(policy.take(&db, id, 0, 0, "personal").is_none());

        let next = record(&db, &policy, &p, 1, "ordinary follow-up").unwrap();
        assert!(!next.prompt.contains(hidden));
    }
}
