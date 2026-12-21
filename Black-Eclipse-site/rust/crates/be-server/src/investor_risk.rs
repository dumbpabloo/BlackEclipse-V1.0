//! Native `GET /api/investor-eye/risk` — decomposable risk dimensions, region
//! activity and market transmissions. Mirrors `buildRiskState`,
//! `buildRegionState`, `buildTransmissions` in `analytics.ts` and the former
//! Next route.

use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};

use crate::investor_countries::COUNTRIES;
use crate::investor_events::query_events;
use crate::investor_markets::build_market_observations;

const RISK_SPECS: &[(&str, &str, &[&str], &[&str], &[&str])] = &[
    ("conflict", "Conflict Risk", &["conflict", "military"], &[], &[]),
    ("trade", "Trade Risk", &["trade", "tariff", "sanction"], &[], &[]),
    (
        "energy",
        "Energy Risk",
        &["energy"],
        &["Energy"],
        &["Crude Oil", "Natural Gas"],
    ),
    (
        "political",
        "Political Instability",
        &["protest", "election", "regulatory"],
        &[],
        &[],
    ),
    (
        "shipping",
        "Shipping Risk",
        &["shipping"],
        &["Shipping & Logistics"],
        &[],
    ),
    (
        "financial",
        "Financial Stress",
        &["monetary", "fiscal"],
        &["Rates & Credit", "Currency & FX"],
        &[],
    ),
    (
        "natural",
        "Natural Event Risk",
        &["natural_disaster"],
        &[],
        &[],
    ),
];

const CHANNEL_ASSET_MAP: &[(&str, &[&str])] = &[
    ("Energy", &["US"]),
    ("Shipping & Logistics", &["US", "CN", "DE", "SG"]),
    ("Trade & Tariffs", &["CN", "US", "DE", "JP", "KR"]),
    ("Semiconductors", &["TW", "KR", "US"]),
    ("Rates & Credit", &["US"]),
    ("Currency & FX", &["US"]),
    ("Metals & Mining", &["AU", "ZA", "CA"]),
    ("Agriculture", &["BR", "US"]),
    ("Financial Markets", &["US"]),
    ("Technology", &["US", "TW", "KR"]),
    ("Defense & Aerospace", &["US"]),
];

#[derive(Clone)]
struct RiskState {
    db: JddsDb,
}

pub fn build_investor_risk_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/risk", get(get_risk))
        .with_state(RiskState { db })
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

fn severity_weight(sev: &str) -> f64 {
    match sev {
        "critical" => 1.0,
        "high" => 0.75,
        "medium" => 0.45,
        _ => 0.2,
    }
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

fn region_for_iso(iso: &str) -> &'static str {
    COUNTRIES
        .iter()
        .find(|c| c.iso2 == iso)
        .map(|c| c.region)
        .filter(|r| !r.is_empty())
        .unwrap_or("Unknown")
}

pub(crate) fn build_region_state(events: &[Value]) -> Vec<Value> {
    struct RegionAgg {
        count: i64,
        sev_sum: f64,
        types: Vec<(String, i64)>,
    }
    let mut order: Vec<String> = Vec::new();
    let mut by_region: HashMap<String, RegionAgg> = HashMap::new();
    for event in events {
        let mut seen: HashSet<String> = HashSet::new();
        let mut regions: Vec<String> = Vec::new();
        for iso in str_list(event, "countries") {
            let region = region_for_iso(&iso).to_string();
            if seen.insert(region.clone()) {
                regions.push(region);
            }
        }
        let sev = severity_weight(event.get("severity").and_then(Value::as_str).unwrap_or("low"));
        let event_type = event
            .get("eventType")
            .and_then(Value::as_str)
            .unwrap_or("other")
            .to_string();
        for region in regions {
            if !by_region.contains_key(&region) {
                order.push(region.clone());
                by_region.insert(
                    region.clone(),
                    RegionAgg {
                        count: 0,
                        sev_sum: 0.0,
                        types: Vec::new(),
                    },
                );
            }
            let agg = by_region.get_mut(&region).unwrap();
            agg.count += 1;
            agg.sev_sum += sev;
            if let Some((_, n)) = agg.types.iter_mut().find(|(t, _)| *t == event_type) {
                *n += 1;
            } else {
                agg.types.push((event_type.clone(), 1));
            }
        }
    }
    let mut out: Vec<(i64, usize, Value)> = Vec::new();
    for (idx, region) in order.iter().enumerate() {
        let agg = &by_region[region];
        let mut top_type: Option<(&str, i64)> = None;
        for (t, n) in &agg.types {
            if top_type.map(|(_, best)| *n > best).unwrap_or(true) {
                top_type = Some((t.as_str(), *n));
            }
        }
        out.push((
            agg.count,
            idx,
            json!({
                "region": region,
                "eventCount": agg.count,
                "avgSeverity": if agg.count > 0 { agg.sev_sum / agg.count as f64 } else { 0.0 },
                "topType": top_type.map(|(t, _)| t).unwrap_or("").to_string(),
            }),
        ));
    }
    out.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    out.into_iter()
        .map(|(_, _, mut v)| {
            if v["topType"] == "" {
                v["topType"] = Value::Null;
            }
            v
        })
        .collect()
}

