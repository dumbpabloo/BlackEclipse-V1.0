//! Native `GET /api/stocks/{symbol}/filings`.
//!
//! Mirrors `src/app/api/stocks/[symbol]/filings/route.ts`,
//! `src/lib/harness/data-bridge/data-bridge-filings.ts` (SEC submissions index),
//! `src/lib/fundamentals/filings/psx-announcements.ts` (PSX announcements via
//! `scripts/psx_announcements_parse.py`) and the SEC ticker->CIK cache from
//! `src/lib/fundamentals/providers/sec-edgar.ts`.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::extract::{Path, Query, State};
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::SqlitePool;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::journal_trades::{iso_from_ms, now_ms};
use crate::safe_http::safe_get;
use crate::yahoo_bridge::{app_root, python_candidates};

const SEC_UA: &str = "BlackEclipse/1.0 (open-source financial research; contact@blackeclipse.local)";
const PSX_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const PSX_COMPANY: &str = "https://dps.psx.com.pk/company/";
const CACHE_TTL_MS: i64 = 30 * 60 * 1000;
const PSX_CACHE_TTL_MS: i64 = 30 * 60 * 1000;
const CIK_CACHE_KEY: &str = "sec_ticker_cik_v1";
const CIK_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const MAX_FILINGS: usize = 1000;
const NEXT_ROUTE: &str = " Next route: a scraper can collect this from the page that has it - call `scraper_run` with the source URL (the operator approves the site once) and label the rows SCRAPER-sourced.";

#[derive(Clone)]
struct StockFilingsState {
    db: JddsDb,
}

pub fn build_stock_filings_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/stocks/{symbol}/filings", get(get_filings))
        .with_state(StockFilingsState { db })
}

/* ------------------------------------------------------------ helpers */

fn client_key(headers: &HeaderMap) -> String {
    if let Some(v) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = v.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
            return first.to_string();
        }
    }
    if let Some(v) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let t = v.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("unknown");
    if let Some(tab) = headers.get("x-be-client").and_then(|v| v.to_str().ok()) {
        if (8..=64).contains(&tab.len())
            && tab.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return format!("{host}:{tab}");
        }
    }
    if host.is_empty() {
        "unknown".to_string()
    } else {
        host.to_string()
    }
}

fn rate_buckets() -> &'static Mutex<HashMap<String, (u32, Instant)>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, (u32, Instant)>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn check_rate(key: &str, limit: u32, window: Duration) -> Result<(), u64> {
    let now = Instant::now();
    let mut buckets = rate_buckets().lock().unwrap_or_else(|e| e.into_inner());
    let entry = buckets.entry(key.to_string()).or_insert((0, now));
    if now.duration_since(entry.1) >= window {
        entry.0 = 0;
        entry.1 = now;
    }
    entry.0 += 1;
    if entry.0 > limit {
        let remaining = window.saturating_sub(now.duration_since(entry.1)).as_millis() as u64;
        return Err(((remaining + 999) / 1000).max(1));
    }
    Ok(())
}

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

fn is_form_valid(form: &str) -> bool {
    !form.is_empty()
        && form.len() <= 12
        && form
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '/' || c == '-')
}

fn is_date_valid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
}

fn unavailable_class(cls: &str, detail: &str) -> Value {
    let base_msg = match cls {
        "not_found" => "The instrument is not in the stored universe for that market.",
        "not_covered" => "No data source covers this market or asset class.",
        "no_data" => "The source has no matching data.",
        "source_failure" => "The data source failed or was unreachable.",
        "invalid_request" => "The request was invalid.",
        _ => "The request was invalid.",
    };
    let base = if detail.is_empty() {
        base_msg.to_string()
    } else {
        format!("{base_msg} {detail}").trim().to_string()
    };
    json!({
        "status": "UNAVAILABLE",
        "failureClass": cls,
        "error": format!("{base}{NEXT_ROUTE}"),
    })
}

fn response_json(status: StatusCode, value: Value) -> Response {
    (status, Json(value)).into_response()
}

fn with_cached(mut payload: Value, cached: bool) -> Value {
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("cached".into(), json!(cached));
    }
    payload
}

/* ------------------------------------------------------------ PSX */

#[derive(Clone, Debug)]
struct PsxAnnouncement {
    date: String,
    title: String,
    category: String,
    document_id: Option<String>,
    url: Option<String>,
}

