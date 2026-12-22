//! Native `GET / POST /api/setup` — onboarding state, source catalog,
//! capability status, risk acknowledgement and completion.
//!
//! Mirrors `src/app/api/setup/route.ts` and `src/lib/setup/*`,
//! `src/lib/legal/{disclosure,acceptance}.ts`, `src/lib/auth/config.ts`.
//! Catalog data (sources/capabilities/bundles/LLM presets) is generated from
//! the TypeScript modules into `setup_catalog.json`.

use std::sync::OnceLock;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::guard;
use crate::journal_trades::{iso_from_ms, now_ms};
use crate::llm_connections::{current_llm_config, write_llm_config};
use crate::llm_test::effective_saved_config;
use crate::model_settings::is_local_url;
use crate::provider_vault::{list_provider_key_status, save_provider_key};
use crate::settings_api::invalidate_settings_cache;

const RISK_DISCLOSURE_VERSION: &str = "2026-11-12";
const ONBOARDING_KEY: &str = "onboarding_v1";
const SOURCE_PREFS_KEY: &str = "data_source_prefs_v1";
const RISK_ACK_KEY: &str = "risk_ack_v1";
const SETUP_CHECK_KEY: &str = "setup_check_v1";
const SETUP_CATALOG_JSON: &str = include_str!("setup_catalog.json");
const PRIOR_CONFIG_KEYS: [&str; 6] = [
    "llm_config",
    "provider_keys_v1",
    "news_feeds",
    "app_preferences",
    "eclipse_theme",
    "ui_catalog_v1",
];

#[derive(Clone)]
struct SetupState {
    db: JddsDb,
}

pub fn build_setup_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/setup", get(handle_get).post(handle_post))
        .with_state(SetupState { db })
}

/* ------------------------------------------------------------ catalog */

fn catalog() -> &'static Value {
    static CATALOG: OnceLock<Value> = OnceLock::new();
    CATALOG.get_or_init(|| serde_json::from_str(SETUP_CATALOG_JSON).unwrap_or_else(|_| json!({})))
}

