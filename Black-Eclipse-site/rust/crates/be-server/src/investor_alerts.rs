//! Native `/api/investor-eye/alerts` — deterministic event alert rules stored
//! in `SystemConfig` (`investor-eye:alert-rules`) with on-demand evaluation over
//! the stored event window. Mirrors `src/lib/investor-eye/alert-rules.ts` and
//! the former Next route.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::guard;
use crate::investor_events::query_events;

const ALERT_RULES_KEY: &str = "investor-eye:alert-rules";
const MAX_RULES: usize = 50;
const SEVERITIES: &[&str] = &["low", "medium", "high", "critical"];
static RULE_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
struct InvestorAlertsState {
    db: JddsDb,
}

pub fn build_investor_alerts_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/investor-eye/alerts",
            get(get_alerts).post(post_alert).delete(delete_alert),
        )
        .with_state(InvestorAlertsState { db })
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

fn new_rule_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0) as u64;
    let seq = RULE_COUNTER.fetch_add(1, Ordering::Relaxed);
    // 8 lowercase base-36-ish characters like Math.random().toString(36).slice(2,10)
    let mut value = (nanos ^ (seq.wrapping_mul(0x9e37_79b9_7f4a_7c15))) & 0xffff_ffff;
    let mut chars = String::new();
    const ALPHABET: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    for _ in 0..8 {
        chars.push(ALPHABET[(value % 36) as usize] as char);
        value /= 36;
    }
    format!("rule-{chars}")
}

fn severity_rank(sev: &str) -> i32 {
    match sev {
        "critical" => 3,
        "high" => 2,
        "medium" => 1,
        _ => 0,
    }
}

/// Number() coercion for JSON values (numbers, numeric strings, booleans).
fn as_number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Some(0.0)
            } else {
                trimmed.parse::<f64>().ok().filter(|f| f.is_finite())
            }
        }
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Value::Null => Some(0.0),
        _ => None,
    }
}

fn as_unit(value: Option<&Value>) -> f64 {
    value
        .and_then(as_number)
        .map(|n| n.clamp(0.0, 1.0))
        .unwrap_or(0.0)
}

fn as_strings(value: Option<&Value>, max: usize) -> Vec<String> {
    let Some(Value::Array(items)) = value else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .take(max)
        .map(str::to_string)
        .collect()
}

fn parse_rule(input: &Value) -> Result<Value, String> {
    let Some(raw) = input.as_object() else {
        return Err("Rule must be an object.".into());
    };
    let name: String = raw
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(80).collect())
        .ok_or_else(|| "Rule name is required.".to_string())?;
    let event_types: Vec<String> = raw
        .get("eventTypes")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let min_severity = raw
        .get("minSeverity")
        .and_then(Value::as_str)
        .filter(|s| SEVERITIES.contains(s))
        .unwrap_or("high")
        .to_string();
    let near = match raw.get("near") {
        Some(Value::Object(_)) => {
            let near = raw.get("near").unwrap();
            let lat = near.get("lat").and_then(as_number);
            let lon = near.get("lon").and_then(as_number);
            let radius = near.get("radiusKm").and_then(as_number);
            match (lat, lon, radius) {
                (Some(lat), Some(lon), Some(radius))
                    if (-90.0..=90.0).contains(&lat)
                        && (-180.0..=180.0).contains(&lon)
                        && radius > 0.0 =>
                {
                    Some(json!({
                        "lat": lat,
                        "lon": lon,
                        "radiusKm": radius.min(20000.0),
                    }))
                }
                _ => return Err("Geographic focus needs a valid lat, lon and radius.".into()),
            }
        }
        _ => None,
    };
    let id = raw
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(new_rule_id);
    let created_at = raw
        .get("createdAt")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| iso_from_ms(now_ms()));
    let enabled = raw.get("enabled").map(|v| v != &Value::Bool(false)).unwrap_or(true);
    let countries: Vec<String> = as_strings(raw.get("countries"), 30)
        .into_iter()
        .map(|c| c.to_uppercase())
        .collect();
    let mut rule = Map::new();
    rule.insert("id".into(), json!(id));
    rule.insert("name".into(), json!(name));
    rule.insert("enabled".into(), json!(enabled));
    rule.insert("createdAt".into(), json!(created_at));
    rule.insert("eventTypes".into(), json!(event_types));
    rule.insert("minSeverity".into(), json!(min_severity));
    rule.insert("minConfidence".into(), json!(as_unit(raw.get("minConfidence"))));
    rule.insert("minRelevance".into(), json!(as_unit(raw.get("minRelevance"))));
    rule.insert("countries".into(), json!(countries));
    rule.insert("commodities".into(), json!(as_strings(raw.get("commodities"), 30)));
    rule.insert("keywords".into(), json!(as_strings(raw.get("keywords"), 10)));
    if let Some(near) = near {
        rule.insert("near".into(), near);
    }
    Ok(Value::Object(rule))
}

