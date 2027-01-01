//! Native harness chat front door:
//! - `POST /api/harness/chat` (synchronous final answer)
//! - `POST /api/harness/chat/stream` (background run + SSE relay)
//!
//! Mirrors the Next routes' validation and runtime wiring: model settings are
//! resolved from the JDDS settings vault, the Python runtime is authoritative for
//! agents/prompts/tools, and the run payload carries the loopback callback URL +
//! operator token for the data bridge. When the runtime/provider is unavailable
//! the routes fail honestly (503) instead of inventing an answer.

use std::sync::OnceLock;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::header::{HeaderValue, RETRY_AFTER};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use be_supervisor::PythonSupervisor;
use serde_json::{json, Map, Value};

use crate::guard;
use crate::journal_broker_preview::{check_rate, client_key};
use crate::journal_trades::new_id;
use crate::model_settings::ModelSettingsService;

const MAX_QUERY_LENGTH: usize = 100_000;
const MAX_DOCUMENTS: usize = 20;
const MAX_DOCUMENT_CHARS: usize = 100_000;
const MAX_TOTAL_DOCUMENT_CHARS: usize = 200_000;

/// Shared warm keep-alive HTTP client for loopback Python harness calls so
/// every chat send skips client/pool construction and socket setup.
fn shared_py_client() -> reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .no_proxy()
                .connect_timeout(Duration::from_secs(5))
                .pool_idle_timeout(Duration::from_secs(90))
                .pool_max_idle_per_host(16)
                .build()
                .expect("shared harness python client")
        })
        .clone()
}

#[derive(Clone)]
struct ChatState {
    model_settings: ModelSettingsService,
    python_base: String,
    supervisor: Option<PythonSupervisor>,
}

pub fn build_harness_chat_router(
    model_settings: ModelSettingsService,
    python_base: impl Into<String>,
) -> Router {
    build_harness_chat_router_with_supervisor(model_settings, python_base, None)
}

pub fn build_harness_chat_router_with_supervisor(
    model_settings: ModelSettingsService,
    python_base: impl Into<String>,
    supervisor: Option<PythonSupervisor>,
) -> Router {
    Router::new()
        .route("/api/harness/chat", post(chat_route))
        .route("/api/harness/chat/stream", post(chat_stream_route))
        .route("/api/harness/runs/{run_id}/stream", get(run_stream_route))
        .with_state(ChatState {
            model_settings,
            python_base: python_base.into(),
            supervisor,
        })
}

async fn ensure_python_ready(state: &ChatState) {
    if let Some(sup) = &state.supervisor {
        let _ = sup.ensure().await;
    }
}

fn parse_body(bytes: &[u8]) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn error_json(status: StatusCode, code: &str, message: &str) -> Response {
    (
        status,
        Json(json!({"error": message, "code": code})),
    )
        .into_response()
}

fn callback_base(headers: &HeaderMap) -> String {
    if let Ok(v) = std::env::var("HARNESS_CALLBACK_URL") {
        if !v.trim().is_empty() {
            return v.trim().trim_end_matches('/').to_string();
        }
    }
    if let Some(host) = headers.get("host").and_then(|v| v.to_str().ok()) {
        if !host.trim().is_empty() {
            return format!("http://{}", host.trim());
        }
    }
    let port = std::env::var("PORT").unwrap_or_else(|_| "3100".into());
    format!("http://127.0.0.1:{port}")
}

