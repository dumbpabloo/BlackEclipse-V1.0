//! Resolve the operator's LLM settings for Python runtime requests.
//!
//! The Rust front door owns `jdds.db` and the OS credential vault, so it builds
//! the same `modelSettings` payload the deleted Next.js wrappers used to resolve
//! (`src/lib/settings.ts::getLLMConfig` + `modelAuthFields` + run-service).
//! Secrets are only placed in the forwarded JSON body, never logged.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use be_db::JddsDb;
use be_secrets::SecretVault;
use serde_json::{json, Value};

const SETTINGS_CACHE_TTL: Duration = Duration::from_secs(30);
static SETTINGS_GENERATION: AtomicU64 = AtomicU64::new(0);

/// Bump the model-settings cache generation so every live `ModelSettingsService`
/// re-resolves from JDdS + OS vault on its next call.
pub(crate) fn bump_model_settings_generation() {
    SETTINGS_GENERATION.fetch_add(1, Ordering::Relaxed);
}

#[derive(Clone)]
pub struct ModelSettingsService {
    db: JddsDb,
    vault: SecretVault,
    default_cache: Arc<Mutex<Option<(u64, Instant, Value)>>>,
}

impl ModelSettingsService {
    pub fn new(db: JddsDb, vault: SecretVault) -> Self {
        Self {
            db,
            vault,
            default_cache: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn resolve(
        &self,
        model_override: Option<&str>,
        coding_role: bool,
        provider_override: Option<&str>,
    ) -> Value {
        let is_default_lookup = model_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
            && !coding_role
            && provider_override
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none();
        let generation = SETTINGS_GENERATION.load(Ordering::Relaxed);
        if is_default_lookup {
            if let Ok(guard) = self.default_cache.lock() {
                if let Some((cached_gen, at, val)) = guard.as_ref() {
                    if *cached_gen == generation && at.elapsed() < SETTINGS_CACHE_TTL {
                        return val.clone();
                    }
                }
            }
        }
        let cfg = self
            .db
            .get_config("llm_config")
            .await
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .unwrap_or_else(|| json!({}));

        let cfg_provider = cfg
            .get("provider")
            .and_then(Value::as_str)
            .unwrap_or("auto")
            .trim()
            .to_string();
        let mut base_url = cfg
            .get("baseUrl")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("https://api.openai.com/v1")
            .trim()
            .to_string();
        let mut model = cfg
            .get("model")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("gpt-4o-mini")
            .to_string();
        let mut api_key = cfg
            .get("apiKey")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let mut provider = cfg_provider.clone();

        // Environment fallbacks mirror readLLMConfigRaw() for provider "auto".
        if cfg_provider == "auto" {
            if let Ok(ollama) = std::env::var("OLLAMA_BASE_URL") {
                if !ollama.trim().is_empty() {
                    provider = "ollama".into();
                    base_url = format!("{}/v1", ollama.trim().trim_end_matches('/'));
                    model = std::env::var("OLLAMA_MODEL")
                        .ok()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| "llama3.1".into());
                    api_key = std::env::var("OLLAMA_API_KEY")
                        .ok()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| "ollama".into());
                }
            } else if std::env::var("ANTHROPIC_API_KEY")
                .ok()
                .is_some_and(|v| !v.trim().is_empty())
            {
                provider = "anthropic".into();
                base_url = std::env::var("ANTHROPIC_BASE_URL")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "https://api.anthropic.com".into());
                model = std::env::var("ANTHROPIC_MODEL")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "claude-sonnet-4-20250514".into());
                api_key = std::env::var("ANTHROPIC_API_KEY").unwrap_or_default();
            } else if std::env::var("OPENAI_API_KEY")
                .ok()
                .is_some_and(|v| !v.trim().is_empty())
            {
                provider = "openai".into();
                base_url = std::env::var("OPENAI_BASE_URL")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "https://api.openai.com/v1".into());
                model = std::env::var("OPENAI_MODEL")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "gpt-4o-mini".into());
                api_key = std::env::var("OPENAI_API_KEY").unwrap_or_default();
            } else {
                provider = "mock".into();
            }
        }

        let active_provider_id = resolve_provider_id(&provider, &base_url);
        let override_provider = provider_override
            .map(str::trim)
            .filter(|p| !p.is_empty());
        let provider_changed = override_provider
            .is_some_and(|p| p != active_provider_id);
        let resolved_provider = override_provider
            .map(str::to_string)
            .unwrap_or_else(|| active_provider_id.clone());
        let connection_id = if provider_changed {
            None
        } else {
            cfg.get("connectionId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        };
        if provider_changed {
            if let Some((default_url, default_model, _)) = provider_defaults(&resolved_provider) {
                if !default_url.is_empty() {
                    base_url = default_url.to_string();
                }
                if model_override.map(str::trim).filter(|s| !s.is_empty()).is_none()
                    && !default_model.is_empty()
                {
                    model = default_model.to_string();
                }
            }
            api_key.clear();
        }
        if api_key.is_empty() || api_key == "local" {
            if is_local_url(&base_url) {
                api_key = "local".into();
            } else {
                let key_env = if resolved_provider == "custom" && connection_id.is_some() {
                    Some(crate::provider_vault::custom_connection_key_env_var(
                        connection_id.unwrap_or(""),
                    ))
                } else {
                    key_env_var(&resolved_provider, &base_url).map(str::to_string)
                };
                if let Some(env_var) = key_env {
                    if let Ok((Some(v), _)) = self.vault.resolve(&env_var) {
                        api_key = v;
                    } else if let Some(v) =
                        crate::provider_vault::stored_provider_key(self.db.pool(), &env_var).await
                    {
                        api_key = v;
                    } else if !provider_changed
                        && env_var != "CUSTOM_LLM_API_KEY"
                        && connection_id.is_none()
                    {
                        if let Ok((Some(v), _)) = self.vault.resolve("CUSTOM_LLM_API_KEY") {
                            api_key = v;
                        } else if let Some(v) = crate::provider_vault::stored_provider_key(
                            self.db.pool(),
                            "CUSTOM_LLM_API_KEY",
                        )
                        .await
                        {
                            api_key = v;
                        }
                    }
                }
            }
        }

        let coding_model = cfg
            .get("codingModel")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty());
        let chosen_model = model_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                if coding_role {
                    coding_model.map(str::to_string)
                } else {
                    None
                }
            });
        let has_model_choice = chosen_model.is_some()
            || provider_override
                .map(str::trim)
                .is_some_and(|p| !p.is_empty());
        let chosen_model = chosen_model.unwrap_or(model);

        let privacy_mode = self.privacy_mode().await;

        let mut settings = json!({
            "provider": resolved_provider,
            "baseUrl": base_url,
            "apiKey": api_key,
            "model": chosen_model,
            "privacyMode": privacy_mode,
        });
        let obj = settings.as_object_mut().expect("model settings object");
        for (key, target) in [
            ("apiKeyHeader", "apiKeyHeader"),
            ("apiKeyPrefix", "apiKeyPrefix"),
            ("extraHeaders", "extraHeaders"),
            ("reasoningEffort", "reasoningEffort"),
            ("apiStyle", "apiStyle"),
        ] {
            if provider_changed && key != "reasoningEffort" {
                continue;
            }
            if let Some(v) = cfg.get(key).filter(|v| !v.is_null()) {
                obj.insert(target.to_string(), v.clone());
            }
        }
        if !provider_changed && provider == "custom" {
            if let Some(connection_id) = connection_id {
                if let Some(connection) =
                    crate::llm_connections::get_custom_connection(self.db.pool(), connection_id).await
                {
                    let (header, prefix) = crate::llm_connections::auth_for_connection(&connection);
                    obj.insert("apiKeyHeader".to_string(), json!(header));
                    obj.insert("apiKeyPrefix".to_string(), json!(prefix));
                    if let Some(extra) = connection.get("extraHeaders") {
                        if extra.is_object() {
                            obj.insert("extraHeaders".to_string(), extra.clone());
                        }
                    }
                }
            }
        }
        for key in ["temperature", "maxTokens"] {
            if let Some(v) = cfg.get(key).filter(|v| v.is_number()) {
                obj.insert(key.to_string(), v.clone());
            }
        }
        if !has_model_choice {
            if let Some(v) = cfg.get("contextWindow").filter(|v| v.is_number()) {
                obj.insert("contextWindow".to_string(), v.clone());
            }
        }
        if is_default_lookup {
            if let Ok(mut guard) = self.default_cache.lock() {
                *guard = Some((generation, Instant::now(), settings.clone()));
            }
        }
        settings
    }

    /// Resolve the `GET /api/harness/model-settings` contract for a scheduled
    /// run. Returns `Err(message)` for an unknown provider id.
    pub async fn model_settings_payload(
        &self,
        provider_id: Option<&str>,
        wanted_model: Option<&str>,
        wanted_base_url: Option<&str>,
    ) -> Result<Value, String> {
        let active = self.resolve(None, false, None).await;
        let active_id = active
            .get("provider")
            .and_then(Value::as_str)
            .unwrap_or("openai");
        let requested = provider_id.unwrap_or("").trim();
        let is_active = requested.is_empty() || requested == active_id;

        if is_active {
            let api_key = active
                .get("apiKey")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let mut out = json!({
                "provider": active_id,
                "model": wanted_model.filter(|s| !s.trim().is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| active.get("model").and_then(Value::as_str).unwrap_or("").to_string()),
                "baseUrl": wanted_base_url.filter(|s| !s.trim().is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| active.get("baseUrl").and_then(Value::as_str).unwrap_or("").to_string()),
                "apiKey": api_key,
                "vaultConfigured": api_key.is_some(),
                "vaultError": false,
                "privacyMode": active.get("privacyMode").cloned().unwrap_or_else(|| json!("off")),
            });
            if let Some(obj) = out.as_object_mut() {
                for key in ["apiKeyHeader", "apiKeyPrefix"] {
                    if let Some(value) = active.get(key).filter(|v| !v.is_null()) {
                        obj.insert(key.to_string(), value.clone());
                    }
                }
            }
            return Ok(out);
        }

        let Some((default_base_url, default_model, env_var)) = provider_defaults(requested) else {
            return Err(format!("unknown provider '{requested}'"));
        };
        let base_url = wanted_base_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(default_base_url)
            .to_string();
        let model = wanted_model
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(default_model)
            .to_string();
        let mut vault_error = false;
        let mut api_key = None;
        match self.vault.resolve(env_var) {
            Ok((Some(value), _)) if !value.trim().is_empty() => api_key = Some(value),
            Ok(_) => {}
            Err(_) => vault_error = true,
        }
        if api_key.is_none() {
            if let Some(stored) =
                crate::provider_vault::stored_provider_key(self.db.pool(), env_var).await
            {
                if !stored.trim().is_empty() {
                    api_key = Some(stored);
                    vault_error = false;
                }
            }
        }
        Ok(json!({
            "provider": requested,
            "model": model,
            "baseUrl": base_url,
            "apiKey": api_key,
            "vaultConfigured": api_key.is_some(),
            "vaultError": vault_error,
            "privacyMode": active.get("privacyMode").cloned().unwrap_or_else(|| json!("off")),
        }))
    }

    async fn privacy_mode(&self) -> &'static str {
        let stored = self
            .db
            .get_config("privacy_config")
            .await
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|v| v.get("localModelsOnly").and_then(Value::as_bool));
        match stored {
            Some(true) => "local-models",
            Some(false) => "off",
            None => match std::env::var("ECLIPSE_PRIVACY") {
                Ok(v) if matches!(v.trim().to_ascii_lowercase().as_str(), "local-models" | "local") => {
                    "local-models"
                }
                _ => "off",
            },
        }
    }
}

