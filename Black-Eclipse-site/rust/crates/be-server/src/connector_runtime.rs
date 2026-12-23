//! Native connector runtime routes:
//! - `GET/POST /api/data-sources/test` — channel-one test for a saved connector
//!   or an unsaved wizard draft (guarded + rate limited; drafts never persisted).
//! - `GET /api/data-sources/candles` — canonical OHLCV bars from an installed
//!   connector (or the resolved primary OHLCV connector).
//!
//! Mirrors `src/lib/connectors/custom-rest.ts`, `draft.ts`, `ohlcv.ts`,
//! `health.ts`, `resolver.ts`, `runtime.ts` and the former Next routes.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::header::{self, HeaderValue};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::connector_secrets::{decrypt_secret, encrypt_secret};
use crate::guard;
use crate::journal_trades::{iso_from_ms, now_ms, parse_ms};
use crate::news_feed::is_data_source_enabled;
use crate::safe_http::{is_blocked_ip, safe_get};

const ALLOWED_CAPABILITIES: [&str; 7] = [
    "PRICE",
    "OHLCV",
    "QUOTE",
    "FUNDAMENTALS",
    "NEWS",
    "MACRO",
    "CUSTOM_DATASET",
];
const AUTH_SCHEMES: [&str; 4] = ["none", "api_key", "bearer", "basic"];
const NON_CANDLE: [&str; 9] = [
    "bid_price",
    "ask_price",
    "bid_size",
    "ask_size",
    "action",
    "order_id",
    "price",
    "size",
    "kind",
];
const REQUIRED_OHLCV: [&str; 5] = ["open", "high", "low", "close", "volume"];
const TIMESTAMP_KEYS: [&str; 5] = ["time", "timestamp", "date", "datetime", "ts"];
const DEFAULT_TIMEOUT_MS: u64 = 8_000;
const MAX_TIMEOUT_MS: u64 = 10_000;
const MAX_BYTES: usize = 5 * 1024 * 1024;
const TEST_RATE_LIMIT: usize = 30;
const TEST_RATE_WINDOW: Duration = Duration::from_secs(60);

#[derive(Clone)]
struct ConnectorRuntimeState {
    db: JddsDb,
}

pub fn build_connector_runtime_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/data-sources/test",
            get(get_test_not_allowed).post(post_test_connector),
        )
        .route("/api/data-sources/candles", get(get_candles))
        .route("/api/data/{capability}", get(get_data_capability))
        .with_state(ConnectorRuntimeState { db })
}

/* ------------------------------------------------------------ helpers */

