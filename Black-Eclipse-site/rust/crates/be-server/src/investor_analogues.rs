//! Native Investor Eye historical-context routes:
//! - `GET /api/investor-eye/analogues` (prior same-type periods + stored series)
//! - `GET /api/investor-eye/reaction` (observed close-to-close reaction windows)
//!
//! Mirrors `analytics.ts::buildAnalogues`, `reaction.ts::computePriceReaction`,
//! `phase2.ts::loadPriorEventsOfType/loadPriceHistory` and the former routes.

use std::collections::{BTreeMap, HashMap};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::investor_companies::country_by_iso2;
use crate::investor_events::row_to_event;
use crate::investor_history::HISTORY_UNIVERSE;
use crate::investor_situations::parse_iso_ms;

#[derive(Clone)]
struct AnaloguesState {
    db: JddsDb,
}

pub fn build_investor_analogues_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/analogues", get(get_analogues))
        .route("/api/investor-eye/reaction", get(get_reaction))
        .with_state(AnaloguesState { db })
}

fn event_countries(event: &Value) -> Vec<String> {
    event
        .get("countries")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn resolve_symbol(countries: &[String], requested: Option<&str>) -> Option<String> {
    if let Some(req) = requested.filter(|s| !s.is_empty()) {
        return Some(req.to_string());
    }
    for iso2 in countries {
        let Some(def) = country_by_iso2(iso2) else { continue };
        let Some(market_id) = def.market_id else { continue };
        if let Some((_, symbol)) = HISTORY_UNIVERSE.iter().find(|(m, _)| *m == market_id) {
            return Some((*symbol).to_string());
        }
    }
    None
}

async fn load_event_by_id(pool: &sqlx::SqlitePool, id: &str) -> Result<Option<Value>, sqlx::Error> {
    let row = sqlx::query("SELECT * FROM GeopoliticalEvent WHERE id = ?1 OR dedupKey = ?1 LIMIT 1")
        .bind(id)
        .fetch_optional(pool)
        .await?;
    Ok(row.map(|r| row_to_event(&r)))
}

async fn load_latest_event(pool: &sqlx::SqlitePool) -> Result<Option<Value>, sqlx::Error> {
    let row = sqlx::query("SELECT * FROM GeopoliticalEvent ORDER BY publishedAt DESC LIMIT 1")
        .fetch_optional(pool)
        .await?;
    Ok(row.map(|r| row_to_event(&r)))
}

async fn load_prior_events_of_type(
    pool: &sqlx::SqlitePool,
    event_type: &str,
    months: i64,
) -> Result<Vec<Value>, sqlx::Error> {
    let since_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
        - months * 30 * 24 * 60 * 60 * 1000;
    let since = iso_from_ms(since_ms);
    let rows = sqlx::query(
        r#"SELECT id, dedupKey, title, eventType, severity, countries, confidence,
                  sourceCount, primarySource, publishedAt
           FROM GeopoliticalEvent
           WHERE eventType = ?1 AND publishedAt >= ?2
           ORDER BY publishedAt DESC LIMIT 500"#,
    )
    .bind(event_type)
    .bind(since)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .iter()
        .map(|row| {
            let countries = row
                .get::<Option<String>, _>("countries")
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default();
            let published_raw: String = row.get("publishedAt");
            json!({
                "id": row.get::<String, _>("id"),
                "dedupKey": row.get::<Option<String>, _>("dedupKey"),
                "title": row.get::<String, _>("title"),
                "eventType": row.get::<String, _>("eventType"),
                "severity": row.get::<String, _>("severity"),
                "channels": [],
                "commodities": [],
                "sectors": [],
                "securities": [],
                "countries": countries,
                "confidence": row.get::<Option<f64>, _>("confidence").unwrap_or(0.5),
                "sourceCount": row.get::<Option<i64>, _>("sourceCount").unwrap_or(1),
                "sources": [],
                "primarySource": row.get::<String, _>("primarySource"),
                "publishedAt": iso_z(&published_raw),
            })
        })
        .collect())
}

