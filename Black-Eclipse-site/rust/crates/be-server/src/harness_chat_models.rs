//! Native `GET /api/harness/chat/models` — composer model selector options:
//! active provider/model, every declared provider preset with available/keyless
//! state, merged runtime catalog + durable discovered + served model lists, and
//! newest-first recency ordering. Mirrors the former Next route.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use be_secrets::SecretVault;
use serde_json::{json, Value};
use sqlx::Row;

use crate::harness_models::{
    py_get_json_timeout, read_discovered_snapshot, sort_newest_first,
};
use crate::model_settings::{is_local_url, ModelSettingsService};

const CHAT_MODELS_TTL: Duration = Duration::from_secs(15);
const PY_MODELS_TIMEOUT: Duration = Duration::from_millis(1_500);

fn chat_models_cache() -> &'static Mutex<Option<(Instant, Value)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// Clear the short-lived `/api/harness/chat/models` cache when LLM config or
/// provider keys are updated.
pub(crate) fn invalidate_chat_models_cache() {
    if let Ok(mut guard) = chat_models_cache().lock() {
        *guard = None;
    }
}

#[derive(Clone, Copy)]
struct Preset {
    id: &'static str,
    name: &'static str,
    base_url: &'static str,
    model: &'static str,
    env_var: Option<&'static str>,
    keyless: bool,
}

