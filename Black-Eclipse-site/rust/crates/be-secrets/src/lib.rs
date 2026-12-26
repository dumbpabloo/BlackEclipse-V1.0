//! Local provider-key vault for BlackEclipse.
//!
//! Resolution order (honest & deterministic):
//!   1. Explicit process environment variable (always wins)
//!   2. Local OS credential store (Windows Credential Manager)
//!   3. Unconfigured
//!
//! Plaintext secret values are never returned to the UI — only `has_key`,
//! `source`, and a masked `hint`.

pub mod routes;
pub mod store;

use std::sync::Arc;

use be_core::Channel;
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub use store::{MemorySecretStore, SecretStore, StoreError};
#[cfg(windows)]
pub use store::WindowsCredentialStore;
#[cfg(target_os = "macos")]
pub use store::MacKeychainStore;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KeyCategory {
    Ai,
    Market,
    Crypto,
    Economics,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KeySource {
    Env,
    Vault,
    None,
}

#[derive(Debug, Clone)]
pub struct ProviderKeyDef {
    pub env_var: &'static str,
    pub label: &'static str,
    pub provider: &'static str,
    pub category: KeyCategory,
    pub public_value: bool,
}

/// Core credential catalog (matching `src/lib/provider-keys.ts`).
pub const PROVIDER_KEY_CATALOG: &[ProviderKeyDef] = &[
    ProviderKeyDef { env_var: "OPENAI_API_KEY", label: "OpenAI", provider: "OpenAI", category: KeyCategory::Ai, public_value: false },
    ProviderKeyDef { env_var: "ANTHROPIC_API_KEY", label: "Anthropic", provider: "Anthropic", category: KeyCategory::Ai, public_value: false },
    ProviderKeyDef { env_var: "GEMINI_API_KEY", label: "Google Gemini", provider: "Google", category: KeyCategory::Ai, public_value: false },
    ProviderKeyDef { env_var: "GROQ_API_KEY", label: "Groq", provider: "Groq", category: KeyCategory::Ai, public_value: false },
    ProviderKeyDef { env_var: "DEEPSEEK_API_KEY", label: "DeepSeek", provider: "DeepSeek", category: KeyCategory::Ai, public_value: false },
    ProviderKeyDef { env_var: "MISTRAL_API_KEY", label: "Mistral", provider: "Mistral AI", category: KeyCategory::Ai, public_value: false },
    ProviderKeyDef { env_var: "XAI_API_KEY", label: "xAI Grok", provider: "xAI", category: KeyCategory::Ai, public_value: false },
    ProviderKeyDef { env_var: "OPENROUTER_API_KEY", label: "OpenRouter", provider: "OpenRouter", category: KeyCategory::Ai, public_value: false },
    ProviderKeyDef { env_var: "OLLAMA_BASE_URL", label: "Ollama base URL", provider: "Ollama", category: KeyCategory::Ai, public_value: true },
    ProviderKeyDef { env_var: "OLLAMA_API_KEY", label: "Ollama Cloud", provider: "Ollama", category: KeyCategory::Ai, public_value: false },
    ProviderKeyDef { env_var: "HARNESS_RUNTIME_OPERATOR_TOKEN", label: "Always-on host token", provider: "Eclipse host", category: KeyCategory::Ai, public_value: false },
    ProviderKeyDef { env_var: "FINNHUB_API_KEY", label: "Finnhub", provider: "Finnhub", category: KeyCategory::Market, public_value: false },
    ProviderKeyDef { env_var: "POLYGON_API_KEY", label: "Polygon.io", provider: "Polygon", category: KeyCategory::Market, public_value: false },
    ProviderKeyDef { env_var: "ALPHAVANTAGE_API_KEY", label: "Alpha Vantage", provider: "Alpha Vantage", category: KeyCategory::Market, public_value: false },
    ProviderKeyDef { env_var: "TWELVE_DATA_API_KEY", label: "Twelve Data", provider: "Twelve Data", category: KeyCategory::Market, public_value: false },
    ProviderKeyDef { env_var: "FINANCIALMODELINGPREP_API_KEY", label: "Financial Modeling Prep", provider: "Financial Modeling Prep", category: KeyCategory::Market, public_value: false },
    ProviderKeyDef { env_var: "TAVILY_API_KEY", label: "Tavily", provider: "Web Search", category: KeyCategory::Market, public_value: false },
    ProviderKeyDef { env_var: "BRAVE_API_KEY", label: "Brave Search", provider: "Web Search", category: KeyCategory::Market, public_value: false },
    ProviderKeyDef { env_var: "EXA_API_KEY", label: "Exa", provider: "Web Search", category: KeyCategory::Market, public_value: false },
    ProviderKeyDef { env_var: "FRED_API_KEY", label: "FRED", provider: "Federal Reserve", category: KeyCategory::Economics, public_value: false },
];

pub fn provider_key_def(env_var: &str) -> Option<&'static ProviderKeyDef> {
    PROVIDER_KEY_CATALOG.iter().find(|d| d.env_var == env_var)
}

