//! Native desktop control & self-diagnostics routes:
//! - `POST /api/harness/desktop/preview` — launch the Dev preview channel (retired in native build).
//! - `POST /api/harness/desktop/refresh` — trigger a tracked SPA or full desktop rebuild.
//! - `GET  /api/harness/desktop/refresh/status` — live build progress, errors, and reload state.
//! - `GET  /api/harness/selfhost/status` — environment preflight (editable checkout, git state, tools).
//! - `POST /api/harness/diagnostics/report` — record a frontend/python/rust/tool error into a bounded ring buffer.
//! - `GET  /api/harness/diagnostics` — read recent live errors for self-debugging (`eclipse_diagnostics` tool).
//! - `POST /api/harness/diagnostics/clear` — clear the diagnostics ring buffer (operator-gated).

use std::collections::VecDeque;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::guard;

const MAX_LOG_TAIL_CHARS: usize = 4_000;
const MAX_DIAGNOSTIC_EVENTS: usize = 100;
const MAX_DIAG_MESSAGE_CHARS: usize = 600;
const MAX_DIAG_STACK_CHARS: usize = 4_000;

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticEvent {
    id: u64,
    timestamp_ms: u64,
    source: String,   // "frontend" | "python" | "rust" | "tool"
    severity: String, // "error" | "warn" | "info"
    message: String,
    stack: Option<String>,
    route: Option<String>,
    component: Option<String>,
}

#[derive(Clone, Default)]
struct RefreshJob {
    status: String, // "idle" | "building" | "done" | "failed"
    scope: String,  // "spa" | "full"
    started_at: Option<u64>,
    finished_at: Option<u64>,
    reload_required: bool,
    restart_required: bool,
    error: Option<String>,
    log_tail: String,
}

#[derive(Clone)]
struct DesktopControlState {
    root: PathBuf,
    job: Arc<Mutex<RefreshJob>>,
    diagnostics: Arc<Mutex<VecDeque<DiagnosticEvent>>>,
    next_diag_id: Arc<AtomicU64>,
}

pub fn build_desktop_control_router(root: PathBuf) -> Router {
    let state = DesktopControlState {
        root,
        job: Arc::new(Mutex::new(RefreshJob {
            status: "idle".to_string(),
            scope: "full".to_string(),
            ..Default::default()
        })),
        diagnostics: Arc::new(Mutex::new(VecDeque::with_capacity(MAX_DIAGNOSTIC_EVENTS))),
        next_diag_id: Arc::new(AtomicU64::new(1)),
    };
    Router::new()
        .route("/api/harness/desktop/preview", post(preview))
        .route("/api/harness/desktop/refresh", post(refresh))
        .route("/api/harness/desktop/refresh/status", get(refresh_status))
        .route("/api/harness/selfhost/status", get(selfhost_status))
        .route("/api/harness/diagnostics/report", post(report_diagnostic))
        .route("/api/harness/diagnostics", get(list_diagnostics))
        .route("/api/harness/diagnostics/clear", post(clear_diagnostics))
        .with_state(state)
}

pub(crate) fn node_bin() -> String {
    std::env::var("BE_NODE_BIN")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "node".to_string())
}

fn npm_bin() -> &'static str {
    if cfg!(windows) {
        "npm.cmd"
    } else {
        "npm"
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn tail_string(text: &str, max_chars: usize) -> String {
    let count = text.chars().count();
    if count <= max_chars {
        return text.to_string();
    }
    text.chars().skip(count - max_chars).collect()
}

fn tool_available(bin: &str, arg: &str) -> bool {
    Command::new(bin)
        .arg(arg)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

async fn preview(State(state): State<DesktopControlState>, headers: HeaderMap) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let script = state.root.join("scripts").join("desktop-dev.js");
    if !script.exists() {
        return (
            StatusCode::NOT_IMPLEMENTED,
            Json(json!({
                "success": false,
                "error": "dev preview launcher (scripts/desktop-dev.js) is retired in the Node-free Rust build; use `npm run vite:dev` or `npm run desktop:live`"
            })),
        )
            .into_response();
    }
    let mut cmd = Command::new(node_bin());
    cmd.arg(&script)
        .current_dir(&state.root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    match cmd.spawn() {
        Ok(mut child) => {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            Json(json!({
                "success": true,
                "url": "http://127.0.0.1:3101",
                "status": "launching",
            }))
            .into_response()
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"success": false, "error": format!("failed to launch dev preview: {err}")})),
        )
            .into_response(),
    }
}

