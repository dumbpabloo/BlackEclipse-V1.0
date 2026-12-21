//! Native `GET /api/investor-eye/maritime` — IMF PortWatch daily AIS-derived
//! chokepoint and port transit activity via public ArcGIS Feature Services.
//! Mirrors `src/lib/investor-eye/maritime.ts` + the former Next route.
//!
//! Daily baseline only (not live vessel counts); missing days stay missing and
//! a zero baseline yields a null percentage, never a fabricated move.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::http::header::{HeaderValue, CACHE_CONTROL};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use futures_util::stream::{self, StreamExt};
use serde_json::{json, Map, Value};

use crate::journal_trades::{iso_from_ms, iso_now, now_ms};

const ARCGIS: &str =
    "https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services";
const CACHE_TTL_MS: i64 = 30 * 60 * 1000;
const PORT_LIMIT: usize = 24;
const WINDOW_DAYS: i64 = 40;
const ATTRIBUTION: &str = "Sources: UN Global Platform; IMF PortWatch (portwatch.imf.org)";
const DISCLAIMER: &str = "Daily AIS-derived transit calls. PortWatch is trend-oriented, not minute-level; GPS jamming, transponder shutdowns and receiver coverage can bias counts. Status compares the latest 7 observed days with the previous 7 — it is not a forecast.";

struct CacheEntry {
    at: i64,
    payload: Value,
}

fn cache() -> &'static Mutex<Option<CacheEntry>> {
    static CACHE: OnceLock<Mutex<Option<CacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub fn build_investor_maritime_router() -> Router {
    Router::new().route("/api/investor-eye/maritime", get(get_maritime))
}

fn iso_date_days_ago(days_ago: i64) -> String {
    let ms = now_ms() - days_ago * 86_400_000;
    iso_from_ms(ms)[..10].to_string()
}

fn value_num(value: Option<&Value>) -> Option<f64> {
    match value {
        None => None,
        Some(Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Some(0.0)
            } else {
                trimmed.parse::<f64>().ok().filter(|f| f.is_finite())
            }
        }
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        Some(Value::Null) => Some(0.0),
        _ => None,
    }
}

fn value_str(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(s)) => s.trim().to_string(),
        _ => String::new(),
    }
}

fn js_string(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

async fn query(
    service: &str,
    params: &[(&str, String)],
    timeout_ms: u64,
) -> Result<Value, String> {
    let base = format!("{ARCGIS}/{service}/FeatureServer/0/query");
    let mut url = reqwest::Url::parse(&base).map_err(|e| e.to_string())?;
    {
        let mut pairs = url.query_pairs_mut();
        for (key, value) in params {
            pairs.append_pair(key, value);
        }
    }
    let href = url.to_string().replace('+', "%20");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(&href)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|_| format!("{service}: request failed"))?;
    if !resp.status().is_success() {
        return Err(format!("{service}: HTTP {}", resp.status().as_u16()));
    }
    let json: Value = resp
        .json()
        .await
        .map_err(|_| format!("{service}: invalid JSON"))?;
    if let Some(err) = json.get("error") {
        let message = err
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("provider error");
        return Err(format!("{service}: {message}"));
    }
    Ok(json)
}

