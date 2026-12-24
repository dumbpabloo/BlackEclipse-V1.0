//! Native `POST /api/harness/route-probe` — one-shot operator cross-market
//! route-health probe. Mirrors `src/lib/harness/route-probe.ts` + the former
//! Next route: for each market with a declared sample symbol, probes
//! `live_quote` and `price_history` (or writes deterministic fixture evidence)
//! into the canonical `SourceHealth` ledger.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};

use crate::guard;
use crate::yahoo_bridge::{fetch_quotes_timeout, quote_from_payload};

/// Mirrors `Object.keys(COVERAGE)` in `src/lib/harness/coverage.ts`.
const COVERAGE_MARKETS: &[&str] = &[
    "US", "PK", "IN", "CN", "TW", "HK", "JP", "KR", "SG", "MY", "AU", "UK", "DE", "FR", "NL",
    "CA", "BR", "MX", "SA", "AE", "ZA", "EG", "NG", "RU", "TR", "ID", "TH", "VN", "CH", "KW",
    "QA", "CRYPTO", "FX", "DERIV",
];

/// Mirrors `QUOTE_SAMPLE_SYMBOLS` (market -> verified/declared sample symbol).
const QUOTE_SAMPLES: &[(&str, &str)] = &[
    ("US", "AAPL"),
    ("UK", "SHEL"),
    ("DE", "SAP"),
    ("FR", "MC"),
    ("NL", "ASML"),
    ("CH", "NESN"),
    ("CA", "SHOP"),
    ("BR", "PETR4"),
    ("MX", "WALMEX"),
    ("JP", "7203"),
    ("KR", "005930"),
    ("TW", "2330"),
    ("HK", "0700"),
    ("CN", "600519"),
    ("IN", "RELIANCE"),
    ("SG", "D05"),
    ("MY", "1155"),
    ("TH", "PTT"),
    ("ID", "BBCA"),
    ("AU", "BHP"),
    ("PK", "OGDC"),
    ("SA", "2222"),
    ("AE", "FAB"),
    ("QA", "QNBK"),
    ("KW", "NBK"),
    ("ZA", "NPN"),
    ("EG", "COMI"),
    ("NG", "DANGCEM"),
    ("RU", "GAZP"),
    ("TR", "THYAO"),
    ("VN", "VIC"),
    ("CRYPTO", "BTC-USD"),
    ("FX", "EURUSD=X"),
];

const PROBE_CAPABILITIES: &[&str] = &["live_quote", "price_history"];

#[derive(Clone)]
struct RouteProbeState {
    db: JddsDb,
}

pub fn build_route_probe_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/harness/route-probe", post(post_route_probe))
        .with_state(RouteProbeState { db })
}

fn now_iso() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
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

fn sample_symbol_for(market: &str) -> Option<&'static str> {
    QUOTE_SAMPLES
        .iter()
        .find(|(m, _)| *m == market)
        .map(|(_, sym)| *sym)
}

fn canonical_market(raw: &str) -> &str {
    let trimmed = raw.trim();
    if COVERAGE_MARKETS.contains(&trimmed) {
        trimmed
    } else {
        "*"
    }
}

fn encode_probe_health_key(asset_class: &str, capability: &str, probe_kind: &str) -> String {
    let cap = if probe_kind == "fixture" {
        format!("{capability}!fixture")
    } else {
        capability.to_string()
    };
    format!("{asset_class}#{cap}")
}