fn value_from_f64(v: f64) -> Value {
    if !v.is_finite() {
        return Value::Null;
    }
    if v == 0.0 {
        return json!(0);
    }
    if v.fract() == 0.0 && v.abs() <= i64::MAX as f64 {
        return json!(v as i64);
    }
    serde_json::Number::from_f64(v)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

fn js_truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|v| v != 0.0 && !v.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                i.to_string()
            } else if let Some(u) = n.as_u64() {
                u.to_string()
            } else {
                n.as_f64()
                    .map(|f| if f == 0.0 { "0".to_string() } else { format!("{f}") })
                    .unwrap_or_else(|| "NaN".to_string())
            }
        }
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(arr)) => arr
            .iter()
            .map(|v| match v {
                Value::Null => String::new(),
                other => js_string(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

fn b64_std(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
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

fn redact_url(raw: &str) -> String {
    match reqwest::Url::parse(raw) {
        Ok(url) => {
            let origin = url.origin().ascii_serialization();
            format!("{origin}{}", url.path())
        }
        Err(_) => "<invalid-url>".to_string(),
    }
}

/* ------------------------------------------------------------ config */

#[derive(Clone, Debug)]
struct CustomParam {
    name: String,
    value: String,
    required: bool,
}

#[derive(Clone, Debug)]
struct AuthConfig {
    scheme: String,
    header: Option<String>,
    username: Option<String>,
}

#[derive(Clone, Debug)]
struct CustomConnectorConfig {
    id: String,
    name: String,
    #[allow(dead_code)]
    description: Option<String>,
    base_url: String,
    path: String,
    capabilities: Vec<String>,
    params: Vec<CustomParam>,
    headers: Vec<(String, String)>,
    auth: AuthConfig,
    auth_secret_encrypted: Option<String>,
    enabled: bool,
}

impl CustomConnectorConfig {
    fn connector_id(&self) -> String {
        if self.id.starts_with("custom:") {
            self.id.clone()
        } else {
            format!("custom:{}", self.id)
        }
    }

    fn is_configured(&self) -> bool {
        if !self.enabled || self.capabilities.is_empty() {
            return false;
        }
        assert_absolute_https(&self.base_url).is_ok()
    }
}

fn assert_absolute_https(base_url: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(base_url).map_err(|_| "Base URL is not a valid URL".to_string())?;
    if url.scheme() != "https" {
        return Err("Base URL must use https".to_string());
    }
    Ok(url)
}

fn validate_headers(headers: &[(String, String)]) -> Result<(), String> {
    for (name, value) in headers {
        if name.contains('\r') || name.contains('\n') || value.contains('\r') || value.contains('\n') {
            return Err(format!("Header \"{name}\" contains a line break"));
        }
        if name.trim().is_empty() {
            return Err("Header name cannot be empty".to_string());
        }
    }
    Ok(())
}

fn join_paths(base_pathname: &str, connector_path: &str) -> String {
    let base = base_pathname.trim_end_matches('/');
    let rest = connector_path.trim_start_matches('/');
    if rest.is_empty() {
        if base.is_empty() {
            "/".to_string()
        } else {
            base.to_string()
        }
    } else {
        format!("{base}/{rest}")
    }
}

/// Scan text for `{{word}}` placeholders. Returns `(key, match_start, match_end)`.
fn find_placeholders(text: &str) -> Vec<(String, usize, usize)> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i + 3 < bytes.len() {
        if bytes[i] == b'{' && bytes[i + 1] == b'{' {
            let mut j = i + 2;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                j += 1;
            }
            if j > i + 2 && j + 1 < bytes.len() && bytes[j] == b'}' && bytes[j + 1] == b'}' {
                let key = text[i + 2..j].to_string();
                out.push((key, i, j + 2));
                i = j + 2;
                continue;
            }
        }
        let ch = text[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        i += ch;
    }
    out
}

fn full_placeholder_key(value: &str) -> Option<String> {
    let matches = find_placeholders(value);
    if matches.len() == 1 && matches[0].1 == 0 && matches[0].2 == value.len() {
        Some(matches[0].0.clone())
    } else {
        None
    }
}

fn substitute_path(path: &str, values: &HashMap<String, String>) -> String {
    let matches = find_placeholders(path);
    if matches.is_empty() {
        return path.to_string();
    }
    let mut out = String::new();
    let mut cursor = 0usize;
    for (key, start, end) in matches {
        out.push_str(&path[cursor..start]);
        let value = values.get(&key).map(String::as_str).unwrap_or("");
        out.push_str(&percent_encode(value));
        cursor = end;
    }
    out.push_str(&path[cursor..]);
    out
}

fn build_request_url(
    config: &CustomConnectorConfig,
    values: &HashMap<String, String>,
) -> Result<String, String> {
    let base = assert_absolute_https(&config.base_url)?;
    let substituted = substitute_path(&config.path, values);
    let path = join_paths(base.path(), &substituted);
    let origin = base.origin().ascii_serialization();
    let full = format!("{origin}{path}");
    let mut url = reqwest::Url::parse(&full).map_err(|_| "Base URL is not a valid URL".to_string())?;
    let mut search: Vec<(String, String)> = {
        let q = base.query().unwrap_or("");
        if q.is_empty() {
            Vec::new()
        } else {
            reqwest::Url::parse(&format!("https://placeholder.invalid/?{q}"))
                .map(|tmp| {
                    tmp.query_pairs()
                        .map(|(k, v)| (k.to_string(), v.to_string()))
                        .collect()
                })
                .unwrap_or_default()
        }
    };
    let set_param = |search: &mut Vec<(String, String)>, name: &str, value: &str| {
        if let Some(pos) = search.iter().position(|(k, _)| k == name) {
            search[pos].1 = value.to_string();
            let mut seen = pos + 1;
            while seen < search.len() {
                if search[seen].0 == name {
                    search.remove(seen);
                } else {
                    seen += 1;
                }
            }
        } else {
            search.push((name.to_string(), value.to_string()));
        }
    };
    for param in &config.params {
        if let Some(key) = full_placeholder_key(&param.value) {
            match values.get(&key) {
                Some(value) => set_param(&mut search, &param.name, value),
                None => {
                    if param.required {
                        return Err(format!("Missing required parameter: {key}"));
                    }
                    continue;
                }
            }
        } else {
            set_param(&mut search, &param.name, &param.value);
        }
    }
    if search.is_empty() {
        url.set_query(None);
    } else {
        let encoded = url::form_urlencoded_serialize(&search);
        url.set_query(Some(&encoded));
    }
    Ok(url.to_string())
}

// Minimal urlencoded serializer (the `url` crate is pulled transitively by
// reqwest but not a direct dependency here).
mod url {
    pub fn form_urlencoded_serialize(pairs: &[(String, String)]) -> String {
        let mut out = String::new();
        for (i, (k, v)) in pairs.iter().enumerate() {
            if i > 0 {
                out.push('&');
            }
            out.push_str(&encode_component(k));
            out.push('=');
            out.push_str(&encode_component(v));
        }
        out
    }

    fn encode_component(input: &str) -> String {
        let mut out = String::new();
        for b in input.as_bytes() {
            let c = *b;
            if c.is_ascii_alphanumeric() || matches!(c, b'*' | b'-' | b'.' | b'_') {
                out.push(c as char);
            } else if c == b' ' {
                out.push('+');
            } else {
                out.push_str(&format!("%{c:02X}"));
            }
        }
        out
    }
}

fn find_undeclared_placeholders(config: &CustomConnectorConfig) -> Vec<String> {
    let declared: Vec<String> = config.params.iter().map(|p| p.name.clone()).collect();
    let mut declared_refs: Vec<String> = Vec::new();
    for param in &config.params {
        if let Some(key) = full_placeholder_key(&param.value) {
            if !declared_refs.contains(&key) {
                declared_refs.push(key);
            }
        }
    }
    let mut found: Vec<String> = Vec::new();
    let mut scan = |text: &str| {
        for (key, _, _) in find_placeholders(text) {
            if !declared.contains(&key) && !declared_refs.contains(&key) && !found.contains(&key) {
                found.push(key);
            }
        }
    };
    scan(&config.path);
    for (_, value) in &config.headers {
        scan(value);
    }
    found
}

fn auth_headers(auth: &AuthConfig, secret: Option<&str>) -> Vec<(String, String)> {
    match auth.scheme.as_str() {
        "api_key" => vec![(
            auth.header
                .clone()
                .filter(|h| !h.is_empty())
                .unwrap_or_else(|| "X-API-Key".to_string()),
            secret.unwrap_or("").to_string(),
        )],
        "bearer" => vec![(
            "Authorization".to_string(),
            format!("Bearer {}", secret.unwrap_or("")),
        )],
        "basic" => {
            let raw = format!("{}:{}", auth.username.clone().unwrap_or_default(), secret.unwrap_or(""));
            vec![("Authorization".to_string(), format!("Basic {}", b64_std(raw.as_bytes())))]
        }
        _ => Vec::new(),
    }
}

fn scrub_secret(text: &str, secret: Option<&str>) -> String {
    match secret {
        Some(s) if !s.is_empty() => text.replace(s, "***"),
        _ => text.to_string(),
    }
}

/* ------------------------------------------------------------ draft */

fn as_string(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(Value::String(s)) => s.clone(),
        _ => fallback.to_string(),
    }
}

fn parse_param_list(value: Option<&Value>) -> Vec<CustomParam> {
    let Some(arr) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let name = as_string(obj.get("name"), "");
        if name.is_empty() {
            continue;
        }
        out.push(CustomParam {
            name,
            value: as_string(obj.get("value"), ""),
            required: js_truthy(obj.get("required")),
        });
    }
    out
}

fn parse_headers(value: Option<&Value>) -> Vec<(String, String)> {
    let Some(obj) = value.and_then(Value::as_object) else {
        return Vec::new();
    };
    obj.iter()
        .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
        .collect()
}

fn parse_auth(value: Option<&Value>) -> AuthConfig {
    let obj = value.and_then(Value::as_object);
    let scheme = obj
        .and_then(|o| o.get("scheme"))
        .and_then(Value::as_str)
        .filter(|s| AUTH_SCHEMES.contains(s))
        .unwrap_or("none")
        .to_string();
    let header = obj
        .and_then(|o| o.get("header"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let username = obj
        .and_then(|o| o.get("username"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    AuthConfig {
        scheme,
        header,
        username,
    }
}

fn config_from_draft(body: &Map<String, Value>) -> Result<CustomConnectorConfig, String> {
    let name = as_string(body.get("name"), "").trim().to_string();
    if name.is_empty() {
        return Err("Name is required".to_string());
    }
    let base_url = as_string(body.get("baseUrl"), "");
    if base_url.is_empty() {
        return Err("Base URL is required".to_string());
    }
    let parsed = reqwest::Url::parse(&base_url).map_err(|_| "Base URL is not a valid URL".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Base URL must use https".to_string());
    }
    let path = {
        let raw = as_string(body.get("path"), "/");
        if raw.is_empty() {
            "/".to_string()
        } else {
            raw
        }
    };
    let capabilities: Vec<String> = match body.get("capabilities") {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(Value::as_str)
            .filter(|c| ALLOWED_CAPABILITIES.contains(c))
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    };
    if capabilities.is_empty() {
        return Err("Select at least one capability".to_string());
    }
    let params = parse_param_list(body.get("params"));
    let headers = parse_headers(body.get("headers"));
    let auth = parse_auth(body.get("auth"));
    let secret = as_string(body.get("secret"), "");
    let auth_secret_encrypted = if secret.is_empty() {
        None
    } else {
        Some(encrypt_secret(&secret).map_err(|_| "Failed to encrypt secret".to_string())?)
    };
    let config = CustomConnectorConfig {
        id: "draft".to_string(),
        name,
        description: None,
        base_url,
        path,
        capabilities,
        params,
        headers,
        auth,
        auth_secret_encrypted,
        enabled: true,
    };
    let undeclared = find_undeclared_placeholders(&config);
    if !undeclared.is_empty() {
        return Err(format!("Undeclared template variables: {}", undeclared.join(", ")));
    }
    Ok(config)
}

fn config_from_row(row: &sqlx::sqlite::SqliteRow) -> CustomConnectorConfig {
    let caps_raw: String = row.get("capabilities");
    let params_raw: String = row.get("params");
    let headers_raw: String = row.get("headers");
    let capabilities = serde_json::from_str::<Value>(&caps_raw)
        .ok()
        .and_then(|v| v.as_array().cloned())
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .filter(|c| ALLOWED_CAPABILITIES.contains(c))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let params = parse_param_list(serde_json::from_str::<Value>(&params_raw).ok().as_ref());
    let headers = parse_headers(serde_json::from_str::<Value>(&headers_raw).ok().as_ref());
    let auth = AuthConfig {
        scheme: row.get::<String, _>("authScheme"),
        header: row.get::<Option<String>, _>("authHeader"),
        username: row.get::<Option<String>, _>("authUsername"),
    };
    let enabled: i64 = row.get("enabled");
    CustomConnectorConfig {
        id: row.get::<String, _>("id"),
        name: row.get::<String, _>("name"),
        description: row.get::<Option<String>, _>("description"),
        base_url: row.get::<String, _>("baseUrl"),
        path: row.get::<String, _>("path"),
        capabilities,
        params,
        headers,
        auth,
        auth_secret_encrypted: row.get::<Option<String>, _>("secretEncrypted"),
        enabled: enabled != 0,
    }
}

const CONFIG_COLUMNS: &str = "id, name, description, baseUrl, path, capabilities, params, headers, \
    authScheme, authHeader, authUsername, secretEncrypted, enabled";

async fn load_custom_config(pool: &SqlitePool, id: &str) -> Result<Option<CustomConnectorConfig>, sqlx::Error> {
    let sql = format!("SELECT {CONFIG_COLUMNS} FROM DataConnector WHERE id = ?1 LIMIT 1");
    let row = sqlx::query(&sql).bind(id).fetch_optional(pool).await?;
    Ok(row.as_ref().map(config_from_row))
}

async fn load_all_custom_configs(pool: &SqlitePool) -> Result<Vec<CustomConnectorConfig>, sqlx::Error> {
    let sql = format!("SELECT {CONFIG_COLUMNS} FROM DataConnector ORDER BY id ASC");
    let rows = sqlx::query(&sql).fetch_all(pool).await?;
    Ok(rows.iter().map(config_from_row).collect())
}

/* ------------------------------------------------------------ errors */

enum PerformError {
    Config(String),
    Outbound(String),
}

impl PerformError {
    fn message(&self) -> &str {
        match self {
            PerformError::Config(m) | PerformError::Outbound(m) => m,
        }
    }
}

#[derive(Clone, Debug)]
struct TestResult {
    ok: bool,
    state: &'static str,
    http_status: Option<u16>,
    latency_ms: Option<i64>,
    message: String,
    sample: Option<Value>,
}

#[derive(Clone, Debug)]
struct FetchResult {
    ok: bool,
    data: Option<Value>,
    error_code: Option<&'static str>,
    error_message: Option<String>,
    #[allow(dead_code)]
    error_http_status: Option<u16>,
    provenance: &'static str,
    source: String,
    retrieved_at: String,
    http_status: Option<u16>,
    #[allow(dead_code)]
    latency_ms: Option<i64>,
}

fn state_from_status(status: Option<u16>) -> &'static str {
    match status {
        None => "ERROR",
        Some(401) | Some(403) => "AUTH_FAILED",
        Some(429) => "RATE_LIMITED",
        Some(s) if (200..300).contains(&s) => "CONNECTED",
        Some(0) => "UNAVAILABLE",
        _ => "ERROR",
    }
}

struct Performed {
    status: u16,
    text: String,
    latency_ms: i64,
    url: String,
}

fn resolve_secret(config: &CustomConnectorConfig) -> Result<Option<String>, PerformError> {
    match &config.auth_secret_encrypted {
        None => Ok(None),
        Some(payload) if payload.is_empty() => Ok(None),
        Some(payload) => decrypt_secret(payload)
            .map(Some)
            .map_err(PerformError::Config),
    }
}

fn resolve_secret_safe(config: &CustomConnectorConfig) -> Option<String> {
    resolve_secret(config).ok().flatten()
}

async fn perform(
    config: &CustomConnectorConfig,
    values: &HashMap<String, String>,
    timeout_ms: Option<u64>,
) -> Result<Performed, PerformError> {
    let undeclared = find_undeclared_placeholders(config);
    if !undeclared.is_empty() {
        return Err(PerformError::Config(format!(
            "Undeclared template variables: {}",
            undeclared.join(", ")
        )));
    }
    let url = build_request_url(config, values).map_err(PerformError::Config)?;
    let secret = resolve_secret(config)?;
    let secret_ref = secret.as_deref();
    let mut headers = config.headers.clone();
    for (name, value) in auth_headers(&config.auth, secret_ref) {
        if let Some(entry) = headers.iter_mut().find(|(k, _)| k == &name) {
            entry.1 = value;
        } else {
            headers.push((name, value));
        }
    }
    validate_headers(&headers).map_err(PerformError::Config)?;
    let started = Instant::now();
    let timeout = timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).min(MAX_TIMEOUT_MS);
    let header_refs: Vec<(&str, &str)> = headers.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let res = safe_get(&url, timeout, MAX_BYTES, &header_refs)
        .await
        .map_err(PerformError::Outbound)?;
    Ok(Performed {
        status: res.status,
        text: res.text,
        latency_ms: started.elapsed().as_millis() as i64,
        url,
    })
}

fn classify_outbound_code(message: &str) -> &'static str {
    if message == "Response too large" {
        return "too_large";
    }
    if message.contains("timed out") || message.contains("timeout") {
        return "timeout";
    }
    if message.starts_with("Blocked") || message.starts_with("DNS lookup failed") {
        return "blocked";
    }
    "network"
}

/* ------------------------------------------------------------ connectors */

enum ConnectorHandle {
    BuiltinCrypto,
    Custom(CustomConnectorConfig),
}

async fn load_connector(pool: &SqlitePool, raw_id: &str) -> Result<Option<ConnectorHandle>, sqlx::Error> {
    if raw_id == "builtin:crypto" {
        return Ok(Some(ConnectorHandle::BuiltinCrypto));
    }
    let id = raw_id.strip_prefix("custom:").unwrap_or(raw_id);
    Ok(load_custom_config(pool, id)
        .await?
        .map(ConnectorHandle::Custom))
}

async fn resolve_primary(pool: &SqlitePool, capability: &str) -> Result<Option<ConnectorHandle>, sqlx::Error> {
    if capability == "PRICE" {
        // Built-in crypto outranks operator connectors for PRICE.
        return Ok(Some(ConnectorHandle::BuiltinCrypto));
    }
    let mut configs = load_all_custom_configs(pool).await?;
    configs.sort_by(|a, b| a.connector_id().cmp(&b.connector_id()));
    Ok(configs
        .into_iter()
        .find(|c| c.capabilities.iter().any(|cap| cap == capability) && c.is_configured())
        .map(ConnectorHandle::Custom))
}

/* ------------------------------------------------------------ dataset fetch */

pub(crate) struct DatasetFetchOutcome {
    pub ok: bool,
    pub data: Option<Value>,
    pub error_message: Option<String>,
    pub provenance: &'static str,
}

/// Live Binance ticker for the scraper fallback chain (price, changePct,
/// quote volume). Returns `None` when Binance is disabled or the ticker fails.
pub(crate) async fn crypto_quote_for_scraper(
    pool: &SqlitePool,
    symbol: &str,
) -> Option<(f64, f64, Option<f64>)> {
    let res = crypto_run(pool, symbol).await.ok()?;
    if !res.ok {
        return None;
    }
    let data = res.data?;
    let price = data.get("price")?.as_f64()?;
    if !price.is_finite() || price <= 0.0 {
        return None;
    }
    let change_pct = data
        .get("changePct")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .unwrap_or(0.0);
    let volume = data
        .get("volume")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0);
    Some((price, change_pct, volume))
}

fn lse_normalise_symbol_params(params: &mut HashMap<String, String>) {
    let raw = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    if raw.is_empty() {
        return;
    }
    let metals = ["XAU", "XAG", "XPT", "XPD"];
    let commodities = [
        "XAU", "XAG", "WTICO", "BCO", "NATGAS", "XCU", "CORN", "WHEAT", "SOYBN",
        "XPT", "XPD", "COCOA", "COFFEE", "COTTON", "GASOIL", "OJ", "SUGAR5", "SUGAR",
    ];
    let index_aliases = [
        ("^GSPC", "SPX"),
        ("^IXIC", "COMP"),
        ("^NDX", "NDX"),
        ("^DJI", "DJI"),
        ("^VIX", "VIX"),
        ("^RUT", "RUT"),
    ];
    let future_aliases = [
        ("GC=F", "GOLD"),
        ("SI=F", "SILVER"),
        ("CL=F", "CRUDEOIL"),
        ("NG=F", "NATGAS"),
        ("HG=F", "COPPER"),
        ("ZC=F", "CORN"),
        ("ZW=F", "WHEAT"),
        ("ZS=F", "SOYBEANS"),
        ("ZN=F", "US10Y"),
        ("ZB=F", "US30Y"),
        ("ZF=F", "US5Y"),
        ("ZT=F", "US2Y"),
    ];
    let fiats = [
        "USD", "EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "NZD", "SEK", "NOK", "DKK",
        "SGD", "HKD", "ZAR", "MXN", "BRL", "INR", "KRW", "TRY", "PLN", "CZK", "HUF",
        "ILS", "THB", "MYR", "PHP", "IDR", "RUB", "AED", "SAR", "PKR", "BDT", "NGN",
    ];
    let crypto = [
        "BTC", "ETH", "BNB", "SOL", "XRP", "ADA", "DOGE", "AVAX", "DOT", "MATIC", "LTC",
        "LINK", "TRX", "SHIB", "UNI", "ATOM", "XLM", "ETC", "BCH", "FIL",
    ];
    if let Some((_, ticker)) = index_aliases.iter().find(|(src, _)| *src == raw) {
        params.insert("symbol".to_string(), (*ticker).to_string());
        params.insert("market".to_string(), "indices".to_string());
        return;
    }
    if let Some((_, ticker)) = future_aliases.iter().find(|(src, _)| *src == raw) {
        params.insert("symbol".to_string(), (*ticker).to_string());
        params.insert("market".to_string(), "futures".to_string());
        return;
    }
    if let Some(pos) = raw.find('/') {
        let base = &raw[..pos];
        if commodities.contains(&base) {
            params.insert("market".to_string(), "commodities".to_string());
        } else {
            params.insert("market".to_string(), "forex".to_string());
            params.insert("symbol".to_string(), raw.replace('/', "_"));
        }
        return;
    }
    if raw.contains('.') {
        let (stem, suffix) = raw.rsplit_once('.').unwrap();
        let suffixed = format!(".{suffix}");
        let exchange_suffixes = [
            ".L", ".LSE", ".TO", ".V", ".PA", ".AS", ".DE", ".F", ".ETR", ".SW",
            ".MC", ".MI", ".AX", ".HK", ".T", ".KS", ".KQ", ".TW", ".TWO", ".SI",
            ".ST", ".CO", ".OL", ".HE",
        ];
        if !stem.is_empty() && exchange_suffixes.contains(&suffixed.as_str()) {
            params.insert("symbol".to_string(), stem.to_string());
            params.insert(
                "market".to_string(),
                if matches!(suffix, "L" | "LSE") {
                    "uk_stocks".to_string()
                } else if matches!(suffix, "TO" | "V") {
                    "ca_stocks".to_string()
                } else {
                    "eu_stocks".to_string()
                },
            );
            return;
        }
    }
    if let Some(metal) = metals
        .iter()
        .find(|m| raw.starts_with(*m) && raw.len() >= 6)
    {
        let quote = &raw[metal.len()..];
        params.insert("symbol".to_string(), format!("{metal}/{quote}"));
        params.insert("market".to_string(), "commodities".to_string());
        return;
    }
    if let Some(base) = commodities.iter().find(|base| raw.starts_with(**base) && raw.len() > base.len() + 2) {
        let pos = base.len();
        if raw.char_indices().nth(pos).map(|(_, c)| c == '/').unwrap_or(false)
            || raw.as_bytes().get(pos) == Some(&b'/')
        {
            params.insert("market".to_string(), "commodities".to_string());
            return;
        }
    }
    if let Some(pos) = raw.find('-') {
        let base = &raw[..pos];
        if crypto.contains(&base) {
            let quote = raw[pos + 1..].replace("USD", "USDT");
            params.insert("symbol".to_string(), format!("{base}{quote}"));
            params.insert("market".to_string(), "crypto".to_string());
            return;
        }
    }
    if raw.len() == 6 && raw.chars().all(|c| c.is_ascii_alphabetic()) {
        let (base, quote) = raw.split_at(3);
        if crypto.contains(&base) && (quote == "USD" || quote == "USDT") {
            params.insert(
                "symbol".to_string(),
                format!("{base}{}", if quote == "USD" { "USDT" } else { quote }),
            );
            params.insert("market".to_string(), "crypto".to_string());
            return;
        }
        if fiats.contains(&base) && fiats.contains(&quote) {
            params.insert("symbol".to_string(), format!("{base}_{quote}"));
            params.insert("market".to_string(), "forex".to_string());
        }
    }
}

fn apply_connector_defaults(config: &CustomConnectorConfig, params: &mut HashMap<String, String>) {
    let name = config.name.to_lowercase();
    if !params.contains_key("timeframe") {
        if let Some(interval) = params.get("interval").cloned() {
            if !interval.trim().is_empty() {
                params.insert("timeframe".to_string(), interval);
            }
        }
    }
    if name.contains("london strategic edge") {
        lse_normalise_symbol_params(params);
        if params
            .get("market")
            .map(|v| v.trim().is_empty())
            .unwrap_or(true)
        {
            params.insert("market".to_string(), "us_stocks".to_string());
        }
        if !params.contains_key("data") {
            params.insert("data".to_string(), "candles".to_string());
        }
    }
}

/// Fetch the first-declared capability of a stored connector on behalf of the
/// custom-dataset refresh lane (`src/lib/connectors/refresh.ts`).
pub(crate) async fn fetch_for_dataset(
    pool: &SqlitePool,
    connector_id: &str,
    params: &HashMap<String, String>,
) -> Result<DatasetFetchOutcome, String> {
    let handle = load_connector(pool, connector_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Connector not found: {connector_id}"))?;
    let mut params = params.clone();
    let capability = match &handle {
        ConnectorHandle::BuiltinCrypto => "PRICE".to_string(),
        ConnectorHandle::Custom(config) => {
            apply_connector_defaults(config, &mut params);
            config
                .capabilities
                .first()
                .cloned()
                .ok_or_else(|| format!("Connector {} declares no capability", config.name))?
        }
    };
    let result = connector_fetch(pool, &handle, &capability, &params, None).await;
    Ok(DatasetFetchOutcome {
        ok: result.ok,
        data: result.data,
        error_message: result.error_message,
        provenance: result.provenance,
    })
}

/// One canonicalized OHLCV result from an installed connector.
#[allow(dead_code)]
pub(crate) struct OhlcvConnectorOutcome {
    pub ok: bool,
    pub bars: Vec<Value>,
    pub extra_columns: Vec<String>,
    pub source: String,
    pub provenance: String,
    pub retrieved_at: String,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub http_status: Option<u16>,
}

async fn find_named_connector(
    pool: &SqlitePool,
    selector: &str,
) -> Result<Option<ConnectorHandle>, sqlx::Error> {
    let raw = selector.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    let lower = raw.to_lowercase();
    let configs = load_all_custom_configs(pool).await?;
    for config in &configs {
        let id = config.id.to_lowercase();
        let name = config.name.to_lowercase();
        if id == lower
            || name == lower
            || format!("custom:{}", id) == lower
            || format!("custom:{}", name) == lower
        {
            return Ok(Some(ConnectorHandle::Custom(config.clone())));
        }
    }
    let preset_alias = lower == "lse"
        || lower == "lse-data"
        || lower.contains("london strategic edge");
    if preset_alias {
        if let Some(config) = configs
            .iter()
            .find(|c| c.name.to_lowercase().contains("london strategic edge"))
        {
            return Ok(Some(ConnectorHandle::Custom(config.clone())));
        }
    }
    Ok(None)
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    current.push('"');
                    chars.next();
                } else {
                    in_quotes = false;
                }
            } else {
                current.push(ch);
            }
            continue;
        }
        match ch {
            '"' => in_quotes = true,
            ',' => {
                out.push(current.trim().trim_matches('"').to_string());
                current.clear();
            }
            '\r' => {}
            other => current.push(other),
        }
    }
    out.push(current.trim().trim_matches('"').to_string());
    out
}

