//! Only successful chat calls can issue a one-use extraction receipt.
//! Service opt-ins persist outside workspace backups. Receipts never leave Rust.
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
    fn path(&self, p: &Profile) -> PathBuf {
        self.dir.join(format!("{:x}", Sha256::digest(p.account())))
    }
    // An unset service defaults to checked in Settings. Only a saved choice
    // authorizes cloud requests, so upgrading does not opt in existing users.
    fn choice(&self, p: &Profile) -> Result<Option<bool>, &'static str> {
        match fs::read(self.path(p)) {
            Ok(bytes) if bytes == b"enabled" => Ok(Some(true)),
            Ok(bytes) if bytes == b"disabled" => Ok(Some(false)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            _ => Err("storageError"),
        }
    }
    fn enabled(&self, p: &Profile) -> bool {
        self.choice(p)
            .is_ok_and(|choice| choice.unwrap_or(p.local()))
    }
    // Drop stale history and cancel pending completions on settings changes.
    pub(crate) fn invalidate(&self) {
        let mut s = self.session.lock().unwrap_or_else(|e| e.into_inner());
        s.cancel.cancel();
        *s = Session::default();
    }
    pub(crate) fn set(&self, p: &Profile, enabled: bool) -> Result<(), &'static str> {
        let mut s = self.session.lock().map_err(|_| "storageError")?;
        if enabled {
            p.validate()?;
        }
        fs::create_dir_all(&self.dir).map_err(|_| "storageError")?;
        let mut tmp = tempfile::NamedTempFile::new_in(&self.dir).map_err(|_| "storageError")?;
        use std::io::Write;
        tmp.write_all(if enabled { b"enabled" } else { b"disabled" })
            .map_err(|_| "storageError")?;
        tmp.persist(self.path(p)).map_err(|_| "storageError")?;
        s.cancel.cancel();
        *s = Session::default();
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
        if p.validate().is_err() || !self.enabled(p) {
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
            || !self.enabled(&receipt.profile)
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
                    && r.profile.account() == receipt.profile.account()
            })
            .cloned()
            .collect();
        let source = Source { step, receipt };
        source.read(db)?;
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
    profile: Profile,
    revoke: bool,
) -> Result<Option<bool>, &'static str> {
    storage::require_main_window(&window, "storageError")?;
    if revoke {
        permissions.set(&profile, false)?;
    }
    permissions.choice(&profile)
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
    fn unset_is_distinct_from_an_explicit_opt_out() {
        let dir = tempfile::tempdir().unwrap();
        let cloud = profile("new");
        let policy = Permissions::new(dir.path().into());
        assert_eq!(policy.choice(&cloud), Ok(None));
        assert!(!policy.enabled(&cloud));
        policy.set(&cloud, true).unwrap();
        let other_model = Profile {
            model: "other".into(),
            ..cloud.clone()
        };
        assert!(policy.enabled(&other_model));
        policy.set(&other_model, false).unwrap();
        let restored = Permissions::new(dir.path().into());
        assert_eq!(restored.choice(&cloud), Ok(Some(false)));
        assert!(!restored.enabled(&cloud));
    }

    #[test]
    fn grants_are_persistent_service_specific_and_not_retroactive() {
        let dir = tempfile::tempdir().unwrap();
        let db = db();
        let a = profile("first");
        let b = profile("second");
        let policy = Permissions::new(dir.path().into());
        assert!(record(&db, &policy, &a, 0, "before consent").is_none());
        policy.set(&a, true).unwrap();
        let policy = Permissions::new(dir.path().into());
        assert!(policy.enabled(&a));
        assert!(!policy.enabled(&b));
        policy.set(&b, true).unwrap();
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
            build_user_prompt(&["first only".into()], "current question")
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
        policy.set(&a, true).unwrap();
        let job = record(&db, &policy, &a, 0, "trip to the coast").unwrap();
        assert!(job.allowed(&db));
        policy.set(&a, false).unwrap();
        policy.set(&a, true).unwrap();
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
        policy.set(&p, true).unwrap();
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
    fn service_switch_and_local_only_scope_invalidate_cloud_extraction() {
        let dir = tempfile::tempdir().unwrap();
        let db = db();
        let policy = Permissions::new(dir.path().into());
        let p = profile("first");
        policy.set(&p, true).unwrap();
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
}
