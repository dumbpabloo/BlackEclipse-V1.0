//! Native `/api/provider-keys` — non-secret provider key status, encrypted
//! save/clear, and real per-provider connectivity tests. Mirrors
//! `src/app/api/provider-keys/route.ts` and `src/lib/provider-keys.ts` using
//! the AES-256-GCM provider vault.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use reqwest::Url;
use serde_json::{json, Map, Value};

use crate::guard;
use crate::provider_catalog::{provider_key_def, ProviderKeyDef};
use crate::provider_vault::{
    delete_provider_key, list_provider_key_status, resolve_provider_key, save_provider_key,
};

#[derive(Clone)]
struct ProviderKeysState {
    db: JddsDb,
}

pub fn build_provider_keys_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/provider-keys",
            get(list_keys).post(save_or_test).delete(delete_key),
        )
        .with_state(ProviderKeysState { db })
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

async fn list_keys(State(state): State<ProviderKeysState>) -> Response {
    let keys = list_provider_key_status(&state.db).await;
    Json(json!({ "keys": keys })).into_response()
}

fn parse_body_strict(bytes: &Bytes) -> Result<Map<String, Value>, ()> {
    let value: Value = serde_json::from_slice(bytes).map_err(|_| ())?;
    Ok(value.as_object().cloned().unwrap_or_default())
}

async fn test_provider_key(state: &ProviderKeysState, def: &ProviderKeyDef) -> Value {
    let Some(test) = def.test else {
        return json!({
            "ok": false,
            "message": format!("{} has no safe test endpoint — save and use it directly.", def.label),
        });
    };
    let Some(key) = resolve_provider_key(state.db.pool(), def.env_var).await else {
        return json!({
            "ok": false,
            "message": format!("No key stored for {}.", def.label),
        });
    };
    let mut url = test.url.to_string();
    let mut headers: Vec<(String, String)> = vec![(
        "user-agent".to_string(),
        "BlackEclipse/1.0 (provider-key-test)".to_string(),
    )];
    if test.auth_kind == "query" {
        match Url::parse(&url) {
            Ok(mut parsed) => {
                parsed.query_pairs_mut().append_pair(test.auth_name, &key);
                url = parsed.to_string();
            }
            Err(_) => {}
        }
    } else {
        headers.push((
            test.auth_name.to_string(),
            format!("{}{}", test.auth_prefix.unwrap_or(""), key),
        ));
    }
    let started = Instant::now();
    let latency = || started.elapsed().as_millis() as u64;
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            return json!({
                "ok": false,
                "message": format!("Test failed: {err}"),
                "latencyMs": latency(),
            });
        }
    };
    let mut req = client.get(&url);
    for (name, value) in headers {
        req = req.header(name, value);
    }
    match req.send().await {
        Ok(res) => {
            let status = res.status().as_u16();
            let ok = (200..300).contains(&status);
            json!({
                "ok": ok,
                "message": if ok {
                    format!("{} accepted the key (HTTP {status}).", def.label)
                } else {
                    format!("{} rejected it (HTTP {status}).", def.label)
                },
                "httpStatus": status,
                "latencyMs": latency(),
            })
        }
        Err(err) => json!({
            "ok": false,
            "message": format!("{} could not be reached: {err}", def.label),
            "latencyMs": latency(),
        }),
    }
}

async fn save_or_test(
    State(state): State<ProviderKeysState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = match parse_body_strict(&bytes) {
        Ok(b) => b,
        Err(()) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": "Invalid JSON body"})),
            )
                .into_response();
        }
    };
    let env_var = body
        .get("envVar")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let Some(def) = provider_key_def(&env_var) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "Unknown provider key"})),
        )
            .into_response();
    };
    if body.get("action").and_then(Value::as_str) == Some("test") {
        if let Err(retry) = check_rate(&format!("provider-key-test:{env_var}"), 10, Duration::from_secs(60)) {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({"error": format!("Too many tests — retry in {retry}s")})),
            )
                .into_response();
        }
        return Json(test_provider_key(&state, def).await).into_response();
    }
    let Some(value) = body.get("value").and_then(Value::as_str) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "value is required"})),
        )
            .into_response();
    };
    let trimmed = value.trim();
    if !def.public_value && !trimmed.is_empty() && trimmed.chars().count() < 8 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "That value looks too short to be an API key"})),
        )
            .into_response();
    }
    if save_provider_key(state.db.pool(), &env_var, value).await.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to save the key"})),
        )
            .into_response();
    }
    crate::settings_api::invalidate_settings_cache();
    let keys = list_provider_key_status(&state.db).await;
    Json(json!({"ok": true, "keys": keys})).into_response()
}

async fn delete_key(
    State(state): State<ProviderKeysState>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let env_var = params.get("envVar").cloned().unwrap_or_default();
    if provider_key_def(&env_var).is_none() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "Unknown provider key"})),
        )
            .into_response();
    }
    if delete_provider_key(state.db.pool(), &env_var).await.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to remove the key"})),
        )
            .into_response();
    }
    let keys = list_provider_key_status(&state.db).await;
    Json(json!({"ok": true, "keys": keys})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[tokio::test]
    async fn saves_and_deletes_custom_key_and_reports_no_test_endpoint() {
        let path = std::env::temp_dir().join(format!(
            "be-provider-keys-route-test-{}-{}.db",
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
        let state = ProviderKeysState { db: db.clone() };

        // Save a custom connection key (no env mutation needed).
        let env_var = "CUSTOM_LLM_KEY_ROUTE_TEST";
        save_provider_key(db.pool(), env_var, "route-secret-1234")
            .await
            .unwrap();
        let keys = list_provider_key_status(&db).await;
        let row = keys.iter().find(|k| k["envVar"] == env_var).unwrap();
        assert_eq!(row["hint"], "••••1234");

        // Known provider without a declared test endpoint reports honestly.
        let def = provider_key_def("HARNESS_RUNTIME_OPERATOR_TOKEN").unwrap();
        let result = test_provider_key(&state, def).await;
        assert_eq!(result["ok"], false);
        assert!(result["message"]
            .as_str()
            .unwrap()
            .contains("no safe test endpoint"));

        // Delete path helpers remain consistent.
        delete_provider_key(db.pool(), env_var).await.unwrap();
        assert!(list_provider_key_status(&db)
            .await
            .iter()
            .all(|k| k["envVar"] != env_var));

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
