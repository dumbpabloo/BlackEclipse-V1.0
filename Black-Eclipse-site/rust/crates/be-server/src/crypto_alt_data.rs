//! Native `GET /api/crypto/alt-data` — thin read-only front door over the
//! market-data adapters used by the agent (DefiLlama TVL, CoinGlass
//! liquidations/long-short, Etherscan/Solscan on-chain).
//!
//! Mirrors `src/app/api/crypto/alt-data/route.ts`,
//! `src/lib/harness/market/bridge.ts` and the four provider adapters. It
//! invents nothing: provider failures return the bridge's UNAVAILABLE envelope
//! with honest diagnostics, and credentials resolve through the encrypted
//! provider-key vault (`provider_vault::resolve_provider_key`).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use axum::extract::{Query, State};
use axum::http::header::{HeaderName, HeaderValue};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::SqlitePool;

use crate::journal_trades::{iso_from_ms, now_ms};
use crate::provider_vault::resolve_provider_key;
use crate::safe_http::safe_get;

const TTL_MS: i64 = 30_000;
const CAPABILITIES: [&str; 4] = ["tvl", "liquidations", "long_short", "onchain"];

#[derive(Clone)]
struct AltDataState {
    db: JddsDb,
}

pub fn build_crypto_alt_data_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/crypto/alt-data", get(get_alt_data))
        .with_state(AltDataState { db })
}

/* ------------------------------------------------------------ helpers */

fn str_param(value: Option<&String>) -> Option<String> {
    value
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn env_or(name: &str, fallback: &str) -> String {
    std::env::var(name)
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| fallback.to_string())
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

/// JS `Number(value)` coercion for numeric strings/null/bool/numbers.
fn to_number(value: Option<&Value>) -> Option<f64> {
    match value {
        None | Some(Value::Null) => Some(0.0),
        Some(Value::Bool(true)) => Some(1.0),
        Some(Value::Bool(false)) => Some(0.0),
        Some(Value::Number(n)) => n.as_f64().filter(|v| v.is_finite()),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                Some(0.0)
            } else {
                t.parse::<f64>().ok().filter(|v| v.is_finite())
            }
        }
        Some(Value::Array(_)) => Some(0.0),
        _ => None,
    }
}

/// Adapter `num(value)`: number or non-empty numeric string, else null.
fn num_value(value: Option<&Value>) -> Value {
    match value {
        Some(Value::Number(n)) => n
            .as_f64()
            .filter(|v| v.is_finite())
            .map(value_from_f64)
            .unwrap_or(Value::Null),
        Some(Value::String(s)) if !s.trim().is_empty() => s
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
            .map(value_from_f64)
            .unwrap_or(Value::Null),
        _ => Value::Null,
    }
}

fn f64_of(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(n)) => n.as_f64().filter(|v| v.is_finite()),
        _ => None,
    }
}

fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                i.to_string()
            } else if let Some(u) = n.as_u64() {
                u.to_string()
            } else if let Some(f) = n.as_f64() {
                if f == 0.0 {
                    "0".to_string()
                } else if f.fract() == 0.0 && f.abs() < 1e21 {
                    format!("{f:.0}")
                } else {
                    f.to_string()
                }
            } else {
                "NaN".to_string()
            }
        }
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(arr)) => arr
            .iter()
            .map(|v| match v {
                Value::Null => String::new(),
                other => js_string(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

fn js_number_string(value: f64) -> String {
    if value == 0.0 {
        "0".to_string()
    } else if value.fract() == 0.0 && value.abs() <= i64::MAX as f64 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

fn uri_component(input: &str) -> String {
    let mut out = String::new();
    for b in input.as_bytes() {
        let c = *b;
        if c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')') {
            out.push(c as char);
        } else {
            out.push_str(&format!("%{c:02X}"));
        }
    }
    out
}

fn contains_ci(haystack: &str, needle: &str) -> bool {
    haystack.to_lowercase().contains(&needle.to_lowercase())
}

fn header_num(headers: &HashMap<String, String>, key: &str) -> Option<f64> {
    let raw = headers.get(key)?;
    let trimmed = raw.trim();
    let n = if trimmed.is_empty() {
        0.0
    } else {
        trimmed.parse::<f64>().ok()?
    };
    if n.is_finite() {
        Some(n)
    } else {
        None
    }
}

fn rate_limit_from_headers(provider_id: &str, headers: &HashMap<String, String>) -> Option<Value> {
    if provider_id == "binance" {
        let used = header_num(headers, "x-mbx-used-weight-1m");
        let retry = header_num(headers, "retry-after");
        if used.is_none() && retry.is_none() {
            return None;
        }
        let mut obj = Map::new();
        obj.insert("limit".into(), json!(1200));
        if let Some(u) = used {
            obj.insert("used".into(), value_from_f64(u));
            obj.insert("remaining".into(), value_from_f64((1200.0 - u).max(0.0)));
        }
        obj.insert("windowSeconds".into(), json!(60));
        if let Some(r) = retry {
            obj.insert("retryAfterS".into(), value_from_f64(r));
        }
        return Some(Value::Object(obj));
    }
    let limit = header_num(headers, "x-ratelimit-limit");
    let remaining = header_num(headers, "x-ratelimit-remaining");
    let reset = header_num(headers, "x-ratelimit-reset");
    let retry = header_num(headers, "retry-after");
    if limit.is_none() && remaining.is_none() && retry.is_none() {
        return None;
    }
    let mut obj = Map::new();
    if let Some(v) = limit {
        obj.insert("limit".into(), value_from_f64(v));
    }
    if let Some(v) = remaining {
        obj.insert("remaining".into(), value_from_f64(v));
    }
    if let (Some(l), Some(r)) = (limit, remaining) {
        obj.insert("used".into(), value_from_f64(l - r));
    }
    if let Some(reset) = reset {
        if reset > 1_000_000_000.0 {
            let now_secs = (now_ms() / 1000) as f64;
            let delta = reset - now_secs.floor();
            if delta > 0.0 && delta <= 3600.0 {
                obj.insert("windowSeconds".into(), value_from_f64(delta));
            }
        }
    }
    if let Some(r) = retry {
        obj.insert("retryAfterS".into(), value_from_f64(r));
    }
    Some(Value::Object(obj))
}

/* ------------------------------------------------------------ provider errors */

#[derive(Debug, Clone)]
struct ProviderError {
    message: String,
    code: &'static str,
    retryable: bool,
    http_status: Option<u16>,
}

impl ProviderError {
    fn new(message: impl Into<String>, code: &'static str, retryable: bool) -> Self {
        ProviderError {
            message: message.into(),
            code,
            retryable,
            http_status: None,
        }
    }

    fn with_status(
        message: impl Into<String>,
        code: &'static str,
        retryable: bool,
        status: u16,
    ) -> Self {
        ProviderError {
            message: message.into(),
            code,
            retryable,
            http_status: Some(status),
        }
    }
}

fn outbound_error(message: String) -> ProviderError {
    ProviderError::new(message, "PROVIDER_UNAVAILABLE", true)
}

/* ------------------------------------------------------------ market request */

#[derive(Clone, Debug, Default)]
struct MarketRequest {
    capability: String,
    symbol: String,
    asset_type: Option<String>,
    market: Option<String>,
    exchange: Option<String>,
    interval: Option<String>,
    limit: Option<f64>,
    address: Option<String>,
    chain: Option<String>,
}

/* ------------------------------------------------------------ defillama */

struct SlugRow {
    slug: String,
    symbol: Option<String>,
    name: Option<String>,
}

fn protocol_cache() -> &'static Mutex<Option<Vec<SlugRow>>> {
    static CACHE: OnceLock<Mutex<Option<Vec<SlugRow>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

const PROTOCOL_SLUGS: [(&str, &str); 21] = [
    ("AAVE", "aave"),
    ("UNI", "uniswap"),
    ("LDO", "lido"),
    ("MKR", "maker"),
    ("CRV", "curve-dex"),
    ("GMX", "gmx"),
    ("SNX", "synthetix"),
    ("COMP", "compound"),
    ("PENDLE", "pendle"),
    ("EIGEN", "eigenlayer"),
    ("ETHFI", "ether.fi"),
    ("ONDO", "ondo-finance"),
    ("JUP", "jupiter"),
    ("RAY", "raydium"),
    ("CAKE", "pancakeswap"),
    ("SUSHI", "sushi"),
    ("BAL", "balancer"),
    ("YFI", "yearn-finance"),
    ("GRT", "the-graph"),
    ("INJ", "injective"),
    ("DYDX", "dydx"),
];

async fn defillama_get_json(url: &str) -> Result<(Value, Option<Value>), ProviderError> {
    let res = safe_get(url, 15_000, 8 * 1024 * 1024, &[("Accept", "application/json")])
        .await
        .map_err(outbound_error)?;
    let rate_limit = rate_limit_from_headers("defillama", &res.headers);
    if res.status == 429 {
        return Err(ProviderError::with_status(
            "defillama rate limited",
            "RATE_LIMITED",
            true,
            429,
        ));
    }
    if res.status >= 400 {
        return Err(ProviderError::with_status(
            format!("defillama HTTP {}", res.status),
            "PROVIDER_UNAVAILABLE",
            res.status >= 500,
            res.status,
        ));
    }
    let data: Value = serde_json::from_str(&res.text)
        .map_err(|_| ProviderError::new("defillama parse failure", "DATA_NOT_AVAILABLE", false))?;
    Ok((data, rate_limit))
}

async fn defillama_resolve_slug(symbol: &str) -> Result<Option<String>, ProviderError> {
    let upper = symbol.to_uppercase();
    if let Some((_, slug)) = PROTOCOL_SLUGS.iter().find(|(sym, _)| *sym == upper) {
        return Ok(Some((*slug).to_string()));
    }
    {
        let guard = protocol_cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(rows) = guard.as_ref() {
            if let Some(row) = rows
                .iter()
                .find(|r| r.symbol.as_deref().map(|s| s.to_uppercase() == upper).unwrap_or(false))
            {
                return Ok(Some(row.slug.clone()));
            }
            if let Some(row) = rows
                .iter()
                .find(|r| r.name.as_deref().map(|s| s.to_uppercase() == upper).unwrap_or(false))
            {
                return Ok(Some(row.slug.clone()));
            }
            return Ok(None);
        }
    }
    let base = env_or("DEFILLAMA_BASE", "https://api.llama.fi");
    let (data, _) = defillama_get_json(&format!("{base}/protocols")).await?;
    let Some(arr) = data.as_array() else {
        return Ok(None);
    };
    let rows: Vec<SlugRow> = arr
        .iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            Some(SlugRow {
                slug: js_string(obj.get("slug")),
                symbol: obj.get("symbol").and_then(Value::as_str).map(str::to_string),
                name: obj.get("name").and_then(Value::as_str).map(str::to_string),
            })
        })
        .collect();
    let result = rows
        .iter()
        .find(|r| r.symbol.as_deref().map(|s| s.to_uppercase() == upper).unwrap_or(false))
        .map(|r| r.slug.clone())
        .or_else(|| {
            rows.iter()
                .find(|r| r.name.as_deref().map(|s| s.to_uppercase() == upper).unwrap_or(false))
                .map(|r| r.slug.clone())
        });
    *protocol_cache().lock().unwrap_or_else(|e| e.into_inner()) = Some(rows);
    Ok(result)
}

fn iso_from_unix(value: Option<&Value>) -> Value {
    let Some(seconds) = to_number(value) else {
        return Value::Null;
    };
    if !seconds.is_finite() || seconds <= 0.0 {
        return Value::Null;
    }
    json!(iso_from_ms((seconds * 1000.0) as i64))
}

async fn defillama_protocol_tvl(req: &MarketRequest) -> Result<Option<Value>, ProviderError> {
    let Some(slug) = defillama_resolve_slug(&req.symbol).await? else {
        return Ok(None);
    };
    let base = env_or("DEFILLAMA_BASE", "https://api.llama.fi");
    let (data, rate_limit) =
        defillama_get_json(&format!("{base}/protocol/{}", uri_component(&slug))).await?;
    let Some(row) = data.as_object() else {
        return Err(ProviderError::new(
            "defillama protocol response is not an object",
            "PROVIDER_UNAVAILABLE",
            true,
        ));
    };
    let empty = Vec::new();
    let series = row.get("tvl").and_then(Value::as_array).unwrap_or(&empty);
    if series.is_empty() {
        return Err(ProviderError::new(
            format!("defillama has no tvl series for {slug}"),
            "DATA_NOT_AVAILABLE",
            false,
        ));
    }
    let latest = &series[series.len() - 1];
    let previous = if series.len() > 1 {
        Some(&series[series.len() - 2])
    } else {
        None
    };
    let tvl_usd = f64_of(latest.get("totalLiquidityUSD"));
    let prev_usd = previous.and_then(|p| f64_of(p.get("totalLiquidityUSD")));
    let change = match (tvl_usd, prev_usd) {
        (Some(t), Some(p)) if p != 0.0 => value_from_f64(((t - p) / p) * 100.0),
        _ => Value::Null,
    };
    let mut chain_tvls = Map::new();
    if let Some(map) = row.get("currentChainTvls").and_then(Value::as_object) {
        for (chain, value) in map {
            if let Some(num) = value.as_f64() {
                if num.is_finite() {
                    chain_tvls.insert(chain.clone(), value.clone());
                }
            }
        }
    }
    let mut out = Map::new();
    out.insert("status".into(), json!("OK"));
    out.insert("provider".into(), json!("defillama"));
    out.insert("symbol".into(), json!(req.symbol));
    out.insert("protocol".into(), json!(slug));
    out.insert("chain".into(), req.chain.clone().map(Value::String).unwrap_or(Value::Null));
    out.insert(
        "tvlUsd".into(),
        tvl_usd.map(value_from_f64).unwrap_or(Value::Null),
    );
    out.insert("change24hPct".into(), change);
    out.insert("chainTvls".into(), Value::Object(chain_tvls));
    if let Some(rl) = rate_limit {
        out.insert("rateLimit".into(), rl);
    }
    out.insert("observationTime".into(), iso_from_unix(latest.get("date")));
    out.insert("observationSource".into(), json!("provider_asof"));
    Ok(Some(Value::Object(out)))
}

async fn defillama_chain_tvl(symbol: &str) -> Result<Option<Value>, ProviderError> {
    let base = env_or("DEFILLAMA_BASE", "https://api.llama.fi");
    let (data, rate_limit) = defillama_get_json(&format!("{base}/v2/chains")).await?;
    let Some(arr) = data.as_array() else {
        return Ok(None);
    };
    let wanted = symbol.to_uppercase();
    let hit = arr.iter().find(|row| {
        row.get("name")
            .map(|v| js_string(Some(v)).to_uppercase() == wanted)
            .unwrap_or(false)
    });
    let Some(hit) = hit else {
        return Ok(None);
    };
    let mut out = Map::new();
    out.insert("status".into(), json!("OK"));
    out.insert("provider".into(), json!("defillama"));
    out.insert("symbol".into(), json!(symbol));
    out.insert(
        "chain".into(),
        json!(hit.get("name").map(|v| js_string(Some(v))).unwrap_or_default()),
    );
    out.insert(
        "tvlUsd".into(),
        f64_of(hit.get("tvl"))
            .map(value_from_f64)
            .unwrap_or(Value::Null),
    );
    if let Some(rl) = rate_limit {
        out.insert("rateLimit".into(), rl);
    }
    out.insert("observationTime".into(), Value::Null);
    out.insert("observationSource".into(), json!("provider_asof"));
    Ok(Some(Value::Object(out)))
}

async fn defillama_fetch_tvl(req: &MarketRequest) -> Result<Value, ProviderError> {
    let chain = req.chain.clone().filter(|c| !c.is_empty());
    if let Some(chain) = &chain {
        if let Some(found) = defillama_chain_tvl(chain).await? {
            return Ok(found);
        }
    }
    if let Some(protocol) = defillama_protocol_tvl(req).await? {
        return Ok(protocol);
    }
    if let Some(found) = defillama_chain_tvl(&req.symbol).await? {
        return Ok(found);
    }
    Err(ProviderError::new(
        format!(
            "defillama has no protocol or chain tvl for {}",
            req.symbol
        ),
        "SYMBOL_NOT_FOUND",
        false,
    ))
}

/* ------------------------------------------------------------ coinglass */

fn coinglass_base() -> String {
    env_or("COINGLASS_BASE", "https://open-api-v4.coinglass.com")
}

async fn coinglass_get_json(
    pool: &SqlitePool,
    path: &str,
) -> Result<(Value, Option<Value>), ProviderError> {
    let key = resolve_provider_key(pool, "COINGLASS_API_KEY").await;
    let Some(key) = key.filter(|k| !k.trim().is_empty()) else {
        return Err(ProviderError::with_status(
            "coinglass requires COINGLASS_API_KEY",
            "AUTHENTICATION_FAILED",
            false,
            401,
        ));
    };
    let res = safe_get(
        &format!("{}{}", coinglass_base(), path),
        15_000,
        8 * 1024 * 1024,
        &[("Accept", "application/json"), ("CG-API-KEY", key.trim())],
    )
    .await
    .map_err(outbound_error)?;
    let rate_limit = rate_limit_from_headers("coinglass", &res.headers);
    if res.status == 429 {
        return Err(ProviderError::with_status(
            "coinglass rate limited",
            "RATE_LIMITED",
            true,
            429,
        ));
    }
    if res.status == 401 || res.status == 403 {
        return Err(ProviderError::with_status(
            "coinglass credential rejected",
            "AUTHENTICATION_FAILED",
            false,
            res.status,
        ));
    }
    if res.status >= 400 {
        return Err(ProviderError::with_status(
            format!("coinglass HTTP {}", res.status),
            "PROVIDER_UNAVAILABLE",
            res.status >= 500,
            res.status,
        ));
    }
    let json: Value = serde_json::from_str(&res.text)
        .map_err(|_| ProviderError::new("coinglass parse failure", "DATA_NOT_AVAILABLE", false))?;
    let code_text = js_string(json.get("code"));
    if code_text != "0" {
        let message = match json.get("msg") {
            Some(Value::Null) | None => "unknown error".to_string(),
            Some(other) => js_string(Some(other)),
        };
        if contains_ci(&message, "rate") || contains_ci(&message, "limit") {
            return Err(ProviderError::with_status(
                "coinglass rate limited",
                "RATE_LIMITED",
                true,
                429,
            ));
        }
        if contains_ci(&message, "key")
            || contains_ci(&message, "auth")
            || contains_ci(&message, "token")
        {
            return Err(ProviderError::with_status(
                format!("coinglass: {message}"),
                "AUTHENTICATION_FAILED",
                false,
                401,
            ));
        }
        return Err(ProviderError::new(
            format!("coinglass: {message}"),
            "DATA_NOT_AVAILABLE",
            false,
        ));
    }
    Ok((
        json.get("data").cloned().unwrap_or(Value::Null),
        rate_limit,
    ))
}

fn coinglass_base_of(symbol: &str) -> String {
    symbol
        .split(['-', '/'])
        .next()
        .unwrap_or("")
        .to_uppercase()
}

fn coinglass_pair_of(symbol: &str) -> String {
    format!("{}USDT", coinglass_base_of(symbol))
}

async fn coinglass_liquidations(
    pool: &SqlitePool,
    req: &MarketRequest,
) -> Result<Value, ProviderError> {
    let exchange = req
        .exchange
        .clone()
        .filter(|e| !e.is_empty())
        .unwrap_or_else(|| "Binance".to_string());
    let coin = coinglass_base_of(&req.symbol);
    let (data, rate_limit) = coinglass_get_json(
        pool,
        &format!(
            "/api/futures/liquidation/coin-list?exchange={}",
            uri_component(&exchange)
        ),
    )
    .await?;
    let Some(arr) = data.as_array() else {
        return Err(ProviderError::new(
            "coinglass liquidation shape unexpected",
            "DATA_NOT_AVAILABLE",
            false,
        ));
    };
    let row = arr.iter().find_map(|entry| {
        let obj = entry.as_object()?;
        let sym = obj
            .get("symbol")
            .map(|v| js_string(Some(v)).to_uppercase())
            .unwrap_or_default();
        (sym == coin).then_some(obj)
    });
    let Some(row) = row else {
        return Err(ProviderError::new(
            format!("coinglass has no liquidation data for {coin} on {exchange}"),
            "SYMBOL_NOT_FOUND",
            false,
        ));
    };
    let mut windows = Map::new();
    let mut window_24_total = Value::Null;
    let mut window_24_long = Value::Null;
    let mut window_24_short = Value::Null;
    for window in ["1h", "4h", "12h", "24h"] {
        let total = num_value(row.get(&format!("liquidation_usd_{window}")));
        let long = num_value(row.get(&format!("long_liquidation_usd_{window}")));
        let short = num_value(row.get(&format!("short_liquidation_usd_{window}")));
        let mut entry = Map::new();
        entry.insert("totalUsd".into(), total.clone());
        entry.insert("longUsd".into(), long.clone());
        entry.insert("shortUsd".into(), short.clone());
        windows.insert(window.to_string(), Value::Object(entry));
        if window == "24h" {
            window_24_total = total;
            window_24_long = long;
            window_24_short = short;
        }
    }
    let mut out = Map::new();
    out.insert("status".into(), json!("OK"));
    out.insert("provider".into(), json!("coinglass"));
    out.insert("symbol".into(), json!(coin));
    out.insert("exchange".into(), json!(exchange));
    out.insert("window".into(), json!("24h"));
    out.insert("totalUsd".into(), window_24_total);
    out.insert("longUsd".into(), window_24_long);
    out.insert("shortUsd".into(), window_24_short);
    out.insert("windows".into(), Value::Object(windows));
    if let Some(rl) = rate_limit {
        out.insert("rateLimit".into(), rl);
    }
    out.insert("observationTime".into(), json!(iso_from_ms(now_ms())));
    out.insert("observationSource".into(), json!("retrieval_clock"));
    Ok(Value::Object(out))
}

fn iso_from_ms_or_null(value: Option<&Value>) -> Value {
    let Some(ms) = to_number(value).filter(|v| v.is_finite() && *v > 0.0) else {
        return Value::Null;
    };
    json!(iso_from_ms(ms as i64))
}

async fn coinglass_long_short(
    pool: &SqlitePool,
    req: &MarketRequest,
) -> Result<Value, ProviderError> {
    let exchange = req
        .exchange
        .clone()
        .filter(|e| !e.is_empty())
        .unwrap_or_else(|| "Binance".to_string());
    let pair = coinglass_pair_of(&req.symbol);
    let interval = req
        .interval
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "1h".to_string());
    let limit = req
        .limit
        .unwrap_or(48.0)
        .max(1.0)
        .min(1000.0);
    let (data, rate_limit) = coinglass_get_json(
        pool,
        &format!(
            "/api/futures/global-long-short-account-ratio/history?exchange={}&symbol={}&interval={}&limit={}",
            uri_component(&exchange),
            uri_component(&pair),
            uri_component(&interval),
            uri_component(&js_number_string(limit))
        ),
    )
    .await?;
    let Some(arr) = data.as_array().filter(|a| !a.is_empty()) else {
        return Err(ProviderError::new(
            format!("coinglass has no long/short data for {pair} on {exchange}"),
            "SYMBOL_NOT_FOUND",
            false,
        ));
    };
    let series: Vec<Value> = arr
        .iter()
        .map(|row| {
            json!({
                "timestamp": iso_from_ms_or_null(row.get("time")),
                "longPercent": num_value(row.get("global_account_long_percent")),
                "shortPercent": num_value(row.get("global_account_short_percent")),
                "ratio": num_value(row.get("global_account_long_short_ratio")),
            })
        })
        .collect();
    let latest = series.last().cloned().unwrap_or(Value::Null);
    let mut out = Map::new();
    out.insert("status".into(), json!("OK"));
    out.insert("provider".into(), json!("coinglass"));
    out.insert("symbol".into(), json!(pair));
    out.insert("exchange".into(), json!(exchange));
    out.insert("interval".into(), json!(interval));
    out.insert(
        "longPercent".into(),
        latest.get("longPercent").cloned().unwrap_or(Value::Null),
    );
    out.insert(
        "shortPercent".into(),
        latest.get("shortPercent").cloned().unwrap_or(Value::Null),
    );
    out.insert(
        "longShortRatio".into(),
        latest.get("ratio").cloned().unwrap_or(Value::Null),
    );
    out.insert("series".into(), Value::Array(series));
    if let Some(rl) = rate_limit {
        out.insert("rateLimit".into(), rl);
    }
    out.insert(
        "observationTime".into(),
        latest.get("timestamp").cloned().unwrap_or(Value::Null),
    );
    out.insert("observationSource".into(), json!("provider_asof"));
    Ok(Value::Object(out))
}