async fn record_probe(
    pool: &sqlx::SqlitePool,
    source: &str,
    market: &str,
    capability: &str,
    ok: bool,
    probe_kind: &str,
    error: Option<&str>,
) -> Result<(), String> {
    let canon_source = source; // canonicalSource("LIVE_STRUCTURED") is unchanged.
    let canon_market = canonical_market(market);
    let symbol = encode_probe_health_key("equity", capability, probe_kind);
    let id = format!("{canon_source}:{canon_market}:{symbol}");
    let now = now_iso();
    let success_inc: i64 = if ok { 1 } else { 0 };
    let fail_inc: i64 = if ok { 0 } else { 1 };
    let last_status = if ok { "ok" } else { "fail" };
    let last_error: Option<&str> = if ok { None } else { error };
    let last_success: Option<&str> = if ok { Some(&now) } else { None };
    let last_failure: Option<&str> = if ok { None } else { Some(&now) };
    sqlx::query(
        r#"INSERT INTO SourceHealth
             (id, source, market, symbol, successCount, failCount, lastStatus, lastError,
              lastSuccessAt, lastFailureAt, updatedAt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
           ON CONFLICT(id) DO UPDATE SET
             successCount = successCount + excluded.successCount,
             failCount = failCount + excluded.failCount,
             lastStatus = excluded.lastStatus,
             lastError = excluded.lastError,
             lastSuccessAt = COALESCE(excluded.lastSuccessAt, SourceHealth.lastSuccessAt),
             lastFailureAt = COALESCE(excluded.lastFailureAt, SourceHealth.lastFailureAt),
             updatedAt = excluded.updatedAt"#,
    )
    .bind(&id)
    .bind(canon_source)
    .bind(canon_market)
    .bind(&symbol)
    .bind(success_inc)
    .bind(fail_inc)
    .bind(last_status)
    .bind(last_error)
    .bind(last_success)
    .bind(last_failure)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn probe_quote(market: &str, sample: &str, timeout_ms: f64) -> (bool, Option<String>) {
    let timeout = Duration::from_millis(timeout_ms.max(0.0) as u64);
    match fetch_quotes_timeout(&[sample.to_string()], market, timeout).await {
        Ok(payload) => {
            if quote_from_payload(&payload, sample, market).is_some() {
                (true, None)
            } else {
                (
                    false,
                    Some(format!("no quote for sample {sample} ({market})")),
                )
            }
        }
        Err(err) => {
            let message = if err.trim().is_empty() {
                "probe failed".to_string()
            } else {
                err
            };
            (false, Some(message))
        }
    }
}

async fn post_route_probe(
    State(state): State<RouteProbeState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body: Map<String, Value> = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let kind = if body.get("kind").and_then(Value::as_str) == Some("fixture") {
        "fixture"
    } else {
        "live"
    };
    let timeout_ms = body
        .get("timeoutMs")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .unwrap_or(5000.0);
    let universe: Vec<String> = match body.get("markets") {
        Some(Value::Array(items)) => items
            .iter()
            .map(|v| v.as_str().unwrap_or("").to_string())
            .collect(),
        _ => COVERAGE_MARKETS.iter().map(|m| (*m).to_string()).collect(),
    };

    let mut probed = 0usize;
    let mut ok_count = 0usize;
    let mut failed = 0usize;
    let mut skipped = 0usize;
    let mut markets: Vec<String> = Vec::new();
    let pool = state.db.pool();

    for market in &universe {
        let Some(sample) = sample_symbol_for(market) else {
            skipped += 1;
            continue;
        };
        markets.push(market.clone());
        for capability in PROBE_CAPABILITIES {
            if kind == "fixture" {
                if let Err(err) = record_probe(pool, "LIVE_STRUCTURED", market, capability, true, "fixture", None).await {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"success": false, "error": err})),
                    )
                        .into_response();
                }
                probed += 1;
                ok_count += 1;
                continue;
            }
            let (ok, error) = probe_quote(market, sample, timeout_ms).await;
            if let Err(err) = record_probe(
                pool,
                "LIVE_STRUCTURED",
                market,
                capability,
                ok,
                "live",
                error.as_deref(),
            )
            .await
            {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"success": false, "error": err})),
                )
                    .into_response();
            }
            probed += 1;
            if ok {
                ok_count += 1;
            } else {
                failed += 1;
            }
        }
    }

    Json(json!({
        "success": true,
        "probed": probed,
        "ok": ok_count,
        "failed": failed,
        "skipped": skipped,
        "markets": markets,
        "kind": kind,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[test]
    fn builds_canonical_probe_rows() {
        assert_eq!(
            encode_probe_health_key("equity", "live_quote", "live"),
            "equity#live_quote"
        );
        assert_eq!(
            encode_probe_health_key("equity", "price_history", "fixture"),
            "equity#price_history!fixture"
        );
        assert_eq!(canonical_market("US"), "US");
        assert_eq!(canonical_market("zz"), "*");
        assert_eq!(sample_symbol_for("PK"), Some("OGDC"));
        assert_eq!(sample_symbol_for("DERIV"), None);
        assert_eq!(COVERAGE_MARKETS.len(), 34);
    }

    #[tokio::test]
    async fn fixture_probe_writes_source_health_rows_and_skips_unknown_markets() {
        let path = std::env::temp_dir().join(format!(
            "be-route-probe-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            r#"CREATE TABLE SourceHealth (
                 id TEXT PRIMARY KEY, source TEXT, market TEXT, symbol TEXT,
                 successCount INTEGER DEFAULT 0, failCount INTEGER DEFAULT 0,
                 lastStatus TEXT, lastError TEXT, lastSuccessAt TEXT,
                 lastFailureAt TEXT, updatedAt TEXT)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_route_probe_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let body: Value = client
            .post(format!("{base}/api/harness/route-probe"))
            .json(&json!({"kind": "fixture", "markets": ["US", "ZZ", "CRYPTO"]}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["success"], true);
        assert_eq!(body["kind"], "fixture");
        assert_eq!(body["probed"], 4);
        assert_eq!(body["ok"], 4);
        assert_eq!(body["failed"], 0);
        assert_eq!(body["skipped"], 1);
        assert_eq!(body["markets"], json!(["US", "CRYPTO"]));

        let rows: Vec<(String, String, i64, i64, String, Option<String>, Option<String>)> =
            sqlx::query_as(
                "SELECT id, lastStatus, successCount, failCount, symbol, lastError, lastSuccessAt FROM SourceHealth ORDER BY id",
            )
            .fetch_all(db.pool())
            .await
            .unwrap();
        assert_eq!(rows.len(), 4);
        let us_quote = rows
            .iter()
            .find(|r| r.0 == "LIVE_STRUCTURED:US:equity#live_quote!fixture")
            .unwrap();
        assert_eq!(us_quote.1, "ok");
        assert_eq!(us_quote.2, 1);
        assert_eq!(us_quote.3, 0);
        assert_eq!(us_quote.4, "equity#live_quote!fixture");
        assert!(us_quote.5.is_none());
        assert!(us_quote.6.is_some());
        assert!(rows.iter().any(|r| r.0 == "LIVE_STRUCTURED:CRYPTO:equity#price_history!fixture"));

        // Re-running accumulates success counts (upsert increments).
        let again: Value = client
            .post(format!("{base}/api/harness/route-probe"))
            .json(&json!({"kind": "fixture", "markets": ["US"]}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(again["probed"], 2);
        let count: i64 = sqlx::query_scalar(
            "SELECT successCount FROM SourceHealth WHERE id = 'LIVE_STRUCTURED:US:equity#live_quote!fixture'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(count, 2);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
