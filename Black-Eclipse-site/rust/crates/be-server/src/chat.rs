//! Native per-conversation chat workspace routes:
//! `/api/chat/checkpoints`, `/api/chat/notebook`, `/api/chat/session/clone`
//! and `/api/chat/session/file`.
//!
//! Session data lives on disk under `.black-eclipse/sessions/<chatId>/`
//! (overridable via `BLACK_ECLIPSE_SESSION_ROOT`). Chat ids and file names are
//! untrusted path segments and are validated before any filesystem access.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::{Body, Bytes};
use axum::extract::{Query, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::StreamExt;
use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

const MAX_CHECKPOINTS_PER_CHAT: usize = 50;
const MAX_SNAPSHOT_BYTES: usize = 2 * 1024 * 1024;
const MAX_LABEL_LEN: usize = 120;
const NOTEBOOK_MAX_CELLS: usize = 100;
const NOTEBOOK_MAX_SOURCE_CHARS: usize = 20_000;
const NOTEBOOK_MAX_INPUT_BYTES: usize = 2_000_000;
const NOTEBOOK_MAX_DOC_CHARS: usize = 24_000_000;
const NOTEBOOK_MAX_FILE_BYTES: u64 = 32_000_000;
const MAX_CONTEXT_FILES: usize = 500;

#[derive(Clone)]
struct ChatState {
    python_base: String,
}

pub fn build_chat_router(python_base: impl Into<String>) -> Router {
    Router::new()
        .route(
            "/api/chat/checkpoints",
            get(get_checkpoints).post(create_checkpoint).delete(delete_checkpoint),
        )
        .route("/api/chat/notebook", get(get_notebook).post(write_notebook_route))
        .route(
            "/api/chat/session",
            get(get_session)
                .post(upload_session_file)
                .delete(delete_session_file),
        )
        // Raw streaming upload for large files / datasets. The JSON route above
        // stays for small compatibility uploads; this one never buffers the
        // whole body in memory and accepts multi-GB files.
        .route("/api/chat/session/upload", post(upload_session_file_stream))
        .route(
            "/api/chat/session/project",
            get(get_session_project).post(save_session_project),
        )
        .route("/api/chat/session/file", get(session_file))
        .route(
            "/api/chat/session/clone",
            axum::routing::post(clone_session),
        )
        .route(
            "/api/chat/transcript",
            get(get_transcript)
                .post(save_transcript)
                .delete(delete_transcript_route),
        )
        .with_state(ChatState {
            python_base: python_base.into(),
        })
}

fn validate_chat_id(chat_id: &str) -> Result<(), String> {
    let valid = !chat_id.is_empty()
        && chat_id.len() <= 64
        && chat_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if valid {
        Ok(())
    } else {
        Err("Invalid conversation id".into())
    }
}

fn validate_checkpoint_id(id: &str) -> Result<(), String> {
    let valid = !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if valid {
        Ok(())
    } else {
        Err("Invalid checkpoint id".into())
    }
}

fn sessions_root() -> PathBuf {
    if let Ok(override_dir) = std::env::var("BLACK_ECLIPSE_SESSION_ROOT") {
        if !override_dir.trim().is_empty() {
            return PathBuf::from(override_dir);
        }
    }
    std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join(".black-eclipse")
        .join("sessions")
}

fn session_dir(chat_id: &str) -> Result<PathBuf, String> {
    validate_chat_id(chat_id)?;
    let root = sessions_root();
    let dir = root.join(chat_id);
    if !dir.starts_with(&root) {
        return Err("Invalid conversation id".into());
    }
    Ok(dir)
}

fn is_safe_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 160 {
        return false;
    }
    if trimmed == "." || trimmed == ".." || trimmed.starts_with('.') {
        return false;
    }
    if trimmed
        .chars()
        .any(|c| matches!(c, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*') || c.is_control())
    {
        return false;
    }
    let lower = trimmed.to_lowercase();
    let stem = lower.split('.').next().unwrap_or("");
    if matches!(stem, "con" | "prn" | "aux" | "nul")
        || stem
            .strip_prefix("com")
            .map(|rest| rest.len() == 1 && rest.as_bytes()[0].is_ascii_digit() && rest != "0")
            .unwrap_or(false)
        || stem
            .strip_prefix("lpt")
            .map(|rest| rest.len() == 1 && rest.as_bytes()[0].is_ascii_digit() && rest != "0")
            .unwrap_or(false)
    {
        return false;
    }
    if trimmed.chars().all(|c| c == '.' || c.is_whitespace()) {
        return false;
    }
    true
}

fn resolve_file(chat_id: &str, kind: &str, name: &str) -> Result<PathBuf, String> {
    let dir = session_dir(chat_id)?.join(kind);
    let trimmed = name.trim();
    if !is_safe_name(trimmed) {
        return Err("Invalid file name".into());
    }
    let full = dir.join(trimmed);
    if !full.starts_with(&dir) {
        return Err("Invalid file name".into());
    }
    Ok(full)
}

fn error_json(status: StatusCode, error: impl Into<String>) -> Response {
    (status, Json(json!({"error": error.into()}))).into_response()
}

fn session_error(err: String, invalid_status: StatusCode) -> Response {
    let code = if err.contains("conversation id") {
        Some("INVALID_CHAT_ID")
    } else if err.contains("checkpoint id") {
        Some("INVALID_CHECKPOINT_ID")
    } else if err.contains("file name") {
        Some("INVALID_FILE_NAME")
    } else {
        None
    };
    let status = if code.is_some() {
        invalid_status
    } else {
        StatusCode::NOT_FOUND
    };
    match code {
        Some(code) => (
            status,
            Json(json!({"error": err, "code": code})),
        )
            .into_response(),
        None => error_json(status, err),
    }
}

fn new_checkpoint_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!(
        "{}-{}",
        to_base36((nanos / 1_000_000) as u128),
        to_base36((nanos as u64 as u128).wrapping_mul(31) + seq as u128 % 217_678_842)
    )
}

fn to_base36(mut n: u128) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap()
}

fn format_iso_z_ms(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn now_iso_z() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    format_iso_z_ms(ms)
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

fn sanitize_label(label: &str) -> String {
    let mut collapsed = String::new();
    let mut last_break = false;
    for ch in label.chars() {
        if ch == '\r' || ch == '\n' {
            if !last_break {
                collapsed.push(' ');
            }
            last_break = true;
        } else {
            collapsed.push(ch);
            last_break = false;
        }
    }
    let trimmed = collapsed.trim();
    let text: String = if trimmed.is_empty() {
        "Checkpoint".into()
    } else {
        trimmed.to_string()
    };
    text.chars().take(MAX_LABEL_LEN).collect()
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| match v {
            Value::Object(map) => Some(map),
            _ => None,
        })
        .unwrap_or_default()
}

/* ------------------------------------------------------------ checkpoints */

fn checkpoint_path(chat_id: &str, id: &str) -> Result<PathBuf, String> {
    validate_checkpoint_id(id)?;
    let dir = session_dir(chat_id)?.join("checkpoints");
    let full = dir.join(format!("{id}.json"));
    if !full.starts_with(&dir) {
        return Err("Invalid checkpoint id".into());
    }
    Ok(full)
}

async fn list_checkpoints(chat_id: &str) -> Result<Vec<Value>, String> {
    validate_chat_id(chat_id)?;
    let dir = session_dir(chat_id)?.join("checkpoints");
    let mut reader = match tokio::fs::read_dir(&dir).await {
        Ok(reader) => reader,
        Err(_) => return Ok(Vec::new()),
    };
    let mut out = Vec::new();
    while let Ok(Some(entry)) = reader.next_entry().await {
        let Ok(file_type) = entry.file_type().await else { continue };
        if !file_type.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(id) = name.strip_suffix(".json") else { continue };
        if validate_checkpoint_id(id).is_err() {
            continue;
        }
        let raw = match tokio::fs::read_to_string(entry.path()).await {
            Ok(raw) => raw,
            Err(_) => continue,
        };
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else { continue };
        let label = parsed
            .get("label")
            .and_then(Value::as_str)
            .unwrap_or("Checkpoint");
        let created_at = parsed
            .get("createdAt")
            .and_then(Value::as_str)
            .unwrap_or("");
        let message_count = parsed
            .get("messages")
            .and_then(Value::as_array)
            .map(|items| items.len())
            .unwrap_or(0);
        out.push(json!({
            "id": id,
            "chatId": chat_id,
            "label": label,
            "createdAt": created_at,
            "messageCount": message_count,
            "bytes": raw.len(),
        }));
    }
    out.sort_by(|a, b| {
        let left = a.get("createdAt").and_then(Value::as_str).unwrap_or("");
        let right = b.get("createdAt").and_then(Value::as_str).unwrap_or("");
        right.cmp(left)
    });
    Ok(out)
}

async fn get_checkpoints(
    State(_state): State<ChatState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let chat_id = params.get("chatId").cloned().unwrap_or_default();
    if let Some(id) = params.get("id") {
        if let Err(err) = validate_chat_id(&chat_id) {
            return session_error(err, StatusCode::BAD_REQUEST);
        }
        let path = match checkpoint_path(&chat_id, id) {
            Ok(path) => path,
            Err(err) => return session_error(err, StatusCode::BAD_REQUEST),
        };
        let raw = match tokio::fs::read_to_string(&path).await {
            Ok(raw) => raw,
            Err(_) => return error_json(StatusCode::NOT_FOUND, "Checkpoint not found"),
        };
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
            return error_json(StatusCode::NOT_FOUND, "Checkpoint not found");
        };
        if !parsed
            .get("messages")
            .map(Value::is_array)
            .unwrap_or(false)
        {
            return error_json(StatusCode::NOT_FOUND, "Checkpoint not found");
        }
        return Json(json!({"success": true, "snapshot": parsed})).into_response();
    }
    match list_checkpoints(&chat_id).await {
        Ok(checkpoints) => Json(json!({"success": true, "checkpoints": checkpoints})).into_response(),
        Err(err) => session_error(err, StatusCode::BAD_REQUEST),
    }
}

async fn create_checkpoint(State(_state): State<ChatState>, body: Bytes) -> Response {
    let body = parse_body(&body);
    let chat_id = body
        .get("chatId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let label = body
        .get("label")
        .and_then(Value::as_str)
        .unwrap_or("Checkpoint");
    let dir = match session_dir(&chat_id).map(|d| d.join("checkpoints")) {
        Ok(dir) => dir,
        Err(err) => return session_error(err, StatusCode::BAD_REQUEST),
    };
    if let Err(err) = tokio::fs::create_dir_all(&dir).await {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, format!("{err}"));
    }
    let raw_messages = body
        .get("messages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let messages: Vec<Value> = raw_messages
        .into_iter()
        .filter(|m| {
            let Some(obj) = m.as_object() else { return false };
            obj.get("id").map(Value::is_string).unwrap_or(false)
                && obj.get("role").map(Value::is_string).unwrap_or(false)
                && obj.get("content").map(Value::is_string).unwrap_or(false)
        })
        .collect();
    let messages = if messages.len() > 200 {
        messages[messages.len() - 200..].to_vec()
    } else {
        messages
    };
    let id = new_checkpoint_id();
    let sanitized_label = sanitize_label(label);
    let created_at = now_iso_z();
    let snapshot = json!({
        "chatId": chat_id,
        "label": sanitized_label,
        "createdAt": created_at,
        "messages": messages,
    });
    let payload = snapshot.to_string();
    if payload.len() > MAX_SNAPSHOT_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({"error": "Conversation is too large to checkpoint", "code": "CHECKPOINT_TOO_LARGE"})),
        )
            .into_response();
    }
    let path = match checkpoint_path(&chat_id, &id) {
        Ok(path) => path,
        Err(err) => return session_error(err, StatusCode::BAD_REQUEST),
    };
    if let Err(err) = tokio::fs::write(&path, &payload).await {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, format!("{err}"));
    }
    if let Ok(existing) = list_checkpoints(&chat_id).await {
        if existing.len() > MAX_CHECKPOINTS_PER_CHAT {
            for stale in existing.into_iter().skip(MAX_CHECKPOINTS_PER_CHAT) {
                if let Some(stale_id) = stale.get("id").and_then(Value::as_str) {
                    if let Ok(stale_path) = checkpoint_path(&chat_id, stale_id) {
                        let _ = tokio::fs::remove_file(stale_path).await;
                    }
                }
            }
        }
    }
    Json(json!({
        "success": true,
        "checkpoint": {
            "id": id,
            "chatId": chat_id,
            "label": sanitized_label,
            "createdAt": created_at,
            "messageCount": messages.len(),
            "bytes": payload.len(),
        }
    }))
    .into_response()
}

