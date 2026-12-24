//! Native `GET /api/investor-eye/events/:id` — one stored geopolitical event
//! (by id or dedupKey) with its entity links, mirroring `rowToEvent`.

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

#[derive(Clone)]
struct InvestorEventsState {
    db: JddsDb,
}

pub fn build_investor_events_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/events", get(list_events))
        .route("/api/investor-eye/events/{id}", get(get_event))
        .with_state(InvestorEventsState { db })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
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

fn opt_string(row: &sqlx::sqlite::SqliteRow, col: &str) -> Option<String> {
    row.get::<Option<String>, _>(col).filter(|s| !s.is_empty())
}

fn parse_json_array_strings(raw: Option<&String>) -> Vec<String> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    match serde_json::from_str::<Value>(raw) {
        Ok(Value::Array(items)) => items
            .iter()
            .map(|v| match v {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            })
            .collect(),
        _ => Vec::new(),
    }
}

pub(crate) fn row_to_event(row: &sqlx::sqlite::SqliteRow) -> Value {
    let mut map = Map::new();
    map.insert("id".into(), json!(row.get::<String, _>("id")));
    map.insert("dedupKey".into(), json!(row.get::<String, _>("dedupKey")));
    map.insert("title".into(), json!(row.get::<String, _>("title")));
    for key in ["summary", "headline", "description", "placeName", "category"] {
        if let Some(value) = opt_string(row, key) {
            map.insert(key.into(), json!(value));
        }
    }
    if let Some(raw) = opt_string(row, "actors") {
        if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&raw) {
            if !items.is_empty() {
                map.insert("actors".into(), Value::Array(items));
            }
        }
    }
    if let Some(raw) = opt_string(row, "providerCodes") {
        if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) {
            if !obj.is_empty() {
                map.insert("providerCodes".into(), Value::Object(obj));
            }
        }
    }
    for key in ["geoMethod", "eventType", "severity", "primarySource", "status"] {
        map.insert(key.into(), json!(opt_string(row, key).unwrap_or_default()));
    }
    for (key, col) in [
        ("channels", "channels"),
        ("commodities", "commodities"),
        ("sectors", "sectors"),
        ("securities", "securities"),
        ("countries", "countries"),
        ("relevanceReasons", "relevanceReasons"),
    ] {
        let raw = row.get::<Option<String>, _>(col);
        map.insert(key.into(), json!(parse_json_array_strings(raw.as_ref())));
    }
    if let Some(lon) = row.get::<Option<f64>, _>("lon") {
        map.insert("lon".into(), json!(lon));
    }
    if let Some(lat) = row.get::<Option<f64>, _>("lat") {
        map.insert("lat".into(), json!(lat));
    }
    map.insert(
        "confidence".into(),
        json!(row.get::<Option<f64>, _>("confidence").unwrap_or(0.5)),
    );
    if let Some(relevance) = row.get::<Option<f64>, _>("relevance") {
        map.insert("relevance".into(), json!(relevance));
    }
    map.insert(
        "sourceCount".into(),
        json!(row.get::<Option<i64>, _>("sourceCount").unwrap_or(1)),
    );
    let sources = row
        .get::<Option<String>, _>("sources")
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    map.insert("sources".into(), Value::Array(sources));
    for (key, col) in [
        ("publishedAt", "publishedAt"),
        ("firstSeen", "firstSeen"),
        ("lastUpdated", "lastUpdated"),
    ] {
        let raw: String = row.get(col);
        map.insert(key.into(), json!(iso_z(&raw)));
    }
    Value::Object(map)
}

fn query_param_num(params: &HashMap<String, String>, key: &str, fallback: f64) -> f64 {
    match params.get(key) {
        None => fallback,
        Some(raw) => raw.trim().parse::<f64>().ok().filter(|n| n.is_finite()).unwrap_or(f64::NAN),
    }
}

