//! Native economics routes:
//! - `GET /api/economics` (macro series registry, normalization, SWR cache, JDDS vault)
//! - `GET /api/economics/snapshot` (central-bank rates + macro prints with last-known-good cache)
//!
//! Mirrors `src/app/api/economics/route.ts`, `src/app/api/economics/snapshot/route.ts`,
//! `src/lib/economics/{sources,fetch,snapshot,state-cache}.ts`.
//! Source/spec catalogs are generated from the TypeScript modules into
//! `econ_sources.json` and `econ_snapshot_specs.json`.
//! (Web-enrichment fallback for snapshot gaps is not yet ported with web search.)

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use futures_util::future::join_all;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqlitePool};

use crate::journal_trades::{iso_from_ms, new_id, now_ms, parse_ms};
use crate::news_feed::is_data_source_enabled;
use crate::provider_vault::resolve_provider_key;
use crate::safe_http::safe_get;

const ECON_SOURCES_JSON: &str = include_str!("econ_sources.json");
const SNAPSHOT_SPECS_JSON: &str = include_str!("econ_snapshot_specs.json");
const CACHE_TTL_MS: i64 = 10 * 60 * 1000;
const SNAPSHOT_TTL_MS: i64 = 10 * 60 * 1000;
const FRED_OVERRIDES_KEY: &str = "econ:fred-series-overrides";

#[derive(Clone)]
struct EconomicsState {
    db: JddsDb,
}

pub fn build_economics_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/economics", get(get_economics))
        .route("/api/economics/snapshot", get(get_snapshot))
        .with_state(EconomicsState { db })
}

/* ------------------------------------------------------------ catalogs */

fn sources_catalog() -> &'static Vec<Value> {
    static CATALOG: OnceLock<Vec<Value>> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str::<Value>(ECON_SOURCES_JSON)
            .ok()
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default()
    })
}

fn find_source(id: &str) -> Option<&'static Value> {
    sources_catalog()
        .iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(id))
}

fn snapshot_specs() -> &'static Value {
    static SPECS: OnceLock<Value> = OnceLock::new();
    SPECS.get_or_init(|| {
        serde_json::from_str::<Value>(SNAPSHOT_SPECS_JSON).unwrap_or_else(|_| json!({}))
    })
}

/* ------------------------------------------------------------ errors */

enum EconError {
    Disabled(String),
    KeyRequired(String),
    Other(String),
}

/* ------------------------------------------------------------ fetch helpers */

fn host_of(url: &str) -> String {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_default()
}

async fn get_json(url: &str, timeout_ms: u64, max_bytes: usize) -> Result<Value, EconError> {
    let res = safe_get(
        url,
        timeout_ms,
        max_bytes,
        &[("Accept", "application/json")],
    )
    .await
    .map_err(EconError::Other)?;
    if !(200..300).contains(&res.status) {
        return Err(EconError::Other(format!(
            "HTTP {} from {}",
            res.status,
            host_of(url)
        )));
    }
    serde_json::from_str::<Value>(&res.text).map_err(|e| EconError::Other(e.to_string()))
}

async fn get_text(url: &str, timeout_ms: u64, max_bytes: usize) -> Result<String, EconError> {
    let res = safe_get(url, timeout_ms, max_bytes, &[])
        .await
        .map_err(EconError::Other)?;
    if !(200..300).contains(&res.status) {
        return Err(EconError::Other(format!(
            "HTTP {} from {}",
            res.status,
            host_of(url)
        )));
    }
    Ok(res.text)
}

fn is_html_payload(body: &str) -> bool {
    let head: String = body
        .trim_start()
        .chars()
        .take(200)
        .collect::<String>()
        .to_lowercase();
    head.starts_with("<!doctype")
        || head.starts_with("<html")
        || head.starts_with("<?xml")
        || head.starts_with("<head")
        || head.starts_with("<body")
        || head.contains("<link rel=")
}

fn csv_lines(text: &str) -> Vec<String> {
    text.trim()
        .split('\n')
        .map(|l| l.trim_end_matches('\r').to_string())
        .collect()
}

fn fred_csv_rows(text: &str) -> Value {
    let lines = csv_lines(text);
    let mut out = Vec::new();
    for line in lines.iter().skip(1) {
        let mut parts = line.splitn(2, ',');
        let date = parts.next().unwrap_or("").trim();
        let value = parts.next().unwrap_or("").trim();
        out.push(json!({ "date": date, "value": value }));
    }
    Value::Array(out)
}

fn param_or<'a>(
    params: &'a HashMap<String, String>,
    defaults: Option<&'a Value>,
    key: &str,
    fallback: &'a str,
) -> String {
    if let Some(v) = params.get(key) {
        if !v.is_empty() {
            return v.clone();
        }
    }
    if let Some(v) = defaults
        .and_then(|d| d.get(key))
        .and_then(Value::as_str)
    {
        if !v.is_empty() {
            return v.to_string();
        }
    }
    fallback.to_string()
}