pub(crate) fn build_risk_state(events: &[Value]) -> Vec<Value> {
    let total = events.len().max(1) as f64;
    RISK_SPECS
        .iter()
        .map(|(id, label, types, channels, commodities)| {
            let matched: Vec<&Value> = events
                .iter()
                .filter(|event| {
                    let event_type = event.get("eventType").and_then(Value::as_str).unwrap_or("");
                    if types.contains(&event_type) {
                        return true;
                    }
                    let ev_channels = str_list(event, "channels");
                    if channels.iter().any(|c| ev_channels.iter().any(|e| e == c)) {
                        return true;
                    }
                    let ev_commodities = str_list(event, "commodities");
                    if commodities
                        .iter()
                        .any(|c| ev_commodities.iter().any(|e| e == c))
                    {
                        return true;
                    }
                    false
                })
                .collect();
            let weighted: f64 = matched
                .iter()
                .map(|e| severity_weight(e.get("severity").and_then(Value::as_str).unwrap_or("low")))
                .sum();
            let raw = 1.0 - (-weighted / 4.0).exp();
            let normalized = (raw * (0.6 + 0.4 * (matched.len() as f64 / total + 0.2).min(1.0))).min(1.0);
            let score = (normalized * 1000.0).round() / 1000.0;
            let mut drivers: Vec<String> = Vec::new();
            if matched.is_empty() {
                drivers.push("No matching events in window".into());
            } else {
                let mut country_counts: Vec<(String, i64)> = Vec::new();
                for event in &matched {
                    for iso in str_list(event, "countries") {
                        if let Some((_, n)) = country_counts.iter_mut().find(|(k, _)| *k == iso) {
                            *n += 1;
                        } else {
                            country_counts.push((iso, 1));
                        }
                    }
                }
                let mut ranked = country_counts.clone();
                ranked.sort_by(|a, b| b.1.cmp(&a.1));
                for (iso, n) in ranked.into_iter().take(3) {
                    drivers.push(format!("{iso}: {n} event{}", if n == 1 { "" } else { "s" }));
                }
                let crit = matched
                    .iter()
                    .filter(|e| {
                        matches!(
                            e.get("severity").and_then(Value::as_str),
                            Some("critical") | Some("high")
                        )
                    })
                    .count();
                if crit > 0 {
                    drivers.push(format!("{crit} high/critical"));
                }
            }
            json!({
                "id": id,
                "label": label,
                "score": score,
                "drivers": drivers,
                "sampleSize": matched.len(),
            })
        })
        .collect()
}

pub(crate) fn build_transmissions(events: &[Value], markets: &[Value], limit: usize) -> Vec<Value> {
    let mut by_iso: Vec<(String, &Value)> = Vec::new();
    for market in markets {
        let Some(iso) = market.get("iso2").and_then(Value::as_str) else {
            continue;
        };
        if !iso.is_empty() && !by_iso.iter().any(|(k, _)| k == iso) {
            by_iso.push((iso.to_string(), market));
        }
    }
    let mut scored: Vec<(f64, usize, &Value)> = events
        .iter()
        .enumerate()
        .map(|(idx, e)| {
            let weight = severity_weight(e.get("severity").and_then(Value::as_str).unwrap_or("low"));
            let score = weight + str_list(e, "channels").len() as f64 * 0.1;
            (score, idx, e)
        })
        .collect();
    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.1.cmp(&b.1))
    });
    scored.truncate(limit);
    scored
        .into_iter()
        .map(|(_, _, event)| {
            let mut steps: Vec<Value> = Vec::new();
            let title = event.get("title").and_then(Value::as_str).unwrap_or("");
            steps.push(json!({"kind": "event", "label": title, "relation": "OBSERVED"}));
            let countries = str_list(event, "countries");
            if let Some(country) = countries.first() {
                steps.push(json!({
                    "kind": "country",
                    "label": country,
                    "detail": "primary country",
                    "relation": "OBSERVED",
                }));
            }
            for ch in str_list(event, "channels").into_iter().take(2) {
                steps.push(json!({"kind": "channel", "label": ch, "relation": "INFERRED"}));
                let candidates = CHANNEL_ASSET_MAP
                    .iter()
                    .find(|(name, _)| *name == ch)
                    .map(|(_, isos)| *isos)
                    .unwrap_or(&[]);
                for iso in candidates {
                    let Some((_, obs)) = by_iso.iter().find(|(k, _)| k == iso) else {
                        continue;
                    };
                    let symbol = obs.get("symbol").and_then(Value::as_str).unwrap_or("");
                    let name = obs.get("name").and_then(Value::as_str).unwrap_or("");
                    let change = obs.get("changePct").and_then(Value::as_f64).unwrap_or(0.0);
                    let detail = format!("{}{:.2}%", if change >= 0.0 { "+" } else { "" }, change);
                    steps.push(json!({
                        "kind": "asset",
                        "label": format!("{symbol} ({name})"),
                        "detail": detail,
                        "relation": "OBSERVED",
                    }));
                    break;
                }
            }
            let has_inferred = steps
                .iter()
                .any(|s| s.get("relation").and_then(Value::as_str) == Some("INFERRED"));
            let event_id = event
                .get("id")
                .and_then(Value::as_str)
                .or_else(|| event.get("dedupKey").and_then(Value::as_str))
                .unwrap_or("");
            json!({
                "eventId": event_id,
                "title": title,
                "steps": steps,
                "relation": if has_inferred { "INFERRED" } else { "OBSERVED" },
            })
        })
        .collect()
}

