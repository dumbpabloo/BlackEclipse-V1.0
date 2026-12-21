//! Native connector routes:
//! - `GET /api/data-sources/presets` — reviewed preset catalog + derived status
//! - `GET/POST/PATCH/DELETE /api/data-sources` — operator-configured connectors
//!
//! Mirrors `src/app/api/data-sources/route.ts`, `src/lib/connectors/store.ts`
//! (connector half) and `presets.ts`. Secrets are encrypted with the shared
//! AES-256-GCM `connector_secrets` format and never returned; responses only
//! expose `hasSecret`.

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{QueryBuilder, Row, Sqlite, SqlitePool};

use crate::connector_secrets::encrypt_secret;
use crate::guard;
use crate::journal::iso_z;
use crate::journal_trades::{iso_from_ms, new_id, now_ms};

const CAPABILITIES: [&str; 7] = [
    "PRICE",
    "OHLCV",
    "QUOTE",
    "FUNDAMENTALS",
    "NEWS",
    "MACRO",
    "CUSTOM_DATASET",
];

const CONNECTOR_COLUMNS: &str = "id, name, description, baseUrl, path, capabilities, params, headers, \
    authScheme, authHeader, authUsername, secretEncrypted, enabled, healthState, lastTested, \
    lastSuccess, lastError, lastHttpStatus, lastLatencyMs";

#[derive(Clone)]
struct ConnectorsState {
    db: JddsDb,
}

pub fn build_connectors_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/data-sources/presets", get(list_presets))
        .route(
            "/api/data-sources",
            get(list_connectors)
                .post(create_connector_route)
                .patch(update_connector_route)
                .delete(delete_connector_route),
        )
        .route("/api/data-sources/install", post(install_preset_route))
        .with_state(ConnectorsState { db })
}

fn public_preset() -> Value {
    json!({
        "id": "lse-data",
        "name": "London Strategic Edge Data",
        "description": "LSE Data 3.0 OHLCV candles (14 resolutions) and catalogue lookups over HTTPS.",
        "baseUrl": "https://download.londonstrategicedge.com",
        "path": "/v3/preview",
        "capabilities": ["OHLCV", "CUSTOM_DATASET"],
        "auth": {"scheme": "api_key", "header": "X-API-Key"},
        "docsUrl": "https://github.com/londonstrategicedge/lse-data/blob/main/docs/api.md",
        "notes": [
            "60 calls/minute on the free plan, one download at a time.",
            "Serves previews (newest 10 rows) and catalogue lookups — not a chart/backtest history feed.",
            "Daily bars preview without dates; intraday previews ask for a recent date window automatically.",
            "Bulk history is the databank export (Parquet/CSV); live data is the WebSocket feed (wss://data-ws.londonstrategicedge.com).",
            "Free key is personal-use only; company/fund use requires an LSE licence."
        ],
        "requiresSecret": true,
    })
}

async fn list_presets(State(state): State<ConnectorsState>) -> Response {
    let rows = match sqlx::query(
        "SELECT id, name, enabled FROM DataConnector ORDER BY createdAt DESC",
    )
    .fetch_all(state.db.pool())
    .await
    {
        Ok(rows) => rows,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to load connector presets"})),
            )
                .into_response();
        }
    };
    let mut preset = public_preset();
    let matching = rows
        .iter()
        .find(|row| row.get::<String, _>("name") == "London Strategic Edge Data");
    let installed = matching.is_some();
    let connector_id = matching.map(|row| row.get::<String, _>("id"));
    let enabled = matching
        .map(|row| row.get::<i64, _>("enabled") != 0)
        .unwrap_or(false);
    if let Some(obj) = preset.as_object_mut() {
        obj.insert("installed".into(), json!(installed));
        obj.insert("connectorId".into(), json!(connector_id));
        obj.insert("enabled".into(), json!(enabled));
    }
    Json(json!({ "presets": [preset] })).into_response()
}

/* ------------------------------------------------------------ connectors */

fn parse_json_or(raw: &str, fallback: Value) -> Value {
    serde_json::from_str(raw).unwrap_or(fallback)
}

