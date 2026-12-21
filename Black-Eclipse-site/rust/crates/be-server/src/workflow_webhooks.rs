//! Native workflow inbound-webhook routes:
//! - `GET/POST /api/workflows/{id}/webhooks` (list + create with once-only secret)
//! - `POST /api/workflow-webhooks/{wid}/rotate` (replace signing secret)
//!
//! Mirrors `src/lib/graph-studio/webhook-store.ts`, `webhook-crypto.ts` and
//! the former Next routes. Secrets are encrypted with the shared AES-256-GCM
//! connector vault and never returned by list.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::connector_secrets::{b64url_encode, encrypt_secret, random_bytes};
use crate::graph_nodes::summarize_run_needs;
use crate::guard;
use crate::journal_trades::{iso_from_ms, new_id, now_ms, parse_ms};
use crate::workflows::content_hash;

#[derive(Clone)]
struct WorkflowWebhooksState {
    db: JddsDb,
}

pub fn build_workflow_webhooks_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/workflows/{id}/webhooks",
            get(list_webhooks).post(create_webhook),
        )
        .route("/api/workflow-webhooks/{wid}/rotate", post(rotate_webhook))
        .route(
            "/api/workflow-webhooks/{wid}",
            patch(update_webhook_route).delete(delete_webhook_route),
        )
        .with_state(WorkflowWebhooksState { db })
}

const WEBHOOK_SELECT: &str = "SELECT id, workflowId, nodeId, name, slug, secretCipher, secretHint, enabled, mode, allowedMethods, responseMode, responseTimeoutMs, verificationMode, version, grantsJson, lastReceivedAt, lastRunId, lastStatus, lastError, createdAt, updatedAt FROM WorkflowWebhook";

fn iso_norm(raw: &str) -> String {
    if let Some(ms) = parse_ms(raw) {
        iso_from_ms(ms)
    } else {
        raw.to_string()
    }
}

fn opt_iso(raw: Option<String>) -> Value {
    match raw {
        Some(s) if !s.is_empty() => json!(iso_norm(&s)),
        _ => Value::Null,
    }
}

fn parse_methods(raw: &str) -> Vec<String> {
    let allowed = ["GET", "POST", "PUT", "PATCH", "DELETE"];
    let parsed = serde_json::from_str::<Value>(raw).ok();
    if let Some(Value::Array(arr)) = parsed {
        let mut out: Vec<String> = Vec::new();
        for item in arr {
            let m = match item {
                Value::String(s) => s.to_uppercase(),
                Value::Number(n) => n.to_string().to_uppercase(),
                Value::Bool(b) => b.to_string().to_uppercase(),
                _ => continue,
            };
            if allowed.contains(&m.as_str()) && !out.contains(&m) {
                out.push(m);
            }
        }
        if !out.is_empty() {
            return out;
        }
    }
    vec!["POST".to_string()]
}

fn as_mode(value: &str) -> &'static str {
    if value == "armed" {
        "armed"
    } else {
        "safe"
    }
}

fn as_response_mode(value: &str) -> &'static str {
    if value == "wait" {
        "wait"
    } else {
        "immediate"
    }
}

fn as_verification_mode(value: &str) -> &'static str {
    if value == "token" || value == "both" {
        if value == "token" {
            "token"
        } else {
            "both"
        }
    } else {
        "hmac"
    }
}

fn row_to_record(row: &sqlx::sqlite::SqliteRow) -> Value {
    let slug: String = row.get("slug");
    let mode: String = row.get("mode");
    let response_mode: String = row.get("responseMode");
    let verification: String = row.get("verificationMode");
    let allowed_methods: String = row.get("allowedMethods");
    let last_received: Option<String> = row.get("lastReceivedAt");
    let created_at: String = row.get("createdAt");
    let updated_at: String = row.get("updatedAt");
    json!({
        "id": row.get::<String, _>("id"),
        "workflowId": row.get::<String, _>("workflowId"),
        "nodeId": row.get::<Option<String>, _>("nodeId"),
        "name": row.get::<String, _>("name"),
        "slug": slug,
        "endpoint": format!("/api/webhooks/{slug}"),
        "enabled": row.get::<i64, _>("enabled") != 0,
        "mode": as_mode(&mode),
        "allowedMethods": parse_methods(&allowed_methods),
        "responseMode": as_response_mode(&response_mode),
        "responseTimeoutMs": row.get::<i64, _>("responseTimeoutMs"),
        "verificationMode": as_verification_mode(&verification),
        "version": row.get::<Option<i64>, _>("version"),
        "grantsJson": row.get::<Option<String>, _>("grantsJson"),
        "secretHint": row.get::<String, _>("secretHint"),
        "lastReceivedAt": opt_iso(last_received),
        "lastRunId": row.get::<Option<String>, _>("lastRunId"),
        "lastStatus": row.get::<Option<String>, _>("lastStatus"),
        "lastError": row.get::<Option<String>, _>("lastError"),
        "createdAt": iso_norm(&created_at),
        "updatedAt": iso_norm(&updated_at),
    })
}