fn str_list(rule: &Value, key: &str) -> Vec<String> {
    rule.get(key)
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default()
}

fn distance_km(a_lat: f64, a_lon: f64, b_lat: f64, b_lon: f64) -> f64 {
    let radius = 6371.0_f64;
    let to_rad = |d: f64| d * std::f64::consts::PI / 180.0;
    let d_lat = to_rad(b_lat - a_lat);
    let d_lon = to_rad(b_lon - a_lon);
    let lat1 = to_rad(a_lat);
    let lat2 = to_rad(b_lat);
    let h = (d_lat / 2.0).sin().powi(2)
        + lat1.cos() * lat2.cos() * (d_lon / 2.0).sin().powi(2);
    (2.0 * radius * h.sqrt().min(1.0).asin()).round()
}

fn event_id(event: &Value) -> String {
    event
        .get("id")
        .and_then(Value::as_str)
        .or_else(|| event.get("dedupKey").and_then(Value::as_str))
        .unwrap_or("")
        .to_string()
}

fn event_has(event: &Value, key: &str, needle: &str) -> bool {
    event
        .get(key)
        .and_then(Value::as_array)
        .map(|arr| arr.iter().any(|v| v.as_str() == Some(needle)))
        .unwrap_or(false)
}

fn match_rule(event: &Value, rule: &Value) -> Option<Value> {
    if rule.get("enabled").and_then(Value::as_bool) == Some(false) {
        return None;
    }
    let event_types = str_list(rule, "eventTypes");
    let min_severity = rule
        .get("minSeverity")
        .and_then(Value::as_str)
        .unwrap_or("low");
    let min_confidence = rule.get("minConfidence").and_then(Value::as_f64).unwrap_or(0.0);
    let min_relevance = rule.get("minRelevance").and_then(Value::as_f64).unwrap_or(0.0);
    let countries = str_list(rule, "countries");
    let commodities = str_list(rule, "commodities");
    let keywords = str_list(rule, "keywords");
    let near = rule.get("near").filter(|v| v.is_object());
    let has_predicate = !event_types.is_empty()
        || min_severity != "low"
        || min_confidence > 0.0
        || min_relevance > 0.0
        || !countries.is_empty()
        || !commodities.is_empty()
        || !keywords.is_empty()
        || near.is_some();
    if !has_predicate {
        return None;
    }
    let mut reasons: Vec<String> = Vec::new();
    let eid = event_id(event);
    let event_type = event.get("eventType").and_then(Value::as_str).unwrap_or("");
    let severity = event.get("severity").and_then(Value::as_str).unwrap_or("low");

    if !event_types.is_empty() {
        if !event_types.iter().any(|t| t == event_type) {
            return None;
        }
        reasons.push(format!("type {event_type}"));
    }
    if min_severity != "low" {
        if severity_rank(severity) < severity_rank(min_severity) {
            return None;
        }
        reasons.push(format!("severity {severity} ≥ {min_severity}"));
    }
    if min_confidence > 0.0 {
        let confidence = event.get("confidence").and_then(Value::as_f64).unwrap_or(0.5);
        if confidence < min_confidence {
            return None;
        }
        reasons.push(format!("confidence {confidence:.2} ≥ {min_confidence}"));
    }
    if min_relevance > 0.0 {
        let relevance = event.get("relevance").and_then(Value::as_f64).unwrap_or(0.0);
        if relevance < min_relevance {
            return None;
        }
        reasons.push(format!(
            "relevance {}% ≥ {}%",
            (relevance * 100.0).round() as i64,
            (min_relevance * 100.0).round() as i64
        ));
    }
    if !countries.is_empty() {
        let hit: Vec<&str> = countries
            .iter()
            .filter(|c| event_has(event, "countries", c))
            .map(String::as_str)
            .collect();
        if hit.is_empty() {
            return None;
        }
        reasons.push(format!("country {}", hit.join(", ")));
    }
    if !commodities.is_empty() {
        let lowered: Vec<String> = event
            .get("commodities")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_lowercase)
                    .collect()
            })
            .unwrap_or_default();
        let hit: Vec<&str> = commodities
            .iter()
            .filter(|want| {
                let w = want.to_lowercase();
                lowered.iter().any(|have| have.contains(&w))
            })
            .map(String::as_str)
            .collect();
        if hit.is_empty() {
            return None;
        }
        reasons.push(format!("commodity {}", hit.join(", ")));
    }
    if !keywords.is_empty() {
        let title = event.get("title").and_then(Value::as_str).unwrap_or("");
        let summary = event.get("summary").and_then(Value::as_str).unwrap_or("");
        let hay = format!("{title} {summary}").to_lowercase();
        let hit: Vec<&str> = keywords
            .iter()
            .filter(|k| {
                let trimmed = k.trim();
                !trimmed.is_empty() && hay.contains(&trimmed.to_lowercase())
            })
            .map(String::as_str)
            .collect();
        if hit.is_empty() {
            return None;
        }
        reasons.push(format!("matched \"{}\"", hit.join("\", \"")));
    }
    let mut dist: Option<f64> = None;
    if let Some(near) = near {
        let (Some(lat), Some(lon)) = (
            event.get("lat").and_then(Value::as_f64),
            event.get("lon").and_then(Value::as_f64),
        ) else {
            return None;
        };
        let near_lat = near.get("lat").and_then(Value::as_f64)?;
        let near_lon = near.get("lon").and_then(Value::as_f64)?;
        let radius = near.get("radiusKm").and_then(Value::as_f64)?;
        let d = distance_km(near_lat, near_lon, lat, lon);
        if d > radius {
            return None;
        }
        reasons.push(format!("{d} km from focus (≤ {radius} km)"));
        dist = Some(d);
    }
    let mut out = Map::new();
    out.insert("ruleId".into(), rule.get("id").cloned().unwrap_or(Value::Null));
    out.insert("eventId".into(), json!(eid));
    out.insert("reasons".into(), json!(reasons));
    if let Some(d) = dist {
        out.insert("distanceKm".into(), json!(d));
    }
    Some(Value::Object(out))
}

