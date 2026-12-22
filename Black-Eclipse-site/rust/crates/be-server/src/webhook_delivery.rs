//! Native public inbound webhook endpoints (`GET/POST /api/webhooks/{slug}`).
//!
//! Mirrors `src/app/api/webhooks/[slug]/route.ts`, `webhook-store.ts` delivery
//! helpers and `webhook-crypto.ts`. Authenticity is proven by an HMAC over the
//! raw body + timestamp (or a token header); a delivery can start either a safe
//! TEST run or an armed run against the pinned workflow version whose grants
//! the operator confirmed. Inbound identity headers are never forwarded.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{Path, RawQuery, State};
use axum::http::header::{self, HeaderValue};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use be_supervisor::PythonSupervisor;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqlitePool};

use crate::connector_secrets::decrypt_secret;
use crate::graph_nodes::summarize_run_needs;
use crate::guard;
use crate::journal_trades::{iso_from_ms, new_id, now_ms};
use crate::model_settings::ModelSettingsService;
use crate::workflow_runs::{
    load_workflow, start_persisted_run, validate_run_input, AuthOptions, WorkflowRunsState,
};
use crate::workflows::content_hash;

const MAX_RUN_INPUT_BYTES: usize = 64 * 1024;
const RATE_LIMIT: u32 = 120;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const DEFAULT_TOLERANCE_SEC: f64 = 300.0;
const RECEIPT_TTL_MS: i64 = 10 * 60 * 1000;
const SKIP_HEADERS_EXACT: [&str; 10] = [
    "authorization",
    "cookie",
    "set-cookie",
    "host",
    "content-length",
    "connection",
    "transfer-encoding",
    "x-eclipse-token",
    "x-eclipse-signature",
    "x-api-key",
];

#[derive(Clone)]
pub(crate) struct WebhookDeliveryState {
    db: JddsDb,
    python_base: String,
    service: ModelSettingsService,
    supervisor: PythonSupervisor,
}

pub fn build_webhook_delivery_router(
    db: JddsDb,
    python_base: String,
    service: ModelSettingsService,
    supervisor: PythonSupervisor,
) -> Router {
    Router::new()
        .route(
            "/api/webhooks/{slug}",
            get(handle_get).post(handle_post),
        )
        .with_state(WebhookDeliveryState {
            db,
            python_base,
            service,
            supervisor,
        })
}

/* ------------------------------------------------------------ crypto */