async fn fetch_source(
    pool: &SqlitePool,
    source: &Value,
    params: &HashMap<String, String>,
) -> Result<Value, EconError> {
    let kind = source.get("kind").and_then(Value::as_str).unwrap_or("");
    let defaults = source.get("defaults");
    let fixed_series = source
        .get("fixedSeries")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    match kind {
        "worldbank" => {
            let country = param_or(params, defaults, "country", "US");
            let indicator = param_or(params, defaults, "indicator", "NY.GDP.MKTP.CD");
            let url = format!(
                "https://api.worldbank.org/v2/country/{country}/indicator/{indicator}?format=json&per_page=20000"
            );
            get_json(&url, 20_000, 20 * 1024 * 1024).await
        }
        "imf" => {
            let dataset = param_or(params, defaults, "dataset", "PCPIPC_WT");
            let country = param_or(params, defaults, "country", "US");
            let url = format!(
                "https://www.imf.org/external/datamapper/api/v1/{dataset}/{country}"
            );
            get_json(&url, 20_000, 20 * 1024 * 1024).await
        }
        "fred_api" => {
            let key_env = source.get("keyEnv").and_then(Value::as_str).unwrap_or("");
            let key = resolve_provider_key(pool, key_env)
                .await
                .ok_or_else(|| EconError::KeyRequired(key_env.to_string()))?;
            let series = param_or(params, defaults, "seriesId", "CPIAUCSL");
            let url = format!(
                "https://api.stlouisfed.org/fred/series/observations?series_id={series}&api_key={key}&file_type=json&observation_start=1990-01-01"
            );
            get_json(&url, 20_000, 20 * 1024 * 1024).await
        }
        "fred_csv" => {
            let series = fixed_series
                .map(str::to_string)
                .or_else(|| params.get("series").cloned())
                .or_else(|| params.get("seriesId").cloned())
                .or_else(|| {
                    defaults
                        .and_then(|d| d.get("series"))
                        .or_else(|| defaults.and_then(|d| d.get("seriesId")))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .unwrap_or_else(|| "GDP".to_string());
            let url = format!("https://fred.stlouisfed.org/graph/fredgraph.csv?id={series}");
            let text = get_text(&url, 20_000, 20 * 1024 * 1024).await?;
            if is_html_payload(&text) {
                return Err(EconError::Other(format!(
                    "FRED is serving a web page instead of CSV ({series}) - the series is unavailable right now, not a value"
                )));
            }
            Ok(fred_csv_rows(&text))
        }
        "oecd" => {
            let dataset = param_or(params, defaults, "dataset", "QNA");
            let country = param_or(params, defaults, "country", "USA");
            let url = format!(
                "https://sdmx.oecd.org/public/rest/data/OECD.SDD.STES,DSD_STES@DF_{dataset},1.0/{country}.A.....?startPeriod=2000&format=csvfilewithlabels"
            );
            let text = get_text(&url, 25_000, 20 * 1024 * 1024).await?;
            let lines = csv_lines(&text);
            let header: Vec<String> = lines
                .first()
                .map(|h| h.split(',').map(|c| c.trim().to_string()).collect())
                .unwrap_or_default();
            let mut rows: Vec<Value> = Vec::new();
            for line in lines.iter().skip(1) {
                let cells: Vec<&str> = line.split(',').collect();
                let mut row = Map::new();
                for (i, h) in header.iter().enumerate() {
                    if h.is_empty() {
                        continue;
                    }
                    row.insert(
                        h.clone(),
                        json!(cells.get(i).map(|c| c.trim()).unwrap_or("")),
                    );
                }
                rows.push(Value::Object(row));
            }
            if rows.len() > 5000 {
                rows = rows.split_off(rows.len() - 5000);
            }
            Ok(Value::Array(rows))
        }
        "ecb" => {
            let series = param_or(params, defaults, "series", "EXR.D.USD.EUR.SP00.A");
            let url = format!(
                "https://data-api.ecb.europa.eu/service/data/EXR/{series}?format=jsondata&startPeriod=2015-01-01"
            );
            get_json(&url, 25_000, 20 * 1024 * 1024).await
        }
        "eurostat" => {
            let indicator = param_or(params, defaults, "indicator", "ei_cphi_m");
            let url = format!(
                "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/{indicator}?lang=EN&time=2015&time=2016&time=2017&time=2018&time=2019&time=2020&time=2021&time=2022&time=2023&time=2024&time=2025&geo=EU27_2020"
            );
            get_json(&url, 25_000, 20 * 1024 * 1024).await
        }
        "bcb" => {
            let series = param_or(params, defaults, "series", "433");
            let url = format!(
                "https://api.bcb.gov.br/dados/serie/bcdata.sgs.{series}/dados?formato=json"
            );
            get_json(&url, 20_000, 20 * 1024 * 1024).await
        }
        "un_comtrade" => {
            let reporter = param_or(params, defaults, "reporter", "842");
            let url = format!(
                "https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode={reporter}&period=2023&cmdCode=TOTAL&flowCode=X"
            );
            get_json(&url, 20_000, 20 * 1024 * 1024).await
        }
        _ => Err(EconError::Other(format!(
            "Unsupported source kind: {kind}"
        ))),
    }
}

/* ------------------------------------------------------------ normalization */

const DATE_KEYS: [&str; 24] = [
    "date",
    "Date",
    "DATE",
    "TIME_PERIOD",
    "time_period",
    "timePeriod",
    "period",
    "Period",
    "year",
    "Year",
    "YEAR",
    "record_date",
    "ref_date",
    "obs_date",
    "obsDate",
    "referenceAreaDate",
    "REF_DATE",
    "Ref_Date",
    "start_of_week",
    "release_date",
    "asOfDate",
    "time",
    "timestamp",
    "data",
];

const VALUE_KEYS: [&str; 14] = [
    "value",
    "Value",
    "VALUE",
    "OBS_VALUE",
    "obs_value",
    "obsValue",
    "amount",
    "rate",
    "Rate",
    "y",
    "Y",
    "close",
    "level",
    "valor",
];

fn pad_year(date: &str) -> String {
    let trimmed = date.trim();
    if !trimmed.is_empty() && trimmed.len() <= 3 && trimmed.chars().all(|c| c.is_ascii_digit()) {
        return format!("{:0>4}", trimmed);
    }
    if !contains_four_digits(trimmed) {
        // Partial year like "999-01": pad the leading 1-3 digit year.
        let bytes = trimmed.as_bytes();
        let mut digits = 0usize;
        while digits < bytes.len() && bytes[digits].is_ascii_digit() && digits < 3 {
            digits += 1;
        }
        if digits > 0
            && digits < bytes.len()
            && (bytes[digits] == b'-' || bytes[digits] == b'/')
        {
            return format!("{:0>4}{}", &trimmed[..digits], &trimmed[digits..]);
        }
    }
    trimmed.to_string()
}

fn contains_four_digits(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut run = 0usize;
    for b in bytes {
        if b.is_ascii_digit() {
            run += 1;
            if run >= 4 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

fn looks_like_date(value: &str) -> bool {
    let t = value.trim();
    if t.len() < 4 {
        return false;
    }
    let parts: Vec<&str> = t.split('-').collect();
    if parts.is_empty() || parts.len() > 3 {
        return false;
    }
    if parts[0].len() != 4 || !parts[0].chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    for part in parts.iter().skip(1) {
        if part.is_empty() || part.len() > 2 || !part.chars().all(|c| c.is_ascii_alphanumeric()) {
            return false;
        }
    }
    true
}

fn pick_date(row: &Map<String, Value>) -> Option<String> {
    for key in DATE_KEYS {
        if let Some(v) = row.get(key) {
            if v.is_array() || v.is_object() || v.is_null() {
                continue;
            }
            let s = match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                _ => continue,
            };
            if !s.trim().is_empty() && looks_like_date(&s) {
                return Some(pad_year(&s));
            }
        }
    }
    None
}

fn pick_value(row: &Map<String, Value>) -> Option<f64> {
    for key in VALUE_KEYS {
        let Some(v) = row.get(key) else { continue };
        match v {
            Value::Null => continue,
            Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    if f.is_finite() {
                        return Some(f);
                    }
                }
            }
            Value::String(s) => {
                let cleaned: String = s
                    .chars()
                    .filter(|c| *c != ',' && *c != ' ')
                    .collect();
                let normalized = if cleaned.starts_with('(') && cleaned.ends_with(')') && cleaned.len() >= 2 {
                    format!("-{}", &cleaned[1..cleaned.len() - 1])
                } else {
                    cleaned
                };
                if matches!(
                    normalized.as_str(),
                    "" | ".." | "." | "NA" | "N/A" | "-"
                ) {
                    continue;
                }
                let t = normalized.trim();
                let parsed = if t.is_empty() {
                    0.0
                } else {
                    match t.parse::<f64>() {
                        Ok(n) => n,
                        Err(_) => continue,
                    }
                };
                if parsed.is_finite() {
                    return Some(parsed);
                }
            }
            _ => {}
        }
    }
    None
}

fn is_object_row(v: &Value) -> bool {
    v.is_object()
}

fn extract_rows(raw: &Value) -> Vec<Value> {
    if let Some(arr) = raw.as_array() {
        if arr.is_empty() {
            return Vec::new();
        }
        for v in arr {
            if let Some(inner) = v.as_array() {
                if !inner.is_empty() && is_object_row(&inner[0]) {
                    let nested = extract_rows(v);
                    if !nested.is_empty() {
                        return nested;
                    }
                }
            }
        }
        if is_object_row(&arr[0]) {
            return arr.clone();
        }
    }
    if let Some(obj) = raw.as_object() {
        for key in [
            "records",
            "data",
            "results",
            "observations",
            "series",
            "points",
            "items",
            "rows",
            "history",
        ] {
            if let Some(arr) = obj.get(key).and_then(Value::as_array) {
                if !arr.is_empty() && arr[0].is_object() {
                    return extract_rows(&Value::Array(arr.clone()));
                }
            }
        }
        for v in obj.values() {
            if let Some(arr) = v.as_array() {
                if !arr.is_empty() && arr[0].is_object() {
                    let nested = extract_rows(v);
                    if !nested.is_empty() {
                        return nested;
                    }
                }
            }
        }
    }
    Vec::new()
}

fn js_number_of_value(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => {
            let cleaned: String = s.chars().filter(|c| *c != ',').collect();
            let t = cleaned.trim();
            if t.is_empty() {
                0.0
            } else {
                t.parse::<f64>().unwrap_or(f64::NAN)
            }
        }
        Value::Array(arr) => {
            if arr.is_empty() {
                0.0
            } else if arr.len() == 1 {
                js_number_of_value(&arr[0])
            } else {
                f64::NAN
            }
        }
        Value::Object(_) => f64::NAN,
    }
}

fn rows_from_tuples(raw: &Value) -> Vec<Value> {
    if let Some(arr) = raw.as_array() {
        if let Some(first) = arr.first().and_then(Value::as_array) {
            let _ = first;
            let mut out = Vec::new();
            for t in arr {
                let Some(tuple) = t.as_array() else { continue };
                let Some(last) = tuple.last() else { continue };
                if last.is_object() || last.is_array() || last.is_null() {
                    continue;
                }
                let text = match last {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                let cleaned: String = text.chars().filter(|c| *c != ',').collect();
                let n = js_number_of_value(&Value::String(cleaned));
                if !n.is_finite() {
                    continue;
                }
                let date = if tuple.len() >= 2 {
                    tuple[tuple.len() - 2].clone()
                } else {
                    tuple[0].clone()
                };
                out.push(json!({ "date": date, "value": last }));
            }
            return out;
        }
    }
    if let Some(obj) = raw.as_object() {
        if let Some(records) = obj.get("records").and_then(Value::as_array) {
            if !records.is_empty() && records[0].is_array() {
                return rows_from_tuples(&Value::Array(records.clone()));
            }
        }
    }
    Vec::new()
}

fn rows_from_sdmx(raw: &Value) -> Vec<Value> {
    let Some(obj) = raw.as_object() else {
        return Vec::new();
    };
    let Some(Value::Object(values)) = obj.get("value") else {
        return Vec::new();
    };
    let Some(Value::Object(dims)) = obj.get("dimension") else {
        return Vec::new();
    };
    let time_key = dims
        .keys()
        .find(|k| matches!(k.as_str(), "time" | "TIME" | "Time" | "period" | "TIME_PERIOD"));
    let time_dim = time_key.and_then(|k| dims.get(k)).and_then(Value::as_object);
    let time_index = time_dim
        .and_then(|d| d.get("index"))
        .and_then(Value::as_object);
    let mut out = Vec::new();
    for (idx, v) in values {
        if v.is_null() {
            continue;
        }
        let n = js_number_of_value(v);
        if !n.is_finite() {
            continue;
        }
        let date = if let Some(entry) = time_index.and_then(|m| m.get(idx)) {
            date_value_string(entry).map(|s| pad_year(&s))
        } else {
            time_dim
                .and_then(|d| d.get("categories"))
                .and_then(Value::as_object)
                .and_then(|c| c.get("index"))
                .and_then(Value::as_object)
                .and_then(|m| m.get(idx))
                .and_then(date_value_string)
                .map(|s| pad_year(&s))
        };
        let Some(date) = date else { continue };
        out.push(json!({ "date": date, "value": n }));
    }
    out
}

fn date_value_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

pub(crate) fn normalize_economic_series(raw: &Value, _source_id: &str) -> Vec<Value> {
    let sdmx = rows_from_sdmx(raw);
    if !sdmx.is_empty() {
        return sdmx;
    }
    let tuples = rows_from_tuples(raw);
    let rows = if !tuples.is_empty() {
        tuples
    } else {
        extract_rows(raw)
    };
    let mut out = Vec::new();
    for row_val in rows {
        let Some(row) = row_val.as_object() else {
            continue;
        };
        let Some(date) = pick_date(row) else {
            continue;
        };
        let value = pick_value(row);
        let mut obj = Map::new();
        obj.insert("date".into(), json!(date));
        obj.insert(
            "value".into(),
            value
                .and_then(|v| serde_json::Number::from_f64(v))
                .map(Value::Number)
                .unwrap_or(Value::Null),
        );
        for (k, v) in row {
            if DATE_KEYS.contains(&k.as_str()) || VALUE_KEYS.contains(&k.as_str()) {
                continue;
            }
            if v.is_array() || v.is_object() {
                continue;
            }
            obj.insert(k.clone(), v.clone());
        }
        out.push(Value::Object(obj));
    }
    out
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn date_sort_time(date: &str) -> i64 {
    let t = date.trim();
    let pure_year = t.len() == 4 && t.chars().all(|c| c.is_ascii_digit());
    if !pure_year {
        if let Some(ms) = parse_ms(t) {
            // parse_ms treats short numeric strings as seconds; guard those.
            if t.contains('-') || t.contains('T') || t.contains(' ') {
                return ms;
            }
        }
    }
    let year_part: String = t.chars().take(4).collect();
    if let Ok(y) = year_part.parse::<i64>() {
        return days_from_civil(y, 1, 1) * 86_400_000;
    }
    i64::MAX
}

fn sort_by_date(mut points: Vec<Value>) -> Vec<Value> {
    points.sort_by(|a, b| {
        let ta = date_sort_time(a.get("date").and_then(Value::as_str).unwrap_or(""));
        let tb = date_sort_time(b.get("date").and_then(Value::as_str).unwrap_or(""));
        if ta != tb {
            return ta.cmp(&tb);
        }
        let va = a.get("value").and_then(Value::as_f64).unwrap_or(0.0);
        let vb = b.get("value").and_then(Value::as_f64).unwrap_or(0.0);
        va.partial_cmp(&vb).unwrap_or(std::cmp::Ordering::Equal)
    });
    points
}

/* ------------------------------------------------------------ series cache */

struct SeriesCacheEntry {
    t: i64,
    rows: Value,
    as_of: Option<String>,
}

fn series_cache() -> &'static Mutex<HashMap<String, SeriesCacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, SeriesCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Bounded macro-series insert: each payload is a full array of observations.
/// Keep the hottest 64 entries and drop expired/oldest rows off the heap.
fn cache_series(cache_key: impl AsRef<str>, entry: SeriesCacheEntry) {
    let Ok(mut cache) = series_cache().lock() else {
        return;
    };
    let now = now_ms();
    cache.retain(|_, item| now - item.t <= CACHE_TTL_MS);
    cache.insert(cache_key.as_ref().to_string(), entry);
    while cache.len() > 64 {
        let Some(oldest) = cache.iter().min_by_key(|(_, item)| item.t).map(|(k, _)| k.clone())
        else {
            break;
        };
        cache.remove(&oldest);
    }
}

fn series_rebuilding() -> &'static Mutex<HashSet<String>> {
    static SET: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(HashSet::new()))
}

fn sha256_prefix16(text: &str) -> String {
    let mut h = Sha256::new();
    h.update(text.as_bytes());
    let digest = h.finalize();
    let mut hex = String::new();
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    hex[..16].to_string()
}

fn params_json(params: &[(String, String)]) -> String {
    let mut out = String::from("{");
    for (i, (k, v)) in params.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&serde_json::to_string(k).unwrap_or_else(|_| "\"\"".into()));
        out.push(':');
        out.push_str(&serde_json::to_string(v).unwrap_or_else(|_| "\"\"".into()));
    }
    out.push('}');
    out
}