/// Non-secret status returned to the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderKeyStatus {
    pub env_var: &'static str,
    pub label: &'static str,
    pub provider: &'static str,
    pub category: KeyCategory,
    pub public_value: bool,
    pub has_key: bool,
    pub source: KeySource,
    pub hint: Option<String>,
}

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("unknown provider key: {0}")]
    UnknownKey(String),
    #[error("that value looks too short to be an API key")]
    TooShort,
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// Produce a safe masked hint without leaking secret material.
pub fn mask_hint(value: &str, public_value: bool) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    if public_value {
        return Some(trimmed.to_string());
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return Some("••••".to_string());
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    Some(format!("••••{tail}"))
}

/// Thread-safe credential vault wrapping an OS `SecretStore`.
#[derive(Clone)]
pub struct SecretVault {
    store: Arc<dyn SecretStore>,
}

impl SecretVault {
    pub fn new(store: Arc<dyn SecretStore>) -> Self {
        Self { store }
    }

    /// Build the default channel-scoped OS credential vault.
    pub fn for_channel(channel: Channel) -> Self {
        #[cfg(windows)]
        {
            let ns = format!("BlackEclipse/{}", channel.id());
            Self::new(Arc::new(WindowsCredentialStore::new(ns)))
        }
        #[cfg(target_os = "macos")]
        {
            let ns = format!("BlackEclipse/{}", channel.id());
            Self::new(Arc::new(MacKeychainStore::new(ns)))
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = channel;
            Self::new(Arc::new(MemorySecretStore::new()))
        }
    }

    pub fn resolve(&self, env_var: &str) -> Result<(Option<String>, KeySource), VaultError> {
        if let Ok(env_val) = std::env::var(env_var) {
            if !env_val.trim().is_empty() {
                return Ok((Some(env_val), KeySource::Env));
            }
        }
        if let Some(stored) = self.store.get(env_var)? {
            if !stored.trim().is_empty() {
                return Ok((Some(stored), KeySource::Vault));
            }
        }
        Ok((None, KeySource::None))
    }

    pub fn save(&self, env_var: &str, raw_value: &str) -> Result<(), VaultError> {
        let def = provider_key_def(env_var).ok_or_else(|| VaultError::UnknownKey(env_var.into()))?;
        let value = raw_value.trim();
        if value.is_empty() {
            self.store.delete(env_var)?;
            return Ok(());
        }
        if !def.public_value && value.len() < 8 {
            return Err(VaultError::TooShort);
        }
        self.store.set(env_var, value)?;
        Ok(())
    }

    pub fn delete(&self, env_var: &str) -> Result<(), VaultError> {
        if provider_key_def(env_var).is_none() {
            return Err(VaultError::UnknownKey(env_var.into()));
        }
        self.store.delete(env_var)?;
        Ok(())
    }

