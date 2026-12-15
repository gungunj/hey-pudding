//! One bounded text generation per approval. No tool or observation permissions.
use crate::pi::Agent;
use security_framework::passwords::{
    delete_generic_password, get_generic_password, set_generic_password,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio::sync::oneshot;

const PREVIEW_TTL: Duration = Duration::from_secs(300);
const SERVICE: &str = "app.pudding.companion.model";
const LOCAL: &str = "http://127.0.0.1:11434/v1";
const SYSTEM:&str="You are Pudding (布丁), a warm desktop companion. Reply concisely in the user's language unless asked otherwise. You can only chat. Do not claim to observe the desktop, remember other sessions, schedule tasks or use tools. Distinguish suggestions from confirmed facts.";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize, Clone)]
pub struct Profile {
    provider: String,
    base: String,
    model: String,
}

impl Profile {
    fn validate(&self) -> Result<()> {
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
    fn account(&self) -> String {
        format!("{}/{}", self.provider, self.base)
    }
    fn local(&self) -> bool {
        self.provider == "ollama"
    }
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 4096 && key.bytes().all(|c| c.is_ascii_graphic())
}

#[tauri::command]
pub async fn configure_model(profile: Profile, key: Option<String>, forget: bool) -> Result<()> {
    profile.validate()?;
    if profile.local() {
        return Ok(());
    }
    let account = profile.account();
    if forget {
        return match delete_generic_password(SERVICE, &account) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == -25300 => Ok(()),
            Err(_) => Err("keyError"),
        };
    }
    if let Some(key) = key {
        if !valid_key(&key) {
            return Err("keyError");
        }
        set_generic_password(SERVICE, &account, key.as_bytes()).map_err(|_| "keyError")?;
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
pub struct Turn {
    question: String,
    answer: String,
}
#[derive(Serialize, Clone)]
pub struct Preview {
    id: String,
    destination: String,
    request: Value,
    local: bool,
}
struct Prepared {
    expires: std::time::Instant,
    agent: Agent,
    profile: Profile,
    preview: Preview,
}
#[derive(Default)]
pub struct Harness {
    pending: Arc<Mutex<Option<Prepared>>>,
    running: Mutex<Option<(String, oneshot::Sender<()>)>>,
}

async fn prepare(
    id: String,
    profile: Profile,
    history: Vec<Turn>,
    question: String,
) -> Result<Prepared> {
    profile.validate()?;
    if question.trim().is_empty() || question.len() > 16000 {
        return Err("inputLimit");
    }
    let mut budget = 24000 - question.len();
    let mut recent = vec![];
    for turn in history.into_iter().rev().take(6) {
        let size = turn.question.len() + turn.answer.len();
        if size > budget {
            break;
        }
        budget -= size;
        recent.push(turn);
    }
    recent.reverse();
    let (agent, request) = Agent::start(json!({
        "model":profile.model,"provider":profile.provider,"base":profile.base,
        "system":SYSTEM,"history":recent,"question":question
    }))
    .await?;
    if request["model"] != profile.model
        || request["stream"] != true
        || request.get("tools").is_some()
        || !request["messages"].is_array()
    {
        return Err("runtimeError");
    }
    let preview = Preview {
        id,
        request,
        local: profile.local(),
        destination: format!("{}/chat/completions", profile.base),
    };
    Ok(Prepared {
        expires: std::time::Instant::now() + PREVIEW_TTL,
        agent,
        profile,
        preview,
    })
}

#[tauri::command]
pub async fn prepare_turn(
    state: State<'_, Harness>,
    id: String,
    profile: Profile,
    history: Vec<Turn>,
    question: String,
) -> Result<Preview> {
    // Reserve the slot before startup. A cancelled launch must never replace
    // a newer turn's preview.
    let (tx, rx) = oneshot::channel();
    {
        let mut slot = state.running.lock().unwrap();
        if slot.is_some() {
            return Err("busy");
        }
        state.pending.lock().unwrap().take();
        *slot = Some((id.clone(), tx));
    }
    let result = tokio::select! {
        biased;
        _=rx=>Err("cancelled"),
        result=prepare(id.clone(),profile,history,question)=>result,
    };
    let mut slot = state.running.lock().unwrap();
    slot.take_if(|(run, _)| *run == id).ok_or("cancelled")?;
    let plan = result?;
    let preview = plan.preview.clone();
    *state.pending.lock().unwrap() = Some(plan);
    let pending = Arc::downgrade(&state.pending);
    tokio::spawn(async move {
        tokio::time::sleep(PREVIEW_TTL).await;
        if let Some(pending) = pending.upgrade() {
            pending.lock().unwrap().take_if(|p| p.preview.id == id);
        }
    });
    Ok(preview)
}

#[tauri::command]
pub fn cancel_turn(state: State<Harness>, id: String) {
    let mut slot = state.running.lock().unwrap();
    state
        .pending
        .lock()
        .unwrap()
        .take_if(|p| p.preview.id == id);
    if let Some((_, tx)) = slot.take_if(|(run, _)| *run == id) {
        let _ = tx.send(());
    }
}

impl Harness {
    fn take_plan(&self, id: &str, approved: bool) -> Result<Prepared> {
        let mut pending = self.pending.lock().unwrap();
        let plan = pending.take_if(|p| p.preview.id == id).ok_or("cancelled")?;
        if std::time::Instant::now() >= plan.expires {
            return Err("timedOut");
        }
        if !plan.preview.local && !approved {
            return Err("cancelled");
        }
        Ok(plan)
    }
}

#[tauri::command]
pub async fn run_turn(
    state: State<'_, Harness>,
    id: String,
    approved: bool,
    channel: Channel<String>,
) -> Result<String> {
    let (tx, rx) = oneshot::channel();
    let plan = {
        let mut running = state.running.lock().unwrap();
        if running.is_some() {
            return Err("busy");
        }
        let plan = state.take_plan(&id, approved)?;
        *running = Some((id.clone(), tx));
        plan
    };
    let result = tokio::select! {
        biased;
        _=rx=>Err("cancelled"),
        _=tokio::time::sleep(Duration::from_secs(120))=>Err("timedOut"),
        result=generate(plan,|text|channel.send(text).map_err(|_|"cancelled"))=>result,
    };
    state.running.lock().unwrap().take_if(|(run, _)| *run == id);
    result
}

#[derive(Deserialize)]
struct ModelInfo {
    capabilities: Vec<String>,
    remote_model: Option<String>,
    remote_host: Option<String>,
}

async fn generate(plan: Prepared, emit: impl FnMut(String) -> Result<()>) -> Result<String> {
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "connection")?;
    let profile = plan.profile;
    let key = if profile.local() {
        let info = http
            .post("http://127.0.0.1:11434/api/show")
            .json(&json!({"model":profile.model}))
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
        "ollama".to_owned()
    } else {
        let bytes = get_generic_password(SERVICE, &profile.account()).map_err(|_| "keyError")?;
        String::from_utf8(bytes).map_err(|_| "keyError")?
    };
    if !valid_key(&key) {
        return Err("keyError");
    }
    let response = http
        .post(&plan.preview.destination)
        .bearer_auth(key)
        .header("Accept", "text/event-stream")
        .json(&plan.preview.request)
        .send()
        .await
        .map_err(|_| "connection")?;
    if !response.status().is_success() {
        return Err("connection");
    }
    plan.agent.reply(response, emit).await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn local() -> Profile {
        Profile {
            provider: "ollama".into(),
            base: LOCAL.into(),
            model: "qwen2.5:7b".into(),
        }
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
    #[tokio::test]
    async fn budget_limits_history() {
        let history = (0..10)
            .map(|i| Turn {
                question: i.to_string(),
                answer: "ok".into(),
            })
            .collect();
        let plan = prepare("id".into(), local(), history, "now".into())
            .await
            .unwrap();
        assert_eq!(
            plan.preview.request["messages"].as_array().unwrap().len(),
            14
        );
        assert!(prepare("id".into(), local(), vec![], "a".repeat(16001))
            .await
            .is_err());
    }
    #[tokio::test]
    async fn cloud_approval_is_scoped_and_single_use() {
        let state = Harness::default();
        for (provider, base) in [
            ("openai", "https://api.openai.com/v1"),
            ("deepseek", "https://api.deepseek.com"),
            ("custom", "https://example.com/v1"),
        ] {
            let profile = Profile {
                provider: provider.into(),
                base: base.into(),
                model: "example".into(),
            };
            let plan = prepare("cloud".into(), profile, vec![], "hello".into())
                .await
                .unwrap();
            assert_eq!(plan.preview.destination, format!("{base}/chat/completions"));
            assert_eq!(plan.preview.request["messages"][0]["content"], SYSTEM);
            assert_eq!(plan.preview.request["messages"][1]["content"], "hello");
            assert!(!plan.preview.local);
            *state.pending.lock().unwrap() = Some(plan);
            assert!(state.take_plan("other", true).is_err());
            assert!(state.take_plan("cloud", false).is_err());
            assert!(state.take_plan("cloud", true).is_err());
        }
    }

    #[tokio::test]
    async fn expired_preview_never_runs() {
        let state = Harness::default();
        let mut plan = prepare("old".into(), local(), vec![], "test".into())
            .await
            .unwrap();
        plan.expires = std::time::Instant::now();
        *state.pending.lock().unwrap() = Some(plan);
        assert!(matches!(state.take_plan("old", true), Err("timedOut")));
    }
    #[tokio::test]
    #[ignore = "requires a running local Ollama with qwen2.5:7b"]
    async fn local_stream() {
        let history = vec![Turn {
            question: "今天的代号是 73621。".into(),
            answer: "好。".into(),
        }];
        let plan = prepare(
            "test".into(),
            local(),
            history,
            "今天的代号是什么？只回复数字。".into(),
        )
        .await
        .unwrap();
        let mut parts = Vec::new();
        let response = tokio::time::timeout(
            Duration::from_secs(120),
            generate(plan, |part| {
                parts.push(part);
                Ok(())
            }),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(response.contains("73621"));
        assert_eq!(parts.concat(), response);
        assert!(parts.len() > 1);
    }
}
