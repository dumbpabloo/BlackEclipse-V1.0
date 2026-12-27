//! Native `GET /api/economics/calendar` — upcoming macro releases with
//! actual/forecast/previous values from the public mirror merged with official
//! institution schedules (FOMC, BLS, BEA, ECB, BoE, BoJ, Census).
//!
//! Mirrors `src/app/api/economics/calendar/route.ts`,
//! `src/lib/economics/calendar.ts`, `state-cache.ts` and the seven adapters in
//! `src/lib/economics/calendars/`. HTML is fetched through the SSRF-safe GET
//! and parsed by `scripts/econ_calendar_parse.py` (vendored BeautifulSoup).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use futures_util::future::join_all;
use serde_json::{json, Map, Value};
use tokio::io::AsyncWriteExt;

use crate::journal_trades::{iso_from_ms, now_ms, parse_ms};
use crate::safe_http::safe_get;
use crate::yahoo_bridge::python_candidates;

const TTL_MS: i64 = 10 * 60 * 1000;
const OFFICIAL_CACHE_TTL_MS: i64 = 12 * 60 * 60 * 1000;
const LAST_GOOD_PREFIX: &str = "econ:last-good:";
const OUTBOUND_USER_AGENT: &str =
    "BlackEclipse/1.0 (open-source financial research; contact@blackeclipse.local)";
const FINCEPT_URL: &str = "https://fincept.pythonanywhere.com/api/v1/econocalendar/data";
const FOMC_URL: &str = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm";
const BLS_BASE: &str = "https://www.bls.gov/schedule/news_release";
const BEA_URL: &str = "https://www.bea.gov/news/schedule";
const ECB_URL: &str = "https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html";
const BOE_URL: &str = "https://www.bankofengland.co.uk/monetary-policy/upcoming-mpc-dates";
const BOJ_URL: &str = "https://www.boj.or.jp/en/mopo/mpmsche_minu/index.htm";
const CENSUS_URL: &str = "https://www.census.gov/retail/release_schedule.html";

const BLS_SOURCES: [(&str, &str, &str, &str); 8] = [
    ("cpi", "US Consumer Price Index (CPI)", "high", "cpi"),
    ("nfp", "US Nonfarm Payrolls (NFP)", "high", "empsit"),
    ("ppi", "US Producer Price Index (PPI)", "high", "ppi"),
    ("jolts", "US JOLTS Job Openings", "medium", "jolts"),
    ("eci", "US Employment Cost Index (ECI)", "medium", "eci"),
    ("real-earnings", "US Real Earnings", "medium", "realer"),
    ("trade-prices", "US Import/Export Prices", "medium", "ximpim"),
    ("productivity", "US Productivity & Costs", "medium", "prod2"),
];

#[derive(Clone)]
struct EconCalendarState {
    db: JddsDb,
    root: PathBuf,
}

pub fn build_econ_calendar_router(db: JddsDb, root: PathBuf) -> Router {
    Router::new()
        .route("/api/economics/calendar", get(get_calendar))
        .with_state(EconCalendarState { db, root })
}

fn repo_root_fallback() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..")
}

fn current_root(state: &EconCalendarState) -> PathBuf {
    if state.root.join("scripts").join("econ_calendar_parse.py").exists() {
        state.root.clone()
    } else {
        repo_root_fallback()
    }
}

/* ------------------------------------------------------------ js helpers */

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

fn js_number_string(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Some(0.0);
    }
    trimmed.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn js_truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|v| v != 0.0 && !v.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn nullish<'a>(obj: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    for key in keys {
        if let Some(value) = obj.get(*key) {
            if !value.is_null() {
                return Some(value);
            }
        }
    }
    None
}

fn opt_string(value: Option<&Value>) -> Value {
    match value {
        None | Some(Value::Null) => Value::Null,
        Some(Value::String(s)) if s.is_empty() => Value::Null,
        Some(other) => json!(js_string(Some(other))),
    }
}

fn has_word(lower: &str, word: &str) -> bool {
    if word.is_empty() {
        return false;
    }
    let bytes = lower.as_bytes();
    let w = word.as_bytes();
    if w.len() > bytes.len() {
        return false;
    }
    let is_word_byte = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    for start in 0..=bytes.len() - w.len() {
        if &bytes[start..start + w.len()] == w {
            let before_ok = start == 0 || !is_word_byte(bytes[start - 1]);
            let after_ok = start + w.len() == bytes.len() || !is_word_byte(bytes[start + w.len()]);
            if before_ok && after_ok {
                return true;
            }
        }
    }
    false
}

/* ------------------------------------------------------------ mirror rows */

fn classify_importance(title: &str) -> &'static str {
    let t = title.to_lowercase();
    const HIGH: [&str; 11] = [
        "cpi",
        "nonfarm",
        "nfp",
        "interest rate",
        "rate decision",
        "fomc",
        "gdp",
        "payroll",
        "unemployment",
        "pmi",
        "monetary policy",
    ];
    if HIGH.iter().any(|k| t.contains(k)) {
        "high"
    } else if ["sentiment", "confidence", "sales", "claims"]
        .iter()
        .any(|k| t.contains(k))
    {
        "medium"
    } else {
        "low"
    }
}

