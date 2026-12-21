//! AI provider registry metadata (generated from `src/lib/providers/registry.ts`)
//! plus the pure auth/URL/list helpers shared by connection testing.

use std::sync::OnceLock;

use serde_json::Value;

#[derive(Clone, Debug)]
pub(crate) struct ProviderDescriptor {
    pub id: String,
    pub name: String,
    pub protocol: String,
    pub auth_style: String,
    pub base_url: String,
    pub model: String,
    pub env_var: Option<String>,
    pub keyless: bool,
    pub local: bool,
    pub session_header: Option<String>,
    pub models_url: Option<String>,
}

fn providers() -> &'static Vec<ProviderDescriptor> {
    static PROVIDERS: OnceLock<Vec<ProviderDescriptor>> = OnceLock::new();
    PROVIDERS.get_or_init(|| {
        let values: Vec<Value> =
            serde_json::from_str(include_str!("provider_registry.json")).unwrap_or_default();
        values
            .into_iter()
            .filter_map(|v| {
                let id = v.get("id")?.as_str()?.to_string();
                let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                let opt = |k: &str| {
                    v.get(k)
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                };
                Some(ProviderDescriptor {
                    id,
                    name: s("name"),
                    protocol: s("protocol"),
                    auth_style: s("authStyle"),
                    base_url: s("baseUrl"),
                    model: s("model"),
                    env_var: opt("envVar"),
                    keyless: v.get("keyless").and_then(Value::as_bool).unwrap_or(false),
                    local: v.get("local").and_then(Value::as_bool).unwrap_or(false),
                    session_header: opt("sessionHeader"),
                    models_url: opt("modelsUrl"),
                })
            })
            .collect()
    })
}

pub(crate) fn get_provider(id: &str) -> Option<&'static ProviderDescriptor> {
    providers().iter().find(|p| p.id == id)
}

pub(crate) fn provider_for_base_url(base_url: &str) -> Option<&'static ProviderDescriptor> {
    let normalized = base_url.trim_end_matches('/');
    providers().iter().find(|p| {
        let preset = p.base_url.trim_end_matches('/');
        if preset == normalized {
            return true;
        }
        p.local && p.id != "custom" && preset.trim_end_matches("/v1") == normalized
    })
}

pub(crate) fn normalize_api_key(raw: &str) -> String {
    let mut value = raw.trim().to_string();
    value = value
        .trim_matches(|c| c == '"' || c == '\'' || c == '`')
        .to_string();
    if value.to_ascii_lowercase().starts_with("bearer")
        && value
            .as_bytes()
            .get(6)
            .map(|b| b.is_ascii_whitespace())
            .unwrap_or(false)
    {
        value = value[6..].trim().to_string();
    }
    value.chars().filter(|c| !c.is_whitespace()).collect()
}

pub(crate) fn resolve_llm_provider_id(provider: &str, base_url: &str) -> String {
    let p = provider.trim();
    if !p.is_empty() && p != "auto" && p != "mock" {
        return p.to_string();
    }
    if let Some(preset) = provider_for_base_url(base_url) {
        return preset.id.clone();
    }
    if crate::model_settings::is_local_url(base_url) {
        "ollama".to_string()
    } else {
        "openai".to_string()
    }
}

/// Auth headers for a provider. Empty for keyless/local or authStyle none.
pub(crate) fn auth_headers_for(
    provider: &ProviderDescriptor,
    api_key: &str,
) -> Vec<(String, String)> {
    let key = api_key.trim();
    if key.is_empty() || provider.auth_style == "none" {
        return Vec::new();
    }
    match provider.auth_style.as_str() {
        "x-api-key" => vec![
            ("x-api-key".to_string(), key.to_string()),
            ("anthropic-version".to_string(), "2023-06-01".to_string()),
        ],
        "x-goog-api-key" => vec![("x-goog-api-key".to_string(), key.to_string())],
        _ => vec![("authorization".to_string(), format!("Bearer {key}"))],
    }
}

pub(crate) fn native_origin(provider: &ProviderDescriptor, base_url: &str) -> String {
    let raw = crate::llm_connections::normalize_base_url(base_url)
        .unwrap_or_else(|| provider.base_url.clone());
    reqwest::Url::parse(&raw)
        .ok()
        .map(|u| u.origin().ascii_serialization())
        .or_else(|| {
            reqwest::Url::parse(&provider.base_url)
                .ok()
                .map(|u| u.origin().ascii_serialization())
        })
        .unwrap_or_else(|| raw)
}

