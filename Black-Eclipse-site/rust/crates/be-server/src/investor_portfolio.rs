//! Native `POST /api/investor-eye/portfolio` — exposure aggregation and event
//! intersections for caller-supplied holdings. Mirrors `computeExposure` +
//! `portfolioIntersections` in `analytics.ts` and the former Next route.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};

use crate::guard;
use crate::investor_events::query_events;

#[derive(Clone)]
struct PortfolioState {
    db: JddsDb,
}

pub fn build_investor_portfolio_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/portfolio", post(post_portfolio))
        .with_state(PortfolioState { db })
}

fn js_number(value: Option<&Value>) -> Option<f64> {
    match value {
        None | Some(Value::Null) => Some(0.0),
        Some(Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()),
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Some(0.0)
            } else {
                trimmed.parse::<f64>().ok().filter(|f| f.is_finite())
            }
        }
        _ => None,
    }
}

fn truthy_string(value: Option<&Value>) -> Option<String> {
    match value {
        None | Some(Value::Null) | Some(Value::Bool(false)) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        Some(Value::Bool(true)) => Some("true".into()),
        _ => None,
    }
}

struct Holding {
    weight: f64,
    country: Option<String>,
    sector: Option<String>,
}

fn parse_holdings(body: &Value) -> Result<Vec<Holding>, ()> {
    let Some(obj) = body.as_object() else {
        return Err(());
    };
    let raw_holdings = match obj.get("holdings") {
        Some(Value::Array(items)) => items.clone(),
        Some(Value::Null) | None => Vec::new(),
        Some(_) => Vec::new(),
    };
    let mut holdings = Vec::new();
    for item in raw_holdings {
        let Some(h) = item.as_object() else { continue };
        let symbol_raw = h
            .get("symbol")
            .filter(|v| !v.is_null())
            .and_then(|v| match v {
                Value::String(s) => Some(s.clone()),
                Value::Number(n) => Some(n.to_string()),
                Value::Bool(b) => Some(b.to_string()),
                _ => None,
            })
            .unwrap_or_default();
        let weight = match js_number(h.get("weight")) {
            Some(w) if w.is_finite() => w,
            _ => continue,
        };
        if symbol_raw.is_empty() {
            continue;
        }
        let country = truthy_string(h.get("country")).map(|c| c.to_uppercase());
        let sector = truthy_string(h.get("sector"));
        holdings.push(Holding {
            weight,
            country,
            sector,
        });
    }
    Ok(holdings)
}

struct Exposure {
    countries: Vec<(String, f64)>,
    sectors: Vec<(String, f64)>,
    total: f64,
    unmapped_weight: f64,
}

fn add_weight(list: &mut Vec<(String, f64)>, key: &str, weight: f64) {
    if let Some((_, existing)) = list.iter_mut().find(|(k, _)| k == key) {
        *existing += weight;
    } else {
        list.push((key.to_string(), weight));
    }
}

fn compute_exposure(holdings: &[Holding]) -> Exposure {
    let mut countries: Vec<(String, f64)> = Vec::new();
    let mut sectors: Vec<(String, f64)> = Vec::new();
    let mut total = 0.0;
    let mut unmapped = 0.0;
    for h in holdings {
        let w = if h.weight.is_finite() { h.weight } else { 0.0 };
        total += w;
        if let Some(country) = &h.country {
            add_weight(&mut countries, country, w);
        } else {
            unmapped += w;
        }
        if let Some(sector) = &h.sector {
            add_weight(&mut sectors, sector, w);
        }
    }
    countries.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    sectors.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    Exposure {
        countries,
        sectors,
        total,
        unmapped_weight: unmapped,
    }
}

fn slices_json(list: &[(String, f64)]) -> Value {
    Value::Array(
        list.iter()
            .map(|(key, weight)| json!({"key": key, "label": key, "weight": weight}))
            .collect(),
    )
}

fn str_list(event: &Value, key: &str) -> Vec<String> {
    event
        .get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn portfolio_intersections(events: &[Value], exposure: &Exposure) -> Vec<Value> {
    let mut out: Vec<(f64, String, Value)> = Vec::new();
    for event in events {
        let matched_countries: Vec<String> = str_list(event, "countries")
            .into_iter()
            .filter(|c| exposure.countries.iter().any(|(k, _)| k == c))
            .collect();
        let matched_sectors: Vec<String> = str_list(event, "sectors")
            .into_iter()
            .filter(|s| exposure.sectors.iter().any(|(k, _)| k == s))
            .collect();
        if matched_countries.is_empty() && matched_sectors.is_empty() {
            continue;
        }
        let exposed_weight: f64 = matched_countries
            .iter()
            .filter_map(|c| exposure.countries.iter().find(|(k, _)| k == c).map(|(_, w)| *w))
            .sum::<f64>()
            + matched_sectors
                .iter()
                .filter_map(|s| exposure.sectors.iter().find(|(k, _)| k == s).map(|(_, w)| *w))
                .sum::<f64>();
        let published = event
            .get("publishedAt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        out.push((
            exposed_weight,
            published,
            json!({
                "event": event,
                "matchedCountries": matched_countries,
                "matchedSectors": matched_sectors,
                "exposedWeight": exposed_weight,
                "relation": "OBSERVED",
            }),
        ));
    }
    out.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(b.1.cmp(&a.1))
    });
    out.into_iter().map(|(_, _, v)| v).collect()
}