async fn fetch_webhook(pool: &SqlitePool, id: &str) -> Result<Option<Value>, String> {
    let row = sqlx::query(&format!("{WEBHOOK_SELECT} WHERE id = ?1 LIMIT 1"))
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(row.as_ref().map(row_to_record))
}

fn generate_webhook_secret() -> Result<String, String> {
    Ok(b64url_encode(&random_bytes(32)?))
}

fn generate_webhook_slug() -> Result<String, String> {
    Ok(b64url_encode(&random_bytes(18)?))
}

fn secret_hint(secret: &str) -> String {
    let chars: Vec<char> = secret.chars().collect();
    if chars.len() <= 4 {
        return secret.to_string();
    }
    chars[chars.len() - 4..].iter().collect()
}

async fn unique_slug(pool: &SqlitePool) -> Result<String, String> {
    for _ in 0..5 {
        let slug = generate_webhook_slug()?;
        let existing = sqlx::query("SELECT id FROM WorkflowWebhook WHERE slug = ?1 LIMIT 1")
            .bind(&slug)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;
        if existing.is_none() {
            return Ok(slug);
        }
    }
    Err("Could not allocate a unique webhook URL".to_string())
}

async fn workflow_version_and_ir(pool: &SqlitePool, id: &str) -> Result<Option<(i64, Value)>, String> {
    let row = sqlx::query("SELECT currentVersion FROM Workflow WHERE id = ?1 LIMIT 1")
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = row else {
        return Ok(None);
    };
    let version: i64 = row.get("currentVersion");
    let vrow = sqlx::query(
        "SELECT ir FROM WorkflowVersion WHERE workflowId = ?1 AND version = ?2 LIMIT 1",
    )
    .bind(id)
    .bind(version)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let Some(vrow) = vrow else {
        return Ok(None);
    };
    let raw: String = vrow.get("ir");
    let ir: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    Ok(Some((version, ir)))
}

async fn workflow_ir(pool: &SqlitePool, id: &str) -> Result<Option<Value>, String> {
    Ok(workflow_version_and_ir(pool, id).await?.map(|(_, ir)| ir))
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/* ------------------------------------------------------------ routes */

async fn list_webhooks(
    State(state): State<WorkflowWebhooksState>,
    Path(workflow_id): Path<String>,
) -> Response {
    let rows = sqlx::query(&format!(
        "{WEBHOOK_SELECT} WHERE workflowId = ?1 ORDER BY createdAt ASC LIMIT 100"
    ))
    .bind(&workflow_id)
    .fetch_all(state.db.pool())
    .await;
    match rows {
        Ok(rows) => {
            let webhooks: Vec<Value> = rows.iter().map(row_to_record).collect();
            Json(json!({ "webhooks": webhooks })).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to list webhooks"})),
        )
            .into_response(),
    }
}

async fn create_webhook(
    State(state): State<WorkflowWebhooksState>,
    Path(workflow_id): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = parse_body(&bytes);
    let pool = state.db.pool();
    let ir = match workflow_ir(pool, &workflow_id).await {
        Ok(Some(ir)) => ir,
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"error": "Workflow not found"})),
            )
                .into_response();
        }
        Err(err) => {
            return (StatusCode::BAD_REQUEST, Json(json!({"error": err}))).into_response();
        }
    };
    let node_id = body
        .get("nodeId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(ref node_id) = node_id {
        let nodes = ir.get("nodes").and_then(Value::as_array);
        let node = nodes.and_then(|arr| {
            arr.iter()
                .find(|n| n.get("id").and_then(Value::as_str) == Some(node_id.as_str()))
        });
        if let Some(node) = node {
            if node.get("type").and_then(Value::as_str) != Some("trigger.webhook") {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"error": "nodeId must identify a trigger.webhook node"})),
                )
                    .into_response();
            }
        }
    }
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Webhook")
        .to_string();
    let secret = match generate_webhook_secret() {
        Ok(s) => s,
        Err(err) => return (StatusCode::BAD_REQUEST, Json(json!({"error": err}))).into_response(),
    };
    let slug = match unique_slug(pool).await {
        Ok(s) => s,
        Err(err) => return (StatusCode::BAD_REQUEST, Json(json!({"error": err}))).into_response(),
    };
    let cipher = match encrypt_secret(&secret) {
        Ok(c) => c,
        Err(err) => return (StatusCode::BAD_REQUEST, Json(json!({"error": err}))).into_response(),
    };
    let id = new_id("wh");
    let now = iso_from_ms(now_ms());
    let insert = sqlx::query(
        r#"INSERT INTO WorkflowWebhook
           (id, workflowId, nodeId, name, slug, secretCipher, secretHint, enabled, mode,
            allowedMethods, responseMode, responseTimeoutMs, verificationMode, version,
            grantsJson, lastReceivedAt, lastRunId, lastStatus, lastError, createdAt, updatedAt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, 'safe', '["POST"]', 'immediate', 10000,
                   'hmac', NULL, NULL, NULL, NULL, NULL, NULL, ?8, ?8)"#,
    )
    .bind(&id)
    .bind(&workflow_id)
    .bind(&node_id)
    .bind(&name)
    .bind(&slug)
    .bind(&cipher)
    .bind(secret_hint(&secret))
    .bind(&now)
    .execute(pool)
    .await;
    if let Err(err) = insert {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": err.to_string()})),
        )
            .into_response();
    }
    match fetch_webhook(pool, &id).await {
        Ok(Some(webhook)) => Json(json!({"webhook": webhook, "secret": secret})).into_response(),
        Ok(None) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "Failed to create webhook"})),
        )
            .into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({"error": err}))).into_response(),
    }
}

