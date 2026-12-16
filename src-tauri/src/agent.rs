//! In-process, text-only Chat Completions adapter. The harness owns approval and HTTP.
use serde_json::{json, Value};

type Result<T> = std::result::Result<T, &'static str>;
const ERROR: &str = "streamError";

pub fn request(
    model: &str,
    provider: &str,
    system: &str,
    history: impl Iterator<Item = (String, String)>,
    question: &str,
) -> Value {
    let mut messages = vec![json!({"role":"system","content":system})];
    for (input, reply) in history {
        messages.push(json!({"role":"user","content":input}));
        messages.push(json!({"role":"assistant","content":reply}));
    }
    messages.push(json!({"role":"user","content":question}));
    let mut body = json!({"model":model, "messages":messages, "stream":true});
    if provider == "openai" {
        body["store"] = json!(false);
    }
    body
}

#[derive(Default)]
struct Stream {
    bytes: usize,
    line: Vec<u8>,
    data: Vec<u8>,
    after_cr: bool,
    stopped: bool,
    done: bool,
    answer: String,
}

impl Stream {
    // Frame bytes before decoding UTF-8. Both a code point and CRLF can span HTTP chunks.
    fn push(&mut self, chunk: &[u8], emit: &mut impl FnMut(String) -> Result<()>) -> Result<()> {
        self.bytes += chunk.len();
        if self.bytes > 8 * 1024 * 1024 {
            return Err(ERROR);
        }
        for &byte in chunk {
            let skip = self.after_cr && byte == b'\n';
            self.after_cr = byte == b'\r';
            if skip {
                continue;
            }
            if !matches!(byte, b'\r' | b'\n') {
                self.line.push(byte);
                continue;
            }
            if self.line.is_empty() {
                if !self.data.is_empty() {
                    self.event(emit)?;
                    self.data.clear();
                    if self.done {
                        break;
                    }
                }
            } else {
                let line = self
                    .line
                    .strip_prefix(b"\xef\xbb\xbf")
                    .unwrap_or(&self.line);
                if let Some(data) = line.strip_prefix(b"data:") {
                    if !self.data.is_empty() {
                        self.data.push(b'\n');
                    }
                    self.data
                        .extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
                }
                self.line.clear();
            }
        }
        Ok(())
    }

    fn event(&mut self, emit: &mut impl FnMut(String) -> Result<()>) -> Result<()> {
        if self.data == b"[DONE]" {
            self.done = true;
            return Ok(());
        }
        let event: Value = serde_json::from_slice(&self.data).map_err(|_| ERROR)?;
        if !event["error"].is_null() {
            return Err(ERROR);
        }
        let choices = event["choices"].as_array().ok_or(ERROR)?;
        // Some providers send a final usage-only event.
        if choices.is_empty() {
            return Ok(());
        }
        let [choice] = choices.as_slice() else {
            return Err(ERROR);
        };
        let delta = &choice["delta"];
        if self.stopped
            || !delta.is_object()
            || (!choice["index"].is_null() && choice["index"] != 0)
            || !delta["function_call"].is_null()
            || !delta["refusal"].is_null()
            || !(delta["tool_calls"].is_null()
                || delta["tool_calls"].as_array().is_some_and(Vec::is_empty))
        {
            return Err(ERROR);
        }
        match &choice["finish_reason"] {
            Value::Null => {}
            Value::String(reason) if reason == "stop" => self.stopped = true,
            _ => return Err(ERROR),
        }
        match &delta["content"] {
            Value::Null => {}
            Value::String(text) if self.answer.len() + text.len() <= 65536 => {
                if !text.is_empty() {
                    self.answer.push_str(text);
                    emit(text.clone())?;
                }
            }
            _ => return Err(ERROR),
        }
        Ok(())
    }

    fn finish(self) -> Result<String> {
        if !self.stopped
            || self.answer.trim().is_empty()
            || !self.line.is_empty()
            || !self.data.is_empty()
        {
            return Err(ERROR);
        }
        Ok(self.answer)
    }
}

pub async fn reply(
    mut response: reqwest::Response,
    mut emit: impl FnMut(String) -> Result<()>,
) -> Result<String> {
    let mut stream = Stream::default();
    while let Some(chunk) = response.chunk().await.map_err(|_| ERROR)? {
        stream.push(&chunk, &mut emit)?;
        if stream.done {
            break;
        }
    }
    stream.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn event(delta: Value, reason: Value) -> String {
        format!(
            "data: {}\r\n\r\n",
            json!({"choices":[{"index":0,"delta":delta,"finish_reason":reason}]})
        )
    }
    fn parse(input: &str) -> Result<String> {
        let mut stream = Stream::default();
        let mut output = String::new();
        for chunk in input.as_bytes().chunks(1) {
            stream.push(chunk, &mut |s| {
                output.push_str(&s);
                Ok(())
            })?;
        }
        let result = stream.finish()?;
        assert_eq!(result, output);
        Ok(result)
    }
    #[test]
    fn fragmented_unicode_and_usage() {
        let input = format!(": ping\r\n\r\n{}{}{}data: {{\"choices\":[],\ndata: \"usage\":{{}}}}\n\ndata: [DONE]\n\n",
            event(json!({"role":"assistant","content":null}),Value::Null),
            event(json!({"content":"布"}),Value::Null),
            event(json!({"content":"丁🍮"}),json!("stop")));
        assert_eq!(parse(&input).unwrap(), "布丁🍮");
    }
    #[test]
    fn rejects_partial_errors_and_tools() {
        let start = event(json!({"content":"draft"}), Value::Null);
        for extra in [
            String::new(),
            "data: [DONE]\n\n".into(),
            "data: {broken}\n\n".into(),
            "data: {\"error\":{}}\n\n".into(),
            event(json!({}), json!("length")),
            event(json!({}), json!("tool_calls")),
            event(json!({"tool_calls":[{}]}), json!("stop")),
            event(json!({"function_call":{}}), json!("stop")),
        ] {
            assert!(parse(&format!("{start}{extra}")).is_err());
        }
        assert!(parse(&event(json!({"content":" "}), json!("stop"))).is_err());
    }
    #[test]
    fn respects_limits_and_cancelled_receiver() {
        let mut stream = Stream::default();
        assert_eq!(
            stream.push(
                event(json!({"content":"ok"}), Value::Null).as_bytes(),
                &mut |_| Err("cancelled")
            ),
            Err("cancelled")
        );
        assert!(parse(&event(json!({"content":"x".repeat(65537)}), json!("stop"))).is_err());
        assert!(Stream::default()
            .push(&vec![0; 8 * 1024 * 1024 + 1], &mut |_| Ok(()))
            .is_err());
    }
}
