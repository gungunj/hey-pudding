//! Provider configuration, credentials and the shared Chat Completions transport.
pub(crate) mod completion;
mod stream;
use agent_core::context::Plan;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex, OnceLock},
    time::Duration,
};
use zeroize::Zeroizing;
const CREDENTIALS_FILE: &str = "credentials.json";
pub(crate) const LOCAL: &str = "http://127.0.0.1:11434/v1";
static CREDENTIALS_DIR: OnceLock<PathBuf> = OnceLock::new();
type Result<T> = std::result::Result<T, &'static str>;

pub(crate) fn init_credentials_dir(dir: PathBuf) {
    let _ = CREDENTIALS_DIR.set(dir);
}

fn credentials_path(dir: &Path) -> PathBuf {
    dir.join(CREDENTIALS_FILE)
}

fn load_credentials_map(dir: &Path) -> Result<HashMap<String, String>> {
    let path = credentials_path(dir);
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).map_err(|_| {
            eprintln!("[providers] failed to parse credentials store");
            "keyError"
        }),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(HashMap::new()),
        Err(e) => {
            eprintln!("[providers] failed to read credentials store: {}", e.kind());
            Err("keyError")
        }
    }
}

fn read_file_key(dir: &Path, account: &str) -> Result<String> {
    let map = load_credentials_map(dir)?;
    map.get(account).cloned().ok_or("keyError")
}

fn list_file_accounts(dir: &Path) -> Result<Vec<String>> {
    let map = load_credentials_map(dir)?;
    let mut accounts: Vec<String> = map.into_keys().collect();
    accounts.sort();
    Ok(accounts)
}

fn write_file_key(dir: &Path, account: &str, value: Option<&str>) -> Result<()> {
    if !dir.exists() {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .map_err(|e| {
                eprintln!("[providers] failed to create credentials dir: {}", e.kind());
                "keyError"
            })?;
    }
    let mut map = load_credentials_map(dir)?;
    match value {
        Some(v) => {
            map.insert(account.to_owned(), v.to_owned());
        }
        None => {
            map.remove(account);
        }
    }
    let target = credentials_path(dir);
    if map.is_empty() {
        return match fs::remove_file(&target) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => {
                eprintln!("[providers] failed to remove credentials store: {}", e.kind());
                Err("keyError")
            }
        };
    }
    let body = serde_json::to_vec(&map).map_err(|_| {
        eprintln!("[providers] failed to serialize credentials store");
        "keyError"
    })?;
    let tmp = dir.join(format!("{CREDENTIALS_FILE}.tmp-{}", std::process::id()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|e| {
            eprintln!("[providers] failed to open temp credentials file: {}", e.kind());
            "keyError"
        })?;
    file.write_all(&body).map_err(|e| {
        eprintln!("[providers] failed to write temp credentials file: {}", e.kind());
        "keyError"
    })?;
    file.sync_all().map_err(|e| {
        eprintln!("[providers] failed to sync temp credentials file: {}", e.kind());
        "keyError"
    })?;
    drop(file);
    fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600)).map_err(|e| {
        eprintln!("[providers] failed to chmod temp credentials file: {}", e.kind());
        "keyError"
    })?;
    fs::rename(&tmp, &target).map_err(|e| {
        eprintln!("[providers] failed to replace credentials store: {}", e.kind());
        "keyError"
    })
}

#[derive(Deserialize, Clone)]
pub struct Profile {
    pub(crate) provider: String,
    pub(crate) base: String,
    pub(crate) model: String,
    #[serde(default, rename = "sessionOnly")]
    pub(crate) session_only: bool,
}

impl Profile {
    pub fn validate(&self) -> Result<()> {
        let valid = match self.provider.as_str() {
            "ollama" => self.base == LOCAL && !self.model.to_lowercase().contains("cloud"),
            "openai" => self.base == "https://api.openai.com/v1",
            "deepseek" => self.base == "https://api.deepseek.com",
            "custom" => reqwest::Url::parse(&self.base).is_ok_and(|url| {
                url.scheme() == "https"
                    && url.host_str().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none()
                    && url.as_str().trim_end_matches('/') == self.base
            }),
            _ => false,
        };
        if !valid
            || self.model.is_empty()
            || self.model.len() > 160
            || self
                .model
                .chars()
                .any(|c| c.is_whitespace() || c.is_control())
        {
            return Err("invalidModel");
        }
        Ok(())
    }
    pub fn destination(&self) -> String {
        format!("{}/chat/completions", self.base)
    }
    pub(crate) fn account(&self) -> String {
        format!("{}/{}", self.provider, self.base)
    }
    pub fn local(&self) -> bool {
        self.provider == "ollama"
    }
}