async fn rotate_webhook(
    State(state): State<WorkflowWebhooksState>,
    Path(wid): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let pool = state.db.pool();
    let exists = sqlx::query("SELECT id FROM WorkflowWebhook WHERE id = ?1 LIMIT 1")
        .bind(&wid)
        .fetch_optional(pool)
        .await;
    match exists {
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"error": "Webhook not found"})),
            )
                .into_response();
        }
        Err(err) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response();
        }
        Ok(Some(_)) => {}
    }
    let secret = match generate_webhook_secret() {
        Ok(s) => s,
        Err(err) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err}))).into_response();
        }
    };
    let cipher = match encrypt_secret(&secret) {
        Ok(c) => c,
        Err(err) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err}))).into_response();
        }
    };
    let now = iso_from_ms(now_ms());
    let updated = sqlx::query(
        "UPDATE WorkflowWebhook SET secretCipher = ?1, secretHint = ?2, updatedAt = ?3 WHERE id = ?4",
    )
    .bind(&cipher)
    .bind(secret_hint(&secret))
    .bind(&now)
    .bind(&wid)
    .execute(pool)
    .await;
    if let Err(err) = updated {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response();
    }
    match fetch_webhook(pool, &wid).await {
        Ok(Some(webhook)) => Json(json!({"webhook": webhook, "secret": secret})).into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(json!({"error": "Webhook not found"})),
        )
            .into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err}))).into_response(),
    }
}

async fn fetch_webhook_row(
    pool: &SqlitePool,
    id: &str,
) -> Result<Option<sqlx::sqlite::SqliteRow>, String> {
    sqlx::query(&format!("{WEBHOOK_SELECT} WHERE id = ?1 LIMIT 1"))
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())
}

fn js_string(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        _ => String::new(),
    }
}

fn normalize_methods_value(value: &Value) -> String {
    let allowed = ["GET", "POST", "PUT", "PATCH", "DELETE"];
    let mut out: Vec<String> = Vec::new();
    if let Some(arr) = value.as_array() {
        for item in arr {
            let m = js_string(item).to_uppercase();
            if allowed.contains(&m.as_str()) && !out.contains(&m) {
                out.push(m);
            }
        }
    }
    if out.is_empty() {
        out.push("POST".to_string());
    }
    serde_json::to_string(&out).unwrap_or_else(|_| "[\"POST\"]".to_string())
}

