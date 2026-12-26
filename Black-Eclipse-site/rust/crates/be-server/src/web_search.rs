//! Native search-provider status + live probe route (`GET/POST /api/search-provider`)
//! plus the shared provider implementations used by web search.
//!
//! Mirrors `src/lib/web-search.ts`, `src/lib/retrieval-diagnostics.ts`,
//! `src/lib/web-research.ts` (`searchWeb`) and `src/app/api/search-provider/route.ts`.
//! Keyless HTML engines are parsed by `scripts/search_html_parse.py` (vendored
//! BeautifulSoup); JSON APIs (custom + named presets) run natively through the
//! SSRF-hardened HTTPS transport.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::SqlitePool;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::guard;
use crate::news_feed::is_data_source_enabled;
use crate::provider_vault::resolve_provider_key;
use crate::safe_http::safe_get;
use crate::yahoo_bridge::{app_root, python_candidates};

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const KEYLESS_TIMEOUT_MS: u64 = 10_000;
const CUSTOM_TIMEOUT_MS: u64 = 12_000;
const KEYLESS_IDS: [&str; 4] = [
    "duckduckgo-html",
    "duckduckgo-lite",
    "mojeek",
    "bing-html",
];
const PRESETS_JSON: &str = include_str!("search_presets.json");

#[derive(Clone)]
struct SearchProviderState {
    db: JddsDb,
}

pub fn build_search_provider_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/search-provider",
            axum::routing::get(get_search_provider).post(post_search_provider),
        )
        .with_state(SearchProviderState { db })
}

/* ------------------------------------------------------------ diagnostics */

fn diag_base(provider: &str, tier: &str, normalized: &str, category: &str, detail: &str) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("capability".into(), json!("web_search"));
    m.insert("provider".into(), json!(provider));
    m.insert("tier".into(), json!(tier));
    m.insert("normalizedStatus".into(), json!(normalized));
    m.insert("category".into(), json!(category));
    m.insert("httpStatus".into(), Value::Null);
    m.insert("latencyMs".into(), json!(0));
    m.insert("timedOut".into(), json!(false));
    m.insert("resultCount".into(), Value::Null);
    m.insert("bytes".into(), Value::Null);
    m.insert("parseOutcome".into(), json!("not_attempted"));
    m.insert("retryable".into(), json!(false));
    m.insert("detail".into(), json!(detail));
    m
}

fn diag_ok(
    provider: &str,
    tier: &str,
    latency_ms: i64,
    http_status: u16,
    bytes: usize,
    result_count: Option<usize>,
) -> Value {
    let mut m = diag_base(provider, tier, "ok", "ok", "");
    m.insert("httpStatus".into(), json!(http_status));
    m.insert("latencyMs".into(), json!(latency_ms));
    m.insert("bytes".into(), json!(bytes));
    m.insert("parseOutcome".into(), json!("parsed"));
    if let Some(count) = result_count {
        m.insert("resultCount".into(), json!(count));
    }
    Value::Object(m)
}

fn diag_failed(
    provider: &str,
    tier: &str,
    category: &str,
    detail: &str,
    latency_ms: i64,
    http_status: Option<u16>,
    bytes: Option<usize>,
    timed_out: bool,
    parse_outcome: Option<&str>,
    retryable_override: Option<bool>,
) -> Value {
    let retryable = retryable_override.unwrap_or(matches!(category, "timeout" | "transport_error")
        || (category == "http_error"
            && matches!(http_status, Some(429) | Some(500..=599))));
    let mut m = diag_base(provider, tier, "failed", category, detail);
    m.insert("latencyMs".into(), json!(latency_ms));
    m.insert("timedOut".into(), json!(timed_out));
    m.insert("retryable".into(), json!(retryable));
    if let Some(code) = http_status {
        m.insert("httpStatus".into(), json!(code));
    }
    if let Some(b) = bytes {
        m.insert("bytes".into(), json!(b));
    }
    if let Some(po) = parse_outcome {
        m.insert("parseOutcome".into(), json!(po));
    }
    Value::Object(m)
}

fn diag_zero(
    provider: &str,
    tier: &str,
    detail: &str,
    latency_ms: i64,
    http_status: Option<u16>,
    bytes: Option<usize>,
) -> Value {
    let mut m = diag_base(provider, tier, "ok", "zero_results", detail);
    m.insert("latencyMs".into(), json!(latency_ms));
    m.insert("resultCount".into(), json!(0));
    m.insert("parseOutcome".into(), json!("empty"));
    if let Some(code) = http_status {
        m.insert("httpStatus".into(), json!(code));
    }
    if let Some(b) = bytes {
        m.insert("bytes".into(), json!(b));
    }
    Value::Object(m)
}

