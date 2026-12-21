//! Native `GET/POST/DELETE /api/llm/connections` — named custom LLM
//! connections stored in `SystemConfig` (`llm_custom_connections_v1`) with
//! per-connection keys held in the encrypted provider-key vault
//! (`CUSTOM_LLM_KEY_<ID>`). Mirrors `src/lib/agent/custom-connections.ts` and
//! the former Next route.

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use reqwest::Url;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::guard;
use crate::journal_trades::{iso_from_ms, new_id, now_ms};
use crate::provider_vault::{
    custom_connection_key_env_var, delete_provider_key, save_provider_key, stored_provider_key,
};

pub const CUSTOM_CONNECTIONS_CONFIG_KEY: &str = "llm_custom_connections_v1";
const LLM_CONFIG_KEY: &str = "llm_config";

#[derive(Clone)]
struct LlmConnectionsState {
    db: JddsDb,
}

pub fn build_llm_connections_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/llm/connections",
            get(list_connections)
                .post(save_connection)
                .delete(delete_connection),
        )
        .with_state(LlmConnectionsState { db })
}

/* ------------------------------------------------------------ helpers */

pub(crate) fn normalize_base_url(raw: &str) -> Option<String> {
    let mut value = raw.trim().to_string();
    let strip_quotes = |s: &str| {
        s.trim_matches(|c| c == '"' || c == '\'' || c == '`')
            .to_string()
    };
    value = strip_quotes(&value);
    if value.is_empty() {
        return None;
    }
    if value.to_ascii_lowercase().starts_with("bearer")
        && value
            .as_bytes()
            .get(6)
            .map(|b| b.is_ascii_whitespace())
            .unwrap_or(false)
    {
        value = value[6..].trim().to_string();
    }
    let lower = value.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        let host_part = lower.split('/').next().unwrap_or("");
        let host_only = host_part.split(':').next().unwrap_or("");
        let prefix_len = if host_part.starts_with("[::1]") {
            Some("[::1]".len())
        } else {
            None
        };
        let is_local = matches!(host_only, "localhost" | "127.0.0.1" | "::1")
            || prefix_len.is_some()
            || host_part == "[::1]"
            || host_part.starts_with("[::1]:");
        value = format!("{}://{}", if is_local { "http" } else { "https" }, value);
    }
    while value.ends_with('/') {
        value.pop();
    }
    let lower_value = value.to_ascii_lowercase();
    if lower_value.ends_with("/chat/completions") {
        let cut = value.len() - "/chat/completions".len();
        value.truncate(cut);
        while value.ends_with('/') {
            value.pop();
        }
    }
    match Url::parse(&value) {
        Ok(url) if url.host_str().map(|h| !h.is_empty()).unwrap_or(false) => Some(value),
        _ => None,
    }
}