fn trim_invisible(raw: &str) -> &str {
    raw.trim_matches(|c: char| {
        c.is_whitespace() || matches!(c, '\u{feff}' | '\u{200b}' | '\u{200c}' | '\u{200d}')
    })
}

fn normalize_key(raw: &str) -> String {
    let trimmed = trim_invisible(raw);
    if trimmed.len() >= 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
        trim_invisible(&trimmed[7..]).to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 4096 && key.bytes().all(|c| c.is_ascii_graphic())
}

// The session-only slot must never fall back to a saved credential.
type Secret = Zeroizing<String>;
#[derive(Default)]
struct Credentials(HashMap<(String, bool), Secret>);
static KEYS: LazyLock<Mutex<Credentials>> = LazyLock::new(Mutex::default);

impl Credentials {
    fn resolve(
        &mut self,
        profile: &Profile,
        read: impl FnOnce(&str) -> Result<String>,
    ) -> Result<Secret> {
        let slot = (profile.account(), profile.session_only);
        if let Some(key) = self.0.get(&slot) {
            return Ok(key.clone());
        }
        if profile.session_only {
            return Err("sessionKeyMissing");
        }
        let key = Zeroizing::new(read(&slot.0)?);
        if !valid_key(&key) {
            return Err("keyError");
        }
        self.0.insert(slot, key.clone());
        Ok(key)
    }

    fn update(
        &mut self,
        profile: &Profile,
        key: Option<String>,
        forget: bool,
        persist: impl FnOnce(&str, Option<&str>) -> Result<()>,
    ) -> Result<()> {
        let slot = (profile.account(), profile.session_only);
        if forget {
            self.0.remove(&slot);
            if !profile.session_only {
                persist(&slot.0, None)?;
            }
        } else if let Some(key) = key {
            let key = Zeroizing::new(normalize_key(&key));
            if !valid_key(&key) {
                return Err("keyError");
            }
            if !profile.session_only {
                persist(&slot.0, Some(&key))?;
            }
            self.0.insert(slot, key);
        } else if profile.session_only && !self.0.contains_key(&slot) {
            return Err("sessionKeyMissing");
        }
        Ok(())
    }

    fn ensure_present(
        &self,
        profile: &Profile,
        exists: impl FnOnce(&str) -> bool,
    ) -> Result<()> {
        let slot = (profile.account(), profile.session_only);
        if self.0.contains_key(&slot) || (!profile.session_only && exists(&slot.0)) {
            Ok(())
        } else {
            Err("keyMissing")
        }
    }
}

#[tauri::command]
pub async fn list_saved_accounts() -> Result<Vec<String>> {
    let mut set = std::collections::BTreeSet::new();
    if let Ok(cache) = KEYS.lock() {
        for (account, session_only) in cache.0.keys() {
            if !session_only {
                set.insert(account.clone());
            }
        }
    }
    if let Some(dir) = CREDENTIALS_DIR.get() {
        for account in list_file_accounts(dir)? {
            set.insert(account);
        }
    }
    Ok(set.into_iter().collect())
}

