//! Native public-data routes:
//! - `GET /api/investor-eye/satellites` — CelesTrak TLE groups (2h cache).
//! - `GET /api/earnings` — Alpha Vantage CSV with keyless Nasdaq fallback (6h cache).

use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Mutex as StdMutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::State;
use axum::http::{header, HeaderValue};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use be_secrets::SecretVault;
use futures_util::future::join_all;
use serde_json::{json, Value};

const EARNINGS_PERSIST_KEY: &str = "api_cache:earnings";
const SATELLITES_PERSIST_KEY: &str = "api_cache:satellites";
const REFRESH_FAILURE_BACKOFF_MS: i64 = 5 * 60 * 1000;
static EARNINGS_REBUILDING: AtomicBool = AtomicBool::new(false);
static SATELLITES_REBUILDING: AtomicBool = AtomicBool::new(false);
static EARNINGS_LAST_FAIL_MS: AtomicI64 = AtomicI64::new(0);
static SATELLITES_LAST_FAIL_MS: AtomicI64 = AtomicI64::new(0);

const SATELLITE_ATTRIBUTION: &str =
    "TLEs: CelesTrak (celestrak.org). Propagation: SGP4 via satellite.js.";
const SATELLITE_DISCLAIMER: &str =
    "Orbital positions are approximate (TLE mean elements, SGP4 drift). This is not a sensor feed or a collision warning.";

#[derive(Clone)]
struct PublicDataState {
    db: JddsDb,
    vault: SecretVault,
}

pub fn build_public_data_router(db: JddsDb, vault: SecretVault) -> Router {
    Router::new()
        .route("/api/investor-eye/satellites", get(get_satellites))
        .route("/api/earnings", get(get_earnings))
        .with_state(PublicDataState { db, vault })
}