fn series_key(source_id: &str, params: &[(String, String)]) -> String {
    let meaningful: Vec<String> = params
        .iter()
        .filter(|(_, v)| !v.is_empty())
        .map(|(k, v)| format!("{k}={v}"))
        .collect();
    if meaningful.is_empty() {
        source_id.to_string()
    } else {
        format!("{} \u{00b7} {}", source_id, meaningful.join(","))
    }
}

fn last_date(rows: &Value) -> Option<String> {
    rows.as_array()
        .and_then(|a| a.last())
        .and_then(|r| r.get("date"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

async fn fetch_fresh(
    pool: &SqlitePool,
    source_id: &str,
    params_vec: &[(String, String)],
) -> Result<(Value, Option<String>), EconError> {
    let source = find_source(source_id)
        .ok_or_else(|| EconError::Other(format!("Unknown source: {source_id}")))?;
    if source.get("keyRequired").and_then(Value::as_bool) == Some(true) {
        if let Some(env) = source
            .get("keyEnv")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            if resolve_provider_key(pool, env).await.is_none() {
                return Err(EconError::KeyRequired(env.to_string()));
            }
        }
    }
    let map: HashMap<String, String> = params_vec.iter().cloned().collect();
    let raw = fetch_source(pool, source, &map).await?;
    let normalized = normalize_economic_series(&raw, source_id);
    let sorted = sort_by_date(normalized);
    let as_of = sorted
        .last()
        .and_then(|r| r.get("date"))
        .and_then(Value::as_str)
        .map(str::to_string);
    Ok((Value::Array(sorted), as_of))
}

async fn store_series(
    pool: &SqlitePool,
    cache_key: &str,
    source_id: &str,
    series_key: &str,
    rows: &Value,
) {
    let now = iso_from_ms(now_ms());
    let _ = sqlx::query(
        "INSERT INTO MacroSeries (id, cacheKey, source, seriesKey, payload, fetchedAt, updatedAt) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) \
         ON CONFLICT(cacheKey) DO UPDATE SET payload = excluded.payload, \
           source = excluded.source, seriesKey = excluded.seriesKey, updatedAt = excluded.updatedAt",
    )
    .bind(new_id("ms"))
    .bind(cache_key)
    .bind(source_id)
    .bind(series_key)
    .bind(rows.to_string())
    .bind(&now)
    .execute(pool)
    .await;
}

fn spawn_series_rebuild(
    pool: SqlitePool,
    cache_key: String,
    source_id: String,
    params_vec: Vec<(String, String)>,
    series_key: String,
) {
    {
        let mut set = series_rebuilding().lock().unwrap_or_else(|e| e.into_inner());
        if !set.insert(cache_key.clone()) {
            return;
        }
    }
    tokio::spawn(async move {
        if let Ok((rows, as_of)) = fetch_fresh(&pool, &source_id, &params_vec).await {
            {
                    cache_series(
        &cache_key,
        SeriesCacheEntry {
            t: now_ms(),
            rows: rows.clone(),
            as_of,
        },
    );
            }
            store_series(&pool, &cache_key, &source_id, &series_key, &rows).await;
        }
        let mut set = series_rebuilding().lock().unwrap_or_else(|e| e.into_inner());
        set.remove(&cache_key);
    });
}

fn pref_id_for(source_id: &str) -> Option<&'static str> {
    match source_id {
        "fred" => Some("fred"),
        "worldbank" => Some("worldbank"),
        "bea" => Some("bea"),
        "bls" => Some("bls"),
        "eurostat" => Some("eurostat"),
        _ => None,
    }
}

async fn fetch_rows(
    pool: &SqlitePool,
    source_id: &str,
    params_vec: &[(String, String)],
    cache_key: &str,
    series_key: &str,
) -> Result<(Value, Option<String>), EconError> {
    if let Some(pref) = pref_id_for(source_id) {
        if !is_data_source_enabled(pool, pref).await {
            return Err(EconError::Disabled(source_id.to_string()));
        }
    }
    let now = now_ms();
    let hit = {
        let cache = series_cache().lock().unwrap_or_else(|e| e.into_inner());
        cache.get(cache_key).map(|e| (e.t, e.rows.clone(), e.as_of.clone()))
    };
    if let Some((t, rows, as_of)) = hit {
        if now - t > CACHE_TTL_MS {
            spawn_series_rebuild(
                pool.clone(),
                cache_key.to_string(),
                source_id.to_string(),
                params_vec.to_vec(),
                series_key.to_string(),
            );
        }
        return Ok((rows, as_of));
    }

    // Memory miss -> JDDS MacroSeries vault.
    let stored = sqlx::query(
        "SELECT payload, updatedAt FROM MacroSeries WHERE cacheKey = ?1 LIMIT 1",
    )
    .bind(cache_key)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    if let Some(row) = stored {
        let payload: String = row.try_get("payload").unwrap_or_default();
        if let Ok(rows) = serde_json::from_str::<Value>(&payload) {
            let updated_at = row
                .try_get::<Option<String>, _>("updatedAt")
                .ok()
                .flatten()
                .and_then(|s| parse_ms(&s))
                .unwrap_or(now);
            let as_of = last_date(&rows);
            {
                    cache_series(
        cache_key,
        SeriesCacheEntry {
            t: updated_at,
            rows: rows.clone(),
            as_of: as_of.clone(),
        },
    );
            }
            if now - updated_at > CACHE_TTL_MS {
                spawn_series_rebuild(
                    pool.clone(),
                    cache_key.to_string(),
                    source_id.to_string(),
                    params_vec.to_vec(),
                    series_key.to_string(),
                );
            }
            return Ok((rows, as_of));
        }
    }

    let (rows, as_of) = fetch_fresh(pool, source_id, params_vec).await?;
    {
        let mut cache = series_cache().lock().unwrap_or_else(|e| e.into_inner());
        cache.insert(
            cache_key.to_string(),
            SeriesCacheEntry {
                t: now_ms(),
                rows: rows.clone(),
                as_of: as_of.clone(),
            },
        );
    }
    store_series(pool, cache_key, source_id, series_key, &rows).await;
    Ok((rows, as_of))
}

/* ------------------------------------------------------------ /api/economics */

async fn get_economics(
    State(state): State<EconomicsState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let pool = state.db.pool();
    let source_id = query
        .get("source")
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| {
            sources_catalog()
                .first()
                .and_then(|s| s.get("id"))
                .and_then(Value::as_str)
                .unwrap_or("worldbank")
                .to_string()
        });
    let Some(source) = find_source(&source_id) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Unknown source: {source_id}") })),
        )
            .into_response();
    };
    if source.get("keyRequired").and_then(Value::as_bool) == Some(true) {
        if let Some(env) = source
            .get("keyEnv")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            if resolve_provider_key(pool, env).await.is_none() {
                return Json(json!({ "keyRequired": true, "keyEnv": env, "source": source_id }))
                    .into_response();
            }
        }
    }

    let mut params_vec: Vec<(String, String)> = Vec::new();
    if let Some(controls) = source.get("controls").and_then(Value::as_array) {
        for control in controls {
            let Some(name) = control.get("name").and_then(Value::as_str) else {
                continue;
            };
            if let Some(v) = query.get(name).filter(|v| !v.is_empty()) {
                params_vec.push((name.to_string(), v.clone()));
            } else if let Some(def) = control
                .get("defaultValue")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                params_vec.push((name.to_string(), def.to_string()));
            }
        }
    }
    let cache_key = sha256_prefix16(&params_json(&params_vec));
    let skey = series_key(&source_id, &params_vec);
    match fetch_rows(pool, &source_id, &params_vec, &cache_key, &skey).await {
        Ok((rows, as_of)) => {
            let count = rows.as_array().map(|a| a.len()).unwrap_or(0);
            Json(json!({
                "source": source_id,
                "seriesKey": skey,
                "rows": rows,
                "asOf": as_of,
                "count": count,
            }))
            .into_response()
        }
        Err(EconError::Disabled(src)) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "disabled": true,
                "source": src,
                "error": "This source is disabled in setup."
            })),
        )
            .into_response(),
        Err(EconError::KeyRequired(env)) => {
            Json(json!({ "keyRequired": true, "keyEnv": env })).into_response()
        }
        Err(EconError::Other(msg)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": msg })),
        )
            .into_response(),
    }
}