fn csv_cell_value(cell: &str) -> Value {
    let trimmed = cell.trim().trim_matches('"');
    if trimmed.is_empty() || trimmed == "\\N" || trimmed.eq_ignore_ascii_case("null") {
        return Value::Null;
    }
    if let Ok(n) = trimmed.parse::<f64>() {
        if n.is_finite() {
            return json!(n);
        }
    }
    json!(trimmed)
}

fn parse_ohlcv_csv(text: &str) -> Result<Value, String> {
    let text = text.trim_start_matches('\u{feff}');
    let mut lines = text.lines().filter(|line| !line.trim().is_empty());
    let Some(header_line) = lines.next() else {
        return Err("LSE export returned an empty CSV".to_string());
    };
    let columns: Vec<String> = parse_csv_line(header_line)
        .into_iter()
        .map(|c| c.trim().trim_matches('"').to_string())
        .collect();
    if columns.is_empty() {
        return Err("LSE export CSV header is empty".to_string());
    }
    let mut rows: Vec<Value> = Vec::new();
    for line in lines {
        let cells = parse_csv_line(line);
        if cells.iter().all(|c| c.trim().is_empty()) {
            continue;
        }
        let mut row = Map::new();
        for (i, column) in columns.iter().enumerate() {
            let value = cells
                .get(i)
                .map(|cell| csv_cell_value(cell))
                .unwrap_or(Value::Null);
            row.insert(column.clone(), value);
        }
        rows.push(Value::Object(row));
    }
    Ok(json!({ "columns": columns, "rows": rows }))
}

