//! Native Investor Eye company/country routes:
//! - `GET /api/investor-eye/companies` (JDDS Asset universe positioned by HQ country)
//! - `GET /api/investor-eye/countries/:id` (country intelligence + metrics)

use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::investor_countries::{CountryDef, COUNTRIES};
use crate::investor_economy::country_metrics;
use crate::investor_events::query_events;

#[derive(Clone)]
struct InvestorGeoState {
    db: JddsDb,
}

pub fn build_investor_geo_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/companies", get(get_companies))
        .route("/api/investor-eye/countries/{id}", get(get_country))
        .with_state(InvestorGeoState { db })
}

pub(crate) fn country_by_iso2(code: &str) -> Option<&'static CountryDef> {
    let key = code.trim().to_uppercase();
    if key.is_empty() {
        return None;
    }
    COUNTRIES.iter().find(|c| c.iso2 == key)
}

pub(crate) fn normalise_key(text: &str) -> String {
    let mut out = String::new();
    let mut last_space = true;
    for ch in text.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_space = false;
        } else if !last_space {
            out.push(' ');
            last_space = true;
        }
    }
    out.trim().to_string()
}

fn resolve_country(text: &str) -> Option<&'static CountryDef> {
    let key = normalise_key(text);
    if key.is_empty() {
        return None;
    }
    // Exact matches: country names first, then aliases, preserving catalog order.
    for country in COUNTRIES {
        if normalise_key(country.name) == key {
            return Some(country);
        }
    }
    for country in COUNTRIES {
        for alias in country.aliases {
            if normalise_key(alias) == key {
                return Some(country);
            }
        }
    }
    // Containment pass for reasonably long aliases.
    for country in COUNTRIES {
        for alias in country.aliases {
            let alias_key = normalise_key(alias);
            if alias_key.len() < 4 {
                continue;
            }
            if key == alias_key
                || key.starts_with(&format!("{alias_key} "))
                || key.ends_with(&format!(" {alias_key}"))
                || key.contains(&format!(" {alias_key} "))
            {
                return Some(country);
            }
        }
    }
    None
}

fn company_country(
    country: Option<&str>,
    market_id: Option<&str>,
) -> Option<&'static CountryDef> {
    if let Some(country) = country {
        if let Some(def) = country_by_iso2(country) {
            return Some(def);
        }
        if !country.trim().is_empty() {
            if let Some(def) = resolve_country(country) {
                return Some(def);
            }
        }
    }
    market_id.and_then(country_by_iso2)
}

fn param_number(params: &HashMap<String, String>, key: &str, fallback: f64) -> f64 {
    match params.get(key) {
        None => fallback,
        Some(raw) => raw
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
            .unwrap_or(f64::NAN),
    }
}

async fn get_companies(
    State(state): State<InvestorGeoState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let raw_limit = param_number(&params, "limit", 200.0);
    let limit = if raw_limit.is_finite() {
        raw_limit.clamp(1.0, 500.0) as i64
    } else {
        200
    };
    let pool = state.db.pool();
    let rows = match sqlx::query(
        r#"SELECT a.symbol, a.name, a.country, a.sector, a.marketId,
                  p.changePct, p.marketCap
           FROM Asset a JOIN Price p ON p.assetId = a.id
           WHERE a.isActive = 1
           ORDER BY p.marketCap DESC LIMIT ?1"#,
    )
    .bind(limit)
    .fetch_all(pool)
    .await
    {
        Ok(rows) => rows,
        Err(_) => return Json(json!({"companies": [], "total": 0})).into_response(),
    };
    let mut companies = Vec::new();
    for row in rows {
        let symbol: String = row.get("symbol");
        let name: String = row.get("name");
        let country: Option<String> = row.get("country");
        let sector: Option<String> = row.get("sector");
        let market_id: Option<String> = row.get("marketId");
        let Some(def) = company_country(country.as_deref(), market_id.as_deref()) else {
            continue;
        };
        let mut map = Map::new();
        map.insert("symbol".into(), json!(symbol));
        map.insert("name".into(), json!(name));
        map.insert("iso2".into(), json!(def.iso2));
        if let Some(sector) = sector {
            map.insert("sector".into(), json!(sector));
        }
        if let Some(change) = row.get::<Option<f64>, _>("changePct") {
            map.insert("changePct".into(), json!(change));
        }
        if let Some(cap) = row.get::<Option<f64>, _>("marketCap") {
            map.insert("marketCap".into(), json!(cap));
        }
        map.insert("lon".into(), json!(def.lon));
        map.insert("lat".into(), json!(def.lat));
        companies.push(Value::Object(map));
    }
    let total = companies.len();
    Json(json!({"companies": companies, "total": total})).into_response()
}