fn opt_iso(raw: Option<String>) -> Value {
    match raw {
        Some(s) if !s.is_empty() => json!(iso_z(&s)),
        _ => Value::Null,
    }
}

fn to_public_connector(row: &sqlx::sqlite::SqliteRow) -> Value {
    let capabilities_raw: String = row.get("capabilities");
    let params_raw: String = row.get("params");
    let headers_raw: String = row.get("headers");
    let secret: Option<String> = row.get("secretEncrypted");
    let has_secret = secret.map(|s| !s.is_empty()).unwrap_or(false);
    let enabled: i64 = row.get("enabled");
    let last_tested: Option<String> = row.get("lastTested");
    let last_success: Option<String> = row.get("lastSuccess");
    let last_error: Option<String> = row.get("lastError");
    let last_http: Option<i64> = row.get("lastHttpStatus");
    let last_latency: Option<i64> = row.get("lastLatencyMs");
    json!({
        "id": row.get::<String, _>("id"),
        "name": row.get::<String, _>("name"),
        "description": row.get::<Option<String>, _>("description"),
        "baseUrl": row.get::<String, _>("baseUrl"),
        "path": row.get::<String, _>("path"),
        "capabilities": parse_json_or(&capabilities_raw, json!([])),
        "params": parse_json_or(&params_raw, json!([])),
        "headers": parse_json_or(&headers_raw, json!({})),
        "auth": {
            "scheme": row.get::<String, _>("authScheme"),
            "header": row.get::<Option<String>, _>("authHeader"),
            "username": row.get::<Option<String>, _>("authUsername"),
        },
        "hasSecret": has_secret,
        "enabled": enabled != 0,
        "health": {
            "state": row.get::<String, _>("healthState"),
            "lastTested": opt_iso(last_tested),
            "lastSuccess": opt_iso(last_success),
            "lastError": last_error,
            "httpStatus": last_http,
            "latencyMs": last_latency,
        },
    })
}

async fn list_connectors(State(state): State<ConnectorsState>) -> Response {
    let sql = format!("SELECT {CONNECTOR_COLUMNS} FROM DataConnector ORDER BY createdAt DESC");
    match sqlx::query(&sql).fetch_all(state.db.pool()).await {
        Ok(rows) => {
            let connectors: Vec<Value> = rows.iter().map(to_public_connector).collect();
            Json(json!({ "connectors": connectors })).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to load data sources" })),
        )
            .into_response(),
    }
}

struct CreateConnectorInput {
    name: String,
    description: Option<String>,
    base_url: String,
    path: String,
    capabilities: Vec<String>,
    params: Value,
    headers: Value,
    auth_scheme: String,
    auth_header: Option<String>,
    auth_username: Option<String>,
    secret_encrypted: Option<String>,
    enabled: bool,
}

fn validate_create(body: &Map<String, Value>) -> Result<CreateConnectorInput, String> {
    let name = match body.get("name") {
        Some(Value::String(s)) if !s.trim().is_empty() => s.trim().to_string(),
        _ => return Err("Name is required".to_string()),
    };
    let base_url = match body.get("baseUrl") {
        Some(Value::String(s)) => s.clone(),
        _ => return Err("Base URL is required".to_string()),
    };
    let parsed = reqwest::Url::parse(&base_url).map_err(|_| "Base URL is not a valid URL".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Base URL must use https".to_string());
    }
    let capabilities: Vec<String> = match body.get("capabilities") {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(Value::as_str)
            .filter(|c| CAPABILITIES.contains(c))
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    };
    if capabilities.is_empty() {
        return Err("At least one capability is required".to_string());
    }
    let auth_shape = body
        .get("auth")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let auth_scheme = match auth_shape.get("scheme").and_then(Value::as_str) {
        Some(s) if ["none", "api_key", "bearer", "basic"].contains(&s) => s.to_string(),
        _ => "none".to_string(),
    };
    let auth_header = auth_shape
        .get("header")
        .and_then(Value::as_str)
        .map(str::to_string);
    let auth_username = auth_shape
        .get("username")
        .and_then(Value::as_str)
        .map(str::to_string);
    let headers = match body.get("headers") {
        Some(Value::Object(map)) => Value::Object(map.clone()),
        _ => json!({}),
    };
    let params = match body.get("params") {
        Some(Value::Array(arr)) => Value::Array(arr.clone()),
        _ => json!([]),
    };
    let secret_encrypted = match body.get("secret") {
        Some(Value::String(s)) if !s.is_empty() => Some(encrypt_secret(s).map_err(|_| "Failed to encrypt secret".to_string())?),
        _ => None,
    };
    let description = body
        .get("description")
        .and_then(Value::as_str)
        .map(str::to_string);
    let path = match body.get("path") {
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        _ => "/".to_string(),
    };
    let enabled = match body.get("enabled") {
        Some(Value::Bool(b)) => *b,
        _ => true,
    };
    Ok(CreateConnectorInput {
        name,
        description,
        base_url,
        path,
        capabilities,
        params,
        headers,
        auth_scheme,
        auth_header,
        auth_username,
        secret_encrypted,
        enabled,
    })
}