fn is_lse_config(config: &CustomConnectorConfig) -> bool {
    let haystack = format!("{} {}", config.name.to_lowercase(), config.base_url.to_lowercase());
    haystack.contains("london strategic edge")
        || haystack.contains("londonstrategicedge.com")
}

fn lse_export_config(config: &CustomConnectorConfig) -> CustomConnectorConfig {
    let mut export = config.clone();
    export.path = "/v3/export".to_string();
    export.params = vec![
        CustomParam {
            name: "market".to_string(),
            value: "{{market}}".to_string(),
            required: true,
        },
        CustomParam {
            name: "symbol".to_string(),
            value: "{{symbol}}".to_string(),
            required: true,
        },
        CustomParam {
            name: "timeframe".to_string(),
            value: "{{timeframe}}".to_string(),
            required: true,
        },
        CustomParam {
            name: "data".to_string(),
            value: "candles".to_string(),
            required: false,
        },
        CustomParam {
            name: "from".to_string(),
            value: "{{from}}".to_string(),
            required: true,
        },
        CustomParam {
            name: "to".to_string(),
            value: "{{to}}".to_string(),
            required: true,
        },
        CustomParam {
            name: "format".to_string(),
            value: "csv".to_string(),
            required: false,
        },
        CustomParam {
            name: "adjusted".to_string(),
            value: "1".to_string(),
            required: false,
        },
    ];
    export
}