async fn load_persisted_json(pool: &sqlx::SqlitePool, key: &str) -> Option<Value> {
    let raw: Option<String> = sqlx::query_scalar("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    serde_json::from_str::<Value>(&raw?).ok()
}

async fn persist_json(pool: &sqlx::SqlitePool, key: &str, data: &Value) {
    let value = data.to_string();
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(value)
    .execute(pool)
    .await;
}

/// Pre-hydrate earnings & satellite caches from `SystemConfig` on boot.
pub async fn warm_public_data_from_db(pool: &sqlx::SqlitePool) {
    let earnings_empty = earnings_cache().lock().map(|g| g.is_none()).unwrap_or(false);
    if earnings_empty {
        if let Some(data) = load_persisted_json(pool, EARNINGS_PERSIST_KEY).await {
            if data.get("source").and_then(Value::as_str) != Some("unavailable") {
                if let Ok(mut guard) = earnings_cache().lock() {
                    if guard.is_none() {
                        *guard = Some((0, data));
                    }
                }
            }
        }
    }
    let satellites_empty = satellite_cache().lock().map(|g| g.is_none()).unwrap_or(false);
    if satellites_empty {
        if let Some(data) = load_persisted_json(pool, SATELLITES_PERSIST_KEY).await {
            if data.get("status").and_then(Value::as_str) == Some("ok") {
                if let Ok(mut guard) = satellite_cache().lock() {
                    if guard.is_none() {
                        *guard = Some((0, data));
                    }
                }
            }
        }
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn civil_from_days(z_raw: i64) -> (i64, i64, i64) {
    let z = z_raw + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

fn iso_from_ms(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn iso_now() -> String {
    iso_from_ms(now_ms())
}

/* ------------------------------------------------------------ satellites */

struct GroupSpec {
    group: &'static str,
    category: &'static str,
    limit: usize,
}

const SATELLITE_GROUPS: [GroupSpec; 6] = [
    GroupSpec { group: "stations", category: "stations", limit: 24 },
    GroupSpec { group: "gps-ops", category: "gps", limit: 31 },
    GroupSpec { group: "weather", category: "weather", limit: 30 },
    GroupSpec { group: "science", category: "science", limit: 40 },
    GroupSpec { group: "geo", category: "comms", limit: 40 },
    GroupSpec { group: "starlink", category: "comms", limit: 80 },
];

fn parse_tle(text: &str, category: &str, limit: usize) -> Vec<Value> {
    let lines: Vec<&str> = text
        .split('\n')
        .map(|l| l.trim_end_matches('\r').trim_end())
        .filter(|l| !l.is_empty())
        .collect();
    let mut out = Vec::new();
    let mut i: usize = 0;
    while i + 2 < lines.len() && out.len() < limit {
        let name = lines[i].trim();
        let line1 = lines[i + 1];
        let line2 = lines[i + 2];
        if name.is_empty() || !line1.starts_with("1 ") || !line2.starts_with("2 ") {
            // Be forgiving about a stray blank line: advance one and retry.
            i += 1;
            continue;
        }
        let id = line1
            .get(2..7)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(name)
            .to_string();
        out.push(json!({
            "id": id,
            "name": name,
            "category": category,
            "line1": line1,
            "line2": line2,
        }));
        i += 3;
    }
    out
}

async fn fetch_group(client: &reqwest::Client, spec: &GroupSpec) -> Result<Vec<Value>, String> {
    let url = format!(
        "https://celestrak.org/NORAD/elements/gp.php?GROUP={}&FORMAT=TLE",
        spec.group
    );
    let resp = client
        .get(&url)
        .header("Accept", "text/plain")
        .header("User-Agent", "BlackEclipse/0.4 (investor-eye)")
        .timeout(std::time::Duration::from_secs(25))
        .send()
        .await
        .map_err(|e| format!("{}: {e}", spec.group))?;
    if !resp.status().is_success() {
        return Err(format!("{}: HTTP {}", spec.group, resp.status().as_u16()));
    }
    let text = resp.text().await.map_err(|e| format!("{}: {e}", spec.group))?;
    Ok(parse_tle(&text, spec.category, spec.limit))
}

fn satellite_cache() -> &'static StdMutex<Option<(i64, Value)>> {
    static CACHE: OnceLock<StdMutex<Option<(i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| StdMutex::new(None))
}

fn spawn_satellites_refresh(db: JddsDb) {
    let last_fail = SATELLITES_LAST_FAIL_MS.load(Ordering::Relaxed);
    if last_fail > 0 && now_ms() - last_fail < REFRESH_FAILURE_BACKOFF_MS {
        return;
    }
    if SATELLITES_REBUILDING.swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async move {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(25))
            .build()
            .unwrap_or_else(|_| crate::safe_http::shared_client());
        let results = join_all(
            SATELLITE_GROUPS
                .iter()
                .map(|spec| fetch_group(&client, spec)),
        )
        .await;
        let mut satellites = Vec::new();
        let mut errors = Vec::new();
        for result in results {
            match result {
                Ok(mut rows) => satellites.append(&mut rows),
                Err(err) => errors.push(err),
            }
        }
        let status = if satellites.is_empty() { "unavailable" } else { "ok" };
        if status == "ok" {
            SATELLITES_LAST_FAIL_MS.store(0, Ordering::Relaxed);
            let payload = json!({
                "generatedAt": iso_now(),
                "status": status,
                "source": "CELESTRAK",
                "satellites": satellites,
                "errors": errors,
                "attribution": SATELLITE_ATTRIBUTION,
                "disclaimer": SATELLITE_DISCLAIMER,
            });
            if let Ok(mut guard) = satellite_cache().lock() {
                *guard = Some((now_ms(), payload.clone()));
            }
            persist_json(db.pool(), SATELLITES_PERSIST_KEY, &payload).await;
        } else {
            SATELLITES_LAST_FAIL_MS.store(now_ms(), Ordering::Relaxed);
        }
        SATELLITES_REBUILDING.store(false, Ordering::SeqCst);
    });
}

async fn get_satellites(State(state): State<PublicDataState>) -> Response {
    let now = now_ms();
    if let Ok(guard) = satellite_cache().lock() {
        if let Some((at, payload)) = guard.as_ref() {
            if now - at < 2 * 60 * 60 * 1000 {
                let mut resp = Json(payload.clone()).into_response();
                resp.headers_mut().insert(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("private, max-age=900"),
                );
                return resp;
            }
            let cached = payload.clone();
            drop(guard);
            spawn_satellites_refresh(state.db.clone());
            let mut resp = Json(cached).into_response();
            resp.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=300"),
            );
            return resp;
        }
    }
    if let Some(persisted) = load_persisted_json(state.db.pool(), SATELLITES_PERSIST_KEY).await {
        if persisted.get("status").and_then(Value::as_str) == Some("ok") {
            if let Ok(mut guard) = satellite_cache().lock() {
                *guard = Some((0, persisted.clone()));
            }
            spawn_satellites_refresh(state.db.clone());
            let mut resp = Json(persisted).into_response();
            resp.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=300"),
            );
            return resp;
        }
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(25))
        .build()
        .unwrap_or_else(|_| crate::safe_http::shared_client());
    let results = join_all(
        SATELLITE_GROUPS
            .iter()
            .map(|spec| fetch_group(&client, spec)),
    )
    .await;
    let mut satellites = Vec::new();
    let mut errors = Vec::new();
    for result in results {
        match result {
            Ok(mut rows) => satellites.append(&mut rows),
            Err(err) => errors.push(err),
        }
    }
    let status = if satellites.is_empty() { "unavailable" } else { "ok" };
    let payload = json!({
        "generatedAt": iso_now(),
        "status": status,
        "source": "CELESTRAK",
        "satellites": satellites,
        "errors": errors,
        "attribution": SATELLITE_ATTRIBUTION,
        "disclaimer": SATELLITE_DISCLAIMER,
    });
    if status == "ok" {
        if let Ok(mut guard) = satellite_cache().lock() {
            *guard = Some((now, payload.clone()));
        }
        persist_json(state.db.pool(), SATELLITES_PERSIST_KEY, &payload).await;
    }
    let mut resp = Json(payload).into_response();
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=900"),
    );
    resp
}

