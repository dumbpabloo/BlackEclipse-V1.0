//! Port of `src/lib/agent/connection.ts` — real provider probes with the
//! provider's actual auth style and protocol, model discovery, one minimal chat
//! request, privacy enforcement and honest friendly failures.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use be_db::JddsDb;
use reqwest::header::{HeaderName, HeaderValue};
use serde_json::{json, Map, Value};

use crate::journal_trades::new_id;
use crate::llm_connections::{
    auth_for_style, current_llm_config, get_custom_connection, normalize_base_url,
    save_custom_connection, write_llm_config, SaveConnectionInput,
};
use crate::model_settings::is_local_url;
use crate::provider_registry::{
    auth_headers_for, effective_model, get_provider, native_origin, normalize_api_key,
    parse_model_list, provider_for_base_url, ProviderDescriptor,
};
use crate::provider_vault::{
    custom_connection_key_env_var, save_provider_key, stored_provider_key,
};

#[derive(Clone)]
pub(crate) struct Target {
    pub(crate) provider: &'static ProviderDescriptor,
    pub(crate) base_url: String,
    pub(crate) api_key: String,
    pub(crate) model: String,
    pub(crate) auth: Option<(String, String)>,
    pub(crate) session_id: Option<String>,
    pub(crate) extra_headers: Option<Map<String, Value>>,
}

#[derive(Default, Clone)]
pub(crate) struct TestConnectionInput {
    pub provider_id: Option<String>,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub model: Option<String>,
    #[allow(dead_code)]
    pub connection_id: Option<String>,
    pub auth_style: Option<String>,
    pub api_key_header: Option<String>,
    pub api_key_prefix: Option<String>,
    pub extra_headers: Option<Map<String, Value>>,
    pub verify_chat: Option<bool>,
}

pub(crate) fn resolve_target(input: &TestConnectionInput) -> Option<Target> {
    let fallback = input
        .base_url
        .as_deref()
        .filter(|s| !s.is_empty())
        .and_then(provider_for_base_url);
    let provider = input
        .provider_id
        .as_deref()
        .filter(|s| !s.is_empty())
        .and_then(get_provider)
        .or(fallback)?;
    let base_raw = input
        .base_url
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or(&provider.base_url);
    let base_url = normalize_base_url(base_raw)?;
    let auth = input.auth_style.as_deref().filter(|s| !s.is_empty()).map(|style| {
        auth_for_style(
            style,
            input.api_key_header.as_deref(),
            input.api_key_prefix.as_deref(),
        )
    });
    let session_id = provider.session_header.as_ref().map(|_| {
        format!("be-{}", new_id(""))
    });
    Some(Target {
        provider,
        base_url,
        api_key: normalize_api_key(input.api_key.as_deref().unwrap_or("")),
        model: input
            .model
            .as_deref()
            .unwrap_or("")
            .trim()
            .to_string(),
        auth,
        session_id,
        extra_headers: input.extra_headers.clone(),
    })
}

fn auth_headers_for_target(target: &Target, api_key: &str) -> BTreeMap<String, String> {
    let mut headers: BTreeMap<String, String> = BTreeMap::new();
    headers.insert(
        "user-agent".to_string(),
        "BlackEclipse/0.4.19 (provider-connect)".to_string(),
    );
    if let Some(header) = &target.provider.session_header {
        if let Some(session) = &target.session_id {
            headers.insert(header.to_lowercase(), session.clone());
        }
    }
    if let Some(extra) = &target.extra_headers {
        for (k, v) in extra {
            if let Some(s) = v.as_str() {
                headers.insert(k.to_lowercase(), s.to_string());
            }
        }
    }
    if api_key.is_empty() {
        return headers;
    }
    if let Some((header, prefix)) = &target.auth {
        headers.insert(header.to_lowercase(), format!("{prefix}{api_key}"));
        return headers;
    }
    for (k, v) in auth_headers_for(target.provider, api_key) {
        headers.insert(k.to_lowercase(), v);
    }
    headers
}

fn models_endpoint(target: &Target) -> String {
    let p = target.provider;
    if let Some(url) = &p.models_url {
        return url.clone();
    }
    if p.protocol == "anthropic" {
        return format!("{}/v1/models", native_origin(p, &target.base_url));
    }
    if p.protocol == "google" {
        return format!("{}/v1beta/models", native_origin(p, &target.base_url));
    }
    format!("{}/models", target.base_url)
}

fn percent_encode_model(model: &str) -> String {
    let mut out = String::new();
    for b in model.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.' | b'~') {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn chat_endpoint(target: &Target, model: &str) -> String {
    let p = target.provider;
    if p.protocol == "anthropic" {
        return format!("{}/v1/messages", native_origin(p, &target.base_url));
    }
    if p.protocol == "google" {
        return format!(
            "{}/v1beta/models/{}:generateContent",
            native_origin(p, &target.base_url),
            percent_encode_model(model)
        );
    }
    format!("{}/chat/completions", target.base_url)
}