async fn fetch_lse_export(
    config: &CustomConnectorConfig,
    params: &HashMap<String, String>,
) -> Result<OhlcvConnectorOutcome, String> {
    let export_config = lse_export_config(config);
    let mut values = params.clone();
    let timeframe = values
        .get("timeframe")
        .cloned()
        .unwrap_or_else(|| "15m".to_string());
    let missing_window = values
        .get("from")
        .map(|v| v.trim().is_empty())
        .unwrap_or(true)
        || values
            .get("to")
            .map(|v| v.trim().is_empty())
            .unwrap_or(true);
    if missing_window {
        let now = now_ms();
        let days: i64 = match timeframe.as_str() {
            "1s" | "5s" | "15s" | "30s" | "1m" | "3m" | "5m" | "15m" | "30m" | "1h" | "4h" => 7,
            "1w" => 365 * 3,
            "1mo" => 365 * 10,
            _ => 365,
        };
        let from_day = iso_from_ms(now - days * 24 * 60 * 60 * 1000)
            .chars()
            .take(10)
            .collect::<String>();
        let to_day = iso_from_ms(now).chars().take(10).collect::<String>();
        values
            .entry("from".to_string())
            .or_insert_with(|| from_day.clone());
        values
            .entry("to".to_string())
            .or_insert_with(|| to_day.clone());
    }
    let now_text = iso_from_ms(now_ms());
    let done = match perform(&export_config, &values, None).await {
        Ok(done) => done,
        Err(err) => {
            return Ok(OhlcvConnectorOutcome {
                ok: false,
                bars: Vec::new(),
                extra_columns: Vec::new(),
                source: config.name.clone(),
                provenance: "UNAVAILABLE".to_string(),
                retrieved_at: now_text,
                error_code: Some(
                    match &err {
                        PerformError::Config(_) => "invalid_config",
                        PerformError::Outbound(_) => "network",
                    }
                    .to_string(),
                ),
                error_message: Some(err.message().to_string()),
                http_status: None,
            });
        }
    };
    if !(200..300).contains(&done.status) {
        let body = done.text.trim();
        let parsed_body = serde_json::from_str::<Value>(body).ok();
        let lse_code = parsed_body
            .as_ref()
            .and_then(|v| v.get("code"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let detail = parsed_body
            .as_ref()
            .and_then(|v| {
                let code = v.get("code").and_then(Value::as_str).unwrap_or("");
                let message = v.get("message").and_then(Value::as_str).unwrap_or("");
                if code.is_empty() && message.is_empty() {
                    None
                } else {
                    Some(
                        format!("{code}: {message}")
                            .trim_matches(|c| c == ':' || c == ' ')
                            .to_string(),
                    )
                }
            })
            .unwrap_or_else(|| body.chars().take(200).collect());
        let code = match lse_code.as_str() {
            "key-missing" | "key-unknown" | "account-required" => "auth_failed",
            "history-limit" => "history_limit",
            "plan-required" | "market-not-in-plan" | "level-required" => "plan_required",
            "calls-exhausted" | "rows-exhausted" | "allowance-exhausted"
            | "connections-exhausted" | "exports-busy" => "rate_limited",
            "data-unavailable" | "symbol-unknown" | "pair-unknown" => "no_data",
            "date-bad" | "date-mixed" | "date-order" | "time-bad" | "timeframe-bad"
            | "format-bad" => "invalid_config",
            _ => {
                if done.status == 401 {
                    "auth_failed"
                } else if done.status == 403 {
                    "plan_required"
                } else if done.status == 429 {
                    "rate_limited"
                } else if done.status == 404 {
                    "no_data"
                } else if done.status == 400 {
                    "invalid_config"
                } else {
                    "http_error"
                }
            }
        };
        return Ok(OhlcvConnectorOutcome {
            ok: false,
            bars: Vec::new(),
            extra_columns: Vec::new(),
            source: config.name.clone(),
            provenance: "UNAVAILABLE".to_string(),
            retrieved_at: now_text,
            error_code: Some(code.to_string()),
            error_message: Some(format!("LSE export HTTP {}: {}", done.status, detail)),
            http_status: Some(done.status),
        });
    }
    let payload = match parse_ohlcv_csv(&done.text) {
        Ok(payload) => payload,
        Err(message) => {
            return Ok(OhlcvConnectorOutcome {
                ok: false,
                bars: Vec::new(),
                extra_columns: Vec::new(),
                source: config.name.clone(),
                provenance: "UNAVAILABLE".to_string(),
                retrieved_at: now_text,
                error_code: Some("parse_error".to_string()),
                error_message: Some(message),
                http_status: Some(done.status),
            });
        }
    };
    match normalise_ohlcv(&payload) {
        Ok((bars, extra_columns)) if !bars.is_empty() => Ok(OhlcvConnectorOutcome {
            ok: true,
            bars,
            extra_columns,
            source: config.name.clone(),
            provenance: "LIVE".to_string(),
            retrieved_at: now_text,
            error_code: None,
            error_message: None,
            http_status: Some(done.status),
        }),
        Ok(_) => Ok(OhlcvConnectorOutcome {
            ok: false,
            bars: Vec::new(),
            extra_columns: Vec::new(),
            source: config.name.clone(),
            provenance: "UNAVAILABLE".to_string(),
            retrieved_at: now_text,
            error_code: Some("no_data".to_string()),
            error_message: Some("LSE export returned no OHLCV rows".to_string()),
            http_status: Some(done.status),
        }),
        Err(err) => Ok(OhlcvConnectorOutcome {
            ok: false,
            bars: Vec::new(),
            extra_columns: Vec::new(),
            source: config.name.clone(),
            provenance: "UNAVAILABLE".to_string(),
            retrieved_at: now_text,
            error_code: Some(err.code.to_string()),
            error_message: Some(err.message),
            http_status: Some(done.status),
        }),
    }
}

/// Fetch and normalize OHLCV bars from an installed connector by id/name, or
/// from the primary OHLCV connector when `selector` is None.
pub(crate) async fn fetch_ohlcv_via_connector(
    pool: &SqlitePool,
    selector: Option<&str>,
    mut params: HashMap<String, String>,
    capability: &str,
) -> Result<OhlcvConnectorOutcome, String> {
    let connector = match selector {
        Some(raw) if !raw.trim().is_empty() => find_named_connector(pool, raw)
            .await
            .map_err(|e| e.to_string())?,
        _ => resolve_primary(pool, capability)
            .await
            .map_err(|e| e.to_string())?,
    };
    let Some(connector) = connector else {
        return Ok(OhlcvConnectorOutcome {
            ok: false,
            bars: Vec::new(),
            extra_columns: Vec::new(),
            source: selector.unwrap_or("none").to_string(),
            provenance: "UNAVAILABLE".to_string(),
            retrieved_at: iso_from_ms(now_ms()),
            error_code: Some("not_configured".to_string()),
            error_message: Some(match selector {
                Some(name) => format!("No installed OHLCV connector named \"{name}\""),
                None => "No OHLCV connector is installed".to_string(),
            }),
            http_status: None,
        });
    };
    if let ConnectorHandle::Custom(config) = &connector {
        apply_connector_defaults(config, &mut params);
        if capability == "OHLCV" && is_lse_config(config) {
            return fetch_lse_export(config, &params).await;
        }
    }
    let result = connector_fetch(pool, &connector, capability, &params, None).await;
    if !result.ok {
        return Ok(OhlcvConnectorOutcome {
            ok: false,
            bars: Vec::new(),
            extra_columns: Vec::new(),
            source: result.source,
            provenance: result.provenance.to_string(),
            retrieved_at: result.retrieved_at,
            error_code: result.error_code.map(str::to_string),
            error_message: result.error_message,
            http_status: result.http_status,
        });
    }
    let data = result.data.unwrap_or(Value::Null);
    match normalise_ohlcv(&data) {
        Ok((bars, extra_columns)) => Ok(OhlcvConnectorOutcome {
            ok: true,
            bars,
            extra_columns,
            source: result.source,
            provenance: result.provenance.to_string(),
            retrieved_at: result.retrieved_at,
            error_code: None,
            error_message: None,
            http_status: result.http_status,
        }),
        Err(err) => Ok(OhlcvConnectorOutcome {
            ok: false,
            bars: Vec::new(),
            extra_columns: Vec::new(),
            source: result.source,
            provenance: result.provenance.to_string(),
            retrieved_at: result.retrieved_at,
            error_code: Some(err.code.to_string()),
            error_message: Some(err.message),
            http_status: result.http_status,
        }),
    }
}

fn parse_binance_ticker(symbol: &str, data: &Value) -> FetchResult {
    let price: f64 = data
        .get("lastPrice")
        .map(|v| js_string(Some(v)))
        .unwrap_or_else(|| "0".to_string())
        .parse()
        .unwrap_or(0.0);
    let change_pct: f64 = data
        .get("priceChangePercent")
        .map(|v| js_string(Some(v)))
        .unwrap_or_else(|| "0".to_string())
        .parse()
        .unwrap_or(0.0);
    let volume_quote: f64 = data
        .get("quoteVolume")
        .map(|v| js_string(Some(v)))
        .unwrap_or_else(|| "0".to_string())
        .parse()
        .unwrap_or(0.0);
    let volume_base: f64 = data
        .get("volume")
        .map(|v| js_string(Some(v)))
        .unwrap_or_else(|| "0".to_string())
        .parse()
        .unwrap_or(0.0);
    let now = iso_from_ms(now_ms());
    if !price.is_nan() && price > 0.0 {
        let mut quote = Map::new();
        quote.insert("symbol".into(), json!(symbol));
        quote.insert("price".into(), value_from_f64(price));
        quote.insert("changePct".into(), value_from_f64(if change_pct.is_nan() { 0.0 } else { change_pct }));
        quote.insert("volume".into(), value_from_f64(if volume_quote.is_nan() { 0.0 } else { volume_quote }));
        quote.insert("volumeQuote".into(), value_from_f64(if volume_quote.is_nan() { 0.0 } else { volume_quote }));
        if !volume_base.is_nan() && volume_base > 0.0 {
            quote.insert("volumeBase".into(), value_from_f64(volume_base));
        }
        FetchResult {
            ok: true,
            data: Some(Value::Object(quote)),
            error_code: None,
            error_message: None,
            error_http_status: None,
            provenance: "LIVE",
            source: "crypto".to_string(),
            retrieved_at: now,
            http_status: None,
            latency_ms: None,
        }
    } else {
        FetchResult {
            ok: false,
            data: None,
            error_code: Some("network"),
            error_message: Some("No valid price in ticker".to_string()),
            error_http_status: None,
            provenance: "UNAVAILABLE",
            source: "crypto".to_string(),
            retrieved_at: now,
            http_status: None,
            latency_ms: None,
        }
    }
}

async fn crypto_run(pool: &SqlitePool, symbol: &str) -> Result<FetchResult, String> {
    if !is_data_source_enabled(pool, "binance").await {
        return Err("Binance is disabled in setup".to_string());
    }
    let base = symbol.trim().to_uppercase();
    let pair = if base.ends_with("USDT") {
        base
    } else {
        format!("{base}USDT")
    };
    let url = format!("https://api.binance.com/api/v3/ticker/24hr?symbol={pair}");
    let res = safe_get(&url, 8_000, MAX_BYTES, &[]).await?;
    if !(200..300).contains(&res.status) {
        return Err(format!("HTTP {}", res.status));
    }
    let data: Value = serde_json::from_str(&res.text).map_err(|_| "Ticker parse failed".to_string())?;
    Ok(parse_binance_ticker(symbol, &data))
}

async fn connector_test(
    pool: &SqlitePool,
    connector: &ConnectorHandle,
    params: &HashMap<String, String>,
) -> TestResult {
    match connector {
        ConnectorHandle::BuiltinCrypto => {
            let symbol = params.get("symbol").cloned().unwrap_or_else(|| "BTC".to_string());
            match crypto_run(pool, &symbol).await {
                Ok(result) if result.ok => {
                    let price = result
                        .data
                        .as_ref()
                        .and_then(|d| d.get("price"))
                        .map(|v| js_string(Some(v)))
                        .unwrap_or_default();
                    TestResult {
                        ok: true,
                        state: "CONNECTED",
                        http_status: None,
                        latency_ms: None,
                        message: format!("Connected \u{2014} {price} for {symbol}"),
                        sample: None,
                    }
                }
                Ok(result) => TestResult {
                    ok: false,
                    state: "ERROR",
                    http_status: None,
                    latency_ms: None,
                    message: result
                        .error_message
                        .unwrap_or_else(|| "Crypto connector failed".to_string()),
                    sample: None,
                },
                Err(err) => TestResult {
                    ok: false,
                    state: if err.contains("disabled") { "RATE_LIMITED" } else { "ERROR" },
                    http_status: None,
                    latency_ms: None,
                    message: err,
                    sample: None,
                },
            }
        }
        ConnectorHandle::Custom(config) => match perform(config, params, None).await {
            Ok(done) => {
                let state = state_from_status(Some(done.status));
                if !(200..300).contains(&done.status) {
                    let sample_text: String = done.text.chars().take(2000).collect();
                    return TestResult {
                        ok: false,
                        state,
                        http_status: Some(done.status),
                        latency_ms: Some(done.latency_ms),
                        message: format!("HTTP {} from {}", done.status, redact_url(&done.url)),
                        sample: Some(json!(sample_text)),
                    };
                }
                let bytes = done.text.len();
                let parsed = serde_json::from_str::<Value>(&done.text);
                let (sample, is_json) = match parsed {
                    Ok(value) => (Some(value), true),
                    Err(_) => (Some(json!(done.text)), false),
                };
                TestResult {
                    ok: true,
                    state,
                    http_status: Some(done.status),
                    latency_ms: Some(done.latency_ms),
                    message: if is_json {
                        format!("Connected \u{2014} JSON ({bytes} bytes)")
                    } else {
                        format!("Connected \u{2014} non-JSON ({bytes} bytes)")
                    },
                    sample,
                }
            }
            Err(err) => {
                let secret = resolve_secret_safe(config);
                TestResult {
                    ok: false,
                    state: "ERROR",
                    http_status: None,
                    latency_ms: None,
                    message: scrub_secret(err.message(), secret.as_deref()),
                    sample: None,
                }
            }
        },
    }
}

async fn connector_fetch(
    pool: &SqlitePool,
    connector: &ConnectorHandle,
    capability: &str,
    params: &HashMap<String, String>,
    timeout_ms: Option<u64>,
) -> FetchResult {
    let now = iso_from_ms(now_ms());
    match connector {
        ConnectorHandle::BuiltinCrypto => {
            if capability != "PRICE" {
                return FetchResult {
                    ok: false,
                    data: None,
                    error_code: Some("unsupported_capability"),
                    error_message: Some(format!("crypto provides PRICE, not {capability}")),
                    error_http_status: None,
                    provenance: "UNAVAILABLE",
                    source: "crypto".to_string(),
                    retrieved_at: now,
                    http_status: None,
                    latency_ms: None,
                };
            }
            let Some(symbol) = params.get("symbol") else {
                return FetchResult {
                    ok: false,
                    data: None,
                    error_code: Some("missing_param"),
                    error_message: Some("symbol is required".to_string()),
                    error_http_status: None,
                    provenance: "UNAVAILABLE",
                    source: "crypto".to_string(),
                    retrieved_at: now,
                    http_status: None,
                    latency_ms: None,
                };
            };
            match crypto_run(pool, symbol).await {
                Ok(result) if result.ok => FetchResult {
                    ok: true,
                    data: result.data,
                    error_code: None,
                    error_message: None,
                    error_http_status: None,
                    provenance: "LIVE",
                    source: "crypto".to_string(),
                    retrieved_at: now,
                    http_status: None,
                    latency_ms: None,
                },
                Ok(result) => FetchResult {
                    ok: false,
                    data: None,
                    error_code: Some("network"),
                    error_message: result.error_message,
                    error_http_status: None,
                    provenance: "UNAVAILABLE",
                    source: "crypto".to_string(),
                    retrieved_at: now,
                    http_status: None,
                    latency_ms: None,
                },
                Err(err) => FetchResult {
                    ok: false,
                    data: None,
                    error_code: Some("network"),
                    error_message: Some(err),
                    error_http_status: None,
                    provenance: "UNAVAILABLE",
                    source: "crypto".to_string(),
                    retrieved_at: now,
                    http_status: None,
                    latency_ms: None,
                },
            }
        }
        ConnectorHandle::Custom(config) => {
            if !config.capabilities.iter().any(|c| c == capability) {
                return FetchResult {
                    ok: false,
                    data: None,
                    error_code: Some("unsupported_capability"),
                    error_message: Some(format!("{} does not provide {capability}", config.name)),
                    error_http_status: None,
                    provenance: "UNAVAILABLE",
                    source: config.name.clone(),
                    retrieved_at: now,
                    http_status: None,
                    latency_ms: None,
                };
            }
            match perform(config, params, timeout_ms).await {
                Ok(done) => {
                    if !(200..300).contains(&done.status) {
                        let code = if done.status == 401 || done.status == 403 {
                            "auth_failed"
                        } else {
                            "http_error"
                        };
                        return FetchResult {
                            ok: false,
                            data: None,
                            error_code: Some(code),
                            error_message: Some(format!("HTTP {} from {}", done.status, redact_url(&done.url))),
                            error_http_status: Some(done.status),
                            provenance: "UNAVAILABLE",
                            source: config.name.clone(),
                            retrieved_at: now,
                            http_status: Some(done.status),
                            latency_ms: Some(done.latency_ms),
                        };
                    }
                    match serde_json::from_str::<Value>(&done.text) {
                        Ok(data) => FetchResult {
                            ok: true,
                            data: Some(data),
                            error_code: None,
                            error_message: None,
                            error_http_status: None,
                            provenance: "LIVE",
                            source: config.name.clone(),
                            retrieved_at: now,
                            http_status: Some(done.status),
                            latency_ms: Some(done.latency_ms),
                        },
                        Err(_) => FetchResult {
                            ok: false,
                            data: None,
                            error_code: Some("parse_error"),
                            error_message: Some("Response was not valid JSON".to_string()),
                            error_http_status: None,
                            provenance: "UNAVAILABLE",
                            source: config.name.clone(),
                            retrieved_at: now,
                            http_status: Some(done.status),
                            latency_ms: Some(done.latency_ms),
                        },
                    }
                }
                Err(err) => {
                    let secret = resolve_secret_safe(config);
                    let message = scrub_secret(err.message(), secret.as_deref());
                    let code = match &err {
                        PerformError::Config(_) => "invalid_config",
                        PerformError::Outbound(m) => classify_outbound_code(m),
                    };
                    FetchResult {
                        ok: false,
                        data: None,
                        error_code: Some(code),
                        error_message: Some(message),
                        error_http_status: None,
                        provenance: "UNAVAILABLE",
                        source: config.name.clone(),
                        retrieved_at: now,
                        http_status: None,
                        latency_ms: None,
                    }
                }
            }
        }
    }
}

/* ------------------------------------------------------------ OHLCV */

#[derive(Debug)]
struct OhlcvError {
    code: &'static str,
    message: String,
}

fn to_number_value(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(n)) => n.as_f64().filter(|v| v.is_finite()),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || trimmed == "\\N" {
                return None;
            }
            trimmed.parse::<f64>().ok().filter(|v| v.is_finite())
        }
        _ => None,
    }
}