pub(crate) fn parse_model_list(payload: &Value) -> Vec<String> {
    fn push(out: &mut Vec<String>, seen: &mut Vec<String>, value: &str) {
        let trimmed = value.trim();
        let clean = trimmed.strip_prefix("models/").unwrap_or(trimmed).trim();
        if clean.is_empty() {
            return;
        }
        if !seen.iter().any(|s| s == clean) {
            seen.push(clean.to_string());
            out.push(clean.to_string());
        }
    }
    fn walk(node: &Value, out: &mut Vec<String>, seen: &mut Vec<String>) {
        match node {
            Value::Array(arr) => {
                for entry in arr {
                    match entry {
                        Value::String(s) => push(out, seen, s),
                        Value::Object(obj) => {
                            if let Some(id) = obj.get("id").and_then(Value::as_str) {
                                push(out, seen, id);
                            } else if let Some(name) = obj.get("name").and_then(Value::as_str) {
                                push(out, seen, name);
                            } else if let Some(model) = obj.get("model").and_then(Value::as_str) {
                                push(out, seen, model);
                            }
                        }
                        _ => {}
                    }
                }
            }
            Value::Object(obj) => {
                for key in ["data", "models", "model_list", "available_models"] {
                    if let Some(child) = obj.get(key) {
                        walk(child, out, seen);
                    }
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    let mut seen = Vec::new();
    walk(payload, &mut out, &mut seen);
    out
}

pub(crate) fn effective_model(
    provider: &ProviderDescriptor,
    requested_model: &str,
    models: &[String],
) -> String {
    if !requested_model.trim().is_empty() {
        return requested_model.trim().to_string();
    }
    let preferred = provider.model.as_str();
    if !preferred.is_empty() && (models.is_empty() || models.iter().any(|m| m == preferred)) {
        return preferred.to_string();
    }
    let non_chat = [
        "embed", "whisper", "tts", "dall-e", "moderation", "image", "audio", "rerank", "veo",
        "imagen", "sora",
    ];
    if let Some(chat) = models
        .iter()
        .find(|m| !non_chat.iter().any(|k| m.to_lowercase().contains(k)))
    {
        return chat.clone();
    }
    if !preferred.is_empty() {
        return preferred.to_string();
    }
    models.first().cloned().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn registry_lookup_auth_and_provider_matching() {
        assert_eq!(providers().len(), 17);
        let openai = get_provider("openai").unwrap();
        assert_eq!(openai.base_url, "https://api.openai.com/v1");
        let headers = auth_headers_for(openai, "sk-test");
        assert_eq!(headers, vec![("authorization".into(), "Bearer sk-test".into())]);
        let anthropic = get_provider("anthropic").unwrap();
        assert_eq!(auth_headers_for(anthropic, "k")[0].0, "x-api-key");
        assert_eq!(
            auth_headers_for(get_provider("custom").unwrap(), ""),
            Vec::new()
        );
        assert_eq!(provider_for_base_url("https://api.openai.com/v1/").unwrap().id, "openai");
        assert_eq!(provider_for_base_url("http://localhost:11434").unwrap().id, "ollama");
        assert_eq!(normalize_api_key(" Bearer sk-abc "), "sk-abc");
        assert_eq!(resolve_llm_provider_id("deepseek", ""), "deepseek");
        assert_eq!(resolve_llm_provider_id("auto", "http://localhost:1234/v1"), "lmstudio");
    }

    #[test]
    fn parses_provider_model_shapes_and_effective_model() {
        let list = parse_model_list(&json!({
            "data": [
                {"id": "models/gemini-2.0-flash"},
                {"name": "Display Name"},
                {"model": "model-x"}
            ],
            "models": [{"id": "gemini-2.0-flash"}, {"model": "embed-1"}]
        }));
        assert_eq!(list, vec!["gemini-2.0-flash", "Display Name", "model-x", "embed-1"]);
        let p = get_provider("openai").unwrap();
        assert_eq!(effective_model(p, "custom", &["a".into()]), "custom");
        assert_eq!(
            effective_model(p, "", &["gpt-4o-mini".into(), "z".into()]),
            "gpt-4o-mini"
        );
        assert_eq!(
            effective_model(p, "", &["text-embedding-3".into(), "gpt-4.1".into()]),
            "gpt-4.1"
        );
    }
}