fn psx_cache() -> &'static Mutex<HashMap<String, (i64, Vec<PsxAnnouncement>)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (i64, Vec<PsxAnnouncement>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn parse_psx_html(html: &str) -> Vec<PsxAnnouncement> {
    let root = app_root();
    let script = root.join("scripts").join("psx_announcements_parse.py");
    if !script.exists() {
        return Vec::new();
    }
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
            let _ = stdin.write_all(html.as_bytes()).await;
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
                .filter_map(|i| {
                    Some(PsxAnnouncement {
                        date: i.get("date")?.as_str()?.to_string(),
                        title: i.get("title")?.as_str()?.to_string(),
                        category: i.get("category")?.as_str()?.to_string(),
                        document_id: i.get("documentId").and_then(Value::as_str).map(str::to_string),
                        url: i.get("url").and_then(Value::as_str).map(str::to_string),
                    })
                })
                .collect();
        }
    }
    Vec::new()
}

async fn fetch_psx_announcements(symbol: &str) -> Result<Vec<PsxAnnouncement>, String> {
    let ticker = symbol.trim().to_uppercase();
    if ticker.is_empty() {
        return Ok(Vec::new());
    }
    if let Some((at, items)) = psx_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&ticker)
        .cloned()
    {
        if now_ms() - at < PSX_CACHE_TTL_MS {
            return Ok(items);
        }
    }
    let url = format!("{PSX_COMPANY}{}", percent_encode(&ticker));
    let res = safe_get(
        &url,
        12_000,
        4 * 1024 * 1024,
        &[
            ("user-agent", PSX_UA),
            ("accept", "text/html,application/xhtml+xml"),
            ("x-requested-with", "XMLHttpRequest"),
        ],
    )
    .await?;
    if !(200..300).contains(&res.status) {
        return Err(format!("PSX company page HTTP {}", res.status));
    }
    let items = parse_psx_html(&res.text).await;
    if items.is_empty() {
        return Err(format!("PSX returned no announcements for {ticker}"));
    }
    {
        let mut guard = psx_cache().lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= 256 && !guard.contains_key(&ticker) {
            guard.clear();
        }
        guard.insert(ticker, (now_ms(), items.clone()));
    }
    Ok(items)
}

async fn psx_filings_payload(
    symbol: &str,
    form: &str,
    date_from: &str,
    date_to: &str,
) -> Result<Value, String> {
    let rows = fetch_psx_announcements(symbol).await?;
    let filtered: Vec<&PsxAnnouncement> = rows
        .iter()
        .filter(|row| {
            if !form.is_empty() && row.category.to_uppercase() != form {
                return false;
            }
            if !date_from.is_empty() && row.date.as_str() < date_from {
                return false;
            }
            if !date_to.is_empty() && row.date.as_str() > date_to {
                return false;
            }
            true
        })
        .collect();
    let now = iso_from_ms(now_ms());
    if filtered.is_empty() {
        return Ok(json!({
            "status": "UNAVAILABLE",
            "code": "no_data",
            "error": format!("PSX returned no matching announcements for {symbol}."),
            "symbol": symbol,
            "market": "PK",
            "provider": "psx",
            "retrievedAt": now,
            "filings": [],
        }));
    }
    let filings: Vec<Value> = filtered
        .iter()
        .map(|item| {
            json!({
                "form": item.category,
                "filed": item.date,
                "period": Value::Null,
                "accession": item.document_id,
                "document": item.url,
                "description": item.title,
            })
        })
        .collect();
    let count = filings.len();
    Ok(json!({
        "status": "OK",
        "symbol": symbol,
        "market": "PK",
        "provider": "psx",
        "retrievedAt": now,
        "matched": count,
        "count": count,
        "truncated": false,
        "filings": filings,
    }))
}

/* ------------------------------------------------------------ SEC EDGAR */

fn cik_memory() -> &'static Mutex<Option<(i64, HashMap<String, i64>)>> {
    static MEM: OnceLock<Mutex<Option<(i64, HashMap<String, i64>)>>> = OnceLock::new();
    MEM.get_or_init(|| Mutex::new(None))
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

fn parse_cik_map(value: &Value) -> Option<HashMap<String, i64>> {
    let map = value.as_object()?;
    let mut out = HashMap::new();
    for (ticker, cik) in map {
        let n = cik
            .as_i64()
            .or_else(|| cik.as_f64().map(|f| f as i64))
            .or_else(|| cik.as_str().and_then(|s| s.parse::<i64>().ok()));
        if let Some(n) = n {
            out.insert(ticker.to_uppercase(), n);
        }
    }
    Some(out)
}