fn map_rows(raw: &Value) -> Vec<Value> {
    let rows: &[Value] = if let Some(arr) = raw.as_array() {
        arr
    } else if let Some(arr) = raw.get("data").and_then(Value::as_array) {
        arr
    } else {
        return Vec::new();
    };
    let mut mapped: Vec<(i64, Value)> = Vec::new();
    for (index, row_value) in rows.iter().enumerate() {
        let Some(row) = row_value.as_object() else {
            continue;
        };
        let title = match nullish(row, &["event", "title", "Event"]) {
            Some(v) => js_string(Some(v)),
            None => "Release".to_string(),
        };
        let date_raw = nullish(row, &["date", "datetime", "DateTime", "time", "Date"]);
        if !js_truthy(date_raw) {
            continue;
        }
        let date_text = js_string(date_raw);
        let Some(ts) = parse_ms(&date_text) else {
            continue;
        };
        let id = match row.get("id").filter(|v| !v.is_null()) {
            Some(v) => js_string(Some(v)),
            None => format!("{ts}-{index}"),
        };
        let country = match nullish(row, &["country", "Country", "region"]) {
            Some(v) => js_string(Some(v)),
            None => "\u{2014}".to_string(),
        };
        let raw_imp = nullish(row, &["importance", "impact"]);
        let imp_text = raw_imp
            .map(|v| js_string(Some(v)))
            .unwrap_or_else(|| "undefined".to_string())
            .to_lowercase();
        let importance = if matches!(imp_text.as_str(), "high" | "medium" | "low") {
            imp_text
        } else {
            classify_importance(&title).to_string()
        };
        let actual = opt_string(nullish(row, &["actual", "Actual", "actual_value"]));
        let forecast = opt_string(nullish(
            row,
            &["forecast", "Forecast", "forecast_value", "consensus"],
        ));
        let previous = opt_string(nullish(row, &["previous", "Previous", "previous_value"]));
        let event = json!({
            "id": id,
            "date": iso_from_ms(ts),
            "time": null,
            "country": country,
            "title": title,
            "importance": importance,
            "actual": actual,
            "forecast": forecast,
            "previous": previous,
            "confirmed": true,
            "source": "mirror",
            "url": null,
        });
        mapped.push((ts, event));
    }
    mapped.sort_by_key(|(ts, _)| *ts);
    mapped.into_iter().map(|(_, e)| e).collect()
}

/* ------------------------------------------------------------ official parse helper */

async fn parse_official_html(
    root: &Path,
    kind: &str,
    url: &str,
    meta_json: Option<&str>,
    html: &str,
) -> Result<Vec<Value>, String> {
    let script = root.join("scripts").join("econ_calendar_parse.py");
    if !script.exists() {
        return Err("calendar parser helper missing".to_string());
    }
    let mut last_err = "Python not found".to_string();
    for candidate in python_candidates(root) {
        let mut cmd = tokio::process::Command::new(&candidate);
        cmd.arg(&script)
            .arg(kind)
            .arg(url)
            .arg(meta_json.unwrap_or(""))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => {
                last_err = err.to_string();
                continue;
            }
        };
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(html.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }
        let output = match tokio::time::timeout(Duration::from_secs(20), child.wait_with_output()).await
        {
            Ok(Ok(output)) => output,
            Ok(Err(err)) => {
                last_err = err.to_string();
                continue;
            }
            Err(_) => {
                last_err = "calendar parser timed out".to_string();
                continue;
            }
        };
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            last_err = if stderr.trim().is_empty() {
                "calendar parser failed".to_string()
            } else {
                stderr.trim().chars().take(200).collect()
            };
            continue;
        }
        let parsed: Value = match serde_json::from_slice(&output.stdout) {
            Ok(v) => v,
            Err(_) => {
                last_err = "calendar parser returned invalid JSON".to_string();
                continue;
            }
        };
        if let Some(err) = parsed.get("__error").and_then(Value::as_str) {
            return Err(err.to_string());
        }
        if let Some(arr) = parsed.as_array() {
            return Ok(arr.clone());
        }
        return Err("calendar parser returned unexpected shape".to_string());
    }
    Err(last_err)
}

/* ------------------------------------------------------------ official schedules */

fn official_cache() -> &'static Mutex<HashMap<String, (i64, Vec<Value>)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (i64, Vec<Value>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache_get(key: &str) -> Option<Vec<Value>> {
    let guard = official_cache().lock().unwrap_or_else(|e| e.into_inner());
    let (at, events) = guard.get(key)?;
    if now_ms() - *at < OFFICIAL_CACHE_TTL_MS {
        Some(events.clone())
    } else {
        None
    }
}

fn cache_set(key: &str, events: Vec<Value>) {
    let mut guard = official_cache().lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() >= 128 && !guard.contains_key(key) {
        guard.clear();
    }
    guard.insert(key.to_string(), (now_ms(), events));
}

async fn fetch_html(url: &str, timeout_ms: u64, max_bytes: usize) -> Result<String, String> {
    let res = safe_get(
        url,
        timeout_ms,
        max_bytes,
        &[("user-agent", OUTBOUND_USER_AGENT)],
    )
    .await?;
    if (200..300).contains(&res.status) {
        Ok(res.text)
    } else {
        Err(format!("HTTP {}", res.status))
    }
}