async fn arm_webhook(pool: &SqlitePool, id: &str, allow_network: bool) -> Result<Value, String> {
    let row = fetch_webhook_row(pool, id)
        .await?
        .ok_or_else(|| "Webhook not found".to_string())?;
    let workflow_id: String = row.get("workflowId");
    let node_id: Option<String> = row.get("nodeId");
    let (version, ir) = workflow_version_and_ir(pool, &workflow_id)
        .await?
        .ok_or_else(|| "Workflow not found".to_string())?;
    let nodes = ir.get("nodes").and_then(Value::as_array);
    let has_trigger = nodes
        .map(|arr| {
            arr.iter().any(|node| {
                node.get("type").and_then(Value::as_str) == Some("trigger.webhook")
                    && (node_id.is_none()
                        || node.get("id").and_then(Value::as_str) == node_id.as_deref())
            })
        })
        .unwrap_or(false);
    if !has_trigger {
        return Err(
            "This webhook is not linked to a trigger.webhook node in the workflow.".to_string(),
        );
    }
    let summary = summarize_run_needs(&ir);
    if !summary.unknown_nodes.is_empty() {
        return Err(format!(
            "Unknown node type(s): {}",
            summary.unknown_nodes.join(", ")
        ));
    }
    if !summary.write_nodes.is_empty()
        || !summary.trading_nodes.is_empty()
        || !summary.model_nodes.is_empty()
    {
        return Err("An armed webhook supports read/compute/network only; remove write, trading and agent/model nodes to arm it.".to_string());
    }
    if summary.requires_network && !allow_network {
        return Err(format!(
            "This workflow needs network access ({}); confirm it to arm the webhook.",
            summary.network_nodes.join(", ")
        ));
    }
    let grants = json!({
        "contentHash": content_hash(&ir),
        "allowNetwork": summary.requires_network,
        "requiredCapabilities": summary.required_capabilities,
    });
    let now = iso_from_ms(now_ms());
    sqlx::query(
        "UPDATE WorkflowWebhook SET mode = 'armed', version = ?1, grantsJson = ?2, updatedAt = ?3 WHERE id = ?4",
    )
    .bind(version)
    .bind(grants.to_string())
    .bind(&now)
    .bind(id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    fetch_webhook(pool, id)
        .await?
        .ok_or_else(|| "Webhook not found".to_string())
}

async fn update_webhook_record(
    pool: &SqlitePool,
    id: &str,
    body: &Map<String, Value>,
) -> Result<Option<Value>, String> {
    let Some(row) = fetch_webhook_row(pool, id).await? else {
        return Ok(None);
    };
    if body.get("mode").and_then(Value::as_str) == Some("armed") {
        let allow_network = body
            .get("allowNetwork")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        return arm_webhook(pool, id, allow_network).await.map(Some);
    }
    let existing_node_id: Option<String> = row.get("nodeId");
    let existing_name: String = row.get("name");
    let existing_enabled = row.get::<i64, _>("enabled") != 0;
    let existing_allowed: String = row.get("allowedMethods");
    let existing_response_mode: String = row.get("responseMode");
    let existing_timeout: i64 = row.get("responseTimeoutMs");
    let existing_verification: String = row.get("verificationMode");
    let existing_version: Option<i64> = row.get("version");
    let existing_grants: Option<String> = row.get("grantsJson");
    let existing_mode: String = row.get("mode");

    let node_id = if body.contains_key("nodeId") {
        match body.get("nodeId") {
            Some(Value::Null) => None,
            Some(Value::String(s)) => Some(s.clone()),
            _ => return Err("Invalid nodeId".to_string()),
        }
    } else {
        existing_node_id
    };
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or(existing_name);
    let enabled = body
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(existing_enabled);
    let mut mode = existing_mode;
    let mut version = existing_version;
    let mut grants = existing_grants;
    if body.get("mode").and_then(Value::as_str) == Some("safe") {
        mode = "safe".to_string();
        version = None;
        grants = None;
    }
    let allowed = match body.get("allowedMethods") {
        Some(v) if !v.is_null() => normalize_methods_value(v),
        _ => existing_allowed,
    };
    let response_mode = body
        .get("responseMode")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| as_response_mode(s).to_string())
        .unwrap_or(existing_response_mode);
    let timeout = body
        .get("responseTimeoutMs")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .map(|v| (v.round() as i64).clamp(1_000, 30_000))
        .unwrap_or(existing_timeout);
    let verification = body
        .get("verificationMode")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| as_verification_mode(s).to_string())
        .unwrap_or(existing_verification);
    let now = iso_from_ms(now_ms());
    sqlx::query(
        r#"UPDATE WorkflowWebhook SET
             nodeId = ?1, name = ?2, enabled = ?3, mode = ?4, version = ?5,
             grantsJson = ?6, allowedMethods = ?7, responseMode = ?8,
             responseTimeoutMs = ?9, verificationMode = ?10, updatedAt = ?11
           WHERE id = ?12"#,
    )
    .bind(&node_id)
    .bind(&name)
    .bind(if enabled { 1_i64 } else { 0_i64 })
    .bind(&mode)
    .bind(version)
    .bind(&grants)
    .bind(&allowed)
    .bind(&response_mode)
    .bind(timeout)
    .bind(&verification)
    .bind(&now)
    .bind(id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    fetch_webhook(pool, id).await
}