fn chat_body(target: &Target, model: &str) -> Value {
    if target.provider.protocol == "anthropic" {
        return json!({
            "model": model,
            "max_tokens": 1,
            "messages": [{"role": "user", "content": "ping"}],
        });
    }
    if target.provider.protocol == "google" {
        return json!({
            "contents": [{"role": "user", "parts": [{"text": "ping"}]}],
            "generationConfig": {"maxOutputTokens": 1, "temperature": 0},
        });
    }
    json!({
        "model": model,
        "messages": [{"role": "user", "content": "ping"}],
        "max_tokens": 1,
        "temperature": 0,
        "stream": false,
    })
}

fn apply_headers(
    mut req: reqwest::RequestBuilder,
    headers: &BTreeMap<String, String>,
) -> reqwest::RequestBuilder {
    for (k, v) in headers {
        if let (Ok(name), Ok(value)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            req = req.header(name, value);
        }
    }
    req
}

fn truncate_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn redact_credential(text: &str, api_key: &str) -> String {
    if api_key.len() < 8 {
        return text.to_string();
    }
    text.replace(api_key, "[redacted]")
}

fn message_from_json(node: &Value, depth: usize) -> Option<String> {
    if depth > 3 {
        return None;
    }
    let Some(obj) = node.as_object() else {
        return None;
    };
    if let Some(err) = obj.get("error") {
        if let Some(s) = err.as_str() {
            let t = s.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
        if let Some(nested) = err.as_object() {
            for key in ["message", "detail"] {
                if let Some(s) = nested.get(key).and_then(Value::as_str) {
                    let t = s.trim();
                    if !t.is_empty() {
                        return Some(t.to_string());
                    }
                }
            }
        }
    }
    for key in ["message", "detail", "error_description"] {
        if let Some(s) = obj.get(key).and_then(Value::as_str) {
            let t = s.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    if let Some(arr) = obj.get("errors").and_then(Value::as_array) {
        if let Some(first) = arr.first() {
            if let Some(found) = message_from_json(first, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

fn error_body_message(raw: &str) -> Option<String> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    if let Ok(value) = serde_json::from_str::<Value>(text) {
        if let Some(found) = message_from_json(&value, 0) {
            return Some(truncate_chars(&found, 400));
        }
    }
    if text.starts_with('<') {
        return None;
    }
    Some(truncate_chars(text, 400))
}

fn contains_any(haystack: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| haystack.contains(n))
}

fn is_entitlement_message(text: &str) -> bool {
    let lower = text.to_lowercase();
    contains_any(
        &lower,
        &[
            "subscribe",
            "doesn't have",
            "does not have",
            "not subscribed",
            "no active subscription",
            "not entitled",
            "permission_error",
            "upgrade",
            "workspace",
            "plan is",
            "plan does",
            "plan req",
            "no access",
            "not allowed on this plan",
            "not allowed on this account",
        ],
    )
}

fn is_quota_message(text: &str) -> bool {
    let lower = text.to_lowercase();
    contains_any(
        &lower,
        &[
            "credit",
            "balance",
            "billing",
            "payment",
            "insufficient quota",
            "insufficient credit",
            "insufficient funds",
            "quota exceeded",
            "out of credits",
            "usage limit",
            "monthly limit",
            "monthly usage",
        ],
    )
}

fn friendly_http_failure(provider_name: &str, status: u16, msg: Option<&str>) -> (String, String) {
    match status {
        401 => (
            "KEY_REJECTED".into(),
            format!("{provider_name} rejected the key. Copy it again from the provider's key page."),
        ),
        402 => {
            let message = match msg {
                Some(m) => format!("{provider_name}: {m}"),
                None => format!(
                    "{provider_name} says this account has no credits for that request. Add credits or switch to a plan that includes it."
                ),
            };
            ("NOT_ENTITLED".into(), message)
        }
        403 => {
            if let Some(m) = msg.filter(|m| is_entitlement_message(m) || is_quota_message(m)) {
                return ("NOT_ENTITLED".into(), m.to_string());
            }
            let message = match msg {
                Some(m) => format!("{provider_name} refused the key (HTTP 403). {m}"),
                None => format!(
                    "{provider_name} rejected the key. Copy it again from the provider's key page."
                ),
            };
            ("KEY_REJECTED".into(), message)
        }
        429 => {
            if let Some(m) = msg.filter(|m| is_quota_message(m)) {
                return ("NOT_ENTITLED".into(), format!("{provider_name}: {m}"));
            }
            (
                "RATE_LIMITED".into(),
                format!("{provider_name} is rate-limiting requests right now. Wait a moment and try again."),
            )
        }
        404 => (
            "MODEL_REJECTED".into(),
            format!("{provider_name} answered, but it does not serve that model. Pick a model from the list."),
        ),
        400 => (
            "REQUEST_REJECTED".into(),
            format!("{provider_name} rejected the request (HTTP 400). The detail below explains why."),
        ),
        _ => (
            "UNREACHABLE".into(),
            format!("{provider_name} answered with an error (HTTP {status}). Check the key and try again."),
        ),
    }
}

fn failure_with_detail(
    failure: (String, String),
    raw: Option<&str>,
    status: u16,
    latency_ms: u64,
) -> Value {
    let mut map = Map::new();
    map.insert("ok".into(), json!(false));
    map.insert("code".into(), json!(failure.0));
    map.insert("message".into(), json!(failure.1));
    let detail = raw
        .map(|r| truncate_chars(r, 400))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("HTTP {status}"));
    map.insert("detail".into(), json!(detail));
    map.insert("httpStatus".into(), json!(status));
    map.insert("latencyMs".into(), json!(latency_ms));
    map.insert("models".into(), json!([]));
    Value::Object(map)
}

async fn send_request(
    req: reqwest::RequestBuilder,
) -> Result<(u16, String), reqwest::Error> {
    let resp = req.send().await?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    Ok((status, text))
}

async fn probe_models(target: &Target, timeout_ms: u64) -> Value {
    let p = target.provider;
    let local = p.local || p.keyless;
    if !local && target.api_key.is_empty() {
        return json!({
            "ok": false,
            "code": "MISSING_KEY",
            "message": format!("Paste your {} API key to connect.", p.name),
            "models": [],
        });
    }
    let started = Instant::now();
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            return json!({
                "ok": false, "code": "UNREACHABLE",
                "message": format!("Could not reach {}. Check your internet connection, VPN or proxy.", p.name),
                "detail": err.to_string(),
                "latencyMs": started.elapsed().as_millis() as u64,
                "models": [],
            });
        }
    };
    let mut headers = auth_headers_for_target(target, &target.api_key);
    headers.insert("accept".into(), "application/json".into());
    let req = apply_headers(client.get(models_endpoint(target)), &headers);
    match send_request(req).await {
        Ok((status, text)) => {
            let latency = started.elapsed().as_millis() as u64;
            if (200..300).contains(&status) {
                let models = serde_json::from_str::<Value>(&text)
                    .map(|v| parse_model_list(&v))
                    .unwrap_or_default();
                let message = if models.is_empty() {
                    format!("{} connected", p.name)
                } else {
                    format!(
                        "{} connected — {} model{} found",
                        p.name,
                        models.len(),
                        if models.len() == 1 { "" } else { "s" }
                    )
                };
                return json!({
                    "ok": true,
                    "message": message,
                    "httpStatus": status,
                    "latencyMs": latency,
                    "models": models,
                });
            }
            if status == 404 || status == 405 {
                return json!({
                    "ok": true,
                    "message": format!("{} reachable (no model list available)", p.name),
                    "detail": format!("HTTP {status}"),
                    "httpStatus": status,
                    "latencyMs": latency,
                    "models": [],
                });
            }
            let raw = redact_credential(&truncate_chars(&text, 1200), &target.api_key);
            let failure = friendly_http_failure(&p.name, status, error_body_message(&raw).as_deref());
            failure_with_detail(failure, Some(&raw), status, latency)
        }
        Err(err) => {
            let latency = started.elapsed().as_millis() as u64;
            json!({
                "ok": false,
                "code": "UNREACHABLE",
                "message": format!("Could not reach {}. Check your internet connection, VPN or proxy.", p.name),
                "detail": err.to_string(),
                "latencyMs": latency,
                "models": [],
            })
        }
    }
}

async fn probe_chat(target: &Target, model: &str, timeout_ms: u64) -> Value {
    let p = target.provider;
    let started = Instant::now();
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            return json!({
                "ok": false, "code": "UNREACHABLE",
                "message": format!("Could not reach {}. Check your internet connection, VPN or proxy.", p.name),
                "detail": err.to_string(),
                "latencyMs": started.elapsed().as_millis() as u64,
                "models": [],
            });
        }
    };
    let mut headers = auth_headers_for_target(target, &target.api_key);
    headers.insert("content-type".into(), "application/json".into());
    headers.insert("accept".into(), "application/json".into());
    let endpoint = chat_endpoint(target, model);
    let send = |body: Value| {
        apply_headers(client.post(&endpoint), &headers).json(&body)
    };
    let mut result = send_request(send(chat_body(target, model))).await;
    if let Ok((400, text)) = &result {
        let lower = text.to_lowercase();
        if contains_any(
            &lower,
            &[
                "max_tokens",
                "max_completion_tokens",
                "temperature",
                "unsupported",
                "not supported",
            ],
        ) {
            let minimal = match p.protocol.as_str() {
                "anthropic" => Some(json!({
                    "model": model,
                    "max_tokens": 16,
                    "messages": [{"role": "user", "content": "ping"}],
                })),
                "google" => None,
                _ => Some(json!({
                    "model": model,
                    "messages": [{"role": "user", "content": "ping"}],
                    "stream": false,
                })),
            };
            if let Some(retry_body) = minimal {
                result = send_request(send(retry_body)).await;
            }
        }
    }
    match result {
        Ok((status, text)) => {
            let latency = started.elapsed().as_millis() as u64;
            if (200..300).contains(&status) {
                return json!({
                    "ok": true,
                    "message": format!("{} answered — {model}", p.name),
                    "httpStatus": status,
                    "latencyMs": latency,
                    "models": [],
                });
            }
            let raw = redact_credential(&truncate_chars(&text, 1200), &target.api_key);
            let failure = friendly_http_failure(&p.name, status, error_body_message(&raw).as_deref());
            failure_with_detail(failure, Some(&raw), status, latency)
        }
        Err(err) => {
            let latency = started.elapsed().as_millis() as u64;
            json!({
                "ok": false,
                "code": "UNREACHABLE",
                "message": format!("Could not reach {}. Check your internet connection, VPN or proxy.", p.name),
                "detail": err.to_string(),
                "latencyMs": latency,
                "models": [],
            })
        }
    }
}