async fn refresh(
    State(state): State<DesktopControlState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let scope = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|v| v.get("scope").and_then(Value::as_str).map(str::to_string))
        .filter(|s| s == "spa" || s == "full")
        .unwrap_or_else(|| "spa".to_string());

    {
        let mut job = state.job.lock().unwrap_or_else(|e| e.into_inner());
        if job.status == "building" {
            return Json(json!({
                "success": true,
                "status": "building",
                "scope": job.scope,
                "alreadyRunning": true,
            }))
            .into_response();
        }
        *job = RefreshJob {
            status: "building".to_string(),
            scope: scope.clone(),
            started_at: Some(now_epoch_ms()),
            finished_at: None,
            reload_required: false,
            restart_required: false,
            error: None,
            log_tail: String::new(),
        };
    }

    let root = state.root.clone();
    let job_arc = state.job.clone();
    let scope_clone = scope.clone();
    std::thread::spawn(move || {
        let mut cmd = if scope_clone == "spa" {
            let mut c = Command::new(npm_bin());
            c.args(["run", "vite:build"]);
            c
        } else {
            let script = root.join("scripts").join("desktop-refresh.js");
            let mut c = Command::new(node_bin());
            c.arg(script);
            c
        };
        cmd.current_dir(&root)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let outcome = cmd.output();
        let mut job = job_arc.lock().unwrap_or_else(|e| e.into_inner());
        job.finished_at = Some(now_epoch_ms());
        match outcome {
            Ok(out) => {
                let mut combined = String::from_utf8_lossy(&out.stdout).into_owned();
                let stderr = String::from_utf8_lossy(&out.stderr);
                if !stderr.is_empty() {
                    if !combined.is_empty() {
                        combined.push('\n');
                    }
                    combined.push_str(&stderr);
                }
                job.log_tail = tail_string(&combined, MAX_LOG_TAIL_CHARS);
                if out.status.success() {
                    job.status = "done".to_string();
                    job.reload_required = scope_clone == "spa";
                    job.restart_required = scope_clone == "full";
                    job.error = None;
                } else {
                    job.status = "failed".to_string();
                    job.error = Some(format!(
                        "build exited with code {}",
                        out.status.code().unwrap_or(-1)
                    ));
                }
            }
            Err(err) => {
                job.status = "failed".to_string();
                job.error = Some(format!("failed to start build: {err}"));
            }
        }
    });

    Json(json!({
        "success": true,
        "status": "building",
        "scope": scope,
        "alreadyRunning": false,
    }))
    .into_response()
}

async fn refresh_status(State(state): State<DesktopControlState>) -> Response {
    let job = state.job.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Json(json!({
        "success": true,
        "status": job.status,
        "scope": job.scope,
        "startedAt": job.started_at,
        "finishedAt": job.finished_at,
        "reloadRequired": job.reload_required,
        "restartRequired": job.restart_required,
        "error": job.error,
        "logTail": job.log_tail,
    }))
    .into_response()
}

async fn selfhost_status(State(state): State<DesktopControlState>) -> Response {
    let root = state.root.clone();
    let report = tokio::task::spawn_blocking(move || {
        let is_git_repo = root.join(".git").exists();
        let has_harness_source = root.join("python").join("harness").join("main.py").is_file();
        let has_spa_source = root.join("src").is_dir() && root.join("package.json").is_file();
        let has_rust_source = root.join("rust").join("Cargo.toml").is_file();
        let editable = is_git_repo && has_harness_source;
        let git_ok = tool_available("git", "--version");
        let node_ok = tool_available(&node_bin(), "--version");
        let cargo_ok = tool_available("cargo", "--version");
        let dirty_count = if is_git_repo && git_ok {
            Command::new("git")
                .args(["status", "--porcelain"])
                .current_dir(&root)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| {
                    String::from_utf8_lossy(&o.stdout)
                        .lines()
                        .filter(|l| !l.trim().is_empty())
                        .count()
                })
                .unwrap_or(0)
        } else {
            0
        };
        json!({
            "success": true,
            "editable": editable,
            "isGitRepo": is_git_repo,
            "hasHarnessSource": has_harness_source,
            "hasSpaSource": has_spa_source,
            "hasRustSource": has_rust_source,
            "dirtyCount": dirty_count,
            "tools": {
                "git": git_ok,
                "node": node_ok,
                "cargo": cargo_ok,
            },
        })
    })
    .await
    .unwrap_or_else(|_| json!({"success": false, "editable": false}));

    Json(report).into_response()
}