async fn update_webhook_route(
    State(state): State<WorkflowWebhooksState>,
    Path(wid): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = parse_body(&bytes);
    match update_webhook_record(state.db.pool(), &wid, &body).await {
        Ok(Some(webhook)) => Json(json!({ "webhook": webhook })).into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(json!({"error": "Webhook not found"})),
        )
            .into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({"error": err}))).into_response(),
    }
}

async fn delete_webhook_route(
    State(state): State<WorkflowWebhooksState>,
    Path(wid): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let result = sqlx::query("DELETE FROM WorkflowWebhook WHERE id = ?1")
        .bind(&wid)
        .execute(state.db.pool())
        .await;
    match result {
        Ok(done) if done.rows_affected() > 0 => Json(json!({"success": true})).into_response(),
        Ok(_) => (
            StatusCode::NOT_FOUND,
            Json(json!({"error": "Webhook not found"})),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connector_secrets::decrypt_secret;
    use std::time::{SystemTime, UNIX_EPOCH};

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-workflow-webhooks-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE Workflow (id TEXT PRIMARY KEY, name TEXT, currentVersion INTEGER)",
            "CREATE TABLE WorkflowVersion (id TEXT PRIMARY KEY, workflowId TEXT, version INTEGER, ir TEXT, contentHash TEXT, createdAt TEXT)",
            "CREATE TABLE WorkflowWebhook (id TEXT PRIMARY KEY, workflowId TEXT, nodeId TEXT, name TEXT, slug TEXT UNIQUE, secretCipher TEXT, secretHint TEXT, enabled INTEGER, mode TEXT, allowedMethods TEXT, responseMode TEXT, responseTimeoutMs INTEGER, verificationMode TEXT, version INTEGER, grantsJson TEXT, lastReceivedAt TEXT, lastRunId TEXT, lastStatus TEXT, lastError TEXT, createdAt TEXT, updatedAt TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    #[test]
    fn parses_webhook_field_helpers() {
        assert_eq!(parse_methods("[\"post\",\"GET\",\"post\",\"NOPE\"]"), vec!["POST", "GET"]);
        assert_eq!(parse_methods("not-json"), vec!["POST"]);
        assert_eq!(parse_methods("[]"), vec!["POST"]);
        assert_eq!(as_mode("armed"), "armed");
        assert_eq!(as_mode("x"), "safe");
        assert_eq!(as_response_mode("wait"), "wait");
        assert_eq!(as_verification_mode("both"), "both");
        assert_eq!(as_verification_mode("x"), "hmac");
        let secret = generate_webhook_secret().unwrap();
        assert_eq!(secret.len(), 43);
        assert_eq!(secret_hint(&secret).len(), 4);
        assert_eq!(generate_webhook_slug().unwrap().len(), 24);
    }

    #[tokio::test]
    async fn creates_lists_and_rotates_webhooks_with_encrypted_secret() {
        let (db, path) = setup_db().await;
        let pool = db.pool();
        sqlx::query("INSERT INTO Workflow VALUES ('wf1','Demo',1)").execute(pool).await.unwrap();
        sqlx::query("INSERT INTO WorkflowVersion VALUES ('v1','wf1',1,?1,'hash','t')")
            .bind(json!({"id":"wf1","nodes":[{"id":"n1","type":"trigger.webhook","version":"1.0.0"},{"id":"n2","type":"data.dataset.load","version":"1.0.0"}]}).to_string())
            .execute(pool)
            .await
            .unwrap();

        // Service helper path mirrors route create: build then insert through SQL.
        let ir = workflow_ir(pool, "wf1").await.unwrap().unwrap();
        assert_eq!(ir["nodes"][0]["type"], "trigger.webhook");
        let secret = generate_webhook_secret().unwrap();
        let cipher = encrypt_secret(&secret).unwrap();
        assert!(cipher.starts_with("v1."));
        assert_eq!(decrypt_secret(&cipher).unwrap(), secret);
        let slug = unique_slug(pool).await.unwrap();
        sqlx::query("INSERT INTO WorkflowWebhook (id, workflowId, nodeId, name, slug, secretCipher, secretHint, enabled, mode, allowedMethods, responseMode, responseTimeoutMs, verificationMode, createdAt, updatedAt) VALUES ('wh1','wf1','n1','Hook',?1,?2,?3,1,'safe','[\"POST\"]','immediate',10000,'hmac','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')")
            .bind(&slug)
            .bind(&cipher)
            .bind(secret_hint(&secret))
            .execute(pool)
            .await
            .unwrap();
        let record = fetch_webhook(pool, "wh1").await.unwrap().unwrap();
        assert_eq!(record["endpoint"], format!("/api/webhooks/{slug}"));
        assert_eq!(record["mode"], "safe");
        assert_eq!(record["allowedMethods"], json!(["POST"]));
        assert_eq!(record["secretHint"], secret_hint(&secret));
        assert!(record.get("secretCipher").is_none());
        assert!(!record.to_string().contains(&secret));

        // Rotate via helper update semantics.
        let new_secret = generate_webhook_secret().unwrap();
        sqlx::query("UPDATE WorkflowWebhook SET secretCipher=?1, secretHint=?2, updatedAt=?3 WHERE id='wh1'")
            .bind(encrypt_secret(&new_secret).unwrap())
            .bind(secret_hint(&new_secret))
            .bind(iso_from_ms(now_ms()))
            .execute(pool)
            .await
            .unwrap();
        let rotated = fetch_webhook(pool, "wh1").await.unwrap().unwrap();
        assert_eq!(rotated["secretHint"], secret_hint(&new_secret));
        assert_ne!(rotated["secretHint"], secret_hint(&secret));

        // Patch safe fields.
        let patched = update_webhook_record(
            pool,
            "wh1",
            &json!({
                "name": "  Updated Hook  ",
                "enabled": false,
                "allowedMethods": ["get", "POST", "NOPE"],
                "responseMode": "wait",
                "responseTimeoutMs": 5000,
                "verificationMode": "token"
            })
            .as_object()
            .unwrap()
            .clone(),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(patched["name"], "Updated Hook");
        assert_eq!(patched["enabled"], false);
        assert_eq!(patched["allowedMethods"], json!(["GET", "POST"]));
        assert_eq!(patched["responseMode"], "wait");
        assert_eq!(patched["responseTimeoutMs"], 5000);
        assert_eq!(patched["verificationMode"], "token");

        // Arm against the current workflow version.
        let armed = update_webhook_record(
            pool,
            "wh1",
            &json!({"mode": "armed", "allowNetwork": false})
                .as_object()
                .unwrap()
                .clone(),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(armed["mode"], "armed");
        assert_eq!(armed["version"], 1);
        let grants: Value =
            serde_json::from_str(armed["grantsJson"].as_str().unwrap()).unwrap();
        assert_eq!(grants["allowNetwork"], false);
        assert_eq!(
            grants["requiredCapabilities"],
            json!(["dataset.read", "webhook.receive"])
        );
        assert!(grants["contentHash"].as_str().unwrap().len() > 10);

        // Switch back to safe clears version/grants.
        let safe = update_webhook_record(
            pool,
            "wh1",
            &json!({"mode": "safe"}).as_object().unwrap().clone(),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(safe["mode"], "safe");
        assert!(safe["version"].is_null());
        assert!(safe["grantsJson"].is_null());

        // Network workflow requires explicit confirmation to arm.
        sqlx::query("UPDATE WorkflowVersion SET ir = ?1 WHERE id = 'v1'")
            .bind(json!({"id":"wf1","nodes":[{"id":"n1","type":"trigger.webhook","version":"1.0.0"},{"id":"n2","type":"integration.http","version":"1.0.0"}]}).to_string())
            .execute(pool)
            .await
            .unwrap();
        let err = update_webhook_record(
            pool,
            "wh1",
            &json!({"mode": "armed"}).as_object().unwrap().clone(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("needs network access"));
        let armed = update_webhook_record(
            pool,
            "wh1",
            &json!({"mode": "armed", "allowNetwork": true})
                .as_object()
                .unwrap()
                .clone(),
        )
        .await
        .unwrap()
        .unwrap();
        let grants: Value =
            serde_json::from_str(armed["grantsJson"].as_str().unwrap()).unwrap();
        assert_eq!(grants["allowNetwork"], true);

        // Rotate missing -> None from fetch.
        assert!(fetch_webhook(pool, "missing").await.unwrap().is_none());

        pool.close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
