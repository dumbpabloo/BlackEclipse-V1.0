//! Native `POST /api/llm/active` — switch the active provider/model for an
//! already-connected provider without re-entering the key.
//!
//! Mirrors `src/lib/agent/connection.ts::setActiveModel`: validates the
//! provider against the registry, normalizes the base URL, stores
//! `llm_config` with the provider id as `provider` and clears `apiKey` so the
//! vault/env resolver supplies the credential.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use be_secrets::SecretVault;
use serde_json::{json, Map, Value};

use crate::model_settings::ModelSettingsService;

const LLM_CONFIG_KEY: &str = "llm_config";

#[derive(Clone)]
struct LlmState {
    db: JddsDb,
    model_settings: ModelSettingsService,
}

pub fn build_llm_router(db: JddsDb, vault: SecretVault) -> Router {
    let model_settings = ModelSettingsService::new(db.clone(), vault);
    Router::new()
        .route("/api/llm/active", post(set_active_model))
        .route(
            "/api/graph-runs/{run_id}/credentials",
            post(graph_run_credentials),
        )
        .with_state(LlmState { db, model_settings })
}

fn provider_base_url(id: &str) -> Option<&'static str> {
    Some(match id {
        "openai" => "https://api.openai.com/v1",
        "anthropic" => "https://api.anthropic.com/v1",
        "google" => "https://generativelanguage.googleapis.com/v1beta/openai",
        "deepseek" => "https://api.deepseek.com/v1",
        "groq" => "https://api.groq.com/openai/v1",
        "openrouter" => "https://openrouter.ai/api/v1",
        "opencode" => "https://opencode.ai/inference/openai/v1",
        "opencode-go" => "https://opencode.ai/inference/go/openai/v1",
        "mistral" => "https://api.mistral.ai/v1",
        "xai" => "https://api.x.ai/v1",
        "together" => "https://api.together.xyz/v1",
        "perplexity" => "https://api.perplexity.ai",
        "fireworks" => "https://api.fireworks.ai/inference/v1",
        "ollama" => "http://localhost:11434/v1",
        "ollama-cloud" => "https://ollama.com/v1",
        "lmstudio" => "http://localhost:1234/v1",
        "custom" => "https://api.openai.com/v1",
        _ => return None,
    })
}

fn normalize_base_url(raw: &str) -> Option<String> {
    let mut value = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'' || c == '`')
        .to_string();
    if value.is_empty() {
        return None;
    }
    let lower = value.to_lowercase();
    if lower.starts_with("bearer ") {
        value = value[7..].trim().to_string();
    }
    let lower = value.to_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        let host_part = value
            .split('/')
            .next()
            .unwrap_or("")
            .to_lowercase();
        let host_no_port = host_part.split(':').next().unwrap_or("");
        let is_local = matches!(host_no_port, "localhost" | "127.0.0.1" | "[::1]" | "::1")
            || host_part == "[::1]" || host_part.starts_with("[::1]:");
        value = format!("{}://{}", if is_local { "http" } else { "https" }, value);
    }
    while value.ends_with('/') {
        value.pop();
    }
    let lower = value.to_lowercase();
    if lower.ends_with("/chat/completions") {
        value.truncate(value.len() - "/chat/completions".len());
    }
    let rest = value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"))?;
    if rest.is_empty() || rest.starts_with('/') {
        return None;
    }
    Some(value)
}

fn parse_body(bytes: &Bytes) -> serde_json::Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| match v {
            Value::Object(map) => Some(map),
            _ => None,
        })
        .unwrap_or_default()
}

async fn set_active_model(State(state): State<LlmState>, body: Bytes) -> Response {
    let body = parse_body(&body);
    let provider_id = body
        .get("providerId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let raw_model = body
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("");
    if provider_id.is_empty() || raw_model.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok": false, "message": "providerId and model are required."})),
        )
            .into_response();
    }
    let Some(provider_base) = provider_base_url(&provider_id) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok": false, "message": "Unknown provider."})),
        )
            .into_response();
    };
    let model = raw_model.trim().to_string();
    let requested_base = body
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("");
    let base_url = if requested_base.trim().is_empty() {
        provider_base.to_string()
    } else {
        normalize_base_url(requested_base).unwrap_or_else(|| provider_base.to_string())
    };
    let connection_id = body
        .get("connectionId")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string());

    let mut cfg = state
        .db
        .get_config(LLM_CONFIG_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    cfg.remove("providerId");
    for stale_key in [
        "connectionId",
        "apiStyle",
        "apiKeyHeader",
        "apiKeyPrefix",
        "extraHeaders",
    ] {
        cfg.remove(stale_key);
    }
    cfg.insert("provider".into(), json!(provider_id));
    cfg.insert("baseUrl".into(), json!(base_url));
    cfg.insert("model".into(), json!(model));
    cfg.insert("apiKey".into(), json!(""));
    if let Some(cid) = connection_id {
        cfg.insert("connectionId".into(), json!(cid));
    }
    if let Err(err) = state
        .db
        .set_config(LLM_CONFIG_KEY, &Value::Object(cfg).to_string())
        .await
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"ok": false, "message": err.to_string()})),
        )
            .into_response();
    }
    crate::settings_api::invalidate_settings_cache();
    Json(json!({"ok": true, "message": format!("Using {model}")})).into_response()
}

