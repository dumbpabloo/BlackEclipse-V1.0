//! Native `GET/POST /api/investor-eye/history` — daily candle coverage for the
//! Investor Eye index universe, plus a guarded on-demand backfill through the
//! Python yfinance bridge (`scripts/yfinance_bridge.py`).
//!
//! Mirrors `src/lib/investor-eye/history.ts` + `updateCandleCache`: bars are
//! grouped by market, fetched in <=50-symbol batches (1d / 6mo), only positive
//! finite OHLC bars with a parseable date are stored, and every write is an
//! idempotent composite-key upsert into `Candles`.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::Row;

use crate::guard;
use crate::yahoo_bridge;

const TIMEFRAME: &str = "1d";
const LOOKBACK: usize = 260;
const MAX_CANDLE_CHUNK: usize = 50;
const RATE_LIMIT: usize = 3;
const RATE_WINDOW_MS: u128 = 60_000;

/// Mirrors `HISTORY_UNIVERSE` in `history.ts` / `MARKET_INDEX` in `state.ts`.
pub(crate) const HISTORY_UNIVERSE: &[(&str, &str)] = &[
    ("US", "^GSPC"),
    ("US", "^IXIC"),
    ("US", "^DJI"),
    ("US", "GC=F"),
    ("US", "CL=F"),
    ("US", "BTC-USD"),
    ("CA", "^GSPTSE"),
    ("MX", "^MXX"),
    ("BR", "^BVSP"),
    ("UK", "^FTSE"),
    ("DE", "^GDAXI"),
    ("FR", "^FCHI"),
    ("NL", "^AEX"),
    ("JP", "^N225"),
    ("KR", "^KS11"),
    ("CN", "000001.SS"),
    ("HK", "^HSI"),
    ("TW", "^TWII"),
    ("SG", "^STI"),
    ("MY", "^KLSE"),
    ("AU", "^AXJO"),
    ("IN", "^NSEI"),
    ("ID", "^JKSE"),
    ("TH", "^SET.BK"),
    ("VN", "^VNINDEX"),
    ("SA", "^TASI.SR"),
    ("AE", "^DFMGI"),
    ("ZA", "^JALSH"),
    ("TR", "^XU100"),
    ("RU", "^IMOEX.ME"),
];

static BACKFILLING: AtomicBool = AtomicBool::new(false);

fn rate_buckets() -> &'static Mutex<HashMap<String, Vec<Instant>>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, Vec<Instant>>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Clone)]
struct HistoryState {
    db: JddsDb,
}

pub fn build_investor_history_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/investor-eye/history",
            get(get_history).post(post_history),
        )
        .with_state(HistoryState { db })
}

async fn get_history(State(state): State<HistoryState>) -> Response {
    let counts: HashMap<String, i64> = sqlx::query(
        "SELECT symbol, COUNT(*) AS bars FROM Candles WHERE timeframe = ?1 GROUP BY symbol",
    )
    .bind(TIMEFRAME)
    .fetch_all(state.db.pool())
    .await
    .map(|rows| {
        rows.iter()
            .map(|row| (row.get::<String, _>("symbol"), row.get::<i64, _>("bars")))
            .collect()
    })
    .unwrap_or_default();
    let symbols: Vec<Value> = HISTORY_UNIVERSE
        .iter()
        .map(|(market, symbol)| {
            json!({
                "market": market,
                "symbol": symbol,
                "bars": counts.get(*symbol).copied().unwrap_or(0),
            })
        })
        .collect();
    let covered = symbols
        .iter()
        .filter(|s| s.get("bars").and_then(Value::as_i64).unwrap_or(0) >= 30)
        .count();
    let total = symbols.len();
    Json(json!({
        "symbols": symbols,
        "covered": covered,
        "total": total,
        "busy": BACKFILLING.load(Ordering::Relaxed),
    }))
    .into_response()
}

fn client_key(headers: &HeaderMap) -> String {
    let trust_proxy = matches!(
        std::env::var("BE_TRUST_PROXY")
            .ok()
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("1" | "true" | "yes" | "on")
    );
    if trust_proxy {
        if let Some(fwd) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
            if let Some(first) = fwd.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
                return first.to_string();
            }
        }
    }
    headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("local")
        .to_string()
}