    pub fn list_status(&self) -> Result<Vec<ProviderKeyStatus>, VaultError> {
        let mut out = Vec::with_capacity(PROVIDER_KEY_CATALOG.len());
        for def in PROVIDER_KEY_CATALOG {
            let (val, source) = self.resolve(def.env_var)?;
            let hint = val.as_deref().and_then(|v| mask_hint(v, def.public_value));
            out.push(ProviderKeyStatus {
                env_var: def.env_var,
                label: def.label,
                provider: def.provider,
                category: def.category,
                public_value: def.public_value,
                has_key: val.is_some(),
                source,
                hint,
            });
        }
        Ok(out)
    }

    /// Export active vault credentials for injection into the Python sidecar.
    /// Explicitly omits keys already set in the host process environment so
    /// env overrides always win.
    pub fn export_for_sidecar(&self) -> Result<Vec<(String, String)>, VaultError> {
        let mut pairs = Vec::new();
        for def in PROVIDER_KEY_CATALOG {
            let (val, source) = self.resolve(def.env_var)?;
            if source == KeySource::Vault {
                if let Some(v) = val {
                    pairs.push((def.env_var.to_string(), v));
                }
            }
        }
        Ok(pairs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn validates_and_masks_keys_without_leaking_plaintext() {
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));

        assert!(matches!(
            vault.save("NOPE_KEY", "1234567890"),
            Err(VaultError::UnknownKey(_))
        ));
        assert!(matches!(
            vault.save("OPENAI_API_KEY", "short"),
            Err(VaultError::TooShort)
        ));

        vault
            .save("OPENAI_API_KEY", "sk-test-secret-9876")
            .unwrap();
        let statuses = vault.list_status().unwrap();
        let openai = statuses.iter().find(|s| s.env_var == "OPENAI_API_KEY").unwrap();
        assert!(openai.has_key);
        assert_eq!(openai.source, KeySource::Vault);
        assert_eq!(openai.hint.as_deref(), Some("••••9876"));
        let json = serde_json::to_string(openai).unwrap();
        assert!(!json.contains("sk-test-secret-9876"));

        // Empty save deletes.
        vault.save("OPENAI_API_KEY", "").unwrap();
        let (val, src) = vault.resolve("OPENAI_API_KEY").unwrap();
        assert!(val.is_none());
        assert_eq!(src, KeySource::None);
    }

    #[cfg(windows)]
    #[test]
    fn windows_credential_manager_round_trip() {
        let store = WindowsCredentialStore::new("BlackEclipse/test-qa");
        let key = "TEST_ROUNDTRIP_KEY";
        let _ = store.delete(key);

        assert_eq!(store.get(key).unwrap(), None);
        store.set(key, "dpapi-roundtrip-value-1234").unwrap();
        assert_eq!(
            store.get(key).unwrap().as_deref(),
            Some("dpapi-roundtrip-value-1234")
        );
        store.delete(key).unwrap();
        assert_eq!(store.get(key).unwrap(), None);
    }

    #[tokio::test]
    async fn http_routes_never_expose_secret_values() {
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));
        let app = routes::build_secrets_router(vault);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        // Save key.
        let save_resp = client
            .post(format!("{base}/api/provider-keys"))
            .json(&serde_json::json!({
                "envVar": "ANTHROPIC_API_KEY",
                "value": "sk-ant-fake-secret-4321"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(save_resp.status(), 200);
        let save_text = save_resp.text().await.unwrap();
        assert!(!save_text.contains("sk-ant-fake-secret-4321"));
        assert!(save_text.contains("••••4321"));

        // Local auth/me reports zero-friction local desktop mode.
        let me = client
            .get(format!("{base}/api/auth/me"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(me["authEnabled"], false);
        assert_eq!(me["authenticated"], true);
        assert_eq!(me["mode"], "local-desktop");
    }
}
