//! Native `GET / POST /api/settings` â€” unified non-secret settings snapshot and
//! updates (LLM provider config masked, news feeds, preferences, integrations,
//! privacy mode). Mirrors `src/app/api/settings/route.ts`,
//! `src/lib/settings.ts`, `privacy-store.ts`, `settings-route-cache.ts` and
//! `clearParkedCredentials`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};

use crate::guard;
use crate::journal_trades::{iso_from_ms, now_ms};
use crate::llm_connections::{
    auth_for_connection, get_custom_connection, write_llm_config,
};
use crate::provider_registry::{get_provider, provider_for_base_url};
use crate::provider_vault::{custom_connection_key_env_var, stored_provider_key};

const CACHE_TTL_MS: i64 = 60 * 1000;
const LLM_KEY: &str = "llm_config";
const NEWS_FEEDS_KEY: &str = "news_feeds";
const PREFS_KEY: &str = "app_preferences";
const PRIVACY_CONFIG_KEY: &str = "privacy_config";

const CATALOG_ENV_VARS: [&str; 29] = [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "OLLAMA_BASE_URL",
    "OLLAMA_API_KEY",
    "GROQ_API_KEY",
    "DEEPSEEK_API_KEY",
    "MISTRAL_API_KEY",
    "GEMINI_API_KEY",
    "XAI_API_KEY",
    "OPENROUTER_API_KEY",
    "OPENCODE_API_KEY",
    "OPENCODE_GO_API_KEY",
    "TOGETHER_API_KEY",
    "PERPLEXITY_API_KEY",
    "FIREWORKS_API_KEY",
    "CUSTOM_LLM_API_KEY",
    "YAHOO_FINANCE_ENABLED",
    "FINNHUB_API_KEY",
    "POLYGON_API_KEY",
    "ALPHAVANTAGE_API_KEY",
    "TWELVE_DATA_API_KEY",
    "MARKETSTACK_API_KEY",
    "COINGECKO_API_KEY",
    "COINMARKETCAP_API_KEY",
    "FRED_API_KEY",
    "BEA_API_KEY",
    "BLS_API_KEY",
    "TRADING_ECONOMICS_API_KEY",
    "AKSHARE_API_KEY",
];

const LOCAL_MODELS_VALUES: [&str; 7] = [
    "local-models",
    "local_models",
    "local",
    "local-only",
    "local_only",
    "no-cloud",
    "nocloud",
];

#[derive(Clone)]
struct SettingsApiState {
    db: JddsDb,
    python_base: String,
}

pub fn build_settings_api_router(db: JddsDb, python_base: String) -> Router {
    Router::new()
        .route("/api/settings", get(get_settings).post(post_settings))
        .with_state(SettingsApiState { db, python_base })
}

/* ------------------------------------------------------------ helpers */

fn js_truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|v| v != 0.0 && !v.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn value_from_f64(v: f64) -> Value {
    if !v.is_finite() {
        return Value::Null;
    }
    if v == 0.0 {
        return json!(0);
    }
    if v.fract() == 0.0 && v.abs() <= i64::MAX as f64 {
        return json!(v as i64);
    }
    serde_json::Number::from_f64(v)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

fn js_number_coerce(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                Some(0.0)
            } else {
                t.parse::<f64>().ok().filter(|v| v.is_finite())
            }
        }
        Value::Bool(true) => Some(1.0),
        Value::Bool(false) | Value::Null => Some(0.0),
        _ => None,
    }
}

fn env_nonempty(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .filter(|v| !v.is_empty())
}

fn env_truthy(name: &str) -> bool {
    std::env::var(name).map(|v| !v.is_empty()).unwrap_or(false)
}

async fn get_config(pool: &sqlx::SqlitePool, key: &str) -> Option<String> {
    sqlx::query_scalar::<_, Option<String>>("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .flatten()
}

async fn set_config(pool: &sqlx::SqlitePool, key: &str, value: &str) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(value)
    .execute(pool)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

async fn get_config_object(
    pool: &sqlx::SqlitePool,
    key: &str,
    fallback: Map<String, Value>,
) -> Map<String, Value> {
    let Some(raw) = get_config(pool, key).await else {
        return fallback;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return fallback;
    };
    let Some(obj) = parsed.as_object() else {
        return fallback;
    };
    let mut merged = fallback;
    for (k, v) in obj {
        merged.insert(k.clone(), v.clone());
    }
    merged
}

/* ------------------------------------------------------------ privacy */

fn env_privacy_mode() -> &'static str {
    let raw = std::env::var("ECLIPSE_PRIVACY")
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    if LOCAL_MODELS_VALUES.contains(&raw.as_str()) {
        "local-models"
    } else {
        "off"
    }
}