async fn privacy_local_models_only(db: &JddsDb) -> bool {
    let stored = sqlx::query("SELECT value FROM SystemConfig WHERE key = 'privacy_config' LIMIT 1")
        .fetch_optional(db.pool())
        .await
        .ok()
        .flatten()
        .and_then(|row| {
            use sqlx::Row;
            row.get::<Option<String>, _>("value")
        })
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.get("localModelsOnly").and_then(Value::as_bool));
    match stored {
        Some(v) => v,
        None => std::env::var("ECLIPSE_PRIVACY")
            .map(|v| {
                matches!(
                    v.trim().to_ascii_lowercase().as_str(),
                    "local-models" | "local_models" | "local" | "local-only" | "local_only"
                        | "no-cloud" | "nocloud"
                )
            })
            .unwrap_or(false),
    }
}

pub(crate) async fn test_connection(db: &JddsDb, input: TestConnectionInput) -> Value {
    let Some(target) = resolve_target(&input) else {
        return json!({
            "ok": false,
            "code": "UNKNOWN_PROVIDER",
            "message": "Choose a provider and enter a valid base URL.",
            "models": [],
        });
    };
    if privacy_local_models_only(db).await
        && target.provider.id != "mock"
        && !is_local_url(&target.base_url)
    {
        return json!({
            "ok": false,
            "code": "PRIVACY_BLOCKED",
            "message": "Local-only privacy mode is on (ECLIPSE_PRIVACY=local-models or the saved privacy setting): the configured model provider is remote, so the request was blocked before any data left this machine. Turn off Settings → AI → Privacy → “Use models on this computer only”, point the provider at a local server (Ollama / LM Studio), or unset ECLIPSE_PRIVACY.",
            "models": [],
        });
    }
    let needs_key = target.provider.auth_style != "none"
        && !target.provider.keyless
        && !target.provider.local;
    if needs_key && target.api_key.is_empty() {
        return json!({
            "ok": false,
            "code": "MISSING_KEY",
            "message": format!("Paste your {} API key to connect.", target.provider.name),
            "models": [],
        });
    }
    let models = probe_models(&target, 12_000).await;
    if models.get("ok").and_then(Value::as_bool) != Some(true) {
        if target.api_key.is_empty()
            && models.get("code").and_then(Value::as_str) == Some("KEY_REJECTED")
        {
            let mut map = models.as_object().cloned().unwrap_or_default();
            map.insert(
                "message".into(),
                json!("This endpoint needs an API key. Paste a key above and try again."),
            );
            return Value::Object(map);
        }
        return models;
    }
    let model_list: Vec<String> = models
        .get("models")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let chosen = effective_model(target.provider, &target.model, &model_list);
    let verify_chat = input.verify_chat != Some(false);
    if !verify_chat {
        return json!({
            "ok": false,
            "code": "UNVERIFIED",
            "message": "Model list reachable, but the chat request was not verified.",
            "httpStatus": models.get("httpStatus").cloned().unwrap_or(Value::Null),
            "latencyMs": models.get("latencyMs").cloned().unwrap_or(Value::Null),
            "models": model_list,
            "model": chosen,
        });
    }
    let chat = probe_chat(&target, &chosen, 20_000).await;
    if chat.get("ok").and_then(Value::as_bool) != Some(true) {
        let mut map = chat.as_object().cloned().unwrap_or_default();
        map.insert("models".into(), json!(model_list));
        map.insert("model".into(), json!(chosen));
        return Value::Object(map);
    }
    let message = if !model_list.is_empty() {
        models.get("message").cloned().unwrap_or(Value::Null)
    } else {
        chat.get("message").cloned().unwrap_or(Value::Null)
    };
    let models_latency = models.get("latencyMs").and_then(Value::as_u64).unwrap_or(0);
    let chat_latency = chat.get("latencyMs").and_then(Value::as_u64).unwrap_or(0);
    json!({
        "ok": true,
        "message": message,
        "latencyMs": models_latency + chat_latency,
        "httpStatus": chat.get("httpStatus").cloned().unwrap_or(Value::Null),
        "models": model_list,
        "model": chosen,
    })
}

