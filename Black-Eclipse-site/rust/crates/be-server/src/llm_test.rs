//! Native `/api/llm/test` and `/api/agent/test` — real provider endpoint
//! probes (draft or saved config), using the shared connection engine.
//!
//! Mirrors `src/app/api/llm/test/route.ts` and
//! `src/app/api/agent/test/route.ts`.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};

use crate::guard;
use crate::llm_connection::{test_connection, TestConnectionInput};
use crate::llm_connections::current_llm_config;
use crate::provider_registry::{get_provider, normalize_api_key, resolve_llm_provider_id};
use crate::provider_vault::{
    custom_connection_key_env_var, resolve_provider_key,
};

#[derive(Clone)]
struct LlmTestState {
    db: JddsDb,
}

pub fn build_llm_test_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/llm/test", post(post_llm_test))
        .route("/api/agent/test", post(post_agent_test))
        .with_state(LlmTestState { db })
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

fn body_str<'a>(body: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    body.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

fn config_str<'a>(cfg: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    cfg.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

pub(crate) async fn effective_saved_config(db: &JddsDb) -> Map<String, Value> {
    let mut cfg = current_llm_config(db.pool()).await;
    let provider = config_str(&cfg, "provider").unwrap_or("auto").to_string();
    if provider == "auto" {
        if std::env::var("OLLAMA_BASE_URL")
            .ok()
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false)
        {
            let ollama = std::env::var("OLLAMA_BASE_URL").unwrap_or_default();
            cfg.insert("provider".into(), json!("ollama"));
            cfg.insert(
                "baseUrl".into(),
                json!(format!("{}/v1", ollama.trim().trim_end_matches('/'))),
            );
            cfg.insert(
                "model".into(),
                json!(std::env::var("OLLAMA_MODEL").unwrap_or_else(|_| "llama3.1".into())),
            );
            cfg.insert(
                "apiKey".into(),
                json!(std::env::var("OLLAMA_API_KEY").unwrap_or_else(|_| "ollama".into())),
            );
            return cfg;
        }
        let anthropic = std::env::var("ANTHROPIC_API_KEY").ok().filter(|v| !v.trim().is_empty());
        let openai = std::env::var("OPENAI_API_KEY").ok().filter(|v| !v.trim().is_empty());
        if anthropic.is_some() || openai.is_some() {
            let (prov, key, default_base, default_model) = if let Some(k) = anthropic {
                (
                    "anthropic",
                    k,
                    std::env::var("ANTHROPIC_BASE_URL")
                        .ok()
                        .filter(|v| !v.trim().is_empty())
                        .unwrap_or_else(|| "https://api.anthropic.com".into()),
                    std::env::var("ANTHROPIC_MODEL")
                        .ok()
                        .filter(|v| !v.trim().is_empty())
                        .unwrap_or_else(|| "claude-sonnet-4-20250514".into()),
                )
            } else {
                (
                    "openai",
                    openai.unwrap_or_default(),
                    std::env::var("OPENAI_BASE_URL")
                        .ok()
                        .filter(|v| !v.trim().is_empty())
                        .unwrap_or_else(|| "https://api.openai.com/v1".into()),
                    std::env::var("OPENAI_MODEL")
                        .ok()
                        .filter(|v| !v.trim().is_empty())
                        .unwrap_or_else(|| "gpt-4o-mini".into()),
                )
            };
            cfg.insert("provider".into(), json!(prov));
            cfg.insert("baseUrl".into(), json!(default_base));
            cfg.insert("model".into(), json!(default_model));
            cfg.insert("apiKey".into(), json!(key));
            return cfg;
        }
        cfg.insert("provider".into(), json!("mock"));
        return cfg;
    }
    // Vault fallback for a saved key.
    let has_key = config_str(&cfg, "apiKey").is_some_and(|k| k != "local");
    if !has_key && provider != "mock" {
        let connection_id = config_str(&cfg, "connectionId").map(str::to_string);
        let env_var = if provider == "custom" {
            connection_id
                .as_deref()
                .map(custom_connection_key_env_var)
                .unwrap_or_else(|| "CUSTOM_LLM_API_KEY".to_string())
        } else {
            get_provider(&provider)
                .and_then(|p| p.env_var.clone())
                .unwrap_or_else(|| "CUSTOM_LLM_API_KEY".to_string())
        };
        if let Some(key) = resolve_provider_key(db.pool(), &env_var).await {
            cfg.insert("apiKey".into(), json!(key));
        } else if connection_id.is_none() && env_var != "CUSTOM_LLM_API_KEY" {
            if let Some(key) = resolve_provider_key(db.pool(), "CUSTOM_LLM_API_KEY").await {
                cfg.insert("apiKey".into(), json!(key));
            }
        }
    }
    cfg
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