/* ------------------------------------------------------------ solscan */

fn solscan_base() -> String {
    env_or("SOLSCAN_BASE", "https://pro-api.solscan.io/v2.0")
}

fn is_base58_address(address: &str) -> bool {
    let len = address.len();
    (32..=44).contains(&len)
        && address
            .bytes()
            .all(|b| matches!(b, b'1'..=b'9' | b'A'..=b'H' | b'J'..=b'N' | b'P'..=b'Z' | b'a'..=b'k' | b'm'..=b'z'))
}

async fn solscan_onchain(pool: &SqlitePool, req: &MarketRequest) -> Result<Value, ProviderError> {
    let key = resolve_provider_key(pool, "SOLSCAN_API_KEY").await;
    let Some(key) = key.filter(|k| !k.trim().is_empty()) else {
        return Err(ProviderError::with_status(
            "solscan requires SOLSCAN_API_KEY",
            "AUTHENTICATION_FAILED",
            false,
            401,
        ));
    };
    let raw_address = req
        .address
        .clone()
        .filter(|a| !a.is_empty())
        .unwrap_or_else(|| req.symbol.clone());
    let address = raw_address.trim();
    if !is_base58_address(address) {
        return Err(ProviderError::new(
            format!(
                "not a Solana base58 address: {}",
                if address.is_empty() { "(empty)" } else { address }
            ),
            "SYMBOL_NOT_FOUND",
            false,
        ));
    }
    let res = safe_get(
        &format!(
            "{}/account/detail?address={}",
            solscan_base(),
            uri_component(address)
        ),
        12_000,
        2 * 1024 * 1024,
        &[("Accept", "application/json"), ("token", key.trim())],
    )
    .await
    .map_err(outbound_error)?;
    let rate_limit = rate_limit_from_headers("solscan", &res.headers);
    if res.status == 429 {
        return Err(ProviderError::with_status(
            "solscan rate limited",
            "RATE_LIMITED",
            true,
            429,
        ));
    }
    if res.status == 401 || res.status == 403 {
        return Err(ProviderError::with_status(
            "solscan credential rejected",
            "AUTHENTICATION_FAILED",
            false,
            res.status,
        ));
    }
    if res.status >= 400 {
        return Err(ProviderError::with_status(
            format!("solscan HTTP {}", res.status),
            "PROVIDER_UNAVAILABLE",
            res.status >= 500,
            res.status,
        ));
    }
    let json: Value = serde_json::from_str(&res.text)
        .map_err(|_| ProviderError::new("solscan parse failure", "DATA_NOT_AVAILABLE", false))?;
    let success = json.get("success").and_then(Value::as_bool).unwrap_or(false);
    let data = json.get("data").and_then(Value::as_object);
    if !success || data.is_none() {
        let errors = json.get("errors");
        let code = errors.and_then(|e| e.get("code")).and_then(Value::as_f64);
        let raw_message = errors
            .and_then(|e| e.get("message"))
            .cloned()
            .unwrap_or_else(|| json!("no data"));
        let message = js_string(Some(&raw_message));
        if code == Some(429.0) || contains_ci(&message, "rate") {
            return Err(ProviderError::with_status(
                "solscan rate limited",
                "RATE_LIMITED",
                true,
                429,
            ));
        }
        if code == Some(401.0)
            || contains_ci(&message, "token")
            || contains_ci(&message, "auth")
        {
            return Err(ProviderError::with_status(
                format!("solscan: {message}"),
                "AUTHENTICATION_FAILED",
                false,
                401,
            ));
        }
        return Err(ProviderError::new(
            format!("solscan: {message}"),
            "DATA_NOT_AVAILABLE",
            false,
        ));
    }
    let data = data.unwrap();
    let lamports = f64_of(data.get("lamports"));
    let native_balance = lamports
        .map(|l| value_from_f64(l / 1_000_000_000.0))
        .unwrap_or(Value::Null);
    let mut out = Map::new();
    out.insert("status".into(), json!("OK"));
    out.insert("provider".into(), json!("solscan"));
    out.insert("symbol".into(), json!(address));
    out.insert("address".into(), json!(address));
    out.insert("chain".into(), json!("solana"));
    out.insert("nativeBalance".into(), native_balance);
    out.insert("txCount".into(), Value::Null);
    out.insert("latestBlock".into(), Value::Null);
    out.insert(
        "accountType".into(),
        data.get("type")
            .and_then(Value::as_str)
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    out.insert(
        "executable".into(),
        data.get("executable")
            .and_then(Value::as_bool)
            .map(|b| json!(b))
            .unwrap_or(Value::Null),
    );
    out.insert(
        "ownerProgram".into(),
        data.get("owner_program")
            .and_then(Value::as_str)
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    if let Some(rl) = rate_limit {
        out.insert("rateLimit".into(), rl);
    }
    out.insert("observationTime".into(), json!(iso_from_ms(now_ms())));
    out.insert("observationSource".into(), json!("retrieval_clock"));
    Ok(Value::Object(out))
}

/* ------------------------------------------------------------ etherscan */

fn etherscan_base() -> String {
    env_or("ETHERSCAN_BASE", "https://api.etherscan.io/v2/api")
}

fn etherscan_chain_id(chain: &str) -> Option<i64> {
    match chain {
        "ethereum" | "eth" | "mainnet" => Some(1),
        "arbitrum" => Some(42161),
        "optimism" => Some(10),
        "polygon" => Some(137),
        "base" => Some(8453),
        "bsc" => Some(56),
        "avalanche" => Some(43114),
        _ => None,
    }
}

fn is_evm_address(address: &str) -> bool {
    let bytes = address.as_bytes();
    bytes.len() == 42
        && bytes[0] == b'0'
        && bytes[1] == b'x'
        && bytes[2..].iter().all(|b| b.is_ascii_hexdigit())
}

async fn etherscan_get_json(url: &str) -> Result<(Map<String, Value>, Option<Value>), ProviderError> {
    let res = safe_get(url, 15_000, 2 * 1024 * 1024, &[("Accept", "application/json")])
        .await
        .map_err(outbound_error)?;
    let rate_limit = rate_limit_from_headers("etherscan", &res.headers);
    if res.status == 429 {
        return Err(ProviderError::with_status(
            "etherscan rate limited",
            "RATE_LIMITED",
            true,
            429,
        ));
    }
    if res.status >= 400 {
        return Err(ProviderError::with_status(
            format!("etherscan HTTP {}", res.status),
            "PROVIDER_UNAVAILABLE",
            res.status >= 500,
            res.status,
        ));
    }
    let json: Value = serde_json::from_str(&res.text)
        .map_err(|_| ProviderError::new("etherscan parse failure", "DATA_NOT_AVAILABLE", false))?;
    let obj = json
        .as_object()
        .cloned()
        .ok_or_else(|| ProviderError::new("etherscan parse failure", "DATA_NOT_AVAILABLE", false))?;
    if obj.get("status").map(|v| js_string(Some(v))) == Some("0".to_string()) {
        let message = match obj.get("message") {
            Some(Value::Null) | None => "".to_string(),
            Some(v) => js_string(Some(v)),
        };
        let result = match obj.get("result") {
            Some(Value::Null) | None => "".to_string(),
            Some(v) => js_string(Some(v)),
        };
        if contains_ci(&message, "rate limit") || contains_ci(&result, "rate limit") {
            return Err(ProviderError::with_status(
                "etherscan rate limited",
                "RATE_LIMITED",
                true,
                429,
            ));
        }
        if contains_ci(&result, "invalid api key")
            || contains_ci(&result, "missing api key")
        {
            return Err(ProviderError::with_status(
                "etherscan credential missing or invalid",
                "AUTHENTICATION_FAILED",
                false,
                401,
            ));
        }
        let detail = if !result.is_empty() {
            result
        } else if !message.is_empty() {
            message
        } else {
            "no data".to_string()
        };
        return Err(ProviderError::new(
            format!("etherscan: {detail}"),
            "DATA_NOT_AVAILABLE",
            false,
        ));
    }
    Ok((obj, rate_limit))
}

fn wei_to_native(value: Option<&Value>) -> Result<Value, ProviderError> {
    let text = match value {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => js_string(Some(&Value::Number(n.clone()))),
        _ => String::new(),
    };
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(Value::Null);
    }
    // BigInt(text) / BigInt(10**12), then Number(...) / 1e6.
    let digits = text.trim_start_matches('0');
    let (whole, _frac) = if digits.len() > 12 {
        (&digits[..digits.len() - 12], &digits[digits.len() - 12..])
    } else {
        ("0", digits)
    };
    let whole_num: f64 = whole
        .parse()
        .map_err(|_| ProviderError::new("etherscan balance parse failure", "DATA_NOT_AVAILABLE", false))?;
    Ok(value_from_f64(whole_num / 1_000_000.0))
}

fn hex_to_int(value: Option<&Value>) -> Value {
    let Some(Value::String(text)) = value else {
        return Value::Null;
    };
    let Some(hex) = text.strip_prefix("0x").or_else(|| text.strip_prefix("0X")) else {
        return Value::Null;
    };
    if hex.is_empty() || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Value::Null;
    }
    match u128::from_str_radix(hex, 16) {
        Ok(n) => {
            let f = n as f64;
            value_from_f64(f)
        }
        Err(_) => Value::Null,
    }
}

