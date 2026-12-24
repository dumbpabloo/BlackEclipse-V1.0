//! Native Investor Eye media routes:
//! - `GET /api/investor-eye/flights` — OpenSky state-vector sample (5 min cache).
//! - `GET /api/investor-eye/imagery` — NASA GIBS WMS imagery proxy (1h cache).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::extract::Query;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};

const FLIGHTS_ATTRIBUTION: &str =
    "Live aircraft: OpenSky Network (opensky-network.org), ADS-B sample.";
const FLIGHTS_DISCLAIMER: &str =
    "A sampled ADS-B picture, not radar. Coverage is uneven; military/private traffic may be absent. Not for navigation or flight planning.";
const OPENSKY_URL: &str = "https://opensky-network.org/api/states/all";
const FLIGHTS_MAX: usize = 600;
const GIBS_URL: &str = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi";
const GIBS_LAYER: &str = "VIIRS_SNPP_CorrectedReflectance_TrueColor";

pub fn build_investor_media_router() -> Router {
    Router::new()
        .route("/api/investor-eye/flights", get(get_flights))
        .route("/api/investor-eye/imagery", get(get_imagery))
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn civil_from_days(z_raw: i64) -> (i64, i64, i64) {
    let z = z_raw + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

fn iso_from_ms(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn iso_now() -> String {
    iso_from_ms(now_ms())
}

fn iso_date_days_ago(days_ago: i64) -> String {
    let days = now_ms().div_euclid(86_400_000) - days_ago;
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

/* ---------------------------------------------------------------- flights */

fn to_flight(state: &[Value]) -> Option<Value> {
    let icao24 = state.first()?.as_str()?.trim();
    if icao24.is_empty() {
        return None;
    }
    let callsign = state.get(1).and_then(Value::as_str).unwrap_or("").trim();
    let origin = state
        .get(2)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("Unknown");
    let lon = state.get(5).and_then(Value::as_f64)?;
    let lat = state.get(6).and_then(Value::as_f64)?;
    if !(-180.0..=180.0).contains(&lon) || !(-90.0..=90.0).contains(&lat) {
        return None;
    }
    let on_ground = match state.get(8) {
        Some(Value::Bool(true)) => true,
        _ => false,
    };
    if on_ground {
        return None;
    }
    let altitude = state.get(7).and_then(Value::as_f64);
    let velocity = state.get(9).and_then(Value::as_f64);
    let heading = state.get(10).and_then(Value::as_f64);
    let observed = state.get(13).and_then(Value::as_f64);
    Some(json!({
        "icao24": icao24,
        "callsign": if callsign.is_empty() { icao24.to_uppercase() } else { callsign.to_string() },
        "originCountry": origin,
        "lon": lon,
        "lat": lat,
        "altitudeM": altitude,
        "velocityMs": velocity,
        "heading": heading,
        "onGround": false,
        "observedAt": observed,
    }))
}

fn sample_items(items: Vec<Value>, limit: usize) -> Vec<Value> {
    if items.len() <= limit {
        return items;
    }
    let stride = items.len() as f64 / limit as f64;
    (0..limit)
        .map(|i| items[(i as f64 * stride).floor() as usize].clone())
        .collect()
}

fn flights_payload(json_value: &Value) -> Value {
    let states = json_value
        .get("states")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut flights: Vec<Value> = states
        .iter()
        .filter_map(|s| s.as_array().and_then(|arr| to_flight(arr)))
        .collect();
    flights.sort_by(|a, b| {
        let aa = a.get("altitudeM").and_then(Value::as_f64).unwrap_or(0.0);
        let bb = b.get("altitudeM").and_then(Value::as_f64).unwrap_or(0.0);
        bb.partial_cmp(&aa).unwrap_or(std::cmp::Ordering::Equal)
    });
    let sampled_from = flights.len();
    let flights = sample_items(flights, FLIGHTS_MAX);
    let status = if flights.is_empty() { "unavailable" } else { "ok" };
    json!({
        "generatedAt": iso_now(),
        "status": status,
        "source": "OPENSKY",
        "flights": flights,
        "sampledFrom": sampled_from,
        "error": if flights.is_empty() { Some("OpenSky returned no airborne states.") } else { None },
        "attribution": FLIGHTS_ATTRIBUTION,
        "disclaimer": FLIGHTS_DISCLAIMER,
    })
}

fn unavailable_flights(error: String) -> Value {
    json!({
        "generatedAt": iso_now(),
        "status": "unavailable",
        "source": "OPENSKY",
        "flights": [],
        "sampledFrom": 0,
        "error": error,
        "attribution": FLIGHTS_ATTRIBUTION,
        "disclaimer": FLIGHTS_DISCLAIMER,
    })
}

fn flights_cache() -> &'static Mutex<Option<(i64, Value)>> {
    static CACHE: OnceLock<Mutex<Option<(i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

async fn load_flights() -> Value {
    let client = crate::safe_http::shared_client();
    let resp = match client
        .get(OPENSKY_URL)
        .header("Accept", "application/json")
        .header("User-Agent", "BlackEclipse/0.4 (investor-eye)")
        .timeout(std::time::Duration::from_secs(30))
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(err) => return unavailable_flights(err.to_string()),
    };
    if !resp.status().is_success() {
        return unavailable_flights(format!("OpenSky HTTP {}", resp.status().as_u16()));
    }
    match resp.json::<Value>().await {
        Ok(value) => flights_payload(&value),
        Err(err) => unavailable_flights(err.to_string()),
    }
}

async fn get_flights() -> Response {
    let now = now_ms();
    if let Ok(guard) = flights_cache().lock() {
        if let Some((at, payload)) = guard.as_ref() {
            if now - at < 5 * 60 * 1000 {
                let mut resp = Json(payload.clone()).into_response();
                resp.headers_mut().insert(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("private, max-age=120"),
                );
                return resp;
            }
        }
    }
    let payload = load_flights().await;
    if payload.get("status").and_then(Value::as_str) == Some("ok") {
        if let Ok(mut guard) = flights_cache().lock() {
            *guard = Some((now, payload.clone()));
        }
    }
    let mut resp = Json(payload).into_response();
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=120"),
    );
    resp
}

/* ---------------------------------------------------------------- imagery */

#[derive(Clone)]
struct CachedImage {
    at: i64,
    body: Vec<u8>,
    content_type: String,
    imagery_date: String,
}

fn imagery_cache() -> &'static Mutex<HashMap<String, CachedImage>> {
    static CACHE: OnceLock<Mutex<HashMap<String, CachedImage>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Bounded imagery insert: entries hold 900x620 JPEG bytes, so an unbounded map
/// grows the RSS for every pan/zoom bbox ever requested. Expired entries are
/// dropped first, then the oldest entries until under both caps.
fn cache_imagery(key: String, image: CachedImage) {
    const MAX_ENTRIES: usize = 32;
    const MAX_BYTES: usize = 24 * 1024 * 1024;
    let Ok(mut guard) = imagery_cache().lock() else {
        return;
    };
    let now = now_ms();
    guard.retain(|_, entry| now - entry.at < 60 * 60 * 1000);
    guard.insert(key, image);
    while guard.len() > MAX_ENTRIES
        || guard.values().map(|entry| entry.body.len()).sum::<usize>() > MAX_BYTES
    {
        let Some(oldest) = guard.iter().min_by_key(|(_, entry)| entry.at).map(|(k, _)| k.clone())
        else {
            break;
        };
        guard.remove(&oldest);
    }
}

fn clamp(value: f64, min: f64, max: f64) -> f64 {
    value.max(min).min(max)
}

fn image_response(image: &CachedImage, include_cache: bool) -> Response {
    let mut resp = Response::new(Body::from(image.body.clone()));
    *resp.status_mut() = StatusCode::OK;
    let headers = resp.headers_mut();
    if let Ok(value) = HeaderValue::from_str(&image.content_type) {
        headers.insert(header::CONTENT_TYPE, value);
    } else {
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
    }
    if include_cache {
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, max-age=3600"),
        );
        if let Ok(value) = HeaderValue::from_str(&image.imagery_date) {
            headers.insert("x-imagery-date", value);
        }
        headers.insert(
            "x-imagery-layer",
            HeaderValue::from_static(GIBS_LAYER),
        );
        headers.insert("x-imagery-source", HeaderValue::from_static("NASA GIBS"));
    }
    resp
}

async fn get_imagery(Query(params): Query<HashMap<String, String>>) -> Response {
    let parse_num = |key: &str, default: f64| -> f64 {
        params
            .get(key)
            .map(|v| v.trim().parse::<f64>().ok())
            .unwrap_or(Some(default))
            .unwrap_or(f64::NAN)
    };
    let lat = parse_num("lat", 20.0);
    let lon = parse_num("lon", 0.0);
    let span = clamp(parse_num("span", 18.0), 4.0, 60.0);
    if !lat.is_finite() || !lon.is_finite() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "lat/lon required"}))).into_response();
    }
    let west = clamp(lon - span, -180.0, 180.0);
    let east = clamp(lon + span, -180.0, 180.0);
    let south = clamp(lat - span * 0.7, -85.0, 85.0);
    let north = clamp(lat + span * 0.7, -85.0, 85.0);
    let bbox = format!("{west:.1},{south:.1},{east:.1},{north:.1}");
    let date = iso_date_days_ago(2);
    let key = format!(
        "{GIBS_LAYER}:{date}:{west:.1}:{south:.1}:{east:.1}:{north:.1}"
    );
    let now = now_ms();
    if let Ok(guard) = imagery_cache().lock() {
        if let Some(cached) = guard.get(&key) {
            if now - cached.at < 60 * 60 * 1000 {
                return image_response(cached, true);
            }
        }
    }
    let client = crate::safe_http::shared_client();
    for imagery_date in [
        iso_date_days_ago(2),
        iso_date_days_ago(5),
        iso_date_days_ago(10),
    ] {
        let url = format!(
            "{GIBS_URL}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=MODIS_Terra_CorrectedReflectance_TrueColor&STYLES=&FORMAT=image%2Fjpeg&SRS=EPSG%3A4326&BBOX={bbox}&WIDTH=900&HEIGHT=620&TIME={imagery_date}"
        );
        let resp = match client
            .get(&url)
            .header("Accept", "image/jpeg")
            .header("User-Agent", "BlackEclipse/0.4 (investor-eye)")
            .timeout(std::time::Duration::from_secs(30))
            .send()
            .await
        {
            Ok(resp) => resp,
            Err(_) => continue,
        };
        if !resp.status().is_success() {
            continue;
        }
        let content_type = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("image/jpeg")
            .to_string();
        if !content_type.starts_with("image/") {
            continue;
        }
        let body = match resp.bytes().await {
            Ok(bytes) => bytes.to_vec(),
            Err(_) => continue,
        };
        if body.len() < 12_000 {
            continue;
        }
        let image = CachedImage {
            at: now_ms(),
            body,
            content_type,
            imagery_date: imagery_date.clone(),
        };
        let actual_key = format!(
            "{GIBS_LAYER}:{imagery_date}:{west:.1}:{south:.1}:{east:.1}:{north:.1}"
        );
        cache_imagery(actual_key, image.clone());
        return image_response(&image, true);
    }
    (
        StatusCode::BAD_GATEWAY,
        Json(json!({"error": "NASA GIBS returned no usable imagery for this region."})),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flights_parse_sort_and_sample() {
        let payload = json!({
            "states": [
                ["abc123", " cs1 ", "United States", null, null, -74.0, 40.7, 1200.0, false, 250.0, 90.0, null, null, 1700000000],
                ["def456", null, "Canada", null, null, -79.0, 43.6, 9000.0, false, null, null, null, null, null],
                ["ghi789", "ground", "X", null, null, 0.0, 0.0, 100.0, true, null, null, null, null, null],
                ["bad", "x", "X", null, null, 999.0, 0.0, 100.0, false, null, null, null, null, null]
            ]
        });
        let out = flights_payload(&payload);
        assert_eq!(out["status"], "ok");
        assert_eq!(out["sampledFrom"], 2);
        let flights = out["flights"].as_array().unwrap();
        assert_eq!(flights.len(), 2);
        assert_eq!(flights[0]["icao24"], "def456");
        assert_eq!(flights[0]["callsign"], "DEF456");
        assert_eq!(flights[0]["altitudeM"], 9000.0);
        assert_eq!(flights[1]["callsign"], "cs1");
        assert_eq!(flights[1]["originCountry"], "United States");

        let empty = flights_payload(&json!({"states": null}));
        assert_eq!(empty["status"], "unavailable");
        assert_eq!(empty["flights"].as_array().unwrap().len(), 0);
        assert_eq!(empty["error"], "OpenSky returned no airborne states.");
    }
}