/* --------------------------------------------------------------- earnings */

fn split_csv_line(line: &str) -> Vec<String> {
    let chars: Vec<char> = line.chars().collect();
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if in_quotes {
            if ch == '"' {
                if chars.get(i + 1) == Some(&'"') {
                    cur.push('"');
                    i += 1;
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(ch);
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == ',' {
            out.push(cur.clone());
            cur.clear();
        } else {
            cur.push(ch);
        }
        i += 1;
    }
    out.push(cur);
    out
}

fn parse_earnings_num(v: Option<&String>) -> Option<f64> {
    let t = v?.trim();
    if t.is_empty() || t.eq_ignore_ascii_case("none") || t.eq_ignore_ascii_case("null") {
        return None;
    }
    t.parse::<f64>().ok().filter(|n| n.is_finite())
}

fn parse_earnings_csv(csv: &str) -> Vec<Value> {
    let lines: Vec<&str> = csv
        .split('\n')
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.trim().is_empty())
        .collect();
    if lines.len() < 2 {
        return Vec::new();
    }
    let header: Vec<String> = split_csv_line(lines[0])
        .iter()
        .map(|h| h.trim().to_lowercase())
        .collect();
    let col = |names: &[&str]| -> Option<usize> {
        names.iter().find_map(|n| header.iter().position(|h| h == n))
    };
    let i_sym = col(&["symbol"]);
    let i_name = col(&["name"]);
    let i_date = col(&["reportdate"]);
    let i_time = col(&["timeoftheday"]);
    let i_est = col(&["estimatedeps", "estimate"]);
    let i_act = col(&["reportedeps", "reported"]);
    let i_cur = col(&["currency"]);
    let (Some(i_sym), Some(i_date)) = (i_sym, i_date) else {
        return Vec::new();
    };
    let mut rows = Vec::new();
    for line in &lines[1..] {
        let f = split_csv_line(line);
        let get = |idx: Option<usize>| idx.and_then(|i| f.get(i).cloned());
        let symbol = get(Some(i_sym)).unwrap_or_default().trim().to_uppercase();
        let date = get(Some(i_date)).unwrap_or_default().trim().to_string();
        if symbol.is_empty() || date.is_empty() {
            continue;
        }
        let raw_time = get(i_time).unwrap_or_default().trim().to_lowercase();
        let time = if raw_time.starts_with("bmo") || raw_time.starts_with("pre") {
            Some("BMO")
        } else if raw_time.starts_with("amc") || raw_time.starts_with("post") {
            Some("AMC")
        } else {
            None
        };
        let name = get(i_name)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| symbol.clone());
        let currency = get(i_cur)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let est = get(i_est);
        let act = get(i_act);
        rows.push(json!({
            "symbol": symbol,
            "name": name,
            "date": date,
            "time": time,
            "epsEstimate": parse_earnings_num(est.as_ref()),
            "epsActual": parse_earnings_num(act.as_ref()),
            "currency": currency,
        }));
    }
    rows
}

