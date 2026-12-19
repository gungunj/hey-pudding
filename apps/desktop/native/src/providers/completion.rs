// Non-streaming requests share credentials and destination validation with chat.
// Remember unsupported parameters for the rest of this document only.
use super::{check_local, credential, Profile, Result};
use serde_json::{json, Value};
use std::time::Duration;

const MODEL: &str = "wikiModel";
const ERROR: &str = "wikiError";

pub(crate) struct Completion<'a> {
    http: reqwest::Client,
    profile: &'a Profile,
    options: Options,
}

#[derive(Default)]
struct Options {
    plain: bool,
    omit_temperature: bool,
    completion_tokens: bool,
}

impl Options {
    fn adapt(&mut self, error: &Value, json_mode: bool) -> bool {
        let error = &error["error"];
        let message = error["message"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase();
        let unsupported = matches!(
            error["code"].as_str(),
            Some("unsupported_parameter" | "unsupported_value")
        ) || [
            "not supported",
            "unsupported",
            "does not support",
            "unknown parameter",
            "unrecognized request argument",
        ]
        .iter()
        .any(|phrase| message.contains(phrase));
        if !unsupported {
            return false;
        }
        let mentions = |name: &str| {
            error["param"]
                .as_str()
                .map_or_else(|| message.contains(name), |p| p == name)
        };
        if json_mode && !self.plain && mentions("response_format") {
            self.plain = true;
        } else if !self.omit_temperature && mentions("temperature") {
            self.omit_temperature = true;
        } else if !self.completion_tokens && mentions("max_tokens") {
            self.completion_tokens = true;
        } else {
            return false;
        }
        true
    }
}

impl<'a> Completion<'a> {
    pub(crate) async fn new(profile: &'a Profile) -> Result<Self> {
        profile.validate().map_err(|_| MODEL)?;
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|_| MODEL)?;
        if profile.local() {
            check_local(&http, &profile.model)
                .await
                .map_err(|_| MODEL)?;
        }
        Ok(Self {
            http,
            profile,
            options: Options::default(),
        })
    }

    pub(crate) fn local(&self) -> bool {
        self.profile.local()
    }

    pub(crate) async fn generate(
        &mut self,
        system: &str,
        user: &str,
        schema: Option<Value>,
        limit: u32,
    ) -> Result<String> {
        self.generate_checked(system, user, schema, limit, || Ok(()))
            .await
    }

    pub(crate) async fn generate_checked(
        &mut self,
        system: &str,
        user: &str,
        schema: Option<Value>,
        limit: u32,
        check: impl Fn() -> Result<()>,
    ) -> Result<String> {
        let mut body = json!({
            "model": self.profile.model, "stream": false,
            "messages": [{"role":"system","content":system},{"role":"user","content":user}]
        });
        if self.local() {
            body["options"] = json!({"temperature":0,"num_ctx":8192,"num_predict":limit});
            if let Some(format) = schema {
                body["format"] = format;
            }
            check()?;
            let reply = self
                .http
                .post("http://127.0.0.1:11434/api/chat")
                .json(&body)
                .send()
                .await
                .map_err(|_| MODEL)?
                .error_for_status()
                .map_err(|_| MODEL)?
                .json::<Value>()
                .await
                .map_err(|_| ERROR)?;
            return content(&reply["message"]["content"]);
        }
        let key = credential(self.profile)?;
        let destination = self.profile.destination();
        if self.profile.provider == "openai" {
            body["store"] = json!(false);
        }
        // Each retry must disable or replace one previously untried option.
        loop {
            let mut request = body.clone();
            if !self.options.omit_temperature {
                request["temperature"] = json!(0);
            }
            request[if self.options.completion_tokens {
                "max_completion_tokens"
            } else {
                "max_tokens"
            }] = json!(limit);
            if schema.is_some() && !self.options.plain {
                request["response_format"] = json!({"type":"json_object"});
            }
            check()?;
            let response = self
                .http
                .post(&destination)
                .bearer_auth(key.as_str())
                .json(&request)
                .send()
                .await
                .map_err(|_| MODEL)?;
            if response.status() == reqwest::StatusCode::BAD_REQUEST {
                let reason = response.json::<Value>().await.map_err(|_| MODEL)?;
                if self.options.adapt(&reason, schema.is_some()) {
                    continue;
                }
                return Err(MODEL);
            }
            if !response.status().is_success() {
                return Err(MODEL);
            }
            let reply = response.json::<Value>().await.map_err(|_| ERROR)?;
            if reply["choices"][0]["finish_reason"] == "length" {
                return Err(ERROR);
            }
            return content(&reply["choices"][0]["message"]["content"]);
        }
    }
}