async fn post_portfolio(
    State(state): State<PortfolioState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => {
            return (StatusCode::BAD_REQUEST, Json(json!({"error": "invalid_body"}))).into_response()
        }
    };
    let Ok(holdings) = parse_holdings(&body) else {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "invalid_body"}))).into_response();
    };
    let exposure = compute_exposure(&holdings);
    match query_events(state.db.pool(), 168.0, "", "", "", 800).await {
        Ok(events) => {
            let intersections = portfolio_intersections(&events, &exposure);
            let count = intersections.len();
            Json(json!({
                "exposure": {
                    "countries": slices_json(&exposure.countries),
                    "sectors": slices_json(&exposure.sectors),
                    "total": exposure.total,
                    "unmappedWeight": exposure.unmapped_weight,
                },
                "intersections": intersections,
                "intersectionCount": count,
                "windowHours": 168.0,
                "provenance": "LIVE",
                "disclaimer": "Exposure relationships only — this is not investment advice or a recommendation.",
            }))
            .into_response()
        }
        Err(_) => Json(json!({
            "exposure": {"countries": [], "sectors": [], "total": 0, "unmappedWeight": 0},
            "intersections": [],
            "intersectionCount": 0,
            "provenance": "UNAVAILABLE",
            "disclaimer": "Exposure unavailable.",
        }))
        .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[test]
    fn computes_exposure_and_intersections() {
        let holdings = vec![
            Holding { weight: 0.5, country: Some("US".into()), sector: Some("Energy".into()) },
            Holding { weight: 0.3, country: Some("US".into()), sector: Some("Tech".into()) },
            Holding { weight: 0.2, country: None, sector: None },
        ];
        let exposure = compute_exposure(&holdings);
        assert_eq!(exposure.total, 1.0);
        assert_eq!(exposure.unmapped_weight, 0.2);
        assert_eq!(exposure.countries, vec![("US".to_string(), 0.8)]);
        assert_eq!(exposure.sectors.len(), 2);

        let events = vec![
            json!({
                "id": "e1", "title": "US energy event", "countries": ["US"], "sectors": ["Energy"],
                "publishedAt": "2026-01-01T00:00:00.000Z"
            }),
            json!({
                "id": "e2", "title": "US tech event", "countries": ["US"], "sectors": ["Tech"],
                "publishedAt": "2026-01-02T00:00:00.000Z"
            }),
            json!({
                "id": "e3", "title": "Unrelated", "countries": ["FR"], "sectors": ["Retail"],
                "publishedAt": "2026-01-03T00:00:00.000Z"
            }),
        ];
        let hits = portfolio_intersections(&events, &exposure);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0]["event"]["id"], "e1");
        assert_eq!(hits[0]["exposedWeight"], 1.3);
        assert_eq!(hits[0]["matchedCountries"], json!(["US"]));
        assert_eq!(hits[0]["matchedSectors"], json!(["Energy"]));
        assert_eq!(hits[1]["event"]["id"], "e2");
        assert_eq!(hits[1]["exposedWeight"], 1.1);
        assert_eq!(hits[1]["relation"], "OBSERVED");
    }

    #[tokio::test]
    async fn portfolio_route_validates_holdings_and_intersects_events() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-portfolio-test-{}-{}.db",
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
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let ts_ms = now - 3_600_000;
        let (days, rem) = (ts_ms.div_euclid(86_400_000), ts_ms.rem_euclid(86_400_000));
        let z = days + 719_468;
        let era = z / 146_097;
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let y = yoe + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let mo = mp + if mp < 10 { 3 } else { -9 };
        let stamp = format!(
            "{:04}-{mo:02}-{d:02}T{:02}:{:02}:{:02}.000Z",
            y + if mo <= 2 { 1 } else { 0 },
            rem / 3_600_000,
            (rem % 3_600_000) / 60_000,
            (rem % 60_000) / 1000
        );
        sqlx::query(
            r#"INSERT INTO GeopoliticalEvent (id, dedupKey, title, eventType, severity, channels, commodities, sectors, securities, countries, confidence, relevance, relevanceReasons, sourceCount, sources, primarySource, publishedAt, firstSeen, lastUpdated, status)
               VALUES ('e1','d1','Refinery outage','energy','high','[]','["Crude Oil"]','["Energy"]','[]','["US"]',0.8,0.9,'[]',1,'[]','gdelt',?1,?1,?1,'active')"#,
        )
        .bind(&stamp)
        .execute(db.pool())
        .await
        .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_investor_portfolio_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let bad = client
            .post(format!("{base}/api/investor-eye/portfolio"))
            .header("content-type", "application/json")
            .body("{bad")
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        let body: Value = client
            .post(format!("{base}/api/investor-eye/portfolio"))
            .json(&json!({"holdings": [
                {"symbol": "XOM", "weight": 0.6, "country": "us", "sector": "Energy"},
                {"symbol": "AAPL", "weight": 0.4, "country": "US", "sector": "Tech"},
                {"symbol": "", "weight": 0.5},
                {"symbol": "BAD", "weight": "not-a-number"}
            ]}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["intersectionCount"], 1);
        assert_eq!(body["windowHours"], 168.0);
        assert_eq!(body["provenance"], "LIVE");
        assert_eq!(body["exposure"]["countries"][0]["key"], "US");
        assert_eq!(body["exposure"]["countries"][0]["weight"], 1.0);
        assert_eq!(body["exposure"]["sectors"][0]["key"], "Energy");
        assert_eq!(body["intersections"][0]["event"]["id"], "e1");
        assert_eq!(body["intersections"][0]["exposedWeight"], 1.6);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
