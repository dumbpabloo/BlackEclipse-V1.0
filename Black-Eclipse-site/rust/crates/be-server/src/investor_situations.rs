//! Native `GET /api/investor-eye/situations` — recurrence grouping over the
//! stored geopolitical event feed (by event type + primary country), with the
//! same chronological severity-trend math as `src/lib/investor-eye/situations.ts`.

use std::collections::HashMap;

use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};

use crate::investor_companies::country_by_iso2;
use crate::investor_events::query_events;

#[derive(Clone)]
struct SituationsState {
    db: JddsDb,
}

pub fn build_investor_situations_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/situations", get(get_situations))
        .with_state(SituationsState { db })
}

fn severity_weight(sev: &str) -> f64 {
    match sev {
        "critical" => 1.0,
        "high" => 0.75,
        "medium" => 0.45,
        _ => 0.2,
    }
}

fn severity_rank(sev: &str) -> i32 {
    match sev {
        "critical" => 3,
        "high" => 2,
        "medium" => 1,
        _ => 0,
    }
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Parse an ISO date/datetime to epoch milliseconds; date-only is midnight UTC.
pub(crate) fn parse_iso_ms(raw: &str) -> Option<i64> {
    let text = raw.trim();
    if text.len() < 10 {
        return None;
    }
    let b = text.as_bytes();
    if b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let y: i64 = text[0..4].parse().ok()?;
    let m: i64 = text[5..7].parse().ok()?;
    let d: i64 = text[8..10].parse().ok()?;
    let days = days_from_civil(y, m, d);
    let mut ms = days * 86_400_000;
    if text.len() >= 19 && (b[10] == b'T' || b[10] == b' ') {
        let hh: i64 = text[11..13].parse().ok()?;
        let mm: i64 = text[14..16].parse().ok()?;
        let ss: i64 = text[17..19].parse().ok()?;
        ms += hh * 3_600_000 + mm * 60_000 + ss * 1000;
        if text.len() >= 23 && b[19] == b'.' {
            let frac: i64 = text[20..23].parse().ok()?;
            ms += frac;
        }
        if let Some(rest) = text.get(19..) {
            if let Some(pos) = rest.rfind('+') {
                let off = &rest[pos + 1..];
                if off.len() == 5 && off.as_bytes()[2] == b':' {
                    let oh: i64 = off[0..2].parse().ok()?;
                    let om: i64 = off[3..5].parse().ok()?;
                    ms -= (oh * 60 + om) * 60_000;
                }
            }
        }
    }
    Some(ms)
}

fn str_array(value: &Value, key: &str) -> Vec<String> {
    value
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

fn event_id(event: &Value) -> String {
    event
        .get("id")
        .and_then(Value::as_str)
        .or_else(|| event.get("dedupKey").and_then(Value::as_str))
        .unwrap_or("")
        .to_string()
}

fn event_country(event: &Value) -> Option<String> {
    str_array(event, "countries").into_iter().next()
}

fn build_situations(events: &[Value], min_count: usize) -> Vec<Value> {
    let mut groups: Vec<(String, String, String, Vec<&Value>)> = Vec::new();
    for event in events {
        let Some(country) = event_country(event) else {
            continue;
        };
        let event_type = event
            .get("eventType")
            .and_then(Value::as_str)
            .unwrap_or("other")
            .to_string();
        let key = format!("{event_type}|{}", country.to_lowercase());
        if let Some((_, _, _, items)) = groups.iter_mut().find(|(k, _, _, _)| *k == key) {
            items.push(event);
        } else {
            groups.push((key, event_type, country, vec![event]));
        }
    }

    let mut situations: Vec<Value> = Vec::new();
    for (key, event_type, country, mut items) in groups {
        if items.len() < min_count {
            continue;
        }
        items.sort_by_key(|e| {
            e.get("publishedAt")
                .and_then(Value::as_str)
                .and_then(parse_iso_ms)
                .unwrap_or(0)
        });
        // mostCommonPlace: highest frequency, ties broken by longest name.
        let mut place_counts: HashMap<String, i64> = HashMap::new();
        for e in &items {
            if let Some(place) = e.get("placeName").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                *place_counts.entry(place.to_string()).or_insert(0) += 1;
            }
        }
        let top_place = place_counts
            .iter()
            .max_by(|a, b| a.1.cmp(b.1).then(a.0.len().cmp(&b.0.len())))
            .map(|(k, _)| k.clone());
        let distinct_places = place_counts.len();

        let trend: Vec<f64> = items
            .iter()
            .map(|e| severity_weight(e.get("severity").and_then(Value::as_str).unwrap_or("low")))
            .collect();
        let first_at = items[0]
            .get("publishedAt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let last_at = items[items.len() - 1]
            .get("publishedAt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let first_ms = parse_iso_ms(&first_at).unwrap_or(0);
        let last_ms = parse_iso_ms(&last_at).unwrap_or(0);
        let span_hours = (((last_ms - first_ms) as f64 / 3_600_000.0) * 10.0).round() / 10.0;
        let span_hours = span_hours.max(0.0);

        let mut max_severity = "low".to_string();
        for e in &items {
            let sev = e.get("severity").and_then(Value::as_str).unwrap_or("low");
            if severity_rank(sev) > severity_rank(&max_severity) {
                max_severity = sev.to_string();
            }
        }
        let mean_severity_weight =
            ((trend.iter().sum::<f64>() / trend.len() as f64) * 100.0).round() / 100.0;
        let escalating = items.len() >= 3
            && trend[trend.len() - 1] > trend[0] + 0.2;

        let occurrences: Vec<Value> = items
            .iter()
            .map(|e| {
                let title = e
                    .get("headline")
                    .and_then(Value::as_str)
                    .or_else(|| e.get("title").and_then(Value::as_str))
                    .unwrap_or("");
                json!({
                    "eventId": event_id(e),
                    "title": title,
                    "severity": e.get("severity").and_then(Value::as_str).unwrap_or("low"),
                    "publishedAt": e.get("publishedAt").and_then(Value::as_str).unwrap_or(""),
                    "countries": str_array(e, "countries"),
                })
            })
            .collect();

        let area = country_by_iso2(&country)
            .map(|c| c.name.to_string())
            .unwrap_or_else(|| country.clone());
        let mut map = Map::new();
        map.insert("key".into(), json!(key));
        map.insert("eventType".into(), json!(event_type));
        map.insert("country".into(), json!(country));
        map.insert("area".into(), json!(area));
        if let Some(place) = top_place {
            map.insert("topPlace".into(), json!(place));
        }
        map.insert("distinctPlaces".into(), json!(distinct_places));
        map.insert("occurrences".into(), Value::Array(occurrences));
        map.insert("count".into(), json!(items.len()));
        map.insert("firstAt".into(), json!(first_at));
        map.insert("lastAt".into(), json!(last_at));
        map.insert("spanHours".into(), json!(span_hours));
        map.insert("maxSeverity".into(), json!(max_severity));
        map.insert("meanSeverityWeight".into(), json!(mean_severity_weight));
        map.insert("severityTrend".into(), json!(trend));
        map.insert("escalating".into(), json!(escalating));
        situations.push(Value::Object(map));
    }

    situations.sort_by(|a, b| {
        let ca = a.get("count").and_then(Value::as_u64).unwrap_or(0);
        let cb = b.get("count").and_then(Value::as_u64).unwrap_or(0);
        if cb != ca {
            return cb.cmp(&ca);
        }
        let ra = severity_rank(a.get("maxSeverity").and_then(Value::as_str).unwrap_or("low"));
        let rb = severity_rank(b.get("maxSeverity").and_then(Value::as_str).unwrap_or("low"));
        if rb != ra {
            return rb.cmp(&ra);
        }
        let ta = parse_iso_ms(a.get("lastAt").and_then(Value::as_str).unwrap_or("")).unwrap_or(0);
        let tb = parse_iso_ms(b.get("lastAt").and_then(Value::as_str).unwrap_or("")).unwrap_or(0);
        tb.cmp(&ta)
    });
    situations
}

fn situation_key_for(event: &Value) -> Option<String> {
    let country = event_country(event)?;
    let event_type = event
        .get("eventType")
        .and_then(Value::as_str)
        .unwrap_or("other");
    Some(format!("{event_type}|{}", country.to_lowercase()))
}

async fn get_situations(
    State(state): State<SituationsState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let event_id_param = params.get("event").cloned();
    let hours_raw = params
        .get("hours")
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|n| n.is_finite())
        .unwrap_or(168.0);
    let hours = if hours_raw > 0.0 {
        hours_raw.min(24.0 * 30.0)
    } else {
        168.0
    };
    let events = match query_events(state.db.pool(), hours, "", "", "", 800).await {
        Ok(events) => events,
        Err(_) => {
            return Json(json!({"available": false, "note": "Situations unavailable."}))
                .into_response()
        }
    };

    if let Some(wanted_id) = event_id_param {
        let target = events.iter().find(|e| event_id(e) == wanted_id);
        let Some(target) = target else {
            return Json(json!({"available": false, "note": "Event is outside the window."}))
                .into_response();
        };
        let Some(key) = situation_key_for(target) else {
            return Json(json!({
                "available": false,
                "note": "This event has no place or country anchor, so recurrence cannot be grouped."
            }))
            .into_response();
        };
        let situation = build_situations(&events, 1)
            .into_iter()
            .find(|s| s.get("key").and_then(Value::as_str) == Some(key.as_str()));
        let Some(situation) = situation else {
            return Json(json!({
                "available": false,
                "note": "This event has no place or country anchor, so recurrence cannot be grouped."
            }))
            .into_response();
        };
        return Json(json!({"available": true, "situation": situation, "hours": hours}))
            .into_response();
    }

    let mut situations = build_situations(&events, 2);
    situations.truncate(12);
    let available = !situations.is_empty();
    Json(json!({"available": available, "situations": situations, "hours": hours})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::investor_events::build_investor_events_router;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[test]
    fn groups_by_type_and_country_with_trend_math() {
        let events = vec![
            json!({"id": "e1", "eventType": "conflict", "severity": "low", "publishedAt": "2026-01-01T00:00:00.000Z", "countries": ["US"], "placeName": "Washington", "title": "A"}),
            json!({"id": "e2", "eventType": "conflict", "severity": "high", "publishedAt": "2026-01-02T00:00:00.000Z", "countries": ["US"], "placeName": "Washington", "title": "B"}),
            json!({"id": "e3", "eventType": "conflict", "severity": "critical", "publishedAt": "2026-01-03T12:00:00.000Z", "countries": ["US"], "placeName": "New York", "title": "C"}),
            json!({"id": "e4", "eventType": "conflict", "severity": "high", "publishedAt": "2026-01-04T00:00:00.000Z", "countries": ["US"], "title": "D"}),
        ];
        let situations = build_situations(&events, 2);
        assert_eq!(situations.len(), 1);
        let s = &situations[0];
        assert_eq!(s["key"], "conflict|us");
        assert_eq!(s["area"], "United States");
        assert_eq!(s["count"], 4);
        assert_eq!(s["topPlace"], "Washington");
        assert_eq!(s["distinctPlaces"], 2);
        assert_eq!(s["spanHours"], 72.0);
        assert_eq!(s["maxSeverity"], "critical");
        assert_eq!(s["severityTrend"], json!([0.2, 0.75, 1.0, 0.75]));
        assert_eq!(s["meanSeverityWeight"], 0.68);
        assert_eq!(s["escalating"], true);
        assert_eq!(s["occurrences"][0]["eventId"], "e1");
        assert_eq!(s["occurrences"][2]["title"], "C");
    }

    #[tokio::test]
    async fn situations_route_returns_groups_and_event_lookup() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-situations-test-{}-{}.db",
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
        let iso = |ms: i64| {
            let days = ms.div_euclid(86_400_000);
            // good enough for a test within the current era: reuse parser inverse
            let z = days + 719_468;
            let era = z / 146_097;
            let doe = z - era * 146_097;
            let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
            let y = yoe + era * 400;
            let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
            let mp = (5 * doy + 2) / 153;
            let d = doy - (153 * mp + 2) / 5 + 1;
            let m = mp + if mp < 10 { 3 } else { -9 };
            format!(
                "{:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.000Z",
                y + if m <= 2 { 1 } else { 0 },
                (ms.rem_euclid(86_400_000)) / 3_600_000,
                (ms.rem_euclid(3_600_000)) / 60_000,
                (ms.rem_euclid(60_000)) / 1000
            )
        };
        for (i, sev) in ["low", "high", "critical"].iter().enumerate() {
            let ts = iso(now - (3 - i as i64) * 3_600_000);
            sqlx::query(
                r#"INSERT INTO GeopoliticalEvent (id, dedupKey, title, headline, placeName, eventType, severity, channels, commodities, sectors, securities, countries, confidence, relevance, relevanceReasons, sourceCount, sources, primarySource, publishedAt, firstSeen, lastUpdated, status)
                   VALUES (?1, ?1, ?2, ?2, 'Hormuz', 'shipping', ?3, '[]', '["oil"]', '[]', '[]', '["IR"]', 0.8, 0.9, '[]', 1, '[]', 'gdelt', ?4, ?4, ?4, 'active')"#,
            )
            .bind(format!("ev{i}"))
            .bind(format!("Incident {i}"))
            .bind(sev)
            .bind(&ts)
            .execute(db.pool())
            .await
            .unwrap();
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_investor_situations_router(db.clone()).merge(build_investor_events_router(db.clone()));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let body: Value = client
            .get(format!("{base}/api/investor-eye/situations?hours=24"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["available"], true);
        assert_eq!(body["situations"][0]["key"], "shipping|ir");
        assert_eq!(body["situations"][0]["count"], 3);
        assert_eq!(body["situations"][0]["escalating"], true);
        assert_eq!(body["situations"][0]["area"], "Iran");

        let detail: Value = client
            .get(format!("{base}/api/investor-eye/situations?event=ev1&hours=24"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(detail["available"], true);
        assert_eq!(detail["situation"]["count"], 3);

        let missing: Value = client
            .get(format!("{base}/api/investor-eye/situations?event=missing&hours=24"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(missing["available"], false);
        assert_eq!(missing["note"], "Event is outside the window.");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