async fn fetch_connector(pool: &SqlitePool, id: &str) -> Result<Option<Value>, sqlx::Error> {
    let sql = format!("SELECT {CONNECTOR_COLUMNS} FROM DataConnector WHERE id = ?1 LIMIT 1");
    let row = sqlx::query(&sql).bind(id).fetch_optional(pool).await?;
    Ok(row.as_ref().map(to_public_connector))
}

async fn insert_connector(pool: &SqlitePool, input: &CreateConnectorInput) -> Result<String, sqlx::Error> {
    let id = new_id("conn");
    let now = iso_from_ms(now_ms());
    sqlx::query(
        r#"INSERT INTO DataConnector
           (id, name, description, baseUrl, path, capabilities, params, headers,
            authScheme, authHeader, authUsername, secretEncrypted, enabled,
            healthState, lastTested, lastSuccess, lastError, lastHttpStatus, lastLatencyMs,
            createdAt, updatedAt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                   'UNAVAILABLE', NULL, NULL, NULL, NULL, NULL, ?14, ?14)"#,
    )
    .bind(&id)
    .bind(&input.name)
    .bind(&input.description)
    .bind(&input.base_url)
    .bind(&input.path)
    .bind(serde_json::to_string(&input.capabilities).unwrap_or_else(|_| "[]".to_string()))
    .bind(input.params.to_string())
    .bind(input.headers.to_string())
    .bind(&input.auth_scheme)
    .bind(&input.auth_header)
    .bind(&input.auth_username)
    .bind(&input.secret_encrypted)
    .bind(if input.enabled { 1_i64 } else { 0_i64 })
    .bind(&now)
    .execute(pool)
    .await?;
    Ok(id)
}

#[derive(Default)]
struct ConnectorUpdate {
    name: Option<String>,
    description: Option<String>,
    base_url: Option<String>,
    path: Option<String>,
    capabilities: Option<Vec<String>>,
    params: Option<Value>,
    headers: Option<Value>,
    auth: Option<(String, Option<String>, Option<String>)>,
    secret: Option<Option<String>>,
    enabled: Option<bool>,
}