/// Resolve a provider id the way `resolveLLMProviderId` does for configured
/// values; `auto`/`mock` fall back to base-URL inference.
pub fn resolve_provider_id(provider: &str, base_url: &str) -> String {
    let p = provider.trim().to_ascii_lowercase();
    if !p.is_empty() && p != "auto" && p != "mock" {
        return p;
    }
    let url = base_url.to_ascii_lowercase();
    if is_local_url(&url) {
        return "ollama".into();
    }
    if url.contains("anthropic.com") {
        "anthropic".into()
    } else if url.contains("generativelanguage.googleapis.com") || url.contains("googleapis.com") {
        "google".into()
    } else if url.contains("groq.com") {
        "groq".into()
    } else if url.contains("deepseek.com") {
        "deepseek".into()
    } else if url.contains("mistral.ai") {
        "mistral".into()
    } else if url.contains("x.ai") {
        "xai".into()
    } else if url.contains("openrouter.ai") {
        "openrouter".into()
    } else if url.contains("opencode.ai") {
        if url.contains("/go/") {
            "opencode-go".into()
        } else {
            "opencode".into()
        }
    } else {
        "openai".into()
    }
}

pub fn is_local_url(raw: &str) -> bool {
    let url = raw.trim().to_ascii_lowercase();
    let Some(rest) = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
    else {
        return false;
    };
    let host = rest.split('/').next().unwrap_or("").split(':').next().unwrap_or("");
    matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "::1" | "0.0.0.0")
}