async fn fetch_single_adapter(
    root: &Path,
    cache_key: &str,
    kind: &str,
    url: &str,
    display: &str,
    timeout_ms: u64,
    max_bytes: usize,
    meta_json: Option<&str>,
    empty_error: &str,
) -> Result<Vec<Value>, String> {
    if let Some(cached) = cache_get(cache_key) {
        return Ok(cached);
    }
    let html = match fetch_html(url, timeout_ms, max_bytes).await {
        Ok(html) => html,
        Err(err) => {
            if let Some(code) = err.strip_prefix("HTTP ") {
                return Err(format!("{display} HTTP {code}"));
            }
            return Err(err);
        }
    };
    let events = parse_official_html(root, kind, url, meta_json, &html).await?;
    if events.is_empty() {
        return Err(empty_error.to_string());
    }
    cache_set(cache_key, events.clone());
    Ok(events)
}

async fn fetch_bls_schedules(root: &Path) -> Result<Vec<Value>, String> {
    if let Some(cached) = cache_get("bls") {
        return Ok(cached);
    }
    let tasks = BLS_SOURCES.iter().map(|(id, title, importance, page)| {
        let url = format!("{BLS_BASE}/{page}.htm");
        let meta = json!({"title": title, "importance": importance}).to_string();
        async move {
            let html = fetch_html(&url, 10_000, 3 * 1024 * 1024).await?;
            let events = parse_official_html(root, "bls", &url, Some(&meta), &html).await?;
            let _ = id;
            Ok::<Vec<Value>, String>(events)
        }
    });
    let settled = join_all(tasks).await;
    let mut events: Vec<Value> = Vec::new();
    for result in settled {
        if let Ok(mut list) = result {
            events.append(&mut list);
        }
    }
    let events = dedupe_official(events);
    if events.is_empty() {
        return Err("every BLS schedule page failed or returned no rows".to_string());
    }
    cache_set("bls", events.clone());
    Ok(events)
}

fn dedupe_official(events: Vec<Value>) -> Vec<Value> {
    let mut seen: Vec<String> = Vec::new();
    let mut out: Vec<Value> = Vec::new();
    for event in events {
        let title = event.get("title").and_then(Value::as_str).unwrap_or("");
        let date = event.get("date").and_then(Value::as_str).unwrap_or("");
        let key = format!("{title}|{date}");
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push(event);
    }
    out.sort_by(|a, b| {
        let ad = a.get("date").and_then(Value::as_str).unwrap_or("");
        let bd = b.get("date").and_then(Value::as_str).unwrap_or("");
        ad.cmp(bd)
    });
    out
}

pub(crate) async fn fetch_economic_calendar(root: &Path) -> Value {
    let mut warnings: Vec<String> = Vec::new();
    let mut mirror: Vec<Value> = Vec::new();
    match safe_get(FINCEPT_URL, 15_000, 8 * 1024 * 1024, &[("Accept", "application/json")]).await {
        Ok(res) => {
            if (200..300).contains(&res.status) {
                match serde_json::from_str::<Value>(&res.text) {
                    Ok(raw) => mirror = map_rows(&raw),
                    Err(err) => {
                        warnings.push(format!("calendar mirror failed: {err}"));
                    }
                }
            } else {
                warnings.push(format!("calendar mirror HTTP {}", res.status));
            }
        }
        Err(err) => {
            warnings.push(format!("calendar mirror failed: {err}"));
        }
    }

    let mut schedule_events: Vec<Value> = Vec::new();
    let fomc = fetch_single_adapter(
        root,
        "fomc",
        "fomc",
        FOMC_URL,
        "FOMC calendar",
        10_000,
        4 * 1024 * 1024,
        None,
        "FOMC calendar page contained no parseable meeting dates",
    );
    let bls = fetch_bls_schedules(root);
    let bea = fetch_single_adapter(
        root,
        "bea",
        "bea",
        BEA_URL,
        "BEA",
        10_000,
        3 * 1024 * 1024,
        None,
        "BEA schedule had no parseable GDP/PCE rows",
    );
    let ecb = fetch_single_adapter(
        root,
        "ecb",
        "ecb",
        ECB_URL,
        "ECB",
        10_000,
        4 * 1024 * 1024,
        None,
        "ECB calendar had no parseable monetary-policy dates",
    );
    let boe = fetch_single_adapter(
        root,
        "boe",
        "boe",
        BOE_URL,
        "BoE",
        10_000,
        4 * 1024 * 1024,
        None,
        "BoE page had no parseable MPC dates",
    );
    let boj = fetch_single_adapter(
        root,
        "boj",
        "boj",
        BOJ_URL,
        "BoJ",
        10_000,
        3 * 1024 * 1024,
        None,
        "BoJ page had no parseable MPM dates",
    );
    let census = fetch_single_adapter(
        root,
        "census-retail",
        "census",
        CENSUS_URL,
        "Census",
        10_000,
        3 * 1024 * 1024,
        None,
        "Census retail schedule had no parseable rows",
    );
    let (r_fomc, r_bls, r_bea, r_ecb, r_boe, r_boj, r_census) =
        tokio::join!(fomc, bls, bea, ecb, boe, boj, census);
    for (id, result) in [
        ("fomc", r_fomc),
        ("bls", r_bls),
        ("bea", r_bea),
        ("ecb", r_ecb),
        ("boe", r_boe),
        ("boj", r_boj),
        ("census-retail", r_census),
    ] {
        match result {
            Ok(mut list) => schedule_events.append(&mut list),
            Err(err) => warnings.push(format!("{id} schedule failed: {err}")),
        }
    }
    let schedule_events = dedupe_official(schedule_events);

    let cutoff = now_ms() - 24 * 60 * 60 * 1000;
    let mut official: Vec<Value> = Vec::new();
    for m in schedule_events {
        let date = m.get("date").and_then(Value::as_str).unwrap_or("").to_string();
        let ts = parse_ms(&date).unwrap_or(0);
        if ts < cutoff {
            continue;
        }
        let country = m.get("country").and_then(Value::as_str).unwrap_or("").to_string();
        let title = m.get("title").and_then(Value::as_str).unwrap_or("").to_string();
        let slug = slugify_title(&title);
        let id = format!("official-{country}-{date}-{slug}");
        official.push(json!({
            "id": id,
            "date": date,
            "time": m.get("time").cloned().unwrap_or(Value::Null),
            "country": country,
            "title": title,
            "importance": m.get("importance").cloned().unwrap_or(json!("high")),
            "actual": null,
            "forecast": null,
            "previous": null,
            "confirmed": m.get("confirmed").cloned().unwrap_or(json!(true)),
            "source": "official",
            "url": m.get("url").cloned().unwrap_or(Value::Null),
        }));
    }

    if mirror.is_empty() && official.is_empty() {
        return json!({"events": [], "source": "unavailable", "warnings": warnings});
    }
    let source = if !mirror.is_empty() && !official.is_empty() {
        "mirror+official"
    } else if !mirror.is_empty() {
        "mirror"
    } else {
        "official"
    };
    let events = merge_official_events(mirror, official);
    json!({"events": events, "source": source, "warnings": warnings})
}

