//! Sprint 2 native Rust routes composing `be-db` + `be-secrets`:
//! - `GET / POST /api/setup` (matching `onboarding_v1` / `data_source_prefs_v1`)
//! - `GET /api/settings` (unified non-secret snapshot + legacy vault detection)
//! - `POST /api/llm/active` (switch active provider/model without re-entering keys)

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use be_db::JddsDb;
use be_secrets::SecretVault;
use serde::Deserialize;
use serde_json::{json, Value};

const ONBOARDING_KEY: &str = "onboarding_v1";
const SOURCE_PREFS_KEY: &str = "data_source_prefs_v1";
const LLM_CONFIG_KEY: &str = "llm_config";
const PRIVACY_CONFIG_KEY: &str = "privacy_config";
const LEGACY_VAULT_KEY: &str = "provider_keys_v1";

#[derive(Clone)]
pub struct SettingsState {
    pub db: JddsDb,
    pub vault: SecretVault,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetupCompleteBody {
    mode: Option<String>,
    sources: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmActiveBody {
    provider_id: Option<String>,
    model: Option<String>,
    base_url: Option<String>,
    connection_id: Option<String>,
}

pub fn build_settings_router(db: JddsDb, vault: SecretVault) -> Router {
    let state = SettingsState { db, vault };
    Router::new()
        .route("/api/setup", get(get_setup).post(post_setup))
        .route("/api/settings", get(get_settings))
        .route("/api/llm/active", post(post_llm_active))
        .with_state(state)
}

async fn read_json_key(db: &JddsDb, key: &str) -> Option<Value> {
    let raw = db.get_config(key).await.ok()??;
    serde_json::from_str(&raw).ok()
}

async fn get_setup(State(state): State<SettingsState>) -> impl IntoResponse {
    let existing = read_json_key(&state.db, ONBOARDING_KEY).await;
    let completed = existing
        .as_ref()
        .and_then(|v| v.get("completed"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let mode = existing
        .as_ref()
        .and_then(|v| v.get("mode"))
        .and_then(|v| v.as_str())
        .unwrap_or("personal");
    let is_new = existing.is_none();

    let sources = read_json_key(&state.db, SOURCE_PREFS_KEY)
        .await
        .and_then(|v| v.get("sources").cloned())
        .unwrap_or_else(|| json!({}));

    let keys = state.vault.list_status().unwrap_or_default();
    let legacy_vault_present = state
        .db
        .get_config(LEGACY_VAULT_KEY)
        .await
        .ok()
        .flatten()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    (
        StatusCode::OK,
        Json(json!({
            "completed": completed,
            "mode": mode,
            "isNewInstall": is_new,
            "sources": sources,
            "keys": keys,
            "authRequired": false,
            "legacyVaultPresent": legacy_vault_present,
        })),
    )
}

async fn post_setup(
    State(state): State<SettingsState>,
    Json(body): Json<SetupCompleteBody>,
) -> impl IntoResponse {
    let mode = body
        .mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("personal");

    let onboarding = json!({
        "completed": true,
        "mode": mode,
    });
    if let Err(err) = state
        .db
        .set_config(ONBOARDING_KEY, &onboarding.to_string())
        .await
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": err.to_string() })),
        );
    }

    if let Some(sources) = body.sources {
        let prefs = json!({ "sources": sources });
        if let Err(err) = state
            .db
            .set_config(SOURCE_PREFS_KEY, &prefs.to_string())
            .await
        {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": err.to_string() })),
            );
        }
    }

    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "completed": true,
            "mode": mode,
        })),
    )
}

async fn get_settings(State(state): State<SettingsState>) -> impl IntoResponse {
    let onboarding = read_json_key(&state.db, ONBOARDING_KEY)
        .await
        .unwrap_or_else(|| json!({ "completed": false, "mode": "personal" }));
    let llm_config = read_json_key(&state.db, LLM_CONFIG_KEY).await;
    let privacy = read_json_key(&state.db, PRIVACY_CONFIG_KEY)
        .await
        .unwrap_or_else(|| json!({ "localModelsOnly": false }));
    let keys = state.vault.list_status().unwrap_or_default();
    let legacy_vault_present = state
        .db
        .get_config(LEGACY_VAULT_KEY)
        .await
        .ok()
        .flatten()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    (
        StatusCode::OK,
        Json(json!({
            "onboarding": onboarding,
            "llmConfig": llm_config,
            "privacy": privacy,
            "keys": keys,
            "legacyVaultPresent": legacy_vault_present,
            "authEnabled": false,
        })),
    )
}

async fn post_llm_active(
    State(state): State<SettingsState>,
    Json(body): Json<LlmActiveBody>,
) -> impl IntoResponse {
    let provider_id = body.provider_id.unwrap_or_default().trim().to_string();
    let model = body.model.unwrap_or_default().trim().to_string();
    if provider_id.is_empty() || model.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "ok": false,
                "message": "providerId and model are required."
            })),
        );
    }

    let mut cfg = read_json_key(&state.db, LLM_CONFIG_KEY)
        .await
        .unwrap_or_else(|| json!({}));
    if let Some(obj) = cfg.as_object_mut() {
        obj.insert("providerId".into(), json!(provider_id));
        obj.insert("model".into(), json!(model));
        if let Some(url) = body.base_url.filter(|s| !s.trim().is_empty()) {
            obj.insert("baseUrl".into(), json!(url.trim()));
        }
        if let Some(cid) = body.connection_id.filter(|s| !s.trim().is_empty()) {
            obj.insert("connectionId".into(), json!(cid.trim()));
        }
    }

    match state.db.set_config(LLM_CONFIG_KEY, &cfg.to_string()).await {
        Ok(()) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "providerId": provider_id,
                "model": model,
            })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "message": err.to_string() })),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_secrets::MemorySecretStore;
    use std::sync::Arc;
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("be-settings-test-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        (db, path)
    }

    fn cleanup_temp_db(path: &std::path::Path) {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    #[tokio::test]
    async fn setup_settings_and_llm_active_round_trip_without_secret_leaks() {
        let (db, db_path) = temp_db().await;
        db.set_config(LEGACY_VAULT_KEY, "{\"ciphertext\":\"secret\"}")
            .await
            .unwrap();
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));
        let app = build_settings_router(db.clone(), vault);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        // 1. Fresh DB reports incomplete + legacy vault present.
        let s1 = client
            .get(format!("{base}/api/setup"))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(s1["completed"], false);
        assert_eq!(s1["legacyVaultPresent"], true);

        // 2. Complete onboarding.
        let p = client
            .post(format!("{base}/api/setup"))
            .json(&json!({ "mode": "personal", "sources": { "us": true } }))
            .send()
            .await
            .unwrap();
        assert_eq!(p.status(), 200);

        // 3. Switch active model.
        let m = client
            .post(format!("{base}/api/llm/active"))
            .json(&json!({ "providerId": "openai", "model": "gpt-4o-mini" }))
            .send()
            .await
            .unwrap();
        assert_eq!(m.status(), 200);

        // 4. Settings snapshot reflects changes and never exposes legacy ciphertext.
        let text = client
            .get(format!("{base}/api/settings"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(text.contains("gpt-4o-mini"));
        assert!(!text.contains("ciphertext"));

        server.abort();
        db.pool().close().await;
        drop(db);
        cleanup_temp_db(&db_path);
    }
}