fn sanitize_history(raw: Option<&Value>) -> Vec<Value> {
    raw.and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|turn| {
                    let obj = turn.as_object()?;
                    let role = obj.get("role")?.as_str()?;
                    if role != "user" && role != "assistant" {
                        return None;
                    }
                    let content = obj.get("content")?.as_str()?;
                    Some(json!({"role": role, "content": content}))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Bound attached documents to the same per-doc/combined limits the Python
/// runtime accepts, marking shortened text so the model states the limit.
fn sanitize_documents(raw: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    let mut total = 0usize;
    for item in raw {
        if out.len() >= MAX_DOCUMENTS || total >= MAX_TOTAL_DOCUMENT_CHARS {
            break;
        }
        let Some(obj) = item.as_object() else {
            continue;
        };
        let raw_name = obj.get("name").and_then(Value::as_str).unwrap_or("").trim();
        if raw_name.is_empty() {
            continue;
        }
        let name: String = raw_name.chars().take(128).collect();
        let text = obj.get("text").and_then(Value::as_str).unwrap_or("");
        if text.trim().is_empty() {
            continue;
        }
        let remaining = MAX_TOTAL_DOCUMENT_CHARS - total;
        let limit = MAX_DOCUMENT_CHARS.min(remaining);
        let mut bounded = String::new();
        let mut count = 0usize;
        for ch in text.chars() {
            if count >= limit {
                break;
            }
            bounded.push(ch);
            count += 1;
        }
        if bounded.trim().is_empty() {
            continue;
        }
        total += count;
        let declared = obj
            .get("originalChars")
            .and_then(Value::as_u64)
            .map(|v| v as usize)
            .unwrap_or(0);
        let text_chars = text.chars().count();
        let truncated = obj
            .get("truncated")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            || count < text_chars;
        let mut doc = Map::new();
        doc.insert("name".into(), json!(name));
        doc.insert("text".into(), json!(bounded));
        if truncated {
            doc.insert("truncated".into(), json!(true));
            doc.insert("originalChars".into(), json!(declared.max(text_chars)));
        }
        out.push(Value::Object(doc));
    }
    out
}

const MAX_RUN_IMAGES: usize = 4;
const MAX_RUN_IMAGE_CHARS: usize = 3_000_000;

/// Validate attached reference images to match Python `RunImage` limits
/// (up to 4 PNG/JPEG/WebP base64 data URLs, <= 3,000,000 chars each).
fn sanitize_images(raw: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for item in raw {
        if out.len() >= MAX_RUN_IMAGES {
            break;
        }
        let Some(obj) = item.as_object() else {
            continue;
        };
        let data_url = obj
            .get("dataUrl")
            .or_else(|| obj.get("data_url"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let lower = data_url.to_ascii_lowercase();
        let ok_prefix = lower.starts_with("data:image/png;base64,")
            || lower.starts_with("data:image/jpeg;base64,")
            || lower.starts_with("data:image/webp;base64,");
        if !ok_prefix || data_url.len() < 32 || data_url.len() > MAX_RUN_IMAGE_CHARS {
            continue;
        }
        let caption: String = obj
            .get("caption")
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(280)
            .collect();
        let mime: String = obj
            .get("mime")
            .and_then(Value::as_str)
            .unwrap_or("image/png")
            .chars()
            .take(40)
            .collect();
        out.push(json!({
            "dataUrl": data_url,
            "caption": caption,
            "mime": mime,
        }));
    }
    out
}

fn reasoning_level(raw: Option<&Value>) -> Option<&'static str> {
    match raw.and_then(Value::as_str) {
        Some("minimal") => Some("minimal"),
        Some("low") => Some("low"),
        Some("medium") => Some("medium"),
        Some("high") => Some("high"),
        _ => None,
    }
}

fn valid_hex_color(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value[1..].chars().all(|c| c.is_ascii_hexdigit())
}

fn sanitize_chart_palette(raw: &Value) -> Option<Value> {
    let obj = raw.as_object()?;
    let mut out = Map::new();
    if let Some(series) = obj.get("series").and_then(Value::as_array) {
        let colors: Vec<Value> = series
            .iter()
            .filter_map(Value::as_str)
            .filter(|color| valid_hex_color(color))
            .take(12)
            .map(|color| json!(color.to_ascii_lowercase()))
            .collect();
        if !colors.is_empty() {
            out.insert("series".into(), Value::Array(colors));
        }
    }
    for key in ["up", "down"] {
        if let Some(color) = obj.get(key).and_then(Value::as_str).filter(|c| valid_hex_color(c)) {
            out.insert(key.into(), json!(color.to_ascii_lowercase()));
        }
    }
    if out.is_empty() { None } else { Some(Value::Object(out)) }
}

fn mode_flag(raw: Option<&Value>) -> Option<&'static str> {
    match raw.and_then(Value::as_str) {
        Some("on") => Some("on"),
        Some("off") => Some("off"),
        _ => None,
    }
}

fn challenge_stance(raw: Option<&Value>) -> Option<&'static str> {
    let norm = raw
        .and_then(Value::as_str)?
        .trim()
        .to_ascii_lowercase()
        .replace(' ', "_");
    match norm.as_str() {
        "balanced" => Some("balanced"),
        "red_team" | "red-team" | "redteam" => Some("red_team"),
        "direct" => Some("direct"),
        _ => None,
    }
}

fn new_run_id() -> String {
    let suffix: String = new_id("r").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    format!("run_{suffix}").chars().take(68).collect()
}

fn valid_run_id(value: &str) -> bool {
    value
        .strip_prefix("run_")
        .map(|rest| {
            !rest.is_empty()
                && rest.len() <= 64
                && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
        .unwrap_or(false)
}

/// The existing run id a Retry wants to continue from its checkpoint, if the
/// client supplied a valid one. Resume reuses that run id (the Python runtime
/// treats the path id as authoritative) and falls back to a fresh run when the
/// checkpoint cannot be resumed.
fn requested_resume_id(body: &Map<String, Value>) -> Option<String> {
    body.get("resumeRunId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| valid_run_id(s))
        .map(str::to_string)
}

fn is_local_base(url: &str) -> bool {
    url.contains("localhost") || url.contains("127.0.0.1")
}

async fn build_run_payload(
    state: &ChatState,
    body: &Map<String, Value>,
    headers: &HeaderMap,
    query: &str,
) -> Result<(String, Value, bool), Response> {
    let history = sanitize_history(body.get("history"));
    let chat_id = body
        .get("chatId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let model = body
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let model_provider = body
        .get("modelProvider")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let resolved = state
        .model_settings
        .resolve(model, false, model_provider)
        .await;
    let api_key = resolved.get("apiKey").and_then(Value::as_str).unwrap_or("");
    let base_url = resolved.get("baseUrl").and_then(Value::as_str).unwrap_or("");
    if api_key.is_empty() && !is_local_base(base_url) {
        return Err(error_json(
            StatusCode::SERVICE_UNAVAILABLE,
            "PROVIDER_NOT_CONFIGURED",
            "No LLM provider is configured. Add a key in Settings -> AI.",
        ));
    }
    let resume_id = requested_resume_id(body);
    let is_resume = resume_id.is_some();
    let run_id = resume_id
        .or_else(|| {
            body.get("runId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| valid_run_id(s))
                .map(str::to_string)
        })
        .unwrap_or_else(new_run_id);
    let mut context = Map::new();
    if let Some(ui) = body.get("uiContext").filter(|v| v.is_object()) {
        context.insert("ui".into(), ui.clone());
    }
    if let Some(v) = mode_flag(body.get("quantMode")) {
        context.insert("quantMode".into(), json!(v));
    }
    if let Some(v) = mode_flag(body.get("choicesMode")) {
        context.insert("choicesMode".into(), json!(v));
    }
    if let Some(v) = mode_flag(body.get("planMode")) {
        context.insert("planMode".into(), json!(v));
    }
    if let Some(v) = challenge_stance(body.get("challengeStance")) {
        context.insert("challengeStance".into(), json!(v));
    }
    if let Some(v) = reasoning_level(body.get("reasoningEffort")) {
        context.insert("reasoning".into(), json!(v));
    }
    if let Some(theme) = body
        .get("chartTheme")
        .and_then(Value::as_str)
        .filter(|t| *t == "eclipse-dark" || *t == "eclipse-light")
    {
        context.insert("chartTheme".into(), json!(theme));
    }
    if let Some(palette) = body
        .get("chartPalette")
        .and_then(sanitize_chart_palette)
    {
        context.insert("chartPalette".into(), palette);
    }
    let mut raw_documents: Vec<Value> = body
        .get("documents")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if raw_documents.is_empty() {
        if let Some(id) = &chat_id {
            raw_documents = crate::chat::load_context_documents(id).await;
        }
    }
    let documents = sanitize_documents(&raw_documents);
    let mut input = Map::new();
    input.insert("query".into(), json!(query));
    if !history.is_empty() {
        input.insert("history".into(), Value::Array(history));
    }
    if !documents.is_empty() {
        input.insert("documents".into(), Value::Array(documents));
    }
    if let Some(raw_images) = body.get("images").and_then(Value::as_array) {
        let images = sanitize_images(raw_images);
        if !images.is_empty() {
            input.insert("images".into(), Value::Array(images));
        }
    }
    if !context.is_empty() {
        input.insert("context".into(), Value::Object(context));
    }
    let agent_id = body
        .get("agentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("eclipse-agent")
        .to_string();
    let mut payload = Map::new();
    payload.insert("runId".into(), json!(run_id));
    payload.insert("input".into(), Value::Object(input));
    payload.insert("agentId".into(), json!(agent_id));
    payload.insert("modelSettings".into(), resolved);
    payload.insert("analysisEnabled".into(), json!(true));
    if let Some(chat_id) = &chat_id {
        payload.insert("sessionId".into(), json!(chat_id));
    }
    if body.get("memoryScope").and_then(Value::as_str) == Some("conversation") {
        if let Some(chat_id) = &chat_id {
            payload.insert("conversationId".into(), json!(chat_id));
        }
    }
    if let Some(project) = body
        .get("projectId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64)
    {
        payload.insert("projectId".into(), json!(project));
    }
    if let Some(ws) = body
        .get("workspaceRootId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 200)
    {
        payload.insert("workspaceRootId".into(), json!(ws));
    }
    // Chat is an interactive streaming surface: always pause on approval
    // cards so Approve can resume the run. YOLO only auto-approves within
    // that pause path; omitting approvalMode entirely made bot_create return
    // a non-blocking card whose approval was never consumed.
    let mode = body
        .get("approvalMode")
        .and_then(Value::as_str)
        .filter(|m| *m == "ask" || *m == "yolo")
        .or_else(|| {
            (body.get("yoloMode").and_then(Value::as_str) == Some("on")).then_some("yolo")
        })
        .unwrap_or("ask");
    payload.insert("approvalMode".into(), json!(mode));
    payload.insert("callbackBaseUrl".into(), json!(callback_base(headers)));
    if let Some(token) = guard::operator_token() {
        payload.insert("callbackToken".into(), json!(token));
    }
    Ok((run_id, Value::Object(payload), is_resume))
}

fn python_headers(
    mut req: reqwest::RequestBuilder,
    headers: &HeaderMap,
) -> reqwest::RequestBuilder {
    if let Some(token) = guard::operator_token() {
        req = req.header("X-Harness-Operator", token);
    }
    if let Some(identity) = headers.get("x-harness-identity").and_then(|v| v.to_str().ok()) {
        req = req.header("X-Harness-Identity", identity);
    }
    req
}

fn runtime_unavailable() -> Response {
    error_json(
        StatusCode::SERVICE_UNAVAILABLE,
        "RUNTIME_UNAVAILABLE",
        "The Python agent runtime is not available yet. It may still be starting.",
    )
}

fn provider_error_message(data: &Value, status: StatusCode) -> String {
    data.get("detail")
        .and_then(Value::as_str)
        .or_else(|| data.get("error").and_then(Value::as_str))
        .or_else(|| data.get("detail").and_then(|d| d.get("message")).and_then(Value::as_str))
        .map(str::to_string)
        .unwrap_or_else(|| format!("Runtime request failed ({})", status.as_u16()))
}

fn rate_limited(retry_after: u64) -> Response {
    let mut resp = (
        StatusCode::TOO_MANY_REQUESTS,
        Json(json!({"error": "Too many requests - slow down"})),
    )
        .into_response();
    if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
        resp.headers_mut().insert(RETRY_AFTER, value);
    }
    resp
}

fn validate_query(body: &Map<String, Value>) -> Result<String, Response> {
    let query = body
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if query.is_empty() {
        return Err(error_json(StatusCode::BAD_REQUEST, "INVALID_INPUT", "query is required"));
    }
    if query.chars().count() > MAX_QUERY_LENGTH {
        return Err(error_json(
            StatusCode::BAD_REQUEST,
            "INVALID_INPUT",
            &format!("message is too long for one turn (max {MAX_QUERY_LENGTH} characters) - send it in smaller parts or attach it as a document"),
        ));
    }
    Ok(query)
}

/* ------------------------------------------------------------ sync chat */

async fn chat_route(
    State(state): State<ChatState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let rate_key = format!("harness-chat:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 60, Duration::from_secs(300)) {
        return rate_limited(retry_after);
    }
    let body = parse_body(&body);
    let query = match validate_query(&body) {
        Ok(q) => q,
        Err(resp) => return resp,
    };
    let (mut run_id, mut payload, mut is_resume) =
        match build_run_payload(&state, &body, &headers, &query).await {
            Ok(v) => v,
            Err(resp) => return resp,
        };
    ensure_python_ready(&state).await;
    let client = shared_py_client();
    let base = state.python_base.trim_end_matches('/');
    let make_req = |resume: bool, id: &str, payload: &Value| {
        let url = if resume {
            format!("{base}/runs/{id}/resume")
        } else {
            format!("{base}/runs")
        };
        python_headers(
            client.post(url).json(payload).timeout(Duration::from_secs(160)),
            &headers,
        )
    };
    let mut resp = match make_req(is_resume, &run_id, &payload).send().await {
        Ok(resp) => resp,
        Err(err) if err.is_timeout() => {
            return (
                StatusCode::ACCEPTED,
                Json(json!({
                    "success": true,
                    "status": "running",
                    "runId": run_id,
                    "streamUrl": format!("/api/harness/runs/{run_id}/stream"),
                    "eventsUrl": format!("/api/harness/runs/{run_id}/events"),
                    "pollAfterMs": 2000,
                    "content": format!(
                        "This run is still working and has outlived the one-shot chat endpoint. It continues in the background - follow run {run_id} to see the result."
                    ),
                })),
            )
                .into_response();
        }
        Err(_) => return runtime_unavailable(),
    };
    if is_resume && resp.status().is_client_error() {
        // A checkpoint that cannot be resumed (terminal/missing) falls back to
        // a fresh run so Retry still does something useful.
        let fresh = new_run_id();
        run_id = fresh.clone();
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("runId".into(), json!(fresh));
        }
        is_resume = false;
        resp = match make_req(false, &run_id, &payload).send().await {
            Ok(resp) => resp,
            Err(_) => return runtime_unavailable(),
        };
    }
    let _ = is_resume;
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        if status == StatusCode::BAD_REQUEST {
            return error_json(StatusCode::BAD_REQUEST, "INVALID_INPUT", &provider_error_message(&data, status));
        }
        if status == StatusCode::SERVICE_UNAVAILABLE {
            return error_json(StatusCode::SERVICE_UNAVAILABLE, "RUNTIME_UNAVAILABLE", &provider_error_message(&data, status));
        }
        return error_json(StatusCode::BAD_GATEWAY, "PROVIDER_ERROR", &provider_error_message(&data, status));
    }
    let run_result_id = data
        .get("runId")
        .and_then(Value::as_str)
        .unwrap_or(&run_id);
    let run_status = data.get("status").and_then(Value::as_str).unwrap_or("failed");
    let output = data.get("output").and_then(Value::as_str).unwrap_or("");
    if run_status == "completed" {
        let documents_used: Vec<String> = payload
            .pointer("/input/documents")
            .and_then(Value::as_array)
            .map(|docs| {
                docs.iter()
                    .filter_map(|d| d.get("name").and_then(Value::as_str).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        return Json(json!({
            "success": true,
            "content": output,
            "runId": run_result_id,
            "documentsUsed": documents_used,
        }))
        .into_response();
    }
    let err_msg = data
        .get("error")
        .and_then(|e| e.get("message").and_then(Value::as_str).or_else(|| e.as_str()))
        .unwrap_or("The agent run did not complete");
    (
        StatusCode::BAD_GATEWAY,
        Json(json!({
            "success": false,
            "error": err_msg,
            "runId": run_result_id,
        })),
    )
        .into_response()
}

/* ------------------------------------------------------------ streaming chat */

async fn chat_stream_route(
    State(state): State<ChatState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let rate_key = format!("harness-chat-stream:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 60, Duration::from_secs(300)) {
        return rate_limited(retry_after);
    }
    let body = parse_body(&body);
    let query = match validate_query(&body) {
        Ok(q) => q,
        Err(resp) => return resp,
    };
    let (mut run_id, mut payload, mut is_resume) =
        match build_run_payload(&state, &body, &headers, &query).await {
            Ok(v) => v,
            Err(resp) => return resp,
        };
    ensure_python_ready(&state).await;
    let client = shared_py_client();
    let base = state.python_base.trim_end_matches('/');
    let make_start_req = |resume: bool, id: &str, payload: &Value| {
        let url = if resume {
            format!("{base}/runs/{id}/resume?background=true")
        } else {
            format!("{base}/runs?background=true")
        };
        python_headers(
            client.post(url).json(payload).timeout(Duration::from_secs(30)),
            &headers,
        )
    };
    let mut start_resp = match make_start_req(is_resume, &run_id, &payload).send().await {
        Ok(resp) => resp,
        Err(_) => return runtime_unavailable(),
    };
    if is_resume && start_resp.status().is_client_error() {
        // Missing/terminal checkpoint: Retry falls back to a fresh run (the
        // Python runtime rejects an unresumable path; it never starts fresh in
        // its place implicitly).
        let fresh = new_run_id();
        run_id = fresh.clone();
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("runId".into(), json!(fresh));
        }
        is_resume = false;
        start_resp = match make_start_req(false, &run_id, &payload).send().await {
            Ok(resp) => resp,
            Err(_) => return runtime_unavailable(),
        };
    }
    let _ = is_resume;
    let start_status = StatusCode::from_u16(start_resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let start_data: Value = start_resp.json().await.unwrap_or_else(|_| json!({}));
    if !start_status.is_success() {
        if start_status == StatusCode::BAD_REQUEST {
            return error_json(StatusCode::BAD_REQUEST, "INVALID_INPUT", &provider_error_message(&start_data, start_status));
        }
        if start_status == StatusCode::SERVICE_UNAVAILABLE {
            return error_json(StatusCode::SERVICE_UNAVAILABLE, "RUNTIME_UNAVAILABLE", &provider_error_message(&start_data, start_status));
        }
        return error_json(StatusCode::BAD_GATEWAY, "PROVIDER_ERROR", &provider_error_message(&start_data, start_status));
    }
    let effective_run = start_data
        .get("runId")
        .and_then(Value::as_str)
        .unwrap_or(&run_id)
        .to_string();
    let stream_url = format!(
        "{}/runs/{}/stream",
        state.python_base.trim_end_matches('/'),
        effective_run
    );
    let stream_req = client.get(stream_url).timeout(Duration::from_secs(600));
    let stream_req = python_headers(stream_req, &headers);
    let stream_resp = match stream_req.send().await {
        Ok(resp) if resp.status().is_success() => resp,
        Ok(resp) => {
            let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            return error_json(status, "RUNTIME_ERROR", &provider_error_message(&data, status));
        }
        Err(_) => return runtime_unavailable(),
    };
    let identity = headers
        .get("x-harness-identity")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let documents_used: Vec<String> = payload
        .pointer("/input/documents")
        .and_then(Value::as_array)
        .map(|docs| {
            docs.iter()
                .filter_map(|d| d.get("name").and_then(Value::as_str).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let opts = crate::harness_stream::RelayOptions {
        client,
        python_base: state.python_base.clone(),
        run_id: effective_run.clone(),
        operator_token: guard::operator_token(),
        identity,
        client_run: Some(json!({
            "runId": effective_run,
            "documentsUsed": documents_used,
        })),
    };
    crate::harness_stream::relay_with_final(Some(stream_resp), opts)
}

/// Reattach stream: `GET /api/harness/runs/{run_id}/stream` relays the runtime
/// stream and closes it with the same `client.final` metadata frame.
async fn run_stream_route(
    State(state): State<ChatState>,
    Path(run_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if !valid_run_id(&run_id) {
        return error_json(StatusCode::BAD_REQUEST, "INVALID_INPUT", "invalid run id");
    }
    ensure_python_ready(&state).await;
    let client = shared_py_client();
    let base = state.python_base.trim_end_matches('/');
    let url = format!("{base}/runs/{run_id}/stream");
    let stream_req = python_headers(
        client
            .get(url)
            .timeout(Duration::from_secs(600))
            .header("Accept", "text/event-stream"),
        &headers,
    );
    let stream_resp = match stream_req.send().await {
        Ok(resp) if resp.status().is_success() => resp,
        Ok(resp) => {
            let status = StatusCode::from_u16(resp.status().as_u16())
                .unwrap_or(StatusCode::BAD_GATEWAY);
            let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            return error_json(status, "RUNTIME_ERROR", &provider_error_message(&data, status));
        }
        Err(_) => return runtime_unavailable(),
    };
    let identity = headers
        .get("x-harness-identity")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let opts = crate::harness_stream::RelayOptions {
        client,
        python_base: state.python_base.clone(),
        run_id,
        operator_token: guard::operator_token(),
        identity,
        client_run: None,
    };
    crate::harness_stream::relay_with_final(Some(stream_resp), opts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_db::JddsDb;
    use be_secrets::{MemorySecretStore, SecretVault};
    use std::sync::Arc;

    async fn setup() -> (JddsDb, ModelSettingsService, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-harness-chat-test-{}-{}-{}.db",
            std::process::id(),
            crate::journal_trades::now_ms(),
            new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));
        let service = ModelSettingsService::new(db.clone(), vault);
        (db, service, path)
    }

    #[tokio::test]
    async fn chat_routes_validate_before_touching_runtime() {
        let (db, service, path) = setup().await;
        let app = build_harness_chat_router(service, "http://127.0.0.1:1");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let resp = client
            .post(format!("{base}/api/harness/chat"))
            .header("origin", base.clone())
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["error"], "query is required");
        assert_eq!(body["code"], "INVALID_INPUT");

        let long = "a".repeat(MAX_QUERY_LENGTH + 1);
        let resp = client
            .post(format!("{base}/api/harness/chat/stream"))
            .header("origin", base.clone())
            .json(&json!({"query": long}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body: Value = resp.json().await.unwrap();
        assert!(body["error"].as_str().unwrap().contains("too long"));
        assert_eq!(body["code"], "INVALID_INPUT");

        // Cross-origin refused before validation.
        let resp = client
            .post(format!("{base}/api/harness/chat"))
            .header("origin", "http://evil.example")
            .json(&json!({"query": "hello"}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // No LLM configured -> honest 503 before any runtime call.
        let resp = client
            .post(format!("{base}/api/harness/chat"))
            .header("origin", base.clone())
            .json(&json!({"query": "hello"}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["code"], "PROVIDER_NOT_CONFIGURED");

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn history_and_mode_validation_are_strict() {
        let history = sanitize_history(Some(&json!([
            {"role": "user", "content": "hi"},
            {"role": "tool", "content": "x"},
            {"role": "assistant", "content": "hello"},
            {"role": "user", "content": 3}
        ])));
        assert_eq!(history.len(), 2);
        assert_eq!(history[0]["role"], "user");
        assert_eq!(history[1]["role"], "assistant");
        assert_eq!(mode_flag(Some(&json!("on"))), Some("on"));
        assert_eq!(mode_flag(Some(&json!("auto"))), None);
        assert_eq!(reasoning_level(Some(&json!("high"))), Some("high"));
        assert_eq!(reasoning_level(Some(&json!("huge"))), None);
    }

    #[test]
    fn resume_run_id_is_validated_and_returned() {
        let body: Map<String, Value> = serde_json::from_value(json!({
            "resumeRunId": "run_existing-1"
        }))
        .unwrap();
        assert_eq!(requested_resume_id(&body).as_deref(), Some("run_existing-1"));
        for bad in ["", "run_", "abc", "run_has space", "run_bad/slash"] {
            let body: Map<String, Value> =
                serde_json::from_value(json!({ "resumeRunId": bad })).unwrap();
            assert!(requested_resume_id(&body).is_none(), "accepted {bad:?}");
        }
    }

    #[tokio::test]
    async fn chat_proxies_to_runtime_and_returns_answer() {
        let (db, service, path) = setup().await;
        // Seed an LLM config so the provider gate passes.
        sqlx::query("INSERT INTO SystemConfig (key, value) VALUES ('llm_config', ?1)")
            .bind(json!({"provider":"openai","baseUrl":"http://127.0.0.1:1/v1","model":"m","apiKey":"k"}).to_string())
            .execute(db.pool())
            .await
            .unwrap();
        let mock = Router::new().route(
            "/runs",
            post(|| async {
                Json(json!({
                    "success": true,
                    "runId": "run_test",
                    "status": "completed",
                    "output": "Hello from agent",
                }))
            }),
        );
        let py_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, mock).await;
        });
        let app = build_harness_chat_router(service, format!("http://{py_addr}"));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let resp = crate::safe_http::shared_client()
            .post(format!("{base}/api/harness/chat"))
            .header("origin", base)
            .json(&json!({"query": "hello", "history": [{"role":"user","content":"earlier"}]}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["success"], true);
        assert_eq!(body["content"], "Hello from agent");
        assert_eq!(body["runId"], "run_test");

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn chat_stream_appends_client_final_with_memory() {
        let (db, service, path) = setup().await;
        sqlx::query("INSERT INTO SystemConfig (key, value) VALUES ('llm_config', ?1)")
            .bind(json!({"provider":"openai","baseUrl":"http://127.0.0.1:1/v1","model":"m","apiKey":"k"}).to_string())
            .execute(db.pool())
            .await
            .unwrap();
        const SSE: &str = "id: 1\nevent: run.started\ndata: {\"data\":{}}\n\n\
id: 2\nevent: memory.retrieved\ndata: {\"data\":{\"selected\":1}}\n\n\
id: 3\nevent: run.completed\ndata: {\"type\":\"run.completed\",\"data\":{\"steps\":1}}\n\n\
id: 4\nevent: stream.end\ndata: {}\n\n";
        let mock = Router::new()
            .route(
                "/runs",
                post(|| async {
                    Json(json!({
                        "success": true,
                        "runId": "run_test",
                        "status": "running",
                    }))
                }),
            )
            .route(
                "/runs/{run_id}/stream",
                get(move || async {
                    (
                        [(
                            axum::http::header::CONTENT_TYPE,
                            "text/event-stream",
                        )],
                        SSE,
                    )
                }),
            )
            .route(
                "/runs/{run_id}",
                get(|| async {
                    Json(json!({
                        "success": true,
                        "run": {
                            "id": "run_test",
                            "status": "completed",
                            "output": "Done",
                            "provider": "p",
                            "model": "m",
                            "memory": {
                                "action": "saved",
                                "memoryType": "semantic",
                                "scope": "user",
                            },
                        },
                    }))
                }),
            );
        let py_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, mock).await;
        });
        let app = build_harness_chat_router(service, format!("http://{py_addr}"));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let resp = crate::safe_http::shared_client()
            .post(format!("{base}/api/harness/chat/stream"))
            .header("origin", base)
            .json(&json!({"query": "hello", "chatId": "chat_test"}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.text().await.unwrap();
        assert!(body.contains("event: client.run"), "{body}");
        assert!(body.contains("event: client.final"), "{body}");
        assert!(
            body.contains("\"memory\":{\"action\":\"saved\",\"memoryType\":\"semantic\",\"scope\":\"user\"}"),
            "{body}"
        );
        assert!(body.contains("\"runId\":\"run_test\""), "{body}");
        assert!(body.contains("\"output\":\"Done\""), "{body}");

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn challenge_stance_normalizes_variants() {
        assert_eq!(challenge_stance(Some(&json!("balanced"))), Some("balanced"));
        assert_eq!(challenge_stance(Some(&json!("RED_TEAM"))), Some("red_team"));
        assert_eq!(challenge_stance(Some(&json!(" red team "))), Some("red_team"));
        assert_eq!(challenge_stance(Some(&json!("red-team"))), Some("red_team"));
        assert_eq!(challenge_stance(Some(&json!("direct"))), Some("direct"));
        assert_eq!(challenge_stance(Some(&json!("unknown"))), None);
        assert_eq!(challenge_stance(None), None);
    }
}