fn iso_z(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(stem) = trimmed.strip_suffix("+00:00") {
        format!("{stem}Z")
    } else if trimmed.ends_with('Z') {
        trimmed.to_string()
    } else if trimmed.contains(' ') {
        format!("{}Z", trimmed.replacen(' ', "T", 1))
    } else {
        format!("{trimmed}Z")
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
        "{:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}",
        y + if m <= 2 { 1 } else { 0 },
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn day_key_from_ms(ms: i64) -> String {
    iso_from_ms(ms)[..10].to_string()
}

async fn load_price_history(
    pool: &sqlx::SqlitePool,
    symbol: &str,
    days: i64,
) -> Result<Vec<(String, f64)>, sqlx::Error> {
    let since_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
        - days * 24 * 60 * 60 * 1000;
    let since = iso_from_ms(since_ms);
    let rows = sqlx::query(
        r#"SELECT ts, c FROM Candles
           WHERE symbol = ?1 AND timeframe = '1d' AND ts >= ?2
           ORDER BY ts ASC LIMIT 5000"#,
    )
    .bind(symbol)
    .bind(since)
    .fetch_all(pool)
    .await;
    let rows = match rows {
        Ok(rows) => rows,
        Err(_) => return Ok(Vec::new()),
    };
    Ok(rows
        .iter()
        .map(|row| {
            let ts: String = row.get("ts");
            let date = ts.trim().chars().take(10).collect::<String>();
            (date, row.get::<f64, _>("c"))
        })
        .collect())
}

fn build_analogues(
    target: &Value,
    prior_events: &[Value],
    series: Option<&[(String, f64)]>,
    series_label: Option<&str>,
) -> Value {
    let mut by_year: BTreeMap<String, i64> = BTreeMap::new();
    for event in prior_events {
        let year: String = event
            .get("publishedAt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(4)
            .collect();
        *by_year.entry(year).or_insert(0) += 1;
    }
    let analogue_periods: Vec<Value> = by_year
        .iter()
        .map(|(label, count)| json!({"label": label, "eventCount": count}))
        .collect();
    let date_range = series.and_then(|points| {
        let mut dates: Vec<&str> = points
            .iter()
            .map(|(d, _)| d.as_str())
            .filter(|d| !d.is_empty())
            .collect();
        dates.sort();
        if dates.is_empty() {
            None
        } else {
            Some(json!({"from": dates[0], "to": dates[dates.len() - 1]}))
        }
    });
    let availability = if series.map(|s| !s.is_empty()).unwrap_or(false) {
        "HISTORICAL"
    } else {
        "UNAVAILABLE"
    };
    let mut map = Map::new();
    let event_id = target
        .get("id")
        .and_then(Value::as_str)
        .or_else(|| target.get("dedupKey").and_then(Value::as_str))
        .unwrap_or("");
    map.insert("eventId".into(), json!(event_id));
    map.insert(
        "eventType".into(),
        target.get("eventType").cloned().unwrap_or(Value::Null),
    );
    map.insert("analoguePeriods".into(), json!(analogue_periods));
    if let Some(points) = series {
        let values: Vec<Value> = points
            .iter()
            .map(|(date, value)| json!({"date": date, "value": value}))
            .collect();
        map.insert("series".into(), Value::Array(values));
    }
    if let Some(label) = series_label {
        map.insert("seriesLabel".into(), json!(label));
    }
    map.insert("sampleSize".into(), json!(prior_events.len()));
    map.insert("dateRange".into(), date_range.unwrap_or(Value::Null));
    map.insert("availability".into(), json!(availability));
    map.insert(
        "disclaimer".into(),
        json!("Historical relationships are descriptive, not predictive. Sample sizes and data availability are shown; missing data is marked unavailable."),
    );
    Value::Object(map)
}

async fn get_analogues(
    State(state): State<AnaloguesState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let pool = state.db.pool();
    let target = if let Some(id) = params.get("id").filter(|s| !s.is_empty()) {
        load_event_by_id(pool, id).await.ok().flatten()
    } else {
        None
    };
    let target = match target {
        Some(t) => Some(t),
        None => load_latest_event(pool).await.ok().flatten(),
    };
    let Some(target) = target else {
        return Json(json!({"available": false, "note": "No events have been ingested yet."}))
            .into_response();
    };
    let countries = event_countries(&target);
    let event_type = target
        .get("eventType")
        .and_then(Value::as_str)
        .unwrap_or("other")
        .to_string();
    let prior = load_prior_events_of_type(pool, &event_type, 36)
        .await
        .unwrap_or_default();
    let requested = params.get("symbol").map(String::as_str);
    let resolved = resolve_symbol(&countries, requested);
    let series = match &resolved {
        Some(symbol) => load_price_history(pool, symbol, 365 * 3).await.ok(),
        None => None,
    };
    let analogues = build_analogues(&target, &prior, series.as_deref(), resolved.as_deref());
    Json(json!({
        "available": true,
        "analogues": analogues,
        "symbol": resolved,
        "countries": countries,
    }))
    .into_response()
}

/* ------------------------------------------------------------ reaction */

fn reaction_empty(symbol: &str, note: &str) -> Value {
    json!({
        "symbol": symbol,
        "baseline": Value::Null,
        "measures": [],
        "maxAbsChangePct": Value::Null,
        "daysAfter": 0,
        "availability": "UNAVAILABLE",
        "note": note,
    })
}

pub(crate) fn compute_price_reaction(
    symbol: &str,
    event_date: &str,
    series: &[(String, f64)],
) -> Value {
    if series.is_empty() {
        return reaction_empty(symbol, "No stored price history for this instrument.");
    }
    let Some(ms) = parse_iso_ms(event_date) else {
        return reaction_empty(symbol, "Event timestamp could not be parsed.");
    };
    let day = day_key_from_ms(ms);

    let mut by_day: BTreeMap<String, f64> = BTreeMap::new();
    for (date, value) in series {
        if date.is_empty() || !value.is_finite() {
            continue;
        }
        let key: String = date.chars().take(10).collect();
        by_day.insert(key, *value);
    }
    if by_day.is_empty() {
        return reaction_empty(symbol, "No stored price history for this instrument.");
    }
    let days: Vec<String> = by_day.keys().cloned().collect();
    let after: Vec<&String> = days.iter().filter(|d| **d > day).collect();
    let baseline_day = days.iter().rev().find(|d| **d <= day).cloned();
    let Some(baseline_day) = baseline_day else {
        return reaction_empty(symbol, "No close on or before the event — history starts later.");
    };
    let baseline_value = by_day.get(&baseline_day).copied().unwrap_or(0.0);

    let mut measures: Vec<Value> = Vec::new();
    for window in [1usize, 5, 20] {
        if after.is_empty() {
            continue;
        }
        let idx = window.min(after.len()) - 1;
        let to_day = after[idx];
        let Some(&to_value) = by_day.get(to_day) else {
            continue;
        };
        if !to_value.is_finite() || baseline_value == 0.0 {
            continue;
        }
        let change = (((to_value - baseline_value) / baseline_value) * 100000.0).round() / 1000.0;
        measures.push(json!({
            "window": window,
            "changePct": change,
            "from": baseline_day,
            "to": to_day,
        }));
    }
    let max_abs = if measures.is_empty() {
        None
    } else {
        measures
            .iter()
            .filter_map(|m| m.get("changePct").and_then(Value::as_f64))
            .map(f64::abs)
            .fold(None::<f64>, |acc, v| Some(acc.map(|a| a.max(v)).unwrap_or(v)))
    };
    let note = if after.is_empty() {
        "The event is more recent than the latest stored close — reaction not yet measurable."
    } else if measures.len() < 3 {
        "Only part of the reaction window is covered by stored history."
    } else {
        "Observed close-to-close moves. Descriptive, not predictive, and not adjusted for other news."
    };
    json!({
        "symbol": symbol,
        "baseline": {"date": baseline_day, "value": baseline_value},
        "measures": measures,
        "maxAbsChangePct": max_abs,
        "daysAfter": after.len(),
        "availability": if measures.is_empty() { "UNAVAILABLE" } else { "HISTORICAL" },
        "note": note,
    })
}

async fn get_reaction(
    State(state): State<AnaloguesState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let Some(id) = params.get("id").filter(|s| !s.is_empty()) else {
        return Json(json!({"available": false, "note": "Event not found."})).into_response();
    };
    let pool = state.db.pool();
    let target = match load_event_by_id(pool, id).await {
        Ok(Some(target)) => target,
        _ => return Json(json!({"available": false, "note": "Event not found."})).into_response(),
    };
    let countries = event_countries(&target);
    let resolved = resolve_symbol(&countries, params.get("symbol").map(String::as_str));
    let Some(resolved) = resolved else {
        return Json(json!({
            "available": false,
            "note": "No instrument with stored history is linked to this event's countries.",
            "countries": countries,
        }))
        .into_response();
    };
    let published_at = target
        .get("publishedAt")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let published_ms = parse_iso_ms(&published_at).unwrap_or(now);
    let age_days = ((now - published_ms) as f64 / (24.0 * 60.0 * 60.0 * 1000.0)).ceil() as i64;
    let age_days = age_days.max(30) + 40;
    let series = load_price_history(pool, &resolved, age_days.min(365 * 3))
        .await
        .unwrap_or_default();
    let reaction = compute_price_reaction(&resolved, &published_at, &series);
    let measures_empty = reaction
        .get("measures")
        .and_then(Value::as_array)
        .map(|m| m.is_empty())
        .unwrap_or(true);
    Json(json!({
        "available": !measures_empty,
        "reaction": reaction,
        "symbol": resolved,
        "eventDate": reaction.get("baseline").and_then(|b| b.get("date")).cloned().unwrap_or(Value::Null),
        "countries": countries,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    fn series() -> Vec<(String, f64)> {
        vec![
            ("2026-01-02".into(), 100.0),
            ("2026-01-05".into(), 102.0),
            ("2026-01-06".into(), 101.0),
            ("2026-01-07".into(), 103.0),
            ("2026-01-08".into(), 104.0),
            ("2026-01-09".into(), 105.0),
        ]
    }

    #[test]
    fn computes_reaction_measures_from_real_series() {
        let reaction = compute_price_reaction("^GSPC", "2026-01-04T00:00:00.000Z", &series());
        assert_eq!(reaction["baseline"], json!({"date": "2026-01-02", "value": 100.0}));
        assert_eq!(reaction["daysAfter"], 5);
        assert_eq!(reaction["availability"], "HISTORICAL");
        let measures = reaction["measures"].as_array().unwrap();
        assert_eq!(measures.len(), 3);
        assert_eq!(measures[0], json!({"window": 1, "changePct": 2.0, "from": "2026-01-02", "to": "2026-01-05"}));
        assert_eq!(measures[1]["window"], 5);
        assert_eq!(measures[1]["to"], "2026-01-09");
        assert_eq!(measures[1]["changePct"], 5.0);
        assert_eq!(measures[2]["window"], 20);
        assert_eq!(measures[2]["to"], "2026-01-09");
        assert_eq!(reaction["maxAbsChangePct"], 5.0);

        let empty = compute_price_reaction("^GSPC", "2026-01-05T15:00:00.000Z", &[]);
        assert_eq!(empty["availability"], "UNAVAILABLE");
        assert_eq!(empty["note"], "No stored price history for this instrument.");

        let before = compute_price_reaction("^GSPC", "2025-12-01T00:00:00.000Z", &series());
        assert_eq!(before["note"], "No close on or before the event — history starts later.");
    }

    #[test]
    fn builds_analogue_periods_and_date_range() {
        let target = json!({"id": "e1", "eventType": "conflict", "countries": ["US"]});
        let prior = vec![
            json!({"publishedAt": "2024-03-01T00:00:00.000Z"}),
            json!({"publishedAt": "2025-04-01T00:00:00.000Z"}),
            json!({"publishedAt": "2024-09-01T00:00:00.000Z"}),
        ];
        let s = series();
        let analogues = build_analogues(&target, &prior, Some(&s), Some("^GSPC"));
        assert_eq!(analogues["eventId"], "e1");
        assert_eq!(analogues["eventType"], "conflict");
        assert_eq!(
            analogues["analoguePeriods"],
            json!([{"label": "2024", "eventCount": 2}, {"label": "2025", "eventCount": 1}])
        );
        assert_eq!(analogues["sampleSize"], 3);
        assert_eq!(analogues["dateRange"], json!({"from": "2026-01-02", "to": "2026-01-09"}));
        assert_eq!(analogues["availability"], "HISTORICAL");
        assert_eq!(analogues["seriesLabel"], "^GSPC");
        assert_eq!(analogues["series"].as_array().unwrap().len(), 6);

        let no_series = build_analogues(&target, &prior, None, None);
        assert_eq!(no_series["availability"], "UNAVAILABLE");
        assert!(no_series.get("series").is_none());
        assert_eq!(no_series["dateRange"], Value::Null);
    }

    #[tokio::test]
    async fn routes_serve_analogues_and_reaction_from_stored_data() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-analogues-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            r#"CREATE TABLE GeopoliticalEvent (id TEXT PRIMARY KEY, dedupKey TEXT, title TEXT, summary TEXT, headline TEXT, description TEXT, actors TEXT, providerCodes TEXT, placeName TEXT, geoMethod TEXT, eventType TEXT, category TEXT, severity TEXT, channels TEXT, commodities TEXT, sectors TEXT, securities TEXT, countries TEXT, lon REAL, lat REAL, confidence REAL, relevance REAL, relevanceReasons TEXT, sourceCount INTEGER, sources TEXT, primarySource TEXT, publishedAt DATETIME, firstSeen DATETIME, lastUpdated DATETIME, status TEXT)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE Candles (symbol TEXT, timeframe TEXT, ts TEXT, o REAL, h REAL, l REAL, c REAL, v REAL, PRIMARY KEY (symbol, timeframe, ts))",
        )
        .execute(db.pool())
        .await
        .unwrap();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let event_ts = iso_from_ms(now - 2 * 86_400_000) + "Z";
        sqlx::query(
            r#"INSERT INTO GeopoliticalEvent (id, dedupKey, title, eventType, severity, channels, commodities, sectors, securities, countries, confidence, relevance, relevanceReasons, sourceCount, sources, primarySource, publishedAt, firstSeen, lastUpdated, status)
               VALUES ('e1','d1','Conflict event','conflict','high','[]','[]','[]','[]','["US"]',0.8,0.9,'[]',1,'[]','gdelt',?1,?1,?1,'active')"#,
        )
        .bind(&event_ts)
        .execute(db.pool())
        .await
        .unwrap();
        for (offset_days, close) in [(-4, 100.0), (-1, 101.0), (1, 104.0), (2, 105.0)] {
            let ts = iso_from_ms(now + offset_days * 86_400_000 - 3_600_000);
            sqlx::query("INSERT INTO Candles (symbol, timeframe, ts, o, h, l, c, v) VALUES ('^GSPC','1d',?1,1,1,1,?2,NULL)")
                .bind(&ts)
                .bind(close)
                .execute(db.pool())
                .await
                .unwrap();
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_investor_analogues_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let analogues: Value = client
            .get(format!("{base}/api/investor-eye/analogues?id=e1"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(analogues["available"], true);
        assert_eq!(analogues["symbol"], "^GSPC");
        assert_eq!(analogues["countries"], json!(["US"]));
        assert_eq!(analogues["analogues"]["availability"], "HISTORICAL");
        assert_eq!(analogues["analogues"]["sampleSize"], 1);

        let reaction: Value = client
            .get(format!("{base}/api/investor-eye/reaction?id=e1"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(reaction["available"], true);
        assert_eq!(reaction["symbol"], "^GSPC");
        assert!(reaction["reaction"]["measures"].as_array().unwrap().len() >= 1);

        let missing: Value = client
            .get(format!("{base}/api/investor-eye/reaction?id=nope"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(missing["available"], false);
        assert_eq!(missing["note"], "Event not found.");

        let unknown_country: Value = client
            .get(format!("{base}/api/investor-eye/reaction?id=e1&symbol=ZZZ"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(unknown_country["available"], false);
        assert_eq!(unknown_country["reaction"]["availability"], "UNAVAILABLE");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