/* ------------------------------------------------------------ provider model */

#[derive(Clone, Debug)]
pub(crate) struct CustomSearchConfig {
    pub url: String,
    pub api_key: Option<String>,
    pub auth_kind: String,
    pub auth_param: String,
    pub results_path: String,
    pub title_path: String,
    pub url_path: String,
    pub snippet_path: String,
}

#[derive(Clone, Debug)]
pub(crate) enum Provider {
    Keyless { id: &'static str },
    Custom(CustomSearchConfig),
}

impl Provider {
    fn id(&self) -> String {
        match self {
            Provider::Keyless { id } => (*id).to_string(),
            Provider::Custom(_) => "custom-search".to_string(),
        }
    }
}

#[derive(Clone, Debug)]
#[allow(dead_code)]
pub(crate) struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub published_at: Option<String>,
}

#[allow(dead_code)]
impl SearchResult {
    fn to_json(&self) -> Value {
        json!({
            "title": self.title,
            "url": self.url,
            "snippet": self.snippet,
            "publishedAt": self.published_at,
        })
    }
}

struct SearchAttempt {
    results: Vec<SearchResult>,
    diagnostic: Value,
}

pub(crate) struct SearchOutcome {
    pub results: Vec<SearchResult>,
    pub diagnostics: Vec<Value>,
    pub provider: Option<String>,
}

/* ------------------------------------------------------------ presets + config */

fn presets() -> &'static Vec<Value> {
    static PRESETS: OnceLock<Vec<Value>> = OnceLock::new();
    PRESETS.get_or_init(|| {
        serde_json::from_str::<Value>(PRESETS_JSON)
            .ok()
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default()
    })
}

fn preset_by_id(id: &str) -> Option<&'static Value> {
    presets()
        .iter()
        .find(|p| p.get("id").and_then(Value::as_str) == Some(id))
}

fn config_from_preset(preset: &Value, api_key: Option<String>) -> Option<CustomSearchConfig> {
    let cfg = preset.get("config")?.as_object()?;
    let url = cfg.get("url")?.as_str()?.to_string();
    if url.trim().is_empty() {
        return None;
    }
    Some(CustomSearchConfig {
        url: url.trim().to_string(),
        api_key,
        auth_kind: cfg
            .get("authKind")
            .and_then(Value::as_str)
            .unwrap_or("query")
            .to_string(),
        auth_param: cfg
            .get("authParam")
            .and_then(Value::as_str)
            .unwrap_or("key")
            .to_string(),
        results_path: cfg
            .get("resultsPath")
            .and_then(Value::as_str)
            .unwrap_or("results")
            .to_string(),
        title_path: cfg
            .get("titlePath")
            .and_then(Value::as_str)
            .unwrap_or("title")
            .to_string(),
        url_path: cfg
            .get("urlPath")
            .and_then(Value::as_str)
            .unwrap_or("url")
            .to_string(),
        snippet_path: cfg
            .get("snippetPath")
            .and_then(Value::as_str)
            .unwrap_or("snippet")
            .to_string(),
    })
}

pub(crate) fn resolve_search_api_config(raw: Option<String>) -> Option<CustomSearchConfig> {
    let text = raw?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed: Value = match serde_json::from_str::<Value>(trimmed) {
        Ok(v) => v,
        Err(_) => json!({ "preset": trimmed }),
    };
    let obj = parsed.as_object()?;
    if let Some(preset_id) = obj.get("preset").and_then(Value::as_str) {
        let preset = preset_by_id(preset_id)?;
        let mut config = config_from_preset(preset, None)?;
        for (key, slot) in [
            ("url", &mut config.url),
            ("authKind", &mut config.auth_kind),
            ("authParam", &mut config.auth_param),
            ("resultsPath", &mut config.results_path),
            ("titlePath", &mut config.title_path),
            ("urlPath", &mut config.url_path),
            ("snippetPath", &mut config.snippet_path),
        ] {
            if let Some(v) = obj.get(key).and_then(Value::as_str) {
                let trimmed_v = v.trim();
                if !trimmed_v.is_empty() {
                    *slot = trimmed_v.to_string();
                }
            }
        }
        if config.url.is_empty() {
            return None;
        }
        return Some(config);
    }
    if let Some(url) = obj.get("url").and_then(Value::as_str) {
        let trimmed_url = url.trim();
        if !trimmed_url.is_empty() {
            return Some(CustomSearchConfig {
                url: trimmed_url.to_string(),
                api_key: None,
                auth_kind: obj
                    .get("authKind")
                    .and_then(Value::as_str)
                    .unwrap_or("query")
                    .to_string(),
                auth_param: obj
                    .get("authParam")
                    .and_then(Value::as_str)
                    .unwrap_or("key")
                    .to_string(),
                results_path: obj
                    .get("resultsPath")
                    .and_then(Value::as_str)
                    .unwrap_or("results")
                    .to_string(),
                title_path: obj
                    .get("titlePath")
                    .and_then(Value::as_str)
                    .unwrap_or("title")
                    .to_string(),
                url_path: obj
                    .get("urlPath")
                    .and_then(Value::as_str)
                    .unwrap_or("url")
                    .to_string(),
                snippet_path: obj
                    .get("snippetPath")
                    .and_then(Value::as_str)
                    .unwrap_or("snippet")
                    .to_string(),
            });
        }
    }
    None
}