async fn get_risk(
    State(state): State<RiskState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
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
    let events = match query_events(state.db.pool(), hours, "", "", "", 800).await {
        Ok(events) => events,
        Err(_) => {
            return Json(json!({
                "components": [],
                "regions": [],
                "transmissions": [],
                "eventCount": 0,
                "provenance": "UNAVAILABLE",
            }))
            .into_response()
        }
    };
    let markets = build_market_observations(&state.db)
        .await
        .map(|(m, _)| m)
        .unwrap_or_default();
    let components = build_risk_state(&events);
    let regions = build_region_state(&events);
    let transmissions = build_transmissions(&events, &markets, 12);
    let event_count = events.len();
    let provenance = if events.is_empty() { "UNAVAILABLE" } else { "LIVE" };
    Json(json!({
        "generatedAt": now_iso(),
        "windowHours": hours,
        "components": components,
        "regions": regions,
        "transmissions": transmissions,
        "eventCount": event_count,
        "provenance": provenance,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn events() -> Vec<Value> {
        vec![
            json!({
                "id": "e1", "title": "Strait attack", "eventType": "shipping", "severity": "critical",
                "channels": ["Shipping & Logistics"], "commodities": ["Crude Oil"],
                "countries": ["IR", "US"], "publishedAt": "2026-01-02T00:00:00.000Z"
            }),
            json!({
                "id": "e2", "title": "US refinery", "eventType": "energy", "severity": "high",
                "channels": ["Energy"], "commodities": ["Crude Oil"],
                "countries": ["US"], "publishedAt": "2026-01-01T00:00:00.000Z"
            }),
            json!({
                "id": "e3", "title": "US drill", "eventType": "military", "severity": "medium",
                "channels": [], "commodities": [],
                "countries": ["US"], "publishedAt": "2026-01-03T00:00:00.000Z"
            }),
        ]
    }

    #[test]
    fn risk_state_is_decomposed_with_drivers() {
        let components = build_risk_state(&events());
        assert_eq!(components.len(), RISK_SPECS.len());
        let shipping = components.iter().find(|c| c["id"] == "shipping").unwrap();
        assert_eq!(shipping["sampleSize"], 1);
        assert_eq!(shipping["drivers"], json!(["IR: 1 event", "US: 1 event", "1 high/critical"]));
        assert!(shipping["score"].as_f64().unwrap() > 0.0 && shipping["score"].as_f64().unwrap() <= 1.0);
        let conflict = components.iter().find(|c| c["id"] == "conflict").unwrap();
        assert_eq!(conflict["sampleSize"], 1);
        let trade = components.iter().find(|c| c["id"] == "trade").unwrap();
        assert_eq!(trade["sampleSize"], 0);
        assert_eq!(trade["score"], 0.0);
        assert_eq!(trade["drivers"], json!(["No matching events in window"]));
    }

    #[test]
    fn regions_aggregate_unique_countries_and_transmissions_attach_markets() {
        let regions = build_region_state(&events());
        let us = regions
            .iter()
            .find(|r| r["region"] == "North America")
            .unwrap();
        // e1 (US), e2 (US), e3 (US) => 3 events; Iran adds Middle East.
        assert_eq!(us["eventCount"], 3);
        assert_eq!(us["topType"], "shipping");
        assert!(regions.iter().any(|r| r["region"] == "Middle East" && r["eventCount"] == 1));

        let markets = vec![
            json!({"iso2": "US", "symbol": "S&P 500", "name": "United States", "changePct": 0.5}),
            json!({"iso2": "CN", "symbol": "Shanghai Composite", "name": "China", "changePct": -1.2}),
        ];
        let transmissions = build_transmissions(&events(), &markets, 12);
        assert_eq!(transmissions.len(), 3);
        let top = &transmissions[0];
        assert_eq!(top["eventId"], "e1");
        assert_eq!(top["relation"], "INFERRED");
        let steps = top["steps"].as_array().unwrap();
        assert_eq!(steps[0]["kind"], "event");
        assert_eq!(steps[1], json!({"kind": "country", "label": "IR", "detail": "primary country", "relation": "OBSERVED"}));
        assert_eq!(steps[2], json!({"kind": "channel", "label": "Shipping & Logistics", "relation": "INFERRED"}));
        assert_eq!(
            steps[3],
            json!({"kind": "asset", "label": "S&P 500 (United States)", "detail": "+0.50%", "relation": "OBSERVED"})
        );
    }
}