fn evaluate_rules(events: &[Value], rules: &[Value]) -> Value {
    let mut matches: Vec<Value> = Vec::new();
    let mut triggered: Vec<String> = Vec::new();
    for rule in rules {
        if rule.get("enabled").and_then(Value::as_bool) == Some(false) {
            continue;
        }
        let rule_id = rule.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        for event in events {
            if let Some(m) = match_rule(event, rule) {
                if !triggered.iter().any(|t| t == &rule_id) {
                    triggered.push(rule_id.clone());
                }
                matches.push(m);
            }
        }
    }
    let provenance = if events.is_empty() { "UNAVAILABLE" } else { "LIVE" };
    json!({
        "matches": matches,
        "triggeredRuleIds": triggered,
        "evaluated": events.len(),
        "provenance": provenance,
    })
}

async fn read_rules(db: &JddsDb) -> Vec<Value> {
    let row = sqlx::query("SELECT value FROM SystemConfig WHERE key = ?1")
        .bind(ALERT_RULES_KEY)
        .fetch_optional(db.pool())
        .await
        .ok()
        .flatten();
    let Some(row) = row else {
        return Vec::new();
    };
    let raw: String = row.try_get("value").unwrap_or_default();
    let parsed: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!({"rules": []}));
    parsed
        .get("rules")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