fn hmac_sha256(secret: &[u8], data: &[u8]) -> [u8; 32] {
    let mut key = [0u8; 64];
    if secret.len() > 64 {
        let mut h = Sha256::new();
        h.update(secret);
        let digest = h.finalize();
        key[..32].copy_from_slice(&digest);
    } else {
        key[..secret.len()].copy_from_slice(secret);
    }
    let mut i_key = [0x36u8; 64];
    let mut o_key = [0x5cu8; 64];
    for i in 0..64 {
        i_key[i] ^= key[i];
        o_key[i] ^= key[i];
    }
    let mut inner = Sha256::new();
    inner.update(i_key);
    inner.update(data);
    let inner_digest = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(o_key);
    outer.update(inner_digest);
    let out = outer.finalize();
    let mut result = [0u8; 32];
    result.copy_from_slice(&out);
    result
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn sign_webhook(secret: &str, timestamp: &str, body: &str) -> String {
    let mut data = Vec::with_capacity(timestamp.len() + 1 + body.len());
    data.extend_from_slice(timestamp.as_bytes());
    data.push(b'.');
    data.extend_from_slice(body.as_bytes());
    format!("sha256={}", hex_lower(&hmac_sha256(secret.as_bytes(), &data)))
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let left = a.as_bytes();
    let right = b.as_bytes();
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in left.iter().zip(right.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// `Ok(())` when valid, otherwise a short non-leaky reason.
fn verify_webhook_signature(
    secret: &str,
    signature: Option<&str>,
    timestamp: Option<&str>,
    body: &str,
    now_ms_v: i64,
) -> Result<(), String> {
    let signature = signature.unwrap_or("").trim().to_string();
    let timestamp = timestamp.unwrap_or("").trim().to_string();
    if signature.is_empty() || timestamp.is_empty() {
        return Err("missing signature or timestamp".to_string());
    }
    if timestamp.is_empty()
        || timestamp.len() > 12
        || !timestamp.chars().all(|c| c.is_ascii_digit())
    {
        return Err("invalid timestamp".to_string());
    }
    let ts_num: f64 = timestamp.parse().unwrap_or(0.0);
    let age = (now_ms_v as f64 / 1000.0 - ts_num).abs();
    if age > DEFAULT_TOLERANCE_SEC {
        return Err("timestamp outside the replay window".to_string());
    }
    if !signature.starts_with("sha256=")
        || signature.len() != 7 + 64
        || !signature[7..].chars().all(|c| c.is_ascii_hexdigit() || c.is_ascii_digit())
        || !signature[7..].chars().all(|c| matches!(c, '0'..='9' | 'a'..='f'))
    {
        return Err("invalid signature format".to_string());
    }
    let expected = sign_webhook(secret, &timestamp, body);
    if constant_time_eq(&signature, &expected) {
        Ok(())
    } else {
        Err("signature mismatch".to_string())
    }
}

fn verify_webhook_token(secret: &str, token: Option<&str>) -> Result<(), String> {
    let Some(token) = token else {
        return Err("missing token".to_string());
    };
    if token.is_empty() {
        return Err("missing token".to_string());
    }
    if constant_time_eq(secret, token.trim()) {
        Ok(())
    } else {
        Err("token mismatch".to_string())
    }
}

/* ------------------------------------------------------------ helpers */

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hi = (bytes[i + 1] as char).to_digit(16);
                let lo = (bytes[i + 2] as char).to_digit(16);
                if let (Some(h), Some(l)) = (hi, lo) {
                    out.push((h * 16 + l) as u8);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_query_pairs(raw_query: Option<&str>) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    let Some(raw) = raw_query else {
        return pairs;
    };
    for part in raw.split('&') {
        if part.is_empty() {
            continue;
        }
        let (k, v) = part.split_once('=').unwrap_or((part, ""));
        pairs.push((percent_decode(k), percent_decode(v)));
    }
    pairs
}

fn query_object(pairs: &[(String, String)]) -> Map<String, Value> {
    let mut out = Map::new();
    for (k, v) in pairs {
        if !out.contains_key(k) {
            out.insert(k.clone(), json!(v));
        }
    }
    out
}

fn query_value<'a>(pairs: &'a [(String, String)], key: &str) -> Option<&'a str> {
    pairs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}

fn safe_headers(headers: &HeaderMap) -> Map<String, Value> {
    let mut out = Map::new();
    let mut count = 0usize;
    for (name, value) in headers {
        let key = name.as_str().to_lowercase();
        if SKIP_HEADERS_EXACT.contains(&key.as_str()) {
            continue;
        }
        let Ok(text) = value.to_str() else {
            continue;
        };
        if text.chars().count() > 2000 {
            continue;
        }
        out.insert(key, json!(text));
        count += 1;
        if count >= 30 {
            break;
        }
    }
    out
}

fn percent_encode(input: &str) -> String {
    let mut out = String::new();
    for b in input.as_bytes() {
        let c = *b;
        if c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')') {
            out.push(c as char);
        } else {
            out.push_str(&format!("%{c:02X}"));
        }
    }
    out
}

fn rate_buckets() -> &'static Mutex<HashMap<String, (u32, Instant)>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, (u32, Instant)>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn check_rate_limit(key: &str) -> Result<(), u64> {
    let now = Instant::now();
    let mut buckets = rate_buckets().lock().unwrap_or_else(|e| e.into_inner());
    let entry = buckets.entry(key.to_string()).or_insert((0, now));
    if now.duration_since(entry.1) >= RATE_WINDOW {
        entry.0 = 0;
        entry.1 = now;
    }
    entry.0 += 1;
    if entry.0 > RATE_LIMIT {
        let remaining = RATE_WINDOW.saturating_sub(now.duration_since(entry.1)).as_millis() as u64;
        return Err(((remaining + 999) / 1000).max(1));
    }
    Ok(())
}