/* ------------------------------------------------------------ snapshot */

struct SnapshotCache {
    t: i64,
    data: Value,
}

fn snapshot_cache() -> &'static Mutex<Option<SnapshotCache>> {
    static CACHE: OnceLock<Mutex<Option<SnapshotCache>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn snapshot_rebuilding() -> &'static AtomicBool {
    static FLAG: AtomicBool = AtomicBool::new(false);
    &FLAG
}

async fn read_config(pool: &SqlitePool, key: &str) -> Option<String> {
    sqlx::query_scalar::<_, String>("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
}

async fn write_config(pool: &SqlitePool, key: &str, value: &str) {
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(value)
    .execute(pool)
    .await;
}

async fn read_last_good(pool: &SqlitePool, name: &str) -> Option<Value> {
    let key = format!("econ:last-good:{name}");
    let raw = read_config(pool, &key).await?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    let obj = parsed.as_object()?;
    let saved_at = obj.get("savedAt")?.as_str()?;
    if obj.get("data").is_none() {
        return None;
    }
    Some(json!({ "savedAt": saved_at, "data": obj.get("data") }))
}

async fn write_last_good(pool: &SqlitePool, name: &str, data: &Value) {
    let key = format!("econ:last-good:{name}");
    let payload = json!({ "savedAt": iso_from_ms(now_ms()), "data": data });
    write_config(pool, &key, &payload.to_string()).await;
}

async fn fetch_fred_csv_text(url: &str) -> Result<String, String> {
    // FRED forces a TLS renegotiation that reqwest's Schannel backend stalls
    // on, while the OS curl negotiates it correctly. Use curl when present,
    // and fall back to the normal hardened client only if curl is missing.
    let bin = if cfg!(windows) { "curl.exe" } else { "curl" };
    match tokio::process::Command::new(bin)
        .args(["-sS", "--max-time", "15", "-A", "BlackEclipse/1.0", url])
        .output()
        .await
    {
        Ok(out) => {
            if out.status.success() && !out.stdout.is_empty() && out.stdout.len() <= 16 * 1024 * 1024 {
                return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
            }
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(format!("FRED CSV fetch failed: {}", err.trim()));
        }
        Err(_) => {}
    }
    let res = safe_get(url, 15_000, 16 * 1024 * 1024, &[]).await?;
    if !(200..300).contains(&res.status) {
        return Err(format!("HTTP {} from FRED CSV", res.status));
    }
    Ok(res.text)
}

async fn fred_csv_snapshot(id: &str) -> Result<Vec<(String, f64)>, String> {
    let url = format!("https://fred.stlouisfed.org/graph/fredgraph.csv?id={id}");
    let text = fetch_fred_csv_text(&url).await?;
    if is_html_payload(&text) {
        return Err(format!(
            "FRED is serving a web page instead of CSV ({id}) - the series is unavailable right now"
        ));
    }
    let lines = csv_lines(&text);
    let mut out = Vec::new();
    for line in lines.iter().skip(1) {
        let mut parts = line.splitn(2, ',');
        let date = parts.next().unwrap_or("").trim().to_string();
        let raw_val = parts.next().unwrap_or("").trim();
        let v = if raw_val.is_empty() {
            0.0
        } else {
            match raw_val.parse::<f64>() {
                Ok(n) => n,
                Err(_) => f64::NAN,
            }
        };
        if !date.is_empty() && v.is_finite() {
            out.push((date, v));
        }
    }
    Ok(out)
}

fn yoy_points(points: Vec<(String, f64)>) -> Vec<(String, f64)> {
    if points.len() <= 12 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for i in 12..points.len() {
        let prev = points[i - 12].1;
        if prev != 0.0 {
            let value = ((points[i].1 - prev) / prev) * 100.0;
            if value.is_finite() {
                out.push((points[i].0.clone(), value));
            }
        }
    }
    out
}

async fn metric_from_spec(spec: &Value, overrides: &Map<String, Value>) -> Value {
    let id = spec.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    let label = spec.get("label").cloned().unwrap_or(Value::Null);
    let region = spec.get("region").cloned().unwrap_or(Value::Null);
    let kind = spec.get("kind").and_then(Value::as_str).unwrap_or("print").to_string();
    let country = spec.get("country").and_then(Value::as_str).unwrap_or("").to_string();
    let unit = spec.get("unit").cloned().unwrap_or(Value::Null);
    let wb = spec.get("wb").and_then(Value::as_str).map(str::to_string);
    let fred_raw = spec.get("fredId").and_then(Value::as_str).map(str::to_string);
    if fred_raw.is_none() {
        return json!({
            "id": id,
            "label": label,
            "region": region,
            "kind": kind,
            "country": country,
            "unit": unit,
            "value": Value::Null,
            "asOf": Value::Null,
            "source": wb.as_ref().map(|w| format!("World Bank \u{2014} {w}")).unwrap_or_else(|| "UNAVAILABLE".to_string()),
            "state": "UNAVAILABLE",
            "url": Value::Null,
        });
    }
    let mut fred_id = fred_raw.unwrap_or_default();
    if let Some(ov) = overrides.get(&id).and_then(Value::as_str) {
        let trimmed = ov.trim();
        if !trimmed.is_empty() {
            fred_id = trimmed.to_string();
        }
    }
    let transform = spec.get("transform").and_then(Value::as_str);
    match fred_csv_snapshot(&fred_id).await {
        Ok(mut points) => {
            if transform == Some("yoy") {
                points = yoy_points(points);
            }
            if let Some((date, value)) = points.last().cloned() {
                json!({
                    "id": id,
                    "label": label,
                    "region": region,
                    "kind": kind,
                    "country": country,
                    "unit": unit,
                    "value": serde_json::Number::from_f64(value).map(Value::Number).unwrap_or(Value::Null),
                    "asOf": date,
                    "source": format!("FRED \u{2014} {fred_id}"),
                    "state": "LIVE",
                    "url": Value::Null,
                })
            } else {
                json!({
                    "id": id, "label": label, "region": region, "kind": kind,
                    "country": country, "unit": unit, "value": Value::Null,
                    "asOf": Value::Null, "source": format!("FRED \u{2014} {fred_id}"),
                    "state": "UNAVAILABLE", "url": Value::Null,
                })
            }
        }
        Err(_) => json!({
            "id": id, "label": label, "region": region, "kind": kind,
            "country": country, "unit": unit, "value": Value::Null,
            "asOf": Value::Null, "source": format!("FRED \u{2014} {fred_id}"),
            "state": "UNAVAILABLE", "url": Value::Null,
        }),
    }
}

fn iso2_by_iso3() -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(map) = snapshot_specs().get("iso2ByIso3").and_then(Value::as_object) {
        for (k, v) in map {
            if let Some(s) = v.as_str() {
                out.insert(k.clone(), s.to_string());
            }
        }
    }
    out
}