pub(crate) fn build_preset_search_provider(preset: &Value, value: Option<String>) -> Option<Provider> {
    let value = value?;
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut config = config_from_preset(preset, None)?;
    let id = preset.get("id").and_then(Value::as_str).unwrap_or("");
    if id == "searxng" {
        let base = trimmed.trim_end_matches('/');
        config.url = config.url.replace("{url}", base);
        config.api_key = None;
    } else {
        config.api_key = Some(trimmed.to_string());
    }
    Some(Provider::Custom(config))
}

pub(crate) async fn first_configured_preset(pool: &SqlitePool) -> Option<(Value, String)> {
    // Environment variables win across the whole preset order.
    for preset in presets() {
        if let Some(env) = preset.get("keyEnv").and_then(Value::as_str) {
            if let Ok(v) = std::env::var(env) {
                if !v.trim().is_empty() {
                    return Some((preset.clone(), v));
                }
            }
        }
    }
    for preset in presets() {
        if let Some(env) = preset.get("keyEnv").and_then(Value::as_str) {
            if let Some(v) = resolve_provider_key(pool, env).await {
                if !v.trim().is_empty() {
                    return Some((preset.clone(), v));
                }
            }
        }
    }
    None
}

/* ------------------------------------------------------------ keyless HTTP + parse */

fn percent_encode(input: &str) -> String {
    let mut out = String::new();
    for b in input.as_bytes() {
        let c = *b;
        if c.is_ascii_alphanumeric()
            || matches!(c, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')')
        {
            out.push(c as char);
        } else {
            out.push_str(&format!("%{c:02X}"));
        }
    }
    out
}

fn looks_blocked(html: &str, status: u16) -> bool {
    if status == 202 || status == 429 {
        return true;
    }
    let lower = html.to_lowercase();
    [
        "anomaly",
        "unusual traffic",
        "are you a robot",
        "not a robot",
        "enable javascript and cookies",
        "verify you are human",
        "captcha",
        "access denied",
        "too many requests",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

async fn parse_keyless_html(engine: &str, html: &str, limit: usize) -> Vec<SearchResult> {
    let root = app_root();
    let script = root.join("scripts").join("search_html_parse.py");
    if !script.exists() {
        return Vec::new();
    }
    let payload = json!({ "engine": engine, "html": html, "limit": limit }).to_string();
    for candidate in python_candidates(&root) {
        let mut cmd = Command::new(&candidate);
        cmd.arg(&script)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        let Ok(mut child) = cmd.spawn() else {
            continue;
        };
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(payload.as_bytes()).await;
        }
        let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(15), child.wait_with_output()).await else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        if let Ok(Value::Array(arr)) = serde_json::from_slice::<Value>(&output.stdout) {
            return arr
                .iter()
                .filter_map(|r| {
                    let title = r.get("title").and_then(Value::as_str)?.to_string();
                    let url = r.get("url").and_then(Value::as_str)?.to_string();
                    let snippet = r
                        .get("snippet")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    Some(SearchResult {
                        title,
                        url,
                        snippet,
                        published_at: None,
                    })
                })
                .collect();
        }
    }
    Vec::new()
}

fn is_timeout_error(err: &str) -> bool {
    let lower = err.to_lowercase();
    lower.contains("timed out") || lower.contains("timeout")
}

fn is_blocked_error(err: &str) -> bool {
    err.starts_with("Blocked")
        || err.starts_with("DNS lookup failed")
        || err.starts_with("Invalid URL")
        || err.contains("embedded credentials")
}