fn is_bare_date(text: &str) -> bool {
    let b = text.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[0..4].iter().all(|c| c.is_ascii_digit())
        && b[5..7].iter().all(|c| c.is_ascii_digit())
        && b[8..10].iter().all(|c| c.is_ascii_digit())
}

fn has_tz_suffix(text: &str) -> bool {
    if text.ends_with('Z') || text.ends_with('z') {
        return true;
    }
    let b = text.as_bytes();
    if b.len() >= 6 {
        let tail = &text[b.len() - 6..];
        let tb = tail.as_bytes();
        if (tb[0] == b'+' || tb[0] == b'-')
            && tb[1].is_ascii_digit()
            && tb[2].is_ascii_digit()
            && tb[3] == b':'
            && tb[4].is_ascii_digit()
            && tb[5].is_ascii_digit()
        {
            return true;
        }
    }
    if b.len() >= 5 {
        let tail = &text[b.len() - 5..];
        let tb = tail.as_bytes();
        if (tb[0] == b'+' || tb[0] == b'-')
            && tb[1].is_ascii_digit()
            && tb[2].is_ascii_digit()
            && tb[3].is_ascii_digit()
            && tb[4].is_ascii_digit()
        {
            return true;
        }
    }
    false
}

fn to_iso_timestamp(raw: Option<&Value>) -> Option<String> {
    let Some(Value::String(s)) = raw else {
        return None;
    };
    if s.trim().is_empty() {
        return None;
    }
    let text = s.trim();
    if is_bare_date(text) {
        return parse_ms(text).map(|_| text.to_string());
    }
    let with_t = if text.contains('T') {
        text.to_string()
    } else {
        text.replacen(' ', "T", 1)
    };
    let utc = if has_tz_suffix(&with_t) {
        with_t
    } else {
        format!("{with_t}Z")
    };
    parse_ms(&utc).map(iso_from_ms)
}

struct RowsOf {
    rows: Vec<Map<String, Value>>,
    columns: Option<Vec<String>>,
}

fn rows_of(payload: &Value) -> Result<RowsOf, OhlcvError> {
    if let Some(arr) = payload.as_array() {
        let rows = arr.iter().filter_map(|v| v.as_object().cloned()).collect();
        return Ok(RowsOf {
            rows,
            columns: None,
        });
    }
    if let Some(obj) = payload.as_object() {
        let columns: Option<Vec<String>> = obj.get("columns").and_then(Value::as_array).map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        });
        if let Some(raw) = obj.get("rows").and_then(Value::as_array) {
            let first_is_array = raw.first().map(|v| v.is_array()).unwrap_or(false);
            if first_is_array {
                let Some(columns) = columns.clone() else {
                    return Err(OhlcvError {
                        code: "NOT_OHLCV",
                        message: "rows are arrays but no columns were declared".to_string(),
                    });
                };
                let mut rows = Vec::new();
                for entry in raw {
                    let mut row = Map::new();
                    if let Some(cells) = entry.as_array() {
                        for (i, name) in columns.iter().enumerate() {
                            row.insert(
                                name.clone(),
                                cells.get(i).cloned().unwrap_or(Value::Null),
                            );
                        }
                    }
                    rows.push(row);
                }
                return Ok(RowsOf {
                    rows,
                    columns: Some(columns),
                });
            }
            let rows = raw.iter().filter_map(|v| v.as_object().cloned()).collect();
            return Ok(RowsOf { rows, columns });
        }
        if TIMESTAMP_KEYS.iter().any(|k| obj.contains_key(*k)) {
            return Ok(RowsOf {
                rows: vec![obj.clone()],
                columns,
            });
        }
    }
    Ok(RowsOf {
        rows: Vec::new(),
        columns: None,
    })
}

fn normalise_ohlcv(payload: &Value) -> Result<(Vec<Value>, Vec<String>), OhlcvError> {
    let parsed = rows_of(payload)?;
    let rows = parsed.rows;
    let seen: Vec<String> = match &parsed.columns {
        Some(cols) => cols.clone(),
        None => rows
            .first()
            .map(|r| r.keys().cloned().collect())
            .unwrap_or_default(),
    };
    let non_candle: Vec<&str> = NON_CANDLE
        .iter()
        .filter(|c| seen.iter().any(|s| s == *c))
        .copied()
        .collect();
    let missing: Vec<&str> = REQUIRED_OHLCV
        .iter()
        .filter(|c| !seen.iter().any(|s| s == *c))
        .copied()
        .collect();
    if !non_candle.is_empty() || !missing.is_empty() {
        let detail = if !non_candle.is_empty() {
            format!("it looks like a {} feed", non_candle.join("/"))
        } else {
            format!("missing {}", missing.join(", "))
        };
        let columns_text = if seen.is_empty() {
            "none".to_string()
        } else {
            seen.join(", ")
        };
        return Err(OhlcvError {
            code: "NOT_OHLCV",
            message: format!("Payload is not OHLCV: {detail}. Columns: {columns_text}"),
        });
    }
    if rows.is_empty() {
        return Err(OhlcvError {
            code: "EMPTY",
            message: "The response carried no bars".to_string(),
        });
    }
    let timestamp_key = TIMESTAMP_KEYS
        .iter()
        .find(|k| seen.iter().any(|s| s == *k))
        .copied()
        .ok_or_else(|| OhlcvError {
            code: "NOT_OHLCV",
            message: format!(
                "Payload has OHLCV columns but no timestamp ({})",
                TIMESTAMP_KEYS.join("/")
            ),
        })?;
    let mut bars = Vec::new();
    for (index, row) in rows.iter().enumerate() {
        let timestamp = to_iso_timestamp(row.get(timestamp_key));
        let mut numbers = Vec::new();
        let mut complete = true;
        for key in REQUIRED_OHLCV {
            match to_number_value(row.get(key)) {
                Some(n) => numbers.push(n),
                None => {
                    complete = false;
                    break;
                }
            }
        }
        let Some(timestamp) = timestamp.filter(|_| complete) else {
            return Err(OhlcvError {
                code: "BAD_ROW",
                message: format!("Bar {index} is not a complete OHLCV row"),
            });
        };
        bars.push(json!({
            "timestamp": timestamp,
            "open": value_from_f64(numbers[0]),
            "high": value_from_f64(numbers[1]),
            "low": value_from_f64(numbers[2]),
            "close": value_from_f64(numbers[3]),
            "volume": value_from_f64(numbers[4]),
        }));
    }
    let extra_columns: Vec<String> = seen
        .iter()
        .filter(|c| {
            !REQUIRED_OHLCV.iter().any(|r| r == &c.as_str()) && c.as_str() != timestamp_key
        })
        .cloned()
        .collect();
    Ok((bars, extra_columns))
}

/* ------------------------------------------------------------ outbound validation */