async fn apply_connector_update(
    pool: &SqlitePool,
    id: &str,
    patch: &ConnectorUpdate,
) -> Result<(), sqlx::Error> {
    let now = iso_from_ms(now_ms());
    let mut qb = QueryBuilder::<Sqlite>::new("UPDATE DataConnector SET updatedAt = ");
    qb.push_bind(now);
    if let Some(value) = &patch.name {
        qb.push(", name = ");
        qb.push_bind(value.clone());
    }
    if let Some(value) = &patch.description {
        qb.push(", description = ");
        qb.push_bind(value.clone());
    }
    if let Some(value) = &patch.base_url {
        qb.push(", baseUrl = ");
        qb.push_bind(value.clone());
    }
    if let Some(value) = &patch.path {
        qb.push(", path = ");
        qb.push_bind(value.clone());
    }
    if let Some(value) = &patch.capabilities {
        qb.push(", capabilities = ");
        qb.push_bind(serde_json::to_string(value).unwrap_or_else(|_| "[]".to_string()));
    }
    if let Some(value) = &patch.params {
        qb.push(", params = ");
        qb.push_bind(value.to_string());
    }
    if let Some(value) = &patch.headers {
        qb.push(", headers = ");
        qb.push_bind(value.to_string());
    }
    if let Some((scheme, header, username)) = &patch.auth {
        qb.push(", authScheme = ");
        qb.push_bind(scheme.clone());
        qb.push(", authHeader = ");
        qb.push_bind(header.clone());
        qb.push(", authUsername = ");
        qb.push_bind(username.clone());
    }
    if let Some(value) = &patch.secret {
        qb.push(", secretEncrypted = ");
        qb.push_bind(value.clone());
    }
    if let Some(value) = patch.enabled {
        qb.push(", enabled = ");
        qb.push_bind(if value { 1_i64 } else { 0_i64 });
    }
    qb.push(" WHERE id = ");
    qb.push_bind(id.to_string());
    qb.build().execute(pool).await?;
    Ok(())
}

async fn create_connector_route(
    State(state): State<ConnectorsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body: Map<String, Value> = match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(map)) => map,
        Ok(_) => Map::new(),
        Err(_) => Map::new(),
    };
    let input = match validate_create(&body) {
        Ok(input) => input,
        Err(message) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": message }))).into_response()
        }
    };
    let id = match insert_connector(state.db.pool(), &input).await {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Failed to create data source" })),
            )
                .into_response()
        }
    };
    match fetch_connector(state.db.pool(), &id).await {
        Ok(Some(connector)) => (
            StatusCode::CREATED,
            Json(json!({ "connector": connector })),
        )
            .into_response(),
        _ => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to create data source" })),
        )
            .into_response(),
    }
}

fn is_capability_array(value: &Value) -> Option<Vec<String>> {
    value.as_array().map(|arr| {
        arr.iter()
            .filter_map(Value::as_str)
            .filter(|c| CAPABILITIES.contains(c))
            .map(str::to_string)
            .collect()
    })
}

async fn update_connector_route(
    State(state): State<ConnectorsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body: Map<String, Value> = match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(map)) => map,
        Ok(_) => Map::new(),
        Err(_) => Map::new(),
    };
    let id = match body.get("id").and_then(Value::as_str) {
        Some(id) if !id.is_empty() => id.to_string(),
        _ => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "id is required" }))).into_response()
        }
    };
    let name = body.get("name").and_then(Value::as_str).map(str::to_string);
    let description = body
        .get("description")
        .and_then(Value::as_str)
        .map(str::to_string);
    let base_url = body.get("baseUrl").and_then(Value::as_str).map(str::to_string);
    let path = body.get("path").and_then(Value::as_str).map(str::to_string);
    let capabilities = body.get("capabilities").and_then(is_capability_array);
    let params = body
        .get("params")
        .filter(|v| v.is_array())
        .cloned();
    let headers_patch = body
        .get("headers")
        .filter(|v| v.is_object() || v.is_array())
        .cloned();
    let auth_patch = body.get("auth").and_then(Value::as_object).map(|auth| {
        let scheme = match auth.get("scheme").and_then(Value::as_str) {
            Some(s) if ["none", "api_key", "bearer", "basic"].contains(&s) => s.to_string(),
            _ => "none".to_string(),
        };
        let header = auth.get("header").and_then(Value::as_str).map(str::to_string);
        let username = auth.get("username").and_then(Value::as_str).map(str::to_string);
        (scheme, header, username)
    });
    let secret_patch: Option<Option<String>> = match body.get("secret") {
        Some(Value::String(s)) => {
            if s.is_empty() {
                Some(None)
            } else {
                match encrypt_secret(s) {
                    Ok(cipher) => Some(Some(cipher)),
                    Err(_) => {
                        return (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({ "error": "Failed to update data source" })),
                        )
                            .into_response()
                    }
                }
            }
        }
        _ => None,
    };
    let enabled = body.get("enabled").and_then(Value::as_bool);
    let patch = ConnectorUpdate {
        name,
        description,
        base_url,
        path,
        capabilities,
        params,
        headers: headers_patch,
        auth: auth_patch,
        secret: secret_patch,
        enabled,
    };
    if apply_connector_update(state.db.pool(), &id, &patch).await.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to update data source" })),
        )
            .into_response();
    }
    match fetch_connector(state.db.pool(), &id).await {
        Ok(Some(connector)) => Json(json!({ "connector": connector })).into_response(),
        _ => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to update data source" })),
        )
            .into_response(),
    }
}