async fn etherscan_onchain(pool: &SqlitePool, req: &MarketRequest) -> Result<Value, ProviderError> {
    let key = resolve_provider_key(pool, "ETHERSCAN_API_KEY").await;
    let Some(key) = key.filter(|k| !k.trim().is_empty()) else {
        return Err(ProviderError::with_status(
            "etherscan requires ETHERSCAN_API_KEY",
            "AUTHENTICATION_FAILED",
            false,
            401,
        ));
    };
    let raw_address = req
        .address
        .clone()
        .filter(|a| !a.is_empty())
        .unwrap_or_else(|| req.symbol.clone());
    let address = raw_address.trim();
    if !is_evm_address(address) {
        return Err(ProviderError::new(
            format!(
                "not an EVM address: {}",
                if address.is_empty() { "(empty)" } else { address }
            ),
            "SYMBOL_NOT_FOUND",
            false,
        ));
    }
    let chain = req
        .chain
        .clone()
        .filter(|c| !c.is_empty())
        .unwrap_or_else(|| "ethereum".to_string())
        .to_lowercase();
    let Some(chain_id) = etherscan_chain_id(&chain) else {
        return Err(ProviderError::new(
            format!("unsupported etherscan chain: {chain}"),
            "UNSUPPORTED_CAPABILITY",
            false,
        ));
    };
    let api_key = key.trim();
    let base = etherscan_base();
    let enc_key = uri_component(api_key);
    let balance_url = format!(
        "{base}?chainid={chain_id}&module=account&action=balance&address={address}&tag=latest&apikey={enc_key}"
    );
    let tx_url = format!(
        "{base}?chainid={chain_id}&module=proxy&action=eth_getTransactionCount&address={address}&tag=latest&apikey={enc_key}"
    );
    let block_url = format!(
        "{base}?chainid={chain_id}&module=proxy&action=eth_blockNumber&apikey={enc_key}"
    );
    let (balance, rate_limit) = etherscan_get_json(&balance_url).await?;
    let (tx_res, block_res) = tokio::join!(
        async { etherscan_get_json(&tx_url).await.ok() },
        async { etherscan_get_json(&block_url).await.ok() }
    );
    let native_balance = wei_to_native(balance.get("result"))?;
    let tx_count = tx_res
        .as_ref()
        .map(|(data, _)| hex_to_int(data.get("result")))
        .unwrap_or(Value::Null);
    let latest_block = block_res
        .as_ref()
        .map(|(data, _)| hex_to_int(data.get("result")))
        .unwrap_or(Value::Null);
    let mut out = Map::new();
    out.insert("status".into(), json!("OK"));
    out.insert("provider".into(), json!("etherscan"));
    out.insert("symbol".into(), json!(address));
    out.insert("address".into(), json!(address));
    out.insert("chain".into(), json!(chain));
    out.insert("nativeBalance".into(), native_balance);
    out.insert("txCount".into(), tx_count);
    out.insert("latestBlock".into(), latest_block);
    if let Some(rl) = rate_limit {
        out.insert("rateLimit".into(), rl);
    }
    out.insert("observationTime".into(), json!(iso_from_ms(now_ms())));
    out.insert("observationSource".into(), json!("retrieval_clock"));
    Ok(Value::Object(out))
}

