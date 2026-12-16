//! Provider configuration, credentials and the shared Chat Completions transport.
mod stream;
use crate::agent::Plan;
use security_framework::passwords::{
    delete_generic_password, get_generic_password, set_generic_password,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
const SERVICE: &str = "app.pudding.companion.model";
pub(crate) const LOCAL: &str = "http://127.0.0.1:11434/v1";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize, Clone)]
pub struct Profile {
    pub(crate) provider: String,
    pub(crate) base: String,
    pub(crate) model: String,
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
    fn account(&self) -> String {
        format!("{}/{}", self.provider, self.base)
    }
    pub fn local(&self) -> bool {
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

    let key = if profile.local() {
        check_local(&http, &profile.model).await?;
        "ollama".to_owned()
    } else {
        let bytes = get_generic_password(SERVICE, &profile.account()).map_err(|_| "keyError")?;
        String::from_utf8(bytes).map_err(|_| "keyError")?
    };
    if !valid_key(&key) {
        return Err("keyError");
    }
    let response = http
        .post(destination)
        .bearer_auth(key)
        .header("Accept", "text/event-stream")
        .json(request)
        .send()
        .await
        .map_err(|_| "connection")?;
    if !response.status().is_success() {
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
}