fn sanitize_extra_headers(raw: &Value) -> Option<Value> {
    let obj = raw.as_object()?;
    let mut out = Map::new();
    for (k, v) in obj {
        let key = k.trim().to_lowercase();
        if key.is_empty() || key.len() > 64 {
            continue;
        }
        if !key
            .bytes()
            .enumerate()
            .all(|(i, b)| {
                if i == 0 {
                    b.is_ascii_lowercase() || b.is_ascii_digit()
                } else {
                    b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'
                }
            })
        {
            continue;
        }
        if matches!(
            key.as_str(),
            "host" | "content-length" | "authorization" | "cookie"
        ) {
            continue;
        }
        let Some(text) = v.as_str() else {
            continue;
        };
        let value: String = text.trim().chars().take(1024).collect();
        if value.is_empty() {
            continue;
        }
        out.insert(key, Value::String(value));
        if out.len() >= 12 {
            break;
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(Value::Object(out))
    }
}

fn slugify(value: &str) -> String {
    let lower = value.to_lowercase();
    let mut out = String::new();
    let mut last_dash = false;
    for ch in lower.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            out.push(ch);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    trimmed.chars().take(32).collect()
}

fn new_connection_id(name: &str, existing: &[Value]) -> String {
    let base = {
        let s = slugify(name);
        if s.is_empty() {
            "custom".to_string()
        } else {
            s
        }
    };
    for _ in 0..50 {
        let raw = new_id("");
        let suffix: String = raw.chars().take(6).collect();
        let id = format!("{base}-{suffix}");
        if !existing
            .iter()
            .any(|c| c.get("id").and_then(Value::as_str) == Some(id.as_str()))
        {
            return id;
        }
    }
    format!("custom-{}", new_id(""))
}

async fn read_store(pool: &SqlitePool) -> Vec<Value> {
    let row = sqlx::query("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
        .bind(CUSTOM_CONNECTIONS_CONFIG_KEY)
        .fetch_optional(pool)
        .await;
    let Ok(Some(row)) = row else {
        return Vec::new();
    };
    let value: Option<String> = row.get("value");
    let Some(raw) = value else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    parsed
        .get("connections")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter(|c| {
                    c.get("id").and_then(Value::as_str).is_some()
                        && c.get("baseUrl").and_then(Value::as_str).is_some()
                })
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

async fn write_store(pool: &SqlitePool, connections: &[Value]) -> Result<(), String> {
    let payload = json!({ "connections": connections }).to_string();
    sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(CUSTOM_CONNECTIONS_CONFIG_KEY)
    .bind(payload)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) async fn get_custom_connection(pool: &SqlitePool, id: &str) -> Option<Value> {
    if id.is_empty() {
        return None;
    }
    read_store(pool)
        .await
        .into_iter()
        .find(|c| c.get("id").and_then(Value::as_str) == Some(id))
}

/// Auth header/prefix routing from explicit style/header/prefix fields.
pub(crate) fn auth_for_style(
    style: &str,
    api_key_header: Option<&str>,
    api_key_prefix: Option<&str>,
) -> (String, String) {
    let prefix = api_key_prefix.unwrap_or("").to_string();
    match style {
        "x-api-key" => ("x-api-key".to_string(), prefix),
        "api-key" => ("api-key".to_string(), prefix),
        "header" => {
            let header = api_key_header.unwrap_or("").trim();
            (
                if header.is_empty() {
                    "authorization".to_string()
                } else {
                    header.to_string()
                },
                prefix,
            )
        }
        _ => ("authorization".to_string(), "Bearer ".to_string()),
    }
}

/// Auth header/prefix routing for a named custom connection (mirrors
/// `authForConnection` in `src/lib/agent/custom-auth.ts`).
pub(crate) fn auth_for_connection(connection: &Value) -> (String, String) {
    let style = connection
        .get("authStyle")
        .and_then(Value::as_str)
        .unwrap_or("bearer");
    auth_for_style(
        style,
        connection.get("apiKeyHeader").and_then(Value::as_str),
        connection.get("apiKeyPrefix").and_then(Value::as_str),
    )
}

/// Public view: connection fields plus non-secret `keyEnvVar` / `hasKey`.
pub(crate) async fn list_connections_public(pool: &SqlitePool) -> Vec<Value> {
    let connections = read_store(pool).await;
    let mut out = Vec::new();
    for connection in connections {
        let id = connection.get("id").and_then(Value::as_str).unwrap_or("");
        let key_env = custom_connection_key_env_var(id);
        let has_key = stored_provider_key(pool, &key_env).await.is_some();
        let mut obj = connection.as_object().cloned().unwrap_or_default();
        obj.insert("keyEnvVar".into(), json!(key_env));
        obj.insert("hasKey".into(), json!(has_key));
        out.push(Value::Object(obj));
    }
    out
}

pub(crate) struct SaveConnectionInput {
    pub id: Option<String>,
    pub name: Option<String>,
    pub base_url: String,
    pub model: String,
    pub auth_style: Option<String>,
    pub api_key_header: Option<String>,
    pub api_key_prefix: Option<String>,
    pub extra_headers: Option<Value>,
}

pub(crate) async fn save_custom_connection(pool: &SqlitePool, input: SaveConnectionInput) -> Result<Value, String> {
    let mut connections = read_store(pool).await;
    let now = iso_from_ms(now_ms());
    let existing_index = input
        .id
        .as_deref()
        .and_then(|id| connections.iter().position(|c| c.get("id").and_then(Value::as_str) == Some(id)));
    if let Some(index) = existing_index {
        let current = connections[index].clone();
        let cur = current.as_object().cloned().unwrap_or_default();
        let mut next = cur.clone();
        let name = input
            .name
            .clone()
            .unwrap_or_else(|| cur.get("name").and_then(Value::as_str).unwrap_or("").to_string())
            .trim()
            .to_string();
        if !name.is_empty() {
            next.insert("name".into(), json!(name));
        }
        next.insert("baseUrl".into(), json!(input.base_url.trim().trim_end_matches('/')));
        let model = if input.model.trim().is_empty() {
            cur.get("model").and_then(Value::as_str).unwrap_or("").to_string()
        } else {
            input.model.trim().to_string()
        };
        next.insert("model".into(), json!(model));
        if let Some(style) = input.auth_style {
            next.insert("authStyle".into(), json!(style));
        }
        if let Some(header) = input.api_key_header.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
            next.insert("apiKeyHeader".into(), json!(header));
        }
        if let Some(prefix) = input.api_key_prefix {
            next.insert("apiKeyPrefix".into(), json!(prefix));
        }
        if let Some(raw_headers) = input.extra_headers {
            match sanitize_extra_headers(&raw_headers) {
                Some(v) => {
                    next.insert("extraHeaders".into(), v);
                }
                None => {
                    next.remove("extraHeaders");
                }
            }
        }
        next.insert("updatedAt".into(), json!(now));
        let value = Value::Object(next);
        connections[index] = value.clone();
        write_store(pool, &connections).await?;
        return Ok(value);
    }

    let name = input
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Custom connection")
        .to_string();
    let id = new_connection_id(&name, &connections);
    let mut obj = Map::new();
    obj.insert("id".into(), json!(id));
    obj.insert("name".into(), json!(name));
    obj.insert(
        "baseUrl".into(),
        json!(input.base_url.trim().trim_end_matches('/')),
    );
    obj.insert("model".into(), json!(input.model.trim()));
    obj.insert(
        "authStyle".into(),
        json!(input.auth_style.as_deref().unwrap_or("bearer")),
    );
    if let Some(header) = input.api_key_header.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        obj.insert("apiKeyHeader".into(), json!(header));
    }
    if let Some(prefix) = input.api_key_prefix {
        obj.insert("apiKeyPrefix".into(), json!(prefix));
    }
    if let Some(raw_headers) = input.extra_headers {
        if let Some(v) = sanitize_extra_headers(&raw_headers) {
            obj.insert("extraHeaders".into(), v);
        }
    }
    obj.insert("createdAt".into(), json!(now));
    obj.insert("updatedAt".into(), json!(now));
    let value = Value::Object(obj);
    connections.push(value.clone());
    write_store(pool, &connections).await?;
    Ok(value)
}

async fn delete_custom_connection(pool: &SqlitePool, id: &str) -> Result<Option<Value>, String> {
    let mut connections = read_store(pool).await;
    let Some(index) = connections
        .iter()
        .position(|c| c.get("id").and_then(Value::as_str) == Some(id))
    else {
        return Ok(None);
    };
    let removed = connections.remove(index);
    write_store(pool, &connections).await?;
    Ok(Some(removed))
}

pub(crate) async fn current_llm_config(pool: &SqlitePool) -> Map<String, Value> {
    let row = sqlx::query("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
        .bind(LLM_CONFIG_KEY)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    let parsed = row
        .and_then(|r| r.get::<Option<String>, _>("value"))
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let mut cfg = Map::new();
    cfg.insert(
        "provider".into(),
        parsed
            .get("provider")
            .cloned()
            .unwrap_or_else(|| json!("auto")),
    );
    cfg.insert(
        "baseUrl".into(),
        parsed
            .get("baseUrl")
            .cloned()
            .unwrap_or_else(|| json!("https://api.openai.com/v1")),
    );
    cfg.insert(
        "apiKey".into(),
        parsed.get("apiKey").cloned().unwrap_or_else(|| json!("")),
    );
    cfg.insert(
        "model".into(),
        parsed.get("model").cloned().unwrap_or_else(|| json!("gpt-4o-mini")),
    );
    for (k, v) in parsed {
        cfg.entry(k).or_insert(v);
    }
    cfg
}

pub(crate) async fn write_llm_config(pool: &SqlitePool, cfg: &Map<String, Value>) -> Result<(), String> {
    let payload = Value::Object(cfg.clone()).to_string();
    sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(LLM_CONFIG_KEY)
    .bind(payload)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn as_auth_style(value: Option<&Value>) -> Option<String> {
    match value.and_then(Value::as_str) {
        Some("bearer") => Some("bearer".to_string()),
        Some("x-api-key") => Some("x-api-key".to_string()),
        Some("api-key") => Some("api-key".to_string()),
        Some("header") => Some("header".to_string()),
        _ => None,
    }
}

/* ------------------------------------------------------------ routes */

async fn list_connections(State(state): State<LlmConnectionsState>) -> Response {
    let connections = list_connections_public(state.db.pool()).await;
    Json(json!({ "connections": connections })).into_response()
}

async fn save_connection(
    State(state): State<LlmConnectionsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = parse_body(&bytes);
    let base_url_raw = body
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("");
    let Some(base_url) = normalize_base_url(base_url_raw) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "A valid base URL is required."})),
        )
            .into_response();
    };
    let model = body
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if model.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "A model id is required."})),
        )
            .into_response();
    }
    let id = body
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(ref id) = id {
        if get_custom_connection(state.db.pool(), id).await.is_none() {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"error": "Unknown connection."})),
            )
                .into_response();
        }
    }
    let extra_headers = body.get("extraHeaders").and_then(|v| {
        if v.is_object() {
            Some(v.clone())
        } else {
            None
        }
    });
    let input = SaveConnectionInput {
        id: id.clone(),
        name: body.get("name").and_then(Value::as_str).map(str::to_string),
        base_url,
        model,
        auth_style: as_auth_style(body.get("authStyle")),
        api_key_header: body
            .get("apiKeyHeader")
            .and_then(Value::as_str)
            .map(str::to_string),
        api_key_prefix: body
            .get("apiKeyPrefix")
            .and_then(Value::as_str)
            .map(str::to_string),
        extra_headers,
    };
    let saved = match save_custom_connection(state.db.pool(), input).await {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to save the connection."})),
            )
                .into_response();
        }
    };
    let saved_id = saved.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    let api_key = body
        .get("apiKey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if !api_key.is_empty() {
        let env_var = custom_connection_key_env_var(&saved_id);
        if save_provider_key(state.db.pool(), &env_var, &api_key).await.is_err() {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to save the connection."})),
            )
                .into_response();
        }
    }
    let current = current_llm_config(state.db.pool()).await;
    if current.get("provider").and_then(Value::as_str) == Some("custom")
        && current.get("connectionId").and_then(Value::as_str) == Some(saved_id.as_str())
    {
        let mut next = current.clone();
        next.insert("provider".into(), json!("custom"));
        next.insert("connectionId".into(), json!(saved_id));
        next.insert(
            "baseUrl".into(),
            saved.get("baseUrl").cloned().unwrap_or(Value::Null),
        );
        next.insert(
            "model".into(),
            saved.get("model").cloned().unwrap_or(Value::Null),
        );
        next.insert("apiKey".into(), json!(""));
        if write_llm_config(state.db.pool(), &next).await.is_err() {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to save the connection."})),
            )
                .into_response();
        }
    }
    let public = list_connections_public(state.db.pool())
        .await
        .into_iter()
        .find(|c| c.get("id").and_then(Value::as_str) == Some(saved_id.as_str()));
    match public {
        Some(row) => Json(json!({"ok": true, "connection": row})).into_response(),
        None => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to save the connection."})),
        )
            .into_response(),
    }
}