async fn stored_privacy(pool: &sqlx::SqlitePool) -> Option<bool> {
    let raw = get_config(pool, PRIVACY_CONFIG_KEY).await?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    parsed.get("localModelsOnly").and_then(Value::as_bool)
}

async fn current_privacy_mode(pool: &sqlx::SqlitePool) -> &'static str {
    match stored_privacy(pool).await {
        Some(true) => "local-models",
        Some(false) => "off",
        None => env_privacy_mode(),
    }
}

fn pack_privacy(mode: &str, env_mode: &str) -> Value {
    json!({
        "localModelsOnly": mode == "local-models",
        "mode": mode,
        "source": "setting",
        "envDefault": env_mode,
    })
}

async fn get_privacy_config(pool: &sqlx::SqlitePool) -> Value {
    let env_mode = env_privacy_mode();
    match stored_privacy(pool).await {
        Some(true) => pack_privacy("local-models", env_mode),
        Some(false) => pack_privacy("off", env_mode),
        None => {
            let source = if std::env::var("ECLIPSE_PRIVACY")
                .map(|v| !v.trim().is_empty())
                .unwrap_or(false)
            {
                "environment"
            } else {
                "default"
            };
            json!({
                "localModelsOnly": env_mode == "local-models",
                "mode": env_mode,
                "source": source,
                "envDefault": env_mode,
            })
        }
    }
}

async fn set_privacy_config(pool: &sqlx::SqlitePool, local_models_only: bool) -> Result<Value, String> {
    let mode = if local_models_only { "local-models" } else { "off" };
    let payload = json!({
        "localModelsOnly": local_models_only,
        "updatedAt": iso_from_ms(now_ms()),
    });
    set_config(pool, PRIVACY_CONFIG_KEY, &payload.to_string()).await?;
    Ok(pack_privacy(mode, env_privacy_mode()))
}

fn privacy_assertion_message() -> &'static str {
    "Local-only privacy mode is on (ECLIPSE_PRIVACY=local-models or the saved privacy setting): the configured model provider is remote, so the request was blocked before any data left this machine. Turn off Settings \u{2192} AI \u{2192} Privacy \u{2192} \u{201c}Use models on this computer only\u{201d}, point the provider at a local server (Ollama / LM Studio), or unset ECLIPSE_PRIVACY."
}

fn privacy_allows(mode: &str, base_url: &str, provider: &str) -> bool {
    if mode != "local-models" {
        return true;
    }
    if provider.trim().to_lowercase() == "mock" {
        return true;
    }
    !base_url.is_empty() && is_local_base_url(base_url)
}

/* ------------------------------------------------------------ privacy-aware URL */

fn is_local_base_url(raw: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw) else {
        return false;
    };
    let host = url.host_str().unwrap_or("").to_lowercase();
    matches!(
        host.as_str(),
        "localhost" | "127.0.0.1" | "[::1]" | "::1" | "0.0.0.0"
    )
}

fn check_outbound_url(raw: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw) else {
        return false;
    };
    if url.scheme() != "http" && url.scheme() != "https" {
        return false;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let hostname = host.to_lowercase();
    let bare = hostname.trim_start_matches('[').trim_end_matches(']');
    let blocked = bare == "localhost"
        || bare == "::1"
        || bare.starts_with("127.")
        || bare.starts_with("0.")
        || bare.starts_with("10.")
        || bare.starts_with("169.254.")
        || bare.starts_with("192.168.")
        || bare.starts_with("fe80:")
        || bare.starts_with("fc00:")
        || bare.starts_with("fd")
        || bare.ends_with(".local")
        || bare.ends_with(".internal")
        || {
            let parts: Vec<&str> = bare.split('.').collect();
            parts.len() == 2
                && parts[0] == "172"
                && parts[1].parse::<u16>().map(|o| (16..=31).contains(&o)).unwrap_or(false)
        };
    if blocked {
        return false;
    }
    // Pure IPv4 literals are rejected even when outside private ranges.
    let octets: Vec<&str> = bare.split('.').collect();
    if octets.len() == 4
        && octets
            .iter()
            .all(|p| (1..=3).contains(&p.len()) && p.chars().all(|c| c.is_ascii_digit()))
    {
        return false;
    }
    true
}

/* ------------------------------------------------------------ LLM config */