fn slugify_title(title: &str) -> String {
    let lower = title.to_lowercase();
    let mut out = String::new();
    let mut last_dash = false;
    for c in lower.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    // JS replace(/[^a-z0-9]+/g, "-") keeps leading/trailing dashes; our loop
    // collapses runs the same way but trims nothing.
    out
}

/* ------------------------------------------------------------ merge */

fn family(title: &str) -> Option<&'static str> {
    let t = title.to_lowercase();
    if t.contains("fomc") || t.contains("federal open market") || t.contains("federal reserve") {
        return Some("fomc");
    }
    if t.contains("consumer price") || has_word(&t, "cpi") {
        return Some("cpi");
    }
    if t.contains("nonfarm")
        || t.contains("non-farm")
        || t.contains("payroll")
        || t.contains("employment situation")
        || has_word(&t, "nfp")
    {
        return Some("nfp");
    }
    if t.contains("gross domestic") || has_word(&t, "gdp") {
        return Some("gdp");
    }
    if t.contains("personal income") || t.contains("personal consumption") || has_word(&t, "pce") {
        return Some("pce");
    }
    if has_word(&t, "ecb") || t.contains("european central bank") {
        return Some("ecb");
    }
    if has_word(&t, "boe") || t.contains("bank of england") {
        return Some("boe");
    }
    if has_word(&t, "boj") || t.contains("bank of japan") {
        return Some("boj");
    }
    None
}

fn same_release(a: &str, b: &str) -> bool {
    match (family(a), family(b)) {
        (Some(fa), Some(fb)) => fa == fb,
        _ => a.to_lowercase() == b.to_lowercase(),
    }
}

fn day_distance(a: &str, b: &str) -> f64 {
    match (parse_ms(a), parse_ms(b)) {
        (Some(ta), Some(tb)) => (ta - tb).abs() as f64 / 86_400_000.0,
        _ => f64::INFINITY,
    }
}

fn merge_official_events(mut merged: Vec<Value>, official: Vec<Value>) -> Vec<Value> {
    for event in official {
        let e_date = event.get("date").and_then(Value::as_str).unwrap_or("");
        let e_title = event.get("title").and_then(Value::as_str).unwrap_or("");
        let found = merged.iter().position(|candidate| {
            let c_date = candidate.get("date").and_then(Value::as_str).unwrap_or("");
            let c_title = candidate.get("title").and_then(Value::as_str).unwrap_or("");
            same_release(c_title, e_title) && day_distance(c_date, e_date) <= 4.0
        });
        if let Some(index) = found {
            let mut next = merged[index].as_object().cloned().unwrap_or_default();
            next.insert("date".into(), event.get("date").cloned().unwrap_or(Value::Null));
            if let Some(time) = event.get("time").filter(|v| !v.is_null()) {
                next.insert("time".into(), time.clone());
            }
            next.insert(
                "confirmed".into(),
                event.get("confirmed").cloned().unwrap_or(Value::Null),
            );
            next.insert("source".into(), json!("official"));
            if let Some(url) = event.get("url").filter(|v| !v.is_null()) {
                next.insert("url".into(), url.clone());
            }
            merged[index] = Value::Object(next);
        } else {
            merged.push(event);
        }
    }
    merged.sort_by(|a, b| {
        let ad = parse_ms(a.get("date").and_then(Value::as_str).unwrap_or("")).unwrap_or(0);
        let bd = parse_ms(b.get("date").and_then(Value::as_str).unwrap_or("")).unwrap_or(0);
        ad.cmp(&bd)
    });
    merged
}

