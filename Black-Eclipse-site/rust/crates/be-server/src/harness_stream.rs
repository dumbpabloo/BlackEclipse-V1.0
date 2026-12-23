//! Relay a Python harness run stream and append the front-door terminal frame.
//!
//! The SPA consumes `client.final` for the authoritative answer plus metadata
//! that only exists on the persisted run record (`memory`, `research`, `vision`,
//! `documents`, usage counts, terminal status/error). The Python runtime emits
//! raw harness events and closes with `stream.end`; this module relays those
//! frames unchanged, watches for the terminal event, fetches the run record,
//! and appends one `client.final` frame so the chat persists/shows the same
//! memory action, run id and metadata the retired Next front door forwarded.

use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use serde_json::{json, Map, Value};
use tokio::sync::mpsc;

const FINAL_FETCH_TIMEOUT: Duration = Duration::from_secs(5);
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(600);
const MAX_ATTEMPTS: usize = 3;

fn is_terminal_status(status: &str) -> bool {
    matches!(status, "completed" | "failed" | "cancelled" | "interrupted")
}

#[derive(Debug, Clone, PartialEq)]
pub struct TerminalFrame {
    pub status: &'static str,
    pub error: Option<Value>,
}

/// Incremental SSE frame scanner. Bytes are relayed untouched; this only keeps
/// the unframed tail and records the durable seq + latest terminal frame.
#[derive(Default)]
pub struct SseTerminalScanner {
    carry: Vec<u8>,
    last_seq: u64,
    terminal: Option<TerminalFrame>,
}

fn find_separator(buf: &[u8]) -> Option<(usize, usize)> {
    for i in 0..buf.len() {
        if i + 4 <= buf.len() && &buf[i..i + 4] == b"\r\n\r\n" {
            return Some((i, 4));
        }
        if i + 2 <= buf.len() && &buf[i..i + 2] == b"\n\n" {
            return Some((i, 2));
        }
    }
    None
}

fn error_from_payload(raw: &Value) -> Option<Value> {
    let inner = raw.get("data").filter(|v| v.is_object()).unwrap_or(raw);
    if let Some(err) = inner.get("error").filter(|v| !v.is_null()) {
        return Some(err.clone());
    }
    let code = inner.get("code").and_then(Value::as_str);
    let message = inner.get("message").and_then(Value::as_str);
    match (code, message) {
        (Some(code), Some(message)) => Some(json!({"code": code, "message": message})),
        (None, Some(message)) => Some(json!({"message": message})),
        (Some(code), None) => Some(json!({"code": code})),
        _ => None,
    }
}

impl SseTerminalScanner {
    pub fn push(&mut self, chunk: &[u8]) -> Option<TerminalFrame> {
        self.carry.extend_from_slice(chunk);
        let mut found = None;
        while let Some((end, sep_len)) = find_separator(&self.carry) {
            let block = self.carry[..end].to_vec();
            self.carry.drain(..end + sep_len);
            if let Some(frame) = self.parse_block(&block) {
                self.terminal = Some(frame.clone());
                found = Some(frame);
            }
        }
        found
    }

    pub fn finish(&mut self) -> Option<TerminalFrame> {
        if self.carry.is_empty() {
            return None;
        }
        let block = std::mem::take(&mut self.carry);
        if let Some(frame) = self.parse_block(&block) {
            self.terminal = Some(frame.clone());
            return Some(frame);
        }
        None
    }

    pub fn last_seq(&self) -> u64 {
        self.last_seq
    }

    pub fn terminal(&self) -> Option<&TerminalFrame> {
        self.terminal.as_ref()
    }

    fn parse_block(&mut self, block: &[u8]) -> Option<TerminalFrame> {
        let text = String::from_utf8_lossy(block);
        let mut event = String::new();
        let mut data_lines: Vec<&str> = Vec::new();
        for raw_line in text.split('\n') {
            let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
            if let Some(rest) = line.strip_prefix("id:") {
                if let Ok(seq) = rest.trim().parse::<u64>() {
                    if seq > self.last_seq {
                        self.last_seq = seq;
                    }
                }
            } else if let Some(rest) = line.strip_prefix("event:") {
                event = rest.trim().to_string();
            } else if let Some(rest) = line.strip_prefix("data:") {
                data_lines.push(rest.trim_start());
            }
        }
        let status = match event.as_str() {
            "run.completed" => "completed",
            "run.failed" => "failed",
            "run.cancelled" => "cancelled",
            _ => return None,
        };
        let joined = data_lines.join("\n");
        let parsed: Value = serde_json::from_str(&joined).unwrap_or(Value::Null);
        Some(TerminalFrame {
            status,
            error: error_from_payload(&parsed),
        })
    }
}

fn field_or_null(run: &Value, key: &str) -> Value {
    run.get(key).cloned().unwrap_or(Value::Null)
}