fn default_llm_map() -> Map<String, Value> {
    let mut map = Map::new();
    map.insert("provider".into(), json!("auto"));
    map.insert("baseUrl".into(), json!("https://api.openai.com/v1"));
    map.insert("apiKey".into(), json!(""));
    map.insert("model".into(), json!("gpt-4o-mini"));
    map
}

async fn read_llm_config_raw(pool: &sqlx::SqlitePool) -> Map<String, Value> {
    let mut cfg = get_config_object(pool, LLM_KEY, default_llm_map()).await;
    let env_provider = if env_nonempty("OLLAMA_BASE_URL").is_some() {
        "ollama"
    } else if env_nonempty("ANTHROPIC_API_KEY").is_some() {
        "anthropic"
    } else if env_nonempty("OPENAI_API_KEY").is_some() {
        "openai"
    } else {
        "mock"
    };
    let mut base_url = cfg
        .get("baseUrl")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("https://api.openai.com/v1")
        .to_string();
    let mut model = cfg
        .get("model")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("gpt-4o-mini")
        .to_string();
    let mut api_key = cfg
        .get("apiKey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let provider = cfg
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .to_string();
    if provider == "auto" {
        if let Some(ollama) = env_nonempty("OLLAMA_BASE_URL") {
            base_url = format!("{}/v1", ollama.trim_end_matches('/'));
            model = env_nonempty("OLLAMA_MODEL").unwrap_or_else(|| "llama3.1".to_string());
            api_key = env_nonempty("OLLAMA_API_KEY").unwrap_or_else(|| "ollama".to_string());
            let mut out = Map::new();
            out.insert("provider".into(), json!(env_provider));
            out.insert("baseUrl".into(), json!(base_url));
            out.insert("model".into(), json!(model));
            out.insert("apiKey".into(), json!(api_key));
            return out;
        }
        if let Some(anthropic_key) = env_nonempty("ANTHROPIC_API_KEY") {
            base_url = env_nonempty("ANTHROPIC_BASE_URL")
                .unwrap_or_else(|| "https://api.anthropic.com".to_string());
            model = env_nonempty("ANTHROPIC_MODEL")
                .unwrap_or_else(|| "claude-sonnet-4-20250514".to_string());
            api_key = anthropic_key;
            let mut out = Map::new();
            out.insert("provider".into(), json!(env_provider));
            out.insert("baseUrl".into(), json!(base_url));
            out.insert("model".into(), json!(model));
            out.insert("apiKey".into(), json!(api_key));
            return out;
        }
        if let Some(openai_key) = env_nonempty("OPENAI_API_KEY") {
            base_url = env_nonempty("OPENAI_BASE_URL")
                .unwrap_or_else(|| "https://api.openai.com/v1".to_string());
            model = env_nonempty("OPENAI_MODEL").unwrap_or_else(|| "gpt-4o-mini".to_string());
            api_key = openai_key;
            let mut out = Map::new();
            out.insert("provider".into(), json!(env_provider));
            out.insert("baseUrl".into(), json!(base_url));
            out.insert("model".into(), json!(model));
            out.insert("apiKey".into(), json!(api_key));
            return out;
        }
        let mut out = Map::new();
        out.insert("provider".into(), json!(env_provider));
        out.insert("baseUrl".into(), json!(base_url));
        out.insert("model".into(), json!(model));
        out.insert("apiKey".into(), json!(api_key));
        return out;
    }
    cfg.insert("baseUrl".into(), json!(base_url));
    cfg.insert("model".into(), json!(model));
    cfg.insert("apiKey".into(), json!(api_key));
    cfg
}

fn llm_key_env_var(provider: &str, base_url: &str, connection_id: Option<&str>) -> Option<String> {
    if provider == "custom" {
        if let Some(cid) = connection_id.filter(|s| !s.is_empty()) {
            return Some(custom_connection_key_env_var(cid));
        }
    }
    if !provider.is_empty() && !matches!(provider, "custom" | "auto" | "mock") {
        if let Some(preset) = get_provider(provider) {
            if let Some(env) = preset.env_var.as_deref() {
                if !preset.keyless {
                    return Some(env.to_string());
                }
            }
        }
    }
    if provider != "custom" {
        if let Some(preset) = provider_for_base_url(base_url) {
            if let Some(env) = preset.env_var.as_deref() {
                if !preset.keyless {
                    return Some(env.to_string());
                }
            }
        }
    }
    if provider == "custom" || (!base_url.is_empty() && !is_local_base_url(base_url)) {
        return Some("CUSTOM_LLM_API_KEY".to_string());
    }
    None
}

async fn get_llm_config(pool: &sqlx::SqlitePool) -> Map<String, Value> {
    let mut cfg = read_llm_config_raw(pool).await;
    let api_key = cfg
        .get("apiKey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if !api_key.is_empty() && api_key != "local" {
        return cfg;
    }
    let base_url = cfg
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let provider = cfg
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let connection_id = cfg
        .get("connectionId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let Some(env_var) = llm_key_env_var(&provider, &base_url, connection_id.as_deref()) else {
        let local = is_local_base_url(&base_url);
        cfg.insert(
            "apiKey".into(),
            if local {
                json!("local")
            } else {
                cfg.get("apiKey").cloned().unwrap_or_else(|| json!(""))
            },
        );
        return cfg;
    };
    let mut key = env_nonempty(&env_var).unwrap_or_default();
    if key.is_empty() {
        key = stored_provider_key(pool, &env_var)
            .await
            .filter(|s| !s.is_empty())
            .unwrap_or_default();
    }
    if key.is_empty() && connection_id.is_none() && env_var != "CUSTOM_LLM_API_KEY" {
        let mut fallback = env_nonempty("CUSTOM_LLM_API_KEY").unwrap_or_default();
        if fallback.is_empty() {
            fallback = stored_provider_key(pool, "CUSTOM_LLM_API_KEY")
                .await
                .filter(|s| !s.is_empty())
                .unwrap_or_default();
        }
        key = fallback;
    }
    cfg.insert("apiKey".into(), json!(key));
    if provider == "custom" {
        if let Some(cid) = connection_id.as_deref() {
            if let Some(connection) = get_custom_connection(pool, cid).await {
                let (header, prefix) = auth_for_connection(&connection);
                cfg.insert("apiKeyHeader".into(), json!(header));
                cfg.insert("apiKeyPrefix".into(), json!(prefix));
                if let Some(extra) = connection.get("extraHeaders").filter(|v| !v.is_null()) {
                    cfg.insert("extraHeaders".into(), extra.clone());
                }
            }
        }
    }
    cfg
}

fn mask_llm_config(cfg: &Map<String, Value>) -> Value {
    let mut out = Map::new();
    out.insert(
        "provider".into(),
        cfg.get("provider").cloned().unwrap_or(Value::Null),
    );
    out.insert(
        "baseUrl".into(),
        cfg.get("baseUrl").cloned().unwrap_or(Value::Null),
    );
    out.insert("model".into(), cfg.get("model").cloned().unwrap_or(Value::Null));
    out.insert(
        "hasApiKey".into(),
        json!(js_truthy(cfg.get("apiKey"))),
    );
    for key in [
        "connectionId",
        "contextWindow",
        "temperature",
        "maxTokens",
        "apiStyle",
        "reasoningEffort",
        "routingPolicy",
        "codingModel",
    ] {
        if let Some(value) = cfg.get(key) {
            out.insert(key.to_string(), value.clone());
        }
    }
    Value::Object(out)
}

enum SettingsError {
    Privacy(String),
    Other(String),
}

async fn set_llm_config(
    pool: &sqlx::SqlitePool,
    incoming: &Map<String, Value>,
) -> Result<Map<String, Value>, SettingsError> {
    let next = read_llm_config_raw(pool).await;
    let mut merged = next;
    for (k, v) in incoming {
        merged.insert(k.clone(), v.clone());
    }
    for key in [
        "contextWindow",
        "reasoningEffort",
        "temperature",
        "maxTokens",
        "routingPolicy",
        "codingModel",
    ] {
        if matches!(incoming.get(key), Some(Value::Null)) {
            merged.remove(key);
        }
    }
    if let Some(value) = merged.get("temperature").cloned() {
        match value.as_f64().filter(|v| v.is_finite()) {
            Some(t) => {
                merged.insert("temperature".into(), value_from_f64(t.clamp(0.0, 2.0)));
            }
            None => {
                merged.remove("temperature");
            }
        }
    }
    if let Some(value) = merged.get("maxTokens").cloned() {
        let tokens = js_number_coerce(Some(&value)).map(|v| v.floor());
        match tokens.filter(|t| t.is_finite() && *t >= 1.0) {
            Some(t) => {
                merged.insert("maxTokens".into(), json!(t.min(1_000_000.0) as i64));
            }
            None => {
                merged.remove("maxTokens");
            }
        }
    }
    let provider = merged
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if provider != "custom" {
        merged.remove("connectionId");
        merged.remove("apiKeyHeader");
        merged.remove("apiKeyPrefix");
    } else {
        merged.remove("apiKeyHeader");
        merged.remove("apiKeyPrefix");
        if !js_truthy(merged.get("connectionId")) {
            merged.remove("connectionId");
        }
    }
    if merged.get("apiKey").and_then(Value::as_str) == Some("local") {
        merged.insert("apiKey".into(), json!(""));
    }
    let mode = current_privacy_mode(pool).await;
    let base_url = merged
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if !privacy_allows(mode, &base_url, &provider) {
        return Err(SettingsError::Privacy(privacy_assertion_message().to_string()));
    }
    if provider != "mock" && !js_truthy(merged.get("apiKey")) && is_local_base_url(&base_url) {
        merged.insert("apiKey".into(), json!("local"));
    }
    write_llm_config(pool, &merged)
        .await
        .map_err(SettingsError::Other)?;
    Ok(merged)
}

/* ------------------------------------------------------------ integrations */

fn get_integrations_status(llm: &Map<String, Value>) -> Value {
    let provider = llm
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .to_string();
    let model = llm
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("gpt-4o-mini")
        .to_string();
    let has_key = llm
        .get("apiKey")
        .and_then(Value::as_str)
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    let base_url = llm.get("baseUrl").and_then(Value::as_str).unwrap_or("");
    let mut env_flags = Map::new();
    for key in CATALOG_ENV_VARS {
        env_flags.insert(key.to_string(), json!(env_truthy(key)));
    }
    json!({
        "llm": {
            "provider": provider,
            "model": model,
            "configured": provider != "mock" && (has_key || is_local_base_url(base_url)),
        },
        "yahoo": std::env::var("YAHOO_FINANCE_ENABLED").map(|v| v == "true").unwrap_or(false),
        "fred": env_truthy("FRED_API_KEY"),
        "bea": env_truthy("BEA_API_KEY"),
        "bls": env_truthy("BLS_API_KEY"),
        "tradingEconomics": env_truthy("TRADING_ECONOMICS_API_KEY"),
        "akshare": env_truthy("AKSHARE_API_KEY"),
        "database": true,
        "envFlags": env_flags,
    })
}

/* ------------------------------------------------------------ feeds + prefs */

fn default_news_feeds() -> Vec<Value> {
    serde_json::from_str(include_str!("news_feeds.json")).unwrap_or_default()
}

pub(crate) async fn get_news_feeds(pool: &sqlx::SqlitePool) -> Vec<Value> {
    let defaults = default_news_feeds();
    let Some(raw) = get_config(pool, NEWS_FEEDS_KEY).await else {
        return defaults;
    };
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Array(arr)) if !arr.is_empty() => arr,
        _ => defaults,
    }
}