pub(crate) async fn query_events(
    pool: &sqlx::SqlitePool,
    hours: f64,
    event_type: &str,
    severity: &str,
    iso2: &str,
    limit: i64,
) -> Result<Vec<Value>, sqlx::Error> {
    let since_ms = now_ms() - (hours * 3_600_000.0) as i64;
    let rows = sqlx::query(
        r#"SELECT id, dedupKey, title, summary, headline, description, actors, providerCodes,
                  placeName, geoMethod, eventType, category, severity, channels, commodities,
                  sectors, securities, countries, lon, lat, confidence, relevance,
                  relevanceReasons, sourceCount, sources, primarySource, publishedAt,
                  firstSeen, lastUpdated, status
           FROM GeopoliticalEvent
           WHERE julianday(publishedAt) >= julianday(?1)
             AND (?2 = '' OR eventType = ?2)
             AND (?3 = '' OR severity = ?3)
           ORDER BY relevance DESC, publishedAt DESC LIMIT ?4"#,
    )
    .bind(iso_from_ms(since_ms))
    .bind(event_type)
    .bind(severity)
    .bind(limit)
    .fetch_all(pool)
    .await?;
    let mut events: Vec<Value> = rows.iter().map(row_to_event).collect();
    if !iso2.is_empty() {
        events.retain(|event| {
            event
                .get("countries")
                .and_then(Value::as_array)
                .map(|countries| countries.iter().any(|c| c.as_str() == Some(iso2)))
                .unwrap_or(false)
        });
    }
    Ok(events)
}

async fn list_events(
    State(state): State<InvestorEventsState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let hours_raw = query_param_num(&params, "hours", 24.0);
    let hours = if hours_raw.is_finite() && hours_raw > 0.0 {
        hours_raw.min(24.0 * 30.0)
    } else {
        24.0
    };
    let limit_raw = query_param_num(&params, "limit", 800.0);
    let limit = if limit_raw.is_finite() {
        limit_raw.clamp(1.0, 2000.0)
    } else {
        800.0
    };
    let event_type = params.get("type").cloned().unwrap_or_default();
    let severity = params.get("severity").cloned().unwrap_or_default();
    let iso2 = params
        .get("country")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    let pool = state.db.pool();
    let events = match query_events(
        pool,
        hours,
        &event_type,
        &severity,
        &iso2,
        limit as i64,
    )
    .await
    {
        Ok(events) => events,
        Err(_) => {
            return Json(json!({
                "events": [],
                "total": 0,
                "windowHours": hours,
                "error": "unavailable",
            }))
            .into_response()
        }
    };
    let total = events.len();
    Json(json!({
        "events": events,
        "total": total,
        "windowHours": hours,
    }))
    .into_response()
}

