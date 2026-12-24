//! Native `GET /api/investor-eye/query` — deterministic natural-language map
//! search: keyword + gazetteer plan derivation with no LLM, ranked against the
//! stored event window (`query_events`), mirroring `planQuery` /
//! `scoreEventAgainstPlan` / `classifyCommodities` / `extractCountries`.

use std::collections::HashMap;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};

use crate::investor_companies::normalise_key;
use crate::investor_countries::{CountryDef, COUNTRIES};
use crate::investor_events::query_events;

#[derive(Clone)]
struct QueryState {
    db: JddsDb,
}

pub fn build_investor_query_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/query", get(get_query))
        .with_state(QueryState { db })
}

const COMMODITY_KEYWORDS: &[(&str, &[&str])] = &[
    ("Crude Oil", &["oil", "crude", "brent", "wti", "opec", "petroleum"]),
    ("Natural Gas", &["natural gas", "lng", "henry hub", "gas pipeline"]),
    ("Gold", &["gold", "bullion", "precious metal"]),
    ("Silver", &["silver"]),
    ("Copper", &["copper"]),
    ("Wheat", &["wheat", "grain"]),
    ("Corn", &["corn", "maize"]),
    ("Lithium", &["lithium"]),
    ("Rare Earths", &["rare earth", "rare-earth"]),
    ("Uranium", &["uranium"]),
    ("Semiconductors", &["semiconductor", "chips", "chip", "foundry"]),
];

fn has_word(haystack: &str, keyword: &str) -> bool {
    let k = keyword.trim().to_lowercase();
    if k.is_empty() {
        return false;
    }
    if k.contains(' ') {
        return haystack.contains(&k);
    }
    let hay = haystack.as_bytes();
    let needle = k.as_bytes();
    if needle.is_empty() || hay.len() < needle.len() {
        return false;
    }
    for start in 0..=hay.len() - needle.len() {
        if &hay[start..start + needle.len()] != needle {
            continue;
        }
        let before_ok = start == 0 || !hay[start - 1].is_ascii_alphanumeric();
        let after = start + needle.len();
        let after_ok = after == hay.len() || !hay[after].is_ascii_alphanumeric();
        if before_ok && after_ok {
            return true;
        }
    }
    false
}

pub(crate) fn classify_commodities(text: &str) -> Vec<String> {
    let hay = format!(" {} ", text.to_lowercase());
    COMMODITY_KEYWORDS
        .iter()
        .filter(|(_, words)| words.iter().any(|w| has_word(&hay, w)))
        .map(|(name, _)| (*name).to_string())
        .collect()
}