async fn world_bank_country_latest(
    code: &str,
    indicator: &str,
    iso2_by3: &HashMap<String, String>,
) -> HashMap<String, (f64, String)> {
    let url = format!(
        "https://api.worldbank.org/v2/country/{}/indicator/{}?format=json&per_page=100",
        code, indicator
    );
    let Ok(payload) = get_json(&url, 20_000, 4 * 1024 * 1024).await else {
        return HashMap::new();
    };
    let Some(rows) = payload.get(1).and_then(Value::as_array) else {
        return HashMap::new();
    };
    let mut best: HashMap<String, (f64, String)> = HashMap::new();
    for raw in rows {
        let Some(row) = raw.as_object() else { continue };
        let iso2 = row
            .get("countryiso3code")
            .and_then(Value::as_str)
            .and_then(|id| iso2_by3.get(id))
            .cloned()
            .or_else(|| {
                row.get("country")
                    .and_then(Value::as_object)
                    .and_then(|c| c.get("id"))
                    .and_then(Value::as_str)
                    .filter(|id| id.len() == 2)
                    .map(str::to_uppercase)
            });
        let year = row.get("date").and_then(Value::as_str).unwrap_or("").to_string();
        let value = match row.get("value") {
            Some(Value::Null) | None => continue,
            Some(v) => js_number_of_value(v),
        };
        let Some(iso2) = iso2 else { continue };
        if year.is_empty() || !value.is_finite() {
            continue;
        }
        match best.get(&iso2) {
            Some((_, prev_year)) if year.as_str() <= prev_year.as_str() => {}
            _ => {
                best.insert(iso2, (value, year));
            }
        }
    }
    best
}