fn provider_defaults(provider: &str) -> Option<(&'static str, &'static str, &'static str)> {
    match provider {
        "openai" => Some(("https://api.openai.com/v1", "gpt-4o-mini", "OPENAI_API_KEY")),
        "anthropic" => Some(("https://api.anthropic.com", "claude-3-5-sonnet-latest", "ANTHROPIC_API_KEY")),
        "google" => Some(("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.0-flash", "GEMINI_API_KEY")),
        "groq" => Some(("https://api.groq.com/openai/v1", "llama-3.3-70b-versatile", "GROQ_API_KEY")),
        "deepseek" => Some(("https://api.deepseek.com/v1", "deepseek-chat", "DEEPSEEK_API_KEY")),
        "mistral" => Some(("https://api.mistral.ai/v1", "mistral-large-latest", "MISTRAL_API_KEY")),
        "xai" => Some(("https://api.x.ai/v1", "grok-2-latest", "XAI_API_KEY")),
        "openrouter" => Some(("https://openrouter.ai/api/v1", "openai/gpt-4o-mini", "OPENROUTER_API_KEY")),
        "opencode" => Some(("https://opencode.ai/inference/openai/v1", "glm-5.3", "OPENCODE_API_KEY")),
        "opencode-go" => Some(("https://opencode.ai/inference/go/openai/v1", "deepseek-v4.1-flash", "OPENCODE_GO_API_KEY")),
        "ollama" => Some(("http://localhost:11434/v1", "llama3.1", "OLLAMA_API_KEY")),
        "ollama-cloud" => Some(("https://ollama.com/v1", "gemma4:31b", "OLLAMA_API_KEY")),
        "lmstudio" => Some(("http://localhost:1234/v1", "local-model", "LMSTUDIO_API_KEY")),
        "together" => Some(("https://api.together.xyz/v1", "meta-llama/Llama-3.3-70B-Instruct-Turbo", "TOGETHER_API_KEY")),
        "perplexity" => Some(("https://api.perplexity.ai", "sonar", "PERPLEXITY_API_KEY")),
        "fireworks" => Some(("https://api.fireworks.ai/inference/v1", "accounts/fireworks/models/llama-v3p3-70b-instruct", "FIREWORKS_API_KEY")),
        "custom" => Some(("", "", "CUSTOM_LLM_API_KEY")),
        _ => None,
    }
}