fn alias_map() -> Vec<(String, &'static CountryDef)> {
    let mut out: Vec<(String, &'static CountryDef)> = Vec::new();
    for c in COUNTRIES {
        let mut add = |raw: &str| {
            let key = normalise_key(raw);
            if !key.is_empty() && !out.iter().any(|(k, _)| *k == key) {
                out.push((key, c));
            }
        };
        add(c.name);
        for alias in c.aliases {
            add(alias);
        }
    }
    out
}

fn extract_country_isos(text: &str) -> Vec<String> {
    let haystack = format!(" {} ", normalise_key(text));
    let aliases = alias_map();
    let mut found: Vec<String> = Vec::new();
    let mut push = |iso: &str| {
        if !found.iter().any(|existing| existing == iso) {
            found.push(iso.to_string());
        }
    };
    for (alias, def) in &aliases {
        if alias.chars().count() >= 4 && haystack.contains(&format!(" {alias} ")) {
            push(def.iso2);
        }
    }
    for short in ["us", "u s", "uk", "u k", "uae"] {
        if haystack.contains(&format!(" {short} ")) {
            if let Some((_, def)) = aliases.iter().find(|(alias, _)| alias == short) {
                push(def.iso2);
            }
        }
    }
    found
}

fn push_unique(list: &mut Vec<String>, value: &str) {
    if !list.iter().any(|existing| existing == value) {
        list.push(value.to_string());
    }
}

pub(crate) fn plan_query(raw: &str) -> Value {
    let q = raw.trim().to_lowercase();
    let mut activate_layers = vec!["events".to_string()];
    let mut event_types: Vec<String> = Vec::new();
    let commodities = classify_commodities(&q);
    let countries = extract_country_isos(&q);

    const LAYER_KEYWORDS: &[(&str, &[&str])] = &[
        ("energy", &["oil", "gas", "energy", "opec", "crude", "lng", "pipeline"]),
        ("trade", &["trade", "tariff", "tariffs", "export", "import", "shipping", "freight"]),
        ("conflict", &["conflict", "war", "military", "sanction", "attack", "defense"]),
        ("economy", &["economy", "inflation", "gdp", "rates", "macro", "recession"]),
        ("weather", &["earthquake", "weather", "storm", "flood", "disaster", "hurricane"]),
        ("companies", &["compan", "sector", "stocks", "equities", "semiconductor"]),
    ];
    const TYPE_KEYWORDS: &[(&str, &[&str])] = &[
        ("conflict", &["conflict", "war", "attack"]),
        ("military", &["military", "troops", "drill"]),
        ("sanction", &["sanction"]),
        ("trade", &["trade"]),
        ("tariff", &["tariff"]),
        ("energy", &["oil", "gas", "energy", "opec"]),
        ("shipping", &["shipping", "freight", "red sea"]),
        ("monetary", &["inflation", "rates", "central bank", "fed"]),
        ("natural_disaster", &["earthquake", "flood", "hurricane", "disaster"]),
    ];
    for (layer, words) in LAYER_KEYWORDS {
        if words.iter().any(|w| q.contains(w)) {
            push_unique(&mut activate_layers, layer);
        }
    }
    for (kind, words) in TYPE_KEYWORDS {
        if words.iter().any(|w| q.contains(w)) {
            push_unique(&mut event_types, kind);
        }
    }
    if !countries.is_empty() || q.contains("world") {
        push_unique(&mut activate_layers, "markets");
    }

    let mut parts: Vec<String> = Vec::new();
    if activate_layers.len() > 1 {
        parts.push(format!("layers: {}", activate_layers.join(", ")));
    }
    if !event_types.is_empty() {
        parts.push(format!("event types: {}", event_types.join(", ")));
    }
    if !commodities.is_empty() {
        parts.push(format!("commodities: {}", commodities.join(", ")));
    }
    if !countries.is_empty() {
        let names: Vec<String> = countries
            .iter()
            .map(|iso| {
                COUNTRIES
                    .iter()
                    .find(|c| c.iso2 == iso)
                    .map(|c| c.name.to_string())
                    .unwrap_or_else(|| iso.clone())
            })
            .collect();
        parts.push(format!("countries: {}", names.join(", ")));
    }
    let explanation = if parts.is_empty() {
        "No specific filters detected — showing all events.".to_string()
    } else {
        format!("Activated {}", parts.join(" · "))
    };

    json!({
        "query": raw,
        "activateLayers": activate_layers,
        "eventTypes": event_types,
        "commodities": commodities,
        "countries": countries,
        "explanation": explanation,
    })
}

fn severity_weight(sev: &str) -> f64 {
    match sev {
        "critical" => 1.0,
        "high" => 0.75,
        "medium" => 0.45,
        _ => 0.2,
    }
}

fn array_has(value: &Value, key: &str, needle: &str) -> bool {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|arr| arr.iter().any(|v| v.as_str() == Some(needle)))
        .unwrap_or(false)
}