async fn world_bank_latest(
    indicator: &str,
    countries: &[String],
    iso2_by3: &HashMap<String, String>,
) -> HashMap<String, (f64, String)> {
    // Build ISO3 codes from ISO2 countries using reverse of iso2By3.
    let mut iso3_by2: HashMap<String, String> = HashMap::new();
    for (iso3, iso2) in iso2_by3 {
        iso3_by2.insert(iso2.clone(), iso3.clone());
    }
    let mut codes: Vec<String> = Vec::new();
    for c in countries {
        if let Some(code) = iso3_by2.get(&c.to_uppercase()) {
            if !codes.contains(code) {
                codes.push(code.clone());
            }
        }
    }
    if codes.is_empty() {
        return HashMap::new();
    }
    // The World Bank API is fast per country but times out on a single
    // semicolon-joined multi-country query with a date range. Fetch bounded
    // batches per country instead, so one slow response cannot blank the
    // whole group.
    let mut best: HashMap<String, (f64, String)> = HashMap::new();
    for chunk in codes.chunks(5) {
        let parts = join_all(
            chunk
                .iter()
                .map(|code| world_bank_country_latest(code, indicator, iso2_by3)),
        )
        .await;
        for part in parts {
            best.extend(part);
        }
    }
    best
}

fn world_bank_indicator_for(id: &str, fallback: Option<&str>) -> Option<String> {
    if let Some(wb) = fallback {
        return Some(wb.to_string());
    }
    if id.ends_with("-cpi") {
        return Some("FP.CPI.TOTL.ZG".into());
    }
    if id.ends_with("-gdp") {
        return Some("NY.GDP.MKTP.KD.ZG".into());
    }
    if id.ends_with("-unemp") {
        return Some("SL.UEM.TOTL.ZS".into());
    }
    None
}

