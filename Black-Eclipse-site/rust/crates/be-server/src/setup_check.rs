//! Native `POST /api/setup/check` — real, bounded readiness probes for AI,
//! included open sources and keyed sources. Mirrors `src/lib/setup/check.ts`
//! and the former Next route (never reports success from a rejected key).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router};
use be_db::JddsDb;
use futures_util::future::join_all;
use reqwest::header::{HeaderMap as ReqHeaderMap, HeaderName, HeaderValue};
use reqwest::Url;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::guard;
use crate::journal_trades::{iso_from_ms, now_ms};
use crate::llm_connection::{test_connection, TestConnectionInput};
use crate::llm_test::effective_saved_config;
use crate::model_settings::is_local_url;
use crate::provider_catalog::provider_key_def;
use crate::provider_registry::resolve_llm_provider_id;
use crate::provider_vault::resolve_provider_key;

#[derive(Clone)]
struct SetupCheckState {
    db: JddsDb,
}

pub fn build_setup_check_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/setup/check", axum::routing::post(post_setup_check))
        .with_state(SetupCheckState { db })
}

const SETUP_SOURCES_JSON: &str = include_str!("setup_sources.json");

fn catalog() -> &'static Value {
    static CATALOG: OnceLock<Value> = OnceLock::new();
    CATALOG.get_or_init(|| serde_json::from_str(SETUP_SOURCES_JSON).unwrap_or_else(|_| json!({})))
}

fn sources() -> &'static Vec<Value> {
    static SOURCES: OnceLock<Vec<Value>> = OnceLock::new();
    SOURCES.get_or_init(|| {
        catalog()
            .get("sources")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    })
}

fn source_def(id: &str) -> Option<&'static Value> {
    sources().iter().find(|s| s.get("id").and_then(Value::as_str) == Some(id))
}

fn probe_for(id: &str) -> Option<&'static Value> {
    catalog().get("probes").and_then(|p| p.get(id))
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

fn source_label(def: Option<&Value>, id: &str) -> String {
    def.and_then(|d| d.get("label"))
        .and_then(Value::as_str)
        .unwrap_or(id)
        .to_string()
}

fn source_tier<'a>(def: Option<&'a Value>) -> &'a str {
    def.and_then(|d| d.get("tier"))
        .and_then(Value::as_str)
        .unwrap_or("")
}

async fn effective_prefs(db: &JddsDb) -> HashMap<String, bool> {
    let mut prefs: HashMap<String, bool> = sources()
        .iter()
        .filter_map(|s| {
            s.get("id")
                .and_then(Value::as_str)
                .map(|id| (id.to_string(), true))
        })
        .collect();
    let raw = sqlx::query("SELECT value FROM SystemConfig WHERE key = 'data_source_prefs_v1' LIMIT 1")
        .fetch_optional(db.pool())
        .await
        .ok()
        .flatten()
        .and_then(|row| row.get::<Option<String>, _>("value"));
    let Some(raw) = raw else {
        return prefs;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return prefs;
    };
    if let Some(saved) = parsed.get("sources").and_then(Value::as_object) {
        for (id, value) in saved {
            if source_def(id).is_some() {
                if let Some(b) = value.as_bool() {
                    prefs.insert(id.clone(), b);
                }
            }
        }
    }
    prefs
}

fn req_headers(raw: Option<&Value>) -> ReqHeaderMap {
    let mut headers = ReqHeaderMap::new();
    if let Some(obj) = raw.and_then(Value::as_object) {
        for (k, v) in obj {
            if let (Ok(name), Some(val)) = (
                HeaderName::from_bytes(k.to_lowercase().as_bytes()),
                v.as_str().and_then(|s| HeaderValue::from_str(s).ok()),
            ) {
                headers.insert(name, val);
            }
        }
    }
    headers
}

fn with_status(mut item: Map<String, Value>, status: &str, message: String) -> Map<String, Value> {
    item.insert("status".into(), json!(status));
    item.insert("message".into(), json!(message));
    item
}