fn plan_strings(plan: &Value, key: &str) -> Vec<String> {
    plan.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn score_event_against_plan(event: &Value, plan: &Value) -> f64 {
    let mut score = 0.0;
    let event_type = event.get("eventType").and_then(Value::as_str).unwrap_or("");
    if plan_strings(plan, "eventTypes")
        .iter()
        .any(|t| t == event_type)
    {
        score += 3.0;
    }
    if plan_strings(plan, "countries")
        .iter()
        .any(|c| array_has(event, "countries", c))
    {
        score += 2.0;
    }
    if plan_strings(plan, "commodities")
        .iter()
        .any(|c| array_has(event, "commodities", c))
    {
        score += 2.0;
    }
    if score == 0.0 {
        return 0.0;
    }
    score
        + severity_weight(event.get("severity").and_then(Value::as_str).unwrap_or("low")) * 0.5
}

async fn get_query(
    State(state): State<QueryState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let q = params.get("q").cloned().unwrap_or_default().trim().to_string();
    if q.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"plan": null, "matches": [], "error": "missing_query"})),
        )
            .into_response();
    }
    let plan = plan_query(&q);
    let events = match query_events(state.db.pool(), 168.0, "", "", "", 800).await {
        Ok(events) => events,
        Err(_) => return Json(json!({"plan": plan, "matches": [], "matchCount": 0})).into_response(),
    };
    let mut scored: Vec<(f64, usize, Value)> = events
        .into_iter()
        .enumerate()
        .map(|(idx, event)| {
            let score = score_event_against_plan(&event, &plan);
            (score, idx, event)
        })
        .filter(|(score, _, _)| *score > 0.0)
        .collect();
    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.1.cmp(&b.1))
    });
    let matches: Vec<Value> = scored.into_iter().take(50).map(|(_, _, e)| e).collect();
    let count = matches.len();
    Json(json!({"plan": plan, "matches": matches, "matchCount": count})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[test]
    fn plan_extracts_layers_types_commodities_and_countries() {
        let plan = plan_query("What is affecting oil and conflict in Iran and the U.S. right now?");
        assert_eq!(
            plan["query"],
            "What is affecting oil and conflict in Iran and the U.S. right now?"
        );
        assert!(plan["commodities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c == "Crude Oil"));
        assert!(plan["countries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c == "IR"));
        assert!(plan["countries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c == "US"));
        assert!(plan["eventTypes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t == "conflict"));
        assert!(plan["activateLayers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l == "energy"));
        assert!(plan["activateLayers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l == "markets"));
        assert!(plan["explanation"].as_str().unwrap().starts_with("Activated "));

        let empty = plan_query("hello there");
        assert_eq!(empty["activateLayers"], json!(["events"]));
        assert_eq!(empty["commodities"], json!([]));
        assert_eq!(empty["explanation"], "No specific filters detected — showing all events.");
    }

    #[tokio::test]
    async fn query_route_ranks_matching_events() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-query-test-{}-{}.db",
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
        for (id, et, sev, countries, commodities) in [
            ("e1", "energy", "high", "[\"IR\"]", "[\"Crude Oil\"]"),
            ("e2", "conflict", "critical", "[\"IR\"]", "[\"Crude Oil\"]"),
            ("e3", "conflict", "low", "[\"US\"]", "[]"),
            ("e4", "trade", "medium", "[\"US\"]", "[]"),
        ] {
            sqlx::query(
                r#"INSERT INTO GeopoliticalEvent (id, dedupKey, title, eventType, severity, channels, commodities, sectors, securities, countries, confidence, relevance, relevanceReasons, sourceCount, sources, primarySource, publishedAt, firstSeen, lastUpdated, status)
                   VALUES (?1, ?1, ?1, ?2, ?3, '[]', ?4, '[]', '[]', ?5, 0.8, 0.9, '[]', 1, '[]', 'gdelt', ?6, ?6, ?6, 'active')"#,
            )
            .bind(id)
            .bind(et)
            .bind(sev)
            .bind(commodities)
            .bind(countries)
            .bind(&stamp)
            .execute(db.pool())
            .await
            .unwrap();
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_investor_query_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let missing = client
            .get(format!("{base}/api/investor-eye/query"))
            .send()
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::BAD_REQUEST);

        let body: Value = client
            .get(format!("{base}/api/investor-eye/query?q=oil%20conflict%20in%20Iran"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let ids: Vec<&str> = body["matches"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|m| m["id"].as_str())
            .collect();
        assert_eq!(ids, vec!["e2", "e1", "e3"]);
        assert_eq!(body["matchCount"], 3);
        assert!(body["plan"]["eventTypes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t == "conflict"));

        let unknown: Value = client
            .get(format!("{base}/api/investor-eye/query?q=zzzz"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(unknown["matchCount"], 0);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