pub(crate) async fn build_snapshot(pool: &SqlitePool) -> Value {
    let overrides: Map<String, Value> = read_config(pool, FRED_OVERRIDES_KEY)
        .await
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let specs: Vec<Value> = snapshot_specs()
        .get("specs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    // Fetch FRED CSV in small batches: launching all ~50 requests at once
    // trips throttling and leaves even the base rates UNAVAILABLE.
    let mut metrics: Vec<Value> = Vec::with_capacity(specs.len());
    for chunk in specs.chunks(6) {
        let batch = join_all(chunk.iter().map(|spec| metric_from_spec(spec, &overrides))).await;
        metrics.extend(batch);
    }

    // Group missing prints by World Bank indicator.
    let mut groups: Vec<(String, Vec<usize>)> = Vec::new();
    let mut id_to_idx: HashMap<String, usize> = HashMap::new();
    for (i, m) in metrics.iter().enumerate() {
        if let Some(id) = m.get("id").and_then(Value::as_str) {
            id_to_idx.insert(id.to_string(), i);
        }
    }
    for (i, m) in metrics.iter().enumerate() {
        let is_missing = m.get("value").map(Value::is_null).unwrap_or(true);
        if !is_missing {
            continue;
        }
        if m.get("kind").and_then(Value::as_str) == Some("rate") {
            continue;
        }
        let id = m.get("id").and_then(Value::as_str).unwrap_or("");
        let spec = specs
            .iter()
            .find(|s| s.get("id").and_then(Value::as_str) == Some(id));
        let wb = spec.and_then(|s| s.get("wb")).and_then(Value::as_str);
        let Some(indicator) = world_bank_indicator_for(id, wb) else {
            continue;
        };
        if let Some((_, list)) = groups.iter_mut().find(|(ind, _)| *ind == indicator) {
            list.push(i);
        } else {
            groups.push((indicator, vec![i]));
        }
    }
    let iso2_by3 = iso2_by_iso3();
    for (indicator, indices) in &groups {
        let countries: Vec<String> = indices
            .iter()
            .filter_map(|i| metrics[*i].get("country").and_then(Value::as_str).map(str::to_string))
            .collect();
        let values = world_bank_latest(indicator, &countries, &iso2_by3).await;
        for idx in indices {
            let country = metrics[*idx]
                .get("country")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_uppercase();
            if let Some((value, year)) = values.get(&country) {
                if let Some(obj) = metrics[*idx].as_object_mut() {
                    obj.insert(
                        "value".into(),
                        serde_json::Number::from_f64(*value)
                            .map(Value::Number)
                            .unwrap_or(Value::Null),
                    );
                    obj.insert("asOf".into(), json!(year));
                    obj.insert("source".into(), json!(format!("World Bank \u{2014} {indicator}")));
                    obj.insert("state".into(), json!("LIVE"));
                    obj.insert("url".into(), Value::Null);
                }
            }
        }
    }
    let _ = id_to_idx;

    json!({
        "metrics": metrics,
        "builtAt": iso_from_ms(now_ms()),
    })
}

async fn with_last_known_good(pool: &SqlitePool, fresh: Value) -> Value {
    let Some(last) = read_last_good(pool, "snapshot").await else {
        write_last_good(pool, "snapshot", &fresh).await;
        return fresh;
    };
    let saved_at = last.get("savedAt").and_then(Value::as_str).unwrap_or("").to_string();
    let last_data = last.get("data").cloned().unwrap_or(Value::Null);
    let previous: HashMap<String, Value> = last_data
        .get("metrics")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    m.get("id")
                        .and_then(Value::as_str)
                        .map(|id| (id.to_string(), m.clone()))
                })
                .collect()
        })
        .unwrap_or_default();
    let mut merged_metrics: Vec<Value> = Vec::new();
    let fresh_metrics = fresh
        .get("metrics")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for metric in fresh_metrics {
        let value_is_null = metric.get("value").map(Value::is_null).unwrap_or(true);
        if !value_is_null {
            merged_metrics.push(metric);
            continue;
        }
        let id = metric.get("id").and_then(Value::as_str).unwrap_or("");
        let cached = previous.get(id);
        let cached_has_value = cached
            .and_then(|c| c.get("value"))
            .map(|v| !v.is_null())
            .unwrap_or(false);
        if !cached_has_value {
            merged_metrics.push(metric);
            continue;
        }
        let cached = cached.cloned().unwrap_or(Value::Null);
        let mut updated = metric.as_object().cloned().unwrap_or_default();
        updated.insert("value".into(), cached.get("value").cloned().unwrap_or(Value::Null));
        updated.insert("asOf".into(), cached.get("asOf").cloned().unwrap_or(Value::Null));
        updated.insert("unit".into(), cached.get("unit").cloned().unwrap_or(Value::Null));
        let prev_source = cached.get("source").and_then(Value::as_str).unwrap_or("");
        updated.insert("source".into(), json!(format!("CACHED \u{2014} {prev_source}")));
        updated.insert("state".into(), json!("CACHED"));
        updated.insert(
            "url".into(),
            cached.get("url").cloned().unwrap_or(Value::Null),
        );
        updated.insert("cachedAt".into(), json!(saved_at));
        merged_metrics.push(Value::Object(updated));
    }
    let mut payload = fresh.as_object().cloned().unwrap_or_default();
    payload.insert("metrics".into(), Value::Array(merged_metrics));
    let payload = Value::Object(payload);
    write_last_good(pool, "snapshot", &payload).await;
    payload
}

fn start_snapshot_rebuild(db: JddsDb) {
    if snapshot_rebuilding().swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async move {
        let pool = db.pool().clone();
        let fresh = build_snapshot(&pool).await;
        let merged = with_last_known_good(&pool, fresh).await;
        {
            let mut cache = snapshot_cache().lock().unwrap_or_else(|e| e.into_inner());
            *cache = Some(SnapshotCache {
                t: now_ms(),
                data: merged,
            });
        }
        snapshot_rebuilding().store(false, Ordering::SeqCst);
    });
}

/// Pre-hydrate the in-memory economics snapshot cache from `SystemConfig` on
/// boot so the first `/api/economics/snapshot` request returns instantly.
pub async fn warm_snapshot_from_db(pool: &SqlitePool) {
    let empty = snapshot_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_none();
    if !empty {
        return;
    }
    if let Some(last) = read_last_good(pool, "snapshot").await {
        if let Some(data) = last.get("data").cloned() {
            if data.get("metrics").and_then(Value::as_array).map(|a| !a.is_empty()).unwrap_or(false) {
                let mut cache = snapshot_cache().lock().unwrap_or_else(|e| e.into_inner());
                *cache = Some(SnapshotCache { t: 0, data });
            }
        }
    }
}