async fn delete_connector_route(
    State(state): State<ConnectorsState>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let id = match query.get("id").filter(|s| !s.is_empty()) {
        Some(id) => id.clone(),
        None => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "id is required" }))).into_response()
        }
    };
    match sqlx::query("DELETE FROM DataConnector WHERE id = ?1")
        .bind(&id)
        .execute(state.db.pool())
        .await
    {
        Ok(result) if result.rows_affected() > 0 => Json(json!({ "ok": true })).into_response(),
        _ => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to delete data source" })),
        )
            .into_response(),
    }
}

const LSE_PRESET_ID: &str = "lse-data";
const LSE_PRESET_NAME: &str = "London Strategic Edge Data";
const LSE_PRESET_DESCRIPTION: &str =
    "LSE Data 3.0 OHLCV candles (14 resolutions) and catalogue lookups over HTTPS.";
const LSE_PRESET_BASE_URL: &str = "https://download.londonstrategicedge.com";
const LSE_PRESET_PATH: &str = "/v3/preview";
const MAX_INSTALL_SECRET_LENGTH: usize = 512;

fn lse_preset_params() -> Value {
    json!([
        {"name": "market", "value": "{{market}}", "required": false},
        {"name": "symbol", "value": "{{symbol}}", "required": true},
        {"name": "timeframe", "value": "{{timeframe}}", "required": false},
        {"name": "data", "value": "candles"},
        {"name": "from", "value": "{{from}}", "required": false},
        {"name": "to", "value": "{{to}}", "required": false}
    ])
}

fn public_lse_preset() -> Value {
    json!({
        "id": LSE_PRESET_ID,
        "name": LSE_PRESET_NAME,
        "description": LSE_PRESET_DESCRIPTION,
        "baseUrl": LSE_PRESET_BASE_URL,
        "path": LSE_PRESET_PATH,
        "capabilities": ["OHLCV", "CUSTOM_DATASET"],
        "auth": {"scheme": "api_key", "header": "X-API-Key"},
        "docsUrl": "https://github.com/londonstrategicedge/lse-data/blob/main/docs/api.md",
        "notes": [
            "60 calls/minute on the free plan, one download at a time.",
            "Serves previews (newest 10 rows) and catalogue lookups — not a chart/backtest history feed.",
            "Daily bars preview without dates; intraday previews ask for a recent date window automatically.",
            "Bulk history is the databank export (Parquet/CSV); live data is the WebSocket feed (wss://data-ws.londonstrategicedge.com).",
            "Free key is personal-use only; company/fund use requires an LSE licence."
        ],
        "requiresSecret": true,
    })
}