fn parse_nasdaq_money(v: Option<&Value>) -> Option<f64> {
    let s = v?.as_str()?.trim();
    if s.is_empty() || s == "N/A" {
        return None;
    }
    let negative = s.starts_with('(') && s.ends_with(')');
    let cleaned: String = s
        .chars()
        .filter(|c| !matches!(c, '(' | ')' | '$' | ','))
        .collect();
    let n = cleaned.parse::<f64>().ok().filter(|n| n.is_finite())?;
    Some(if negative { -n } else { n })
}

fn parse_nasdaq_earnings(json_value: &Value) -> Vec<Value> {
    let Some(rows) = json_value
        .get("data")
        .and_then(|d| d.get("rows"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for row in rows {
        let Some(obj) = row.as_object() else {
            continue;
        };
        let symbol = obj
            .get("symbol")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_uppercase())
            .unwrap_or_default();
        if symbol.is_empty() {
            continue;
        }
        let time = obj
            .get("time")
            .and_then(Value::as_str)
            .map(|s| s.to_lowercase())
            .and_then(|s| {
                if s.contains("pre") {
                    Some("BMO")
                } else if s.contains("after") || s.contains("post") {
                    Some("AMC")
                } else {
                    None
                }
            });
        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| symbol.clone());
        out.push(json!({
            "symbol": symbol,
            "name": name,
            "date": "",
            "time": time,
            "epsEstimate": parse_nasdaq_money(obj.get("epsForecast")),
            "epsActual": Value::Null,
            "currency": "USD",
        }));
    }
    out
}

fn earnings_cache() -> &'static StdMutex<Option<(i64, Value)>> {
    static CACHE: OnceLock<StdMutex<Option<(i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| StdMutex::new(None))
}

async fn fetch_earnings_from_alpha_vantage(client: &reqwest::Client, key: &str) -> Value {
    let fetched_at = iso_now();
    let url = format!(
        "https://www.alphavantage.co/query?function=EARNINGS_CALENDAR&horizon=3month&apikey={key}"
    );
    let unavailable = |reason: String| {
        json!({"rows": [], "source": "unavailable", "fetchedAt": fetched_at, "reason": reason})
    };
    let resp = match client
        .get(&url)
        .header("User-Agent", "Mozilla/5.0 (compatible; BlackEclipse/1.0)")
        .header("Accept", "application/json, text/csv, */*")
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(_) => return unavailable("Alpha Vantage unreachable.".into()),
    };
    if !resp.status().is_success() {
        return unavailable(format!("Alpha Vantage returned {}.", resp.status().as_u16()));
    }
    let text = resp.text().await.unwrap_or_default();
    let trimmed = text.trim_start();
    let head: String = trimmed.chars().take(40).collect::<String>().to_lowercase();
    if head.starts_with('{') || head.starts_with('"') || head.contains("thank you for using") {
        let mut note = "Alpha Vantage rejected the request.".to_string();
        if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
            if let Some(s) = v
                .get("Information")
                .or_else(|| v.get("Note"))
                .or_else(|| v.get("Error Message"))
                .and_then(Value::as_str)
            {
                note = s.to_string();
            }
        }
        return unavailable(note);
    }
    let rows = parse_earnings_csv(&text);
    if rows.is_empty() {
        return unavailable("Alpha Vantage returned no earnings rows.".into());
    }
    json!({"rows": rows, "source": "alphavantage", "fetchedAt": fetched_at})
}

async fn fetch_nasdaq_day(client: reqwest::Client, date: String) -> Vec<Value> {
    let url = format!("https://api.nasdaq.com/api/calendar/earnings?date={date}");
    let Ok(resp) = client
        .get(&url)
        .header("User-Agent", "Mozilla/5.0 (compatible; BlackEclipse/1.0)")
        .header("Accept", "application/json, text/csv, */*")
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
    else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let value: Value = resp.json().await.unwrap_or(Value::Null);
    parse_nasdaq_earnings(&value)
        .into_iter()
        .map(|mut row| {
            if let Some(map) = row.as_object_mut() {
                map.insert("date".into(), json!(date));
            }
            row
        })
        .collect()
}