#[derive(Default, Clone)]
pub(crate) struct ConnectInput {
    pub provider_id: Option<String>,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub model: Option<String>,
    pub name: Option<String>,
    pub connection_id: Option<String>,
    pub auth_style: Option<String>,
    pub api_key_header: Option<String>,
    pub api_key_prefix: Option<String>,
    pub extra_headers: Option<Map<String, Value>>,
}

fn value_opt_str(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn value_opt_map(v: &Value, key: &str) -> Option<Map<String, Value>> {
    v.get(key).and_then(Value::as_object).cloned()
}

fn llm_key_env_var(provider: &ProviderDescriptor, base_url: &str) -> Option<String> {
    if provider.id != "custom" && !provider.keyless {
        if let Some(env) = &provider.env_var {
            return Some(env.clone());
        }
    }
    if provider.id == "custom" || !is_local_url(base_url) {
        Some("CUSTOM_LLM_API_KEY".to_string())
    } else {
        None
    }
}

async fn record_discovered_models(
    db: &JddsDb,
    provider_id: &str,
    model_ids: &[String],
) -> Result<(), String> {
    if model_ids.is_empty() {
        return Ok(());
    }
    let pool = db.pool();
    let row = sqlx::query(
        "SELECT value FROM SystemConfig WHERE key = 'discovered_models_v1' LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    let mut providers = Map::new();
    let mut served = Map::new();
    if let Some(row) = row {
        use sqlx::Row;
        if let Some(raw) = row.get::<Option<String>, _>("value") {
            if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) {
                if let Some(Value::Object(p)) = obj.get("providers") {
                    for (k, v) in p {
                        if let Some(arr) = v.as_array() {
                            let ids: Vec<String> = arr
                                .iter()
                                .filter_map(Value::as_str)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string)
                                .collect();
                            providers.insert(k.clone(), json!(ids));
                        }
                    }
                }
                if let Some(Value::Object(s)) = obj.get("served") {
                    for (k, v) in s {
                        if let Some(arr) = v.as_array() {
                            let ids: Vec<String> = arr
                                .iter()
                                .filter_map(Value::as_str)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string)
                                .collect();
                            served.insert(k.clone(), json!(ids));
                        }
                    }
                }
            }
        }
    }
    let mut unique: Vec<String> = Vec::new();
    for id in model_ids {
        if !id.is_empty() && !unique.contains(id) {
            unique.push(id.clone());
        }
    }
    providers.insert(provider_id.to_string(), json!(unique));
    served.insert(provider_id.to_string(), json!(unique));
    let payload = json!({
        "providers": Value::Object(providers),
        "served": Value::Object(served),
        "updatedAt": crate::journal_trades::iso_from_ms(crate::journal_trades::now_ms()),
    })
    .to_string();
    sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES ('discovered_models_v1', ?1) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(payload)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn set_active_llm_config(
    db: &JddsDb,
    provider: &str,
    base_url: &str,
    model: &str,
    connection_id: Option<&str>,
) -> Result<(), String> {
    let mut cfg = current_llm_config(db.pool()).await;
    for stale_key in [
        "connectionId",
        "apiStyle",
        "apiKeyHeader",
        "apiKeyPrefix",
        "extraHeaders",
    ] {
        cfg.remove(stale_key);
    }
    cfg.insert("provider".into(), json!(provider));
    cfg.insert("baseUrl".into(), json!(base_url));
    cfg.insert("model".into(), json!(model));
    cfg.insert("apiKey".into(), json!(""));
    if let Some(cid) = connection_id {
        cfg.insert("connectionId".into(), json!(cid));
    }
    let result = write_llm_config(db.pool(), &cfg).await;
    if result.is_ok() {
        crate::settings_api::invalidate_settings_cache();
    }
    result
}