fn request_host(headers: &HeaderMap) -> String {
    let trust_proxy = std::env::var("BE_TRUST_PROXY")
        .ok()
        .map(|v| {
            matches!(
                v.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(false);
    if trust_proxy {
        if let Some(forwarded) = headers.get("x-forwarded-host").and_then(|v| v.to_str().ok()) {
            if let Some(first) = forwarded.split(',').next() {
                let trimmed = first.trim();
                if !trimmed.is_empty() {
                    return trimmed.to_string();
                }
            }
        }
    }
    headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}

fn client_key(headers: &HeaderMap) -> String {
    if let Some(forwarded) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = forwarded.split(',').next() {
            let trimmed = first.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    if let Some(ip) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let trimmed = ip.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(tab) = headers.get("x-be-client").and_then(|v| v.to_str().ok()) {
        if (8..=64).contains(&tab.len())
            && tab
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return format!("{}:{tab}", request_host(headers));
        }
    }
    let host = request_host(headers);
    if host.is_empty() {
        "unknown".to_string()
    } else {
        host
    }
}

/* ------------------------------------------------------------ store helpers */

struct WebhookRow {
    id: String,
    workflow_id: String,
    node_id: Option<String>,
    mode: String,
    allowed_methods: Vec<String>,
    response_mode: String,
    response_timeout_ms: i64,
    verification_mode: String,
    version: Option<i64>,
    grants_json: Option<String>,
    secret_cipher: String,
}

fn parse_allowed_methods(raw: &str) -> Vec<String> {
    let allowed = ["GET", "POST", "PUT", "PATCH", "DELETE"];
    let mut out: Vec<String> = Vec::new();
    if let Some(arr) = serde_json::from_str::<Value>(raw).ok().and_then(|v| v.as_array().cloned()) {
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
    }
    if out.is_empty() {
        vec!["POST".to_string()]
    } else {
        out
    }
}

async fn fetch_by_slug(pool: &SqlitePool, slug: &str) -> Result<Option<WebhookRow>, String> {
    let row = sqlx::query(
        "SELECT id, workflowId, nodeId, enabled, mode, allowedMethods, responseMode, \
         responseTimeoutMs, verificationMode, version, grantsJson, secretCipher \
         FROM WorkflowWebhook WHERE slug = ?1 LIMIT 1",
    )
    .bind(slug)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let Some(row) = row else {
        return Ok(None);
    };
    let enabled: i64 = row.get("enabled");
    if enabled == 0 {
        return Ok(None);
    }
    let allowed_raw: String = row.try_get("allowedMethods").unwrap_or_else(|_| "[\"POST\"]".into());
    Ok(Some(WebhookRow {
        id: row.get("id"),
        workflow_id: row.try_get("workflowId").unwrap_or_default(),
        node_id: row.try_get("nodeId").ok().flatten(),
        mode: row.try_get("mode").unwrap_or_else(|_| "safe".into()),
        allowed_methods: parse_allowed_methods(&allowed_raw),
        response_mode: row.try_get("responseMode").unwrap_or_else(|_| "immediate".into()),
        response_timeout_ms: row.try_get("responseTimeoutMs").unwrap_or(10_000),
        verification_mode: row.try_get("verificationMode").unwrap_or_else(|_| "hmac".into()),
        version: row.try_get("version").ok().flatten(),
        grants_json: row.try_get("grantsJson").ok().flatten(),
        secret_cipher: row.try_get("secretCipher").unwrap_or_default(),
    }))
}

async fn claim_delivery(
    pool: &SqlitePool,
    webhook_id: &str,
    delivery_id: &str,
) -> Result<Option<Option<String>>, String> {
    let now = now_ms();
    let now_iso = iso_from_ms(now);
    let expires = iso_from_ms(now + RECEIPT_TTL_MS);
    let _ = sqlx::query("DELETE FROM WorkflowWebhookReceipt WHERE expiresAt < ?1")
        .bind(&now_iso)
        .execute(pool)
        .await;
    let insert = sqlx::query(
        "INSERT INTO WorkflowWebhookReceipt (id, webhookId, deliveryId, runId, receivedAt, expiresAt) \
         VALUES (?1, ?2, ?3, NULL, ?4, ?5)",
    )
    .bind(new_id("whr"))
    .bind(webhook_id)
    .bind(delivery_id)
    .bind(&now_iso)
    .bind(&expires)
    .execute(pool)
    .await;
    match insert {
        Ok(_) => Ok(None),
        Err(err) => {
            let existing: Option<Option<String>> = sqlx::query_scalar(
                "SELECT runId FROM WorkflowWebhookReceipt WHERE webhookId = ?1 AND deliveryId = ?2 LIMIT 1",
            )
            .bind(webhook_id)
            .bind(delivery_id)
            .fetch_optional(pool)
            .await
            .map_err(|_| err.to_string())?;
            match existing {
                Some(run_id) => Ok(Some(run_id)),
                None => Err(err.to_string()),
            }
        }
    }
}

async fn set_delivery_run(pool: &SqlitePool, webhook_id: &str, delivery_id: &str, run_id: &str) {
    let _ = sqlx::query(
        "UPDATE WorkflowWebhookReceipt SET runId = ?1 WHERE webhookId = ?2 AND deliveryId = ?3",
    )
    .bind(run_id)
    .bind(webhook_id)
    .bind(delivery_id)
    .execute(pool)
    .await;
}

async fn record_delivery(
    pool: &SqlitePool,
    id: &str,
    run_id: Option<&str>,
    status: Option<&str>,
    error: Option<&str>,
) {
    let now = iso_from_ms(now_ms());
    let last_error: Option<String> = error.map(|e| e.chars().take(500).collect());
    let _ = sqlx::query(
        "UPDATE WorkflowWebhook SET lastReceivedAt = ?1, lastRunId = ?2, lastStatus = ?3, lastError = ?4 WHERE id = ?5",
    )
    .bind(&now)
    .bind(run_id)
    .bind(status)
    .bind(last_error)
    .bind(id)
    .execute(pool)
    .await;
}

/* ------------------------------------------------------------ armed check */

struct ArmedOk {
    version: Option<i64>,
    armed: bool,
    allow_network: bool,
}

fn linked_trigger(ir: &Value, node_id: Option<&str>) -> bool {
    ir.get("nodes")
        .and_then(Value::as_array)
        .map(|nodes| {
            nodes.iter().any(|node| {
                node.get("type").and_then(Value::as_str) == Some("trigger.webhook")
                    && match node_id {
                        None => true,
                        Some(id) => node.get("id").and_then(Value::as_str) == Some(id),
                    }
            })
        })
        .unwrap_or(false)
}

async fn verify_armed(pool: &SqlitePool, record: &WebhookRow) -> Result<ArmedOk, String> {
    if record.mode != "armed" {
        let current = load_workflow(pool, &record.workflow_id, None)
            .await
            .map_err(|e| e)?;
        let Some(current) = current else {
            return Err("the workflow no longer exists".to_string());
        };
        if !linked_trigger(&current.ir, record.node_id.as_deref()) {
            return Err("the trigger.webhook node is no longer in the workflow".to_string());
        }
        return Ok(ArmedOk {
            version: None,
            armed: false,
            allow_network: false,
        });
    }
    let Some(version) = record.version else {
        return Err("webhook is not armed".to_string());
    };
    let Some(grants_json) = record.grants_json.as_deref().filter(|s| !s.is_empty()) else {
        return Err("webhook is not armed".to_string());
    };
    let Ok(grants) = serde_json::from_str::<Value>(grants_json) else {
        return Err("arm record is unreadable; re-arm the webhook".to_string());
    };
    let grants_obj = grants.as_object();
    let content_hash_expected = grants_obj
        .and_then(|g| g.get("contentHash"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let allow_network = grants_obj
        .and_then(|g| g.get("allowNetwork"))
        .map(|v| match v {
            Value::Bool(b) => *b,
            Value::Number(n) => n.as_f64().map(|f| f != 0.0).unwrap_or(false),
            Value::String(s) => !s.is_empty(),
            _ => false,
        })
        .unwrap_or(false);
    let pinned = load_workflow(pool, &record.workflow_id, Some(version))
        .await
        .map_err(|e| e)?;
    let Some(pinned) = pinned else {
        return Err("the pinned workflow version no longer exists".to_string());
    };
    if let Some(expected) = content_hash_expected {
        if content_hash(&pinned.ir) != expected {
            return Err("the pinned workflow version changed; re-arm the webhook".to_string());
        }
    }
    if !linked_trigger(&pinned.ir, record.node_id.as_deref()) {
        return Err("the trigger.webhook node is no longer in the pinned version".to_string());
    }
    let summary = summarize_run_needs(&pinned.ir);
    if !summary.write_nodes.is_empty()
        || !summary.trading_nodes.is_empty()
        || !summary.model_nodes.is_empty()
    {
        return Err(
            "the pinned version now contains write/trading/model nodes; re-arm refused".to_string(),
        );
    }
    if summary.requires_network && !allow_network {
        return Err(
            "the pinned version needs network, which was not granted when armed".to_string(),
        );
    }
    Ok(ArmedOk {
        version: Some(version),
        armed: true,
        allow_network,
    })
}

async fn wait_for_run(
    python_base: &str,
    run_id: &str,
    timeout_ms: i64,
    operator_token: Option<String>,
) -> Option<Value> {
    if timeout_ms <= 0 {
        return None;
    }
    let deadline = Instant::now() + Duration::from_millis(timeout_ms as u64);
    let base = python_base.trim_end_matches('/');
    loop {
        if Instant::now() >= deadline {
            return None;
        }
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .ok()?;
        let url = format!("{base}/graphs/runs/{}", percent_encode(run_id));
        let mut req = client.get(&url);
        if let Some(token) = operator_token.as_ref() {
            req = req.header("X-Harness-Operator", token);
        }
        if let Ok(res) = req.send().await {
            if res.status().is_success() {
                if let Ok(data) = res.json::<Value>().await {
                    if let Some(run) = data.get("run") {
                        let status = run.get("status").and_then(Value::as_str).unwrap_or("");
                        if matches!(status, "succeeded" | "failed" | "cancelled") {
                            return Some(run.clone());
                        }
                    }
                }
            }
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return None;
        }
        tokio::time::sleep(remaining.min(Duration::from_millis(300))).await;
    }
}

/* ------------------------------------------------------------ handler */

fn json_resp(status: StatusCode, value: Value) -> Response {
    (status, Json(value)).into_response()
}

async fn handle(
    state: WebhookDeliveryState,
    slug: String,
    method: &str,
    headers: HeaderMap,
    raw_query: Option<String>,
    body_bytes: Bytes,
) -> Response {
    // Per-endpoint rate limit before any database or HMAC work.
    let rate_key = format!("webhook:{slug}:{}", client_key(&headers));
    if let Err(retry_after) = check_rate_limit(&rate_key) {
        let mut resp = json_resp(
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "Too many requests" }),
        );
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, value);
        }
        return resp;
    }
    let pool = state.db.pool();
    let record = match fetch_by_slug(pool, &slug).await {
        Ok(Some(record)) => record,
        Ok(None) => return json_resp(StatusCode::NOT_FOUND, json!({ "error": "Not found" })),
        Err(_) => {
            return json_resp(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "Webhook lookup failed" }),
            )
        }
    };
    if !record.allowed_methods.iter().any(|m| m == method) {
        return json_resp(
            StatusCode::METHOD_NOT_ALLOWED,
            json!({ "error": "Method not allowed" }),
        );
    }
    if let Some(raw_len) = headers.get("content-length").and_then(|v| v.to_str().ok()) {
        if let Ok(parsed) = raw_len.trim().parse::<f64>() {
            if parsed.is_finite() && parsed > MAX_RUN_INPUT_BYTES as f64 {
                return json_resp(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    json!({ "error": "Payload too large" }),
                );
            }
        }
    }
    if body_bytes.len() > MAX_RUN_INPUT_BYTES {
        return json_resp(
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({ "error": "Payload too large" }),
        );
    }
    let raw = String::from_utf8_lossy(&body_bytes).into_owned();
    let secret = match decrypt_secret(&record.secret_cipher) {
        Ok(secret) => secret,
        Err(_) => {
            tracing::error!(webhook = %record.id, "could not decrypt webhook secret");
            return json_resp(
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "error": "Webhook unavailable" }),
            );
        }
    };

    let signature = headers.get("x-eclipse-signature").and_then(|v| v.to_str().ok());
    let timestamp = headers.get("x-eclipse-timestamp").and_then(|v| v.to_str().ok());
    let token = headers.get("x-eclipse-token").and_then(|v| v.to_str().ok());
    let mut verified = false;
    let mode = record.verification_mode.as_str();
    if mode == "hmac" || mode == "both" {
        verified = verify_webhook_signature(&secret, signature, timestamp, &raw, now_ms()).is_ok();
    }
    if !verified && (mode == "token" || mode == "both") {
        verified = verify_webhook_token(&secret, token).is_ok();
    }
    if !verified {
        return json_resp(StatusCode::UNAUTHORIZED, json!({ "error": "Unauthorized" }));
    }

    let pairs = parse_query_pairs(raw_query.as_deref());
    let challenge = query_value(&pairs, "challenge")
        .or_else(|| query_value(&pairs, "hub.challenge"));
    if method == "GET" {
        if let Some(challenge) = challenge {
            return Json(json!({ "challenge": challenge })).into_response();
        }
    }

    let explicit_delivery = headers
        .get("x-eclipse-delivery")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if !explicit_delivery.is_empty() {
        match claim_delivery(pool, &record.id, &explicit_delivery).await {
            Ok(Some(prior_run_id)) => {
                let accepted = prior_run_id.as_deref().map(|r| !r.is_empty()).unwrap_or(false);
                return json_resp(
                    StatusCode::OK,
                    json!({
                        "duplicate": true,
                        "runId": prior_run_id,
                        "accepted": accepted,
                    }),
                );
            }
            Ok(None) => {}
            Err(_) => {
                return json_resp(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Could not record delivery" }),
                )
            }
        }
    }

    let armed = match verify_armed(pool, &record).await {
        Ok(armed) => armed,
        Err(error) => {
            record_delivery(pool, &record.id, None, Some("refused"), Some(&error)).await;
            return json_resp(StatusCode::CONFLICT, json!({ "error": error }));
        }
    };

    let run_input: Option<Value> = if raw.trim().is_empty() {
        None
    } else {
        match serde_json::from_str::<Value>(&raw) {
            Ok(value) => Some(value),
            Err(_) => Some(json!({ "text": raw })),
        }
    };
    if let Some(ref input) = run_input {
        if let Err(error) = validate_run_input(input) {
            record_delivery(pool, &record.id, None, Some("refused"), Some(&error)).await;
            return json_resp(StatusCode::BAD_REQUEST, json!({ "error": error }));
        }
    }

    let mut trigger_context = Map::new();
    if let Some(input) = &run_input {
        trigger_context.insert("body".into(), input.clone());
    }
    trigger_context.insert("headers".into(), Value::Object(safe_headers(&headers)));
    trigger_context.insert("query".into(), Value::Object(query_object(&pairs)));
    trigger_context.insert("method".into(), json!(method));
    trigger_context.insert("receivedAt".into(), json!(iso_from_ms(now_ms())));
    trigger_context.insert("webhookId".into(), json!(record.id));
    trigger_context.insert("deliveryId".into(), json!(explicit_delivery));
    trigger_context.insert("signatureVerified".into(), json!(true));
    let trigger_context = Value::Object(trigger_context);

    let runs_state = WorkflowRunsState {
        db: state.db.clone(),
        python_base: state.python_base.clone(),
        service: state.service.clone(),
        supervisor: state.supervisor.clone(),
    };
    let auth = if armed.armed {
        AuthOptions {
            operator: true,
            allow_network: armed.allow_network,
            ..AuthOptions::default()
        }
    } else {
        AuthOptions::default()
    };
    let result = start_persisted_run(
        &runs_state,
        &record.workflow_id,
        armed.version,
        auth,
        run_input,
        Some(&trigger_context),
        &HeaderMap::new(),
    )
    .await;
    if !result.ok {
        let error = result.error.unwrap_or_else(|| "Run failed".to_string());
        record_delivery(pool, &record.id, None, Some("failed"), Some(&error)).await;
        return json_resp(
            StatusCode::from_u16(result.status).unwrap_or(StatusCode::BAD_REQUEST),
            json!({ "error": error }),
        );
    }
    let run_id = result
        .run
        .as_ref()
        .and_then(|r| r.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if !explicit_delivery.is_empty() {
        set_delivery_run(pool, &record.id, &explicit_delivery, &run_id).await;
    }
    record_delivery(pool, &record.id, Some(&run_id), Some("started"), None).await;

    if record.response_mode == "wait" && !run_id.is_empty() {
        let run = wait_for_run(
            &state.python_base,
            &run_id,
            record.response_timeout_ms,
            guard::operator_token(),
        )
        .await;
        if let Some(run) = run {
            let status = run
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            record_delivery(pool, &record.id, Some(&run_id), Some(&status), None).await;
            let output = run.get("output").cloned().unwrap_or(Value::Null);
            return json_resp(
                StatusCode::OK,
                json!({
                    "ok": status == "succeeded",
                    "runId": run_id,
                    "status": status,
                    "output": output,
                }),
            );
        }
    }
    json_resp(
        StatusCode::ACCEPTED,
        json!({ "accepted": true, "runId": run_id }),
    )
}