pub(crate) async fn load_cik_map(pool: &SqlitePool) -> Result<HashMap<String, i64>, String> {
    if let Some((at, map)) = cik_memory()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
    {
        if now_ms() - at < CIK_TTL_MS {
            return Ok(map);
        }
    }
    if let Some(raw) = read_config(pool, CIK_CACHE_KEY).await {
        if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
            let at = parsed.get("at").and_then(Value::as_i64).unwrap_or(0);
            if at > 0 && now_ms() - at < CIK_TTL_MS {
                if let Some(map) = parsed.get("map").and_then(parse_cik_map) {
                    *cik_memory().lock().unwrap_or_else(|e| e.into_inner()) = Some((at, map.clone()));
                    return Ok(map);
                }
            }
        }
    }
    let res = safe_get(
        "https://www.sec.gov/files/company_tickers.json",
        10_000,
        8 * 1024 * 1024,
        &[("user-agent", SEC_UA)],
    )
    .await
    .map_err(|e| format!("SEC ticker index request failed: {e}"))?;
    if !(200..300).contains(&res.status) {
        return Err(format!("SEC tickers HTTP {}", res.status));
    }
    let raw: Value =
        serde_json::from_str(&res.text).map_err(|_| "SEC ticker index was not JSON".to_string())?;
    let mut map: HashMap<String, i64> = HashMap::new();
    if let Some(obj) = raw.as_object() {
        for entry in obj.values() {
            let Some(e) = entry.as_object() else { continue };
            let Some(ticker) = e.get("ticker").and_then(Value::as_str) else {
                continue;
            };
            let cik = e
                .get("cik_str")
                .and_then(Value::as_i64)
                .or_else(|| e.get("cik_str").and_then(Value::as_f64).map(|f| f as i64));
            if let Some(cik) = cik {
                map.insert(ticker.to_uppercase(), cik);
            }
        }
    }
    let at = now_ms();
    *cik_memory().lock().unwrap_or_else(|e| e.into_inner()) = Some((at, map.clone()));
    let map_obj: Map<String, Value> = map
        .iter()
        .map(|(k, v)| (k.clone(), json!(v)))
        .collect();
    write_config(
        pool,
        CIK_CACHE_KEY,
        &json!({ "at": at, "map": Value::Object(map_obj) }).to_string(),
    )
    .await;
    Ok(map)
}

async fn resolve_sec_cik(pool: &SqlitePool, symbol: &str) -> Result<Option<i64>, String> {
    let ticker = symbol.trim().to_uppercase();
    if ticker.is_empty() {
        return Ok(None);
    }
    let map = load_cik_map(pool).await?;
    Ok(map.get(&ticker).copied())
}

fn column(value: Option<&Value>, index: usize) -> Option<String> {
    let arr = value?.as_array()?;
    let item = arr.get(index)?;
    item.as_str().filter(|s| !s.is_empty()).map(str::to_string)
}

