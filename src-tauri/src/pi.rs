//! Single-use pipe to Pi. Only the reviewed request crosses the network in Rust.
use serde::Deserialize;
use serde_json::Value;
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdout, Command},
};

type Result<T> = std::result::Result<T, &'static str>;
const RUNTIME: &str = "runtimeError";

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Event {
    Request { body: Value },
    Delta { text: String },
    Done,
    Error,
}

pub struct Agent {
    child: Child,
    output: Lines<BufReader<ChildStdout>>,
}

impl Agent {
    pub async fn start(input: Value) -> Result<(Self, Value)> {
        tokio::time::timeout(Duration::from_secs(10), Self::spawn(input))
            .await
            .map_err(|_| RUNTIME)?
    }

    async fn spawn(input: Value) -> Result<(Self, Value)> {
        let executable = std::env::current_exe().map_err(|_| RUNTIME)?;
        let mut dir = executable.parent().ok_or(RUNTIME)?;
        if cfg!(test) {
            dir = dir.parent().ok_or(RUNTIME)?;
        }
        let mut child = Command::new(dir.join("pudding-agent"))
            .env_clear()
            .current_dir("/")
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| RUNTIME)?;
        let output = BufReader::new(child.stdout.take().ok_or(RUNTIME)?).lines();
        let mut agent = Self { child, output };
        let line = format!("{input}\n");
        agent
            .child
            .stdin
            .as_mut()
            .ok_or(RUNTIME)?
            .write_all(line.as_bytes())
            .await
            .map_err(|_| RUNTIME)?;
        match agent.event().await.map_err(|_| RUNTIME)? {
            Event::Request { body } => Ok((agent, body)),
            _ => Err(RUNTIME),
        }
    }

    async fn event(&mut self) -> Result<Event> {
        let line = self
            .output
            .next_line()
            .await
            .map_err(|_| "streamError")?
            .ok_or("streamError")?;
        serde_json::from_str(&line).map_err(|_| "streamError")
    }

    pub async fn reply(
        mut self,
        mut response: reqwest::Response,
        emit: impl FnMut(String) -> Result<()>,
    ) -> Result<String> {
        let mut pipe = self.child.stdin.take().ok_or(RUNTIME)?;
        let forward = async move {
            let mut bytes = 0;
            while let Some(chunk) = response.chunk().await.map_err(|_| "streamError")? {
                bytes += chunk.len();
                if bytes > 8 * 1024 * 1024 {
                    return Err("streamError");
                }
                pipe.write_all(&chunk).await.map_err(|_| "streamError")?;
            }
            Ok::<_, &'static str>(())
        };
        let receive = self.collect(emit);
        tokio::pin!(receive);
        tokio::select! {
            result=&mut receive=>result,
            sent=forward=>{sent?; receive.await}
        }
    }

    async fn collect(&mut self, mut emit: impl FnMut(String) -> Result<()>) -> Result<String> {
        let mut answer = String::new();
        loop {
            match self.event().await? {
                Event::Delta { text } if answer.len() + text.len() <= 65536 => {
                    answer.push_str(&text);
                    emit(text)?;
                }
                Event::Done if !answer.trim().is_empty() => {
                    if self.child.wait().await.map_err(|_| RUNTIME)?.success() {
                        return Ok(answer);
                    }
                    return Err(RUNTIME);
                }
                _ => return Err("streamError"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    async fn simulated_stream(finish: Option<&str>) -> Result<String> {
        let (mut agent, body) = Agent::start(json!({
            "provider":"custom","base":"https://example.org/v1","model":"test",
            "system":"test","history":[],"question":"hello"
        }))
        .await?;
        assert_eq!(body["stream"], true);
        let mut pipe = agent.child.stdin.take().unwrap();
        for (text, reason) in [("布", None), ("丁", finish)] {
            let event =
                json!({"choices":[{"index":0,"delta":{"content":text},"finish_reason":reason}]});
            for chunk in format!("data: {event}\n\n").as_bytes().chunks(3) {
                pipe.write_all(chunk).await.unwrap();
            }
        }
        pipe.write_all(b"data: [DONE]\n\n").await.unwrap();
        drop(pipe);
        tokio::time::timeout(Duration::from_secs(5), agent.collect(|_| Ok(())))
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn pi_accepts_complete_text_only() {
        assert_eq!(simulated_stream(Some("stop")).await.unwrap(), "布丁");
        for reason in [None, Some("length"), Some("tool_calls")] {
            assert!(simulated_stream(reason).await.is_err());
        }
    }
}