/// Build the authoritative `client.final` payload from the persisted run record.
/// A stale non-terminal record is superseded by the relayed terminal frame.
pub fn build_final_payload(run: &Value, run_id: &str, terminal: Option<&TerminalFrame>) -> Value {
    let record_status = run.get("status").and_then(Value::as_str).unwrap_or("");
    let stale_running = terminal.is_some() && !is_terminal_status(record_status);
    let final_status = if stale_running {
        terminal.map(|t| t.status).unwrap_or(record_status)
    } else {
        record_status
    };
    let final_error = if stale_running {
        terminal
            .and_then(|t| t.error.clone())
            .or_else(|| run.get("error").filter(|v| !v.is_null()).cloned())
    } else {
        run.get("error").filter(|v| !v.is_null()).cloned()
    };
    let mut out = Map::new();
    out.insert("runId".into(), json!(run_id));
    out.insert("status".into(), json!(final_status));
    out.insert("output".into(), field_or_null(run, "output"));
    out.insert("error".into(), final_error.unwrap_or(Value::Null));
    out.insert("provider".into(), field_or_null(run, "provider"));
    out.insert("model".into(), field_or_null(run, "model"));
    for key in [
        "promptTokens",
        "completionTokens",
        "totalTokens",
        "modelSteps",
        "toolCalls",
        "toolErrors",
        "research",
        "memory",
        "context",
        "codeVerification",
        "autonomy",
        "workspaceId",
        "capability",
        "vision",
        "documents",
        "images",
        "video",
    ] {
        out.insert(key.into(), field_or_null(run, key));
    }
    Value::Object(out)
}

pub fn final_from_terminal(run_id: &str, terminal: &TerminalFrame) -> Value {
    let mut out = Map::new();
    out.insert("runId".into(), json!(run_id));
    out.insert("status".into(), json!(terminal.status));
    if let Some(error) = &terminal.error {
        out.insert("error".into(), error.clone());
    }
    Value::Object(out)
}

fn frame(event: &str, data: &Value) -> Bytes {
    Bytes::from(format!("event: {event}\ndata: {data}\n\n"))
}

async fn send_frame(
    tx: &mpsc::Sender<Result<Bytes, std::io::Error>>,
    event: &str,
    data: &Value,
) -> bool {
    tx.send(Ok(frame(event, data))).await.is_ok()
}

async fn fetch_run(opts: &RelayOptions) -> Option<Value> {
    let url = format!(
        "{}/runs/{}",
        opts.python_base.trim_end_matches('/'),
        opts.run_id
    );
    let mut req = opts
        .client
        .get(url)
        .timeout(FINAL_FETCH_TIMEOUT)
        .header(header::ACCEPT, "application/json");
    if let Some(token) = &opts.operator_token {
        req = req.header("X-Harness-Operator", token);
    }
    if let Some(identity) = &opts.identity {
        req = req.header("X-Harness-Identity", identity);
    }
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    Some(body.get("run").cloned().unwrap_or(body))
}

pub struct RelayOptions {
    pub client: reqwest::Client,
    pub python_base: String,
    pub run_id: String,
    pub operator_token: Option<String>,
    pub identity: Option<String>,
    /// Optional `client.run` announcement emitted before the relayed frames.
    pub client_run: Option<Value>,
}

/// Relay an already-open upstream run stream, then append `client.final` and
/// `stream.end`. Reconnects up to 3 attempts with `after=<last seq>` on read
/// errors, mirroring the retired Next relay's resume behavior.
pub fn relay_with_final(mut upstream: Option<reqwest::Response>, opts: RelayOptions) -> Response {
    let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(64);
    tokio::spawn(async move {
        if let Some(announce) = opts.client_run.clone() {
            if !send_frame(&tx, "client.run", &announce).await {
                return;
            }
        }
        let mut scanner = SseTerminalScanner::default();
        let mut finished = false;
        for attempt in 0..MAX_ATTEMPTS {
            let resp = if attempt == 0 {
                upstream.take()
            } else {
                connect_retry(&opts, scanner.last_seq()).await
            };
            let Some(resp) = resp else {
                break;
            };
            if !resp.status().is_success() {
                break;
            }
            let mut bytes = resp.bytes_stream();
            let mut read_error: Option<String> = None;
            while let Some(item) = bytes.next().await {
                match item {
                    Ok(chunk) => {
                        if tx.send(Ok(chunk.clone())).await.is_err() {
                            return;
                        }
                        if scanner.push(&chunk).is_some() {
                            finished = true;
                        }
                    }
                    Err(err) => {
                        read_error = Some(err.to_string());
                        break;
                    }
                }
            }
            if read_error.is_none() {
                if scanner.finish().is_some() {
                    finished = true;
                }
                break;
            }
            if attempt + 1 == MAX_ATTEMPTS {
                if let Some(message) = read_error {
                    let _ = send_frame(&tx, "client.error", &json!({"message": message})).await;
                }
                break;
            }
            tokio::time::sleep(Duration::from_millis(250 * (attempt as u64 + 1))).await;
        }
        let mut run = fetch_run(&opts).await;
        if let Some(record) = &run {
            let status = record.get("status").and_then(Value::as_str).unwrap_or("");
            if scanner.terminal().is_some() && !is_terminal_status(status) {
                for attempt in 1..=4u64 {
                    tokio::time::sleep(Duration::from_millis(200 * attempt)).await;
                    if let Some(again) = fetch_run(&opts).await {
                        let settled = again
                            .get("status")
                            .and_then(Value::as_str)
                            .map(is_terminal_status)
                            .unwrap_or(false);
                        run = Some(again);
                        if settled {
                            break;
                        }
                    }
                }
            }
        }
        if let Some(record) = &run {
            let payload = build_final_payload(record, &opts.run_id, scanner.terminal());
            let _ = send_frame(&tx, "client.final", &payload).await;
        } else if let Some(terminal) = scanner.terminal() {
            let payload = final_from_terminal(&opts.run_id, terminal);
            let _ = send_frame(&tx, "client.final", &payload).await;
        } else if !finished {
            let _ = send_frame(
                &tx,
                "client.error",
                &json!({"message": "run not found after stream ended"}),
            )
            .await;
        } else {
            let _ = send_frame(
                &tx,
                "client.error",
                &json!({"message": "the run summary did not arrive in time; showing the streamed answer"}),
            )
            .await;
        }
        let _ = send_frame(&tx, "stream.end", &json!({})).await;
    });
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|item| (item, rx))
    });
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", "text/event-stream; charset=utf-8")
        .header("Cache-Control", "no-cache, no-transform")
        .header("Connection", "keep-alive")
        .header("X-Accel-Buffering", "no")
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(json!({"error": "stream failed", "code": "INTERNAL"})),
            )
                .into_response()
        })
}