async fn sec_filing_list_payload(
    pool: &SqlitePool,
    symbol: &str,
    market: &str,
    form: &str,
    date_from: &str,
    date_to: &str,
) -> Value {
    if symbol.is_empty() {
        return unavailable_class("invalid_request", "symbol is required");
    }
    if market != "US" {
        return unavailable_class(
            "not_covered",
            &format!("SEC EDGAR covers US issuers only; \"{market}\" is not supported by this route"),
        );
    }
    if !form.is_empty() && !is_form_valid(form) {
        return unavailable_class(
            "invalid_request",
            &format!("\"{form}\" is not a plausible SEC form type"),
        );
    }
    for (label, value) in [("date_from", date_from), ("date_to", date_to)] {
        if !value.is_empty() && !is_date_valid(value) {
            return unavailable_class("invalid_request", &format!("{label} must be YYYY-MM-DD"));
        }
    }
    let cik = match resolve_sec_cik(pool, symbol).await {
        Ok(Some(cik)) => cik,
        Ok(None) => {
            return unavailable_class(
                "not_found",
                &format!("{symbol} has no SEC CIK (EDGAR covers US-listed issuers)"),
            )
        }
        Err(_) => {
            return unavailable_class("source_failure", "the SEC ticker index could not be read")
        }
    };
    let url = format!("https://data.sec.gov/submissions/CIK{cik:010}.json");
    let res = match safe_get(
        &url,
        10_000,
        8 * 1024 * 1024,
        &[("user-agent", SEC_UA)],
    )
    .await
    {
        Ok(r) => r,
        Err(err) => {
            return unavailable_class(
                "source_failure",
                &format!("SEC submissions request failed: {err}"),
            )
        }
    };
    if !(200..300).contains(&res.status) {
        return unavailable_class("source_failure", &format!("SEC submissions HTTP {}", res.status));
    }
    let payload: Value = match serde_json::from_str(&res.text) {
        Ok(v) => v,
        Err(_) => {
            return unavailable_class("source_failure", "the SEC submissions response was not JSON")
        }
    };
    let recent = payload
        .get("filings")
        .and_then(|f| f.get("recent"))
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let accession_arr = recent.get("accessionNumber").and_then(Value::as_array);
    let total = accession_arr.map(|a| a.len()).unwrap_or(0);
    if total == 0 {
        return unavailable_class("no_data", &format!("SEC EDGAR returned no filings for {symbol}"));
    }
    let mut filings: Vec<Value> = Vec::new();
    let mut matched = 0usize;
    for i in 0..total {
        let form_type = column(recent.get("form"), i);
        let filed = column(recent.get("filingDate"), i);
        if !form.is_empty()
            && form_type
                .as_deref()
                .unwrap_or("")
                .to_uppercase()
                != form
        {
            continue;
        }
        if !date_from.is_empty() && filed.as_deref().map(|f| f < date_from).unwrap_or(true) {
            continue;
        }
        if !date_to.is_empty() && filed.as_deref().map(|f| f > date_to).unwrap_or(true) {
            continue;
        }
        matched += 1;
        if filings.len() >= MAX_FILINGS {
            continue;
        }
        let accession = column(recent.get("accessionNumber"), i);
        let primary_doc = column(recent.get("primaryDocument"), i);
        let document = match (&primary_doc, &accession) {
            (Some(doc), Some(acc)) => Some(format!(
                "https://www.sec.gov/Archives/edgar/data/{cik}/{}/{doc}",
                acc.replace('-', "")
            )),
            _ => None,
        };
        filings.push(json!({
            "form": form_type,
            "filed": filed,
            "period": column(recent.get("reportDate"), i),
            "accession": accession,
            "document": document,
            "description": column(recent.get("primaryDocDescription"), i),
        }));
    }
    let truncated = matched > filings.len();
    let count = filings.len();
    let entity_name = payload
        .get("entityName")
        .and_then(Value::as_str)
        .map(str::to_string);
    let mut obj = Map::new();
    obj.insert("status".into(), json!("OK"));
    obj.insert("symbol".into(), json!(symbol));
    obj.insert("market".into(), json!("US"));
    obj.insert("assetClass".into(), json!("equity"));
    obj.insert("cik".into(), json!(cik));
    obj.insert("entityName".into(), json!(entity_name));
    obj.insert("provider".into(), json!("sec-edgar"));
    obj.insert("retrievedAt".into(), json!(iso_from_ms(now_ms())));
    obj.insert("matched".into(), json!(matched));
    obj.insert("count".into(), json!(count));
    obj.insert("truncated".into(), json!(truncated));
    if truncated {
        obj.insert(
            "note".into(),
            json!(format!(
                "this pull reached its {MAX_FILINGS}-filing ceiling \u{2014} narrow the window (form / date_from / date_to) to collect the rest"
            )),
        );
    }
    obj.insert("filings".into(), Value::Array(filings));
    Value::Object(obj)
}

/* ------------------------------------------------------------ route */

