//! Native `/api/llm/connect` — atomic provider connect (validate → probe with
//! provider auth → save key in encrypted vault → persist active config) and
//! disconnect/delete key. Mirrors `src/app/api/llm/connect/route.ts`.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};

use crate::guard;
use crate::llm_connection::{connect_provider, ConnectInput};
use crate::llm_connections::{current_llm_config, write_llm_config};
use crate::provider_registry::get_provider;
use crate::provider_vault::delete_provider_key;

#[derive(Clone)]
struct LlmConnectState {
    db: JddsDb,
}

pub fn build_llm_connect_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/llm/connect",
            post(connect_route).delete(disconnect_route),
        )
        .with_state(LlmConnectState { db })
}

fn rate_buckets() -> &'static Mutex<HashMap<String, Vec<Instant>>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, Vec<Instant>>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn check_rate(key: &str, limit: usize, window: Duration) -> Result<(), u64> {
    let now = Instant::now();
    let mut map = rate_buckets().lock().unwrap_or_else(|e| e.into_inner());
    let entries = map.entry(key.to_string()).or_default();
    entries.retain(|t| now.duration_since(*t) < window);
    if entries.len() >= limit {
        let oldest = entries.iter().min().copied().unwrap_or(now);
        let remaining = window
            .saturating_sub(now.duration_since(oldest))
            .as_millis() as u64;
        return Err(((remaining + 999) / 1000).max(1));
    }
    entries.push(now);
    Ok(())
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn body_str(body: &Map<String, Value>, key: &str) -> Option<String> {
    body.get(key).and_then(Value::as_str).map(str::to_string)
}

fn valid_auth_style(value: Option<&Value>) -> Option<String> {
    match value.and_then(Value::as_str) {
        Some("bearer") => Some("bearer".into()),
        Some("x-api-key") => Some("x-api-key".into()),
        Some("api-key") => Some("api-key".into()),
        Some("header") => Some("header".into()),
        _ => None,
    }
}

async fn connect_route(
    State(state): State<LlmConnectState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    if let Err(retry) = check_rate("llm-connect", 12, Duration::from_secs(60)) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "ok": false,
                "code": "RATE_LIMITED",
                "message": format!("Too many attempts — retry in {retry}s."),
                "models": [],
            })),
        )
            .into_response();
    }
    let body = parse_body(&bytes);
    let provider_id = body_str(&body, "providerId").unwrap_or_default();
    if provider_id.is_empty() || get_provider(&provider_id).is_none() {
        return Json(json!({
            "ok": false,
            "code": "UNKNOWN_PROVIDER",
            "message": "Choose a provider first.",
            "models": [],
        }))
        .into_response();
    }
    let raw_base = body_str(&body, "baseUrl").unwrap_or_default();
    if provider_id == "custom" && raw_base.trim().is_empty() {
        return Json(json!({
            "ok": false,
            "code": "INVALID_INPUT",
            "message": "A base URL is required for a custom connection.",
            "models": [],
        }))
        .into_response();
    }
    let input = ConnectInput {
        provider_id: Some(provider_id),
        base_url: body_str(&body, "baseUrl"),
        api_key: body_str(&body, "apiKey"),
        model: body_str(&body, "model"),
        name: body_str(&body, "name"),
        connection_id: body_str(&body, "connectionId"),
        auth_style: valid_auth_style(body.get("authStyle")),
        api_key_header: body_str(&body, "apiKeyHeader"),
        api_key_prefix: body_str(&body, "apiKeyPrefix"),
        extra_headers: None,
    };
    let outcome = connect_provider(&state.db, input).await;
    if outcome.get("ok").and_then(Value::as_bool) == Some(true) {
        crate::settings_api::invalidate_settings_cache();
    }
    Json(outcome).into_response()
}

async fn disconnect_route(
    State(state): State<LlmConnectState>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let provider_id = params.get("providerId").cloned().unwrap_or_default();
    let Some(provider) = get_provider(&provider_id) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "Unknown provider"})),
        )
            .into_response();
    };
    let env_var = provider
        .env_var
        .clone()
        .or_else(|| (provider_id == "custom").then(|| "CUSTOM_LLM_API_KEY".to_string()));
    if let Some(env_var) = env_var {
        if let Err(err) = delete_provider_key(state.db.pool(), &env_var).await {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err})),
            )
                .into_response();
        }
    }
    let saved = current_llm_config(state.db.pool()).await;
    if saved.get("provider").and_then(Value::as_str) == Some(provider_id.as_str()) {
        let mut next = saved.clone();
        next.insert("provider".into(), json!("mock"));
        next.insert("apiKey".into(), json!(""));
        if let Err(err) = write_llm_config(state.db.pool(), &next).await {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err})),
            )
                .into_response();
        }
    }
    crate::settings_api::invalidate_settings_cache();
    Json(json!({"ok": true})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_auth_styles_and_body_strings() {
        let body = json!({
            "providerId": "custom",
            "baseUrl": "https://gw.example.com/v1",
            "apiKey": "secret",
            "name": "My GW",
            "connectionId": "c1",
            "authStyle": "x-api-key"
        });
        let map = body.as_object().unwrap();
        assert_eq!(body_str(map, "providerId").as_deref(), Some("custom"));
        assert_eq!(body_str(map, "name").as_deref(), Some("My GW"));
        assert_eq!(valid_auth_style(map.get("authStyle")).as_deref(), Some("x-api-key"));
        assert_eq!(valid_auth_style(Some(&json!("nope"))), None);
    }
}