async fn get_snapshot(
    State(state): State<EconomicsState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let pool = state.db.pool();
    let force = query.get("refresh").map(|v| v == "1").unwrap_or(false);
    let now = now_ms();
    if !force {
        let cached = {
            let cache = snapshot_cache().lock().unwrap_or_else(|e| e.into_inner());
            cache.as_ref().map(|c| (c.t, c.data.clone()))
        };
        if let Some((t, data)) = cached {
            if now - t < SNAPSHOT_TTL_MS {
                return Json(data).into_response();
            }
            start_snapshot_rebuild(state.db.clone());
            return Json(data).into_response();
        }
        // Cold boot: serve last-good snapshot from SQLite immediately and
        // refresh live FRED/World Bank series in the background.
        if let Some(last) = read_last_good(pool, "snapshot").await {
            if let Some(data) = last.get("data").cloned() {
                if data.get("metrics").and_then(Value::as_array).map(|a| !a.is_empty()).unwrap_or(false) {
                    {
                        let mut cache = snapshot_cache().lock().unwrap_or_else(|e| e.into_inner());
                        *cache = Some(SnapshotCache { t: 0, data: data.clone() });
                    }
                    start_snapshot_rebuild(state.db.clone());
                    return Json(data).into_response();
                }
            }
        }
    }
    let fresh = build_snapshot(pool).await;
    let data = with_last_known_good(pool, fresh).await;
    {
        let mut cache = snapshot_cache().lock().unwrap_or_else(|e| e.into_inner());
        *cache = Some(SnapshotCache {
            t: now_ms(),
            data: data.clone(),
        });
    }
    Json(data).into_response()
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::Row;

    #[test]
    fn pads_years_and_normalizes_worldbank_tuples() {
        assert_eq!(pad_year("999"), "0999");
        assert_eq!(pad_year("999-01"), "0999-01");
        assert_eq!(pad_year("2024-01-02"), "2024-01-02");
        assert!(looks_like_date("2023"));
        assert!(looks_like_date("2023-Q2"));
        assert!(!looks_like_date("<html>"));
        let raw = json!([
            {"page": 1},
            [
                {"date": "2023", "value": "123.5", "country": {"value": "United States"}},
                {"date": "2024", "value": null},
                {"bad": 1}
            ]
        ]);
        let rows = normalize_economic_series(&raw, "worldbank");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["date"], "2023");
        assert_eq!(rows[0]["value"], 123.5);
        assert!(rows[0].get("country").is_none());
        assert_eq!(rows[1]["value"], Value::Null);
    }

    #[test]
    fn normalizes_fred_csv_shape_and_sdmx() {
        let raw = json!([
            {"date": "2024-01-01", "value": " 1,234.5 "},
            {"date": "2024-02-01", "value": "."},
            {"date": "2024-03-01", "value": "(2.5)"}
        ]);
        let rows = normalize_economic_series(&raw, "fred");
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["value"], 1234.5);
        assert_eq!(rows[1]["value"], Value::Null);
        assert_eq!(rows[2]["value"], -2.5);

        let sdmx = json!({
            "value": {"0": 1.5, "1": 2.5},
            "dimension": {"time": {"index": {"0": "2020", "1": "2021"}}}
        });
        let rows = normalize_economic_series(&sdmx, "ecb");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["date"], "2020");
        assert_eq!(rows[1]["value"], 2.5);
        assert!(sort_by_date(rows.clone())[0]["date"] == "2020");
    }

    #[test]
    fn source_catalog_and_series_keys() {
        let list = sources_catalog();
        assert!(list.len() >= 40);
        let fred = find_source("fred").unwrap();
        assert_eq!(fred["keyRequired"], true);
        assert_eq!(super::series_key("worldbank", &[("country".into(), "US".into())]), "worldbank \u{00b7} country=US");
        assert_eq!(super::series_key("worldbank", &[]), "worldbank");
    }

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-economics-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)",
            "CREATE TABLE MacroSeries (id TEXT PRIMARY KEY, cacheKey TEXT UNIQUE, source TEXT, seriesKey TEXT, payload TEXT, fetchedAt TEXT, updatedAt TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    #[tokio::test]
    async fn economics_route_errors_and_snapshot_last_known_good() {
        let (db, path) = setup_db().await;
        let state = EconomicsState { db: db.clone() };

        // Unknown source -> 400.
        let resp = get_economics(
            State(state.clone()),
            Query(HashMap::from([("source".to_string(), "nope".to_string())])),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Disabled source -> 503 without network.
        sqlx::query("INSERT INTO SystemConfig (key, value) VALUES ('data_source_prefs_v1', '{\"sources\":{\"worldbank\":false}}')")
            .execute(db.pool())
            .await
            .unwrap();
        let resp = get_economics(
            State(state.clone()),
            Query(HashMap::from([("source".to_string(), "worldbank".to_string())])),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["disabled"], true);

        // Key-required source without a key -> keyRequired response (no fetch).
        std::env::remove_var("FRED_API_KEY");
        let _ = sqlx::query("DELETE FROM SystemConfig WHERE key = 'provider_keys_v1'")
            .execute(db.pool())
            .await;
        let resp = get_economics(
            State(state.clone()),
            Query(HashMap::from([("source".to_string(), "fred".to_string())])),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["keyRequired"], true);
        assert_eq!(body["keyEnv"], "FRED_API_KEY");

        // Snapshot last-known-good merge: fresh null value becomes CACHED from
        // the previous payload, while LIVE values are preserved.
        let fresh = json!({
            "metrics": [
                {"id": "fed-funds", "label": "Fed Funds", "value": 5.25, "asOf": "2026-12-20", "unit": "%", "source": "FRED — DFF", "state": "LIVE", "url": null},
                {"id": "us-cpi", "label": "US CPI", "value": null, "asOf": null, "unit": "%", "source": "FRED — CPIAUCSL", "state": "UNAVAILABLE", "url": null}
            ],
            "builtAt": "2026-12-21T00:00:00.000Z"
        });
        let last_good = json!({
            "savedAt": "2026-12-20T00:00:00.000Z",
            "data": {"metrics": [
                {"id": "us-cpi", "label": "US CPI", "value": 3.1, "asOf": "2026-11-01", "unit": "%", "source": "FRED — CPIAUCSL", "state": "LIVE", "url": "https://example.com/cpi"}
            ]}
        });
        write_config(db.pool(), "econ:last-good:snapshot", &last_good.to_string()).await;
        let merged = with_last_known_good(db.pool(), fresh.clone()).await;
        let metrics = merged["metrics"].as_array().unwrap();
        assert_eq!(metrics[0]["state"], "LIVE");
        assert_eq!(metrics[0]["value"], 5.25);
        assert_eq!(metrics[1]["state"], "CACHED");
        assert_eq!(metrics[1]["value"], 3.1);
        assert_eq!(metrics[1]["asOf"], "2026-11-01");
        assert_eq!(metrics[1]["source"], "CACHED \u{2014} FRED \u{2014} CPIAUCSL");
        assert_eq!(metrics[1]["cachedAt"], "2026-12-20T00:00:00.000Z");
        assert_eq!(metrics[1]["url"], "https://example.com/cpi");
        let saved_raw = read_config(db.pool(), "econ:last-good:snapshot").await.unwrap();
        let saved: Value = serde_json::from_str(&saved_raw).unwrap();
        assert_eq!(saved["data"]["metrics"][1]["state"], "CACHED");

        // Missing last-good initializes from fresh.
        let (db2, path2) = setup_db().await;
        let merged2 = with_last_known_good(db2.pool(), fresh.clone()).await;
        assert_eq!(merged2["metrics"].as_array().unwrap().len(), 2);
        let row = sqlx::query("SELECT value FROM SystemConfig WHERE key = ?1")
            .bind("econ:last-good:snapshot")
            .fetch_one(db2.pool())
            .await
            .unwrap();
        let stored: String = row.try_get("value").unwrap();
        assert!(stored.contains("fed-funds"));

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
        db2.pool().close().await;
        let _ = std::fs::remove_file(path2);
    }
}