async fn delete_connection(
    State(state): State<LlmConnectionsState>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let id = params.get("id").cloned().unwrap_or_default();
    if id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "id is required"})),
        )
            .into_response();
    }
    match delete_custom_connection(state.db.pool(), &id).await {
        Ok(Some(_)) => {}
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"error": "Unknown connection."})),
            )
                .into_response();
        }
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to delete the connection."})),
            )
                .into_response();
        }
    }
    if delete_provider_key(
        state.db.pool(),
        &custom_connection_key_env_var(&id),
    )
    .await
    .is_err()
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to delete the connection."})),
        )
            .into_response();
    }
    let current = current_llm_config(state.db.pool()).await;
    if current.get("provider").and_then(Value::as_str) == Some("custom")
        && current.get("connectionId").and_then(Value::as_str) == Some(id.as_str())
    {
        let mut next = current.clone();
        next.insert("provider".into(), json!("mock"));
        next.insert("apiKey".into(), json!(""));
        if write_llm_config(state.db.pool(), &next).await.is_err() {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to delete the connection."})),
            )
                .into_response();
        }
    }
    Json(json!({"ok": true})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-llm-connections-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)")
            .execute(db.pool())
            .await
            .unwrap();
        (db, path)
    }

    #[test]
    fn normalizes_base_urls_and_extra_headers() {
        assert_eq!(
            normalize_base_url(" \"Bearer https://api.example.com/v1/chat/completions/\" "),
            Some("https://api.example.com/v1".to_string())
        );
        assert_eq!(
            normalize_base_url("localhost:11434/v1/"),
            Some("http://localhost:11434/v1".to_string())
        );
        assert_eq!(
            normalize_base_url("api.example.com"),
            Some("https://api.example.com".to_string())
        );
        assert_eq!(normalize_base_url(""), None);
        let headers = sanitize_extra_headers(&json!({
            "X-Test": "  abc  ",
            "Authorization": "Bearer nope",
            "bad header": "x",
            "x-empty": " "
        }))
        .unwrap();
        assert_eq!(headers, json!({"x-test": "abc"}));
        assert!(sanitize_extra_headers(&json!({"host": "x"})).is_none());
    }

    #[tokio::test]
    async fn saves_updates_lists_and_deletes_connection_with_vault_key() {
        let (db, path) = setup_db().await;
        let pool = db.pool();

        let saved = save_custom_connection(
            pool,
            SaveConnectionInput {
                id: None,
                name: Some("My Gateway".into()),
                base_url: "https://gw.example.com/v1".into(),
                model: "model-a".into(),
                auth_style: Some("x-api-key".into()),
                api_key_header: Some("ignored".into()),
                api_key_prefix: None,
                extra_headers: Some(json!({"X-Team": "alpha"})),
            },
        )
        .await
        .unwrap();
        let id = saved["id"].as_str().unwrap().to_string();
        assert!(id.starts_with("my-gateway-"));
        assert_eq!(saved["name"], "My Gateway");
        assert_eq!(saved["authStyle"], "x-api-key");
        assert_eq!(saved["extraHeaders"], json!({"x-team": "alpha"}));

        let key_env = custom_connection_key_env_var(&id);
        save_provider_key(pool, &key_env, "connection-key-1234")
            .await
            .unwrap();
        let public = list_connections_public(pool).await;
        assert_eq!(public.len(), 1);
        assert_eq!(public[0]["hasKey"], true);
        assert_eq!(public[0]["keyEnvVar"], key_env);
        assert!(!public[0].to_string().contains("connection-key-1234"));

        // Update in place keeps omitted fields; prefix can be cleared.
        let updated = save_custom_connection(
            pool,
            SaveConnectionInput {
                id: Some(id.clone()),
                name: None,
                base_url: "https://gw.example.com/v2/".into(),
                model: "model-b".into(),
                auth_style: None,
                api_key_header: None,
                api_key_prefix: Some("Token ".into()),
                extra_headers: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(updated["id"], id);
        assert_eq!(updated["name"], "My Gateway");
        assert_eq!(updated["baseUrl"], "https://gw.example.com/v2");
        assert_eq!(updated["model"], "model-b");
        assert_eq!(updated["authStyle"], "x-api-key");
        assert_eq!(updated["apiKeyPrefix"], "Token ");
        assert_eq!(updated["extraHeaders"], json!({"x-team": "alpha"}));

        assert!(delete_custom_connection(pool, &id).await.unwrap().is_some());
        assert!(delete_custom_connection(pool, &id).await.unwrap().is_none());
        assert!(list_connections_public(pool).await.is_empty());

        pool.close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