async fn fetch_earnings_from_nasdaq(client: &reqwest::Client) -> Value {
    let fetched_at = iso_now();
    let today_days = now_ms().div_euclid(86_400_000);
    let mut days = Vec::new();
    for offset in -7..=35i64 {
        let days_since_epoch = today_days + offset;
        let dow = (days_since_epoch + 4).rem_euclid(7);
        if dow == 0 || dow == 6 {
            continue;
        }
        let (y, m, d) = civil_from_days(days_since_epoch);
        days.push(format!("{y:04}-{m:02}-{d:02}"));
    }
    // Bound the whole fallback: a blocked/slow Nasdaq must never hang the
    // dashboard for a minute. Fetch wider chunks in parallel and cap the total
    // wall time; whatever completed is returned, otherwise UNAVAILABLE.
    let fetch_all = async {
        let mut rows = Vec::new();
        for chunk in days.chunks(10) {
            let futures = chunk.iter().cloned().map(|date| {
                let client = client.clone();
                async move { fetch_nasdaq_day(client, date).await }
            });
            for mut batch in join_all(futures).await {
                rows.append(&mut batch);
            }
        }
        rows
    };
    let (rows, timed_out) =
        match tokio::time::timeout(std::time::Duration::from_secs(15), fetch_all).await {
            Ok(rows) => (rows, false),
            Err(_) => (Vec::new(), true),
        };
    if rows.is_empty() {
        return json!({
            "rows": [],
            "source": "unavailable",
            "fetchedAt": fetched_at,
            "reason": if timed_out {
                "Nasdaq earnings request timed out."
            } else {
                "Nasdaq returned no earnings rows."
            },
        });
    }
    json!({"rows": rows, "source": "nasdaq", "fetchedAt": fetched_at})
}

async fn fetch_earnings(vault: &SecretVault) -> Value {
    let key = vault
        .resolve("ALPHAVANTAGE_API_KEY")
        .ok()
        .and_then(|(value, _)| value)
        .filter(|s| !s.trim().is_empty());
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .unwrap_or_else(|_| crate::safe_http::shared_client());
    if let Some(key) = key {
        let av = fetch_earnings_from_alpha_vantage(&client, key.trim()).await;
        if av.get("source").and_then(Value::as_str) == Some("alphavantage") {
            return av;
        }
        let nasdaq = fetch_earnings_from_nasdaq(&client).await;
        if nasdaq.get("source").and_then(Value::as_str) != Some("unavailable") {
            return nasdaq;
        }
        let av_reason = av
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("Alpha Vantage failed.");
        let nd_reason = nasdaq
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let mut combined = nasdaq;
        if let Some(map) = combined.as_object_mut() {
            let reason = format!("{av_reason} — {nd_reason}").trim().to_string();
            map.insert("reason".into(), json!(reason));
        }
        return combined;
    }
    fetch_earnings_from_nasdaq(&client).await
}

const EARNINGS_SUCCESS_TTL_MS: i64 = 6 * 60 * 60 * 1000;
const EARNINGS_FAILURE_TTL_MS: i64 = 10 * 60 * 1000;

fn earnings_cache_ttl_ms(result: &Value) -> i64 {
    if result.get("source").and_then(Value::as_str) == Some("unavailable") {
        EARNINGS_FAILURE_TTL_MS
    } else {
        EARNINGS_SUCCESS_TTL_MS
    }
}

fn spawn_earnings_refresh(db: JddsDb, vault: SecretVault) {
    let last_fail = EARNINGS_LAST_FAIL_MS.load(Ordering::Relaxed);
    if last_fail > 0 && now_ms() - last_fail < REFRESH_FAILURE_BACKOFF_MS {
        return;
    }
    if EARNINGS_REBUILDING.swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async move {
        let result = fetch_earnings(&vault).await;
        let source = result
            .get("source")
            .and_then(Value::as_str)
            .unwrap_or("unavailable");
        if source != "unavailable" {
            EARNINGS_LAST_FAIL_MS.store(0, Ordering::Relaxed);
            if let Ok(mut guard) = earnings_cache().lock() {
                *guard = Some((now_ms(), result.clone()));
            }
            persist_json(db.pool(), EARNINGS_PERSIST_KEY, &result).await;
        } else {
            EARNINGS_LAST_FAIL_MS.store(now_ms(), Ordering::Relaxed);
        }
        EARNINGS_REBUILDING.store(false, Ordering::SeqCst);
    });
}