/* ------------------------------------------------------------ filtering */

pub(crate) fn filter_upcoming(
    events: &[Value],
    now: i64,
    days: Option<f64>,
    past: bool,
) -> Vec<Value> {
    let span = match days {
        Some(d) if d > 0.0 => d * 86_400_000.0,
        _ => f64::INFINITY,
    };
    let now_f = now as f64;
    let mut kept: Vec<(i64, Value)> = Vec::new();
    for event in events {
        let Some(date) = event.get("date").and_then(Value::as_str) else {
            continue;
        };
        let Some(ts) = parse_ms(date) else {
            continue;
        };
        let tsf = ts as f64;
        let keep = if past {
            tsf <= now_f && tsf >= now_f - span
        } else {
            tsf >= now_f - 12.0 * 3_600_000.0 && tsf <= now_f + span
        };
        if keep {
            kept.push((ts, event.clone()));
        }
    }
    if past {
        kept.sort_by(|a, b| b.0.cmp(&a.0));
    } else {
        kept.sort_by(|a, b| a.0.cmp(&b.0));
    }
    kept.into_iter().map(|(_, e)| e).collect()
}

/* ------------------------------------------------------------ state cache */

pub(crate) async fn read_last_good(pool: &sqlx::SqlitePool, name: &str) -> Option<Value> {
    let key = format!("{LAST_GOOD_PREFIX}{name}");
    let raw: Option<String> = sqlx::query_scalar("SELECT value FROM SystemConfig WHERE key = ?1")
        .bind(&key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    let raw = raw.filter(|v| !v.is_empty())?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    let obj = parsed.as_object()?;
    if obj.get("savedAt").and_then(Value::as_str).is_none() {
        return None;
    }
    if !obj.contains_key("data") {
        return None;
    }
    Some(parsed)
}

pub(crate) async fn write_last_good(pool: &sqlx::SqlitePool, name: &str, data: &Value) {
    let key = format!("{LAST_GOOD_PREFIX}{name}");
    let value = json!({"savedAt": iso_from_ms(now_ms()), "data": data}).to_string();
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(&key)
    .bind(&value)
    .execute(pool)
    .await;
}

pub(crate) async fn finalize_calendar(pool: &sqlx::SqlitePool, data: Value) -> Value {
    let has_events = data
        .get("events")
        .and_then(Value::as_array)
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    if has_events {
        write_last_good(pool, "calendar", &data).await;
        return data;
    }
    if let Some(last) = read_last_good(pool, "calendar").await {
        let last_data = last.get("data");
        let last_has_events = last_data
            .and_then(|d| d.get("events"))
            .and_then(Value::as_array)
            .map(|a| !a.is_empty())
            .unwrap_or(false);
        if last_has_events {
            let mut obj = last_data
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            obj.insert("source".into(), json!("cached"));
            let mut warnings: Vec<Value> = data
                .get("warnings")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let saved_at = last.get("savedAt").and_then(Value::as_str).unwrap_or("");
            let date_part: String = saved_at.chars().take(10).collect();
            warnings.push(json!(format!("serving last good calendar from {date_part}")));
            obj.insert("warnings".into(), Value::Array(warnings));
            return Value::Object(obj);
        }
    }
    data
}

fn format_last_good_calendar(last: &Value) -> Option<Value> {
    let last_data = last.get("data")?;
    let last_has_events = last_data
        .get("events")
        .and_then(Value::as_array)
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    if !last_has_events {
        return None;
    }
    let mut obj = last_data.as_object()?.clone();
    obj.insert("source".into(), json!("cached"));
    let saved_at = last.get("savedAt").and_then(Value::as_str).unwrap_or("");
    let date_part: String = saved_at.chars().take(10).collect();
    let mut warnings = obj
        .get("warnings")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if !date_part.is_empty() {
        warnings.push(json!(format!("serving last good calendar from {date_part}")));
    }
    obj.insert("warnings".into(), Value::Array(warnings));
    Some(Value::Object(obj))
}

/* ------------------------------------------------------------ route */

fn calendar_cache() -> &'static Mutex<Option<(i64, Value)>> {
    static CACHE: OnceLock<Mutex<Option<(i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn rebuild_flag() -> &'static AtomicBool {
    static FLAG: AtomicBool = AtomicBool::new(false);
    &FLAG
}

fn resolve_root(root: &Path) -> PathBuf {
    if root.join("scripts").join("econ_calendar_parse.py").exists() {
        root.to_path_buf()
    } else {
        repo_root_fallback()
    }
}

/// Pre-hydrate the in-memory calendar cache from `SystemConfig` on boot so the
/// very first `/api/economics/calendar`, `/api/regime`, or `/api/news/alerts`
/// request returns immediately without blocking on 15 live scrapes.
pub async fn warm_calendar_from_db(pool: &sqlx::SqlitePool) {
    if calendar_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_some()
    {
        return;
    }
    if let Some(last) = read_last_good(pool, "calendar").await {
        if let Some(data) = format_last_good_calendar(&last) {
            // Mark timestamp as 0 so the first consumer serves cached data and
            // triggers a single background refresh.
            *calendar_cache().lock().unwrap_or_else(|e| e.into_inner()) = Some((0, data));
        }
    }
}

fn start_background_rebuild(db: &JddsDb, root: &Path) {
    if rebuild_flag().swap(true, Ordering::SeqCst) {
        return;
    }
    let db = db.clone();
    let root = resolve_root(root);
    tokio::spawn(async move {
        let fresh = fetch_economic_calendar(&root).await;
        let data = finalize_calendar(db.pool(), fresh).await;
        *calendar_cache().lock().unwrap_or_else(|e| e.into_inner()) = Some((now_ms(), data));
        rebuild_flag().store(false, Ordering::SeqCst);
    });
}

/// Shared SQLite-backed SWR entry point used by `/api/economics/calendar`,
/// `/api/regime`, and `/api/news/alerts` so cold boot never triggers duplicate
/// 15-site scrapes or blocks on Python HTML parsing.
pub(crate) async fn get_calendar_cached(db: &JddsDb, root: &Path, force: bool) -> Value {
    if !force {
        if let Some((at, data)) = calendar_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        {
            if now_ms() - at < TTL_MS {
                return data;
            }
            start_background_rebuild(db, root);
            return data;
        }
        if let Some(last) = read_last_good(db.pool(), "calendar").await {
            if let Some(data) = format_last_good_calendar(&last) {
                *calendar_cache().lock().unwrap_or_else(|e| e.into_inner()) =
                    Some((0, data.clone()));
                start_background_rebuild(db, root);
                return data;
            }
        }
    }
    let resolved = resolve_root(root);
    let fresh = fetch_economic_calendar(&resolved).await;
    let data = finalize_calendar(db.pool(), fresh).await;
    *calendar_cache().lock().unwrap_or_else(|e| e.into_inner()) = Some((now_ms(), data.clone()));
    data
}

fn respond(mut data: Value, days: Option<f64>, past: bool) -> Value {
    let events = data
        .get("events")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let filtered = filter_upcoming(&events, now_ms(), days, past);
    let obj = data.as_object_mut();
    if let Some(obj) = obj {
        obj.insert("events".into(), Value::Array(filtered));
        obj.insert(
            "days".into(),
            match days {
                Some(d) => value_from_f64(d),
                None => json!("all"),
            },
        );
        obj.insert("past".into(), json!(past));
    }
    data
}

async fn get_calendar(
    State(state): State<EconCalendarState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let raw_days = query.get("days");
    let force = query.get("refresh").map(|s| s == "1").unwrap_or(false);
    let past = query.get("past").map(|s| s == "1").unwrap_or(false);
    let days: Option<f64> = match raw_days {
        None => Some(30.0),
        Some(raw) if raw == "all" || raw == "0" => None,
        Some(raw) => match js_number_string(raw) {
            Some(v) if v.is_finite() && v > 0.0 && v <= 365.0 => Some(v),
            _ => Some(30.0),
        },
    };

    let root = current_root(&state);
    let data = get_calendar_cached(&state.db, &root, force).await;
    Json(respond(data, days, past)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_root() -> PathBuf {
        repo_root_fallback()
    }

    #[tokio::test]
    async fn parses_official_schedule_fixtures_like_typescript_adapters() {
        let root = test_root();

        let fomc_html = r#"
        <div class="panel panel-default">
          <div class="panel-heading"><h4><a id="42828">2026 FOMC Meetings</a></h4></div>
          <div class="row fomc-meeting">
            <div class="fomc-meeting__month"><strong>January</strong></div>
            <div class="fomc-meeting__date">27-28</div>
          </div>
          <div class="fomc-meeting--shaded row fomc-meeting">
            <div class="fomc-meeting__month"><strong>March</strong></div>
            <div class="fomc-meeting__date">17-18*</div>
          </div>
          <div class="row fomc-meeting">
            <div class="fomc-meeting__month"><strong>April</strong></div>
            <div class="fomc-meeting__date">28-29</div>
          </div>
          <div class="row fomc-meeting">
            <div class="fomc-meeting__month"><strong>August</strong></div>
            <div class="fomc-meeting__date">22 (notation vote)</div>
          </div>
        </div>
        <div class="panel panel-default">
          <div class="panel-heading"><h4><a id="45694">2027 FOMC Meetings</a></h4></div>
          <div class="row fomc-meeting">
            <div class="fomc-meeting__month"><strong>January</strong></div>
            <div class="fomc-meeting__date">26-27</div>
          </div>
        </div>
        <div class="panel panel-default">
          <div class="panel-heading"><h4><a>Other panel</a></h4></div>
          <div class="row fomc-meeting">
            <div class="fomc-meeting__month"><strong>January</strong></div>
            <div class="fomc-meeting__date">1-2</div>
          </div>
        </div>"#;
        let events = parse_official_html(&root, "fomc", "u", None, fomc_html)
            .await
            .unwrap();
        let dates: Vec<&str> = events.iter().filter_map(|e| e["date"].as_str()).collect();
        assert_eq!(dates, vec!["2026-01-28", "2026-03-18", "2026-04-29", "2027-01-27"]);
        assert_eq!(events[0]["title"], "FOMC Interest Rate Decision");
        assert_eq!(events[0]["confirmed"], true);
        assert_eq!(events[1]["confirmed"], false);

        let bls_html = r#"
          <table class="release-list"><thead><tr><th>Reference Month</th><th>Release Date</th><th>Release Time</th></tr></thead>
          <tbody>
            <tr><td>October 2026</td><td>Nov. 10, 2026</td><td>08:30 AM</td></tr>
            <tr><td>November 2026</td><td>Dec. 10, 2026</td><td>08:30 AM</td></tr>
          </tbody></table>"#;
        let meta = json!({"title": "US Consumer Price Index (CPI)", "importance": "high"}).to_string();
        let events = parse_official_html(&root, "bls", "https://www.bls.gov/x", Some(&meta), bls_html)
            .await
            .unwrap();
        let dates: Vec<&str> = events.iter().filter_map(|e| e["date"].as_str()).collect();
        assert_eq!(dates, vec!["2026-11-10", "2026-12-10"]);
        assert_eq!(events[0]["time"], "08:30 AM ET");
        assert_eq!(events[0]["country"], "US");

        let bea_html = r#"
          <table id="release-schedule-table"><thead><tr><th>Year 2026</th><th></th><th>Release</th></tr></thead>
          <tbody>
            <tr><td class="scheduled-date"><div class="release-date">November 17</div><small class="text-muted">10:00 AM</small></td><td></td><td class="release-title">Experimental Statistics, 2024</td></tr>
            <tr><td class="scheduled-date"><div class="release-date">November 25</div><small class="text-muted">8:30 AM</small></td><td></td><td class="release-title">Gross Domestic Product, 3rd Quarter 2026 (Second Estimate)</td></tr>
            <tr><td class="scheduled-date"><div class="release-date">December 23</div><small class="text-muted">8:30 AM</small></td><td></td><td class="release-title">Personal Income and Outlays, November 2026</td></tr>
          </tbody></table>"#;
        let events = parse_official_html(&root, "bea", BEA_URL, None, bea_html)
            .await
            .unwrap();
        let titles: Vec<&str> = events.iter().filter_map(|e| e["title"].as_str()).collect();
        assert_eq!(titles, vec!["US GDP Release", "US PCE Inflation"]);
        let dates: Vec<&str> = events.iter().filter_map(|e| e["date"].as_str()).collect();
        assert_eq!(dates, vec!["2026-11-25", "2026-12-23"]);

        let ecb_html = r#"
          <dl>
            <dt>25/11/2026</dt><dd>Governing Council of the ECB: non-monetary policy meeting (in Frankfurt)<br></dd>
            <dt>16/12/2026</dt><dd>Governing Council of the ECB: monetary policy meeting in Frankfurt (Day 1)<br></dd>
            <dt>17/12/2026</dt><dd>Governing Council of the ECB: monetary policy meeting in Frankfurt (Day 2), followed by press conference<br></dd>
          </dl>"#;
        let events = parse_official_html(&root, "ecb", ECB_URL, None, ecb_html)
            .await
            .unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["date"], "2026-12-17");
        assert_eq!(events[0]["country"], "EU");

        let boe_html = r#"
          <h2>2026 confirmed dates</h2>
          <table><tbody>
            <tr><td>Thursday 5 February</td><td>February MPC Summary and minutes</td></tr>
            <tr><td>Thursday&nbsp;17 December</td><td>December MPC Summary and minutes</td></tr>
          </tbody></table>
          <h2>2027 confirmed dates</h2>
          <table><tbody>
            <tr><td>Thursday 4 February</td><td>February MPC Summary and minutes</td></tr>
          </tbody></table>"#;
        let events = parse_official_html(&root, "boe", BOE_URL, None, boe_html)
            .await
            .unwrap();
        let dates: Vec<&str> = events.iter().filter_map(|e| e["date"].as_str()).collect();
        assert_eq!(dates, vec!["2026-02-05", "2026-12-17", "2027-02-04"]);
        assert!(events.iter().all(|e| e["confirmed"] == true));

        let census_html = r#"
          <table><tbody>
            <tr><td><strong>Data Month</strong></td><td><strong>Release Date at 8:30 am</strong></td></tr>
            <tr><td>October 2026</td><td>November 17, 2026</td></tr>
            <tr><td>November 2026</td><td>December 16, 2026</td></tr>
          </tbody></table>"#;
        let events = parse_official_html(&root, "census", CENSUS_URL, None, census_html)
            .await
            .unwrap();
        let dates: Vec<&str> = events.iter().filter_map(|e| e["date"].as_str()).collect();
        assert_eq!(dates, vec!["2026-11-17", "2026-12-16"]);
        assert_eq!(events[0]["title"], "US Advance Retail Sales");

        let boj_html = r#"
          <h2 id="p2026">2026</h2>
          <table><tbody>
            <tr><td><a href="/k260123a.pdf">Jan. 22 (Thurs.), 23 (Fri.) [PDF]</a></td><td></td></tr>
            <tr><td><a href="/k260319a.pdf">Mar. 18 (Wed.), 19 (Thurs.) [PDF]</a></td><td></td></tr>
          </tbody></table>
          <h2 id="p2027">2027</h2>
          <table><tbody>
            <tr><td><a href="/k270122a.pdf">Jan. 21 (Thurs.), 22 (Fri.) [PDF]</a></td><td></td></tr>
          </tbody></table>"#;
        let events = parse_official_html(&root, "boj", BOJ_URL, None, boj_html)
            .await
            .unwrap();
        let dates: Vec<&str> = events.iter().filter_map(|e| e["date"].as_str()).collect();
        assert_eq!(dates, vec!["2026-01-23", "2026-03-19", "2027-01-22"]);
        assert!(events[0]["time"].is_null());
    }

    #[test]
    fn maps_mirror_rows_merges_official_and_filters_windows() {
        let raw = json!([
            {"event": "CPI y/y", "date": "2026-12-20T12:30:00Z", "country": "US", "importance": "High", "actual": "3.1", "forecast": "3.0", "previous": "3.2"},
            {"date": "not-a-date", "event": "Bad row"},
            "not-an-object"
        ]);
        let mirror = map_rows(&raw);
        assert_eq!(mirror.len(), 1);
        assert_eq!(mirror[0]["title"], "CPI y/y");
        assert_eq!(mirror[0]["importance"], "high");
        assert_eq!(mirror[0]["actual"], "3.1");
        assert_eq!(mirror[0]["source"], "mirror");
        assert_eq!(mirror[0]["confirmed"], true);

        let fallback = map_rows(&json!({"data": [{"title": "Consumer sentiment", "datetime": "2026-12-21"}]}));
        assert_eq!(fallback.len(), 1);
        assert_eq!(fallback[0]["importance"], "medium");
        assert_eq!(fallback[0]["country"], "\u{2014}");
        assert_eq!(fallback[0]["url"], Value::Null);

        let official = vec![json!({
            "id": "official-US-2026-12-21-cpi", "date": "2026-12-21", "time": "08:30 ET",
            "country": "US", "title": "US Consumer Price Index (CPI)", "importance": "high",
            "actual": null, "forecast": null, "previous": null, "confirmed": false,
            "source": "official", "url": "https://bls.gov/x"
        })];
        let merged = merge_official_events(mirror, official);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0]["date"], "2026-12-21");
        assert_eq!(merged[0]["time"], "08:30 ET");
        assert_eq!(merged[0]["source"], "official");
        assert_eq!(merged[0]["confirmed"], false);
        assert_eq!(merged[0]["actual"], "3.1");
        assert_eq!(merged[0]["url"], "https://bls.gov/x");

        let now = parse_ms("2026-12-20T12:00:00Z").unwrap();
        let events = vec![
            json!({"id": "earlier", "date": "2026-12-19T12:00:00Z"}),
            json!({"id": "past12", "date": "2026-12-20T06:00:00Z"}),
            json!({"id": "soon", "date": "2026-12-20T18:00:00Z"}),
            json!({"id": "later", "date": "2026-12-28T12:00:00Z"}),
            json!({"id": "far", "date": "2027-02-28T12:00:00Z"}),
        ];
        let upcoming = filter_upcoming(&events, now, Some(30.0), false);
        let ids: Vec<&str> = upcoming.iter().filter_map(|e| e["id"].as_str()).collect();
        assert_eq!(ids, vec!["past12", "soon", "later"]); // 12h grace keeps past12
        let past = filter_upcoming(&events, now, Some(30.0), true);
        let ids: Vec<&str> = past.iter().filter_map(|e| e["id"].as_str()).collect();
        assert_eq!(ids, vec!["past12", "earlier"]);
    }

    #[tokio::test]
    async fn last_good_cache_roundtrips_and_finalize_falls_back_marked_cached() {
        let path = std::env::temp_dir().join(format!(
            "be-econ-calendar-test-{}-{}.db",
            std::process::id(),
            now_ms()
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        let pool = db.pool();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)")
            .execute(pool)
            .await
            .unwrap();
        let state = EconCalendarState {
            db: db.clone(),
            root: test_root(),
        };
        let fresh = json!({
            "events": [{"id": "fresh", "date": "2026-12-21T00:00:00.000Z"}],
            "source": "mirror",
            "warnings": []
        });
        let out = finalize_calendar(state.db.pool(), fresh.clone()).await;
        assert_eq!(out["source"], "mirror");
        let stored = read_last_good(pool, "calendar").await.unwrap();
        assert_eq!(stored["data"]["events"][0]["id"], "fresh");

        let empty = json!({"events": [], "source": "unavailable", "warnings": ["mirror down"]});
        let cached = finalize_calendar(state.db.pool(), empty).await;
        assert_eq!(cached["source"], "cached");
        assert_eq!(cached["events"][0]["id"], "fresh");
        let warnings = cached["warnings"].as_array().unwrap();
        assert!(warnings.iter().any(|w| w.as_str().unwrap().starts_with("serving last good calendar from ")));

        let shape = respond(cached, Some(30.0), false);
        assert_eq!(shape["days"], 30);
        assert_eq!(shape["past"], false);
        let all_past = respond(shape, None, true);
        assert_eq!(all_past["days"], "all");
        assert_eq!(all_past["past"], true);

        pool.close().await;
        let _ = std::fs::remove_file(path);
    }
}