async fn connect_retry(opts: &RelayOptions, last_seq: u64) -> Option<reqwest::Response> {
    let url = format!(
        "{}/runs/{}/stream",
        opts.python_base.trim_end_matches('/'),
        opts.run_id
    );
    let mut req = opts
        .client
        .get(url)
        .timeout(UPSTREAM_TIMEOUT)
        .header(header::ACCEPT, "text/event-stream");
    if last_seq > 0 {
        req = req.query(&[("after", last_seq.to_string())]);
    }
    if let Some(token) = &opts.operator_token {
        req = req.header("X-Harness-Operator", token);
    }
    if let Some(identity) = &opts.identity {
        req = req.header("X-Harness-Identity", identity);
    }
    req.send().await.ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scanner_tracks_seq_and_terminal_across_chunks() {
        let mut scanner = SseTerminalScanner::default();
        assert!(scanner
            .push(b"id: 1\nevent: run.started\ndata: {\"x\":1}\n\nid: 2\nevent: memory.ret")
            .is_none());
        let frame = scanner.push(b"rieved\ndata: {}\n\nid: 3\nevent: run.failed\ndata: {\"data\":{\"code\":\"X\",\"message\":\"boom\"}}\n\n");
        assert_eq!(
            frame,
            Some(TerminalFrame {
                status: "failed",
                error: Some(json!({"code": "X", "message": "boom"})),
            })
        );
        assert_eq!(scanner.last_seq(), 3);
        assert_eq!(scanner.terminal().unwrap().status, "failed");
    }

    #[test]
    fn scanner_accepts_flat_terminal_error_and_crlf() {
        let mut scanner = SseTerminalScanner::default();
        let frame = scanner.push(
            b"id: 7\r\nevent: run.failed\r\ndata: {\"type\":\"run.failed\",\"data\":{\"code\":\"RUN_STALLED\",\"message\":\"stalled\"}}\r\n\r\n",
        );
        assert_eq!(
            frame,
            Some(TerminalFrame {
                status: "failed",
                error: Some(json!({"code": "RUN_STALLED", "message": "stalled"})),
            })
        );
        assert_eq!(scanner.last_seq(), 7);
    }

    #[test]
    fn final_payload_carries_memory_and_metadata() {
        let run = json!({
            "status": "completed",
            "output": "Answer",
            "provider": "p",
            "model": "m",
            "memory": {"action": "saved", "memoryType": "semantic"},
            "promptTokens": 12,
            "documents": [{"name": "a.md"}]
        });
        let payload = build_final_payload(&run, "run_1", None);
        assert_eq!(payload["runId"], "run_1");
        assert_eq!(payload["status"], "completed");
        assert_eq!(payload["output"], "Answer");
        assert_eq!(payload["memory"]["action"], "saved");
        assert_eq!(payload["promptTokens"], 12);
        assert_eq!(payload["documents"][0]["name"], "a.md");
        assert!(payload["research"].is_null());
    }

    #[test]
    fn stale_running_record_is_superseded_by_terminal_frame() {
        let run = json!({"status": "running", "output": null});
        let terminal = TerminalFrame {
            status: "completed",
            error: None,
        };
        let payload = build_final_payload(&run, "run_2", Some(&terminal));
        assert_eq!(payload["status"], "completed");
        let fallback = final_from_terminal("run_2", &terminal);
        assert_eq!(fallback, json!({"runId": "run_2", "status": "completed"}));
    }
}