async fn handle_get(
    State(state): State<WebhookDeliveryState>,
    Path(slug): Path<String>,
    headers: HeaderMap,
    RawQuery(raw_query): RawQuery,
) -> Response {
    handle(state, slug, "GET", headers, raw_query, Bytes::new()).await
}

async fn handle_post(
    State(state): State<WebhookDeliveryState>,
    Path(slug): Path<String>,
    headers: HeaderMap,
    RawQuery(raw_query): RawQuery,
    bytes: Bytes,
) -> Response {
    handle(state, slug, "POST", headers, raw_query, bytes).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connector_secrets::encrypt_secret;
    use axum::http::HeaderValue;

    #[test]
    fn hmac_and_token_proofs_match_contract() {
        let secret = "whsec_test_secret";
        let body = r#"{"hello":"world"}"#;
        let ts = "1766300000";
        let now = 1_766_300_000_000i64;
        let sig = sign_webhook(secret, ts, body);
        assert!(sig.starts_with("sha256="));
        assert!(verify_webhook_signature(secret, Some(&sig), Some(ts), body, now).is_ok());
        assert_eq!(
            verify_webhook_signature(secret, None, Some(ts), body, now).unwrap_err(),
            "missing signature or timestamp"
        );
        assert_eq!(
            verify_webhook_signature(secret, Some(&sig), Some("abc"), body, now).unwrap_err(),
            "invalid timestamp"
        );
        assert_eq!(
            verify_webhook_signature(secret, Some(&sig), Some(ts), body, now + 301_000).unwrap_err(),
            "timestamp outside the replay window"
        );
        assert_eq!(
            verify_webhook_signature(secret, Some("sha256=zz"), Some(ts), body, now).unwrap_err(),
            "invalid signature format"
        );
        assert_eq!(
            verify_webhook_signature("wrong", Some(&sig), Some(ts), body, now).unwrap_err(),
            "signature mismatch"
        );
        assert!(verify_webhook_token(secret, Some(secret)).is_ok());
        assert_eq!(
            verify_webhook_token(secret, Some("nope")).unwrap_err(),
            "token mismatch"
        );
        assert_eq!(
            verify_webhook_token(secret, None).unwrap_err(),
            "missing token"
        );
    }

    async fn setup_webhook_db() -> (JddsDb, std::path::PathBuf) {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "be-webhook-delivery-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE Workflow (id TEXT PRIMARY KEY, currentVersion INTEGER)",
            "CREATE TABLE WorkflowVersion (id TEXT PRIMARY KEY, workflowId TEXT, version INTEGER, ir TEXT)",
            "CREATE TABLE WorkflowWebhook (id TEXT PRIMARY KEY, workflowId TEXT, nodeId TEXT, name TEXT, slug TEXT UNIQUE, secretCipher TEXT, secretHint TEXT, enabled INTEGER, mode TEXT, allowedMethods TEXT, responseMode TEXT, responseTimeoutMs INTEGER, verificationMode TEXT, version INTEGER, grantsJson TEXT, lastReceivedAt TEXT, lastRunId TEXT, lastStatus TEXT, lastError TEXT, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE WorkflowWebhookReceipt (id TEXT PRIMARY KEY, webhookId TEXT, deliveryId TEXT, runId TEXT, receivedAt TEXT, expiresAt TEXT, UNIQUE(webhookId, deliveryId))",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    #[tokio::test]
    async fn webhook_delivery_auth_challenge_receipts_and_refusals() {
        let (db, path) = setup_webhook_db().await;
        let secret = "super-secret-webhook-key";
        let cipher = encrypt_secret(secret).unwrap();
        sqlx::query("INSERT INTO WorkflowWebhook (id, workflowId, nodeId, name, slug, secretCipher, secretHint, enabled, mode, allowedMethods, responseMode, responseTimeoutMs, verificationMode, version, grantsJson, createdAt, updatedAt) VALUES ('w1','wf1','n1','Hook','slug-token',?1,'-key',1,'safe','[\"GET\",\"POST\"]','immediate',10000,'both',NULL,NULL,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')")
            .bind(&cipher)
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO WorkflowWebhook (id, workflowId, nodeId, name, slug, secretCipher, secretHint, enabled, mode, allowedMethods, responseMode, responseTimeoutMs, verificationMode, createdAt, updatedAt) VALUES ('w2','wf-armed','n2','Armed','slug-armed',?1,'-key',1,'armed','[\"POST\"]','wait',10000,'token','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')")
            .bind(&cipher)
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO WorkflowWebhook (id, workflowId, nodeId, name, slug, secretCipher, secretHint, enabled, mode, allowedMethods, responseMode, responseTimeoutMs, verificationMode, createdAt, updatedAt) VALUES ('w3','wf-safe','n3','Safe missing wf','slug-safe',?1,'-key',1,'safe','[\"POST\"]','immediate',10000,'token','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')")
            .bind(&cipher)
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO WorkflowWebhook (id, workflowId, nodeId, name, slug, secretCipher, secretHint, enabled, mode, allowedMethods, responseMode, responseTimeoutMs, verificationMode, createdAt, updatedAt) VALUES ('w4','wf1','n1','Disabled','slug-off',?1,'-key',0,'safe','[\"POST\"]','immediate',10000,'token','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')")
            .bind(&cipher)
            .execute(db.pool())
            .await
            .unwrap();

        let service = ModelSettingsService::new(db.clone(), be_secrets::SecretVault::new(
            std::sync::Arc::new(be_secrets::MemorySecretStore::new()),
        ));
        let target = be_core::HarnessTarget::from_explicit_url("http://127.0.0.1:1").unwrap();
        let supervisor = PythonSupervisor::new(be_supervisor::SupervisorConfig::probe_only(target));
        let state = WebhookDeliveryState {
            db: db.clone(),
            python_base: "http://127.0.0.1:1".to_string(),
            service,
            supervisor,
        };
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3100"));

        // Unknown slug -> 404.
        let resp = handle(
            state.clone(),
            "missing".into(),
            "POST",
            headers.clone(),
            None,
            Bytes::from("{}"),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        // Disabled slug -> 404.
        let resp = handle(
            state.clone(),
            "slug-off".into(),
            "POST",
            headers.clone(),
            None,
            Bytes::from("{}"),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        // Wrong method -> 405.
        let resp = handle(
            state.clone(),
            "slug-token".into(),
            "PUT",
            headers.clone(),
            None,
            Bytes::from("{}"),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::METHOD_NOT_ALLOWED);

        // Missing proof -> 401.
        let resp = handle(
            state.clone(),
            "slug-token".into(),
            "POST",
            headers.clone(),
            None,
            Bytes::from("{}"),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        // Token proof + GET challenge -> challenge echoed.
        let mut token_headers = headers.clone();
        token_headers.insert("x-eclipse-token", HeaderValue::from_str(secret).unwrap());
        let resp = handle(
            state.clone(),
            "slug-token".into(),
            "GET",
            token_headers.clone(),
            Some("challenge=abc123".to_string()),
            Bytes::new(),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["challenge"], "abc123");

        // HMAC proof also accepted (both mode) for a POST that then fails armed
        // check for missing workflow -> 409 refusal recorded.
        let ts = (now_ms() / 1000).to_string();
        let body = "{}";
        let sig = sign_webhook(secret, &ts, body);
        let mut sig_headers = headers.clone();
        sig_headers.insert("x-eclipse-signature", HeaderValue::from_str(&sig).unwrap());
        sig_headers.insert("x-eclipse-timestamp", HeaderValue::from_str(&ts).unwrap());
        let resp = handle(
            state.clone(),
            "slug-safe".into(),
            "POST",
            headers.clone(),
            None,
            Bytes::from(body),
        )
        .await;
        // slug-safe requires token mode, so no token -> 401.
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
        let mut safe_headers2 = headers.clone();
        safe_headers2.insert("x-eclipse-token", HeaderValue::from_str(secret).unwrap());
        let resp = handle(
            state.clone(),
            "slug-safe".into(),
            "POST",
            safe_headers2,
            None,
            Bytes::from(body),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::CONFLICT);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["error"], "the workflow no longer exists");

        // Armed webhook with no pinned version -> 409 "webhook is not armed".
        let resp = handle(
            state.clone(),
            "slug-armed".into(),
            "POST",
            token_headers.clone(),
            None,
            Bytes::from(body),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::CONFLICT);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["error"], "webhook is not armed");

        // Duplicate delivery id returns the prior receipt (claim happens before
        // armed check); insert a receipt for the armed webhook first.
        sqlx::query("INSERT INTO WorkflowWebhookReceipt (id, webhookId, deliveryId, runId, receivedAt, expiresAt) VALUES ('r1','w2','dup-1','run-9',?1,?2)")
            .bind(iso_from_ms(now_ms()))
            .bind(iso_from_ms(now_ms() + 600_000))
            .execute(db.pool())
            .await
            .unwrap();
        let mut dup_headers = token_headers;
        dup_headers.insert("x-eclipse-delivery", HeaderValue::from_static("dup-1"));
        let resp = handle(
            state.clone(),
            "slug-armed".into(),
            "POST",
            dup_headers,
            None,
            Bytes::from(body),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["duplicate"], true);
        assert_eq!(json["runId"], "run-9");
        assert_eq!(json["accepted"], true);

        // Oversized payload -> 413.
        let big = "x".repeat(MAX_RUN_INPUT_BYTES + 1);
        let mut big_headers = headers;
        big_headers.insert("x-eclipse-token", HeaderValue::from_str(secret).unwrap());
        let resp = handle(
            state,
            "slug-token".into(),
            "POST",
            big_headers,
            None,
            Bytes::from(big),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