async fn test_included_source(id: &str) -> Value {
    let def = source_def(id);
    let label = source_label(def, id);
    let Some(probe) = probe_for(id) else {
        return json!({
            "id": id, "label": label, "kind": "source", "status": "unavailable",
            "message": "No reachability probe is declared for this included source.",
        });
    };
    let url = probe.get("url").and_then(Value::as_str).unwrap_or("");
    let started = Instant::now();
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            let mut m = Map::new();
            m.insert("id".into(), json!(id));
            m.insert("label".into(), json!(label));
            m.insert("kind".into(), json!("source"));
            m = with_status(m, "failed", format!("Could not reach endpoint: {err}"));
            m.insert("latencyMs".into(), json!(started.elapsed().as_millis() as u64));
            return Value::Object(m);
        }
    };
    let req = client.get(url).headers(req_headers(probe.get("headers")));
    match req.send().await {
        Ok(res) => {
            let status = res.status().as_u16();
            let latency = started.elapsed().as_millis() as u64;
            let mut m = Map::new();
            m.insert("id".into(), json!(id));
            m.insert("label".into(), json!(label));
            m.insert("kind".into(), json!("source"));
            if (200..300).contains(&status) {
                m = with_status(
                    m,
                    "ok",
                    "Reachable — included open data, no account required.".to_string(),
                );
            } else {
                m = with_status(
                    m,
                    if status == 429 { "rate-limited" } else { "failed" },
                    format!("Endpoint answered HTTP {status}."),
                );
            }
            m.insert("latencyMs".into(), json!(latency));
            m.insert("httpStatus".into(), json!(status));
            Value::Object(m)
        }
        Err(err) => {
            let mut m = Map::new();
            m.insert("id".into(), json!(id));
            m.insert("label".into(), json!(label));
            m.insert("kind".into(), json!("source"));
            m = with_status(m, "failed", format!("Could not reach endpoint: {err}"));
            m.insert(
                "latencyMs".into(),
                json!(started.elapsed().as_millis() as u64),
            );
            Value::Object(m)
        }
    }
}

async fn test_keyed_source(db: &JddsDb, id: &str) -> Value {
    let def = source_def(id);
    let label = source_label(def, id);
    let env_var = def.and_then(|d| d.get("envVar")).and_then(Value::as_str);
    let base = |m: &mut Map<String, Value>| {
        m.insert("id".into(), json!(id));
        m.insert("label".into(), json!(label));
        m.insert("kind".into(), json!("source"));
    };
    let Some(env_var) = env_var else {
        let mut m = Map::new();
        base(&mut m);
        m = with_status(m, "unavailable", "No credential mapping.".to_string());
        return Value::Object(m);
    };
    let Some(key_def) = provider_key_def(env_var) else {
        let mut m = Map::new();
        base(&mut m);
        m = with_status(m, "unavailable", "Unknown provider key.".to_string());
        return Value::Object(m);
    };
    let Some(key) = resolve_provider_key(db.pool(), env_var).await else {
        let mut m = Map::new();
        base(&mut m);
        m = with_status(
            m,
            "skipped",
            "No key connected — this capability will show UNAVAILABLE.".to_string(),
        );
        return Value::Object(m);
    };
    let Some(test) = key_def.test else {
        let mut m = Map::new();
        base(&mut m);
        m = with_status(m, "ok", "Key stored (no safe test endpoint).".to_string());
        return Value::Object(m);
    };
    let mut url = test.url.to_string();
    let mut headers = ReqHeaderMap::new();
    headers.insert(
        HeaderName::from_static("user-agent"),
        HeaderValue::from_static("BlackEclipse/1.0 (setup-check)"),
    );
    if test.auth_kind == "query" {
        if let Ok(mut parsed) = Url::parse(&url) {
            parsed.query_pairs_mut().append_pair(test.auth_name, &key);
            url = parsed.to_string();
        }
    } else {
        let value = format!("{}{}", test.auth_prefix.unwrap_or(""), key);
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(test.auth_name.to_lowercase().as_bytes()),
            HeaderValue::from_str(&value),
        ) {
            headers.insert(name, val);
        }
    }
    let started = Instant::now();
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            let mut m = Map::new();
            base(&mut m);
            m = with_status(m, "failed", format!("Could not reach provider: {err}"));
            m.insert("latencyMs".into(), json!(started.elapsed().as_millis() as u64));
            return Value::Object(m);
        }
    };
    match client.get(&url).headers(headers).send().await {
        Ok(res) => {
            let status = res.status().as_u16();
            let latency = started.elapsed().as_millis() as u64;
            let mut m = Map::new();
            base(&mut m);
            if (200..300).contains(&status) {
                m = with_status(m, "ok", "Provider accepted the key.".to_string());
            } else {
                m = with_status(
                    m,
                    if status == 429 { "rate-limited" } else { "failed" },
                    format!("Provider rejected the request (HTTP {status})."),
                );
                m.insert("httpStatus".into(), json!(status));
            }
            m.insert("latencyMs".into(), json!(latency));
            Value::Object(m)
        }
        Err(err) => {
            let mut m = Map::new();
            base(&mut m);
            m = with_status(m, "failed", format!("Could not reach provider: {err}"));
            m.insert(
                "latencyMs".into(),
                json!(started.elapsed().as_millis() as u64),
            );
            Value::Object(m)
        }
    }
}