async fn delete_checkpoint(
    State(_state): State<ChatState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let chat_id = params.get("chatId").cloned().unwrap_or_default();
    let id = params.get("id").cloned().unwrap_or_default();
    if id.is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "id is required");
    }
    let path = match checkpoint_path(&chat_id, &id) {
        Ok(path) => path,
        Err(err) => return session_error(err, StatusCode::BAD_REQUEST),
    };
    if let Err(err) = tokio::fs::remove_file(&path).await {
        if err.kind() != std::io::ErrorKind::NotFound {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, format!("{err}"));
        }
    }
    Json(json!({"success": true})).into_response()
}

/* -------------------------------------------------------------- notebook */

fn slice_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn plain_object(value: Option<&Value>) -> Map<String, Value> {
    match value {
        Some(Value::Object(map)) => map.clone(),
        _ => Map::new(),
    }
}

fn notebook_artifact(value: &Value) -> Option<Value> {
    let row = plain_object(Some(value));
    let name = row
        .get("name")
        .and_then(Value::as_str)
        .map(|s| slice_chars(s, 240))
        .unwrap_or_default();
    if name.is_empty() {
        return None;
    }
    let bytes = row
        .get("bytes")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .map(|n| json!(n))
        .unwrap_or(Value::Null);
    Some(json!({
        "id": row.get("id").and_then(Value::as_str).map(|s| slice_chars(s, 200)),
        "name": name,
        "bytes": bytes,
        "sha256": row.get("sha256").and_then(Value::as_str).map(|s| slice_chars(s, 128)),
        "mimeType": row.get("mimeType").and_then(Value::as_str).map(|s| slice_chars(s, 120)).unwrap_or_else(|| "application/octet-stream".into()),
        "downloadUrl": row.get("downloadUrl").and_then(Value::as_str).map(|s| slice_chars(s, 400)),
    }))
}

fn notebook_figure(value: Option<&Value>) -> Value {
    let row = plain_object(value);
    let Some(kind) = row.get("kind").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return Value::Null;
    };
    let label = row
        .get("label")
        .and_then(Value::as_str)
        .map(|s| slice_chars(s, 80))
        .unwrap_or_else(|| "computed".into());
    let artifact = row
        .get("artifact")
        .and_then(Value::as_str)
        .map(|s| slice_chars(s, 240));
    let series: Vec<Value> = row
        .get("series")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .take(24)
                .map(|item| {
                    let s = plain_object(Some(item));
                    let name = s
                        .get("name")
                        .map(|v| match v {
                            Value::String(text) => slice_chars(text, 120),
                            Value::Null => "Series".into(),
                            other => slice_chars(&other.to_string(), 120),
                        })
                        .unwrap_or_else(|| "Series".into());
                    let points = s
                        .get("points")
                        .and_then(|v| match v {
                            Value::Number(n) => n.as_f64(),
                            Value::String(text) => text.trim().parse::<f64>().ok(),
                            Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
                            _ => None,
                        })
                        .filter(|n| n.is_finite() && *n != 0.0)
                        .unwrap_or(0.0);
                    json!({"name": name, "points": points})
                })
                .collect()
        })
        .unwrap_or_default();
    let seed = row
        .get("seed")
        .filter(|v| v.is_number())
        .cloned()
        .unwrap_or(Value::Null);
    json!({
        "kind": slice_chars(kind, 80),
        "label": label,
        "artifact": artifact,
        "series": series,
        "seed": seed,
        "isEvidence": false,
    })
}

fn normalize_cell(value: &Value, chat_id: &str) -> Option<Value> {
    let row = plain_object(Some(value));
    let id = row.get("id").and_then(Value::as_str).unwrap_or("");
    let valid_id = !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !valid_id {
        return None;
    }
    let source = row
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if source.chars().count() > NOTEBOOK_MAX_SOURCE_CHARS {
        return None;
    }
    let allowed = ["idle", "running", "ok", "failed", "refused", "timed_out"];
    let stored = row
        .get("status")
        .and_then(Value::as_str)
        .filter(|s| allowed.contains(s))
        .unwrap_or("idle");
    let status = if stored == "running" { "idle" } else { stored };
    let now = now_iso_z();
    let cell_type = if row.get("cellType").and_then(Value::as_str) == Some("markdown") {
        "markdown"
    } else {
        "code"
    };
    let execution_count = row
        .get("executionCount")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .map(|n| json!(n))
        .unwrap_or(Value::Null);
    let duration_ms = row
        .get("durationMs")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .map(|n| json!(n))
        .unwrap_or(Value::Null);
    let outputs = Value::Object(plain_object(row.get("outputs")));
    let artifacts: Vec<Value> = row
        .get("artifacts")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(notebook_artifact)
                .take(20)
                .collect()
        })
        .unwrap_or_default();
    let figure = notebook_figure(row.get("figure"));
    let created_at = row
        .get("createdAt")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| now.clone());
    let updated_at = row
        .get("updatedAt")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or(now);
    let error = row
        .get("error")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| slice_chars(s, 4000))
        .map(Value::String)
        .unwrap_or(Value::Null);
    let mut cell = Map::new();
    cell.insert("id".into(), json!(id));
    cell.insert("chatId".into(), json!(chat_id));
    cell.insert("cellType".into(), json!(cell_type));
    cell.insert("source".into(), json!(source));
    cell.insert("language".into(), json!("python"));
    cell.insert("status".into(), json!(status));
    cell.insert("executionCount".into(), execution_count);
    cell.insert("durationMs".into(), duration_ms);
    cell.insert("outputs".into(), outputs);
    cell.insert("artifacts".into(), Value::Array(artifacts));
    cell.insert("figure".into(), figure);
    cell.insert("provenance".into(), json!("computed"));
    cell.insert("createdAt".into(), json!(created_at));
    cell.insert("updatedAt".into(), json!(updated_at));
    cell.insert("error".into(), error);
    if let Some(author) = row
        .get("author")
        .and_then(Value::as_str)
        .filter(|a| *a == "agent" || *a == "user")
    {
        cell.insert("author".into(), json!(author));
    }
    if let Some(group) = row
        .get("groupId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        cell.insert("groupId".into(), json!(slice_chars(group, 120)));
    }
    if let Some(saved) = row
        .get("savedTo")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        cell.insert("savedTo".into(), json!(slice_chars(saved, 500)));
    }
    if let Some(chart) = row
        .get("chartBlockId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        cell.insert("chartBlockId".into(), json!(slice_chars(chart, 200)));
    }
    if let Some(Value::Object(inputs)) = row.get("inputs") {
        cell.insert("inputs".into(), Value::Object(inputs.clone()));
    }
    Some(Value::Object(cell))
}

fn notebook_path(chat_id: &str) -> Result<PathBuf, String> {
    Ok(session_dir(chat_id)?.join("notebook.json"))
}

fn empty_notebook(chat_id: &str) -> Value {
    json!({
        "chatId": chat_id,
        "version": 1,
        "cells": [],
        "updatedAt": now_iso_z(),
    })
}

async fn read_notebook(chat_id: &str) -> Value {
    let path = match notebook_path(chat_id) {
        Ok(path) => path,
        Err(_) => return empty_notebook(chat_id),
    };
    let Ok(meta) = tokio::fs::metadata(&path).await else {
        return empty_notebook(chat_id);
    };
    if meta.len() > NOTEBOOK_MAX_FILE_BYTES {
        return empty_notebook(chat_id);
    }
    let Ok(raw) = tokio::fs::read_to_string(&path).await else {
        return empty_notebook(chat_id);
    };
    let Ok(Value::Object(parsed)) = serde_json::from_str::<Value>(&raw) else {
        return empty_notebook(chat_id);
    };
    let cells: Vec<Value> = parsed
        .get("cells")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|cell| normalize_cell(cell, chat_id))
                .take(NOTEBOOK_MAX_CELLS)
                .collect()
        })
        .unwrap_or_default();
    let updated_at = parsed
        .get("updatedAt")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(now_iso_z);
    json!({
        "chatId": chat_id,
        "version": 1,
        "cells": cells,
        "updatedAt": updated_at,
    })
}

fn validate_notebook_write(chat_id: &str, cells: &[Value]) -> Result<Value, String> {
    if cells.len() > NOTEBOOK_MAX_CELLS {
        return Err(format!(
            "a notebook may hold at most {NOTEBOOK_MAX_CELLS} cells"
        ));
    }
    for raw in cells {
        let row = plain_object(Some(raw));
        let id = row.get("id").and_then(Value::as_str).unwrap_or("");
        let valid_id = !id.is_empty()
            && id.len() <= 80
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        if !valid_id {
            return Err("a cell has an invalid id".into());
        }
        let source = row.get("source").and_then(Value::as_str).unwrap_or("");
        if source.chars().count() > NOTEBOOK_MAX_SOURCE_CHARS {
            return Err(format!(
                "cell {id} is longer than {NOTEBOOK_MAX_SOURCE_CHARS} characters"
            ));
        }
        let inputs = row.get("inputs").cloned().unwrap_or_else(|| json!({}));
        if inputs.to_string().len() > NOTEBOOK_MAX_INPUT_BYTES {
            return Err(format!("cell {id} has more data than a cell may hold"));
        }
    }
    let normalized: Vec<Value> = cells
        .iter()
        .filter_map(|cell| normalize_cell(cell, chat_id))
        .take(NOTEBOOK_MAX_CELLS)
        .collect();
    let document = json!({
        "chatId": chat_id,
        "version": 1,
        "cells": normalized,
        "updatedAt": now_iso_z(),
    });
    if document.to_string().len() > NOTEBOOK_MAX_DOC_CHARS {
        return Err("the notebook is larger than a conversation may hold".into());
    }
    Ok(document)
}

async fn get_notebook(
    State(_state): State<ChatState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let chat_id = params.get("chatId").cloned().unwrap_or_default();
    let valid = !chat_id.is_empty()
        && chat_id.len() <= 64
        && chat_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !valid {
        return error_json(StatusCode::BAD_REQUEST, "a valid chatId is required");
    }
    let notebook = read_notebook(&chat_id).await;
    Json(json!({"success": true, "notebook": notebook})).into_response()
}