fn sources() -> Vec<Value> {
    catalog()
        .get("sources")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn capabilities() -> Vec<Value> {
    catalog()
        .get("capabilities")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn bundles() -> Vec<Value> {
    catalog()
        .get("bundles")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn llm_presets() -> Vec<Value> {
    catalog()
        .get("llmPresets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn source_by_id(id: &str) -> Option<Value> {
    sources()
        .into_iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(id))
}

fn is_source_id(id: &str) -> bool {
    source_by_id(id).is_some()
}

fn preset_by_id(id: &str) -> Option<Value> {
    llm_presets()
        .into_iter()
        .find(|p| p.get("id").and_then(Value::as_str) == Some(id))
}

fn is_restricted_source(id: &str) -> bool {
    match source_by_id(id) {
        Some(def) => {
            def.get("tier").and_then(Value::as_str) == Some("advanced")
                || def.get("commercial").and_then(Value::as_str) == Some("personal-only")
        }
        None => false,
    }
}

fn safe_source_defaults() -> Map<String, Value> {
    let mut out = Map::new();
    for source in sources() {
        let Some(id) = source.get("id").and_then(Value::as_str) else {
            continue;
        };
        let on = source.get("tier").and_then(Value::as_str) == Some("included")
            && source.get("defaultOn").and_then(Value::as_bool) == Some(true);
        out.insert(id.to_string(), json!(on));
    }
    out
}

/* ------------------------------------------------------------ config helpers */

async fn read_config(pool: &SqlitePool, key: &str) -> Option<String> {
    sqlx::query_scalar::<_, String>("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
}

async fn write_config(pool: &SqlitePool, key: &str, value: &str) -> Result<(), String> {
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

fn describe_setup_write_error(text: &str) -> String {
    let lower = text.to_lowercase();
    if lower.contains("sqlite_busy")
        || lower.contains("database is locked")
        || lower.contains("sqlite_locked")
        || lower.contains("p2010")
        || lower.contains("p1008")
        || lower.contains("timed out")
    {
        return "Eclipse could not write its settings because the local database was busy. Close any other Eclipse window, then press Finish setup to try again.".to_string();
    }
    if lower.contains("sqlite_readonly")
        || lower.contains("readonly database")
        || lower.contains("eperm")
        || lower.contains("eacces")
        || lower.contains("access is denied")
        || lower.contains("permission denied")
    {
        return "Eclipse could not write to its data folder. Check that the folder is writable, then press Finish setup to try again.".to_string();
    }
    if text.is_empty() {
        "Could not save setup".to_string()
    } else {
        text.to_string()
    }
}

/* ------------------------------------------------------------ onboarding state */

struct OnboardingState {
    completed: bool,
    mode: String,
}

async fn read_onboarding_state(pool: &SqlitePool) -> Option<OnboardingState> {
    let raw = read_config(pool, ONBOARDING_KEY).await?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    let obj = parsed.as_object()?;
    Some(OnboardingState {
        completed: obj.get("completed").and_then(Value::as_bool) == Some(true),
        mode: if obj.get("mode").and_then(Value::as_str) == Some("commercial") {
            "commercial".to_string()
        } else {
            "personal".to_string()
        },
    })
}

async fn mark_onboarding_complete(
    pool: &SqlitePool,
    mode: &str,
    ai_skipped: bool,
) -> Result<(), String> {
    let state = json!({
        "completed": true,
        "completedAt": iso_from_ms(now_ms()),
        "mode": mode,
        "version": 1,
        "aiSkipped": ai_skipped,
    });
    write_config(pool, ONBOARDING_KEY, &state.to_string()).await
}

async fn mark_migrated(pool: &SqlitePool) -> Result<(), String> {
    let state = json!({
        "completed": true,
        "completedAt": iso_from_ms(now_ms()),
        "mode": "personal",
        "version": 1,
        "migrated": true,
    });
    write_config(pool, ONBOARDING_KEY, &state.to_string()).await
}

async fn probe_install_is_new(pool: &SqlitePool) -> bool {
    let mut prior = false;
    if let Ok(rows) = sqlx::query("SELECT key FROM SystemConfig WHERE key IN (?1, ?2, ?3, ?4, ?5, ?6)")
        .bind(PRIOR_CONFIG_KEYS[0])
        .bind(PRIOR_CONFIG_KEYS[1])
        .bind(PRIOR_CONFIG_KEYS[2])
        .bind(PRIOR_CONFIG_KEYS[3])
        .bind(PRIOR_CONFIG_KEYS[4])
        .bind(PRIOR_CONFIG_KEYS[5])
        .fetch_all(pool)
        .await
    {
        if !rows.is_empty() {
            prior = true;
        }
    }
    if !prior {
        if let Ok(row) = sqlx::query("SELECT COUNT(*) AS n FROM AuthUser")
            .fetch_one(pool)
            .await
        {
            let n: i64 = row.try_get("n").unwrap_or(0);
            if n > 0 {
                prior = true;
            }
        }
    }
    !prior
}

struct ResolvedOnboarding {
    completed: bool,
    mode: String,
    is_new_install: bool,
}

async fn resolve_onboarding(pool: &SqlitePool) -> Result<ResolvedOnboarding, String> {
    if let Some(existing) = read_onboarding_state(pool).await {
        return Ok(ResolvedOnboarding {
            completed: existing.completed,
            mode: existing.mode,
            is_new_install: false,
        });
    }
    if probe_install_is_new(pool).await {
        Ok(ResolvedOnboarding {
            completed: false,
            mode: "personal".to_string(),
            is_new_install: true,
        })
    } else {
        mark_migrated(pool).await?;
        Ok(ResolvedOnboarding {
            completed: true,
            mode: "personal".to_string(),
            is_new_install: false,
        })
    }
}

struct SourcePrefs {
    mode: String,
    sources: Map<String, Value>,
    accepted_restricted_sources: Vec<String>,
    updated_at: String,
}

impl SourcePrefs {
    fn to_json(&self) -> Value {
        json!({
            "version": 1,
            "mode": self.mode,
            "sources": Value::Object(self.sources.clone()),
            "acceptedRestrictedSources": self.accepted_restricted_sources,
            "updatedAt": self.updated_at,
        })
    }
}

fn parse_source_prefs(raw: &str) -> Option<SourcePrefs> {
    let parsed: Value = serde_json::from_str(raw).ok()?;
    let obj = parsed.as_object()?;
    let raw_sources = obj.get("sources")?.as_object()?;
    let mut sources = Map::new();
    for (id, value) in raw_sources {
        if is_source_id(id) {
            if let Some(b) = value.as_bool() {
                sources.insert(id.clone(), json!(b));
            }
        }
    }
    let accepted = obj
        .get("acceptedRestrictedSources")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Some(SourcePrefs {
        mode: if obj.get("mode").and_then(Value::as_str) == Some("commercial") {
            "commercial".to_string()
        } else {
            "personal".to_string()
        },
        sources,
        accepted_restricted_sources: accepted,
        updated_at: obj
            .get("updatedAt")
            .and_then(Value::as_str)
            .unwrap_or("1970-01-01T00:00:00.000Z")
            .to_string(),
    })
}

async fn read_source_preferences(pool: &SqlitePool) -> Option<SourcePrefs> {
    let raw = read_config(pool, SOURCE_PREFS_KEY).await?;
    parse_source_prefs(&raw)
}

fn setup_source_preferences(saved: Option<&SourcePrefs>) -> Map<String, Value> {
    let mut out = safe_source_defaults();
    if let Some(saved) = saved {
        for (k, v) in &saved.sources {
            out.insert(k.clone(), v.clone());
        }
    }
    out
}

/* ------------------------------------------------------------ risk + ai */

async fn risk_ack_status(pool: &SqlitePool) -> Value {
    let raw = match read_config(pool, RISK_ACK_KEY).await {
        Some(raw) => raw,
        None => {
            return json!({
                "requiredVersion": RISK_DISCLOSURE_VERSION,
                "accepted": false,
            })
        }
    };
    let parsed: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => {
            return json!({
                "requiredVersion": RISK_DISCLOSURE_VERSION,
                "accepted": false,
            })
        }
    };
    let obj = parsed.as_object();
    let version = obj.and_then(|o| o.get("version")).and_then(Value::as_str);
    let accepted_at = obj.and_then(|o| o.get("acceptedAt")).and_then(Value::as_str);
    let (Some(version), Some(accepted_at)) = (version, accepted_at) else {
        return json!({
            "requiredVersion": RISK_DISCLOSURE_VERSION,
            "accepted": false,
        });
    };
    let current = version == RISK_DISCLOSURE_VERSION;
    let mut out = Map::new();
    out.insert("requiredVersion".into(), json!(RISK_DISCLOSURE_VERSION));
    out.insert("acceptedVersion".into(), json!(version));
    if current {
        out.insert("acceptedAt".into(), json!(accepted_at));
    }
    out.insert("accepted".into(), json!(current));
    Value::Object(out)
}

async fn record_risk_ack(pool: &SqlitePool, mode: &str) -> Result<(), String> {
    let ack = json!({
        "version": RISK_DISCLOSURE_VERSION,
        "acceptedAt": iso_from_ms(now_ms()),
        "mode": mode,
    });
    write_config(pool, RISK_ACK_KEY, &ack.to_string()).await
}

async fn get_ai_status(db: &JddsDb) -> Value {
    let cfg = effective_saved_config(db).await;
    let provider = cfg
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .to_string();
    let model = cfg
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("gpt-4o-mini")
        .to_string();
    let base_url = cfg
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("https://api.openai.com/v1")
        .to_string();
    let api_key = cfg
        .get("apiKey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let has_key = !api_key.is_empty() && api_key != "local";
    let local = is_local_url(&base_url);
    let configured = provider != "mock" && (has_key || local);
    json!({
        "provider": provider,
        "model": model,
        "baseUrl": base_url,
        "hasKey": has_key,
        "configured": configured,
    })
}

async fn write_llm_merged(
    pool: &SqlitePool,
    updates: &[(&str, Value)],
    remove: &[&str],
) -> Result<(), String> {
    let mut cfg = current_llm_config(pool).await;
    for (k, v) in updates {
        cfg.insert((*k).to_string(), v.clone());
    }
    for k in remove {
        cfg.remove(*k);
    }
    let provider = cfg
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .to_string();
    if provider != "custom" {
        cfg.remove("connectionId");
    }
    cfg.remove("apiKeyHeader");
    cfg.remove("apiKeyPrefix");
    let api_key = cfg.get("apiKey").and_then(Value::as_str).unwrap_or("");
    let base_url = cfg.get("baseUrl").and_then(Value::as_str).unwrap_or("");
    if provider != "mock" && api_key.is_empty() && is_local_url(base_url) {
        cfg.insert("apiKey".into(), json!("local"));
    }
    write_llm_config(pool, &cfg).await
}

async fn apply_ai(pool: &SqlitePool, choice: &Map<String, Value>) -> Result<(), String> {
    if choice.is_empty() {
        return Ok(());
    }
    let kind = choice.get("kind").and_then(Value::as_str).unwrap_or("");
    match kind {
        "skip" => {
            write_llm_merged(
                pool,
                &[("provider", json!("mock")), ("apiKey", json!(""))],
                &["connectionId"],
            )
            .await
        }
        "local" => {
            let preset_id = choice
                .get("presetId")
                .and_then(Value::as_str)
                .unwrap_or("");
            let Some(preset) = preset_by_id(preset_id) else {
                return Err("Unknown local provider preset".to_string());
            };
            let base = choice
                .get("baseUrl")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| preset.get("baseUrl").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default();
            let model = choice
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| preset.get("model").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default();
            let provider = preset
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("ollama")
                .to_string();
            write_llm_merged(
                pool,
                &[
                    ("provider", json!(provider)),
                    ("baseUrl", json!(base)),
                    ("model", json!(model)),
                    ("apiKey", json!("")),
                ],
                &["connectionId"],
            )
            .await
        }
        "key" => {
            let preset_id = choice
                .get("presetId")
                .and_then(Value::as_str)
                .unwrap_or("");
            let Some(preset) = preset_by_id(preset_id) else {
                return Err("Unknown provider preset".to_string());
            };
            let Some(env_var) = preset
                .get("envVar")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                return Err("Unknown provider preset".to_string());
            };
            let api_key = choice
                .get("apiKey")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if api_key.chars().count() < 8 {
                return Err("That API key looks too short".to_string());
            }
            save_provider_key(pool, env_var, api_key).await?;
            let base = preset
                .get("baseUrl")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let model = choice
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| preset.get("model").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default();
            let provider = preset
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            write_llm_merged(
                pool,
                &[
                    ("provider", json!(provider)),
                    ("baseUrl", json!(base)),
                    ("model", json!(model)),
                    ("apiKey", json!("")),
                ],
                &["connectionId"],
            )
            .await
        }
        _ => {
            // Custom OpenAI-compatible endpoint.
            let raw_base = choice.get("baseUrl").and_then(Value::as_str).unwrap_or("");
            let Ok(parsed) = reqwest::Url::parse(raw_base) else {
                return Err("Base URL is not a valid URL".to_string());
            };
            if parsed.scheme() != "http" && parsed.scheme() != "https" {
                return Err("Base URL must be http(s)".to_string());
            }
            let model = choice
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if model.is_empty() {
                return Err("Model is required for a custom endpoint".to_string());
            }
            let api_key = choice
                .get("apiKey")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if !api_key.is_empty() {
                save_provider_key(pool, "CUSTOM_LLM_API_KEY", api_key).await?;
            }
            let base = raw_base.trim().trim_end_matches('/').to_string();
            let mut updates: Vec<(&str, Value)> = vec![
                ("provider", json!("custom")),
                ("baseUrl", json!(base)),
                ("model", json!(model)),
                ("apiKey", json!("")),
            ];
            let context = choice.get("contextWindow").and_then(Value::as_f64);
            let remove: &[&str] = if context.is_none() {
                &["connectionId", "contextWindow"]
            } else {
                &["connectionId"]
            };
            if let Some(cw) = context {
                if let Some(v) = serde_json::Number::from_f64(cw) {
                    updates.push(("contextWindow", Value::Number(v)));
                }
            }
            write_llm_merged(pool, &updates, remove).await
        }
    }
}

/* ------------------------------------------------------------ complete setup */

async fn write_source_preferences(
    pool: &SqlitePool,
    mode: &str,
    input_sources: &Map<String, Value>,
    accepted: &[String],
) -> Result<SourcePrefs, String> {
    let mut sources = safe_source_defaults();
    for (id, value) in input_sources {
        if !is_source_id(id) {
            continue;
        }
        if value.as_bool() != Some(true) {
            sources.insert(id.clone(), json!(false));
            continue;
        }
        let def = source_by_id(id);
        let tier_advanced = def
            .as_ref()
            .and_then(|d| d.get("tier"))
            .and_then(Value::as_str)
            == Some("advanced");
        let needs_ack = tier_advanced || (mode == "commercial" && is_restricted_source(id));
        if needs_ack && !accepted.iter().any(|a| a == id) {
            sources.insert(id.clone(), json!(false));
            continue;
        }
        sources.insert(id.clone(), json!(true));
    }
    let mut accepted_clean: Vec<String> = Vec::new();
    for id in accepted {
        if is_source_id(id) && !accepted_clean.iter().any(|a| a == id) {
            accepted_clean.push(id.clone());
        }
    }
    let prefs = SourcePrefs {
        mode: mode.to_string(),
        sources,
        accepted_restricted_sources: accepted_clean,
        updated_at: iso_from_ms(now_ms()),
    };
    write_config(pool, SOURCE_PREFS_KEY, &prefs.to_json().to_string()).await?;
    Ok(prefs)
}

/* ------------------------------------------------------------ auth + host */

fn env_truthy(value: Option<String>) -> Option<bool> {
    let v = value?.trim().to_lowercase();
    if matches!(
        v.as_str(),
        "1" | "true" | "yes" | "on" | "required" | "enable" | "enabled"
    ) {
        Some(true)
    } else if matches!(
        v.as_str(),
        "0" | "false" | "no" | "off" | "none" | "disabled"
    ) {
        Some(false)
    } else {
        None
    }
}

fn auth_required() -> bool {
    let explicit = env_truthy(std::env::var("HARNESS_AUTH").ok());
    if explicit == Some(true) {
        return true;
    }
    if explicit == Some(false) {
        return false;
    }
    let bind = std::env::var("HOST").unwrap_or_default().trim().to_lowercase();
    if !bind.is_empty()
        && !matches!(bind.as_str(), "localhost" | "127.0.0.1" | "::1" | "[::1]")
    {
        return true;
    }
    std::env::var("NODE_ENV").ok().as_deref() == Some("production")
}

fn hostname_of(host: &str) -> String {
    let raw = host.trim().to_lowercase();
    if raw.is_empty() {
        return String::new();
    }
    if let Some(rest) = raw.strip_prefix('[') {
        if let Some((name, _)) = rest.split_once(']') {
            return name.to_string();
        }
        return raw.replace(['[', ']'], "");
    }
    raw.split(':').next().unwrap_or("").to_string()
}

fn is_loopback_host(host: Option<&str>) -> bool {
    matches!(
        hostname_of(host.unwrap_or("")).as_str(),
        "localhost" | "127.0.0.1" | "::1" | "blackeclipse"
    )
}

/* ------------------------------------------------------------ handlers */

async fn handle_get(State(state): State<SetupState>, headers: HeaderMap) -> Response {
    let pool = state.db.pool();
    let result: Result<Value, String> = async {
        let resolved = resolve_onboarding(pool).await?;
        let saved_prefs = read_source_preferences(pool).await;
        let mode = resolved.mode.clone();
        let source_values = setup_source_preferences(saved_prefs.as_ref());
        let ai = get_ai_status(&state.db).await;
        let key_statuses = list_provider_key_status(&state.db).await;
        let mut key_map: Map<String, Value> = Map::new();
        for status in &key_statuses {
            if let Some(env_var) = status.get("envVar").and_then(Value::as_str) {
                let configured = status
                    .get("configured")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                key_map.insert(env_var.to_string(), json!(configured));
            }
        }
        let last_check_raw = read_config(pool, SETUP_CHECK_KEY).await;
        let last_check: Value = match last_check_raw {
            Some(raw) => serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null),
            None => Value::Null,
        };
        let risk_ack = risk_ack_status(pool).await;

        let capabilities_json: Vec<Value> = capabilities()
            .iter()
            .map(|cap| {
                let included = cap
                    .get("included")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let connected = cap
                    .get("connected")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let advanced = cap
                    .get("advanced")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let any_on = |list: &[Value]| {
                    list.iter().any(|id| {
                        id.as_str()
                            .and_then(|id| source_values.get(id))
                            .and_then(Value::as_bool)
                            .unwrap_or(false)
                    })
                };
                let included_on = any_on(&included);
                let advanced_on = any_on(&advanced);
                let connected_ready = connected.iter().any(|id| {
                    let id = id.as_str().unwrap_or("");
                    source_by_id(id)
                        .and_then(|d| d.get("envVar").and_then(Value::as_str).map(str::to_string))
                        .map(|env| key_map.get(&env).and_then(Value::as_bool).unwrap_or(false))
                        .unwrap_or(false)
                });
                let status = if included_on || advanced_on || connected_ready {
                    "ready"
                } else if !connected.is_empty() {
                    "needs-key"
                } else {
                    "off"
                };
                json!({
                    "id": cap.get("id").cloned().unwrap_or(Value::Null),
                    "label": cap.get("label").cloned().unwrap_or(Value::Null),
                    "description": cap.get("description").cloned().unwrap_or(Value::Null),
                    "status": status,
                    "includedSources": included,
                    "connectedSources": connected,
                    "advancedSources": advanced,
                })
            })
            .collect();

        let source_rows: Vec<Value> = sources()
            .iter()
            .map(|s| {
                let mut row = Map::new();
                if let Some(obj) = s.as_object() {
                    for (k, v) in obj {
                        if k == "defaultOn" {
                            continue;
                        }
                        row.insert(k.clone(), v.clone());
                    }
                }
                let id = s.get("id").and_then(Value::as_str).unwrap_or("");
                let enabled = source_values.get(id).and_then(Value::as_bool) == Some(true);
                row.insert("enabled".into(), json!(enabled));
                if let Some(env_var) = s.get("envVar").and_then(Value::as_str) {
                    let configured = key_map.get(env_var).and_then(Value::as_bool).unwrap_or(false);
                    row.insert("keyConfigured".into(), json!(configured));
                }
                row.insert("editable".into(), json!(true));
                Value::Object(row)
            })
            .collect();

        let prices_status = capabilities_json
            .iter()
            .find(|c| c.get("id").and_then(Value::as_str) == Some("prices"))
            .and_then(|c| c.get("status"))
            .and_then(Value::as_str)
            .unwrap_or("off")
            .to_string();
        let mut warnings: Vec<String> = Vec::new();
        if mode == "commercial" && prices_status != "ready" {
            warnings.push("Commercial mode with no licensed price provider. Charts and quotes will show UNAVAILABLE until you connect one.".to_string());
        } else if prices_status != "ready" {
            warnings.push("Live prices are off. Charts and quotes will show UNAVAILABLE until you connect a provider or enable community sources.".to_string());
        }
        if ai.get("configured").and_then(Value::as_bool) != Some(true) {
            warnings.push("Chat has no model configured and will be unavailable until you connect one.".to_string());
        }

        let bundles_json: Vec<Value> = bundles()
            .into_iter()
            .map(|b| {
                let id = b.get("id").and_then(Value::as_str).unwrap_or("");
                let mut obj = b.as_object().cloned().unwrap_or_default();
                obj.insert(
                    "needsAcknowledgement".into(),
                    json!(id == "personal-trader"),
                );
                Value::Object(obj)
            })
            .collect();

        let accepted = saved_prefs
            .as_ref()
            .map(|p| p.accepted_restricted_sources.clone())
            .unwrap_or_default();
        let hosted = auth_required()
            && !is_loopback_host(headers.get("host").and_then(|v| v.to_str().ok()));

        Ok(json!({
            "completed": resolved.completed,
            "isNewInstall": resolved.is_new_install,
            "mode": mode,
            "riskAck": risk_ack,
            "hosted": hosted,
            "ai": ai,
            "bundles": bundles_json,
            "capabilities": capabilities_json,
            "sources": source_rows,
            "acceptedRestrictedSources": accepted,
            "lastCheck": last_check,
            "warnings": warnings,
        }))
    }
    .await;
    match result {
        Ok(value) => Json(value).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to load setup state" })),
        )
            .into_response(),
    }
}

async fn handle_post(
    State(state): State<SetupState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let parsed: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Invalid JSON body" })),
            )
                .into_response()
        }
    };
    let Some(body) = parsed.as_object() else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Could not read request body" })),
        )
            .into_response();
    };
    let fail = |message: String| {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": describe_setup_write_error(&message) })),
        )
            .into_response()
    };
    let mode = if body.get("mode").and_then(Value::as_str) == Some("commercial") {
        "commercial"
    } else {
        "personal"
    };
    let mut clean_sources: Map<String, Value> = Map::new();
    if let Some(Value::Object(raw)) = body.get("sources") {
        for (id, value) in raw {
            if is_source_id(id) {
                if let Some(b) = value.as_bool() {
                    clean_sources.insert(id.clone(), json!(b));
                }
            }
        }
    }
    let accepted: Vec<String> = body
        .get("acceptedRestrictedSources")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    for (id, enabled) in &clean_sources {
        if enabled.as_bool() != Some(true) {
            continue;
        }
        if let Some(def) = source_by_id(id) {
            if def.get("tier").and_then(Value::as_str) == Some("advanced")
                && !accepted.iter().any(|a| a == id)
            {
                let label = def
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or(id.as_str());
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": format!("{label} requires an explicit acknowledgement") })),
                )
                    .into_response();
            }
        }
    }
    let ai_choice = body.get("ai").and_then(Value::as_object).cloned();
    let risk_ack_version = body
        .get("riskAck")
        .and_then(Value::as_object)
        .and_then(|o| o.get("version"))
        .and_then(Value::as_str);
    if risk_ack_version != Some(RISK_DISCLOSURE_VERSION) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Please acknowledge the current risk notice before finishing setup." })),
        )
            .into_response();
    }

    let pool = state.db.pool();
    let mut ai_warning: Option<String> = None;
    if let Some(choice) = &ai_choice {
        if let Err(err) = apply_ai(pool, choice).await {
            ai_warning = Some(if err.is_empty() {
                "The AI provider could not be saved".to_string()
            } else {
                err
            });
        }
    }

    if let Err(err) = record_risk_ack(pool, mode).await {
        return fail(err);
    }
    let prefs = match write_source_preferences(pool, mode, &clean_sources, &accepted).await {
        Ok(prefs) => prefs,
        Err(err) => return fail(err),
    };
    let ai_skipped = ai_choice
        .as_ref()
        .and_then(|a| a.get("kind"))
        .and_then(Value::as_str)
        == Some("skip");
    if let Err(err) = mark_onboarding_complete(pool, mode, ai_skipped).await {
        return fail(err);
    }
    invalidate_settings_cache();

    let mut response = Map::new();
    response.insert("ok".into(), json!(true));
    response.insert("completed".into(), json!(true));
    response.insert("mode".into(), json!(prefs.mode));
    response.insert("prefs".into(), prefs.to_json());
    if let Some(warning) = ai_warning {
        response.insert("warning".into(), json!(warning));
    }
    Json(Value::Object(response)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-setup-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            crate::journal_trades::new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)",
            "CREATE TABLE AuthUser (id TEXT PRIMARY KEY)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    async fn body_json(resp: Response) -> Value {
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn fresh_install_get_options_and_completion_roundtrip() {
        // Keep env deterministic for authRequired/getAIStatus.
        std::env::remove_var("HARNESS_AUTH");
        std::env::remove_var("HARNESS_AUTH_SECRET");
        std::env::remove_var("OLLAMA_BASE_URL");
        let (db, path) = setup_db().await;
        let state = SetupState { db: db.clone() };
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3100"));

        let resp = handle_get(State(state.clone()), headers.clone()).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let body = body_json(resp).await;
        assert_eq!(body["completed"], false);
        assert_eq!(body["isNewInstall"], true);
        assert_eq!(body["mode"], "personal");
        assert_eq!(body["riskAck"]["requiredVersion"], "2026-11-12");
        assert_eq!(body["riskAck"]["accepted"], false);
        assert_eq!(body["bundles"].as_array().unwrap().len(), 5);
        let trader = body["bundles"]
            .as_array()
            .unwrap()
            .iter()
            .find(|b| b["id"] == "personal-trader")
            .unwrap();
        assert_eq!(trader["needsAcknowledgement"], true);
        assert_eq!(body["capabilities"].as_array().unwrap().len(), 7);
        assert_eq!(body["sources"].as_array().unwrap().len(), 32);
        let sec = body["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == "sec")
            .unwrap();
        assert_eq!(sec["enabled"], true);
        assert_eq!(sec["editable"], true);
        let polygon = body["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == "polygon")
            .unwrap();
        assert_eq!(polygon["enabled"], false);
        assert_eq!(polygon["keyConfigured"], false);
        assert_eq!(body["ai"]["provider"], "mock");
        assert_eq!(body["ai"]["configured"], false);
        assert!(body["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w.as_str().unwrap().contains("Live prices are off")));

        // Missing risk acknowledgement -> 400.
        let resp = handle_post(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"mode": "personal"}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        assert!(body_json(resp).await["error"]
            .as_str()
            .unwrap()
            .contains("acknowledge"));

        // Unacknowledged advanced source -> 400 with the source label.
        let yfinance_label = source_by_id("yfinance").unwrap()["label"]
            .as_str()
            .unwrap()
            .to_string();
        let resp = handle_post(
            State(state.clone()),
            headers.clone(),
            Bytes::from(
                json!({
                    "mode": "personal",
                    "sources": {"yfinance": true},
                    "riskAck": {"version": "2026-11-12", "accepted": true}
                })
                .to_string(),
            ),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            body_json(resp).await["error"],
            format!("{yfinance_label} requires an explicit acknowledgement")
        );

        // Valid completion with acknowledged advanced source + AI skip.
        let resp = handle_post(
            State(state.clone()),
            headers.clone(),
            Bytes::from(
                json!({
                    "mode": "personal",
                    "sources": {"sec": true, "polygon": true, "tradingview": true},
                    "acceptedRestrictedSources": ["tradingview"],
                    "riskAck": {"version": "2026-11-12", "accepted": true},
                    "ai": {"kind": "skip"}
                })
                .to_string(),
            ),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let body = body_json(resp).await;
        assert_eq!(body["ok"], true);
        assert_eq!(body["completed"], true);
        assert_eq!(body["mode"], "personal");
        assert_eq!(body["prefs"]["version"], 1);
        assert_eq!(body["prefs"]["sources"]["tradingview"], true);
        assert_eq!(body["prefs"]["sources"]["polygon"], true);
        assert_eq!(body["prefs"]["sources"]["sec"], true);
        assert_eq!(
            body["prefs"]["acceptedRestrictedSources"],
            json!(["tradingview"])
        );
        assert!(body.get("warning").is_none());

        // Persisted risk ack, prefs, onboarding and llm_config.
        let onboarding: String = read_config(db.pool(), ONBOARDING_KEY)
            .await
            .unwrap();
        let onboarding: Value = serde_json::from_str(&onboarding).unwrap();
        assert_eq!(onboarding["completed"], true);
        assert_eq!(onboarding["aiSkipped"], true);
        let llm_raw = read_config(db.pool(), "llm_config").await.unwrap();
        let llm: Value = serde_json::from_str(&llm_raw).unwrap();
        assert_eq!(llm["provider"], "mock");

        // Subsequent GET sees completed + accepted risk ack.
        let resp = handle_get(State(state.clone()), headers.clone()).await;
        let body = body_json(resp).await;
        assert_eq!(body["completed"], true);
        assert_eq!(body["isNewInstall"], false);
        assert_eq!(body["riskAck"]["accepted"], true);
        assert_eq!(body["riskAck"]["acceptedVersion"], "2026-11-12");
        assert!(body["riskAck"]["acceptedAt"].is_string());
        assert_eq!(body["acceptedRestrictedSources"], json!(["tradingview"]));
        assert_eq!(body["ai"]["provider"], "mock");

        // Short API key does not block setup: completes with a warning.
        let mut headers2 = headers.clone();
        headers2.insert("host", HeaderValue::from_static("localhost:3100"));
        let resp = handle_post(
            State(state.clone()),
            headers2.clone(),
            Bytes::from(
                json!({
                    "mode": "commercial",
                    "sources": {},
                    "riskAck": {"version": "2026-11-12"},
                    "ai": {"kind": "key", "presetId": "openai", "apiKey": "short"}
                })
                .to_string(),
            ),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let body = body_json(resp).await;
        assert_eq!(body["mode"], "commercial");
        assert_eq!(body["warning"], "That API key looks too short");

        // Existing-install upgrade path: a prior key without onboarding marks
        // migrated instead of showing the first-run gate.
        let (db2, path2) = setup_db().await;
        sqlx::query("INSERT INTO SystemConfig (key, value) VALUES ('news_feeds', '[]')")
            .execute(db2.pool())
            .await
            .unwrap();
        let state2 = SetupState { db: db2.clone() };
        let resp = handle_get(State(state2), headers).await;
        let body = body_json(resp).await;
        assert_eq!(body["completed"], true);
        assert_eq!(body["isNewInstall"], false);
        let onboarding: String = read_config(db2.pool(), ONBOARDING_KEY).await.unwrap();
        let onboarding: Value = serde_json::from_str(&onboarding).unwrap();
        assert_eq!(onboarding["migrated"], true);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
        db2.pool().close().await;
        let _ = std::fs::remove_file(path2);
    }
}