async fn test_ai(db: &JddsDb, override_cfg: Option<&Map<String, Value>>) -> Value {
    let saved = effective_saved_config(db).await;
    let saved_base = saved.get("baseUrl").and_then(Value::as_str).unwrap_or("");
    let saved_model = saved.get("model").and_then(Value::as_str).unwrap_or("");
    let saved_provider = saved.get("provider").and_then(Value::as_str).unwrap_or("auto");
    let saved_key = saved.get("apiKey").and_then(Value::as_str).unwrap_or("");
    let base_url = {
        let from_override = override_cfg
            .and_then(|o| o.get("baseUrl"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let chosen = from_override.unwrap_or(saved_base);
        chosen.trim_end_matches('/').to_string()
    };
    let model = {
        let from_override = override_cfg
            .and_then(|o| o.get("model"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        from_override.unwrap_or(saved_model).to_string()
    };
    let local = is_local_url(&base_url);
    let raw_key = override_cfg
        .and_then(|o| o.get("apiKey"))
        .and_then(Value::as_str)
        .or(Some(saved_key))
        .unwrap_or("");
    let api_key = if raw_key == "local" { "" } else { raw_key };
    let no_model = override_cfg.is_none() && saved_provider == "mock" && !local;
    if no_model || (api_key.is_empty() && !local) {
        let msg = if no_model {
            "No model configured — Chat will be unavailable."
        } else {
            "No API key configured — Chat will be unavailable."
        };
        return json!({
            "id": "ai", "label": "Chat model", "kind": "ai",
            "status": "skipped", "message": msg,
        });
    }
    let provider_id = override_cfg
        .and_then(|o| o.get("providerId"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| {
            resolve_llm_provider_id(
                if override_cfg.is_some() { "custom" } else { saved_provider },
                &base_url,
            )
        });
    let result = test_connection(
        db,
        TestConnectionInput {
            provider_id: Some(provider_id.clone()),
            base_url: Some(base_url),
            model: Some(model.clone()),
            api_key: Some(api_key.to_string()),
            verify_chat: Some(true),
            ..Default::default()
        },
    )
    .await;
    let ok = result.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let mut m = Map::new();
    m.insert("id".into(), json!("ai"));
    m.insert("label".into(), json!("Chat model"));
    m.insert("kind".into(), json!("ai"));
    if ok {
        m.insert("status".into(), json!("ok"));
        m.insert(
            "message".into(),
            json!(format!(
                "{} — {model}",
                if override_cfg.is_some() {
                    "Custom endpoint".to_string()
                } else {
                    provider_id
                }
            )),
        );
    } else {
        let code = result.get("code").and_then(Value::as_str).unwrap_or("");
        m.insert(
            "status".into(),
            json!(if code == "RATE_LIMITED" {
                "rate-limited"
            } else {
                "failed"
            }),
        );
        m.insert(
            "message".into(),
            result.get("message").cloned().unwrap_or(Value::Null),
        );
    }
    for key in ["latencyMs", "httpStatus"] {
        if let Some(v) = result.get(key) {
            m.insert(key.into(), v.clone());
        }
    }
    Value::Object(m)
}

pub(crate) async fn run_setup_check(
    db: &JddsDb,
    ai: bool,
    ai_config: Option<Map<String, Value>>,
    requested_sources: Option<Vec<String>>,
) -> (bool, Vec<Value>) {
    let prefs = effective_prefs(db).await;
    let requested: Vec<String> = match requested_sources {
        Some(list) => list
            .into_iter()
            .filter(|id| source_def(id).is_some())
            .collect(),
        None => sources()
            .iter()
            .filter_map(|s| s.get("id").and_then(Value::as_str))
            .filter(|id| prefs.get(*id).copied().unwrap_or(false))
            .map(str::to_string)
            .collect(),
    };
    let mut tasks: Vec<std::pin::Pin<Box<dyn std::future::Future<Output = Value> + Send + '_>>> =
        Vec::new();
    if ai {
        let cfg = ai_config.clone();
        tasks.push(Box::pin(async move { test_ai(db, cfg.as_ref()).await }));
    }
    for id in requested {
        let def = source_def(&id);
        if prefs.get(&id).copied() != Some(true) {
            let label = source_label(def, &id);
            tasks.push(Box::pin(async move {
                json!({
                    "id": id, "label": label, "kind": "source", "status": "skipped",
                    "message": "Disabled in setup.",
                })
            }));
            continue;
        }
        let tier = source_tier(def).to_string();
        if tier == "included" {
            tasks.push(Box::pin(async move { test_included_source(&id).await }));
            continue;
        }
        if tier == "advanced" {
            let label = source_label(def, &id);
            tasks.push(Box::pin(async move {
                json!({
                    "id": id, "label": label, "kind": "source", "status": "ok",
                    "message": "Community source enabled (personal use).",
                })
            }));
            continue;
        }
        tasks.push(Box::pin(async move { test_keyed_source(db, &id).await }));
    }
    let items: Vec<Value> = join_all(tasks).await;
    let ok = items.iter().all(|item| {
        matches!(
            item.get("status").and_then(Value::as_str),
            Some("ok") | Some("skipped")
        )
    });
    // Best-effort persistence of last result.
    let payload = json!({ "at": iso_from_ms(now_ms()), "items": items }).to_string();
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES ('setup_check_v1', ?1) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(payload)
    .execute(db.pool())
    .await;
    (ok, items)
}

async fn post_setup_check(
    State(state): State<SetupCheckState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    if let Err(retry) = check_rate("setup-check", 6, Duration::from_secs(60)) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error": format!("Too many checks — retry in {retry}s")})),
        )
            .into_response();
    }
    let body = parse_body(&bytes);
    let ai = body.get("ai").and_then(Value::as_bool) != Some(false);
    let ai_config = body
        .get("aiConfig")
        .and_then(Value::as_object)
        .map(|raw| {
            let mut out = Map::new();
            for key in ["baseUrl", "model", "apiKey", "providerId"] {
                if let Some(v) = raw.get(key).and_then(Value::as_str) {
                    out.insert(key.into(), json!(v));
                }
            }
            out
        });
    let sources: Option<Vec<String>> = body.get("sources").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect()
    });
    let (ok, items) = run_setup_check(&state.db, ai, ai_config, sources).await;
    Json(json!({"ok": ok, "items": items})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider_catalog::PROVIDER_KEYS;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static SEQ: AtomicUsize = AtomicUsize::new(0);

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "be-setup-check-test-{}-{}-{}.db",
            std::process::id(),
            seq,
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
        (db, path)
    }

    #[test]
    fn source_catalog_and_probes_are_embedded() {
        assert_eq!(sources().len(), 32);
        assert!(source_def("sec").is_some());
        assert!(probe_for("sec").is_some());
        assert!(source_def("nope").is_none());
        assert_eq!(PROVIDER_KEYS.len(), 48);
    }

    #[tokio::test]
    async fn check_skips_disabled_advanced_and_unknown_sources() {
        let (db, path) = setup_db().await;
        // Disable tradingview in saved prefs.
        sqlx::query("INSERT INTO SystemConfig VALUES ('data_source_prefs_v1', ?1)")
            .bind(json!({"sources": {"tradingview": false}}).to_string())
            .execute(db.pool())
            .await
            .unwrap();
        let (ok, items) = run_setup_check(
            &db,
            false,
            None,
            Some(vec![
                "tradingview".into(),
                "yfinance".into(),
                "not-a-source".into(),
                "polygon".into(),
            ]),
        )
        .await;
        // yfinance ok (advanced), polygon skipped (no key), disabled tv skipped.
        assert_eq!(ok, true);
        assert_eq!(items.len(), 3);
        let get = |id: &str| items.iter().find(|i| i["id"] == id).unwrap();
        assert_eq!(get("tradingview")["status"], "skipped");
        assert_eq!(get("tradingview")["message"], "Disabled in setup.");
        assert_eq!(get("yfinance")["status"], "ok");
        assert!(get("yfinance")["message"].as_str().unwrap().contains("Community source"));
        assert_eq!(get("polygon")["status"], "skipped");
        assert_eq!(get("polygon")["message"], "No key connected — this capability will show UNAVAILABLE.");

        // Persisted last result exists.
        let raw: Option<String> = sqlx::query_scalar("SELECT value FROM SystemConfig WHERE key = 'setup_check_v1'")
            .fetch_optional(db.pool())
            .await
            .unwrap();
        assert!(raw.is_some());

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn ai_check_skips_when_no_provider_is_configured() {
        let (db, path) = setup_db().await;
        let (ok, items) = run_setup_check(&db, true, None, Some(vec![])).await;
        assert_eq!(ok, true);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["id"], "ai");
        assert_eq!(items[0]["status"], "skipped");
        assert!(items[0]["message"].as_str().unwrap().contains("No model configured"));
        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