fn key_env_var(provider: &str, base_url: &str) -> Option<&'static str> {
    match provider {
        "openai" => Some("OPENAI_API_KEY"),
        "anthropic" => Some("ANTHROPIC_API_KEY"),
        "google" | "gemini" => Some("GEMINI_API_KEY"),
        "groq" => Some("GROQ_API_KEY"),
        "deepseek" => Some("DEEPSEEK_API_KEY"),
        "mistral" => Some("MISTRAL_API_KEY"),
        "xai" => Some("XAI_API_KEY"),
        "openrouter" => Some("OPENROUTER_API_KEY"),
        "opencode" => Some("OPENCODE_API_KEY"),
        "opencode-go" => Some("OPENCODE_GO_API_KEY"),
        "together" => Some("TOGETHER_API_KEY"),
        "perplexity" => Some("PERPLEXITY_API_KEY"),
        "fireworks" => Some("FIREWORKS_API_KEY"),
        "ollama-cloud" => Some("OLLAMA_API_KEY"),
        "custom" => Some("CUSTOM_LLM_API_KEY"),
        _ => {
            let url = base_url.to_ascii_lowercase();
            if url.contains("openrouter.ai") {
                Some("OPENROUTER_API_KEY")
            } else if url.contains("opencode.ai") && url.contains("/go/") {
                Some("OPENCODE_GO_API_KEY")
            } else if url.contains("opencode.ai") {
                Some("OPENCODE_API_KEY")
            } else if url.contains("anthropic.com") {
                Some("ANTHROPIC_API_KEY")
            } else if url.contains("groq.com") {
                Some("GROQ_API_KEY")
            } else if url.contains("deepseek.com") {
                Some("DEEPSEEK_API_KEY")
            } else if url.contains("mistral.ai") {
                Some("MISTRAL_API_KEY")
            } else if url.contains("googleapis.com") {
                Some("GEMINI_API_KEY")
            } else if !is_local_url(&url) {
                Some("CUSTOM_LLM_API_KEY")
            } else {
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_secrets::{MemorySecretStore, SecretStore};
    use std::sync::Arc;

    #[test]
    fn resolves_provider_and_local_urls() {
        assert_eq!(resolve_provider_id("openai", "https://api.openai.com/v1"), "openai");
        assert_eq!(resolve_provider_id("opencode-go", "https://opencode.ai/inference/go/openai/v1"), "opencode-go");
        assert_eq!(resolve_provider_id("auto", "http://127.0.0.1:11434/v1"), "ollama");
        assert!(is_local_url("http://localhost:11434/v1"));
        assert!(!is_local_url("https://api.openai.com/v1"));
    }

    #[tokio::test]
    async fn resolves_db_provider_with_vault_key_and_privacy() {
        let path = std::env::temp_dir().join(format!("be-model-settings-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        db.set_config(
            "llm_config",
            &json!({
                "provider": "opencode-go",
                "baseUrl": "https://opencode.ai/inference/go/openai/v1",
                "model": "deepseek-v4.1-flash",
                "codingModel": "code-model",
                "temperature": 0.2,
                "contextWindow": 128000
            })
            .to_string(),
        )
        .await
        .unwrap();
        db.set_config("privacy_config", &json!({"localModelsOnly": true}).to_string())
            .await
            .unwrap();
        let store = Arc::new(MemorySecretStore::new());
        store.set("OPENCODE_GO_API_KEY", "sk-test-vault-key").unwrap();
        let vault = SecretVault::new(store);
        let svc = ModelSettingsService::new(db.clone(), vault);

        let chat = svc.resolve(None, false, None).await;
        assert_eq!(chat["provider"], "opencode-go");
        assert_eq!(chat["model"], "deepseek-v4.1-flash");
        assert_eq!(chat["apiKey"], "sk-test-vault-key");
        assert_eq!(chat["privacyMode"], "local-models");
        assert_eq!(chat["contextWindow"], 128000);
        assert_eq!(chat["temperature"], 0.2);

        let code = svc.resolve(None, true, None).await;
        assert_eq!(code["model"], "code-model");
        assert!(code.get("contextWindow").is_none());

        let overridden = svc.resolve(Some("other-model"), false, None).await;
        assert_eq!(overridden["model"], "other-model");
        assert!(overridden.get("contextWindow").is_none());

        let provider_override = svc
            .resolve(Some("picked-model"), false, Some("opencode"))
            .await;
        assert_eq!(provider_override["provider"], "opencode");
        assert_eq!(provider_override["model"], "picked-model");

        let active_payload = svc
            .model_settings_payload(None, Some("forced-model"), Some("https://example.test/v1"))
            .await
            .unwrap();
        assert_eq!(active_payload["provider"], "opencode-go");
        assert_eq!(active_payload["model"], "forced-model");
        assert_eq!(active_payload["baseUrl"], "https://example.test/v1");
        assert_eq!(active_payload["apiKey"], "sk-test-vault-key");
        assert_eq!(active_payload["vaultConfigured"], true);
        assert_eq!(active_payload["privacyMode"], "local-models");

        let other_payload = svc
            .model_settings_payload(Some("openai"), None, None)
            .await
            .unwrap();
        assert_eq!(other_payload["provider"], "openai");
        assert_eq!(other_payload["baseUrl"], "https://api.openai.com/v1");
        assert!(other_payload["apiKey"].is_null());
        assert!(svc
            .model_settings_payload(Some("not-a-provider"), None, None)
            .await
            .is_err());
        assert!(!serde_json::to_string(&chat).unwrap().is_empty());

        drop(svc);
        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