fn check_rate_limit(key: &str) -> Result<(), u64> {
    let now = Instant::now();
    let mut map = rate_buckets().lock().unwrap_or_else(|e| e.into_inner());
    let entries = map.entry(key.to_string()).or_default();
    entries.retain(|t| now.duration_since(*t).as_millis() < RATE_WINDOW_MS);
    if entries.len() >= RATE_LIMIT {
        let oldest = entries.first().copied().unwrap_or(now);
        let elapsed = now.duration_since(oldest).as_millis() as u64;
        let retry = ((RATE_WINDOW_MS as u64).saturating_sub(elapsed) + 999) / 1000;
        return Err(retry.max(1));
    }
    entries.push(now);
    Ok(())
}

async fn post_history(State(state): State<HistoryState>, headers: HeaderMap) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    if let Err(retry_after) = check_rate_limit(&client_key(&headers)) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(axum::http::header::RETRY_AFTER, retry_after.to_string())],
            Json(json!({"error": "rate_limited", "retryAfterSec": retry_after})),
        )
            .into_response();
    }
    if BACKFILLING.swap(true, Ordering::SeqCst) {
        return Json(json!({"ok": true, "requested": 0, "written": 0, "failed": ["already running"]}))
            .into_response();
    }
    let result = backfill(state.db.clone()).await;
    BACKFILLING.store(false, Ordering::SeqCst);
    match result {
        Ok((requested, written, failed)) => Json(json!({
            "ok": true,
            "requested": requested,
            "written": written,
            "failed": failed,
        }))
        .into_response(),
        Err(_) => Json(json!({"ok": false, "error": "unavailable"})).into_response(),
    }
}

/* ------------------------------------------------------------ backfill */

fn finite_positive(value: Option<&Value>) -> Option<f64> {
    value
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0)
}

fn parse_bar_date(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            // Date-only values become midnight UTC ISO; full timestamps pass through
            // if they already look like ISO.
            if trimmed.len() == 10 && trimmed.as_bytes()[4] == b'-' && trimmed.as_bytes()[7] == b'-' {
                Some(format!("{trimmed}T00:00:00.000Z"))
            } else if trimmed.contains('T') {
                Some(trimmed.to_string())
            } else {
                None
            }
        }
        Value::Number(n) => {
            let raw = n.as_f64()?;
            if !raw.is_finite() || raw <= 0.0 {
                return None;
            }
            // Heuristic: seconds (< 1e11) vs milliseconds.
            let ms = if raw > 1e11 { raw as i64 } else { (raw * 1000.0) as i64 };
            Some(iso_from_ms(ms))
        }
        _ => None,
    }
}