async fn write_rules(db: &JddsDb, rules: &[Value]) -> Result<(), String> {
    let value = json!({"rules": rules}).to_string();
    sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(ALERT_RULES_KEY)
    .bind(value)
    .execute(db.pool())
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn get_alerts(
    State(state): State<InvestorAlertsState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let rules = read_rules(&state.db).await;
    if params.get("evaluate").map(String::as_str) != Some("1") {
        return Json(json!({"rules": rules, "presets": true})).into_response();
    }
    let hours_raw = params
        .get("hours")
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|n| n.is_finite())
        .unwrap_or(24.0);
    let hours = if hours_raw > 0.0 {
        hours_raw.min(24.0 * 30.0)
    } else {
        24.0
    };
    match query_events(state.db.pool(), hours, "", "", "", 800).await {
        Ok(events) => {
            let evaluation = evaluate_rules(&events, &rules);
            let matched_ids: Vec<String> = evaluation
                .get("matches")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m.get("eventId").and_then(Value::as_str))
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let matched_events: Vec<Value> = matched_ids
                .iter()
                .filter_map(|id| {
                    events.iter().find(|e| {
                        e.get("id").and_then(Value::as_str) == Some(id.as_str())
                            || e.get("dedupKey").and_then(Value::as_str) == Some(id.as_str())
                    })
                })
                .cloned()
                .collect();
            Json(json!({
                "rules": rules,
                "evaluation": evaluation,
                "events": matched_events,
                "hours": hours,
            }))
            .into_response()
        }
        Err(_) => Json(json!({
            "rules": rules,
            "evaluation": Value::Null,
            "error": "Evaluation unavailable.",
        }))
        .into_response(),
    }
}

async fn post_alert(
    State(state): State<InvestorAlertsState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
    let source = body.get("rule").unwrap_or(&body);
    let parsed = match parse_rule(source) {
        Ok(rule) => rule,
        Err(message) => {
            return (StatusCode::BAD_REQUEST, Json(json!({"error": message}))).into_response()
        }
    };
    let mut rules = read_rules(&state.db).await;
    let parsed_id = parsed.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    if let Some(idx) = rules
        .iter()
        .position(|r| r.get("id").and_then(Value::as_str) == Some(parsed_id.as_str()))
    {
        let created_at = rules[idx].get("createdAt").cloned();
        let mut merged = rules[idx].as_object().cloned().unwrap_or_default();
        if let Some(obj) = parsed.as_object() {
            for (k, v) in obj {
                merged.insert(k.clone(), v.clone());
            }
        }
        if let Some(created_at) = created_at {
            merged.insert("createdAt".into(), created_at);
        }
        rules[idx] = Value::Object(merged);
    } else {
        if rules.len() >= MAX_RULES {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": format!("At most {MAX_RULES} rules.")})),
            )
                .into_response();
        }
        rules.push(parsed);
    }
    if let Err(message) = write_rules(&state.db, &rules).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": message})),
        )
            .into_response();
    }
    Json(json!({"rules": rules})).into_response()
}