async fn write_notebook_route(State(_state): State<ChatState>, body: Bytes) -> Response {
    let body = parse_body(&body);
    let chat_id = body
        .get("chatId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let valid = !chat_id.is_empty()
        && chat_id.len() <= 64
        && chat_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !valid {
        return error_json(StatusCode::BAD_REQUEST, "a valid chatId is required");
    }
    let list = body
        .get("cells")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let document = match validate_notebook_write(&chat_id, &list) {
        Ok(document) => document,
        Err(message) => return error_json(StatusCode::BAD_REQUEST, message),
    };
    let path = match notebook_path(&chat_id) {
        Ok(path) => path,
        Err(err) => return error_json(StatusCode::BAD_REQUEST, err),
    };
    if let Some(parent) = path.parent() {
        if let Err(err) = tokio::fs::create_dir_all(parent).await {
            return error_json(StatusCode::BAD_REQUEST, format!("{err}"));
        }
    }
    if let Err(err) = tokio::fs::write(&path, document.to_string()).await {
        return error_json(StatusCode::BAD_REQUEST, format!("{err}"));
    }
    Json(json!({"success": true, "notebook": document})).into_response()
}

/* ------------------------------------------------------- session workspace */

const SESSION_MAX_FILE_BYTES: usize = 8 * 1024 * 1024;
const SESSION_STREAM_MAX_FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const SESSION_MAX_DOC_CHARS: usize = 100_000;
const SESSION_MAX_TOTAL_DOC_CHARS: usize = 200_000;
/// How many leading bytes of a context file are read for text extraction.
/// 100k chars is at most 400 KB in UTF-8; reading a bounded prefix keeps a
/// multi-GB dataset from ever being loaded into the server's memory.
const CONTEXT_EXTRACT_MAX_BYTES: u64 = 512 * 1024;

async fn read_prefix(path: &std::path::Path, limit: u64) -> Option<Vec<u8>> {
    let file = tokio::fs::File::open(path).await.ok()?;
    let mut out = Vec::new();
    let mut take = file.take(limit);
    take.read_to_end(&mut out).await.ok()?;
    Some(out)
}

fn is_text_extractable(name: &str) -> bool {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_lowercase())
        .unwrap_or_default();
    if ext.is_empty() {
        return true;
    }
    !matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "bmp" | "webp" | "ico" | "tif" | "tiff"
            | "heic" | "mp3" | "wav" | "flac" | "ogg" | "m4a" | "aac" | "mp4" | "mov"
            | "avi" | "mkv" | "webm" | "zip" | "gz" | "tar" | "rar" | "7z" | "bz2" | "xz"
            | "exe" | "dll" | "so" | "dylib" | "bin" | "iso" | "dmg" | "class" | "pyc"
            | "o" | "obj" | "woff" | "woff2" | "ttf" | "otf"
    )
}

fn base64_decode(input: &str) -> Vec<u8> {
    fn val(byte: u8) -> Option<u8> {
        match byte {
            b'A'..=b'Z' => Some(byte - b'A'),
            b'a'..=b'z' => Some(byte - b'a' + 26),
            b'0'..=b'9' => Some(byte - b'0' + 52),
            b'+' | b'-' => Some(62),
            b'/' | b'_' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::new();
    let mut buffer = 0u32;
    let mut bits = 0u32;
    for byte in input.bytes() {
        if byte == b'=' {
            break;
        }
        let Some(v) = val(byte) else { continue };
        buffer = (buffer << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xff) as u8);
        }
    }
    out
}

async fn ensure_session_dirs(chat_id: &str) -> Result<PathBuf, String> {
    let dir = session_dir(chat_id)?;
    tokio::fs::create_dir_all(dir.join("context"))
        .await
        .map_err(|e| e.to_string())?;
    tokio::fs::create_dir_all(dir.join("output"))
        .await
        .map_err(|e| e.to_string())?;
    Ok(dir)
}

async fn list_kind(chat_id: &str, kind: &str) -> Vec<Value> {
    let Ok(dir) = session_dir(chat_id).map(|d| d.join(kind)) else {
        return Vec::new();
    };
    let meta = if kind == "context" {
        read_context_meta(chat_id).await
    } else {
        Map::new()
    };
    let Ok(mut reader) = tokio::fs::read_dir(&dir).await else {
        return Vec::new();
    };
    let mut files = Vec::new();
    while let Ok(Some(entry)) = reader.next_entry().await {
        let Ok(file_type) = entry.file_type().await else { continue };
        if !file_type.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(stat) = entry.metadata().await else { continue };
        let updated_ms = stat
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let mut row = Map::new();
        row.insert("name".into(), json!(name));
        row.insert("kind".into(), json!(kind));
        row.insert("bytes".into(), json!(stat.len()));
        row.insert("updatedAt".into(), json!(format_iso_z_ms(updated_ms)));
        row.insert("textExtractable".into(), json!(is_text_extractable(&name)));
        if let Some(Value::Object(meta_obj)) = meta.get(&name) {
            for (k, v) in meta_obj {
                row.insert(k.clone(), v.clone());
            }
        }
        files.push(Value::Object(row));
    }
    files.sort_by(|a, b| {
        let left = a.get("updatedAt").and_then(Value::as_str).unwrap_or("");
        let right = b.get("updatedAt").and_then(Value::as_str).unwrap_or("");
        right.cmp(left)
    });
    files
}

async fn measure_context_chars(chat_id: &str) -> usize {
    let files = list_kind(chat_id, "context").await;
    let mut total = 0usize;
    for file in files {
        if total >= SESSION_MAX_TOTAL_DOC_CHARS {
            break;
        }
        let Some(name) = file.get("name").and_then(Value::as_str) else {
            continue;
        };
        let Ok(path) = resolve_file(chat_id, "context", name) else {
            continue;
        };
        let ext = name
            .rsplit_once('.')
            .map(|(_, e)| e.to_lowercase())
            .unwrap_or_default();
        // Plain-text extraction parity; opaque binaries/archives contribute 0.
        if !is_text_extractable(name) || matches!(ext.as_str(), "pdf" | "docx" | "pptx" | "xlsx") {
            continue;
        }
        let Some(bytes) = read_prefix(&path, CONTEXT_EXTRACT_MAX_BYTES).await else {
            continue;
        };
        let text = String::from_utf8_lossy(&bytes);
        let chars = text.chars().count();
        let contribution = chars
            .min(SESSION_MAX_DOC_CHARS)
            .min(SESSION_MAX_TOTAL_DOC_CHARS - total);
        total += contribution;
    }
    total
}

async fn get_session(
    State(_state): State<ChatState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let chat_id = params.get("chatId").cloned().unwrap_or_default();
    let dir = match ensure_session_dirs(&chat_id).await {
        Ok(dir) => dir,
        Err(err) => return session_error(err, StatusCode::BAD_REQUEST),
    };
    let mut context = list_kind(&chat_id, "context").await;
    let output = list_kind(&chat_id, "output").await;
    context.extend(output);
    let context_chars = measure_context_chars(&chat_id).await;
    Json(json!({
        "success": true,
        "session": {
            "chatId": chat_id,
            "path": dir.to_string_lossy(),
            "files": context,
            "contextChars": context_chars,
            "contextLimitChars": SESSION_MAX_TOTAL_DOC_CHARS,
        }
    }))
    .into_response()
}

async fn upload_session_file(State(_state): State<ChatState>, body: Bytes) -> Response {
    let body = parse_body(&body);
    let chat_id = body
        .get("chatId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let kind = body.get("kind").and_then(Value::as_str).unwrap_or("");
    if kind != "context" && kind != "output" {
        return error_json(
            StatusCode::BAD_REQUEST,
            "kind must be 'context' or 'output'",
        );
    }
    let name = body.get("name").and_then(Value::as_str).unwrap_or("");
    if name.is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "name is required");
    }
    let content_base64 = body
        .get("contentBase64")
        .and_then(Value::as_str)
        .unwrap_or("");
    if content_base64.is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "contentBase64 is required");
    }
    let bytes = base64_decode(content_base64);
    if bytes.len() > SESSION_MAX_FILE_BYTES {
        return error_json(
            StatusCode::PAYLOAD_TOO_LARGE,
            "File exceeds 8MB limit",
        );
    }
    if let Err(err) = validate_chat_id(&chat_id) {
        return session_error(err, StatusCode::BAD_REQUEST);
    }
    let trimmed_name = name.trim();
    if !is_safe_name(trimmed_name) {
        return session_error("Invalid file name".into(), StatusCode::BAD_REQUEST);
    }
    if let Err(err) = ensure_session_dirs(&chat_id).await {
        return session_error(err, StatusCode::BAD_REQUEST);
    }
    if kind == "context" {
        let existing = list_kind(&chat_id, "context").await;
        let has_same = existing
            .iter()
            .any(|f| f.get("name").and_then(Value::as_str) == Some(trimmed_name));
        if !has_same && existing.len() >= MAX_CONTEXT_FILES {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({"error": "At most 20 context files", "code": "TOO_MANY_FILES"})),
            )
                .into_response();
        }
    }
    let full = match resolve_file(&chat_id, kind, trimmed_name) {
        Ok(path) => path,
        Err(err) => return session_error(err, StatusCode::BAD_REQUEST),
    };
    if let Err(err) = tokio::fs::write(&full, &bytes).await {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, format!("{err}"));
    }
    let meta = body
        .get("meta")
        .and_then(|v| coerce_provenance(v));
    if kind == "context" {
        if let Some(meta_value) = &meta {
            let mut current = read_context_meta(&chat_id).await;
            current.insert(trimmed_name.to_string(), meta_value.clone());
            let _ = write_context_meta(&chat_id, &current).await;
        }
    }
    let stat = tokio::fs::metadata(&full).await;
    let size = stat.as_ref().map(|s| s.len()).unwrap_or(bytes.len() as u64);
    let updated_ms = stat
        .ok()
        .and_then(|s| s.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let origin = if kind == "context" {
        meta.as_ref()
            .and_then(|m| m.get("origin"))
            .and_then(Value::as_str)
            .unwrap_or("upload")
    } else {
        "upload"
    };
    let mut file = Map::new();
    file.insert("name".into(), json!(trimmed_name));
    file.insert("kind".into(), json!(kind));
    file.insert("bytes".into(), json!(size));
    file.insert("updatedAt".into(), json!(format_iso_z_ms(updated_ms)));
    file.insert("textExtractable".into(), json!(is_text_extractable(trimmed_name)));
    file.insert("origin".into(), json!(origin));
    if kind == "context" {
        if let Some(Value::Object(meta_obj)) = &meta {
            for (k, v) in meta_obj {
                if !matches!(k.as_str(), "name" | "kind" | "bytes" | "updatedAt" | "textExtractable") {
                    file.insert(k.clone(), v.clone());
                }
            }
        }
    }
    Json(json!({"success": true, "file": Value::Object(file)})).into_response()
}