async fn get_event(
    State(state): State<InvestorEventsState>,
    Path(id): Path<String>,
) -> Response {
    let pool = state.db.pool();
    let row = match sqlx::query(
        r#"SELECT id, dedupKey, title, summary, headline, description, actors, providerCodes,
                  placeName, geoMethod, eventType, category, severity, channels, commodities,
                  sectors, securities, countries, lon, lat, confidence, relevance,
                  relevanceReasons, sourceCount, sources, primarySource, publishedAt,
                  firstSeen, lastUpdated, status
           FROM GeopoliticalEvent WHERE id = ?1 OR dedupKey = ?1 LIMIT 1"#,
    )
    .bind(&id)
    .fetch_optional(pool)
    .await
    {
        Ok(Some(row)) => row,
        Ok(None) => return (StatusCode::NOT_FOUND, Json(json!({"error": "not_found"}))).into_response(),
        Err(_) => return Json(json!({"error": "unavailable"})).into_response(),
    };
    let event = row_to_event(&row);
    let event_id: String = row.get("id");
    let entity_rows = sqlx::query(
        "SELECT kind, entityId, name, lon, lat FROM EventEntity WHERE eventId = ?1",
    )
    .bind(&event_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    let entities: Vec<Value> = entity_rows
        .iter()
        .map(|entity| {
            let mut map = Map::new();
            map.insert("kind".into(), json!(entity.get::<String, _>("kind")));
            map.insert("entityId".into(), json!(entity.get::<String, _>("entityId")));
            map.insert("name".into(), json!(entity.get::<String, _>("name")));
            if let Some(lon) = entity.get::<Option<f64>, _>("lon") {
                map.insert("lon".into(), json!(lon));
            }
            if let Some(lat) = entity.get::<Option<f64>, _>("lat") {
                map.insert("lat".into(), json!(lat));
            }
            Value::Object(map)
        })
        .collect();
    Json(json!({"event": event, "entities": entities})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn returns_event_with_entities_by_id_and_dedup_key() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-events-test-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            r#"CREATE TABLE GeopoliticalEvent (
                id TEXT PRIMARY KEY, dedupKey TEXT NOT NULL, title TEXT NOT NULL, summary TEXT,
                headline TEXT, description TEXT, actors TEXT, providerCodes TEXT, placeName TEXT,
                geoMethod TEXT, eventType TEXT NOT NULL, category TEXT, severity TEXT NOT NULL,
                channels TEXT, commodities TEXT, sectors TEXT, securities TEXT, countries TEXT,
                lon REAL, lat REAL, confidence REAL, relevance REAL, relevanceReasons TEXT,
                sourceCount INTEGER, sources TEXT, primarySource TEXT NOT NULL,
                publishedAt DATETIME NOT NULL, firstSeen DATETIME NOT NULL,
                lastUpdated DATETIME NOT NULL, status TEXT NOT NULL)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            r#"CREATE TABLE EventEntity (id TEXT PRIMARY KEY, eventId TEXT NOT NULL, kind TEXT NOT NULL,
                entityId TEXT NOT NULL, name TEXT NOT NULL, lon REAL, lat REAL, createdAt DATETIME)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            r#"INSERT INTO GeopoliticalEvent (id, dedupKey, title, summary, headline, description,
                actors, providerCodes, placeName, geoMethod, eventType, category, severity,
                channels, commodities, sectors, securities, countries, lon, lat, confidence,
                relevance, relevanceReasons, sourceCount, sources, primarySource, publishedAt,
                firstSeen, lastUpdated, status)
               VALUES ('e1','dk1','Strait closed','Summary','Headline',NULL,
                '[{"name":"Actor A","countryCode":"IR"}]','{"cameoRoot":"19"}','Hormuz','provider',
                'shipping',NULL,'high','["energy","trade"]','["oil"]','["shipping"]','[]',
                '["IR","US"]',56.3,26.5,0.8,0.9,'["chokepoint"]',2,
                '[{"id":"gdelt","name":"GDELT"}]','gdelt',
                strftime('%Y-%m-%dT%H:%M:%f+00:00','now'),
                strftime('%Y-%m-%dT%H:%M:%f+00:00','now'),
                strftime('%Y-%m-%dT%H:%M:%f+00:00','now'),'active')"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO EventEntity (id, eventId, kind, entityId, name, lon, lat, createdAt) VALUES ('en1','e1','country','IR','Iran',NULL,NULL,'2026-01-02T10:01:00.000+00:00')",
        )
        .execute(db.pool())
        .await
        .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_investor_events_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        for key in ["e1", "dk1"] {
            let body: Value = client
                .get(format!("{base}/api/investor-eye/events/{key}"))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            let event = &body["event"];
            assert_eq!(event["id"], "e1");
            assert_eq!(event["dedupKey"], "dk1");
            assert_eq!(event["headline"], "Headline");
            assert_eq!(event["actors"][0]["name"], "Actor A");
            assert_eq!(event["providerCodes"]["cameoRoot"], "19");
            assert_eq!(event["channels"], json!(["energy", "trade"]));
            assert_eq!(event["countries"], json!(["IR", "US"]));
            assert_eq!(event["publishedAt"].as_str().unwrap().len(), 24);
            assert!(event["publishedAt"].as_str().unwrap().ends_with('Z'));
            assert!(event.get("description").is_none());
            assert_eq!(body["entities"][0]["kind"], "country");
            assert_eq!(body["entities"][0]["name"], "Iran");
            assert!(body["entities"][0].get("lon").is_none());
        }
        let missing = client
            .get(format!("{base}/api/investor-eye/events/nope"))
            .send()
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);

        let list: Value = client
            .get(format!("{base}/api/investor-eye/events?hours=1&country=IR&limit=10"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(list["total"], 1);
        assert_eq!(list["events"][0]["id"], "e1");
        assert_eq!(list["windowHours"], 1.0);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