async fn get_country(
    State(state): State<InvestorGeoState>,
    Path(id): Path<String>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let def = country_by_iso2(&id).or_else(|| country_by_iso2(&id.to_uppercase()));
    let iso2 = def
        .map(|d| d.iso2.to_string())
        .unwrap_or_else(|| id.to_uppercase());
    let hours_raw = param_number(&params, "hours", 168.0);
    let hours = if hours_raw.is_finite() && hours_raw > 0.0 {
        hours_raw.min(24.0 * 30.0)
    } else {
        168.0
    };
    let pool = state.db.pool();
    let events = match query_events(pool, hours, "", "", &iso2, 200).await {
        Ok(events) => events,
        Err(_) => {
            return Json(json!({
                "country": {"iso2": iso2, "name": def.map(|d| d.name).unwrap_or(&iso2)},
                "events": [],
                "eventCount": 0,
                "metrics": [],
                "metricsProvenance": "UNAVAILABLE",
                "windowHours": hours,
            }))
            .into_response()
        }
    };
    let (metrics, provenance) = country_metrics(&iso2).await;
    let mut country = Map::new();
    country.insert("iso2".into(), json!(iso2));
    match def {
        Some(def) => {
            if !def.iso3.is_empty() {
                country.insert("iso3".into(), json!(def.iso3));
            }
            country.insert("name".into(), json!(def.name));
            if !def.region.is_empty() {
                country.insert("region".into(), json!(def.region));
            }
            country.insert("lon".into(), json!(def.lon));
            country.insert("lat".into(), json!(def.lat));
            if let Some(market) = def.market_id {
                country.insert("marketId".into(), json!(market));
            }
            if let Some(currency) = def.currency {
                country.insert("currency".into(), json!(currency));
            }
        }
        None => {
            country.insert("name".into(), json!(iso2));
        }
    }
    let event_count = events.len();
    Json(json!({
        "country": Value::Object(country),
        "events": events,
        "eventCount": event_count,
        "metrics": metrics,
        "metricsProvenance": provenance,
        "windowHours": hours,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn companies_and_country_route_use_stored_universe() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-geo-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE Asset (id TEXT PRIMARY KEY, marketId TEXT, symbol TEXT, name TEXT, country TEXT, sector TEXT, isActive INTEGER DEFAULT 1)",
            "CREATE TABLE Price (id TEXT PRIMARY KEY, assetId TEXT, changePct REAL, marketCap REAL)",
            "CREATE TABLE GeopoliticalEvent (id TEXT PRIMARY KEY, dedupKey TEXT, title TEXT, summary TEXT, headline TEXT, description TEXT, actors TEXT, providerCodes TEXT, placeName TEXT, geoMethod TEXT, eventType TEXT, category TEXT, severity TEXT, channels TEXT, commodities TEXT, sectors TEXT, securities TEXT, countries TEXT, lon REAL, lat REAL, confidence REAL, relevance REAL, relevanceReasons TEXT, sourceCount INTEGER, sources TEXT, primarySource TEXT, publishedAt DATETIME, firstSeen DATETIME, lastUpdated DATETIME, status TEXT)",
            "CREATE TABLE EventEntity (id TEXT PRIMARY KEY, eventId TEXT, kind TEXT, entityId TEXT, name TEXT, lon REAL, lat REAL, createdAt DATETIME)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        sqlx::query("INSERT INTO Asset VALUES ('a1','US','AAPL','Apple','United States','Tech',1)")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO Price VALUES ('p1','a1',1.5,3000)")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO Asset VALUES ('a2','PK','OGDC','OGDC','', 'Energy',1)")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO Price VALUES ('p2','a2',-0.5,200)")
            .execute(db.pool())
            .await
            .unwrap();
        // Unmapped asset is omitted.
        sqlx::query("INSERT INTO Asset VALUES ('a3','ZZ','ZZZ','No Country',NULL,NULL,1)")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO Price VALUES ('p3','a3',0,10)")
            .execute(db.pool())
            .await
            .unwrap();

        let app = build_investor_geo_router(db.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let companies: Value = client
            .get(format!("{base}/api/investor-eye/companies?limit=10"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(companies["total"], 2);
        assert_eq!(companies["companies"][0]["symbol"], "AAPL");
        assert_eq!(companies["companies"][0]["iso2"], "US");
        assert_eq!(companies["companies"][0]["marketCap"], 3000.0);
        assert_eq!(companies["companies"][1]["symbol"], "OGDC");
        assert_eq!(companies["companies"][1]["iso2"], "PK");
        assert_eq!(companies["companies"][1]["changePct"], -0.5);

        let country: Value = client
            .get(format!("{base}/api/investor-eye/countries/us?hours=1"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(country["country"]["iso2"], "US");
        assert_eq!(country["country"]["name"], "United States");
        assert_eq!(country["country"]["currency"], "USD");
        assert_eq!(country["events"].as_array().unwrap().len(), 0);
        assert_eq!(country["windowHours"], 1.0);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