fn validate_outbound_url(raw: &str) -> Result<(), (String, &'static str)> {
    let url = reqwest::Url::parse(raw).map_err(|_| ("Invalid URL".to_string(), "invalid_url"))?;
    if url.scheme() != "https" {
        return Err((format!("Blocked protocol: {}", url.scheme()), "blocked_protocol"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err((
            "URLs with embedded credentials are not allowed".to_string(),
            "blocked_credentials",
        ));
    }
    let host = url.host_str().unwrap_or("").trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        if is_blocked_ip(ip) {
            return Err((format!("Blocked address: {host}"), "blocked_host"));
        }
    } else {
        let lower = host.to_lowercase();
        if lower == "localhost" || lower.ends_with(".local") || lower.ends_with(".internal") {
            return Err((format!("Blocked host: {host}"), "blocked_host"));
        }
    }
    Ok(())
}

/* ------------------------------------------------------------ capability route */

fn unavailable_capability(capability: &str, source: &str, message: String) -> FetchResult {
    let _ = capability;
    FetchResult {
        ok: false,
        data: None,
        error_code: Some("unsupported_capability"),
        error_message: Some(message),
        error_http_status: None,
        provenance: "UNAVAILABLE",
        source: source.to_string(),
        retrieved_at: iso_from_ms(now_ms()),
        http_status: None,
        latency_ms: None,
    }
}

fn capability_response_json(capability: &str, result: &FetchResult) -> Value {
    let error = if result.ok {
        Value::Null
    } else {
        let mut err = Map::new();
        err.insert(
            "code".into(),
            json!(result.error_code.unwrap_or("network")),
        );
        err.insert(
            "message".into(),
            json!(result.error_message.clone().unwrap_or_default()),
        );
        if let Some(status) = result.error_http_status {
            err.insert("httpStatus".into(), json!(status));
        }
        Value::Object(err)
    };
    json!({
        "ok": result.ok,
        "capability": capability,
        "data": result.data.clone().unwrap_or(Value::Null),
        "provenance": result.provenance,
        "source": result.source,
        "retrievedAt": result.retrieved_at,
        "error": error,
    })
}

async fn get_data_capability(
    State(state): State<ConnectorRuntimeState>,
    Path(raw): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let capability = raw.to_uppercase();
    if !ALLOWED_CAPABILITIES.contains(&capability.as_str()) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Unknown capability: {raw}") })),
        )
            .into_response();
    }
    let params: HashMap<String, String> = query
        .iter()
        .filter(|(k, _)| k.as_str() != "connector")
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let connector_id = query
        .get("connector")
        .map(String::as_str)
        .filter(|s| !s.is_empty());
    let pool = state.db.pool();
    let result: Result<FetchResult, sqlx::Error> = async {
        if let Some(id) = connector_id {
            match load_connector(pool, id).await? {
                Some(connector) => {
                    Ok(connector_fetch(pool, &connector, &capability, &params, None).await)
                }
                None => Ok(unavailable_capability(
                    &capability,
                    id,
                    format!("Unknown connector: {id}"),
                )),
            }
        } else {
            match resolve_primary(pool, &capability).await? {
                Some(connector) => {
                    Ok(connector_fetch(pool, &connector, &capability, &params, None).await)
                }
                None => Ok(unavailable_capability(
                    &capability,
                    "none",
                    format!("No connector provides {capability}"),
                )),
            }
        }
    }
    .await;
    match result {
        Ok(fetch) => Json(capability_response_json(&capability, &fetch)).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "ok": false,
                "data": null,
                "provenance": "UNAVAILABLE",
                "source": "none",
                "retrievedAt": iso_from_ms(now_ms()),
                "error": { "code": "network", "message": "Capability request failed" },
            })),
        )
            .into_response(),
    }
}

/* ------------------------------------------------------------ routes */

fn test_rate_buckets() -> &'static Mutex<HashMap<String, (usize, Instant)>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, (usize, Instant)>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn check_test_rate_limit() -> Result<(), u64> {
    let now = Instant::now();
    let mut buckets = test_rate_buckets().lock().unwrap_or_else(|e| e.into_inner());
    let entry = buckets.entry("data-sources-test".to_string()).or_insert((0, now));
    if now.duration_since(entry.1) >= TEST_RATE_WINDOW {
        entry.0 = 0;
        entry.1 = now;
    }
    entry.0 += 1;
    if entry.0 > TEST_RATE_LIMIT {
        let remaining = TEST_RATE_WINDOW.saturating_sub(now.duration_since(entry.1)).as_millis() as u64;
        return Err(((remaining + 999) / 1000).max(1));
    }
    Ok(())
}

async fn get_test_not_allowed() -> Response {
    (
        StatusCode::METHOD_NOT_ALLOWED,
        Json(json!({ "error": "Use POST to test a data source" })),
    )
        .into_response()
}

fn parse_params(value: Option<&Value>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(obj) = value.and_then(Value::as_object) {
        for (key, val) in obj {
            out.insert(key.clone(), js_string(Some(val)));
        }
    }
    out
}

async fn post_test_connector(
    State(state): State<ConnectorRuntimeState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    if let Err(retry_after) = check_test_rate_limit() {
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Too many requests — slow down" })),
        )
            .into_response();
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, value);
        }
        return resp;
    }
    let body: Map<String, Value> = match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(map)) => map,
        Ok(_) => Map::new(),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Test failed" })),
            )
                .into_response()
        }
    };
    let connector_id = body
        .get("connectorId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let raw_params = if let Some(v) = body.get("testParams") {
        Some(v)
    } else if connector_id.is_some() {
        body.get("params")
    } else {
        None
    };
    let params = parse_params(raw_params);
    let pool = state.db.pool();

    let connector: ConnectorHandle = if let Some(id) = &connector_id {
        match load_connector(pool, id).await {
            Ok(Some(connector)) => connector,
            Ok(None) => {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({ "error": format!("Unknown connector: {id}") })),
                )
                    .into_response()
            }
            Err(_) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": "Test failed" })),
                )
                    .into_response()
            }
        }
    } else {
        let draft = match config_from_draft(&body) {
            Ok(config) => config,
            Err(message) => {
                return (StatusCode::BAD_REQUEST, Json(json!({ "error": message }))).into_response()
            }
        };
        // Validate the effective request URL before any persisted/runtime work.
        let normalized_path = format!("/{}", draft.path.trim_start_matches('/'));
        let base = reqwest::Url::parse(&draft.base_url).ok();
        let candidate = base
            .and_then(|b| b.join(&normalized_path).ok())
            .map(|u| u.to_string())
            .unwrap_or_else(|| draft.base_url.clone());
        if let Err((reason, code)) = validate_outbound_url(&candidate) {
            return Json(json!({
                "ok": false,
                "state": "ERROR",
                "message": reason,
                "diagnostics": { "code": code },
            }))
            .into_response();
        }
        ConnectorHandle::Custom(draft)
    };

    let result = connector_test(pool, &connector, &params).await;

    if let Some(id) = &connector_id {
        // recordHealth: persist only for saved connectors.
        let now = iso_from_ms(now_ms());
        let latched_success = if result.state == "CONNECTED" {
            Some(now.clone())
        } else {
            None
        };
        let error_text = if result.ok {
            None
        } else {
            Some(result.message.chars().take(300).collect::<String>())
        };
        let _ = sqlx::query(
            r#"UPDATE DataConnector SET
                 healthState = ?1,
                 lastTested = ?2,
                 lastSuccess = COALESCE(?3, lastSuccess),
                 lastError = ?4,
                 lastHttpStatus = ?5,
                 lastLatencyMs = ?6
               WHERE id = ?7"#,
        )
        .bind(result.state)
        .bind(&now)
        .bind(latched_success)
        .bind(error_text)
        .bind(result.http_status.map(|s| s as i64))
        .bind(result.latency_ms)
        .bind(id.strip_prefix("custom:").unwrap_or(id))
        .execute(pool)
        .await;
    }

    let mut out = Map::new();
    out.insert("ok".into(), json!(result.ok));
    out.insert("state".into(), json!(result.state));
    if let Some(status) = result.http_status {
        out.insert("httpStatus".into(), json!(status));
    }
    if let Some(latency) = result.latency_ms {
        out.insert("latencyMs".into(), json!(latency));
    }
    out.insert("message".into(), json!(result.message));
    out.insert("sample".into(), result.sample.unwrap_or(Value::Null));
    Json(Value::Object(out)).into_response()
}

const INTRADAY_TIMEFRAMES: [&str; 12] = [
    "tick", "1s", "5s", "15s", "30s", "1m", "3m", "5m", "15m", "30m", "1h", "4h",
];

fn intraday_window() -> (String, String) {
    let now = now_ms();
    let to = iso_from_ms(now);
    let from = iso_from_ms(now - 7 * 24 * 60 * 60 * 1000);
    let day = |s: &str| s.chars().take(10).collect::<String>();
    (day(&from), day(&to))
}