/// Mirrors `LLM_PRESETS` (derived from `PROVIDERS` in `providers/registry.ts`).
const PRESETS: &[Preset] = &[
    Preset { id: "openai", name: "OpenAI", base_url: "https://api.openai.com/v1", model: "gpt-4o-mini", env_var: Some("OPENAI_API_KEY"), keyless: false },
    Preset { id: "anthropic", name: "Anthropic", base_url: "https://api.anthropic.com/v1", model: "claude-3-5-sonnet-latest", env_var: Some("ANTHROPIC_API_KEY"), keyless: false },
    Preset { id: "google", name: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.0-flash", env_var: Some("GEMINI_API_KEY"), keyless: false },
    Preset { id: "deepseek", name: "DeepSeek", base_url: "https://api.deepseek.com/v1", model: "deepseek-chat", env_var: Some("DEEPSEEK_API_KEY"), keyless: false },
    Preset { id: "groq", name: "Groq", base_url: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", env_var: Some("GROQ_API_KEY"), keyless: false },
    Preset { id: "openrouter", name: "OpenRouter", base_url: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini", env_var: Some("OPENROUTER_API_KEY"), keyless: false },
    Preset { id: "opencode", name: "OpenCode Zen", base_url: "https://opencode.ai/inference/openai/v1", model: "glm-5.3", env_var: Some("OPENCODE_API_KEY"), keyless: false },
    Preset { id: "opencode-go", name: "OpenCode Go", base_url: "https://opencode.ai/inference/go/openai/v1", model: "deepseek-v4.1-flash", env_var: Some("OPENCODE_GO_API_KEY"), keyless: false },
    Preset { id: "mistral", name: "Mistral", base_url: "https://api.mistral.ai/v1", model: "mistral-large-latest", env_var: Some("MISTRAL_API_KEY"), keyless: false },
    Preset { id: "xai", name: "xAI Grok", base_url: "https://api.x.ai/v1", model: "grok-2-latest", env_var: Some("XAI_API_KEY"), keyless: false },
    Preset { id: "together", name: "Together AI", base_url: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo", env_var: Some("TOGETHER_API_KEY"), keyless: false },
    Preset { id: "perplexity", name: "Perplexity", base_url: "https://api.perplexity.ai", model: "sonar", env_var: Some("PERPLEXITY_API_KEY"), keyless: false },
    Preset { id: "fireworks", name: "Fireworks AI", base_url: "https://api.fireworks.ai/inference/v1", model: "accounts/fireworks/models/llama-v3p3-70b-instruct", env_var: Some("FIREWORKS_API_KEY"), keyless: false },
    Preset { id: "ollama", name: "Ollama (local)", base_url: "http://localhost:11434/v1", model: "llama3.1", env_var: Some("OLLAMA_BASE_URL"), keyless: true },
    Preset { id: "ollama-cloud", name: "Ollama Cloud", base_url: "https://ollama.com/v1", model: "gemma4:31b", env_var: Some("OLLAMA_API_KEY"), keyless: false },
    Preset { id: "lmstudio", name: "LM Studio (local)", base_url: "http://localhost:1234/v1", model: "local-model", env_var: None, keyless: true },
    Preset { id: "custom", name: "Custom / other", base_url: "https://api.openai.com/v1", model: "gpt-4o-mini", env_var: Some("CUSTOM_LLM_API_KEY"), keyless: true },
];

#[derive(Clone)]
struct ChatModelsState {
    db: JddsDb,
    python_base: String,
    vault: SecretVault,
}

pub fn build_chat_models_router(
    db: JddsDb,
    python_base: impl Into<String>,
    vault: SecretVault,
) -> Router {
    Router::new()
        .route("/api/harness/chat/models", get(get_chat_models))
        .with_state(ChatModelsState {
            db,
            python_base: python_base.into(),
            vault,
        })
}

fn preset_for(provider: &str) -> Option<&'static Preset> {
    PRESETS.iter().find(|p| p.id == provider)
}

fn preset_for_base_url(base_url: &str) -> Option<&'static Preset> {
    let normalized = base_url.trim_end_matches('/');
    if normalized.is_empty() {
        return None;
    }
    PRESETS.iter().find(|p| {
        let preset_url = p.base_url.trim_end_matches('/');
        if preset_url == normalized {
            return true;
        }
        p.local_for_match() && preset_url.strip_suffix("/v1").unwrap_or(preset_url) == normalized
    })
}

impl Preset {
    fn local_for_match(&self) -> bool {
        self.id != "custom" && (self.id == "ollama" || self.id == "lmstudio")
    }
}

fn custom_connection_key_env_var(connection_id: &str) -> String {
    let cleaned: String = connection_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    format!("CUSTOM_LLM_KEY_{}", cleaned.to_uppercase())
}

/// Mirrors `llmKeyEnvVar` in `settings.ts`.
pub(crate) fn llm_key_env_var(
    base_url: &str,
    provider: &str,
    connection_id: Option<&str>,
) -> Option<String> {
    if provider == "custom" {
        if let Some(id) = connection_id.filter(|s| !s.is_empty()) {
            return Some(custom_connection_key_env_var(id));
        }
    }
    let named = if !provider.is_empty()
        && provider != "custom"
        && provider != "auto"
        && provider != "mock"
    {
        preset_for(provider)
    } else {
        None
    };
    if let Some(p) = named {
        if let Some(env_var) = p.env_var {
            if !p.keyless {
                return Some(env_var.to_string());
            }
        }
    }
    if let Some(preset) = preset_for_base_url(base_url) {
        if let Some(env_var) = preset.env_var {
            if !preset.keyless && provider != "custom" {
                return Some(env_var.to_string());
            }
        }
    }
    if provider == "custom" || (!base_url.is_empty() && !is_local_url(base_url)) {
        return Some("CUSTOM_LLM_API_KEY".to_string());
    }
    None
}

fn add_unique(list: &mut Vec<String>, value: &str) {
    if !value.is_empty() && !list.iter().any(|v| v == value) {
        list.push(value.to_string());
    }
}

async fn active_config(state: &ChatModelsState) -> (Value, bool, Option<String>) {
    let service = ModelSettingsService::new(state.db.clone(), state.vault.clone());
    let resolved = service.resolve(None, false, None).await;
    let raw_cfg: Option<String> = sqlx::query("SELECT value FROM SystemConfig WHERE key = 'llm_config'")
        .fetch_optional(state.db.pool())
        .await
        .ok()
        .flatten()
        .and_then(|row| row.get::<Option<String>, _>("value"));
    let raw_json: Value = raw_cfg
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .unwrap_or_else(|| json!({}));
    let connection_id = raw_json
        .get("connectionId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let provider = resolved
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("openai")
        .to_string();
    let model = resolved
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let base_url = resolved
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let api_key = resolved
        .get("apiKey")
        .and_then(Value::as_str)
        .unwrap_or("");
    let active_has_key = !api_key.trim().is_empty();
    let mut active = serde_json::Map::new();
    active.insert("provider".into(), json!(provider));
    active.insert("model".into(), json!(model));
    active.insert("baseUrl".into(), json!(base_url));
    if let Some(cid) = connection_id.clone() {
        active.insert("connectionId".into(), json!(cid));
    }
    (Value::Object(active), active_has_key, connection_id)
}

/// Pre-warm `/api/harness/chat/models` on server startup so the composer's
/// model picker gets an instant (< 5 ms) cache hit on launch.
pub async fn warm_chat_models(db: JddsDb, python_base: String, vault: SecretVault) {
    let state = ChatModelsState {
        db,
        python_base,
        vault,
    };
    let payload = build_chat_models_payload(&state).await;
    if let Ok(mut guard) = chat_models_cache().lock() {
        *guard = Some((Instant::now(), payload));
    }
}

async fn get_chat_models(State(state): State<ChatModelsState>) -> Response {
    if let Ok(guard) = chat_models_cache().lock() {
        if let Some((at, payload)) = guard.as_ref() {
            if at.elapsed() < CHAT_MODELS_TTL {
                return Json(payload.clone()).into_response();
            }
            let stale = payload.clone();
            drop(guard);
            let bg_state = state.clone();
            tokio::spawn(async move {
                let fresh = build_chat_models_payload(&bg_state).await;
                if let Ok(mut g) = chat_models_cache().lock() {
                    *g = Some((Instant::now(), fresh));
                }
            });
            return Json(stale).into_response();
        }
    }
    let payload = build_chat_models_payload(&state).await;
    if let Ok(mut guard) = chat_models_cache().lock() {
        *guard = Some((Instant::now(), payload.clone()));
    }
    Json(payload).into_response()
}

async fn build_chat_models_payload(state: &ChatModelsState) -> Value {
    // Run SQLite reads and Python catalog fetches IN PARALLEL with a short
    // timeout so a cold/busy Python sidecar never stalls the composer picker.
    let (
        (active, active_has_key, active_connection_id),
        (mut discovered_by_provider, served_snapshot),
        catalog_res,
        runtime_res,
        stored_keys_map,
    ) = tokio::join!(
        active_config(state),
        read_discovered_snapshot(&state.db),
        py_get_json_timeout(&state.python_base, "/models", PY_MODELS_TIMEOUT),
        py_get_json_timeout(&state.python_base, "/model-runtime/models", PY_MODELS_TIMEOUT),
        async {
            let mut map = HashMap::<String, bool>::new();
            for row in crate::provider_vault::list_provider_key_status(&state.db).await {
                if let Some(env_var) = row.get("envVar").and_then(Value::as_str) {
                    if row.get("configured").and_then(Value::as_bool) == Some(true) {
                        map.insert(env_var.to_string(), true);
                    }
                }
            }
            map
        },
    );
    let active_provider = active
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let active_model = active
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let active_base_url = active
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let catalog: Vec<Value> = catalog_res
        .ok()
        .and_then(|body| body.get("providers").and_then(Value::as_array).cloned())
        .unwrap_or_default();
    let mut catalog_by_id: HashMap<String, Value> = HashMap::new();
    for entry in catalog {
        if let Some(id) = entry.get("id").and_then(Value::as_str) {
            catalog_by_id.insert(id.to_string(), entry);
        }
    }
    let active_context_window = catalog_by_id
        .get(&active_provider)
        .and_then(|entry| {
            entry
                .get("modelWindows")
                .and_then(|windows| windows.get(&active_model))
                .and_then(Value::as_u64)
                .or_else(|| entry.get("contextWindow").and_then(Value::as_u64))
        });

    let mut fresh_by_provider: HashMap<String, Vec<String>> = HashMap::new();
    let mut served_by_provider: HashMap<String, Vec<String>> = HashMap::new();
    for (id, ids) in &served_snapshot {
        if !ids.is_empty() {
            fresh_by_provider.insert(id.clone(), ids.clone());
        }
        let list = served_by_provider.entry(id.clone()).or_default();
        for model in ids {
            add_unique(list, model);
        }
    }
    if let Ok(runtime) = runtime_res {
        if let Some(models) = runtime.get("models").and_then(Value::as_array) {
            for model in models {
                let Some(provider_id) = model.get("providerId").and_then(Value::as_str) else {
                    continue;
                };
                let Some(id) = model
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                let list = discovered_by_provider
                    .entry(provider_id.to_string())
                    .or_default();
                if !list.iter().any(|m| m == id) {
                    list.push(id.to_string());
                }
                if model
                    .get("metadata")
                    .and_then(|m| m.get("dynamic"))
                    .and_then(Value::as_bool)
                    == Some(true)
                {
                    let served = served_by_provider
                        .entry(provider_id.to_string())
                        .or_default();
                    add_unique(served, id);
                }
            }
        }
    }

    let mut providers: Vec<Value> = Vec::new();
    for preset in PRESETS {
        let cat = catalog_by_id.get(preset.id);
        let declared: Vec<String> = cat
            .and_then(|c| c.get("models"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| vec![preset.model.to_string()]);
        let is_active = preset.id == active_provider;
        let mut combined: Vec<String> = Vec::new();
        if is_active && !active_model.is_empty() {
            add_unique(&mut combined, &active_model);
        }
        // Fresh served ids lead, but a partial served snapshot must NEVER hide
        // the rest of the accumulated catalog (OpenCode Go's connect probe once
        // saved only kimi-k3, hiding every other model from the picker).
        if let Some(fresh) = fresh_by_provider.get(preset.id) {
            for m in fresh {
                add_unique(&mut combined, m);
            }
        }
        if let Some(discovered) = discovered_by_provider.get(preset.id) {
            for m in discovered {
                add_unique(&mut combined, m);
            }
        }
        for m in &declared {
            add_unique(&mut combined, m);
        }
        let models = sort_newest_first(combined);

        let mut available = preset.keyless || (is_active && active_has_key);
        if !available {
            let env_var = if is_active {
                let base = if !active_base_url.is_empty() {
                    active_base_url.as_str()
                } else {
                    preset.base_url
                };
                llm_key_env_var(base, &active_provider, active_connection_id.as_deref())
                    .or_else(|| preset.env_var.map(str::to_string))
            } else {
                preset.env_var.map(str::to_string)
            };
            if let Some(env_var) = env_var {
                available = stored_keys_map.get(&env_var).copied().unwrap_or(false);
                if !available {
                    available = match state.vault.resolve(&env_var) {
                        Ok((Some(value), _)) => !value.trim().is_empty(),
                        _ => false,
                    };
                }
            }
        }

        let base_url = if is_active && !active_base_url.is_empty() {
            active_base_url.clone()
        } else {
            preset.base_url.to_string()
        };
        let dynamic_discovery = cat
            .and_then(|c| c.get("dynamicDiscovery"))
            .map(|v| match v {
                Value::Bool(b) => *b,
                Value::Null => false,
                Value::Number(n) => n.as_f64().map(|f| f != 0.0).unwrap_or(false),
                Value::String(s) => !s.is_empty(),
                _ => true,
            })
            .unwrap_or(false);
        let context_window = cat
            .and_then(|c| c.get("contextWindow"))
            .cloned()
            .unwrap_or(Value::Null);
        let model_windows = cat
            .and_then(|c| c.get("modelWindows"))
            .cloned()
            .unwrap_or_else(|| json!({}));
        providers.push(json!({
            "id": preset.id,
            "label": preset.name,
            "baseUrl": base_url,
            "keyless": preset.keyless,
            "envVar": preset.env_var,
            "dynamicDiscovery": dynamic_discovery,
            "available": available,
            "models": models,
            "served": served_by_provider.get(preset.id).cloned().unwrap_or_default(),
            "contextWindow": context_window,
            "modelWindows": model_windows,
        }));
    }

    json!({
        "success": true,
        "active": active,
        "activeContextWindow": active_context_window,
        "providers": providers
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_secrets::MemorySecretStore;
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[test]
    fn resolves_key_env_vars_like_settings() {
        assert_eq!(
            llm_key_env_var("https://proxy.example/v1", "custom", Some("my-conn")),
            Some("CUSTOM_LLM_KEY_MY_CONN".to_string())
        );
        assert_eq!(
            llm_key_env_var("https://regional.example/v1", "openai", None),
            Some("OPENAI_API_KEY".to_string())
        );
        assert_eq!(
            llm_key_env_var("http://localhost:11434", "auto", None),
            None
        );
        assert_eq!(
            llm_key_env_var("https://my-gateway.example/v1", "auto", None),
            Some("CUSTOM_LLM_API_KEY".to_string())
        );
    }

    #[tokio::test]
    async fn chat_models_merges_runtime_catalog_and_discovered_snapshot() {
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new()
            .route(
                "/models",
                get(|| async {
                    Json(json!({"success": true, "providers": [
                        {"id": "openai", "models": ["gpt-4o-mini", "gpt-4.1"], "dynamicDiscovery": true},
                        {"id": "ollama", "models": []}
                    ]}))
                }),
            )
            .route(
                "/model-runtime/models",
                get(|| async {
                    Json(json!({"success": true, "models": [
                        {"providerId": "openai", "id": "gpt-5-mini", "metadata": {"dynamic": true}},
                        {"providerId": "ollama", "id": "qwen2.5", "metadata": {"dynamic": true}}
                    ]}))
                }),
            );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });

        let path = std::env::temp_dir().join(format!(
            "be-chat-models-test-{}-{}.db",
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
        let configs = [
            (
                "llm_config",
                json!({
                    "provider": "openai",
                    "baseUrl": "https://api.openai.com/v1",
                    "model": "gpt-5",
                    "apiKey": "sk-test"
                })
                .to_string(),
            ),
            (
                "discovered_models_v1",
                json!({
                    "providers": {"openai": ["gpt-4.1"]},
                    "served": {"openai": ["gpt-4.1"], "ollama": ["qwen2.5"]},
                    "updatedAt": "t"
                })
                .to_string(),
            ),
        ];
        for (k, v) in configs {
            sqlx::query("INSERT INTO SystemConfig (key, value) VALUES (?1, ?2)")
                .bind(k)
                .bind(v)
                .execute(db.pool())
                .await
                .unwrap();
        }
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_chat_models_router(db.clone(), format!("http://{py_addr}"), vault);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let body: Value = crate::safe_http::shared_client()
            .get(format!("http://{addr}/api/harness/chat/models"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["success"], true);
        assert_eq!(body["active"]["provider"], "openai");
        assert_eq!(body["active"]["model"], "gpt-5");
        let providers = body["providers"].as_array().unwrap();
        assert_eq!(providers.len(), PRESETS.len());
        let openai = providers.iter().find(|p| p["id"] == "openai").unwrap();
        assert_eq!(openai["label"], "OpenAI");
        assert_eq!(openai["available"], true);
        assert_eq!(openai["dynamicDiscovery"], true);
        assert_eq!(openai["envVar"], "OPENAI_API_KEY");
        // The accumulated catalog is unioned with the fresh served snapshot, so
        // a partial served list never hides other discovered models.
        let openai_models = openai["models"].as_array().unwrap();
        assert!(openai_models.iter().any(|m| m == "gpt-5"));
        assert!(openai_models.iter().any(|m| m == "gpt-4.1"));
        assert!(openai_models.iter().any(|m| m == "gpt-4o-mini"));
        assert!(openai_models.iter().any(|m| m == "gpt-5-mini"));
        assert_eq!(openai["served"], json!(["gpt-4.1", "gpt-5-mini"]));
        let ollama = providers.iter().find(|p| p["id"] == "ollama").unwrap();
        assert_eq!(ollama["keyless"], true);
        assert_eq!(ollama["available"], true);
        assert_eq!(ollama["models"], json!(["qwen2.5", "llama3.1"]));
        assert_eq!(ollama["served"], json!(["qwen2.5"]));
        let lmstudio = providers.iter().find(|p| p["id"] == "lmstudio").unwrap();
        assert_eq!(lmstudio["envVar"], Value::Null);
        assert_eq!(lmstudio["keyless"], true);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