async fn get_earnings(State(state): State<PublicDataState>) -> Response {
    let now = now_ms();
    if let Ok(guard) = earnings_cache().lock() {
        if let Some((at, result)) = guard.as_ref() {
            if now - at < earnings_cache_ttl_ms(result) {
                return Json(result.clone()).into_response();
            }
            let cached = result.clone();
            drop(guard);
            spawn_earnings_refresh(state.db.clone(), state.vault.clone());
            return Json(cached).into_response();
        }
    }
    if let Some(persisted) = load_persisted_json(state.db.pool(), EARNINGS_PERSIST_KEY).await {
        if persisted.get("source").and_then(Value::as_str) != Some("unavailable") {
            if let Ok(mut guard) = earnings_cache().lock() {
                *guard = Some((0, persisted.clone()));
            }
            spawn_earnings_refresh(state.db.clone(), state.vault.clone());
            return Json(persisted).into_response();
        }
    }
    let result = fetch_earnings(&state.vault).await;
    let source = result.get("source").and_then(Value::as_str).unwrap_or("unavailable");
    if let Ok(mut guard) = earnings_cache().lock() {
        if source == "unavailable" {
            // Prefer a previously-good snapshot over an empty failure, but cache
            // the failure briefly so a blocked provider is not retried on every
            // dashboard load.
            if let Some((_, cached)) = guard.as_ref() {
                if cached.get("source").and_then(Value::as_str) != Some("unavailable") {
                    return Json(cached.clone()).into_response();
                }
            }
        }
        *guard = Some((now, result.clone()));
    }
    if source != "unavailable" {
        persist_json(state.db.pool(), EARNINGS_PERSIST_KEY, &result).await;
    }
    Json(result).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tle_parser_reads_triples_and_skips_junk() {
        let raw = "ISS\n1 25544U 98067A   24001.00000000  .00000000  00000-0  00000-0 0  9999\n2 25544  51.6400  20.0000 0005000  10.0000  20.0000 15.50000000 10000\njunk\n";
        let rows = parse_tle(raw, "stations", 24);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], "25544");
        assert_eq!(rows[0]["name"], "ISS");
    }

    #[test]
    fn earnings_csv_parser_matches_alpha_vantage_shape() {
        let csv = "symbol,name,reportDate,fiscalDateEnding,estimate,currency,timeOfTheDay\nAAPL,Apple Inc,2026-10-30,2026-09-30,1.50,USD,pre-market\nMSFT,Microsoft,2026-10-31,2026-09-30,,USD,post-market\n";
        let rows = parse_earnings_csv(csv);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["symbol"], "AAPL");
        assert_eq!(rows[0]["time"], "BMO");
        assert_eq!(rows[0]["epsEstimate"], 1.5);
        assert_eq!(rows[1]["time"], "AMC");
        assert!(rows[1]["epsEstimate"].is_null());
    }

    #[test]
    fn nasdaq_parser_maps_times_and_money() {
        let json_value = json!({"data": {"rows": [
            {"symbol": "aapl", "name": "Apple", "time": "time-pre-market", "epsForecast": "$1.50"},
            {"symbol": "msft", "name": "", "time": "time-after-hours", "epsForecast": "($0.25)"},
            {"symbol": "bad", "time": "time-not-supplied", "epsForecast": "N/A"}
        ]}});
        let rows = parse_nasdaq_earnings(&json_value);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["symbol"], "AAPL");
        assert_eq!(rows[0]["time"], "BMO");
        assert_eq!(rows[0]["epsEstimate"], 1.5);
        assert_eq!(rows[1]["name"], "MSFT");
        assert_eq!(rows[1]["time"], "AMC");
        assert_eq!(rows[1]["epsEstimate"], -0.25);
        assert!(rows[2]["epsEstimate"].is_null());
    }
}