async fn post_llm_test(
    State(state): State<LlmTestState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    if let Err(retry) = check_rate("llm-test", 20, Duration::from_secs(60)) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "ok": false,
                "code": "RATE_LIMITED",
                "message": format!("Too many tests — retry in {retry}s."),
                "models": [],
            })),
        )
            .into_response();
    }
    let body = parse_body(&bytes);
    let saved = effective_saved_config(&state.db).await;
    let saved_provider = config_str(&saved, "provider").unwrap_or("auto").to_string();
    let explicit_connection = body_str(&body, "connectionId").map(str::to_string);
    let provider_id = if let Some(p) = body_str(&body, "providerId") {
        p.to_string()
    } else if explicit_connection.is_some() {
        "custom".to_string()
    } else {
        saved_provider.clone()
    };
    let provider = get_provider(&provider_id);
    let base_url = if let Some(b) = body_str(&body, "baseUrl") {
        b.to_string()
    } else if saved_provider == provider_id {
        config_str(&saved, "baseUrl")
            .map(str::to_string)
            .unwrap_or_else(|| provider.map(|p| p.base_url.clone()).unwrap_or_default())
    } else {
        provider
            .map(|p| p.base_url.clone())
            .or_else(|| config_str(&saved, "baseUrl").map(str::to_string))
            .unwrap_or_default()
    };
    let model = if let Some(m) = body_str(&body, "model") {
        m.to_string()
    } else if saved_provider == provider_id {
        config_str(&saved, "model")
            .map(str::to_string)
            .unwrap_or_else(|| provider.map(|p| p.model.clone()).unwrap_or_default())
    } else {
        provider
            .map(|p| p.model.clone())
            .or_else(|| config_str(&saved, "model").map(str::to_string))
            .unwrap_or_default()
    };
    let connection_id = explicit_connection.or_else(|| {
        if provider_id == "custom" {
            config_str(&saved, "connectionId").map(str::to_string)
        } else {
            None
        }
    });
    let mut api_key = body
        .get("apiKey")
        .and_then(Value::as_str)
        .map(normalize_api_key)
        .unwrap_or_default();
    if api_key.is_empty() {
        let env_var = if let Some(id) = connection_id.as_deref() {
            Some(custom_connection_key_env_var(id))
        } else if let Some(p) = provider {
            p.env_var
                .clone()
                .or_else(|| (provider_id == "custom").then(|| "CUSTOM_LLM_API_KEY".to_string()))
        } else if provider_id == "custom" {
            Some("CUSTOM_LLM_API_KEY".to_string())
        } else {
            None
        };
        if let Some(env_var) = env_var {
            api_key = resolve_provider_key(state.db.pool(), &env_var)
                .await
                .unwrap_or_default();
        }
        if api_key.is_empty() && saved_provider == provider_id {
            api_key = config_str(&saved, "apiKey")
                .filter(|k| *k != "local")
                .unwrap_or("")
                .to_string();
        }
    }
    let input = TestConnectionInput {
        provider_id: Some(provider_id),
        base_url: Some(base_url),
        model: Some(model),
        api_key: Some(api_key),
        connection_id,
        auth_style: valid_auth_style(body.get("authStyle")),
        api_key_header: body
            .get("apiKeyHeader")
            .and_then(Value::as_str)
            .map(str::to_string),
        api_key_prefix: body
            .get("apiKeyPrefix")
            .and_then(Value::as_str)
            .map(str::to_string),
        verify_chat: Some(body.get("verifyChat").and_then(Value::as_bool).unwrap_or(true)),
        ..Default::default()
    };
    Json(test_connection(&state.db, input).await).into_response()
}

async fn post_agent_test(
    State(state): State<LlmTestState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = parse_body(&bytes);
    let saved = effective_saved_config(&state.db).await;
    let saved_provider = config_str(&saved, "provider").unwrap_or("auto");
    let saved_base = config_str(&saved, "baseUrl").unwrap_or("");
    let provider_id = body_str(&body, "providerId")
        .map(str::to_string)
        .unwrap_or_else(|| resolve_llm_provider_id(saved_provider, saved_base));
    let base_url = body_str(&body, "baseUrl")
        .map(str::to_string)
        .unwrap_or_else(|| saved_base.to_string());
    let model = body_str(&body, "model")
        .map(str::to_string)
        .unwrap_or_else(|| config_str(&saved, "model").unwrap_or("").to_string());
    let api_key = body_str(&body, "apiKey")
        .map(str::to_string)
        .unwrap_or_else(|| config_str(&saved, "apiKey").unwrap_or("").to_string());
    let input = TestConnectionInput {
        provider_id: Some(provider_id),
        base_url: Some(base_url),
        model: Some(model),
        api_key: Some(api_key),
        verify_chat: Some(body.get("verifyChat").and_then(Value::as_bool).unwrap_or(true)),
        ..Default::default()
    };
    let result = test_connection(&state.db, input).await;
    let obj = result.as_object().cloned().unwrap_or_default();
    let ok = obj.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let mut out = Map::new();
    out.insert("ok".into(), json!(ok));
    for key in ["message", "models", "latencyMs", "httpStatus"] {
        if let Some(v) = obj.get(key) {
            out.insert(key.into(), v.clone());
        }
    }
    if !ok {
        for key in ["code", "detail"] {
            if let Some(v) = obj.get(key) {
                out.insert(key.into(), v.clone());
            }
        }
        if let Some(msg) = obj.get("message") {
            out.insert("error".into(), msg.clone());
        }
    }
    Json(Value::Object(out)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[tokio::test]
    async fn saved_config_resolves_provider_vault_keys_and_auth_validation() {
        let path = std::env::temp_dir().join(format!(
            "be-llm-test-route-{}-{}.db",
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
        sqlx::query("INSERT INTO SystemConfig VALUES ('llm_config', ?1)")
            .bind(json!({
                "provider": "deepseek",
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "apiKey": ""
            })
            .to_string())
            .execute(db.pool())
            .await
            .unwrap();
        // No stored key -> saved config has no key.
        let saved = effective_saved_config(&db).await;
        assert_eq!(saved["provider"], "deepseek");
        assert!(saved.get("apiKey").and_then(Value::as_str).unwrap_or("").is_empty());

        assert_eq!(valid_auth_style(Some(&json!("bearer"))).as_deref(), Some("bearer"));
        assert_eq!(valid_auth_style(Some(&json!("nope"))), None);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