/* ------------------------------------------------------------ dispatcher */

/// Mirrors `fetchMarketData` for the capabilities exposed by the route.
async fn fetch_market_data(pool: &SqlitePool, req: &MarketRequest) -> Value {
    let candidate_ids: Vec<&'static str> = match req.capability.as_str() {
        "tvl" => vec!["defillama"],
        "liquidations" | "long_short" => vec!["coinglass"],
        "onchain" => vec!["etherscan", "solscan"],
        _ => Vec::new(),
    };
    if candidate_ids.is_empty() {
        return json!({
            "status": "UNAVAILABLE",
            "failureClass": "not_covered",
            "error": format!("no adapter serves capability '{}'", req.capability),
        });
    }
    if req.symbol.is_empty() {
        return json!({
            "status": "UNAVAILABLE",
            "failureClass": "invalid_request",
            "error": "symbol is required",
        });
    }
    let mut last_error: Option<ProviderError> = None;
    for id in &candidate_ids {
        let result = match *id {
            "defillama" => defillama_fetch_tvl(req).await,
            "coinglass" => match req.capability.as_str() {
                "liquidations" => coinglass_liquidations(pool, req).await,
                "long_short" => coinglass_long_short(pool, req).await,
                _ => Err(ProviderError::new(
                    format!("coinglass does not serve {}", req.capability),
                    "UNSUPPORTED_CAPABILITY",
                    false,
                )),
            },
            "etherscan" => etherscan_onchain(pool, req).await,
            "solscan" => solscan_onchain(pool, req).await,
            _ => continue,
        };
        match result {
            Ok(mut payload) => {
                if let Some(obj) = payload.as_object_mut() {
                    if obj.get("status").and_then(Value::as_str) == Some("OK") {
                        obj.insert("provider".into(), json!(id));
                        obj.insert(
                            "healthContext".into(),
                            json!({
                                "source": id,
                                "market": req.market.clone().unwrap_or_else(|| "*".to_string()),
                                "assetClass": req.asset_type.clone().unwrap_or_else(|| "*".to_string()),
                            }),
                        );
                        return payload;
                    }
                }
            }
            Err(err) => {
                last_error = Some(err);
            }
        }
    }
    let error_message = last_error
        .as_ref()
        .map(|e| e.message.clone())
        .unwrap_or_else(|| format!("no provider returned data for {}", req.symbol));
    let failure_class = match last_error.as_ref().map(|e| e.code) {
        Some("SYMBOL_NOT_FOUND") => "not_found",
        Some("RATE_LIMITED") => "rate_limited",
        _ => "no_data",
    };
    let mut out = Map::new();
    out.insert("status".into(), json!("UNAVAILABLE"));
    out.insert("provider".into(), json!(candidate_ids[0]));
    out.insert("error".into(), json!(error_message));
    out.insert("failureClass".into(), json!(failure_class));
    if let Some(err) = last_error {
        let mut diag = Map::new();
        diag.insert("category".into(), json!(err.code));
        if let Some(status) = err.http_status {
            diag.insert("httpStatus".into(), json!(status));
        }
        diag.insert("retryable".into(), json!(err.retryable));
        diag.insert("detail".into(), json!(err.message));
        out.insert("diagnostics".into(), json!([Value::Object(diag)]));
    }
    Value::Object(out)
}