async fn install_preset_route(
    State(state): State<ConnectorsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let parsed: Value = match serde_json::from_slice(&bytes) {
        Ok(value) => value,
        Err(_) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Body must be JSON" }))).into_response()
        }
    };
    let Some(body) = parsed.as_object() else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to install data source" })),
        )
            .into_response();
    };
    let preset_id = match body.get("presetId").and_then(Value::as_str) {
        Some(s) if !s.trim().is_empty() => s.trim().to_string(),
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "presetId is required" })),
            )
                .into_response()
        }
    };
    if let Some(secret) = body.get("secret").filter(|v| !v.is_null()) {
        if !secret.is_string() {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "secret must be a string" })),
            )
                .into_response();
        }
    }
    let secret_raw: Option<String> = body.get("secret").and_then(Value::as_str).map(str::to_string);
    if let Some(secret) = secret_raw.as_deref() {
        if !secret.is_empty() && secret.len() > MAX_INSTALL_SECRET_LENGTH {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "secret is too long" })),
            )
                .into_response();
        }
    }
    let enabled_opt: Option<bool> = match body.get("enabled") {
        None => None,
        Some(Value::Bool(b)) => Some(*b),
        Some(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "enabled must be a boolean" })),
            )
                .into_response()
        }
    };
    if preset_id != LSE_PRESET_ID {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({
                "error": format!("no connector preset named {}", serde_json::to_string(&preset_id).unwrap_or_else(|_| format!("\"{preset_id}\""))),
                "availablePresets": [public_lse_preset()],
            })),
        )
            .into_response();
    }
    // An empty/absent key must never overwrite a stored one.
    let secret = secret_raw
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_string());
    let enabled = enabled_opt.unwrap_or(true);
    let capabilities = vec!["OHLCV".to_string(), "CUSTOM_DATASET".to_string()];
    let params = lse_preset_params();

    let existing: Result<Option<String>, sqlx::Error> =
        sqlx::query_scalar("SELECT id FROM DataConnector WHERE name = ?1 LIMIT 1")
            .bind(LSE_PRESET_NAME)
            .fetch_optional(state.db.pool())
            .await;

    let (action, id) = match existing {
        Ok(Some(id)) => {
            let patch = ConnectorUpdate {
                name: Some(LSE_PRESET_NAME.to_string()),
                description: Some(LSE_PRESET_DESCRIPTION.to_string()),
                base_url: Some(LSE_PRESET_BASE_URL.to_string()),
                path: Some(LSE_PRESET_PATH.to_string()),
                capabilities: Some(capabilities),
                params: Some(params),
                headers: Some(json!({})),
                auth: Some(("api_key".to_string(), Some("X-API-Key".to_string()), None)),
                secret: match secret {
                    Some(value) => match encrypt_secret(&value) {
                        Ok(cipher) => Some(Some(cipher)),
                        Err(_) => {
                            return (
                                StatusCode::INTERNAL_SERVER_ERROR,
                                Json(json!({ "error": "Failed to install data source" })),
                            )
                                .into_response()
                        }
                    },
                    None => None,
                },
                enabled: Some(enabled),
            };
            if apply_connector_update(state.db.pool(), &id, &patch).await.is_err() {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": "Failed to install data source" })),
                )
                    .into_response();
            }
            ("updated", id)
        }
        Ok(None) => {
            let secret_encrypted = match secret {
                Some(value) => match encrypt_secret(&value) {
                    Ok(cipher) => Some(cipher),
                    Err(_) => {
                        return (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({ "error": "Failed to install data source" })),
                        )
                            .into_response()
                    }
                },
                None => None,
            };
            let input = CreateConnectorInput {
                name: LSE_PRESET_NAME.to_string(),
                description: Some(LSE_PRESET_DESCRIPTION.to_string()),
                base_url: LSE_PRESET_BASE_URL.to_string(),
                path: LSE_PRESET_PATH.to_string(),
                capabilities,
                params,
                headers: json!({}),
                auth_scheme: "api_key".to_string(),
                auth_header: Some("X-API-Key".to_string()),
                auth_username: None,
                secret_encrypted,
                enabled,
            };
            match insert_connector(state.db.pool(), &input).await {
                Ok(id) => ("created", id),
                Err(_) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": "Failed to install data source" })),
                    )
                        .into_response()
                }
            }
        }
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Failed to install data source" })),
            )
                .into_response()
        }
    };
    match fetch_connector(state.db.pool(), &id).await {
        Ok(Some(connector)) => {
            let status = if action == "created" {
                StatusCode::CREATED
            } else {
                StatusCode::OK
            };
            (
                status,
                Json(json!({
                    "action": action,
                    "connector": connector,
                    "preset": public_lse_preset(),
                })),
            )
                .into_response()
        }
        _ => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to install data source" })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    async fn test_db(label: &str) -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-{label}-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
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
        (db, path)
    }

    fn local_headers() -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3000"));
        headers
    }

    #[tokio::test]
    async fn connector_crud_encrypts_secrets_and_masks_them() {
        let (db, path) = test_db("data-sources-crud").await;
        let state = ConnectorsState { db: db.clone() };
        let body = json!({
            "name": "  My Feed  ",
            "description": "test",
            "baseUrl": "https://api.example.com",
            "path": "/v1",
            "capabilities": ["PRICE", "BOGUS", "OHLCV"],
            "params": [{"name": "symbol"}],
            "headers": {"X-Test": "1"},
            "auth": {"scheme": "api_key", "header": "X-Key"},
            "secret": "super-secret-value",
            "enabled": false,
        });
        let resp = create_connector_route(
            State(state.clone()),
            local_headers(),
            Bytes::from(body.to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::CREATED);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        let connector = &json["connector"];
        assert_eq!(connector["name"], "My Feed");
        assert_eq!(connector["capabilities"], json!(["PRICE", "OHLCV"]));
        assert_eq!(connector["auth"]["header"], "X-Key");
        assert_eq!(connector["hasSecret"], true);
        assert_eq!(connector["enabled"], false);
        assert_eq!(connector["health"]["state"], "UNAVAILABLE");
        assert!(!json.to_string().contains("super-secret-value"));
        let id = connector["id"].as_str().unwrap().to_string();

        // Stored secret is an encrypted payload, not plaintext.
        let stored: String = sqlx::query_scalar("SELECT secretEncrypted FROM DataConnector WHERE id = ?1")
            .bind(&id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert!(stored.starts_with("v1."));
        assert_ne!(stored, "super-secret-value");

        // GET lists the connector without exposing the secret.
        let resp = list_connectors(State(state.clone())).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let list: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(list["connectors"].as_array().unwrap().len(), 1);
        assert_eq!(list["connectors"][0]["hasSecret"], true);
        assert!(!list.to_string().contains("super-secret-value"));

        // PATCH without secret keeps it; description/auth update.
        let patch = json!({
            "id": id,
            "name": "Renamed",
            "capabilities": ["QUOTE"],
            "auth": {"scheme": "bearer"},
            "enabled": true,
        });
        let resp = update_connector_route(
            State(state.clone()),
            local_headers(),
            Bytes::from(patch.to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let updated: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(updated["connector"]["name"], "Renamed");
        assert_eq!(updated["connector"]["capabilities"], json!(["QUOTE"]));
        assert_eq!(updated["connector"]["hasSecret"], true);
        assert_eq!(updated["connector"]["auth"]["scheme"], "bearer");
        assert_eq!(updated["connector"]["auth"]["header"], Value::Null);
        assert_eq!(updated["connector"]["enabled"], true);

        // PATCH with empty secret clears it; description persists.
        let patch = json!({"id": id, "secret": "", "description": "cleared"});
        let resp = update_connector_route(
            State(state.clone()),
            local_headers(),
            Bytes::from(patch.to_string()),
        )
        .await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let updated: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(updated["connector"]["hasSecret"], false);
        assert_eq!(updated["connector"]["description"], "cleared");

        // DELETE removes it; repeated delete fails like Prisma delete.
        let mut q = HashMap::new();
        q.insert("id".to_string(), id.clone());
        let resp = delete_connector_route(State(state.clone()), Query(q.clone()), local_headers()).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let resp = delete_connector_route(State(state.clone()), Query(q), local_headers()).await;
        assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn install_preset_is_idempotent_and_preserves_omitted_secret() {
        let (db, path) = test_db("data-sources-install").await;
        let state = ConnectorsState { db: db.clone() };

        // Unknown preset -> 404 with available presets.
        let resp = install_preset_route(
            State(state.clone()),
            local_headers(),
            Bytes::from(json!({"presetId": "nope"}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(json["error"].as_str().unwrap().contains("no connector preset named \"nope\""));
        assert_eq!(json["availablePresets"][0]["id"], "lse-data");

        // Validation mirrors the route.
        for (body, expected) in [
            (json!({}), "presetId is required"),
            (json!({"presetId": "lse-data", "secret": 5}), "secret must be a string"),
            (json!({"presetId": "lse-data", "enabled": "yes"}), "enabled must be a boolean"),
        ] {
            let resp = install_preset_route(
                State(state.clone()),
                local_headers(),
                Bytes::from(body.to_string()),
            )
            .await;
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
            let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            let json: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(json["error"], expected);
        }

        // First install creates with the trimmed secret encrypted.
        let resp = install_preset_route(
            State(state.clone()),
            local_headers(),
            Bytes::from(
                json!({"presetId": "lse-data", "secret": "  my-lse-key  "}).to_string(),
            ),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::CREATED);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["action"], "created");
        assert_eq!(json["connector"]["name"], "London Strategic Edge Data");
        assert_eq!(json["connector"]["hasSecret"], true);
        assert_eq!(json["connector"]["capabilities"], json!(["OHLCV", "CUSTOM_DATASET"]));
        assert_eq!(json["connector"]["auth"]["header"], "X-API-Key");
        assert_eq!(json["preset"]["id"], "lse-data");
        assert!(!json.to_string().contains("my-lse-key"));
        let connector_id = json["connector"]["id"].as_str().unwrap().to_string();
        let stored_before: String =
            sqlx::query_scalar("SELECT secretEncrypted FROM DataConnector WHERE id = ?1")
                .bind(&connector_id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert!(stored_before.starts_with("v1."));

        // Re-install with no secret updates the same row and keeps the cipher.
        let resp = install_preset_route(
            State(state.clone()),
            local_headers(),
            Bytes::from(json!({"presetId": "lse-data", "enabled": false}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["action"], "updated");
        assert_eq!(json["connector"]["id"], connector_id);
        assert_eq!(json["connector"]["hasSecret"], true);
        assert_eq!(json["connector"]["enabled"], false);
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM DataConnector")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 1);
        let stored_after: String =
            sqlx::query_scalar("SELECT secretEncrypted FROM DataConnector WHERE id = ?1")
                .bind(&connector_id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(stored_after, stored_before);

        // A supplied secret replaces the stored one.
        let resp = install_preset_route(
            State(state.clone()),
            local_headers(),
            Bytes::from(json!({"presetId": "lse-data", "secret": "new-key"}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let stored_new: String =
            sqlx::query_scalar("SELECT secretEncrypted FROM DataConnector WHERE id = ?1")
                .bind(&connector_id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_ne!(stored_new, stored_before);

        // Too-long secret rejected.
        let long_secret = "x".repeat(MAX_INSTALL_SECRET_LENGTH + 1);
        let resp = install_preset_route(
            State(state.clone()),
            local_headers(),
            Bytes::from(json!({"presetId": "lse-data", "secret": long_secret}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn connector_create_validation_and_mutation_guard() {
        let (db, path) = test_db("data-sources-validation").await;
        let state = ConnectorsState { db: db.clone() };
        let cases = [
            (json!({}), "Name is required"),
            (json!({"name": "x"}), "Base URL is required"),
            (json!({"name": "x", "baseUrl": "not a url"}), "Base URL is not a valid URL"),
            (json!({"name": "x", "baseUrl": "http://a.test"}), "Base URL must use https"),
            (json!({"name": "x", "baseUrl": "https://a.test"}), "At least one capability is required"),
        ];
        for (body, expected) in cases {
            let resp = create_connector_route(
                State(state.clone()),
                local_headers(),
                Bytes::from(body.to_string()),
            )
            .await;
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
            let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            let json: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(json["error"], expected);
        }
        // Non-loopback request without CRON_SECRET is rejected by the guard.
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("example.com"));
        let resp = create_connector_route(
            State(state),
            headers,
            Bytes::from(json!({"name":"x"}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