/// Raw streaming upload for large files / datasets.
///
/// `POST /api/chat/session/upload?chatId=...&kind=context&name=data.csv`
/// with (optional) `meta=<json>`. The body is the file bytes, streamed chunk by
/// chunk to a temporary file and atomically renamed on completion, so a 3 GB
/// dataset never sits in the server's RAM and a failed upload never clobbers
/// the previous file.
async fn upload_session_file_stream(
    State(_state): State<ChatState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
    body: Body,
) -> Response {
    let chat_id = params.get("chatId").cloned().unwrap_or_default();
    let kind = params.get("kind").cloned().unwrap_or_default();
    if kind != "context" && kind != "output" {
        return error_json(
            StatusCode::BAD_REQUEST,
            "kind must be 'context' or 'output'",
        );
    }
    let name = params.get("name").cloned().unwrap_or_default();
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "name is required");
    }
    if let Err(err) = validate_chat_id(&chat_id) {
        return session_error(err, StatusCode::BAD_REQUEST);
    }
    if !is_safe_name(trimmed_name) {
        return session_error("Invalid file name".into(), StatusCode::BAD_REQUEST);
    }
    if let Err(err) = ensure_session_dirs(&chat_id).await {
        return session_error(err, StatusCode::BAD_REQUEST);
    }
    if kind == "context" {
        let existing = list_kind(&chat_id, "context").await;
        let has_same = existing
            .iter()
            .any(|f| f.get("name").and_then(Value::as_str) == Some(trimmed_name));
        if !has_same && existing.len() >= MAX_CONTEXT_FILES {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({"error": format!("At most {MAX_CONTEXT_FILES} context files"), "code": "TOO_MANY_FILES"})),
            )
                .into_response();
        }
    }
    let full = match resolve_file(&chat_id, &kind, trimmed_name) {
        Ok(path) => path,
        Err(err) => return session_error(err, StatusCode::BAD_REQUEST),
    };
    let parent = match full.parent() {
        Some(parent) => parent.to_path_buf(),
        None => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "invalid file path"),
    };
    let tmp = parent.join(format!(".{}.{}.part", trimmed_name, now_ms()));
    let mut file = match tokio::fs::File::create(&tmp).await {
        Ok(file) => file,
        Err(err) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, format!("{err}")),
    };
    let mut total: u64 = 0;
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(chunk) => chunk,
            Err(err) => {
                drop(file);
                let _ = tokio::fs::remove_file(&tmp).await;
                return error_json(StatusCode::BAD_REQUEST, format!("Upload interrupted: {err}"));
            }
        };
        total += chunk.len() as u64;
        if total > SESSION_STREAM_MAX_FILE_BYTES {
            drop(file);
            let _ = tokio::fs::remove_file(&tmp).await;
            return error_json(
                StatusCode::PAYLOAD_TOO_LARGE,
                format!(
                    "File exceeds {}GB limit",
                    SESSION_STREAM_MAX_FILE_BYTES / (1024 * 1024 * 1024)
                ),
            );
        }
        if let Err(err) = file.write_all(&chunk).await {
            drop(file);
            let _ = tokio::fs::remove_file(&tmp).await;
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, format!("{err}"));
        }
    }
    if let Err(err) = file.flush().await {
        drop(file);
        let _ = tokio::fs::remove_file(&tmp).await;
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, format!("{err}"));
    }
    drop(file);
    if total == 0 {
        let _ = tokio::fs::remove_file(&tmp).await;
        return error_json(StatusCode::BAD_REQUEST, "File is empty");
    }
    // Replace any previous version only after the new bytes fully landed.
    let _ = tokio::fs::remove_file(&full).await;
    if let Err(err) = tokio::fs::rename(&tmp, &full).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, format!("{err}"));
    }
    let meta: Option<Value> = params
        .get("meta")
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|v| coerce_provenance(&v));
    if kind == "context" {
        if let Some(meta_value) = &meta {
            let mut current = read_context_meta(&chat_id).await;
            current.insert(trimmed_name.to_string(), meta_value.clone());
            let _ = write_context_meta(&chat_id, &current).await;
        }
    }
    let stat = tokio::fs::metadata(&full).await;
    let size = stat.as_ref().map(|s| s.len()).unwrap_or(total);
    let updated_ms = stat
        .ok()
        .and_then(|s| s.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or_else(now_ms);
    let origin = if kind == "context" {
        meta.as_ref()
            .and_then(|m| m.get("origin"))
            .and_then(Value::as_str)
            .unwrap_or("upload")
    } else {
        "upload"
    };
    let mut file = Map::new();
    file.insert("name".into(), json!(trimmed_name));
    file.insert("kind".into(), json!(kind));
    file.insert("bytes".into(), json!(size));
    file.insert("updatedAt".into(), json!(format_iso_z_ms(updated_ms)));
    file.insert("textExtractable".into(), json!(is_text_extractable(trimmed_name)));
    file.insert("origin".into(), json!(origin));
    if kind == "context" {
        if let Some(Value::Object(meta_obj)) = &meta {
            for (k, v) in meta_obj {
                if !matches!(k.as_str(), "name" | "kind" | "bytes" | "updatedAt" | "textExtractable") {
                    file.insert(k.clone(), v.clone());
                }
            }
        }
    }
    Json(json!({"success": true, "file": Value::Object(file)})).into_response()
}

/// Extract bounded, already-readable text for every text context file in a
/// conversation, shaped for the Python RunInput `documents` field. Large files
/// are read only as a leading prefix and marked `truncated`, matching the
/// front door's document budget.
pub(crate) async fn load_context_documents(chat_id: &str) -> Vec<Value> {
    let files = list_kind(chat_id, "context").await;
    let mut docs = Vec::new();
    let mut total = 0usize;
    for file in files {
        if total >= SESSION_MAX_TOTAL_DOC_CHARS {
            break;
        }
        let Some(name) = file.get("name").and_then(Value::as_str) else {
            continue;
        };
        let ext = name
            .rsplit_once('.')
            .map(|(_, e)| e.to_lowercase())
            .unwrap_or_default();
        if !is_text_extractable(name) || matches!(ext.as_str(), "pdf" | "docx" | "pptx" | "xlsx") {
            continue;
        }
        let Ok(path) = resolve_file(chat_id, "context", name) else {
            continue;
        };
        let Some(bytes) = read_prefix(&path, CONTEXT_EXTRACT_MAX_BYTES).await else {
            continue;
        };
        let full_size = tokio::fs::metadata(&path).await.map(|m| m.len()).unwrap_or(bytes.len() as u64);
        let whole_file_read = full_size <= bytes.len() as u64;
        let text = String::from_utf8_lossy(&bytes);
        let original_chars = text.chars().count();
        let remaining = SESSION_MAX_TOTAL_DOC_CHARS - total;
        let max_take = SESSION_MAX_DOC_CHARS.min(remaining);
        let mut taken = String::new();
        let mut count = 0usize;
        for ch in text.chars() {
            if count >= max_take {
                break;
            }
            taken.push(ch);
            count += 1;
        }
        if taken.trim().is_empty() {
            continue;
        }
        let truncated = !whole_file_read || count < original_chars;
        total += count;
        let mut doc = Map::new();
        doc.insert("name".into(), json!(name));
        doc.insert("text".into(), json!(taken));
        if truncated {
            let reported_original = if whole_file_read {
                original_chars
            } else {
                original_chars.max(full_size as usize)
            };
            doc.insert("truncated".into(), json!(true));
            doc.insert("originalChars".into(), json!(reported_original));
        }
        docs.push(Value::Object(doc));
    }
    docs
}

async fn delete_session_file(
    State(_state): State<ChatState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let chat_id = params.get("chatId").cloned().unwrap_or_default();
    let kind = params.get("kind").cloned().unwrap_or_default();
    let name = params.get("name").cloned().unwrap_or_default();
    if kind != "context" && kind != "output" {
        return error_json(
            StatusCode::BAD_REQUEST,
            "kind must be 'context' or 'output'",
        );
    }
    if name.is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "name is required");
    }
    let path = match resolve_file(&chat_id, &kind, &name) {
        Ok(path) => path,
        Err(err) => return session_error(err, StatusCode::BAD_REQUEST),
    };
    if let Err(err) = tokio::fs::remove_file(&path).await {
        return error_json(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Session operation failed: {err}"),
        );
    }
    if kind == "context" {
        let mut current = read_context_meta(&chat_id).await;
        current.remove(name.trim());
        let _ = write_context_meta(&chat_id, &current).await;
    }
    Json(json!({"success": true})).into_response()
}

/* ------------------------------------------------------- session project */

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn project_path(chat_id: &str) -> Result<PathBuf, String> {
    Ok(session_dir(chat_id)?.join("project.json"))
}