async fn set_news_feeds(pool: &sqlx::SqlitePool, feeds: &[Value]) -> Vec<Value> {
    let defaults = default_news_feeds();
    let mut clean: Vec<Value> = Vec::with_capacity(feeds.len());
    for feed in feeds {
        if let Some(obj) = feed.as_object() {
            let id = obj.get("id").and_then(Value::as_str);
            let base = id
                .and_then(|id| {
                    defaults.iter().find(|d| d.get("id").and_then(Value::as_str) == Some(id))
                })
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            let mut merged = base;
            for (k, v) in obj {
                merged.insert(k.clone(), v.clone());
            }
            clean.push(Value::Object(merged));
        } else {
            clean.push(feed.clone());
        }
    }
    let _ = set_config(pool, NEWS_FEEDS_KEY, &Value::Array(clean.clone()).to_string()).await;
    clean
}

fn default_preferences() -> Map<String, Value> {
    let mut map = Map::new();
    map.insert("theme".into(), json!("dark"));
    map.insert("defaultMarket".into(), json!("US"));
    map.insert("refreshMs".into(), json!(15000));
    map.insert("timeZone".into(), json!("UTC"));
    map
}

async fn get_preferences(pool: &sqlx::SqlitePool) -> Map<String, Value> {
    get_config_object(pool, PREFS_KEY, default_preferences()).await
}