pub(crate) async fn connect_provider(db: &JddsDb, input: ConnectInput) -> Value {
    let pool = db.pool();
    let existing = if let Some(id) = input.connection_id.as_deref().filter(|s| !s.is_empty()) {
        get_custom_connection(pool, id).await
    } else {
        None
    };
    let auth_style = input
        .auth_style
        .clone()
        .or_else(|| existing.as_ref().and_then(|v| value_opt_str(v, "authStyle")));
    let api_key_header = input
        .api_key_header
        .clone()
        .or_else(|| existing.as_ref().and_then(|v| value_opt_str(v, "apiKeyHeader")));
    let api_key_prefix = input
        .api_key_prefix
        .clone()
        .or_else(|| existing.as_ref().and_then(|v| value_opt_str(v, "apiKeyPrefix")));
    let extra_headers = input
        .extra_headers
        .clone()
        .or_else(|| existing.as_ref().and_then(|v| value_opt_map(v, "extraHeaders")));

    let mut api_key = normalize_api_key(input.api_key.as_deref().unwrap_or(""));
    if api_key.is_empty() {
        if let Some(existing) = &existing {
            if let Some(id) = existing.get("id").and_then(Value::as_str) {
                api_key = stored_provider_key(pool, &custom_connection_key_env_var(id))
                    .await
                    .unwrap_or_default();
            }
        }
    }
    let provider_id = input
        .provider_id
        .clone()
        .or_else(|| existing.as_ref().map(|_| "custom".to_string()));
    let base_url = input
        .base_url
        .clone()
        .or_else(|| existing.as_ref().and_then(|v| value_opt_str(v, "baseUrl")));
    let model = input
        .model
        .clone()
        .or_else(|| existing.as_ref().and_then(|v| value_opt_str(v, "model")));
    let target_input = TestConnectionInput {
        provider_id,
        base_url,
        api_key: Some(api_key),
        model,
        auth_style: auth_style.clone(),
        api_key_header: api_key_header.clone(),
        api_key_prefix: api_key_prefix.clone(),
        extra_headers: extra_headers.clone(),
        verify_chat: Some(true),
        ..Default::default()
    };
    let Some(target) = resolve_target(&target_input) else {
        return json!({
            "ok": false,
            "code": "UNKNOWN_PROVIDER",
            "message": "Choose a provider and enter a valid base URL.",
            "models": [],
        });
    };
    let probe = test_connection(
        db,
        TestConnectionInput {
            provider_id: Some(target.provider.id.clone()),
            base_url: Some(target.base_url.clone()),
            api_key: Some(target.api_key.clone()),
            model: Some(target.model.clone()),
            auth_style: auth_style.clone(),
            api_key_header: api_key_header.clone(),
            api_key_prefix: api_key_prefix.clone(),
            extra_headers: extra_headers.clone(),
            verify_chat: Some(true),
            ..Default::default()
        },
    )
    .await;
    let ok = probe.get("ok").and_then(Value::as_bool).unwrap_or(false);
    if !ok {
        let mut map = probe.as_object().cloned().unwrap_or_default();
        map.insert("providerId".into(), json!(target.provider.id));
        map.insert("providerName".into(), json!(target.provider.name));
        map.insert("baseUrl".into(), json!(target.base_url));
        map.insert("model".into(), json!(target.model));
        return Value::Object(map);
    }
    let probe_models: Vec<String> = probe
        .get("models")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let chosen_model = {
        let from_probe = probe.get("model").and_then(Value::as_str).unwrap_or("");
        if !from_probe.is_empty() {
            from_probe.to_string()
        } else if !target.model.is_empty() {
            target.model.clone()
        } else if let Some(first) = probe_models.first() {
            first.clone()
        } else {
            target.provider.model.clone()
        }
    };

    let persist = async {
        if target.provider.id == "custom" {
            let existing_id = existing
                .as_ref()
                .and_then(|v| value_opt_str(v, "id"));
            let name = input.name.clone().or_else(|| {
                existing
                    .as_ref()
                    .and_then(|v| value_opt_str(v, "name"))
            });
            let saved = save_custom_connection(
                pool,
                SaveConnectionInput {
                    id: existing_id,
                    name,
                    base_url: target.base_url.clone(),
                    model: chosen_model.clone(),
                    auth_style: Some(auth_style.clone().unwrap_or_else(|| "bearer".into())),
                    api_key_header: api_key_header.clone(),
                    api_key_prefix: api_key_prefix.clone(),
                    extra_headers: extra_headers.clone().map(Value::Object),
                },
            )
            .await?;
            let saved_id = saved.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let saved_name = saved.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            if !target.api_key.is_empty() {
                save_provider_key(
                    pool,
                    &custom_connection_key_env_var(&saved_id),
                    &target.api_key,
                )
                .await?;
            }
            set_active_llm_config(
                db,
                "custom",
                &target.base_url,
                &chosen_model,
                Some(&saved_id),
            )
            .await?;
            let _ = record_discovered_models(db, "custom", &probe_models).await;
            Ok::<Value, String>(json!({
                "providerId": "custom",
                "providerName": saved_name,
                "baseUrl": target.base_url,
                "model": chosen_model,
                "connectionId": saved_id,
                "connectionName": saved_name,
            }))
        } else {
            if !target.api_key.is_empty() && target.provider.auth_style != "none" {
                let env_var = llm_key_env_var(target.provider, &target.base_url)
                    .or_else(|| target.provider.env_var.clone())
                    .unwrap_or_else(|| "CUSTOM_LLM_API_KEY".to_string());
                save_provider_key(pool, &env_var, &target.api_key).await?;
            }
            set_active_llm_config(
                db,
                &target.provider.id,
                &target.base_url,
                &chosen_model,
                None,
            )
            .await?;
            let _ = record_discovered_models(db, &target.provider.id, &probe_models).await;
            Ok::<Value, String>(json!({
                "providerId": target.provider.id,
                "providerName": target.provider.name,
                "baseUrl": target.base_url,
                "model": chosen_model,
            }))
        }
    }
    .await;
    match persist {
        Ok(extra) => {
            let mut map = probe.as_object().cloned().unwrap_or_default();
            if let Some(extra_map) = extra.as_object() {
                for (k, v) in extra_map {
                    map.insert(k.clone(), v.clone());
                }
            }
            map.insert("models".into(), json!(probe_models));
            map.insert("model".into(), json!(chosen_model));
            Value::Object(map)
        }
        Err(err) => json!({
            "ok": false,
            "code": "INVALID_INPUT",
            "message": "The provider answered, but Eclipse could not save the connection.",
            "detail": err,
            "models": probe_models,
            "model": chosen_model,
            "providerId": target.provider.id,
            "providerName": target.provider.name,
            "baseUrl": target.base_url,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_message_and_friendly_failures_match_provider_shapes() {
        assert_eq!(
            error_body_message("{\"error\":{\"message\":\"bad key\"}}").as_deref(),
            Some("bad key")
        );
        assert_eq!(
            error_body_message("{\"errors\":[{\"detail\":\"nested\"}]}").as_deref(),
            Some("nested")
        );
        assert!(error_body_message("<html>502</html>").is_none());
        assert_eq!(error_body_message("plain words").as_deref(), Some("plain words"));

        let (code, msg) = friendly_http_failure("OpenAI", 401, None);
        assert_eq!(code, "KEY_REJECTED");
        assert!(msg.contains("rejected the key"));
        let (code, _) = friendly_http_failure("OpenCode", 403, Some("permission_error workspace"));
        assert_eq!(code, "NOT_ENTITLED");
        let (code, _) = friendly_http_failure("Groq", 429, Some("monthly usage limit reached"));
        assert_eq!(code, "NOT_ENTITLED");
        let (code, _) = friendly_http_failure("Groq", 429, None);
        assert_eq!(code, "RATE_LIMITED");
        assert_eq!(friendly_http_failure("X", 404, None).0, "MODEL_REJECTED");
        assert_eq!(friendly_http_failure("X", 400, None).0, "REQUEST_REJECTED");
        assert_eq!(friendly_http_failure("X", 500, None).0, "UNREACHABLE");
    }

    #[test]
    fn endpoints_chat_bodies_and_redaction_cover_protocols() {
        let openai = get_provider("openai").unwrap();
        let target = Target {
            provider: openai,
            base_url: "https://api.openai.com/v1".into(),
            api_key: "sk-secret-123456".into(),
            model: "".into(),
            auth: None,
            session_id: None,
            extra_headers: None,
        };
        assert_eq!(models_endpoint(&target), "https://api.openai.com/v1/models");
        assert_eq!(chat_endpoint(&target, "gpt-4o-mini"), "https://api.openai.com/v1/chat/completions");
        assert_eq!(chat_body(&target, "gpt-4o-mini")["max_tokens"], 1);

        let anthropic = get_provider("anthropic").unwrap();
        let a_target = Target {
            provider: anthropic,
            base_url: "https://api.anthropic.com/v1".into(),
            api_key: "sk-ant-12345678".into(),
            model: "".into(),
            auth: None,
            session_id: None,
            extra_headers: None,
        };
        assert_eq!(models_endpoint(&a_target), "https://api.anthropic.com/v1/models");
        assert_eq!(chat_endpoint(&a_target, "claude"), "https://api.anthropic.com/v1/messages");
        assert_eq!(chat_body(&a_target, "claude")["max_tokens"], 1);
        let headers = auth_headers_for_target(&a_target, &a_target.api_key);
        assert_eq!(headers.get("x-api-key").map(String::as_str), Some("sk-ant-12345678"));
        assert_eq!(headers.get("anthropic-version").map(String::as_str), Some("2023-06-01"));

        let google = get_provider("google").unwrap();
        let g_target = Target {
            provider: google,
            base_url: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
            api_key: "AIza-test".into(),
            model: "".into(),
            auth: None,
            session_id: None,
            extra_headers: None,
        };
        assert!(models_endpoint(&g_target).ends_with("/v1beta/models"));
        assert!(chat_endpoint(&g_target, "gemini-2.0-flash").ends_with("/v1beta/models/gemini-2.0-flash:generateContent"));
        assert!(chat_body(&g_target, "m").get("contents").is_some());

        assert_eq!(redact_credential("oops sk-secret-123456!", "sk-secret-123456"), "oops [redacted]!");
        assert_eq!(redact_credential("short sk-1", "sk-1"), "short sk-1");
        assert_eq!(truncate_chars("abcdef", 3), "abc");
    }

    #[tokio::test]
    async fn connect_provider_probes_saves_custom_connection_and_active_config() {
        use axum::routing::{get, post};
        use axum::{Json, Router};
        use std::time::{SystemTime, UNIX_EPOCH};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mock = Router::new()
            .route(
                "/v1/models",
                get(|| async { Json(json!({"data": [{"id": "model-a"}]})) }),
            )
            .route(
                "/v1/chat/completions",
                post(|| async {
                    Json(json!({"choices": [{"message": {"content": "pong"}}]}))
                }),
            );
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });

        let path = std::env::temp_dir().join(format!(
            "be-llm-connect-test-{}-{}.db",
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

        let result = connect_provider(
            &db,
            ConnectInput {
                provider_id: Some("custom".into()),
                base_url: Some(format!("http://{addr}/v1")),
                api_key: Some("secret-key-1234".into()),
                model: Some("model-a".into()),
                name: Some("Mock GW".into()),
                ..Default::default()
            },
        )
        .await;
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(result["providerId"], "custom");
        assert_eq!(result["providerName"], "Mock GW");
        assert_eq!(result["model"], "model-a");
        assert_eq!(result["models"], json!(["model-a"]));
        let conn_id = result["connectionId"].as_str().unwrap().to_string();
        assert!(conn_id.starts_with("mock-gw-"));

        let saved = get_custom_connection(db.pool(), &conn_id).await.unwrap();
        assert_eq!(saved["baseUrl"], format!("http://{addr}/v1"));
        assert_eq!(saved["model"], "model-a");
        assert_eq!(
            stored_provider_key(db.pool(), &custom_connection_key_env_var(&conn_id))
                .await
                .as_deref(),
            Some("secret-key-1234")
        );
        let cfg = current_llm_config(db.pool()).await;
        assert_eq!(cfg["provider"], "custom");
        assert_eq!(cfg["connectionId"], conn_id);
        assert_eq!(cfg["apiKey"], "");

        // Unknown custom URL fails honestly without persisting.
        let bad = connect_provider(
            &db,
            ConnectInput {
                provider_id: Some("custom".into()),
                base_url: Some("not a url []".into()),
                api_key: Some("x".into()),
                ..Default::default()
            },
        )
        .await;
        assert_eq!(bad["ok"], false);
        assert_eq!(bad["code"], "UNKNOWN_PROVIDER");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn resolve_target_handles_custom_auth_and_unknown_providers() {
        let input = TestConnectionInput {
            provider_id: Some("custom".into()),
            base_url: Some("https://gw.example.com/v1/".into()),
            api_key: Some(" secret-key ".into()),
            model: Some(" m1 ".into()),
            auth_style: Some("x-api-key".into()),
            api_key_prefix: Some("Token ".into()),
            ..Default::default()
        };
        let t = resolve_target(&input).unwrap();
        assert_eq!(t.base_url, "https://gw.example.com/v1");
        assert_eq!(t.api_key, "secret-key");
        assert_eq!(t.model, "m1");
        assert_eq!(t.auth, Some(("x-api-key".into(), "Token ".into())));
        assert!(resolve_target(&TestConnectionInput {
            provider_id: Some("nope".into()),
            base_url: None,
            ..Default::default()
        })
        .is_none());
        // Base URL fallback provider inference.
        let inferred = resolve_target(&TestConnectionInput {
            base_url: Some("https://api.openai.com/v1".into()),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(inferred.provider.id, "openai");
    }
}