fn content(value: &Value) -> Result<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or(ERROR)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn remote_reuses_fallback_across_chunks() {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        // Construct a test-only client so production still requires HTTPS.
        let profile = Profile {
            provider: "custom".into(),
            base: format!("http://{}", listener.local_addr().unwrap()),
            model: "sample".into(),
            session_only: true,
        };
        let server = std::thread::spawn(move || {
            for attempt in 0..3 {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&socket);
                let mut size = 0;
                for header in reader.by_ref().lines() {
                    let header = header.unwrap().to_ascii_lowercase();
                    if header.is_empty() {
                        break;
                    }
                    if let Some(n) = header.strip_prefix("content-length: ") {
                        size = n.parse().unwrap();
                    }
                }
                let mut bytes = vec![0; size];
                reader.read_exact(&mut bytes).unwrap();
                let body: Value = serde_json::from_slice(&bytes).unwrap();
                assert_eq!(body.get("response_format").is_some(), attempt == 0);
                assert_eq!(body["messages"][1]["content"], "sample text");
                let (status, reply) = if attempt == 0 {
                    (
                        "400 Bad Request",
                        json!({"error":{"message":"response_format not supported"}}),
                    )
                } else {
                    ("200 OK", json!({"choices":[{"message":{"content":"ok"}}]}))
                };
                let reply = reply.to_string();
                write!(
                    socket,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    reply.len()
                )
                .unwrap();
            }
        });
        let mut client = Completion {
            http: reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap(),
            profile: &profile,
            options: Options::default(),
        };
        super::super::KEYS
            .lock()
            .unwrap()
            .update(
                &profile,
                Some("synthetic".into()),
                false,
                |_, _| unreachable!(),
            )
            .unwrap();
        let checks = std::cell::Cell::new(0);
        assert_eq!(
            client
                .generate_checked("JSON", "must not send", None, 10, || Err(
                    "extractionDenied"
                ))
                .await,
            Err("extractionDenied")
        );
        for _ in 0..2 {
            assert_eq!(
                client
                    .generate_checked("JSON", "sample text", Some(json!({})), 10, || {
                        checks.set(checks.get() + 1);
                        Ok(())
                    })
                    .await
                    .unwrap(),
                "ok"
            );
        }
        super::super::KEYS
            .lock()
            .unwrap()
            .update(&profile, None, true, |_, _| unreachable!())
            .unwrap();
        assert_eq!(checks.get(), 3, "each retry must revalidate the request");
        server.join().unwrap();
    }

    #[test]
    fn only_retry_explicit_unsupported_options_once() {
        let mut options = Options::default();
        for message in [
            "bad model",
            "input too long",
            "invalid response_format",
            "max_tokens exceeds limit",
        ] {
            assert!(!options.adapt(&json!({"error":{"message":message}}), true));
        }
        for param in ["response_format", "temperature", "max_tokens"] {
            let e = json!({"error":{"param":param,"code":"unsupported_parameter"}});
            assert!(options.adapt(&e, true));
            assert!(!options.adapt(&e, true));
        }
        assert!(options.plain && options.omit_temperature && options.completion_tokens);
        assert_eq!(content(&json!("  summary ")).unwrap(), "summary");
        assert!(content(&Value::Null).is_err());
    }
}