async fn set_preferences(
    pool: &sqlx::SqlitePool,
    prefs: &Map<String, Value>,
) -> Map<String, Value> {
    let mut next = get_preferences(pool).await;
    for (k, v) in prefs {
        next.insert(k.clone(), v.clone());
    }
    let _ = set_config(pool, PREFS_KEY, &Value::Object(next.clone()).to_string()).await;
    next
}

/* ------------------------------------------------------------ cache + payload */

fn settings_cache() -> &'static Mutex<Option<(i64, Value)>> {
    static CACHE: OnceLock<Mutex<Option<(i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// Drop the cached settings payload (used after setup writes LLM/source state).
pub(crate) fn invalidate_settings_cache() {
    crate::model_settings::bump_model_settings_generation();
    crate::harness_chat_models::invalidate_chat_models_cache();
    *settings_cache().lock().unwrap_or_else(|e| e.into_inner()) = None;
}

fn rebuild_in_flight() -> &'static AtomicBool {
    static FLAG: AtomicBool = AtomicBool::new(false);
    &FLAG
}

async fn build_settings_payload(state: &SettingsApiState) -> Value {
    let pool = state.db.pool();
    let llm = get_llm_config(pool).await;
    let feeds = get_news_feeds(pool).await;
    let prefs = get_preferences(pool).await;
    let integrations = get_integrations_status(&llm);
    let privacy = get_privacy_config(pool).await;
    json!({
        "llm": mask_llm_config(&llm),
        "newsFeeds": feeds,
        "preferences": Value::Object(prefs),
        "integrations": integrations,
        "privacy": privacy,
    })
}