#[tauri::command]
pub async fn configure_model(
    permissions: tauri::State<'_, crate::memory_extract::Permissions>,
    window: tauri::WebviewWindow,
    profile: Profile,
    key: Option<String>,
    forget: bool,
    memory_extraction: Option<bool>,
) -> Result<()> {
    crate::storage::require_main_window(&window,"storageError")?;
    profile.validate()?;
    permissions.invalidate();
    if forget || key.is_some() {
        permissions.set(&profile, false)?;
    }
    if profile.local() {
        if let Some(enabled) = memory_extraction { permissions.set(&profile,enabled)?; }
        return Ok(());
    }
    let mut cache = KEYS.lock().map_err(|_| "keyError")?;
    if key.is_none() && !forget && !profile.session_only {
        cache.ensure_present(&profile, |account| {
            CREDENTIALS_DIR
                .get()
                .is_some_and(|dir| read_file_key(dir, account).is_ok())
        })?;
    }
    cache.update(&profile, key, forget, |account, value| {
        let dir = CREDENTIALS_DIR.get().ok_or_else(|| {
            eprintln!("[providers] credentials directory is not initialized");
            "keyError"
        })?;
        write_file_key(dir, account, value)
    })?;
    drop(cache);
    if !forget {
        if let Some(enabled) = memory_extraction {
            permissions.set(&profile, enabled)?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct ModelInfo {
    capabilities: Vec<String>,
    remote_model: Option<String>,
    remote_host: Option<String>,
}

pub(crate) async fn check_local(http: &reqwest::Client, model: &str) -> Result<()> {
    if model.trim().is_empty()
        || model.len() > 160
        || model.to_lowercase().contains("cloud")
        || model.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("modelMissing");
    }
    let info = http
        .post("http://127.0.0.1:11434/api/show")
        .json(&json!({"model":model}))
        .send()
        .await
        .map_err(|_| "connection")?
        .error_for_status()
        .map_err(|_| "modelMissing")?
        .json::<ModelInfo>()
        .await
        .map_err(|_| "modelMissing")?;
    if info.remote_host.is_some()
        || info.remote_model.is_some()
        || !info.capabilities.iter().any(|c| c == "completion")
    {
        return Err("modelMissing");
    }
    Ok(())
}

pub(crate) fn credential(profile: &Profile) -> Result<Zeroizing<String>> {
    if profile.local() {
        return Ok(Zeroizing::new("ollama".to_owned()));
    }
    KEYS.lock()
        .map_err(|_| "keyError")?
        .resolve(profile, |account| {
            let dir = CREDENTIALS_DIR.get().ok_or("keyError")?;
            read_file_key(dir, account)
        })
}

pub async fn generate(
    profile: Profile,
    destination: &str,
    request: &Value,
    emit: impl FnMut(String) -> Result<()>,
) -> Result<String> {
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "connection")?;

    if profile.local() {
        check_local(&http, &profile.model).await?;
    }
    let key = credential(&profile)?;
    let response = http
        .post(destination)
        .bearer_auth(key.as_str())
        .header("Accept", "text/event-stream")
        .json(request)
        .send()
        .await
        .map_err(|e| {
            eprintln!("[providers] request to {destination} failed: {e}");
            "connection"
        })?;
    if !response.status().is_success() {
        eprintln!("[providers] {destination} returned HTTP {}", response.status());
        return Err("connection");
    }
    stream::reply(response, emit).await
}

pub fn request(profile: &Profile, Plan { system, context }: Plan) -> Value {
    let mut messages = vec![json!({"role":"system","content":system})];
    for turn in context.recent {
        messages.push(json!({"role":"user","content":turn.question}));
        messages.push(json!({"role":"assistant","content":turn.answer}));
    }
    messages.push(json!({"role":"user","content":context.input}));
    let mut body = json!({"model":profile.model,"messages":messages,"stream":true});
    if profile.provider == "openai" {
        body["store"] = json!(false);
    }
    body
}
#[cfg(test)]
mod tests {
    use super::*;
    fn local() -> Profile {
        Profile {
            provider: "ollama".into(),
            base: LOCAL.into(),
            model: "qwen2.5:7b".into(),
            session_only: false,
        }
    }
    #[test]
    fn saving_reusing_and_forgetting_are_scoped_to_the_account_and_mode() {
        let mut cache = Credentials::default();
        let mut p = Profile {
            provider: "custom".into(),
            base: "https://example.org".into(),
            model: "sample".into(),
            session_only: false,
        };
        let fail = |_: &str| -> Result<String> { panic!("unexpected Keychain read") };
        let no_write =
            |_: &str, _: Option<&str>| -> Result<()> { panic!("unexpected Keychain write") };
        cache.resolve(&p, |_| Ok("stored".into())).unwrap();
        assert_eq!(cache.resolve(&p, fail).unwrap().as_str(), "stored");
        cache
            .update(&p, Some("updated".into()), false, |_, _| Ok(()))
            .unwrap();
        assert_eq!(cache.resolve(&p, fail).unwrap().as_str(), "updated");
        p.session_only = true;
        assert_eq!(cache.resolve(&p, fail).unwrap_err(), "sessionKeyMissing");
        cache
            .update(&p, Some("temporary".into()), false, no_write)
            .unwrap();
        assert_eq!(cache.resolve(&p, fail).unwrap().as_str(), "temporary");
        cache.update(&p, None, true, no_write).unwrap();
        assert_eq!(cache.resolve(&p, fail).unwrap_err(), "sessionKeyMissing");
        p.session_only = false;
        assert_eq!(cache.resolve(&p, fail).unwrap().as_str(), "updated");
        cache
            .update(&p, None, true, |_, value| {
                assert!(value.is_none());
                Ok(())
            })
            .unwrap();
        assert!(cache.resolve(&p, |_| Err("keyError")).is_err());
        cache.resolve(&p, |_| Ok("stored".into())).unwrap();
        p.base = "https://example.com".into();
        assert!(cache.resolve(&p, |_| Err("keyError")).is_err());
    }

    #[test]
    fn reject_redirected_local_and_invalid_credentials() {
        let mut p = local();
        p.base = "https://example.org".into();
        assert!(p.validate().is_err());
        p.provider = "custom".into();
        assert!(p.validate().is_ok());
        for base in [
            "http://example.org",
            "https://key@example.org",
            "https://example.org/?token=a",
            "https://example.org/#fragment",
        ] {
            p.base = base.into();
            assert!(p.validate().is_err());
        }
        assert!(!valid_key("abc\nxyz"));
    }

    #[test]
    fn file_store_persists_with_0600_and_forgets_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let account = "openai/https://api.openai.com/v1";
        write_file_key(dir.path(), account, Some("sk-test-123")).unwrap();
        let path = credentials_path(dir.path());
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(read_file_key(dir.path(), account).unwrap(), "sk-test-123");

        write_file_key(dir.path(), account, Some("sk-updated")).unwrap();
        assert_eq!(read_file_key(dir.path(), account).unwrap(), "sk-updated");

        write_file_key(dir.path(), account, None).unwrap();
        assert!(read_file_key(dir.path(), account).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn normalize_key_strips_bearer_prefix_and_bom() {
        assert_eq!(normalize_key("  Bearer sk-abc123\u{200b} "), "sk-abc123");
        assert_eq!(normalize_key("\u{feff}bearer sk-xyz\n"), "sk-xyz");
        assert!(valid_key(&normalize_key("Bearer sk-abc123\u{200b}")));
        assert!(!valid_key(&normalize_key("Bearer sk-abc 123")));
        assert!(!valid_key(&normalize_key("Bearer sk-abc\n123")));
    }

    #[test]
    fn missing_key_on_empty_save_returns_key_missing() {
        let dir = tempfile::tempdir().unwrap();
        let mut cache = Credentials::default();
        let p = Profile {
            provider: "openai".into(),
            base: "https://api.openai.com/v1".into(),
            model: "gpt-4.1-mini".into(),
            session_only: false,
        };
        assert_eq!(
            cache.ensure_present(&p, |a| read_file_key(dir.path(), a).is_ok()),
            Err("keyMissing")
        );
        cache
            .update(&p, Some("Bearer sk-saved-1".into()), false, |a, v| {
                write_file_key(dir.path(), a, v)
            })
            .unwrap();
        assert_eq!(read_file_key(dir.path(), &p.account()).unwrap(), "sk-saved-1");
        assert!(cache
            .ensure_present(&p, |a| read_file_key(dir.path(), a).is_ok())
            .is_ok());
    }

    #[test]
    fn list_file_accounts_returns_only_account_names() {
        let dir = tempfile::tempdir().unwrap();
        assert!(list_file_accounts(dir.path()).unwrap().is_empty());
        write_file_key(dir.path(), "openai/https://api.openai.com/v1", Some("sk-1")).unwrap();
        write_file_key(dir.path(), "deepseek/https://api.deepseek.com", Some("sk-2")).unwrap();
        let accounts = list_file_accounts(dir.path()).unwrap();
        assert_eq!(
            accounts,
            vec![
                "deepseek/https://api.deepseek.com".to_string(),
                "openai/https://api.openai.com/v1".to_string(),
            ]
        );
        assert!(accounts.iter().all(|a| !a.contains("sk-")));
    }
}