async fn search_keyless(id: &str, query: &str, limit: usize) -> SearchAttempt {
    let tier = "secondary";
    let q = query.trim();
    if q.is_empty() {
        return SearchAttempt {
            results: Vec::new(),
            diagnostic: diag_failed(
                id,
                tier,
                "invalid_request",
                "query is required",
                0,
                None,
                None,
                false,
                None,
                None,
            ),
        };
    }
    let encoded = percent_encode(q);
    let url = match id {
        "duckduckgo-html" => format!("https://html.duckduckgo.com/html/?q={encoded}"),
        "duckduckgo-lite" => format!("https://lite.duckduckgo.com/lite/?q={encoded}"),
        "mojeek" => format!("https://www.mojeek.com/search?q={encoded}"),
        _ => format!("https://www.bing.com/search?q={encoded}&count=20"),
    };
    let started = Instant::now();
    let res = safe_get(
        &url,
        KEYLESS_TIMEOUT_MS,
        8 * 1024 * 1024,
        &[
            ("user-agent", UA),
            ("accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
            ("accept-language", "en-US,en;q=0.9"),
        ],
    )
    .await;
    let latency = started.elapsed().as_millis() as i64;
    let res = match res {
        Ok(r) => r,
        Err(err) => {
            let timed_out = is_timeout_error(&err);
            let category = if timed_out { "timeout" } else { "transport_error" };
            let detail = if timed_out {
                format!("search request timed out after {KEYLESS_TIMEOUT_MS} ms")
            } else {
                "search request failed".to_string()
            };
            return SearchAttempt {
                results: Vec::new(),
                diagnostic: diag_failed(
                    id,
                    tier,
                    category,
                    &detail,
                    latency,
                    None,
                    None,
                    timed_out,
                    None,
                    None,
                ),
            };
        }
    };
    let bytes = res.text.len();
    if !(200..300).contains(&res.status) {
        return SearchAttempt {
            results: Vec::new(),
            diagnostic: diag_failed(
                id,
                tier,
                "http_error",
                &format!("search provider returned HTTP {}", res.status),
                latency,
                Some(res.status),
                Some(bytes),
                false,
                None,
                None,
            ),
        };
    }
    let results = parse_keyless_html(id, &res.text, limit).await;
    if results.is_empty() {
        if looks_blocked(&res.text, res.status) {
            return SearchAttempt {
                results: Vec::new(),
                diagnostic: diag_failed(
                    id,
                    tier,
                    "blocked",
                    &format!(
                        "the keyless search provider challenged the request (HTTP {}); no results were served. Configure a search provider in Settings for reliable coverage (a key from Tavily, Brave, Exa, Serper or SerpApi, a Bing key, or a self-hosted SearXNG).",
                        res.status
                    ),
                    latency,
                    Some(res.status),
                    Some(bytes),
                    false,
                    Some("empty"),
                    Some(false),
                ),
            };
        }
        return SearchAttempt {
            results: Vec::new(),
            diagnostic: diag_zero(
                id,
                tier,
                "the search provider answered but returned no matches",
                latency,
                Some(res.status),
                Some(bytes),
            ),
        };
    }
    SearchAttempt {
        diagnostic: diag_ok(id, tier, latency, res.status, bytes, Some(results.len())),
        results,
    }
}

/* ------------------------------------------------------------ custom JSON provider */

fn get_dot_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    if path.is_empty() {
        return None;
    }
    let mut current = root;
    for segment in path.split('.') {
        let obj = current.as_object()?;
        current = obj.get(segment)?;
    }
    Some(current)
}