/* ------------------------------------------------------------ cache + route */

fn alt_cache() -> &'static Mutex<HashMap<String, (i64, Value)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn with_cache_header(mut resp: Response, value: &str) -> Response {
    if let Ok(header_value) = HeaderValue::from_str(value) {
        resp.headers_mut()
            .insert(HeaderName::from_static("x-cache"), header_value);
    }
    resp
}

fn invalid_request(error: String) -> Response {
    (
        axum::http::StatusCode::BAD_REQUEST,
        Json(json!({
            "status": "UNAVAILABLE",
            "failureClass": "invalid_request",
            "error": error,
        })),
    )
        .into_response()
}

async fn get_alt_data(
    State(state): State<AltDataState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let capability = str_param(query.get("capability"))
        .map(|c| c.to_lowercase())
        .unwrap_or_default();
    if !CAPABILITIES.contains(&capability.as_str()) {
        let label = if capability.is_empty() {
            "(none)".to_string()
        } else {
            capability
        };
        return invalid_request(format!("unsupported capability: {label}"));
    }
    let symbol = str_param(query.get("symbol"));
    let address = str_param(query.get("address"));
    if symbol.is_none() && address.is_none() {
        return invalid_request("symbol or address is required".to_string());
    }
    let request_symbol = if capability == "onchain" {
        address
            .clone()
            .or_else(|| symbol.clone())
            .unwrap_or_default()
    } else {
        symbol
            .clone()
            .or_else(|| address.clone())
            .unwrap_or_default()
            .to_uppercase()
    };
    let chain = str_param(query.get("chain"));
    let exchange = str_param(query.get("exchange"));
    let interval = str_param(query.get("interval"));
    let window = str_param(query.get("window"));
    let limit = query
        .get("limit")
        .map(|raw| to_number(Some(&Value::String(raw.clone()))))
        .flatten()
        .filter(|n| n.is_finite() && *n > 0.0)
        .map(|n| n.min(1000.0));

    let request = MarketRequest {
        capability: capability.clone(),
        symbol: request_symbol.clone(),
        asset_type: Some("crypto".to_string()),
        market: Some("CRYPTO".to_string()),
        exchange: exchange.clone(),
        interval: interval.clone(),
        limit,
        address: address.clone(),
        chain: chain.clone(),
    };

    // Cache key mirrors the route's JSON.stringify(params) (sorted keys here).
    let mut key_obj = Map::new();
    key_obj.insert("capability".into(), json!(capability));
    key_obj.insert("symbol".into(), json!(request_symbol));
    key_obj.insert("assetType".into(), json!("crypto"));
    key_obj.insert("market".into(), json!("CRYPTO"));
    if let Some(v) = &address {
        key_obj.insert("address".into(), json!(v));
    }
    if let Some(v) = &chain {
        key_obj.insert("chain".into(), json!(v));
    }
    if let Some(v) = &exchange {
        key_obj.insert("exchange".into(), json!(v));
    }
    if let Some(v) = &interval {
        key_obj.insert("interval".into(), json!(v));
    }
    if let Some(v) = &window {
        key_obj.insert("window".into(), json!(v));
    }
    if let Some(v) = limit {
        key_obj.insert("limit".into(), value_from_f64(v));
    }
    let key = Value::Object(key_obj).to_string();

    if let Some((at, body)) = alt_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    {
        if now_ms() - at < TTL_MS {
            return with_cache_header(Json(body).into_response(), "hit");
        }
    }

    let result = fetch_market_data(state.db.pool(), &request).await;
    {
        let mut guard = alt_cache().lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= 64 && !guard.contains_key(&key) {
            guard.clear();
        }
        guard.insert(key, (now_ms(), result.clone()));
    }
    with_cache_header(Json(result).into_response(), "miss")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::safe_http::is_blocked_ip;

    #[test]
    fn numeric_and_js_string_helpers_match_adapter_contracts() {
        assert_eq!(num_value(Some(&json!(12.5))), json!(12.5));
        assert_eq!(num_value(Some(&json!("7"))), json!(7));
        assert_eq!(num_value(Some(&json!("bad"))), Value::Null);
        assert_eq!(num_value(Some(&json!(""))), Value::Null);
        assert_eq!(num_value(Some(&json!(true))), Value::Null);
        assert_eq!(js_string(Some(&json!(0))), "0");
        assert_eq!(js_string(Some(&json!("msg"))), "msg");
        assert_eq!(js_string(Some(&Value::Null)), "null");
        assert_eq!(js_string(None), "undefined");
        assert_eq!(js_number_string(48.0), "48");
        assert_eq!(value_from_f64(0.0), json!(0));
        assert_eq!(value_from_f64(2.5), json!(2.5));
        assert_eq!(uri_component("A/B C"), "A%2FB%20C");
    }

    #[test]
    fn validates_onchain_addresses_and_chain_ids() {
        assert!(is_evm_address("0x1234567890abcdef1234567890ABCDEF12345678"));
        assert!(!is_evm_address("0x1234"));
        assert!(!is_evm_address("1234567890abcdef1234567890ABCDEF12345678"));
        assert!(is_base58_address("So11111111111111111111111111111111111111112"));
        assert!(!is_base58_address("0x1234567890abcdef1234567890ABCDEF12345678"));
        assert!(!is_base58_address("short"));
        assert_eq!(etherscan_chain_id("ethereum"), Some(1));
        assert_eq!(etherscan_chain_id("arbitrum"), Some(42161));
        assert_eq!(etherscan_chain_id("nope"), None);
    }

    #[test]
    fn converts_wei_and_hex_like_etherscan() {
        assert_eq!(
            wei_to_native(Some(&json!("1500000000000000000"))).unwrap(),
            json!(1.5)
        );
        assert_eq!(
            wei_to_native(Some(&json!("1000000000000"))).unwrap(),
            value_from_f64(1e-6)
        );
        assert_eq!(
            wei_to_native(Some(&json!("999999999999"))).unwrap(),
            json!(0)
        );
        assert_eq!(wei_to_native(Some(&json!("not-a-number"))).unwrap(), Value::Null);
        assert_eq!(hex_to_int(Some(&json!("0x10"))), json!(16));
        assert_eq!(hex_to_int(Some(&json!("0x"))), Value::Null);
        assert_eq!(hex_to_int(Some(&json!("10"))), Value::Null);
    }

    #[test]
    fn parses_rate_limit_headers_and_blocks_private_addresses() {
        let mut headers = HashMap::new();
        headers.insert("x-ratelimit-limit".to_string(), "100".to_string());
        headers.insert("x-ratelimit-remaining".to_string(), "60".to_string());
        headers.insert("retry-after".to_string(), "5".to_string());
        let rl = rate_limit_from_headers("etherscan", &headers).unwrap();
        assert_eq!(rl["limit"], json!(100));
        assert_eq!(rl["remaining"], json!(60));
        assert_eq!(rl["used"], json!(40));
        assert_eq!(rl["retryAfterS"], json!(5));
        assert!(rate_limit_from_headers("etherscan", &HashMap::new()).is_none());

        assert!(is_blocked_ip("127.0.0.1".parse().unwrap()));
        assert!(is_blocked_ip("10.1.2.3".parse().unwrap()));
        assert!(is_blocked_ip("169.254.169.254".parse().unwrap()));
        assert!(is_blocked_ip("::1".parse().unwrap()));
        assert!(is_blocked_ip("fd00::1".parse().unwrap()));
        assert!(!is_blocked_ip("8.8.8.8".parse().unwrap()));
        assert!(!is_blocked_ip("2606:4700:4700::1111".parse().unwrap()));

        assert_eq!(
            iso_from_ms_or_null(Some(&json!(1000))),
            json!("1970-01-01T00:00:01.000Z")
        );
        assert_eq!(iso_from_ms_or_null(Some(&json!(0))), Value::Null);
        assert_eq!(iso_from_ms_or_null(Some(&json!("bad"))), Value::Null);
    }

    #[tokio::test]
    async fn route_rejects_invalid_capability_and_missing_symbol() {
        use axum::http::StatusCode;
        let path = std::env::temp_dir().join(format!(
            "be-altdata-route-test-{}-{}.db",
            std::process::id(),
            now_ms()
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        let state = AltDataState { db: db.clone() };

        let resp = get_alt_data(State(state.clone()), Query(HashMap::new())).await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["status"], "UNAVAILABLE");
        assert_eq!(json["failureClass"], "invalid_request");
        assert_eq!(json["error"], "unsupported capability: (none)");

        let mut q = HashMap::new();
        q.insert("capability".to_string(), "tvl".to_string());
        let resp = get_alt_data(State(state), Query(q)).await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["error"], "symbol or address is required");

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