async fn read_session_project(chat_id: &str) -> Option<Value> {
    validate_chat_id(chat_id).ok()?;
    let path = project_path(chat_id).ok()?;
    let raw = tokio::fs::read_to_string(path).await.ok()?;
    let parsed = serde_json::from_str::<Value>(&raw).ok()?;
    let obj = parsed.as_object()?;
    let workspace_root_id = obj
        .get("workspaceRootId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let workspace_path = obj
        .get("workspacePath")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let updated_at = obj
        .get("updatedAt")
        .and_then(Value::as_i64)
        .unwrap_or_else(now_ms);
    Some(json!({
        "chatId": chat_id,
        "workspaceRootId": workspace_root_id,
        "workspacePath": workspace_path,
        "updatedAt": updated_at,
    }))
}

async fn write_session_project(
    chat_id: &str,
    root_id: Option<&str>,
    root_path: Option<&str>,
) -> Result<Value, String> {
    ensure_session_dirs(chat_id).await?;
    let stored = json!({
        "chatId": chat_id,
        "workspaceRootId": root_id,
        "workspacePath": root_path,
        "updatedAt": now_ms(),
    });
    let path = project_path(chat_id)?;
    tokio::fs::write(path, stored.to_string())
        .await
        .map_err(|e| e.to_string())?;
    Ok(stored)
}

fn operator_token() -> Option<String> {
    for key in ["HARNESS_RUNTIME_OPERATOR_TOKEN", "CRON_SECRET", "HARNESS_AUTH_SECRET"] {
        if let Ok(value) = std::env::var(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() && trimmed != "change-me-to-a-random-secret" {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

async fn python_workspace_roots(
    base: &str,
) -> Result<(Vec<Value>, Option<String>, Option<String>, Option<String>), reqwest::StatusCode> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|_| reqwest::StatusCode::INTERNAL_SERVER_ERROR)?;
    let mut req = client.get(format!("{}/workspace/roots", base.trim_end_matches('/')));
    if let Some(token) = operator_token() {
        req = req.header("x-harness-operator", token);
    }
    let resp = req.send().await.map_err(|_| reqwest::StatusCode::SERVICE_UNAVAILABLE)?;
    if !resp.status().is_success() {
        return Err(resp.status());
    }
    let body: Value = resp.json().await.map_err(|_| reqwest::StatusCode::INTERNAL_SERVER_ERROR)?;
    let roots = body
        .get("roots")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let text_field = |key: &str| {
        body.get(key)
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    let default_root = text_field("defaultRoot");
    let fallback_root = text_field("fallbackRoot");
    let selected_root_id = text_field("selectedRootId");
    Ok((roots, default_root, fallback_root, selected_root_id))
}

async fn select_trusted_root(base: &str, root_id: &str) {
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
    else {
        return;
    };
    let mut req = client
        .post(format!("{}/workspace/roots/select", base.trim_end_matches('/')))
        .json(&json!({"rootId": root_id}));
    if let Some(token) = operator_token() {
        req = req.header("x-harness-operator", token);
    }
    let _ = req.send().await;
}

async fn get_session_project(
    State(state): State<ChatState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let chat_id = params.get("chatId").cloned().unwrap_or_default();
    if validate_chat_id(&chat_id).is_err() {
        return error_json(StatusCode::BAD_REQUEST, "a valid chatId is required");
    }
    let project = read_session_project(&chat_id).await;
    let (roots, default_root, fallback_root, selected_root_id, runtime) =
        match python_workspace_roots(&state.python_base).await {
            Ok((roots, default_root, fallback_root, selected_root_id)) => {
                (roots, default_root, fallback_root, selected_root_id, "ready")
            }
            Err(_) => (Vec::new(), None, None, None, "unavailable"),
        };
    Json(json!({
        "success": true,
        "project": project,
        "roots": roots,
        "runtime": runtime,
        "defaultRoot": default_root,
        "fallbackRoot": fallback_root,
        "selectedRootId": selected_root_id,
    }))
    .into_response()
}

async fn save_session_project(State(state): State<ChatState>, body: Bytes) -> Response {
    let body = parse_body(&body);
    let chat_id = body
        .get("chatId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if validate_chat_id(&chat_id).is_err() {
        return error_json(StatusCode::BAD_REQUEST, "a valid chatId is required");
    }
    let root_id = body
        .get("rootId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let Some(root_id) = root_id else {
        return match write_session_project(&chat_id, None, None).await {
            Ok(project) => Json(json!({"success": true, "project": project})).into_response(),
            Err(err) => error_json(StatusCode::INTERNAL_SERVER_ERROR, err),
        };
    };
    let roots = match python_workspace_roots(&state.python_base).await {
        Ok((roots, _, _, _)) => roots,
        Err(status) => {
            if status == reqwest::StatusCode::SERVICE_UNAVAILABLE {
                return error_json(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "The Eclipse runtime is not available right now.",
                );
            }
            return error_json(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not check approved folders.",
            );
        }
    };
    let Some(root) = roots
        .iter()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(root_id.as_str()))
    else {
        return error_json(
            StatusCode::NOT_FOUND,
            "That folder is not approved for Eclipse.",
        );
    };
    select_trusted_root(&state.python_base, &root_id).await;
    let root_path = root.get("path").and_then(Value::as_str);
    match write_session_project(&chat_id, Some(&root_id), root_path).await {
        Ok(project) => Json(json!({"success": true, "project": project})).into_response(),
        Err(err) => error_json(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

/* ------------------------------------------------------- session file/clone */

fn percent_encode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '!' | '~' | '*' | '\'' | '(' | ')')
        {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn session_mime_for(name: &str) -> &'static str {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "txt" | "md" | "markdown" | "csv" | "tsv" | "json" | "jsonl" | "ndjson"
        | "yaml" | "yml" | "toml" | "ini" | "cfg" | "conf" | "log" | "xml" | "html"
        | "htm" | "css" | "js" | "mjs" | "cjs" | "jsx" | "ts" | "tsx" | "py" | "rs"
        | "go" | "java" | "c" | "h" | "cpp" | "hpp" | "cs" | "rb" | "php" | "sh"
        | "bash" | "ps1" | "sql" | "r" | "tex" | "ipynb" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

async fn session_file(
    State(_state): State<ChatState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let chat_id = params.get("chatId").cloned().unwrap_or_default();
    let kind = params.get("kind").cloned().unwrap_or_default();
    let name = params.get("name").cloned().unwrap_or_default();
    if kind != "context" && kind != "output" {
        return error_json(
            StatusCode::BAD_REQUEST,
            "kind must be 'context' or 'output'",
        );
    }
    if name.is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "name is required");
    }
    let path = match resolve_file(&chat_id, &kind, &name) {
        Ok(path) => path,
        Err(err) => return session_error(err, StatusCode::BAD_REQUEST),
    };
    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let mime = session_mime_for(&name);
            let mut resp = Response::new(axum::body::Body::from(bytes.clone()));
            *resp.status_mut() = StatusCode::OK;
            resp.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static(mime),
            );
            if let Ok(value) = HeaderValue::from_str("nosniff") {
                resp.headers_mut().insert(
                    axum::http::HeaderName::from_static("x-content-type-options"),
                    value,
                );
            }
            if mime.starts_with("text/") || mime == "image/svg+xml" {
                if let Ok(value) = HeaderValue::from_str("sandbox") {
                    resp.headers_mut().insert(
                        axum::http::HeaderName::from_static("content-security-policy"),
                        value,
                    );
                }
            }
            if let Ok(value) = HeaderValue::from_str(&format!(
                "inline; filename=\"{}\"",
                percent_encode(&name)
            )) {
                resp.headers_mut()
                    .insert(header::CONTENT_DISPOSITION, value);
            }
            if let Ok(value) = HeaderValue::from_str(&bytes.len().to_string()) {
                resp.headers_mut().insert(header::CONTENT_LENGTH, value);
            }
            resp
        }
        Err(_) => error_json(StatusCode::NOT_FOUND, format!("ENOENT: no such file or directory, open '{}'", path.display())),
    }
}

fn coerce_provenance(raw: &Value) -> Option<Value> {
    let blob = raw.as_object()?;
    let origin = blob
        .get("origin")
        .and_then(Value::as_str)
        .filter(|o| matches!(*o, "upload" | "project" | "paste"))?;
    Some(json!({
        "origin": origin,
        "sourcePath": blob.get("sourcePath").and_then(Value::as_str),
        "rootId": blob.get("rootId").and_then(Value::as_str),
        "rootLabel": blob.get("rootLabel").and_then(Value::as_str),
    }))
}

async fn read_context_meta(chat_id: &str) -> Map<String, Value> {
    let Ok(path) = session_dir(chat_id).map(|d| d.join("context-meta.json")) else {
        return Map::new();
    };
    let Ok(raw) = tokio::fs::read_to_string(path).await else {
        return Map::new();
    };
    let Ok(Value::Object(parsed)) = serde_json::from_str::<Value>(&raw) else {
        return Map::new();
    };
    let mut out = Map::new();
    for (name, value) in parsed {
        if let Some(meta) = coerce_provenance(&value) {
            out.insert(name, meta);
        }
    }
    out
}

async fn write_context_meta(chat_id: &str, meta: &Map<String, Value>) -> Result<(), String> {
    let path = session_dir(chat_id)?.join("context-meta.json");
    tokio::fs::write(path, Value::Object(meta.clone()).to_string())
        .await
        .map_err(|e| e.to_string())
}

async fn clone_session(State(_state): State<ChatState>, body: Bytes) -> Response {
    let body = parse_body(&body);
    let from_chat = body
        .get("fromChatId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let to_chat = body
        .get("toChatId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if from_chat.is_empty() || to_chat.is_empty() {
        return error_json(
            StatusCode::BAD_REQUEST,
            "fromChatId and toChatId are required",
        );
    }
    if let Err(err) = validate_chat_id(&from_chat).and_then(|_| validate_chat_id(&to_chat)) {
        return session_error(err, StatusCode::BAD_REQUEST);
    }
    if from_chat == to_chat {
        return Json(json!({"success": true, "copied": 0})).into_response();
    }
    let target_dir = match session_dir(&to_chat) {
        Ok(dir) => dir,
        Err(err) => return session_error(err, StatusCode::BAD_REQUEST),
    };
    for sub in ["context", "output"] {
        if let Err(err) = tokio::fs::create_dir_all(target_dir.join(sub)).await {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, format!("{err}"));
        }
    }
    let source_dir = match session_dir(&from_chat) {
        Ok(dir) => dir.join("context"),
        Err(err) => return session_error(err, StatusCode::BAD_REQUEST),
    };
    let Ok(mut reader) = tokio::fs::read_dir(&source_dir).await else {
        return Json(json!({"success": true, "copied": 0})).into_response();
    };
    let source_meta = read_context_meta(&from_chat).await;
    let mut target_meta = Map::new();
    let mut copied = 0usize;
    while let Ok(Some(entry)) = reader.next_entry().await {
        if copied >= MAX_CONTEXT_FILES {
            break;
        }
        let Ok(file_type) = entry.file_type().await else { continue };
        if !file_type.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !is_safe_name(&name) {
            continue;
        }
        let trimmed = name.trim();
        let target = target_dir.join("context").join(trimmed);
        if tokio::fs::copy(entry.path(), &target).await.is_ok() {
            if let Some(meta) = source_meta.get(trimmed) {
                target_meta.insert(trimmed.to_string(), meta.clone());
            }
            copied += 1;
        }
    }
    if !target_meta.is_empty() {
        let mut current = read_context_meta(&to_chat).await;
        for (key, value) in target_meta {
            current.insert(key, value);
        }
        let _ = write_context_meta(&to_chat, &current).await;
    }
    Json(json!({"success": true, "copied": copied})).into_response()
}

/* --------------------------------------------------------- transcripts */

const MAX_TRANSCRIPT_MESSAGES: usize = 400;
const MAX_REBUILT_MESSAGES: usize = 400;
const RECONCILE_INTERVAL_MS: i64 = 5 * 60_000;
const RUN_AFTER_PROMPT_SLACK_MS: i64 = 60_000;

static LAST_RECONCILE_MS: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

fn transcript_path(chat_id: &str) -> Result<PathBuf, String> {
    Ok(session_dir(chat_id)?.join("transcript.json"))
}

fn compaction_path(chat_id: &str) -> Result<PathBuf, String> {
    Ok(session_dir(chat_id)?.join("compaction.json"))
}

fn parse_iso_ms(text: &str) -> Option<i64> {
    let s = text.trim();
    if s.len() < 10 {
        return None;
    }
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let m: i64 = s.get(5..7)?.parse().ok()?;
    let d: i64 = s.get(8..10)?.parse().ok()?;
    let y_adj = if m <= 2 { y - 1 } else { y };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = y_adj - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let mut ms = (era * 146_097 + doe - 719_468) * 86_400_000;
    if s.len() > 10 {
        let time = &s[11..];
        let mut offset_ms = 0i64;
        let main = if let Some(stem) = time.strip_suffix('Z').or_else(|| time.strip_suffix('z')) {
            stem
        } else if let Some(pos) = time.rfind(['+', '-']) {
            let sign = if time.as_bytes()[pos] == b'+' { 1 } else { -1 };
            let off = &time[pos + 1..];
            let mut parts = off.split(':');
            let oh: i64 = parts.next().unwrap_or("0").parse().unwrap_or(0);
            let om: i64 = parts.next().unwrap_or("0").parse().unwrap_or(0);
            offset_ms = sign * (oh * 3_600_000 + om * 60_000);
            &time[..pos]
        } else {
            time
        };
        let mut parts = main.split(':');
        let h: i64 = parts.next().unwrap_or("0").parse().ok()?;
        let mi: i64 = parts.next().unwrap_or("0").parse().ok()?;
        let sec_part = parts.next().unwrap_or("0");
        let (sec, frac) = if let Some((sec, frac)) = sec_part.split_once('.') {
            let sec: i64 = sec.parse().ok()?;
            let mut digits: String = frac.chars().take(3).collect();
            while digits.len() < 3 {
                digits.push('0');
            }
            (sec, digits.parse::<i64>().ok()?)
        } else {
            (sec_part.parse().ok()?, 0)
        };
        ms += h * 3_600_000 + mi * 60_000 + sec * 1000 + frac - offset_ms;
    }
    Some(ms)
}

fn parse_iso_ms_opt(value: Option<&Value>) -> Option<i64> {
    value.and_then(Value::as_str).and_then(parse_iso_ms)
}

fn message_id(msg: &Value) -> String {
    match msg.get("id") {
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
        None => String::new(),
    }
}

fn is_terminal_message(msg: &Value) -> bool {
    matches!(
        msg.get("status").and_then(Value::as_str),
        Some("completed" | "error" | "cancelled")
    )
}

fn content_len(msg: &Value) -> usize {
    msg.get("content")
        .and_then(Value::as_str)
        .map(|s| s.chars().count())
        .unwrap_or(0)
}

fn merge_stored_messages(existing: &[Value], incoming: &[Value]) -> Vec<Value> {
    let mut merged: Vec<Value> = existing.to_vec();
    let mut index: std::collections::HashMap<String, usize> = merged
        .iter()
        .enumerate()
        .map(|(i, m)| (message_id(m), i))
        .collect();
    for message in incoming {
        let key = message_id(message);
        if let Some(at) = index.get(&key).copied() {
            let current = &merged[at];
            let current_terminal = is_terminal_message(current);
            let incoming_terminal = is_terminal_message(message);
            if incoming_terminal && !current_terminal {
                merged[at] = message.clone();
            } else if !current_terminal || incoming_terminal {
                if content_len(message) >= content_len(current) {
                    merged[at] = message.clone();
                }
            }
        } else {
            index.insert(key, merged.len());
            merged.push(message.clone());
        }
    }
    merged
}

async fn read_transcript(chat_id: &str) -> Option<Value> {
    validate_chat_id(chat_id).ok()?;
    let path = transcript_path(chat_id).ok()?;
    let raw = tokio::fs::read_to_string(path).await.ok()?;
    let mut parsed = serde_json::from_str::<Value>(&raw).ok()?;
    let obj = parsed.as_object_mut()?;
    if !obj.get("id").map(Value::is_string).unwrap_or(false)
        || !obj.get("messages").map(Value::is_array).unwrap_or(false)
    {
        return None;
    }
    // Attach the sibling project.json binding (if any) so the boot summary list
    // can group sessions by project without per-chat N+1 fetches.
    if let Some(proj) = read_session_project(chat_id).await {
        if let Some(root_id) = proj.get("workspaceRootId").cloned() {
            obj.insert("workspaceRootId".into(), root_id);
        }
        if let Some(root_path) = proj.get("workspacePath").cloned() {
            obj.insert("workspacePath".into(), root_path);
        }
    }
    Some(parsed)
}

async fn write_transcript(chat_id: &str, data: &Map<String, Value>) -> Result<Value, String> {
    ensure_session_dirs(chat_id).await?;
    let existing = read_transcript(chat_id).await;
    let existing_obj = existing.as_ref().and_then(Value::as_object);
    let incoming = data
        .get("messages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let existing_messages: Vec<Value> = existing_obj
        .and_then(|e| e.get("messages"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut messages = merge_stored_messages(&existing_messages, &incoming);
    if messages.len() > MAX_TRANSCRIPT_MESSAGES {
        messages = messages.split_off(messages.len() - MAX_TRANSCRIPT_MESSAGES);
    }
    let existing_ids: std::collections::HashSet<String> =
        existing_messages.iter().map(message_id).collect();
    let has_new_turn = existing.is_none()
        || incoming
            .iter()
            .any(|m| !existing_ids.contains(&message_id(m)));
    let now = now_ms();
    let title = data
        .get("title")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .or_else(|| {
            existing_obj
                .and_then(|e| e.get("title"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_default();
    let incoming_ts = data
        .get("timestamp")
        .and_then(Value::as_f64)
        .map(|n| n as i64)
        .unwrap_or(0);
    let existing_ts = existing_obj
        .and_then(|e| e.get("timestamp"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let timestamp = if has_new_turn {
        incoming_ts.max(existing_ts).max(now)
    } else {
        incoming_ts.max(existing_ts)
    };
    let created_at = match data.get("createdAt").and_then(Value::as_i64) {
        Some(created) => {
            let existing_created = existing_obj
                .and_then(|e| e.get("createdAt"))
                .and_then(Value::as_i64)
                .unwrap_or(created);
            created.min(existing_created)
        }
        None => existing_obj
            .and_then(|e| e.get("createdAt"))
            .and_then(Value::as_i64)
            .unwrap_or(now),
    };
    let updated_at = now;
    let mut stored = Map::new();
    stored.insert("id".into(), json!(chat_id));
    stored.insert("title".into(), json!(title));
    stored.insert("messages".into(), Value::Array(messages));
    stored.insert("timestamp".into(), json!(timestamp));
    stored.insert("createdAt".into(), json!(created_at));
    stored.insert("updatedAt".into(), json!(updated_at));

    let fallback = |key: &str| existing_obj.and_then(|e| e.get(key)).cloned();
    // forkedFrom: data.forkedFrom ?? existing?.forkedFrom
    if let Some(value) = data
        .get("forkedFrom")
        .filter(|v| !v.is_null())
        .cloned()
        .or_else(|| fallback("forkedFrom").filter(|v| !v.is_null()))
    {
        stored.insert("forkedFrom".into(), value);
    }
    let folder_id = data
        .get("folderId")
        .filter(|v| !v.is_null())
        .cloned()
        .or_else(|| fallback("folderId").filter(|v| !v.is_null()))
        .unwrap_or(Value::Null);
    stored.insert("folderId".into(), folder_id);
    let color = data
        .get("color")
        .filter(|v| !v.is_null())
        .cloned()
        .or_else(|| fallback("color").filter(|v| !v.is_null()))
        .unwrap_or(Value::Null);
    stored.insert("color".into(), color);
    // An explicit boolean in the incoming transcript wins so unpinning persists;
    // only an omitted field falls back to the stored value.
    let pinned = match data.get("pinned").and_then(Value::as_bool) {
        Some(value) => value,
        None => fallback("pinned").and_then(|v| v.as_bool()).unwrap_or(false),
    };
    stored.insert("pinned".into(), json!(pinned));
    let tags = match data.get("tags").and_then(Value::as_array) {
        Some(items) if !items.is_empty() => Value::Array(items.clone()),
        _ => fallback("tags")
            .filter(|v| v.is_array())
            .unwrap_or_else(|| json!([])),
    };
    stored.insert("tags".into(), tags);
    let archived = data
        .get("archivedAt")
        .filter(|v| !v.is_null())
        .cloned()
        .or_else(|| fallback("archivedAt").filter(|v| !v.is_null()))
        .unwrap_or(Value::Null);
    stored.insert("archivedAt".into(), archived);
    let deleted = data
        .get("deletedAt")
        .filter(|v| !v.is_null())
        .cloned()
        .or_else(|| fallback("deletedAt").filter(|v| !v.is_null()))
        .unwrap_or(Value::Null);
    stored.insert("deletedAt".into(), deleted);

    let stored_value = Value::Object(stored);
    let path = transcript_path(chat_id)?;
    tokio::fs::write(path, stored_value.to_string())
        .await
        .map_err(|e| e.to_string())?;
    Ok(stored_value)
}

fn summarize_transcript(entry: &Value) -> Value {
    let mut obj = entry.as_object().cloned().unwrap_or_default();
    let count = obj
        .get("messages")
        .and_then(Value::as_array)
        .map(|m| m.len())
        .unwrap_or(0);
    obj.insert("messages".into(), json!([]));
    obj.insert("messageCount".into(), json!(count));
    Value::Object(obj)
}

async fn list_transcripts() -> Vec<Value> {
    let root = sessions_root();
    let Ok(mut reader) = tokio::fs::read_dir(&root).await else {
        return Vec::new();
    };
    let mut out = Vec::new();
    while let Ok(Some(entry)) = reader.next_entry().await {
        let Ok(file_type) = entry.file_type().await else { continue };
        if !file_type.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if validate_chat_id(&name).is_err() {
            continue;
        }
        if let Some(stored) = read_transcript(&name).await {
            out.push(stored);
        }
    }
    out.sort_by_key(|entry| {
        -entry
            .get("updatedAt")
            .and_then(Value::as_f64)
            .map(|n| n as i64)
            .unwrap_or(0)
    });
    out
}

async fn delete_transcript_file(chat_id: &str) -> Result<(), String> {
    validate_chat_id(chat_id)?;
    if let Ok(path) = transcript_path(chat_id) {
        let _ = tokio::fs::remove_file(path).await;
    }
    if let Ok(path) = compaction_path(chat_id) {
        let _ = tokio::fs::remove_file(path).await;
    }
    Ok(())
}

/* ------------------------------------------------- transcript reconcile */

fn text_of(message: &Value) -> String {
    message
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn index_of_stuck_turn(messages: &[Value]) -> Option<usize> {
    let last = messages.last()?;
    match last.get("role").and_then(Value::as_str) {
        Some("assistant") => {
            if !text_of(last).trim().is_empty() {
                return None;
            }
            let status = last.get("status").and_then(Value::as_str);
            match status {
                None => Some(messages.len() - 1),
                Some(
                    "queued" | "planning" | "tool_running" | "streaming" | "awaiting_approval",
                ) => Some(messages.len() - 1),
                _ => None,
            }
        }
        Some("user") => Some(messages.len()),
        _ => None,
    }
}

fn last_user_epoch_ms(messages: &[Value]) -> i64 {
    for message in messages.iter().rev() {
        if message.get("role").and_then(Value::as_str) != Some("user") {
            continue;
        }
        let parsed = match message.get("id") {
            Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
            Some(Value::String(s)) => {
                if s.trim().is_empty() {
                    0.0
                } else {
                    s.trim().parse::<f64>().unwrap_or(f64::NAN)
                }
            }
            _ => f64::NAN,
        };
        return if parsed.is_finite() { parsed as i64 } else { 0 };
    }
    0
}

fn run_output(run: &Value) -> String {
    run.get("output")
        .map(|v| match v {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        })
        .unwrap_or_default()
}

fn run_answers_turn(run: &Value, prompt_epoch_ms: i64) -> bool {
    if run.get("status").and_then(Value::as_str) != Some("completed") {
        return false;
    }
    if run_output(run).trim().is_empty() {
        return false;
    }
    match parse_iso_ms_opt(run.get("createdAt")) {
        Some(created) => created + RUN_AFTER_PROMPT_SLACK_MS >= prompt_epoch_ms,
        None => true,
    }
}

/// True when a terminal run (completed, failed, cancelled or interrupted) can
/// settle the stuck turn that follows it. A non-terminal run is still executing,
/// so the placeholder must stay untouched and the client keeps following it.
fn run_settles_turn(run: &Value, prompt_epoch_ms: i64) -> bool {
    let status = run.get("status").and_then(Value::as_str).unwrap_or("");
    if status == "completed" {
        return run_answers_turn(run, prompt_epoch_ms);
    }
    let recent = match parse_iso_ms_opt(run.get("createdAt")) {
        Some(created) => created + RUN_AFTER_PROMPT_SLACK_MS >= prompt_epoch_ms,
        None => true,
    };
    if !recent {
        return false;
    }
    matches!(status, "failed" | "cancelled" | "interrupted")
}

fn run_error_parts(run: &Value) -> (String, String) {
    let status = run.get("status").and_then(Value::as_str).unwrap_or("");
    let error = run.get("error");
    let code = error
        .and_then(|e| e.get("code"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| match status {
            "cancelled" => "RUN_CANCELLED".to_string(),
            "interrupted" => "RUN_INTERRUPTED".to_string(),
            _ => "RUN_FAILED".to_string(),
        });
    let message = error
        .and_then(|e| match e {
            Value::String(s) => Some(s.as_str()),
            _ => e.get("message").and_then(Value::as_str),
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            if status == "interrupted" {
                "The runtime restarted while this run was in flight.".to_string()
            } else {
                format!("The run was {status} before an answer was produced.")
            }
        });
    (code, message)
}

/// Apply any terminal run to a stuck turn: completed fills the answer, failed
/// and interrupted become an honest error card, cancelled becomes Stopped.
/// Previously only completed runs were healed, so a run orphaned by an app
/// restart left the transcript spinning forever.
fn with_terminal_run_applied(messages: &[Value], turn_index: i64, run: &Value) -> Vec<Value> {
    let status = run.get("status").and_then(Value::as_str).unwrap_or("");
    if status == "completed" {
        return with_run_applied(messages, turn_index, run);
    }
    let live = run.get("id").cloned().unwrap_or(Value::Null);
    let mut patch = Map::new();
    patch.insert("content".into(), json!(""));
    patch.insert("runId".into(), live);
    if status == "cancelled" {
        patch.insert("status".into(), json!("cancelled"));
    } else {
        let (code, message) = run_error_parts(run);
        patch.insert("status".into(), json!("error"));
        patch.insert("error".into(), json!({"code": code, "message": message}));
    }
    if turn_index < 0 || turn_index as usize >= messages.len() {
        let base_id = match parse_iso_ms_opt(run.get("createdAt")) {
            Some(ms) => ms.checked_add(1).unwrap_or(now_ms()).to_string(),
            None => now_ms().to_string(),
        };
        let mut base = Map::new();
        base.insert("id".into(), json!(base_id));
        base.insert("role".into(), json!("assistant"));
        for (key, value) in patch {
            base.insert(key, value);
        }
        let mut next = messages.to_vec();
        next.push(Value::Object(base));
        return next;
    }
    let mut next = messages.to_vec();
    let mut filled = next[turn_index as usize]
        .as_object()
        .cloned()
        .unwrap_or_default();
    if status == "cancelled" {
        filled.remove("error");
    }
    for (key, value) in patch {
        filled.insert(key, value);
    }
    next[turn_index as usize] = Value::Object(filled);
    next
}

fn with_run_applied(messages: &[Value], turn_index: i64, run: &Value) -> Vec<Value> {
    let answer = run_output(run).trim().to_string();
    let started = parse_iso_ms_opt(run.get("startedAt"));
    let finished = parse_iso_ms_opt(run.get("finishedAt"));
    let duration_ms = match (started, finished) {
        (Some(s), Some(f)) => Some((f - s).max(0)),
        _ => None,
    };
    let live = run.get("id").cloned().unwrap_or(Value::Null);
    let base_id = {
        let created = parse_iso_ms_opt(run.get("createdAt"));
        match created {
            Some(ms) => {
                let value = ms.checked_add(1).unwrap_or(now_ms());
                value.to_string()
            }
            None => now_ms().to_string(),
        }
    };
    if turn_index < 0 || turn_index as usize >= messages.len() {
        let mut base = Map::new();
        base.insert("id".into(), json!(base_id));
        base.insert("role".into(), json!("assistant"));
        base.insert("content".into(), json!(answer));
        base.insert("status".into(), json!("completed"));
        base.insert("runId".into(), live);
        if let Some(duration) = duration_ms {
            base.insert("durationMs".into(), json!(duration));
        }
        let mut next = messages.to_vec();
        next.push(Value::Object(base));
        return next;
    }
    let mut next = messages.to_vec();
    let mut filled = next[turn_index as usize]
        .as_object()
        .cloned()
        .unwrap_or_default();
    filled.insert("content".into(), json!(answer));
    filled.insert("status".into(), json!("completed"));
    filled.insert("runId".into(), live);
    if let Some(duration) = duration_ms {
        filled.insert("durationMs".into(), json!(duration));
    }
    filled.remove("error");
    next[turn_index as usize] = Value::Object(filled);
    next
}

fn messages_from_runs(runs: &[Value]) -> Vec<Value> {
    let mut ordered: Vec<&Value> = runs
        .iter()
        .filter(|run| {
            run.get("input")
                .and_then(|i| i.get("query"))
                .and_then(Value::as_str)
                .map(|q| !q.trim().is_empty())
                .unwrap_or(false)
        })
        .collect();
    ordered.sort_by_key(|run| parse_iso_ms_opt(run.get("createdAt")).unwrap_or(0));
    let mut seen = std::collections::HashSet::new();
    let mut id_for = |base: i64, suffix: &str| -> String {
        let mut id = format!("{base}{suffix}");
        let mut n = 0;
        while seen.contains(&id) {
            n += 1;
            id = format!("{base}{suffix}-{n}");
        }
        seen.insert(id.clone());
        id
    };
    let mut messages = Vec::new();
    for run in ordered {
        let query = run
            .get("input")
            .and_then(|i| i.get("query"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let at = parse_iso_ms_opt(run.get("createdAt")).unwrap_or(0);
        let started = parse_iso_ms_opt(run.get("startedAt"));
        let finished = parse_iso_ms_opt(run.get("finishedAt"));
        let duration_ms = match (started, finished) {
            (Some(s), Some(f)) => Some((f - s).max(0)),
            _ => None,
        };
        let run_id = run.get("id").cloned().unwrap_or(Value::Null);
        messages.push(json!({
            "id": id_for(at, "-u"), "role": "user", "content": query,
        }));
        let output = run_output(run).trim().to_string();
        let status = run.get("status").and_then(Value::as_str).unwrap_or("");
        if status == "completed" && !output.is_empty() {
            let mut assistant = Map::new();
            assistant.insert("id".into(), json!(id_for(at, "-a")));
            assistant.insert("role".into(), json!("assistant"));
            assistant.insert("content".into(), json!(output));
            assistant.insert("status".into(), json!("completed"));
            assistant.insert("runId".into(), run_id);
            if let Some(duration) = duration_ms {
                assistant.insert("durationMs".into(), json!(duration));
            }
            messages.push(Value::Object(assistant));
            continue;
        }
        if matches!(status, "failed" | "cancelled" | "interrupted") {
            let reason = run
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    format!("The run was {status} before an answer was produced.")
                });
            messages.push(json!({
                "id": id_for(at, "-a"),
                "role": "assistant",
                "content": "",
                "status": "error",
                "runId": run_id,
                "error": {
                    "code": if status == "failed" { "RUN_FAILED" } else { "RUN_INTERRUPTED" },
                    "message": reason,
                },
            }));
        }
    }
    if messages.len() > MAX_REBUILT_MESSAGES {
        messages.split_off(messages.len() - MAX_REBUILT_MESSAGES)
    } else {
        messages
    }
}

async fn python_get_json(base: &str, path_and_query: &str) -> Result<Value, ()> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|_| ())?;
    let mut req = client.get(format!("{}{}", base.trim_end_matches('/'), path_and_query));
    if let Some(token) = operator_token() {
        req = req.header("x-harness-operator", token);
    }
    let resp = req.send().await.map_err(|_| ())?;
    if !resp.status().is_success() {
        return Err(());
    }
    resp.json::<Value>().await.map_err(|_| ())
}

async fn list_runs_from_runtime(base: &str, limit: usize, session_id: Option<&str>) -> Result<Vec<Value>, ()> {
    let path = match session_id {
        Some(sid) => format!("/runs?limit={limit}&sessionId={}", percent_encode(sid)),
        None => format!("/runs?limit={limit}"),
    };
    let body = python_get_json(base, &path).await?;
    Ok(body
        .get("runs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

async fn get_run_from_runtime(base: &str, run_id: &str) -> Option<Value> {
    let body = python_get_json(base, &format!("/runs/{}", percent_encode(run_id)))
        .await
        .ok()?;
    body.get("run").cloned()
}

async fn reconcile_stuck_transcripts(
    transcripts: Vec<Value>,
    base: &str,
    force: bool,
) -> Vec<Value> {
    let stuck = transcripts.iter().any(|entry| {
        entry
            .get("messages")
            .and_then(Value::as_array)
            .map(|m| m.is_empty() || index_of_stuck_turn(m).is_some())
            .unwrap_or(false)
    });
    if !stuck {
        return transcripts;
    }
    let now = now_ms();
    let last = LAST_RECONCILE_MS.load(std::sync::atomic::Ordering::Relaxed);
    if !force && now - last < RECONCILE_INTERVAL_MS {
        return transcripts;
    }
    LAST_RECONCILE_MS.store(now, std::sync::atomic::Ordering::Relaxed);

    let Ok(runs) = list_runs_from_runtime(base, 50, None).await else {
        return transcripts;
    };
    let mut by_id: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    let mut by_session: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    for run in &runs {
        if let Some(id) = run.get("id").and_then(Value::as_str) {
            by_id.insert(id.to_string(), run.clone());
        }
        if let Some(session) = run.get("sessionId").and_then(Value::as_str) {
            if !session.is_empty()
                && !by_session.contains_key(session)
                && run_settles_turn(run, 0)
            {
                by_session.insert(session.to_string(), run.clone());
            }
        }
    }

    let mut updated = Vec::with_capacity(transcripts.len());
    for entry in transcripts {
        let chat_id = entry
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let messages = entry
            .get("messages")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if messages.is_empty() {
            let session_runs = list_runs_from_runtime(base, 200, Some(&chat_id))
                .await
                .unwrap_or_default();
            let rebuilt = messages_from_runs(&session_runs);
            if rebuilt.is_empty() {
                updated.push(entry);
                continue;
            }
            let mut data = entry.as_object().cloned().unwrap_or_default();
            data.insert("messages".into(), Value::Array(rebuilt.clone()));
            if write_transcript(&chat_id, &data).await.is_err() {
                updated.push(entry);
                continue;
            }
            let mut next = entry.as_object().cloned().unwrap_or_default();
            next.insert("messages".into(), Value::Array(rebuilt));
            updated.push(Value::Object(next));
            continue;
        }
        let Some(turn_index) = index_of_stuck_turn(&messages) else {
            updated.push(entry);
            continue;
        };
        let stuck_turn = messages.get(turn_index).cloned().unwrap_or(Value::Null);
        let stuck_run_id = stuck_turn
            .get("runId")
            .and_then(Value::as_str)
            .map(str::to_string);
        let mut run: Option<Value> = stuck_run_id
            .as_ref()
            .and_then(|id| by_id.get(id).cloned());
        if run.is_none() {
            if let Some(run_id) = &stuck_run_id {
                run = get_run_from_runtime(base, run_id).await;
            }
        }
        if run.is_none() {
            run = by_session.get(&chat_id).cloned();
        }
        if run.is_none() {
            if let Ok(session_runs) = list_runs_from_runtime(base, 200, Some(&chat_id)).await {
                let prompt_at = last_user_epoch_ms(&messages);
                run = session_runs
                    .iter()
                    .rev()
                    .find(|candidate| run_settles_turn(candidate, prompt_at))
                    .cloned();
            }
        }
        let Some(run) = run else {
            updated.push(entry);
            continue;
        };
        if !run_settles_turn(&run, last_user_epoch_ms(&messages)) {
            updated.push(entry);
            continue;
        }
        let messages2 = with_terminal_run_applied(&messages, turn_index as i64, &run);
        let mut data = entry.as_object().cloned().unwrap_or_default();
        data.insert("messages".into(), Value::Array(messages2.clone()));
        if write_transcript(&chat_id, &data).await.is_err() {
            updated.push(entry);
            continue;
        }
        let mut next = entry.as_object().cloned().unwrap_or_default();
        next.insert("messages".into(), Value::Array(messages2));
        updated.push(Value::Object(next));
    }
    updated
}

async fn get_transcript(
    State(state): State<ChatState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let chat_id = params.get("chatId").cloned().unwrap_or_default();
    let summary = params.get("summary").map(String::as_str) == Some("1");
    if !chat_id.is_empty() {
        let transcript = read_transcript(&chat_id).await;
        let transcript = match transcript {
            Some(entry) => reconcile_stuck_transcripts(vec![entry], &state.python_base, true)
                .await
                .into_iter()
                .next(),
            None => None,
        };
        return Json(json!({"success": true, "transcript": transcript})).into_response();
    }
    let conversations = list_transcripts().await;
    if summary {
        let to_heal = conversations.clone();
        let base = state.python_base.clone();
        tokio::spawn(async move {
            let _ = reconcile_stuck_transcripts(to_heal, &base, false).await;
        });
        let summarized: Vec<Value> = conversations.iter().map(summarize_transcript).collect();
        return Json(json!({"success": true, "conversations": summarized})).into_response();
    }
    let healed = reconcile_stuck_transcripts(conversations, &state.python_base, false).await;
    Json(json!({"success": true, "conversations": healed})).into_response()
}

async fn save_transcript(State(_state): State<ChatState>, body: Bytes) -> Response {
    let body = parse_body(&body);
    let chat_id = body
        .get("chatId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if chat_id.is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "chatId is required");
    }
    let Some(transcript) = body.get("transcript").and_then(Value::as_object) else {
        return error_json(StatusCode::BAD_REQUEST, "transcript must be an object");
    };
    match write_transcript(&chat_id, transcript).await {
        Ok(stored) => Json(json!({"success": true, "transcript": stored})).into_response(),
        Err(err) => session_error(err, StatusCode::BAD_REQUEST),
    }
}

async fn delete_transcript_route(
    State(_state): State<ChatState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let chat_id = params.get("chatId").cloned().unwrap_or_default();
    if chat_id.is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "chatId is required");
    }
    match delete_transcript_file(&chat_id).await {
        Ok(()) => Json(json!({"success": true})).into_response(),
        Err(err) => session_error(err, StatusCode::BAD_REQUEST),
    }
}

/* ----------------------------------------------------------------- tests */

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use tokio::net::TcpListener;

    // Session-root env is process-global; keep this module's test serialized.
    static ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn validates_chat_ids_and_safe_names() {
        assert!(validate_chat_id("chat_123").is_ok());
        assert!(validate_chat_id("../evil").is_err());
        assert!(is_safe_name("notes(1).md"));
        assert!(!is_safe_name("../x"));
        assert!(!is_safe_name("CON.txt"));
        assert!(!is_safe_name(".hidden"));
        assert!(!is_safe_name(""));
    }

    #[test]
    fn notebook_normalizes_cells_and_refuses_invalid() {
        let cells = vec![json!({
            "id": "cell_1",
            "cellType": "markdown",
            "source": "print(1)",
            "status": "running",
            "executionCount": 2,
            "outputs": {"stdout": "1"},
            "artifacts": [{"name": "chart.png", "bytes": 12}],
            "figure": {"kind": "line", "series": [{"name": "x", "points": 3}]}
        })];
        let doc = validate_notebook_write("chat1", &cells).unwrap();
        let cell = &doc["cells"][0];
        assert_eq!(cell["chatId"], "chat1");
        assert_eq!(cell["status"], "idle");
        assert_eq!(cell["language"], "python");
        assert_eq!(cell["artifacts"][0]["mimeType"], "application/octet-stream");
        assert_eq!(cell["figure"]["isEvidence"], false);

        assert!(validate_notebook_write("chat1", &[json!({"id": "../bad"})]).is_err());
        assert!(validate_notebook_write(
            "chat1",
            &[json!({"id": "ok", "source": "x".repeat(20_001)})]
        )
        .is_err());
    }

    #[test]
    fn transcript_helpers_classify_stuck_turns_and_rebuild_runs() {
        let messages = vec![json!({"id": "1", "role": "user", "content": "question"})];
        assert_eq!(index_of_stuck_turn(&messages), Some(1));
        let last_user = vec![json!({"id": "1", "role": "user", "content": "q"})];
        assert_eq!(last_user_epoch_ms(&last_user), 1);

        let runs = vec![json!({
            "id": "run1", "status": "completed", "sessionId": "chat1",
            "input": {"query": "question"}, "output": "answer",
            "createdAt": "2026-01-01T00:00:00.000Z",
            "startedAt": "2026-01-01T00:00:00.000Z",
            "finishedAt": "2026-01-01T00:00:01.500Z"
        })];
        let rebuilt = messages_from_runs(&runs);
        assert_eq!(rebuilt.len(), 2);
        assert_eq!(rebuilt[0]["role"], "user");
        assert_eq!(rebuilt[1]["content"], "answer");
        assert_eq!(rebuilt[1]["durationMs"], 1500);
        let applied = with_run_applied(&messages, 1, &runs[0]);
        assert_eq!(applied.len(), 2);
        assert_eq!(applied[1]["status"], "completed");

        // A failed / interrupted run must settle the placeholder too — this is
        // the app-restart path where the runtime reconciled the orphaned run.
        let failed = json!({
            "id": "run_failed", "status": "failed", "sessionId": "chat1",
            "input": {"query": "question"}, "output": "",
            "error": {"code": "RUN_ORPHANED", "message": "the runtime restarted"},
            "createdAt": "2026-01-01T00:00:00.000Z"
        });
        assert!(run_settles_turn(&failed, 1));
        assert!(!run_answers_turn(&failed, 1));
        let stuck = vec![
            json!({"id": "1", "role": "user", "content": "question"}),
            json!({"id": "2", "role": "assistant", "content": "", "status": "streaming"}),
        ];
        let settled = with_terminal_run_applied(&stuck, 1, &failed);
        assert_eq!(settled[1]["status"], "error");
        assert_eq!(settled[1]["error"]["code"], "RUN_ORPHANED");
        assert_eq!(settled[1]["error"]["message"], "the runtime restarted");

        let cancelled = json!({
            "id": "run_cancelled", "status": "cancelled", "sessionId": "chat1",
            "input": {"query": "question"}, "output": "",
            "createdAt": "2026-01-01T00:00:00.000Z"
        });
        let settled_cancel = with_terminal_run_applied(&stuck, 1, &cancelled);
        assert_eq!(settled_cancel[1]["status"], "cancelled");
        assert!(settled_cancel[1].get("error").is_none());

        let running = json!({"id": "run_running", "status": "running", "sessionId": "chat1", "output": ""});
        assert!(!run_settles_turn(&running, 1));
    }

    #[tokio::test]
    async fn checkpoints_notebook_file_and_clone_round_trip() {
        let _guard = ENV_LOCK.lock().unwrap();
        let root = std::env::temp_dir().join(format!("be-chat-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::env::set_var("BLACK_ECLIPSE_SESSION_ROOT", &root);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, build_chat_router("http://127.0.0.1:1")).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let created: Value = client
            .post(format!("{base}/api/chat/checkpoints"))
            .json(&json!({
                "chatId": "chat1", "label": "Before ask\nline2",
                "messages": [{"id": "m1", "role": "user", "content": "hi"}]
            }))
            .send().await.unwrap().json().await.unwrap();
        let cp_id = created["checkpoint"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["checkpoint"]["label"], "Before ask line2");
        assert_eq!(created["checkpoint"]["messageCount"], 1);

        let listed: Value = client
            .get(format!("{base}/api/chat/checkpoints?chatId=chat1"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(listed["checkpoints"].as_array().unwrap().len(), 1);
        let snapshot: Value = client
            .get(format!("{base}/api/chat/checkpoints?chatId=chat1&id={cp_id}"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(snapshot["snapshot"]["messages"][0]["id"], "m1");

        let deleted: Value = client
            .delete(format!("{base}/api/chat/checkpoints?chatId=chat1&id={cp_id}"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(deleted["success"], true);

        let notebook: Value = client
            .post(format!("{base}/api/chat/notebook"))
            .json(&json!({"chatId": "chat1", "cells": [{"id": "c1", "source": "1+1"}]}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(notebook["notebook"]["cells"][0]["id"], "c1");
        let read: Value = client
            .get(format!("{base}/api/chat/notebook?chatId=chat1"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(read["notebook"]["cells"].as_array().unwrap().len(), 1);

        // Write context file through the filesystem (upload route not ported),
        // then clone and download it.
        let src_context = root.join("chat1").join("context");
        std::fs::create_dir_all(&src_context).unwrap();
        std::fs::write(src_context.join("notes.md"), b"hello world").unwrap();
        let cloned: Value = client
            .post(format!("{base}/api/chat/session/clone"))
            .json(&json!({"fromChatId": "chat1", "toChatId": "chat2"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(cloned["copied"], 1);
        let file = client
            .get(format!("{base}/api/chat/session/file?chatId=chat2&kind=context&name=notes.md"))
            .send().await.unwrap();
        assert_eq!(file.status(), StatusCode::OK);
        assert_eq!(file.text().await.unwrap(), "hello world");

        let uploaded: Value = client
            .post(format!("{base}/api/chat/session"))
            .json(&json!({
                "chatId": "chat3", "kind": "context", "name": "note.md",
                "contentBase64": "aGVsbG8gd29ybGQ=",
                "meta": {"origin": "upload"}
            }))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(uploaded["file"]["name"], "note.md");
        assert_eq!(uploaded["file"]["bytes"], 11);
        assert_eq!(uploaded["file"]["textExtractable"], true);

        let session: Value = client
            .get(format!("{base}/api/chat/session?chatId=chat3"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(session["session"]["files"].as_array().unwrap().len(), 1);
        assert_eq!(session["session"]["files"][0]["origin"], "upload");
        assert_eq!(session["session"]["contextChars"], 11);

        let removed: Value = client
            .delete(format!("{base}/api/chat/session?chatId=chat3&kind=context&name=note.md"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(removed["success"], true);

        // Raw streaming upload accepts a large dataset and extraction reads a
        // bounded prefix marked truncated (never the whole file).
        let big = "x".repeat(150_000);
        let streamed: Value = client
            .post(format!(
                "{base}/api/chat/session/upload?chatId=chat4&kind=context&name=big.csv&meta=%7B%22origin%22%3A%22upload%22%7D"
            ))
            .header("content-type", "application/octet-stream")
            .body(big.clone())
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(streamed["file"]["name"], "big.csv");
        assert_eq!(streamed["file"]["bytes"], big.len());
        assert_eq!(streamed["file"]["origin"], "upload");
        let docs = load_context_documents("chat4").await;
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0]["name"], "big.csv");
        assert_eq!(docs[0]["truncated"], true);
        assert_eq!(docs[0]["text"].as_str().unwrap().chars().count(), SESSION_MAX_DOC_CHARS);

        let project: Value = client
            .post(format!("{base}/api/chat/session/project"))
            .json(&json!({"chatId": "chat1", "rootId": null}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(project["success"], true);
        assert_eq!(project["project"]["workspaceRootId"], Value::Null);
        let project_get: Value = client
            .get(format!("{base}/api/chat/session/project?chatId=chat1"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(project_get["project"]["workspaceRootId"], Value::Null);
        assert_eq!(project_get["runtime"], "unavailable");
        let bad_chat = client
            .get(format!("{base}/api/chat/session/project?chatId=../evil"))
            .send().await.unwrap();
        assert_eq!(bad_chat.status(), StatusCode::BAD_REQUEST);

        let saved: Value = client
            .post(format!("{base}/api/chat/transcript"))
            .json(&json!({"chatId": "chat1", "transcript": {
                "id": "chat1", "title": "Hello",
                "messages": [{"id": "m1", "role": "user", "content": "hi"}],
                "timestamp": 100, "createdAt": 50, "tags": ["x"], "pinned": false
            }}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(saved["transcript"]["title"], "Hello");
        assert_eq!(saved["transcript"]["createdAt"], 50);
        assert_eq!(saved["transcript"]["tags"][0], "x");
        assert_eq!(saved["transcript"]["messages"].as_array().unwrap().len(), 1);

        let saved2: Value = client
            .post(format!("{base}/api/chat/transcript"))
            .json(&json!({"chatId": "chat1", "transcript": {
                "id": "chat1", "title": "Renamed",
                "messages": [{"id": "m1", "role": "user", "content": "hi"}],
                "timestamp": 200, "createdAt": 100
            }}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(saved2["transcript"]["title"], "Renamed");
        assert_eq!(saved2["transcript"]["createdAt"], 50);
        assert_eq!(saved2["transcript"]["timestamp"], saved["transcript"]["timestamp"]);

        let listed: Value = client
            .get(format!("{base}/api/chat/transcript?summary=1"))
            .send().await.unwrap().json().await.unwrap();
        let conversation = listed["conversations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == "chat1")
            .unwrap();
        assert_eq!(conversation["messages"].as_array().unwrap().len(), 0);
        assert_eq!(conversation["messageCount"], 1);

        let removed_t: Value = client
            .delete(format!("{base}/api/chat/transcript?chatId=chat1"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(removed_t["success"], true);
        let gone: Value = client
            .get(format!("{base}/api/chat/transcript?chatId=chat1"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(gone["transcript"], Value::Null);

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::env::remove_var("BLACK_ECLIPSE_SESSION_ROOT");
    }
}