fn features_of(value: &Value) -> Vec<Value> {
    value
        .get("features")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

async fn query_daily(
    service: &str,
    id: &str,
    fields: &str,
    from_date: &str,
) -> Result<Vec<Value>, String> {
    let safe_id = id.replace('\'', "''");
    let attempts: Vec<Vec<(&str, String)>> = vec![
        vec![
            (
                "where",
                format!("portid = '{safe_id}' AND date >= date '{from_date}'"),
            ),
            ("outFields", fields.to_string()),
            ("returnGeometry", "false".into()),
            ("outSR", "4326".into()),
            ("resultRecordCount", "2000".into()),
            ("f", "json".into()),
        ],
        vec![
            ("where", format!("portid = '{safe_id}'")),
            ("outFields", fields.to_string()),
            ("returnGeometry", "false".into()),
            ("outSR", "4326".into()),
            ("resultRecordCount", "60".into()),
            ("orderByFields", "ObjectId DESC".into()),
            ("f", "json".into()),
        ],
    ];
    for params in &attempts {
        for attempt in 0..2u64 {
            match query(service, params, 10_000).await {
                Ok(res) => {
                    let features = features_of(&res);
                    if !features.is_empty() {
                        return Ok(features);
                    }
                    break;
                }
                Err(_) => {
                    tokio::time::sleep(Duration::from_millis(400 + attempt * 800)).await;
                }
            }
        }
    }
    Err(format!("{service}: no usable daily rows for {id}"))
}

fn attr(feature: &Value) -> Map<String, Value> {
    feature
        .get("attributes")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

#[derive(Clone)]
struct DailyRow {
    date: String,
    total: f64,
    capacity: Option<f64>,
    capacity_tanker: Option<f64>,
}

fn daily_by_port(features: &[Value], kind: &str, since: &str) -> HashMap<String, Vec<DailyRow>> {
    let mut map: HashMap<String, Vec<DailyRow>> = HashMap::new();
    for feature in features {
        let a = attr(feature);
        let id = value_str(a.get("portid"));
        let date_raw = js_string(a.get("date"));
        let date: String = date_raw.chars().take(10).collect();
        let total = if kind == "port" {
            value_num(a.get("portcalls"))
        } else {
            value_num(a.get("n_total"))
        };
        let capacity = if kind == "port" {
            Some(value_num(a.get("import")).unwrap_or(0.0) + value_num(a.get("export")).unwrap_or(0.0))
        } else {
            value_num(a.get("capacity"))
        };
        let Some(total) = total else {
            continue;
        };
        if id.is_empty() || date.is_empty() || date.as_str() < since {
            continue;
        }
        let capacity_tanker = if kind == "port" {
            value_num(a.get("portcalls_tanker"))
        } else {
            value_num(a.get("capacity_tanker"))
        };
        map.entry(id).or_default().push(DailyRow {
            date,
            total,
            capacity,
            capacity_tanker,
        });
    }
    for rows in map.values_mut() {
        rows.sort_by(|a, b| a.date.cmp(&b.date));
    }
    map
}

fn average(values: &[f64]) -> Option<f64> {
    if values.is_empty() {
        None
    } else {
        Some(values.iter().sum::<f64>() / values.len() as f64)
    }
}

fn maritime_status(change_pct: Option<f64>) -> &'static str {
    match change_pct {
        None => "unavailable",
        Some(v) if v <= -25.0 => "constricted",
        Some(v) if v <= -10.0 => "watch",
        Some(v) if v >= 20.0 => "surging",
        _ => "normal",
    }
}

fn round_to(v: f64, decimals: i32) -> f64 {
    let factor = 10_f64.powi(decimals);
    (v * factor).round() / factor
}

fn normalize_node(
    a: &Map<String, Value>,
    kind: &str,
    rows: Option<&Vec<DailyRow>>,
) -> Option<Value> {
    let id = value_str(a.get("portid"));
    let name = value_str(a.get("portname"));
    let lon = value_num(a.get("lon"))?;
    let lat = value_num(a.get("lat"))?;
    if id.is_empty() || name.is_empty() {
        return None;
    }
    let empty = Vec::new();
    let ordered = rows.unwrap_or(&empty);
    let latest = ordered.last();
    let len = ordered.len();
    let last7: Vec<f64> = ordered[len.saturating_sub(7)..]
        .iter()
        .map(|r| r.total)
        .collect();
    let start_prior = len.saturating_sub(14);
    let end_prior = len.saturating_sub(7);
    let prior7: Vec<f64> = if start_prior < end_prior {
        ordered[start_prior..end_prior]
            .iter()
            .map(|r| r.total)
            .collect()
    } else {
        Vec::new()
    };
    let avg7 = average(&last7);
    let prior_avg = average(&prior7);
    let change_pct = match (avg7, prior_avg) {
        (Some(a), Some(p)) if p > 0.0 => Some(((a - p) / p) * 100.0),
        _ => None,
    };
    let status = if latest.is_some() {
        maritime_status(change_pct)
    } else {
        "unavailable"
    };
    let industries: Vec<String> = ["industry_top1", "industry_top2", "industry_top3"]
        .iter()
        .map(|k| value_str(a.get(*k)))
        .filter(|s| !s.is_empty())
        .collect();
    let mut map = Map::new();
    map.insert("id".into(), json!(id));
    map.insert("kind".into(), json!(kind));
    map.insert("name".into(), json!(name));
    let country = value_str(a.get("country"));
    if !country.is_empty() {
        map.insert("country".into(), json!(country));
    }
    let iso3 = value_str(a.get("ISO3"));
    if !iso3.is_empty() {
        map.insert("iso3".into(), json!(iso3));
    }
    map.insert("lon".into(), json!(lon));
    map.insert("lat".into(), json!(lat));
    map.insert(
        "latest".into(),
        latest.map(|r| json!(r.total)).unwrap_or(Value::Null),
    );
    map.insert(
        "date".into(),
        latest.map(|r| json!(r.date)).unwrap_or(Value::Null),
    );
    map.insert(
        "avg7".into(),
        avg7.map(|v| json!(round_to(v, 2))).unwrap_or(Value::Null),
    );
    map.insert(
        "prior7".into(),
        prior_avg
            .map(|v| json!(round_to(v, 2)))
            .unwrap_or(Value::Null),
    );
    map.insert(
        "changePct".into(),
        change_pct
            .map(|v| json!(round_to(v, 1)))
            .unwrap_or(Value::Null),
    );
    map.insert("status".into(), json!(status));
    if let Some(annual) = value_num(a.get("vessel_count_total")) {
        map.insert("annualVessels".into(), json!(annual));
    }
    map.insert("industries".into(), json!(industries));
    map.insert(
        "capacity".into(),
        latest
            .and_then(|r| r.capacity)
            .map(|v| json!(v))
            .unwrap_or(Value::Null),
    );
    map.insert(
        "capacityTanker".into(),
        latest
            .and_then(|r| r.capacity_tanker)
            .map(|v| json!(v))
            .unwrap_or(Value::Null),
    );
    Some(Value::Object(map))
}

async fn fetch_daily_groups(
    service: &str,
    ids: Vec<String>,
    fields: &str,
    from_date: &str,
) -> (Vec<Value>, Vec<String>) {
    let started = Instant::now();
    let by_id: Arc<Mutex<HashMap<String, Vec<Value>>>> = Arc::new(Mutex::new(HashMap::new()));
    let errors: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let chunks: Vec<Vec<String>> = ids.chunks(6).map(|c| c.to_vec()).collect();
    let deadline = Duration::from_secs(16);

    let bulk_by_id = by_id.clone();
    let bulk_errors = errors.clone();
    let bulk = async move {
        stream::iter(chunks)
            .map(|chunk| {
                let by_id = bulk_by_id.clone();
                let errors = bulk_errors.clone();
                async move {
                    let where_clause = chunk
                        .iter()
                        .map(|id| format!("portid = '{}'", id.replace('\'', "''")))
                        .collect::<Vec<_>>()
                        .join(" OR ");
                    let params = vec![
                        ("where", where_clause),
                        ("outFields", fields.to_string()),
                        ("returnGeometry", "false".into()),
                        ("outSR", "4326".into()),
                        ("resultRecordCount", "2000".into()),
                        ("orderByFields", "ObjectId DESC".into()),
                        ("f", "json".into()),
                    ];
                    match query(service, &params, 8_000).await {
                        Ok(res) => {
                            for feature in features_of(&res) {
                                let a = attr(&feature);
                                let id = value_str(a.get("portid"));
                                if id.is_empty() || !chunk.contains(&id) {
                                    continue;
                                }
                                by_id.lock().unwrap().entry(id).or_default().push(feature);
                            }
                        }
                        Err(err) => {
                            errors.lock().unwrap().push(err);
                        }
                    }
                }
            })
            .buffer_unordered(2)
            .for_each(|_| async {})
            .await;
    };

    // Bulk pass must finish before computing missing ids.
    let _ = tokio::time::timeout(deadline, bulk).await;

    let missing: Vec<String> = {
        let map = by_id.lock().unwrap();
        ids.iter().filter(|id| !map.contains_key(*id)).cloned().collect()
    };
    let per_id_by = by_id.clone();
    let per_id_errors = errors.clone();
    let remaining = remaining_deadline(deadline, started);
    let per_id = async move {
        stream::iter(missing)
            .map(|id| {
                let by_id = per_id_by.clone();
                let errors = per_id_errors.clone();
                async move {
                    let fields_owned = fields.to_string();
                    let from_owned = from_date.to_string();
                    match query_daily(service, &id, &fields_owned, &from_owned).await {
                        Ok(rows) => {
                            by_id.lock().unwrap().entry(id).or_default().extend(rows);
                        }
                        Err(err) => {
                            errors.lock().unwrap().push(err);
                        }
                    }
                }
            })
            .buffer_unordered(2)
            .for_each(|_| async {})
            .await;
    };
    let _ = tokio::time::timeout(remaining, per_id).await;

    let map = by_id.lock().unwrap();
    let values: Vec<Value> = map.values().flatten().cloned().collect();
    let errs = errors.lock().unwrap().clone();
    (values, errs)
}

fn remaining_deadline(deadline: Duration, started: Instant) -> Duration {
    let elapsed = started.elapsed();
    if elapsed >= deadline {
        Duration::from_millis(10)
    } else {
        deadline - elapsed
    }
}

async fn get_maritime() -> Response {
    let now = now_ms();
    if let Some(entry) = cache().lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if now - entry.at < CACHE_TTL_MS {
            let mut resp = Json(entry.payload.clone()).into_response();
            resp.headers_mut()
                .insert(CACHE_CONTROL, HeaderValue::from_static("private, max-age=300"));
            return resp;
        }
    }

    let from_date = iso_date_days_ago(WINDOW_DAYS);

    let choke_params = vec![
        ("where", "1=1".to_string()),
        (
            "outFields",
            "portid,portname,lat,lon,vessel_count_total,industry_top1,industry_top2,industry_top3"
                .to_string(),
        ),
        ("resultRecordCount", "100".into()),
        ("outSR", "4326".into()),
        ("f", "json".into()),
    ];
    let port_params = vec![
        ("where", "1=1".to_string()),
        (
            "outFields",
            "portid,portname,country,ISO3,lat,lon,vessel_count_total,industry_top1,industry_top2,industry_top3"
                .to_string(),
        ),
        ("orderByFields", "vessel_count_total DESC".into()),
        ("resultRecordCount", PORT_LIMIT.to_string()),
        ("outSR", "4326".into()),
        ("f", "json".into()),
    ];
    let (choke_ref, port_ref) = tokio::join!(
        query("PortWatch_chokepoints_database", &choke_params, 25_000),
        query("PortWatch_ports_database", &port_params, 25_000)
    );
    let mut errors: Vec<String> = Vec::new();
    let choke_features = match choke_ref {
        Ok(v) => features_of(&v),
        Err(err) => {
            errors.push(err);
            Vec::new()
        }
    };
    let port_features = match port_ref {
        Ok(v) => features_of(&v),
        Err(err) => {
            errors.push(err);
            Vec::new()
        }
    };
    let choke_ids: Vec<String> = choke_features
        .iter()
        .map(|f| value_str(attr(f).get("portid")))
        .filter(|s| !s.is_empty())
        .collect();
    let port_ids: Vec<String> = port_features
        .iter()
        .map(|f| value_str(attr(f).get("portid")))
        .filter(|s| !s.is_empty())
        .collect();

    let (choke_result, port_result) = tokio::join!(
        fetch_daily_groups(
            "Daily_Chokepoints_Data",
            choke_ids.clone(),
            "date,portid,n_total,capacity,capacity_tanker",
            &from_date
        ),
        fetch_daily_groups(
            "Daily_Ports_Data",
            port_ids.clone(),
            "date,portid,portcalls,portcalls_tanker,import,export",
            &from_date
        )
    );
    let (choke_daily_features, choke_errs) = choke_result;
    let (port_daily_features, port_errs) = port_result;
    errors.extend(choke_errs);
    errors.extend(port_errs);

    let choke_rows = daily_by_port(&choke_daily_features, "chokepoint", &from_date);
    let port_rows = daily_by_port(&port_daily_features, "port", &from_date);

    let mut nodes: Vec<Value> = Vec::new();
    for feature in &choke_features {
        let a = attr(feature);
        if let Some(node) = normalize_node(&a, "chokepoint", choke_rows.get(&value_str(a.get("portid")))) {
            nodes.push(node);
        }
    }
    for feature in &port_features {
        let a = attr(feature);
        if let Some(node) = normalize_node(&a, "port", port_rows.get(&value_str(a.get("portid")))) {
            nodes.push(node);
        }
    }

    let any_observed = nodes
        .iter()
        .any(|n| n.get("latest").map(|v| !v.is_null()).unwrap_or(false));
    let payload = json!({
        "generatedAt": iso_now(),
        "status": if any_observed { "ok" } else { "unavailable" },
        "source": "IMF_PORTWATCH",
        "nodes": nodes,
        "errors": errors,
        "attribution": ATTRIBUTION,
        "disclaimer": DISCLAIMER,
    });
    if any_observed {
        *cache().lock().unwrap_or_else(|e| e.into_inner()) = Some(CacheEntry {
            at: now_ms(),
            payload: payload.clone(),
        });
    }
    let mut resp = Json(payload).into_response();
    resp.headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("private, max-age=300"));
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_thresholds_match_contract() {
        assert_eq!(maritime_status(None), "unavailable");
        assert_eq!(maritime_status(Some(-25.0)), "constricted");
        assert_eq!(maritime_status(Some(-10.0)), "watch");
        assert_eq!(maritime_status(Some(19.9)), "normal");
        assert_eq!(maritime_status(Some(20.0)), "surging");
    }

    #[test]
    fn normalizes_node_activity_baseline() {
        let mut a = Map::new();
        a.insert("portid".into(), json!("chokepoint1"));
        a.insert("portname".into(), json!("Strait of Hormuz"));
        a.insert("lat".into(), json!(26.5));
        a.insert("lon".into(), json!(56.2));
        a.insert("vessel_count_total".into(), json!("1200"));
        a.insert("industry_top1".into(), json!("Energy"));
        a.insert("industry_top2".into(), json!(" "));
        a.insert("industry_top3".into(), json!("Shipping"));
        let rows: Vec<DailyRow> = (0..14)
            .map(|i| DailyRow {
                date: format!("2026-01-{:02}", i + 1),
                total: if i < 7 { 100.0 } else { 110.0 },
                capacity: Some(500.0),
                capacity_tanker: Some(300.0),
            })
            .collect();
        let node = normalize_node(&a, "chokepoint", Some(&rows)).unwrap();
        assert_eq!(node["id"], "chokepoint1");
        assert_eq!(node["kind"], "chokepoint");
        assert_eq!(node["latest"], 110.0);
        assert_eq!(node["date"], "2026-01-14");
        assert_eq!(node["avg7"], 110.0);
        assert_eq!(node["prior7"], 100.0);
        assert_eq!(node["changePct"], 10.0);
        assert_eq!(node["status"], "normal");
        assert_eq!(node["annualVessels"], 1200.0);
        assert_eq!(node["industries"], json!(["Energy", "Shipping"]));
        assert_eq!(node["capacity"], 500.0);
        assert_eq!(node["capacityTanker"], 300.0);
        assert!(node.get("country").is_none());

        let no_rows = normalize_node(&a, "chokepoint", None).unwrap();
        assert_eq!(no_rows["status"], "unavailable");
        assert!(no_rows["latest"].is_null());
        assert!(no_rows["changePct"].is_null());

        let mut zero_baseline = a.clone();
        zero_baseline.insert("portid".into(), json!("cp2"));
        let zero_rows: Vec<DailyRow> = (0..14)
            .map(|i| DailyRow {
                date: format!("2026-01-{:02}", i + 1),
                total: if i < 7 { 0.0 } else { 10.0 },
                capacity: None,
                capacity_tanker: None,
            })
            .collect();
        let node = normalize_node(&zero_baseline, "chokepoint", Some(&zero_rows)).unwrap();
        assert!(node["changePct"].is_null());
        // Latest row exists, but a zero baseline yields a null change → unavailable.
        assert_eq!(node["status"], "unavailable");

        let mut missing = Map::new();
        missing.insert("portid".into(), json!("x"));
        assert!(normalize_node(&missing, "port", None).is_none());
    }

    #[test]
    fn groups_daily_rows_and_derives_port_capacity() {
        let features = vec![
            json!({"attributes": {"portid": "p1", "date": "2026-01-02T00:00:00", "portcalls": 12, "import": 100, "export": 50, "portcalls_tanker": 3}}),
            json!({"attributes": {"portid": "p1", "date": "2026-01-01", "portcalls": "10", "import": null, "export": "20"}}),
            json!({"attributes": {"portid": "p1", "date": "2025-12-01", "portcalls": 99}}),
            json!({"attributes": {"portid": "p2", "date": "2026-01-01"}}),
        ];
        let map = daily_by_port(&features, "port", "2025-12-15");
        let rows = map.get("p1").unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].date, "2026-01-01");
        assert_eq!(rows[0].total, 10.0);
        assert_eq!(rows[0].capacity, Some(20.0));
        assert_eq!(rows[1].capacity, Some(150.0));
        assert_eq!(rows[1].capacity_tanker, Some(3.0));
        assert!(!map.contains_key("p2"));
    }
}