async fn graph_run_credentials(
    State(state): State<LlmState>,
    Path(run_id): Path<String>,
) -> Response {
    if run_id.is_empty() || run_id.len() > 200 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "runId is required"})),
        )
            .into_response();
    }
    let resolved = state.model_settings.resolve(None, false, None).await;
    if resolved.get("provider").and_then(Value::as_str) == Some("mock") {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "no model provider is configured; configure one in Settings"})),
        )
            .into_response();
    }
    let mut settings = Map::new();
    for key in [
        "provider",
        "baseUrl",
        "apiKey",
        "model",
        "contextWindow",
        "privacyMode",
        "apiKeyHeader",
        "apiKeyPrefix",
        "extraHeaders",
    ] {
        if let Some(value) = resolved.get(key) {
            if !value.is_null() {
                settings.insert(key.to_string(), value.clone());
            }
        }
    }
    let mut resp = Json(json!({"modelSettings": Value::Object(settings)})).into_response();
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn active_model_validates_provider_and_stores_config() {
        let path = std::env::temp_dir().join(format!(
            "be-llm-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        let vault = be_secrets::SecretVault::new(std::sync::Arc::new(
            be_secrets::MemorySecretStore::new(),
        ));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_llm_router(db.clone(), vault);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let missing = client
            .post(format!("{base}/api/llm/active"))
            .json(&json!({"providerId": "openai", "model": "  "}))
            .send().await.unwrap();
        assert_eq!(missing.status(), StatusCode::BAD_REQUEST);

        let unknown = client
            .post(format!("{base}/api/llm/active"))
            .json(&json!({"providerId": "nope", "model": "m"}))
            .send().await.unwrap();
        assert_eq!(unknown.status(), StatusCode::BAD_REQUEST);

        let ok: Value = client
            .post(format!("{base}/api/llm/active"))
            .json(&json!({"providerId": "deepseek", "model": " deepseek-chat ", "connectionId": "c1"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(ok["ok"], true);
        assert_eq!(ok["message"], "Using deepseek-chat");

        let stored: Value = serde_json::from_str(
            &db.get_config("llm_config").await.unwrap().unwrap(),
        )
        .unwrap();
        assert_eq!(stored["provider"], "deepseek");
        assert_eq!(stored["baseUrl"], "https://api.deepseek.com/v1");
        assert_eq!(stored["model"], "deepseek-chat");
        assert_eq!(stored["apiKey"], "");
        assert_eq!(stored["connectionId"], "c1");
        assert!(stored.get("providerId").is_none());

        let custom: Value = client
            .post(format!("{base}/api/llm/active"))
            .json(&json!({"providerId": "custom", "model": "m2", "baseUrl": "http://localhost:1234/v1/chat/completions/"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(custom["ok"], true);
        let stored: Value = serde_json::from_str(
            &db.get_config("llm_config").await.unwrap().unwrap(),
        )
        .unwrap();
        assert_eq!(stored["baseUrl"], "http://localhost:1234/v1");

        let creds_resp = client
            .post(format!("{base}/api/graph-runs/run_1/credentials"))
            .send().await.unwrap();
        assert_eq!(creds_resp.status(), StatusCode::OK);
        assert_eq!(creds_resp.headers().get("cache-control").unwrap(), "no-store");
        let creds: Value = creds_resp.json().await.unwrap();
        assert_eq!(creds["modelSettings"]["provider"], "custom");
        assert_eq!(creds["modelSettings"]["model"], "m2");
        assert_eq!(creds["modelSettings"]["baseUrl"], "http://localhost:1234/v1");
        assert!(creds["modelSettings"].get("privacyMode").is_some());

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
