//! Native `GET /api/investor-eye/economy` — real economic values per country
//! from the free FRED public CSV mirror, mirroring `phase2.ts`.

use std::collections::HashMap;

use axum::extract::Query;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Map, Value};

struct Metric {
    id: &'static str,
    label: &'static str,
    unit: &'static str,
}

const METRICS: [Metric; 6] = [
    Metric { id: "inflation", label: "Inflation (YoY)", unit: "%" },
    Metric { id: "unemployment", label: "Unemployment", unit: "%" },
    Metric { id: "gdp", label: "Real GDP (YoY)", unit: "%" },
    Metric { id: "rate", label: "Policy Rate", unit: "%" },
    Metric { id: "yield10y", label: "10Y Yield", unit: "%" },
    Metric { id: "money", label: "M2 Money Supply", unit: "" },
];

/// (iso2, metric_id, FRED series id, is_yoy)
const COUNTRY_SERIES: [(&str, &str, &str, bool); 28] = [
    ("US", "inflation", "CPIAUCSL", true),
    ("US", "unemployment", "UNRATE", false),
    ("US", "gdp", "GDPC1", true),
    ("US", "rate", "DFF", false),
    ("US", "yield10y", "DGS10", false),
    ("US", "money", "M2SL", false),
    ("GB", "inflation", "CPALTT01GBM659N", false),
    ("GB", "unemployment", "LRUN64TTGBQ156S", false),
    ("DE", "inflation", "CPALTT01DEM659N", false),
    ("DE", "unemployment", "LRHUTTTTDEM156S", false),
    ("FR", "inflation", "CPALTT01FRM659N", false),
    ("FR", "unemployment", "LRHUTTTTFRM156S", false),
    ("JP", "inflation", "CPALTT01JPM659N", false),
    ("JP", "unemployment", "LRUN64TTJPM156S", false),
    ("CN", "inflation", "CPALTT01CNM659N", false),
    ("IN", "inflation", "CPALTT01INM659N", false),
    ("IN", "unemployment", "LRUN64TTINQ156S", false),
    ("PK", "inflation", "CPALTT01PKM659N", false),
    ("CA", "inflation", "CPALTT01CAM659N", false),
    ("CA", "unemployment", "LRUN64TTCAQ156S", false),
    ("BR", "inflation", "CPALTT01BRM659N", false),
    ("AU", "inflation", "CPALTT01AUM659N", false),
    ("KR", "inflation", "CPALTT01KRM659N", false),
    ("MX", "inflation", "CPALTT01MXM659N", false),
    ("ZA", "inflation", "CPALTT01ZAM659N", false),
    ("TR", "inflation", "CPALTT01TRM659N", false),
    ("SA", "inflation", "CPALTT01SAM659N", false),
    ("ID", "inflation", "CPALTT01IDM659N", false),
];

pub fn build_investor_economy_router() -> Router {
    Router::new().route("/api/investor-eye/economy", get(get_economy))
}

pub(crate) async fn country_metrics(iso2: &str) -> (Vec<Value>, &'static str) {
    let iso = iso2.to_uppercase();
    let client = crate::safe_http::shared_client();
    let mut metrics = Vec::new();
    for metric in &METRICS {
        let Some((_, _, series_id, yoy)) = COUNTRY_SERIES
            .iter()
            .find(|(country, metric_id, _, _)| *country == iso && *metric_id == metric.id)
        else {
            continue;
        };
        if let Some(value) = fred_latest_yoy(&client, series_id, *yoy).await {
            metrics.push(json!({
                "id": metric.id,
                "label": metric.label,
                "value": value,
                "unit": metric.unit,
                "asOf": Value::Null,
            }));
        }
    }
    let provenance = if metrics.is_empty() { "UNAVAILABLE" } else { "LIVE" };
    (metrics, provenance)
}

fn metrics_json() -> Vec<Value> {
    METRICS
        .iter()
        .map(|m| json!({"id": m.id, "label": m.label, "unit": m.unit}))
        .collect()
}

fn parse_fred_csv(csv: &str, yoy: bool) -> Option<f64> {
    let mut points: Vec<f64> = Vec::new();
    for line in csv.trim().split('\n').skip(1) {
        let raw = line.split(',').nth(1).unwrap_or("").trim();
        if let Ok(v) = raw.parse::<f64>() {
            if v.is_finite() {
                points.push(v);
            }
        }
    }
    if points.is_empty() {
        return None;
    }
    if yoy {
        if points.len() < 13 {
            return None;
        }
        let last = points[points.len() - 1];
        let prev = points[points.len() - 13];
        if prev == 0.0 {
            return None;
        }
        return Some((((last - prev) / prev) * 100.0 * 100.0).round() / 100.0);
    }
    Some((points[points.len() - 1] * 100.0).round() / 100.0)
}

async fn fred_latest_yoy(client: &reqwest::Client, series_id: &str, yoy: bool) -> Option<f64> {
    let resp = client
        .get(format!(
            "https://fred.stlouisfed.org/graph/fredgraph.csv?id={series_id}"
        ))
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let csv = resp.text().await.ok()?;
    parse_fred_csv(&csv, yoy)
}

async fn get_economy(Query(params): Query<HashMap<String, String>>) -> Response {
    let requested = params
        .get("metric")
        .cloned()
        .unwrap_or_else(|| "inflation".to_string());
    let metric = METRICS
        .iter()
        .find(|m| m.id == requested)
        .unwrap_or(&METRICS[0]);
    let mut values = Map::new();
    let client = crate::safe_http::shared_client();
    for (iso2, metric_id, series_id, yoy) in COUNTRY_SERIES {
        if metric_id != metric.id || iso2.is_empty() {
            continue;
        }
        if let Some(value) = fred_latest_yoy(&client, series_id, yoy).await {
            values.insert(iso2.to_string(), json!(value));
        }
    }
    let provenance = if values.is_empty() { "UNAVAILABLE" } else { "LIVE" };
    Json(json!({
        "metricId": metric.id,
        "metricLabel": metric.label,
        "unit": metric.unit,
        "values": values,
        "provenance": provenance,
        "metrics": metrics_json(),
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fred_csv_parses_level_and_yoy() {
        let mut csv = String::from("observation_date,GDPC1\n");
        for i in 1..=13 {
            csv.push_str(&format!("2025-01-01,{}\n", 100.0 + i as f64));
        }
        // last = 113, 13th from end = 101 -> +11.88%
        let yoy = parse_fred_csv(&csv, true).unwrap();
        assert!((yoy - 11.88).abs() < 0.01);
        let level = parse_fred_csv(&csv, false).unwrap();
        assert_eq!(level, 113.0);
        assert!(parse_fred_csv("observation_date,x\n2025-01-01,.\n", false).is_none());
    }

    #[tokio::test]
    async fn economy_route_returns_requested_metric_shape() {
        let app = build_investor_economy_router();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        // Unknown metric falls back to inflation (network fetch may fail -> UNAVAILABLE).
        let body: Value = crate::safe_http::shared_client()
            .get(format!("http://{addr}/api/investor-eye/economy?metric=nope"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["metricId"], "inflation");
        assert_eq!(body["metricLabel"], "Inflation (YoY)");
        assert_eq!(body["metrics"].as_array().unwrap().len(), 6);
        assert!(body["values"].is_object());
    }
}