fn redact_diagnostic_text(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_chars));
    for token in raw.split_inclusive(char::is_whitespace) {
        let lower = token.to_ascii_lowercase();
        if lower.starts_with("sk-")
            || lower.starts_with("bearer ")
            || lower.contains("api_key=")
            || lower.contains("token=")
        {
            out.push_str("[redacted] ");
        } else {
            out.push_str(token);
        }
        if out.chars().count() >= max_chars {
            break;
        }
    }
    let count = out.chars().count();
    if count > max_chars {
        out.chars().take(max_chars).collect()
    } else {
        out.trim_end().to_string()
    }
}

#[derive(Deserialize)]
struct DiagnosticsQuery {
    source: Option<String>,
    limit: Option<usize>,
}

async fn report_diagnostic(
    State(state): State<DesktopControlState>,
    body: Bytes,
) -> Response {
    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"success": false, "error": "invalid diagnostic payload"})),
            )
                .into_response();
        }
    };
    let raw_msg = parsed
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if raw_msg.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"success": false, "error": "message is required"})),
        )
            .into_response();
    }
    let source = parsed
        .get("source")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "frontend" | "python" | "rust" | "tool"))
        .unwrap_or("frontend")
        .to_string();
    let severity = parsed
        .get("severity")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "error" | "warn" | "info"))
        .unwrap_or("error")
        .to_string();
    let message = redact_diagnostic_text(raw_msg, MAX_DIAG_MESSAGE_CHARS);
    let stack = parsed
        .get("stack")
        .and_then(Value::as_str)
        .map(|s| redact_diagnostic_text(s, MAX_DIAG_STACK_CHARS))
        .filter(|s| !s.is_empty());
    let route = parsed
        .get("route")
        .and_then(Value::as_str)
        .map(|s| redact_diagnostic_text(s, 200))
        .filter(|s| !s.is_empty());
    let component = parsed
        .get("component")
        .and_then(Value::as_str)
        .map(|s| redact_diagnostic_text(s, 120))
        .filter(|s| !s.is_empty());

    let id = state.next_diag_id.fetch_add(1, Ordering::Relaxed);
    let event = DiagnosticEvent {
        id,
        timestamp_ms: now_epoch_ms(),
        source,
        severity,
        message,
        stack,
        route,
        component,
    };
    let mut ring = state.diagnostics.lock().unwrap_or_else(|e| e.into_inner());
    if ring.len() >= MAX_DIAGNOSTIC_EVENTS {
        ring.pop_front();
    }
    ring.push_back(event.clone());
    Json(json!({"success": true, "event": event})).into_response()
}

async fn list_diagnostics(
    State(state): State<DesktopControlState>,
    Query(query): Query<DiagnosticsQuery>,
) -> Response {
    let limit = query.limit.unwrap_or(30).clamp(1, MAX_DIAGNOSTIC_EVENTS);
    let source_filter = query
        .source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let ring = state.diagnostics.lock().unwrap_or_else(|e| e.into_inner());
    let events: Vec<DiagnosticEvent> = ring
        .iter()
        .rev()
        .filter(|ev| source_filter.map_or(true, |src| ev.source == src))
        .take(limit)
        .cloned()
        .collect();
    Json(json!({
        "success": true,
        "count": events.len(),
        "events": events,
    }))
    .into_response()
}

async fn clear_diagnostics(
    State(state): State<DesktopControlState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let mut ring = state.diagnostics.lock().unwrap_or_else(|e| e.into_inner());
    let cleared = ring.len();
    ring.clear();
    Json(json!({"success": true, "cleared": cleared})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn diagnostics_ring_records_redacts_and_filters() {
        let app = build_desktop_control_router(std::env::temp_dir());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let r1: Value = client
            .post(format!("{base}/api/harness/diagnostics/report"))
            .json(&json!({
                "source": "frontend",
                "severity": "error",
                "message": "TypeError with sk-secret123456 leaked",
                "stack": "at Widget (app.tsx:42)",
                "route": "/?tab=code",
                "component": "PromoteChange"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(r1["success"], true);
        let msg = r1["event"]["message"].as_str().unwrap();
        assert!(!msg.contains("sk-secret123456"));
        assert!(msg.contains("[redacted]"));

        let _ = client
            .post(format!("{base}/api/harness/diagnostics/report"))
            .json(&json!({
                "source": "python",
                "message": "ImportError in harness"
            }))
            .send()
            .await
            .unwrap();

        let filtered: Value = client
            .get(format!("{base}/api/harness/diagnostics?source=python&limit=5"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(filtered["count"], 1);
        assert_eq!(filtered["events"][0]["source"], "python");
    }
}