fn iso_from_ms(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    format!(
        "{:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        y + if m <= 2 { 1 } else { 0 },
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

/// Collect bars from a bridge payload for one batch of requested symbols.
/// Returns `(symbol, ts, o, h, l, c, v)` rows with invalid bars skipped.
pub(crate) fn collect_bars(
    payload: &Value,
    symbols: &[String],
    timeframe: &str,
    lookback: usize,
) -> Vec<(String, String, f64, f64, f64, f64, Option<f64>)> {
    let history = payload.get("history").and_then(Value::as_object);
    let Some(history) = history else {
        return Vec::new();
    };
    let mut rows = Vec::new();
    for sym in symbols {
        let series = history
            .get(sym)
            .or_else(|| history.get(&sym.to_uppercase()))
            .and_then(Value::as_array);
        let Some(series) = series else { continue };
        let start = series.len().saturating_sub(lookback);
        for bar in &series[start..] {
            let (Some(o), Some(h), Some(l), Some(c)) = (
                finite_positive(bar.get("open")),
                finite_positive(bar.get("high")),
                finite_positive(bar.get("low")),
                finite_positive(bar.get("close")),
            ) else {
                continue;
            };
            let Some(ts) = parse_bar_date(bar.get("date").or_else(|| bar.get("ts"))) else {
                continue;
            };
            let v = bar
                .get("volume")
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite());
            rows.push((sym.clone(), ts, o, h, l, c, v));
        }
    }
    let _ = timeframe;
    rows
}

async fn backfill(db: JddsDb) -> Result<(usize, usize, Vec<String>), ()> {
    // Group by market preserving first-appearance order.
    let mut markets: Vec<(String, Vec<String>)> = Vec::new();
    for (market, symbol) in HISTORY_UNIVERSE {
        if let Some((_, list)) = markets.iter_mut().find(|(m, _)| m == market) {
            list.push((*symbol).to_string());
        } else {
            markets.push(((*market).to_string(), vec![(*symbol).to_string()]));
        }
    }
    let requested = HISTORY_UNIVERSE.len();
    let mut written = 0usize;
    let mut failed: Vec<String> = Vec::new();
    for (market, symbols) in markets {
        let mut market_written = 0usize;
        let mut market_error: Option<String> = None;
        for batch in symbols.chunks(MAX_CANDLE_CHUNK) {
            let args = vec![
                market.clone(),
                batch.join(","),
                "1d".to_string(),
                "6mo".to_string(),
            ];
            match yahoo_bridge::run_bridge(&args).await {
                Ok(payload) => {
                    let rows = collect_bars(&payload, batch, TIMEFRAME, LOOKBACK);
                    for (symbol, ts, o, h, l, c, v) in rows {
                        let result = sqlx::query(
                            r#"INSERT INTO Candles (symbol, timeframe, ts, o, h, l, c, v)
                               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                               ON CONFLICT(symbol, timeframe, ts) DO UPDATE SET
                                 o = excluded.o, h = excluded.h, l = excluded.l,
                                 c = excluded.c, v = excluded.v"#,
                        )
                        .bind(&symbol)
                        .bind(TIMEFRAME)
                        .bind(&ts)
                        .bind(o)
                        .bind(h)
                        .bind(l)
                        .bind(c)
                        .bind(v)
                        .execute(db.pool())
                        .await;
                        if result.is_ok() {
                            market_written += 1;
                        }
                    }
                }
                Err(err) => {
                    market_error = Some(err);
                }
            }
        }
        if let Some(err) = market_error {
            failed.push(format!("{market}: {err}"));
        }
        written += market_written;
        // Yield so the SQLite writer does not starve other requests.
        tokio::task::yield_now().await;
    }
    Ok((requested, written, failed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[test]
    fn collects_valid_bars_only_and_skips_bad_dates() {
        let payload = json!({
            "history": {
                "AAA": [
                    {"date": "2026-01-02", "open": 10.0, "high": 12.0, "low": 9.0, "close": 11.0, "volume": 100.0},
                    {"date": "2026-01-03", "open": 0.0, "high": 12.0, "low": 9.0, "close": 11.0},
                    {"date": "not-a-date", "open": 10.0, "high": 12.0, "low": 9.0, "close": 11.0},
                    {"ts": 1767312000, "open": 10.0, "high": 12.0, "low": 9.0, "close": 11.0}
                ]
            }
        });
        let rows = collect_bars(&payload, &["AAA".to_string()], "1d", 260);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].1, "2026-01-02T00:00:00.000Z");
        assert_eq!(rows[1].6, None);
        assert!(rows[1].1.ends_with('Z'));
    }

    #[tokio::test]
    async fn history_reports_universe_coverage_from_candles() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-history-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            "CREATE TABLE Candles (symbol TEXT, timeframe TEXT, ts DATETIME, o REAL, h REAL, l REAL, c REAL, v REAL, PRIMARY KEY (symbol, timeframe, ts))",
        )
        .execute(db.pool())
        .await
        .unwrap();
        for i in 0..30 {
            sqlx::query(
                "INSERT INTO Candles (symbol, timeframe, ts, o, h, l, c, v) VALUES ('^GSPC','1d',?1,1,2,0.5,1.5,NULL)",
            )
            .bind(format!("2026-01-{:02}T00:00:00.000Z", i + 1))
            .execute(db.pool())
            .await
            .unwrap();
        }
        sqlx::query(
            "INSERT INTO Candles (symbol, timeframe, ts, o, h, l, c, v) VALUES ('^GDAXI','1d','2026-01-01T00:00:00.000Z',1,2,0.5,1.5,NULL)",
        )
        .execute(db.pool())
        .await
        .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_investor_history_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let body: Value = crate::safe_http::shared_client()
            .get(format!("http://{addr}/api/investor-eye/history"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["total"], HISTORY_UNIVERSE.len());
        assert_eq!(body["covered"], 1);
        assert_eq!(body["busy"], false);
        let gspc = body["symbols"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["symbol"] == "^GSPC")
            .unwrap();
        assert_eq!(gspc["bars"], 30);
        let dax = body["symbols"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["symbol"] == "^GDAXI")
            .unwrap();
        assert_eq!(dax["bars"], 1);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