fn start_background_rebuild(state: &SettingsApiState) {
    if rebuild_in_flight().swap(true, Ordering::SeqCst) {
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        let data = build_settings_payload(&state).await;
        *settings_cache().lock().unwrap_or_else(|e| e.into_inner()) =
            Some((now_ms(), data));
        rebuild_in_flight().store(false, Ordering::SeqCst);
    });
}

async fn clear_parked_credentials(python_base: &str) {
    if python_base.trim().is_empty() {
        return;
    }
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(2))
        .build()
    else {
        return;
    };
    let url = format!(
        "{}/model-runtime/credentials/reset",
        python_base.trim_end_matches('/')
    );
    let mut req = client.post(url);
    if let Some(token) = guard::operator_token() {
        req = req.header("X-Harness-Operator", token);
    }
    let _ = tokio::time::timeout(Duration::from_secs(2), req.send()).await;
}

/* ------------------------------------------------------------ routes */

async fn get_settings(State(state): State<SettingsApiState>) -> Response {
    if let Some((at, data)) = settings_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
    {
        if now_ms() - at < CACHE_TTL_MS {
            return Json(data).into_response();
        }
        start_background_rebuild(&state);
        return Json(data).into_response();
    }
    let data = build_settings_payload(&state).await;
    *settings_cache().lock().unwrap_or_else(|e| e.into_inner()) =
        Some((now_ms(), data.clone()));
    Json(data).into_response()
}