fn key_locks() -> &'static Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache() -> &'static Mutex<HashMap<String, (i64, Value)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn get_filings(
    State(state): State<StockFilingsState>,
    Path(raw_symbol): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let symbol = raw_symbol.trim().to_uppercase();
    if symbol.is_empty() {
        return response_json(
            StatusCode::BAD_REQUEST,
            json!({ "status": "UNAVAILABLE", "error": "A symbol is required." }),
        );
    }
    let market = query
        .get("market")
        .cloned()
        .unwrap_or_else(|| "US".to_string())
        .trim()
        .to_uppercase();
    let form = query
        .get("form")
        .cloned()
        .unwrap_or_default()
        .trim()
        .to_uppercase();
    let date_from = query
        .get("date_from")
        .cloned()
        .unwrap_or_default()
        .trim()
        .to_string();
    let date_to = query
        .get("date_to")
        .cloned()
        .unwrap_or_default()
        .trim()
        .to_string();
    if !form.is_empty() && !is_form_valid(&form) {
        return response_json(
            StatusCode::BAD_REQUEST,
            json!({ "status": "UNAVAILABLE", "error": "form is not a plausible SEC form type." }),
        );
    }
    for (label, value) in [("date_from", &date_from), ("date_to", &date_to)] {
        if !value.is_empty() && !is_date_valid(value) {
            return response_json(
                StatusCode::BAD_REQUEST,
                json!({ "status": "UNAVAILABLE", "error": format!("{label} must be YYYY-MM-DD.") }),
            );
        }
    }
    let rate_key = format!("stock-filings:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 30, Duration::from_secs(60)) {
        let mut resp = response_json(
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "status": "UNAVAILABLE", "error": "Too many filing requests \u{2014} slow down." }),
        );
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(RETRY_AFTER, value);
        }
        return resp;
    }

    let key = format!("{symbol}|{market}|{form}|{date_from}|{date_to}");
    if let Some((at, payload)) = cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    {
        if now_ms() - at < CACHE_TTL_MS {
            return Json(with_cached(payload, true)).into_response();
        }
    }
    let lock = {
        let mut locks = key_locks().lock().unwrap_or_else(|e| e.into_inner());
        if locks.len() >= 512 {
            locks.clear();
        }
        locks
            .entry(key.clone())
            .or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _guard = lock.lock().await;
    if let Some((at, payload)) = cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    {
        if now_ms() - at < CACHE_TTL_MS {
            return Json(with_cached(payload, true)).into_response();
        }
    }

    let computed = if market == "PK" {
        psx_filings_payload(&symbol, &form, &date_from, &date_to).await
    } else {
        Ok(sec_filing_list_payload(
            state.db.pool(),
            &symbol,
            &market,
            &form,
            &date_from,
            &date_to,
        )
        .await)
    };
    match computed {
        Ok(payload) => {
            {
                let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
                if guard.len() >= 256 && !guard.contains_key(&key) {
                    guard.clear();
                }
                guard.insert(key, (now_ms(), payload.clone()));
            }
            Json(with_cached(payload, false)).into_response()
        }
        Err(_) => response_json(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({
                "status": "UNAVAILABLE",
                "code": "FILINGS_ROUTE_ERROR",
                "error": "Filing lookup failed."
            }),
        ),
    }
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_forms_dates_and_unavailable_class_shape() {
        assert!(is_form_valid("10-K"));
        assert!(is_form_valid("8-K/A"));
        assert!(!is_form_valid("bad form!"));
        assert!(!is_form_valid(""));
        assert!(is_date_valid("2024-01-31"));
        assert!(!is_date_valid("2024-1-1"));
        assert!(!is_date_valid("01/31/2024"));
        let v = unavailable_class("not_found", "ZZZZ has no SEC CIK");
        assert_eq!(v["status"], "UNAVAILABLE");
        assert_eq!(v["failureClass"], "not_found");
        assert!(v["error"]
            .as_str()
            .unwrap()
            .contains("The instrument is not in the stored universe"));
        assert!(v["error"].as_str().unwrap().contains("Next route:"));
    }

    #[tokio::test]
    async fn route_validation_and_sec_market_gate() {
        let path = std::env::temp_dir().join(format!(
            "be-stock-filings-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            crate::journal_trades::new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)")
            .execute(db.pool())
            .await
            .unwrap();
        let state = StockFilingsState { db: db.clone() };
        let headers = {
            let mut h = HeaderMap::new();
            h.insert("host", HeaderValue::from_static("localhost:3100"));
            h
        };

        // Bad form -> 400.
        let resp = get_filings(
            State(state.clone()),
            Path("aapl".into()),
            Query(HashMap::from([("form".to_string(), "bad form".into())])),
            headers.clone(),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Bad date -> 400.
        let resp = get_filings(
            State(state.clone()),
            Path("AAPL".into()),
            Query(HashMap::from([("date_from".to_string(), "01/02/2024".into())])),
            headers.clone(),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Empty symbol -> 400.
        let resp = get_filings(State(state.clone()), Path(" ".into()), Query(HashMap::new()), headers.clone()).await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Non-US market -> unavailable not_covered, no network.
        let resp = get_filings(
            State(state.clone()),
            Path("SHOP".into()),
            Query(HashMap::from([("market".to_string(), "CA".into())])),
            headers.clone(),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["status"], "UNAVAILABLE");
        assert_eq!(body["failureClass"], "not_covered");
        assert_eq!(body["cached"], false);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