async fn delete_alert(
    State(state): State<InvestorAlertsState>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let Some(id) = params.get("id").filter(|s| !s.is_empty()) else {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "id is required"}))).into_response();
    };
    let rules: Vec<Value> = read_rules(&state.db)
        .await
        .into_iter()
        .filter(|r| r.get("id").and_then(Value::as_str) != Some(id.as_str()))
        .collect();
    if let Err(message) = write_rules(&state.db, &rules).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": message})),
        )
            .into_response();
    }
    Json(json!({"rules": rules})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[test]
    fn parses_rules_and_validates_near_fences() {
        let parsed = parse_rule(&json!({
            "name": "  Tanker alert  ",
            "eventTypes": ["shipping"],
            "minSeverity": "high",
            "minConfidence": 1.5,
            "minRelevance": -0.2,
            "countries": [" ir "],
            "commodities": ["Crude Oil"],
            "keywords": ["tanker", "  "],
            "near": {"lat": 26, "lon": 56, "radiusKm": 99999}
        }))
        .unwrap();
        assert!(parsed["id"].as_str().unwrap().starts_with("rule-"));
        assert_eq!(parsed["id"].as_str().unwrap().len(), 13);
        assert_eq!(parsed["name"], "Tanker alert");
        assert_eq!(parsed["minConfidence"], 1.0);
        assert_eq!(parsed["minRelevance"], 0.0);
        assert_eq!(parsed["countries"], json!(["IR"]));
        assert_eq!(parsed["keywords"], json!(["tanker"]));
        assert_eq!(parsed["near"]["radiusKm"], 20000.0);
        assert_eq!(parsed["enabled"], true);

        assert_eq!(
            parse_rule(&json!({"name": ""})).unwrap_err(),
            "Rule name is required."
        );
        assert_eq!(
            parse_rule(&json!({"name": "x", "near": {"lat": 120, "lon": 0, "radiusKm": 5}}))
                .unwrap_err(),
            "Geographic focus needs a valid lat, lon and radius."
        );
    }

    #[test]
    fn matches_rules_with_reasons_and_empty_rule_never_matches() {
        let event = json!({
            "id": "e1",
            "title": "Tanker attacked near strait",
            "summary": "Crude shipments pause",
            "eventType": "shipping",
            "severity": "high",
            "confidence": 0.8,
            "relevance": 0.9,
            "countries": ["IR"],
            "commodities": ["Crude Oil"],
            "lat": 26.5,
            "lon": 56.2
        });
        let rule = parse_rule(&json!({
            "id": "r1",
            "name": "Tanker",
            "eventTypes": ["shipping"],
            "minSeverity": "high",
            "minConfidence": 0.5,
            "minRelevance": 0.5,
            "countries": ["IR"],
            "commodities": ["oil"],
            "keywords": ["tanker"],
            "near": {"lat": 26, "lon": 56, "radiusKm": 100}
        }))
        .unwrap();
        let matched = match_rule(&event, &rule).unwrap();
        assert_eq!(matched["ruleId"], "r1");
        assert_eq!(matched["eventId"], "e1");
        assert_eq!(matched["reasons"], json!([
            "type shipping",
            "severity high ≥ high",
            "confidence 0.80 ≥ 0.5",
            "relevance 90% ≥ 50%",
            "country IR",
            "commodity oil",
            "matched \"tanker\"",
            "59 km from focus (≤ 100 km)"
        ]));
        assert_eq!(matched["distanceKm"], 59.0);

        let empty_rule = parse_rule(&json!({"id": "r2", "name": "Nothing", "minSeverity": "low"})).unwrap();
        assert!(match_rule(&event, &empty_rule).is_none());
        let disabled = parse_rule(&json!({"id": "r3", "name": "Off", "enabled": false, "eventTypes": ["shipping"]})).unwrap();
        assert!(match_rule(&event, &disabled).is_none());

        let evaluation = evaluate_rules(&[event.clone()], &[rule]);
        assert_eq!(evaluation["evaluated"], 1);
        assert_eq!(evaluation["provenance"], "LIVE");
        assert_eq!(evaluation["triggeredRuleIds"], json!(["r1"]));
        let empty = evaluate_rules(&[], &[]);
        assert_eq!(empty["provenance"], "UNAVAILABLE");
    }

    #[tokio::test]
    async fn alerts_route_crud_and_evaluation() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-alerts-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)")
            .execute(db.pool())
            .await
            .unwrap();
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
        let ts = now - 3_600_000;
        let (days, rem) = (ts.div_euclid(86_400_000), ts.rem_euclid(86_400_000));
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
               VALUES ('e1','d1','Tanker struck','shipping','high','[]','["Crude Oil"]','[]','[]','["IR"]',0.8,0.9,'[]',1,'[]','gdelt',?1,?1,?1,'active')"#,
        )
        .bind(&stamp)
        .execute(db.pool())
        .await
        .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_investor_alerts_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let initial: Value = client
            .get(format!("{base}/api/investor-eye/alerts"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(initial["rules"], json!([]));
        assert_eq!(initial["presets"], true);

        let created: Value = client
            .post(format!("{base}/api/investor-eye/alerts"))
            .json(&json!({"rule": {"name": "Shipping", "eventTypes": ["shipping"], "minSeverity": "high"}}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let rules = created["rules"].as_array().unwrap();
        assert_eq!(rules.len(), 1);
        let id = rules[0]["id"].as_str().unwrap().to_string();

        let evaluated: Value = client
            .get(format!("{base}/api/investor-eye/alerts?evaluate=1&hours=24"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(evaluated["evaluation"]["triggeredRuleIds"], json!([id]));
        assert_eq!(evaluated["events"].as_array().unwrap().len(), 1);
        assert_eq!(evaluated["hours"], 24.0);

        let bad = client
            .post(format!("{base}/api/investor-eye/alerts"))
            .json(&json!({"rule": {"name": ""}}))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        let deleted: Value = client
            .delete(format!("{base}/api/investor-eye/alerts?id={id}"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(deleted["rules"], json!([]));

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