async fn post_settings(
    State(state): State<SettingsApiState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body: Map<String, Value> = match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    };
    let pool = state.db.pool();

    // Apply privacy first: turning local-only off + saving a remote provider in
    // one request must not be refused by the old mode.
    let mut privacy: Option<Value> = None;
    match body.get("privacy") {
        Some(Value::Object(p)) => match p.get("localModelsOnly") {
            Some(Value::Bool(local)) => match set_privacy_config(pool, *local).await {
                Ok(cfg) => privacy = Some(cfg),
                Err(message) => {
                    return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": message })))
                        .into_response()
                }
            },
            _ => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "privacy.localModelsOnly must be a boolean" })),
                )
                    .into_response()
            }
        },
        Some(Value::Array(_)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "privacy.localModelsOnly must be a boolean" })),
            )
                .into_response()
        }
        _ => {}
    }

    if body.get("llm").map(|v| js_truthy(Some(v))).unwrap_or(false) {
        let mut incoming = body
            .get("llm")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        if !js_truthy(incoming.get("apiKey")) {
            incoming.remove("apiKey");
        }
        match set_llm_config(pool, &incoming).await {
            Ok(_) => {}
            Err(SettingsError::Privacy(message)) => {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": message, "code": "PRIVACY_LOCAL_MODELS_ONLY" })),
                )
                    .into_response()
            }
            Err(SettingsError::Other(message)) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": message })),
                )
                    .into_response()
            }
        }
        clear_parked_credentials(&state.python_base).await;
    }

    if let Some(Value::Array(feeds)) = body.get("newsFeeds") {
        let mut blocked: Vec<String> = Vec::new();
        for feed in feeds {
            let url = feed.get("url").and_then(Value::as_str);
            let safe = url.map(check_outbound_url).unwrap_or(false);
            if !safe {
                blocked.push(url.unwrap_or("").to_string());
            }
        }
        if !blocked.is_empty() {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": format!("Blocked feed URL(s): {}", blocked.join(", ")) })),
            )
                .into_response();
        }
        set_news_feeds(pool, feeds).await;
    }

    if body
        .get("preferences")
        .map(|v| js_truthy(Some(v)))
        .unwrap_or(false)
    {
        if let Some(prefs) = body.get("preferences").and_then(Value::as_object) {
            set_preferences(pool, prefs).await;
        }
    }

    let llm = get_llm_config(pool).await;
    let feeds = get_news_feeds(pool).await;
    let prefs = get_preferences(pool).await;
    let resolved_privacy = match privacy {
        Some(cfg) => cfg,
        None => get_privacy_config(pool).await,
    };
    let payload = json!({
        "llm": mask_llm_config(&llm),
        "newsFeeds": feeds,
        "preferences": Value::Object(prefs),
        "privacy": resolved_privacy,
    });
    let cached = {
        settings_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    };
    if let Some((_, cached)) = cached {
        let mut updated = cached.as_object().cloned().unwrap_or_default();
        if let Some(payload_obj) = payload.as_object() {
            for key in ["llm", "newsFeeds", "preferences", "privacy"] {
                if let Some(v) = payload_obj.get(key) {
                    updated.insert(key.to_string(), v.clone());
                }
            }
        }
        *settings_cache().lock().unwrap_or_else(|e| e.into_inner()) =
            Some((now_ms(), Value::Object(updated)));
    }
    let mut out = Map::new();
    out.insert("success".into(), json!(true));
    if let Some(obj) = payload.as_object() {
        for (k, v) in obj {
            out.insert(k.clone(), v.clone());
        }
    }
    Json(Value::Object(out)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    async fn isolated_test_lock() -> tokio::sync::MutexGuard<'static, ()> {
        static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let guard = LOCK.lock().await;
        *settings_cache().lock().unwrap_or_else(|e| e.into_inner()) = None;
        guard
    }

    async fn test_db() -> (JddsDb, std::path::PathBuf) {
        static NEXT_DB: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "be-settings-api-test-{}-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0),
            NEXT_DB.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE IF NOT EXISTS SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        (db, path)
    }

    fn local_headers() -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3000"));
        headers
    }

    #[test]
    fn validates_outbound_urls_and_embeds_all_default_feeds() {
        assert!(check_outbound_url("https://example.com/feed.xml"));
        assert!(check_outbound_url("http://feeds.bbci.co.uk/news/world/rss.xml"));
        assert!(!check_outbound_url("http://127.0.0.1/feed"));
        assert!(!check_outbound_url("http://10.0.0.1/x"));
        assert!(!check_outbound_url("http://172.20.1.1/x"));
        assert!(!check_outbound_url("http://192.168.1.1/x"));
        assert!(!check_outbound_url("http://localhost/x"));
        assert!(!check_outbound_url("http://foo.local/x"));
        assert!(!check_outbound_url("ftp://example.com/x"));
        assert!(!check_outbound_url("https://169.254.169.254/latest"));
        assert!(!check_outbound_url("https://8.8.8.8/x"));
        assert!(!check_outbound_url("not a url"));
        assert!(is_local_base_url("http://localhost:11434/v1"));
        assert!(is_local_base_url("http://127.0.0.1:1234/v1"));
        assert!(!is_local_base_url("https://api.openai.com/v1"));

        let feeds = default_news_feeds();
        assert_eq!(feeds.len(), 74);
        assert_eq!(feeds[0]["id"], "sec-press");
        assert_eq!(feeds[feeds.len() - 1]["id"], "marginal-rev");
    }

    #[tokio::test]
    async fn settings_get_masks_key_and_post_persists_feeds_prefs_privacy_llm() {
        let _isolation = isolated_test_lock().await;
        let (db, path) = test_db().await;
        let state = SettingsApiState {
            db: db.clone(),
            python_base: String::new(),
        };
        set_config(
            db.pool(),
            LLM_KEY,
            &json!({"provider":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt","apiKey":"secret-key-value"}).to_string(),
        )
        .await
        .unwrap();

        let resp = get_settings(State(state.clone())).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        assert!(!text.contains("secret-key-value"));
        let json: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json["llm"]["provider"], "openai");
        assert_eq!(json["llm"]["hasApiKey"], true);
        assert_eq!(json["newsFeeds"].as_array().unwrap().len(), 74);
        assert_eq!(json["preferences"]["theme"], "dark");
        assert_eq!(json["integrations"]["database"], true);
        assert_eq!(json["integrations"]["envFlags"].as_object().unwrap().len(), 29);
        assert!(json["privacy"].get("mode").is_some());

        // Cross-origin mutation refused before writing.
        let mut evil = local_headers();
        evil.insert("origin", HeaderValue::from_static("http://evil.example"));
        let resp = post_settings(
            State(state.clone()),
            evil,
            Bytes::from(json!({"preferences": {"theme": "light"}}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        assert_eq!(get_preferences(db.pool()).await["theme"], "dark");

        // Unsafe feed URL rejected with 400.
        let resp = post_settings(
            State(state.clone()),
            local_headers(),
            Bytes::from(
                json!({"newsFeeds": [{"id": "x", "url": "http://127.0.0.1/feed"}]}).to_string(),
            ),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(json["error"].as_str().unwrap().contains("Blocked feed URL(s)"));

        // Non-boolean privacy rejected.
        let resp = post_settings(
            State(state.clone()),
            local_headers(),
            Bytes::from(json!({"privacy": {"localModelsOnly": "yes"}}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Full save: preferences, feeds (merged with default metadata), llm.
        let feed = json!({"id": "sec-press", "url": "https://www.sec.gov/news/pressreleases.rss", "enabled": false});
        let resp = post_settings(
            State(state.clone()),
            local_headers(),
            Bytes::from(
                json!({
                    "preferences": {"theme": "light", "refreshMs": 5000},
                    "newsFeeds": [feed],
                    "privacy": {"localModelsOnly": false},
                    "llm": {"provider": "openai", "baseUrl": "https://api.openai.com/v1", "model": "gpt-4o-mini", "temperature": 5, "maxTokens": 100.9}
                })
                .to_string(),
            ),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["success"], true);
        assert_eq!(json["preferences"]["theme"], "light");
        assert_eq!(json["preferences"]["defaultMarket"], "US");
        assert_eq!(json["newsFeeds"].as_array().unwrap().len(), 1);
        assert_eq!(json["newsFeeds"][0]["source"], "SEC");
        assert_eq!(json["newsFeeds"][0]["enabled"], false);
        assert_eq!(json["privacy"]["source"], "setting");
        assert_eq!(json["privacy"]["localModelsOnly"], false);
        assert_eq!(json["llm"]["temperature"], 2);
        assert_eq!(json["llm"]["maxTokens"], 100);
        assert_eq!(json["llm"]["hasApiKey"], true);
        assert!(!json.to_string().contains("secret-key-value"));

        // State persisted to SystemConfig.
        let stored_llm: Value =
            serde_json::from_str(&get_config(db.pool(), LLM_KEY).await.unwrap()).unwrap();
        assert_eq!(stored_llm["provider"], "openai");
        assert_eq!(stored_llm["temperature"], 2);
        assert_eq!(stored_llm["maxTokens"], 100);
        let stored_prefs = get_preferences(db.pool()).await;
        assert_eq!(stored_prefs["theme"], "light");
        assert_eq!(stored_prefs["refreshMs"], 5000);
        let stored_feeds = get_news_feeds(db.pool()).await;
        assert_eq!(stored_feeds[0]["id"], "sec-press");
        assert_eq!(stored_feeds[0]["enabled"], false);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn privacy_local_models_blocks_remote_provider_after_turn_on() {
        let _isolation = isolated_test_lock().await;
        let (db, path) = test_db().await;
        let state = SettingsApiState {
            db: db.clone(),
            python_base: String::new(),
        };
        // Turning local-only ON and saving a remote provider blocks fail-closed.
        let resp = post_settings(
            State(state.clone()),
            local_headers(),
            Bytes::from(
                json!({
                    "privacy": {"localModelsOnly": true},
                    "llm": {"provider": "openai", "baseUrl": "https://api.openai.com/v1", "model": "gpt-4o-mini"}
                })
                .to_string(),
            ),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["code"], "PRIVACY_LOCAL_MODELS_ONLY");

        // Privacy was persisted (applied before llm save).
        assert_eq!(get_privacy_config(db.pool()).await["localModelsOnly"], true);

        // A local provider is allowed.
        let resp = post_settings(
            State(state.clone()),
            local_headers(),
            Bytes::from(
                json!({"llm": {"provider": "ollama", "baseUrl": "http://localhost:11434/v1", "model": "llama3.1"}})
                    .to_string(),
            ),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let stored: Value =
            serde_json::from_str(&get_config(db.pool(), LLM_KEY).await.unwrap()).unwrap();
        assert_eq!(stored["provider"], "ollama");
        assert_eq!(stored["apiKey"], "local");

        // Turning privacy off allows a remote provider again.
        let resp = post_settings(
            State(state.clone()),
            local_headers(),
            Bytes::from(
                json!({
                    "privacy": {"localModelsOnly": false},
                    "llm": {"provider": "openai", "baseUrl": "https://api.openai.com/v1", "model": "gpt-4o-mini"}
                })
                .to_string(),
            ),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