fn json_scalar_string(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                i.to_string()
            } else if let Some(u) = n.as_u64() {
                u.to_string()
            } else {
                n.as_f64()
                    .map(|f| {
                        if f.fract() == 0.0 && f.abs() < 1e15 {
                            format!("{}", f as i64)
                        } else {
                            format!("{f}")
                        }
                    })
                    .unwrap_or_default()
            }
        }
        Some(Value::Array(arr)) => arr
            .iter()
            .map(|v| match v {
                Value::Null => String::new(),
                other => json_scalar_string(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

fn with_query_auth(url: &str, config: &CustomSearchConfig) -> String {
    if config.auth_kind != "query" {
        return url.to_string();
    }
    let Some(key) = config.api_key.as_deref().filter(|k| !k.is_empty()) else {
        return url.to_string();
    };
    if let Ok(mut parsed) = reqwest::Url::parse(url) {
        let param = if config.auth_param.is_empty() {
            "key"
        } else {
            config.auth_param.as_str()
        };
        parsed.query_pairs_mut().append_pair(param, key);
        parsed.to_string()
    } else {
        url.to_string()
    }
}

async fn search_custom(config: &CustomSearchConfig, query: &str, limit: usize) -> SearchAttempt {
    let tier = "secondary";
    let configured = !config.url.trim().is_empty();
    let q = query.trim();
    if q.is_empty() || !configured {
        return SearchAttempt {
            results: Vec::new(),
            diagnostic: diag_failed(
                "custom-search",
                tier,
                if configured { "invalid_request" } else { "not_configured" },
                if configured {
                    "query is required"
                } else {
                    "no search API URL is configured"
                },
                0,
                None,
                None,
                false,
                None,
                None,
            ),
        };
    }
    let expanded = config
        .url
        .replace("{query}", &percent_encode(q))
        .replace("{limit}", &limit.to_string());
    let expanded = with_query_auth(&expanded, config);
    // Validate before issuing the request so blocked URLs report `blocked`.
    if let Ok(parsed) = reqwest::Url::parse(&expanded) {
        if parsed.scheme() != "https" {
            return SearchAttempt {
                results: Vec::new(),
                diagnostic: diag_failed(
                    "custom-search",
                    tier,
                    "blocked",
                    &format!(
                        "search URL rejected: Blocked protocol: {}",
                        parsed.scheme()
                    ),
                    0,
                    None,
                    None,
                    false,
                    None,
                    Some(false),
                ),
            };
        }
    } else {
        return SearchAttempt {
            results: Vec::new(),
            diagnostic: diag_failed(
                "custom-search",
                tier,
                "blocked",
                "search URL rejected: Invalid URL",
                0,
                None,
                None,
                false,
                None,
                Some(false),
            ),
        };
    }
    let mut headers_owned: Vec<(String, String)> = vec![("user-agent".into(), UA.to_string())];
    if let Some(key) = config.api_key.as_deref().filter(|k| !k.is_empty()) {
        if config.auth_kind == "bearer" {
            headers_owned.push(("authorization".into(), format!("Bearer {key}")));
        } else if config.auth_kind == "header" {
            let name = if config.auth_param.is_empty() {
                "x-api-key"
            } else {
                config.auth_param.as_str()
            };
            headers_owned.push((name.to_lowercase(), key.to_string()));
        }
    }
    let headers_ref: Vec<(&str, &str)> = headers_owned
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    let started = Instant::now();
    let res = safe_get(&expanded, CUSTOM_TIMEOUT_MS, 2 * 1024 * 1024, &headers_ref).await;
    let latency = started.elapsed().as_millis() as i64;
    let res = match res {
        Ok(r) => r,
        Err(err) => {
            if is_blocked_error(&err) {
                return SearchAttempt {
                    results: Vec::new(),
                    diagnostic: diag_failed(
                        "custom-search",
                        tier,
                        "blocked",
                        &format!("search URL rejected: {err}"),
                        latency,
                        None,
                        None,
                        false,
                        None,
                        Some(false),
                    ),
                };
            }
            let timed_out = is_timeout_error(&err);
            let detail = if timed_out {
                format!("search request timed out after {CUSTOM_TIMEOUT_MS} ms")
            } else {
                "search request failed".to_string()
            };
            return SearchAttempt {
                results: Vec::new(),
                diagnostic: diag_failed(
                    "custom-search",
                    tier,
                    if timed_out { "timeout" } else { "transport_error" },
                    &detail,
                    latency,
                    None,
                    None,
                    timed_out,
                    None,
                    None,
                ),
            };
        }
    };
    let bytes = res.text.len();
    if !(200..300).contains(&res.status) {
        return SearchAttempt {
            results: Vec::new(),
            diagnostic: diag_failed(
                "custom-search",
                tier,
                "http_error",
                &format!("search API returned HTTP {}", res.status),
                latency,
                Some(res.status),
                Some(bytes),
                false,
                None,
                None,
            ),
        };
    }
    let payload: Value = match serde_json::from_str(&res.text) {
        Ok(v) => v,
        Err(_) => {
            return SearchAttempt {
                results: Vec::new(),
                diagnostic: diag_failed(
                    "custom-search",
                    tier,
                    "parse_failure",
                    "search API response was not valid JSON",
                    latency,
                    Some(res.status),
                    Some(bytes),
                    false,
                    Some("failed"),
                    None,
                ),
            }
        }
    };
    let Some(rows) = get_dot_path(&payload, &config.results_path).and_then(Value::as_array) else {
        return SearchAttempt {
            results: Vec::new(),
            diagnostic: diag_failed(
                "custom-search",
                tier,
                "parse_failure",
                &format!("no results array found at \"{}\"", config.results_path),
                latency,
                Some(res.status),
                Some(bytes),
                false,
                Some("failed"),
                None,
            ),
        };
    };
    let mut results: Vec<SearchResult> = Vec::new();
    for row in rows {
        if results.len() >= limit {
            break;
        }
        let url = json_scalar_string(get_dot_path(row, &config.url_path))
            .trim()
            .to_string();
        let title = json_scalar_string(get_dot_path(row, &config.title_path))
            .trim()
            .to_string();
        if url.is_empty() || title.is_empty() {
            continue;
        }
        let snippet = json_scalar_string(get_dot_path(row, &config.snippet_path))
            .trim()
            .to_string();
        results.push(SearchResult {
            title,
            url,
            snippet,
            published_at: None,
        });
    }
    if results.is_empty() {
        return SearchAttempt {
            results: Vec::new(),
            diagnostic: diag_zero(
                "custom-search",
                tier,
                "the search API answered but returned no usable results",
                latency,
                Some(res.status),
                Some(bytes),
            ),
        };
    }
    SearchAttempt {
        diagnostic: diag_ok(
            "custom-search",
            tier,
            latency,
            res.status,
            bytes,
            Some(results.len()),
        ),
        results,
    }
}

/* ------------------------------------------------------------ provider dispatch */

async fn run_provider(provider: &Provider, query: &str, limit: usize) -> SearchAttempt {
    match provider {
        Provider::Keyless { id } => search_keyless(id, query, limit).await,
        Provider::Custom(config) => search_custom(config, query, limit).await,
    }
}

pub(crate) fn keyless_search_providers() -> Vec<Provider> {
    KEYLESS_IDS
        .iter()
        .map(|id| Provider::Keyless { id })
        .collect()
}

async fn provider_allowed(pool: &SqlitePool, id: &str) -> bool {
    match id {
        "duckduckgo-html" | "duckduckgo-lite" | "mojeek" | "bing-html" => {
            is_data_source_enabled(pool, "duckduckgo").await
        }
        "tavily" | "brave" | "exa" | "serper" => is_data_source_enabled(pool, id).await,
        _ => true,
    }
}

pub(crate) async fn resolve_search_providers(
    pool: &SqlitePool,
    custom: Option<Provider>,
) -> Vec<Provider> {
    let mut list = Vec::new();
    if let Some(custom) = custom {
        let configured = match &custom {
            Provider::Custom(c) => !c.url.trim().is_empty(),
            Provider::Keyless { .. } => true,
        };
        if configured && provider_allowed(pool, &custom.id()).await {
            list.push(custom);
        }
    }
    for provider in keyless_search_providers() {
        if provider_allowed(pool, &provider.id()).await {
            list.push(provider);
        }
    }
    list
}

/// Resolve the operator-configured search provider (custom config or first
/// named preset) and combine it with allowed keyless providers. Returns the
/// ordered provider list and whether a custom/provider is configured.
pub(crate) async fn configured_search_providers(pool: &SqlitePool) -> (Vec<Provider>, bool) {
    let mut custom: Option<Provider> = None;
    let raw = resolve_provider_key(pool, "SEARCH_API_CONFIG").await;
    if let Some(mut config) = resolve_search_api_config(raw) {
        if !config.url.is_empty() {
            config.api_key = resolve_provider_key(pool, "SEARCH_API_KEY").await;
            custom = Some(Provider::Custom(config));
        }
    }
    if custom.is_none() {
        if let Some((preset, value)) = first_configured_preset(pool).await {
            let key_env = preset.get("keyEnv").and_then(Value::as_str).unwrap_or("");
            let resolved = resolve_provider_key(pool, key_env).await.unwrap_or(value);
            custom = build_preset_search_provider(&preset, Some(resolved));
        }
    }
    let configured = custom.is_some();
    let providers = resolve_search_providers(pool, custom).await;
    (providers, configured)
}

pub(crate) async fn search_web(
    providers: &[Provider],
    query: &str,
    limit: usize,
) -> SearchOutcome {
    let list: Vec<Provider> = if providers.is_empty() {
        keyless_search_providers()
    } else {
        providers.to_vec()
    };
    let mut diagnostics: Vec<Value> = Vec::new();
    for provider in &list {
        let attempt = run_provider(provider, query, limit).await;
        diagnostics.push(attempt.diagnostic.clone());
        if !attempt.results.is_empty() {
            return SearchOutcome {
                results: attempt.results,
                diagnostics,
                provider: Some(provider.id()),
            };
        }
        if attempt.diagnostic.get("category").and_then(Value::as_str) == Some("zero_results") {
            return SearchOutcome {
                results: Vec::new(),
                diagnostics,
                provider: Some(provider.id()),
            };
        }
    }
    SearchOutcome {
        results: Vec::new(),
        diagnostics,
        provider: None,
    }
}

/* ------------------------------------------------------------ route */

async fn current_provider(pool: &SqlitePool) -> Value {
    let keyless = json!(KEYLESS_IDS);
    let raw = resolve_provider_key(pool, "SEARCH_API_CONFIG").await;
    if let Some(config) = resolve_search_api_config(raw.clone()) {
        if !config.url.is_empty() {
            let trimmed = raw.as_deref().unwrap_or("").trim().to_string();
            let preset = if trimmed.starts_with('{') {
                json!("custom")
            } else if trimmed.is_empty() {
                Value::Null
            } else {
                json!(trimmed)
            };
            return json!({ "configured": true, "preset": preset, "keyless": keyless });
        }
    }
    let named = first_configured_preset(pool).await;
    json!({
        "configured": named.is_some(),
        "preset": named.as_ref().and_then(|(p, _)| p.get("id")).cloned().unwrap_or(Value::Null),
        "keyless": keyless,
    })
}

fn probe_bucket() -> &'static Mutex<(u32, Instant)> {
    static BUCKET: OnceLock<Mutex<(u32, Instant)>> = OnceLock::new();
    BUCKET.get_or_init(|| Mutex::new((0, Instant::now())))
}

fn check_probe_rate() -> Result<(), u64> {
    let now = Instant::now();
    let mut bucket = probe_bucket().lock().unwrap_or_else(|e| e.into_inner());
    if now.duration_since(bucket.1) >= Duration::from_secs(60) {
        bucket.0 = 0;
        bucket.1 = now;
    }
    bucket.0 += 1;
    if bucket.0 > 10 {
        let remaining = Duration::from_secs(60).saturating_sub(now.duration_since(bucket.1));
        return Err(((remaining.as_millis() as u64 + 999) / 1000).max(1));
    }
    Ok(())
}

async fn get_search_provider(State(state): State<SearchProviderState>) -> Response {
    let provider = current_provider(state.db.pool()).await;
    let presets_json: Vec<Value> = presets()
        .iter()
        .map(|p| {
            json!({
                "id": p.get("id").cloned().unwrap_or(Value::Null),
                "name": p.get("name").cloned().unwrap_or(Value::Null),
                "keyUrl": p.get("keyUrl").cloned().unwrap_or(Value::Null),
                "keyEnv": p.get("keyEnv").cloned().unwrap_or(Value::Null),
                "publicValue": p.get("publicValue").and_then(Value::as_bool).unwrap_or(false),
            })
        })
        .collect();
    Json(json!({ "provider": provider, "presets": presets_json })).into_response()
}

async fn post_search_provider(
    State(state): State<SearchProviderState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    if let Err(retry) = check_probe_rate() {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": format!("Too many tests \u{2014} retry in {retry}s") })),
        )
            .into_response();
    }
    let body: Map<String, Value> = serde_json::from_slice::<Value>(&bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let query = body
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("BlackEclipse search connectivity probe")
        .to_string();
    let pool = state.db.pool();

    let mut custom: Option<Provider> = None;
    let raw = resolve_provider_key(pool, "SEARCH_API_CONFIG").await;
    if let Some(mut config) = resolve_search_api_config(raw) {
        if !config.url.is_empty() {
            let api_key = resolve_provider_key(pool, "SEARCH_API_KEY").await;
            config.api_key = api_key;
            custom = Some(Provider::Custom(config));
        }
    }
    if custom.is_none() {
        if let Some((preset, value)) = first_configured_preset(pool).await {
            let key_env = preset.get("keyEnv").and_then(Value::as_str).unwrap_or("");
            let resolved = resolve_provider_key(pool, key_env).await.unwrap_or(value);
            custom = build_preset_search_provider(&preset, Some(resolved));
        }
    }
    let configured_provider = if custom.is_some() {
        json!("custom-search")
    } else {
        Value::Null
    };
    let providers = resolve_search_providers(pool, custom).await;
    let outcome = search_web(&providers, &query, 3).await;
    let sample: Vec<Value> = outcome
        .results
        .iter()
        .take(3)
        .map(|r| json!({ "title": r.title, "url": r.url }))
        .collect();
    let diagnostics: Vec<Value> = outcome
        .diagnostics
        .iter()
        .map(|d| {
            json!({
                "provider": d.get("provider").cloned().unwrap_or(Value::Null),
                "category": d.get("category").cloned().unwrap_or(Value::Null),
                "detail": d.get("detail").cloned().unwrap_or(Value::Null),
                "latencyMs": d.get("latencyMs").cloned().unwrap_or(json!(0)),
            })
        })
        .collect();
    Json(json!({
        "ok": !outcome.results.is_empty(),
        "provider": outcome.provider,
        "configuredProvider": configured_provider,
        "resultCount": outcome.results.len(),
        "sample": sample,
        "diagnostics": diagnostics,
    }))
    .into_response()
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn parses_presets_and_custom_config() {
        assert_eq!(presets().len(), 8);
        let tavily = resolve_search_api_config(Some("tavily".into())).unwrap();
        assert!(tavily.url.starts_with("https://api.tavily.com/search"));
        assert_eq!(tavily.auth_kind, "query");
        assert_eq!(tavily.auth_param, "api_key");
        assert_eq!(tavily.results_path, "results");

        let custom = resolve_search_api_config(Some(
            r#"{"url":"https://api.example.com/s?q={query}","authKind":"bearer","resultsPath":"web.results"}"#.into(),
        ))
        .unwrap();
        assert_eq!(custom.auth_kind, "bearer");
        assert_eq!(custom.auth_param, "key");
        assert_eq!(custom.title_path, "title");
        assert_eq!(custom.results_path, "web.results");
        assert!(resolve_search_api_config(Some("not-a-preset".into())).is_none());

        let searx = resolve_search_api_config(Some(
            r#"{"preset":"searxng","url":"https://searx.example/"}"#.into(),
        ))
        .unwrap();
        assert_eq!(searx.url, "https://searx.example/");
        let provider = build_preset_search_provider(
            preset_by_id("searxng").unwrap(),
            Some("https://searx.example///".into()),
        )
        .unwrap();
        match provider {
            Provider::Custom(c) => {
                assert_eq!(c.url, "https://searx.example/search?q={query}&format=json");
                assert!(c.api_key.is_none());
            }
            _ => panic!("expected custom"),
        }

        assert_eq!(percent_encode("a b&c"), "a%20b%26c");
        let payload = json!({"web": {"results": [
            {"title": "A", "url": "https://a.example", "description": "desc"},
            {"title": "B", "url": "https://b.example", "description": "d2"}
        ]}});
        let rows = get_dot_path(&payload, "web.results").and_then(Value::as_array).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(json_scalar_string(get_dot_path(&rows[0], "title")), "A");
        assert_eq!(json_scalar_string(None), "");
    }

    #[tokio::test]
    async fn search_provider_get_reports_unconfigured_with_presets() {
        let path = std::env::temp_dir().join(format!(
            "be-search-provider-test-{}-{}-{}.db",
            std::process::id(),
            crate::journal_trades::now_ms(),
            crate::journal_trades::new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)")
            .execute(db.pool())
            .await
            .unwrap();
        // Clear any env search keys that could make the response configured.
        for key in [
            "SEARCH_API_CONFIG",
            "TAVILY_API_KEY",
            "BRAVE_API_KEY",
            "EXA_API_KEY",
            "SERPER_API_KEY",
            "SERPAPI_API_KEY",
            "BING_SEARCH_API_KEY",
            "GOOGLE_CSE_API_KEY",
            "SEARXNG_URL",
        ] {
            std::env::remove_var(key);
        }
        let state = SearchProviderState { db: db.clone() };
        let resp = get_search_provider(State(state)).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["provider"]["configured"], false);
        assert_eq!(body["provider"]["preset"], Value::Null);
        assert_eq!(
            body["provider"]["keyless"],
            json!(["duckduckgo-html", "duckduckgo-lite", "mojeek", "bing-html"])
        );
        let list = body["presets"].as_array().unwrap();
        assert_eq!(list.len(), 8);
        assert_eq!(list[0]["id"], "tavily");
        assert_eq!(list[0]["keyEnv"], "TAVILY_API_KEY");

        // Cross-origin POST is rejected before any outbound work.
        let mut bad = HeaderMap::new();
        bad.insert("host", HeaderValue::from_static("localhost:3100"));
        bad.insert("origin", HeaderValue::from_static("https://evil.example"));
        let resp = post_search_provider(
            State(SearchProviderState { db: db.clone() }),
            bad,
            Bytes::from_static(b"{}"),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