async fn get_candles(
    State(state): State<ConnectorRuntimeState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let get = |key: &str| query.get(key).map(|s| s.trim().to_string()).unwrap_or_default();
    let symbol = get("symbol");
    let market = {
        let m = get("market");
        if m.is_empty() { "us_stocks".to_string() } else { m }
    };
    let timeframe = {
        let t = get("timeframe");
        if t.is_empty() { "5m".to_string() } else { t }
    };
    let connector_id = {
        let id = get("id");
        if id.is_empty() { None } else { Some(id) }
    };
    let requested_from = get("from");
    let requested_to = get("to");
    let window = if !requested_from.is_empty() || !requested_to.is_empty() {
        (requested_from, requested_to)
    } else if INTRADAY_TIMEFRAMES.contains(&timeframe.as_str()) {
        intraday_window()
    } else {
        (String::new(), String::new())
    };
    if symbol.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "symbol is required" }))).into_response();
    }
    let pool = state.db.pool();
    let connector = match &connector_id {
        Some(id) => match load_connector(pool, id).await {
            Ok(Some(connector)) => connector,
            Ok(None) => {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({
                        "ok": false,
                        "error": format!("Unknown connector: {id}"),
                        "install": "/api/data-sources/presets",
                    })),
                )
                    .into_response()
            }
            Err(_) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "ok": false, "error": { "code": "network", "message": "Candle request failed" } })),
                )
                    .into_response()
            }
        },
        None => match resolve_primary(pool, "OHLCV").await {
            Ok(Some(connector)) => connector,
            Ok(None) => {
                return (
                    StatusCode::CONFLICT,
                    Json(json!({
                        "ok": false,
                        "error": "No OHLCV connector is installed",
                        "install": "/api/data-sources/presets",
                    })),
                )
                    .into_response()
            }
            Err(_) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "ok": false, "error": { "code": "network", "message": "Candle request failed" } })),
                )
                    .into_response()
            }
        },
    };
    let mut params = HashMap::new();
    params.insert("symbol".to_string(), symbol.clone());
    params.insert("market".to_string(), market.clone());
    params.insert("timeframe".to_string(), timeframe.clone());
    if !window.0.is_empty() {
        params.insert("from".to_string(), window.0.clone());
    }
    if !window.1.is_empty() {
        params.insert("to".to_string(), window.1.clone());
    }
    let result = connector_fetch(pool, &connector, "OHLCV", &params, None).await;
    if !result.ok || result.data.is_none() {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "ok": false,
                "source": result.source,
                "provenance": result.provenance,
                "httpStatus": result.http_status,
                "error": match (result.error_code, result.error_message) {
                    (Some(code), Some(message)) => json!({"code": code, "message": message}),
                    (_, message) => json!({"code": "network", "message": message.unwrap_or_else(|| "No data returned".to_string())}),
                },
            })),
        )
            .into_response();
    }
    let data = result.data.unwrap_or(Value::Null);
    match normalise_ohlcv(&data) {
        Ok((bars, extra_columns)) => {
            let mut resp = Json(json!({
                "ok": true,
                "source": result.source,
                "provenance": result.provenance,
                "httpStatus": result.http_status,
                "retrievedAt": result.retrieved_at,
                "market": market,
                "symbol": symbol,
                "timeframe": timeframe,
                "bars": bars,
                "extraColumns": extra_columns,
            }))
            .into_response();
            resp.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            resp
        }
        Err(err) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "ok": false,
                "source": result.source,
                "error": { "code": err.code, "message": err.message },
            })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> CustomConnectorConfig {
        CustomConnectorConfig {
            id: "c1".to_string(),
            name: "Test".to_string(),
            description: None,
            base_url: "https://api.example.com/v1".to_string(),
            path: "/quote/{{symbol}}".to_string(),
            capabilities: vec!["OHLCV".to_string()],
            params: vec![
                CustomParam { name: "symbol".into(), value: "{{symbol}}".into(), required: true },
                CustomParam { name: "apikey".into(), value: "literal-key".into(), required: false },
                CustomParam { name: "limit".into(), value: "{{limit}}".into(), required: false },
            ],
            headers: vec![("X-Test".into(), "1".into())],
            auth: AuthConfig { scheme: "api_key".into(), header: Some("X-API-Key".into()), username: None },
            auth_secret_encrypted: None,
            enabled: true,
        }
    }

    #[test]
    fn builds_urls_with_prefix_placeholders_and_literal_params() {
        let mut values = HashMap::new();
        values.insert("symbol".to_string(), "BRK B/1".to_string());
        values.insert("limit".to_string(), "10".to_string());
        let url = build_request_url(&config(), &values).unwrap();
        assert_eq!(
            url,
            "https://api.example.com/v1/quote/BRK%20B%2F1?symbol=BRK+B%2F1&apikey=literal-key&limit=10"
        );
        let mut missing = HashMap::new();
        assert_eq!(
            build_request_url(&config(), &missing).unwrap_err(),
            "Missing required parameter: symbol"
        );
        values.remove("limit");
        missing.insert("symbol".to_string(), "AAPL".to_string());
        let url = build_request_url(&config(), &missing).unwrap();
        assert_eq!(
            url,
            "https://api.example.com/v1/quote/AAPL?symbol=AAPL&apikey=literal-key"
        );

        let mut with_query = config();
        with_query.base_url = "https://api.example.com/v1?key=abc".to_string();
        let url = build_request_url(&with_query, &missing).unwrap();
        assert_eq!(
            url,
            "https://api.example.com/v1/quote/AAPL?key=abc&symbol=AAPL&apikey=literal-key"
        );
    }

    #[test]
    fn finds_undeclared_template_variables() {
        let mut cfg = config();
        cfg.path = "/quote/{{symbol}}/{{extra}}".to_string();
        assert_eq!(find_undeclared_placeholders(&cfg), vec!["extra".to_string()]);
        cfg.params.push(CustomParam { name: "extra".into(), value: "{{extra}}".into(), required: false });
        assert!(find_undeclared_placeholders(&cfg).is_empty());
    }

    #[test]
    fn validates_drafts_like_draft_ts() {
        let body = |v: Value| v.as_object().cloned().unwrap();
        assert_eq!(
            config_from_draft(&body(json!({}))).err().unwrap(),
            "Name is required"
        );
        assert_eq!(
            config_from_draft(&body(json!({"name":"x"}))).err().unwrap(),
            "Base URL is required"
        );
        assert_eq!(
            config_from_draft(&body(json!({"name":"x","baseUrl":"not a url"}))).err().unwrap(),
            "Base URL is not a valid URL"
        );
        assert_eq!(
            config_from_draft(&body(json!({"name":"x","baseUrl":"ftp://a"}))).err().unwrap(),
            "Base URL must use https"
        );
        assert_eq!(
            config_from_draft(&body(json!({"name":"x","baseUrl":"http://a.test"}))).err().unwrap(),
            "Base URL must use https"
        );
        assert_eq!(
            config_from_draft(&body(json!({"name":"x","baseUrl":"https://a.test"}))).err().unwrap(),
            "Select at least one capability"
        );
        assert_eq!(
            config_from_draft(&body(json!({
                "name": " x ", "baseUrl": "https://a.test", "capabilities": ["OHLCV"],
                "path": "/q/{{other}}", "params": [{"name": "symbol", "value": "{{symbol}}", "required": true}],
                "auth": {"scheme": "bearer"}, "secret": "abc"
            })))
            .err()
            .unwrap(),
            "Undeclared template variables: other"
        );
        let cfg = config_from_draft(&body(json!({
            "name": " x ", "baseUrl": "https://a.test", "capabilities": ["OHLCV", "BOGUS"],
            "path": "", "auth": {"scheme": "bearer", "header": ""}, "secret": "abc"
        })))
        .unwrap();
        assert_eq!(cfg.name, "x");
        assert_eq!(cfg.path, "/");
        assert_eq!(cfg.capabilities, vec!["OHLCV".to_string()]);
        assert_eq!(cfg.auth.scheme, "bearer");
        assert!(cfg.auth.header.is_none());
        assert!(cfg.auth_secret_encrypted.unwrap().starts_with("v1."));
    }

    #[test]
    fn normalises_ohlcv_and_refuses_non_candles() {
        let lse = json!({
            "columns": ["time", "open", "high", "low", "close", "volume", "trades"],
            "rows": [
                ["2026-10-22 23:10:00", "1", "2", "0.5", "1.5", "100", "7"],
                ["2026-10-01", 2, 3, 1, 2.5, 200, 8]
            ]
        });
        let (bars, extra) = normalise_ohlcv(&lse).unwrap();
        assert_eq!(bars.len(), 2);
        assert_eq!(bars[0]["timestamp"], "2026-10-22T23:10:00.000Z");
        assert_eq!(bars[0]["open"], 1);
        assert_eq!(bars[0]["close"], 1.5);
        assert_eq!(bars[1]["timestamp"], "2026-10-01");
        assert_eq!(extra, vec!["trades".to_string()]);

        let tick = json!({"rows": [{"time": "2026-10-22", "bid_price": 1, "ask_price": 2}]});
        let err = normalise_ohlcv(&tick).err().unwrap();
        assert_eq!(err.code, "NOT_OHLCV");
        assert!(err.message.contains("bid_price/ask_price"));
        assert!(err.message.contains("Columns: ask_price, bid_price, time"));

        let empty = json!([]);
        // rows=[] and no columns => seen empty => missing OHLCV reported first.
        assert_eq!(normalise_ohlcv(&empty).err().unwrap().code, "NOT_OHLCV");
        let declared_empty = json!({"columns": ["time","open","high","low","close","volume"], "rows": []});
        assert_eq!(normalise_ohlcv(&declared_empty).err().unwrap().code, "EMPTY");
        let bad = json!([{"time":"2026-10-22","open":1,"high":2,"low":1,"close":2}]);
        assert_eq!(normalise_ohlcv(&bad).err().unwrap().code, "NOT_OHLCV");
        let bad2 = json!([{"time":"2026-10-22","open":1,"high":2,"low":1,"close":"x","volume":5}]);
        assert_eq!(normalise_ohlcv(&bad2).err().unwrap().code, "BAD_ROW");
    }

    #[tokio::test]
    async fn routes_validate_inputs_without_network() {
        let path = std::env::temp_dir().join(format!(
            "be-connector-runtime-test-{}-{}.db",
            std::process::id(),
            now_ms()
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            r#"CREATE TABLE DataConnector (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, baseUrl TEXT NOT NULL,
                path TEXT NOT NULL, capabilities TEXT NOT NULL, params TEXT DEFAULT '[]',
                headers TEXT DEFAULT '{}', authScheme TEXT DEFAULT 'none', authHeader TEXT,
                authUsername TEXT, secretEncrypted TEXT, enabled INTEGER DEFAULT 1,
                healthState TEXT DEFAULT 'UNAVAILABLE', lastTested TEXT, lastSuccess TEXT,
                lastError TEXT, lastHttpStatus INTEGER, lastLatencyMs INTEGER,
                createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        let state = ConnectorRuntimeState { db: db.clone() };
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3000"));

        // GET test route is a 405.
        let resp = get_test_not_allowed().await;
        assert_eq!(resp.status(), StatusCode::METHOD_NOT_ALLOWED);

        // Unknown saved connector -> 404.
        let resp = post_test_connector(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"connectorId": "missing"}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        // Draft validation error -> 400.
        let resp = post_test_connector(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["error"], "Name is required");

        // Draft pointing at a blocked host fails before any outbound request.
        let resp = post_test_connector(
            State(state.clone()),
            headers.clone(),
            Bytes::from(
                json!({
                    "name": "bad", "baseUrl": "https://localhost", "path": "/x",
                    "capabilities": ["OHLCV"]
                })
                .to_string(),
            ),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["ok"], false);
        assert_eq!(json["diagnostics"]["code"], "blocked_host");

        // Candles: missing symbol -> 400; no OHLCV connector -> 409.
        let resp = get_candles(State(state.clone()), Query(HashMap::new())).await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let mut q = HashMap::new();
        q.insert("symbol".to_string(), "AAPL".to_string());
        let resp = get_candles(State(state), Query(q)).await;
        assert_eq!(resp.status(), StatusCode::CONFLICT);

        // Capability front door: unknown 400, unknown connector / missing
        // primary return honest UNAVAILABLE envelopes without network.
        let resp = get_data_capability(
            State(state_from_db(db.clone())),
            Path("bogus".to_string()),
            Query(HashMap::new()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["error"], "Unknown capability: bogus");

        let mut q = HashMap::new();
        q.insert("connector".to_string(), "missing".to_string());
        let resp = get_data_capability(
            State(state_from_db(db.clone())),
            Path("price".to_string()),
            Query(q),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["ok"], false);
        assert_eq!(json["capability"], "PRICE");
        assert_eq!(json["source"], "missing");
        assert_eq!(json["provenance"], "UNAVAILABLE");
        assert_eq!(json["error"]["code"], "unsupported_capability");
        assert_eq!(json["error"]["message"], "Unknown connector: missing");

        let resp = get_data_capability(
            State(state_from_db(db.clone())),
            Path("ohlcv".to_string()),
            Query(HashMap::new()),
        )
        .await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["ok"], false);
        assert_eq!(json["source"], "none");
        assert_eq!(json["error"]["message"], "No connector provides OHLCV");

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }

    fn state_from_db(db: JddsDb) -> ConnectorRuntimeState {
        ConnectorRuntimeState { db }
    }
}
