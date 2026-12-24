//! Native `GET /api/harness/suggest` — hint-only argument completion over
//! skills, symbols, portfolios, workflows and model providers.

use std::collections::HashMap;
use std::time::Duration;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Map, Value};

use crate::guard;

const DEADLINE_MS: u64 = 2500;
const PROVIDERS: [&str; 5] = ["skills", "symbols", "portfolios", "workflows", "models"];
const SYMBOLS: [(&str, &str); 59] = [
    ("NFP", "Non-Farm Payrolls"),
    ("CPI", "Consumer Price Index"),
    ("GDP", "Gross Domestic Product"),
    ("FOMC", "FOMC Rate Decision"),
    ("UNEMP", "Unemployment Rate"),
    ("PMI", "Purchasing Managers Index"),
    ("BTC", "Bitcoin"),
    ("ETH", "Ethereum"),
    ("AAPL", "Apple Inc."),
    ("MSFT", "Microsoft Corp."),
    ("NVDA", "NVIDIA Corp."),
    ("TSLA", "Tesla Inc."),
    ("AMZN", "Amazon.com Inc."),
    ("GOOGL", "Alphabet Inc."),
    ("EURUSD", "Euro / US Dollar"),
    ("GBPUSD", "British Pound / US Dollar"),
    ("USDJPY", "US Dollar / Japanese Yen"),
    ("USDCHF", "US Dollar / Swiss Franc"),
    ("AUDUSD", "Australian Dollar / US Dollar"),
    ("USDCAD", "US Dollar / Canadian Dollar"),
    ("XAUUSD", "Gold"),
    ("XAGUSD", "Silver"),
    ("CL", "Crude Oil (WTI)"),
    ("BZ", "Brent Crude Oil"),
    ("NG", "Natural Gas"),
    ("HG", "Copper"),
    ("^GSPC", "S&P 500"),
    ("^IXIC", "Nasdaq Composite"),
    ("^DJI", "Dow Jones Industrial Average"),
    ("^NDX", "Nasdaq 100"),
    ("^RUT", "Russell 2000"),
    ("^VIX", "CBOE Volatility Index"),
    ("^FTSE", "FTSE 100"),
    ("^FTMC", "FTSE 250"),
    ("^GDAXI", "DAX"),
    ("^FCHI", "CAC 40"),
    ("^AEX", "AEX"),
    ("^STOXX50E", "Euro Stoxx 50"),
    ("^NSEI", "Nifty 50"),
    ("^BSESN", "BSE Sensex"),
    ("^NSEBANK", "Bank Nifty"),
    ("^KSE100", "KSE 100"),
    ("^KSE30", "KSE 30"),
    ("^KMI30", "KMI 30"),
    ("^N225", "Nikkei 225"),
    ("^HSI", "Hang Seng"),
    ("^HSCE", "Hang Seng China Enterprises"),
    ("^KS11", "KOSPI"),
    ("^TWII", "TAIEX Weighted"),
    ("^STI", "Straits Times"),
    ("^KLSE", "FTSE Bursa Malaysia KLCI"),
    ("^JKSE", "Jakarta Composite"),
    ("^AXJO", "S&P/ASX 200"),
    ("000001.SS", "Shanghai Composite"),
    ("399001.SZ", "Shenzhen Component"),
    ("^GSPTSE", "S&P/TSX Composite"),
    ("^BVSP", "Ibovespa"),
    ("^MXX", "IPC Mexico"),
    ("^TASI.SR", "Tadawul All Share"),
];

#[derive(Clone)]
struct SuggestState {
    python_base: String,
}

pub fn build_harness_suggest_router(python_base: impl Into<String>) -> Router {
    Router::new()
        .route("/api/harness/suggest", get(get_suggest))
        .with_state(SuggestState {
            python_base: python_base.into(),
        })
}

fn matches(haystack: &[Option<String>], query: &str) -> bool {
    if query.is_empty() {
        return true;
    }
    haystack
        .iter()
        .flatten()
        .any(|value| value.to_lowercase().contains(query))
}

async fn py_get(base: &str, path: &str) -> Result<Value, ()> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|_| ())?;
    let mut req = client.get(format!("{}{}", base.trim_end_matches('/'), path));
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    let resp = req.send().await.map_err(|_| ())?;
    if !resp.status().is_success() {
        return Err(());
    }
    resp.json::<Value>().await.map_err(|_| ())
}

fn str_field(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn js_string(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}

fn candidate(value: String, label: String, subtitle: Option<String>) -> Value {
    let mut map = Map::new();
    map.insert("value".into(), json!(value));
    map.insert("label".into(), json!(label));
    if let Some(subtitle) = subtitle {
        map.insert("subtitle".into(), json!(subtitle));
    }
    Value::Object(map)
}

async fn load_candidates(
    base: &str,
    provider: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<Value>, ()> {
    match provider {
        "skills" => {
            let body = py_get(base, "/skills").await?;
            let skills = body
                .get("skills")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut out = Vec::new();
            for skill in skills {
                let id = str_field(&skill, "id").unwrap_or_default();
                let name = str_field(&skill, "name").unwrap_or_default();
                let description = skill
                    .get("description")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let category = skill
                    .get("category")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                if !matches(
                    &[
                        Some(id.clone()),
                        Some(name.clone()),
                        description.clone(),
                        category,
                    ],
                    query,
                ) {
                    continue;
                }
                let label = if name.is_empty() { id.clone() } else { name };
                out.push(candidate(id, label, description));
                if out.len() >= limit {
                    break;
                }
            }
            Ok(out)
        }
        "symbols" => {
            let mut out = Vec::new();
            for (symbol, title) in SYMBOLS {
                if !matches(&[Some(symbol.to_string()), Some(title.to_string())], query) {
                    continue;
                }
                out.push(candidate(
                    symbol.to_string(),
                    symbol.to_string(),
                    Some(title.to_string()),
                ));
                if out.len() >= limit {
                    break;
                }
            }
            Ok(out)
        }
        "portfolios" => {
            let body = py_get(base, "/portfolio/list").await?;
            let rows = body
                .get("portfolios")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut out = Vec::new();
            for row in rows {
                let id = str_field(&row, "id").unwrap_or_default();
                let name = str_field(&row, "name").unwrap_or_default();
                let description = str_field(&row, "description");
                if !matches(
                    &[Some(id.clone()), Some(name.clone()), description.clone()],
                    query,
                ) {
                    continue;
                }
                let subtitle = row
                    .get("baseCurrency")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                out.push(candidate(id, name, subtitle));
                if out.len() >= limit {
                    break;
                }
            }
            Ok(out)
        }
        "workflows" => {
            let body = py_get(base, "/workflows").await?;
            let rows = body
                .get("workflows")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut out = Vec::new();
            for row in rows {
                let id = str_field(&row, "id").unwrap_or_default();
                let name = str_field(&row, "name").unwrap_or_default();
                let description = str_field(&row, "description");
                if !matches(
                    &[Some(id.clone()), Some(name.clone()), description.clone()],
                    query,
                ) {
                    continue;
                }
                let label = if name.is_empty() { id.clone() } else { name };
                out.push(candidate(id, label, description));
                if out.len() >= limit {
                    break;
                }
            }
            Ok(out)
        }
        "models" => {
            let body = py_get(base, "/models").await?;
            let rows = body
                .get("providers")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut out = Vec::new();
            for row in rows {
                let id = js_string(row.get("id"));
                let label_raw = row
                    .get("label")
                    .or_else(|| row.get("name"))
                    .or_else(|| row.get("id"));
                let label = js_string(label_raw);
                if !matches(&[Some(id.clone()), Some(label.clone())], query) {
                    continue;
                }
                if id.is_empty() {
                    continue;
                }
                let subtitle = row
                    .get("models")
                    .and_then(Value::as_array)
                    .map(|arr| format!("{} models", arr.len()));
                out.push(candidate(id, label, subtitle));
                if out.len() >= limit {
                    break;
                }
            }
            Ok(out)
        }
        _ => Ok(Vec::new()),
    }
}

fn parse_limit(params: &HashMap<String, String>) -> usize {
    let raw = params
        .get("limit")
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|n| n.is_finite())
        .unwrap_or(0.0);
    let value = if raw == 0.0 { 8.0 } else { raw };
    value.clamp(1.0, 20.0) as usize
}

async fn get_suggest(
    State(state): State<SuggestState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let provider = params
        .get("provider")
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let query = params
        .get("q")
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let limit = parse_limit(&params);
    if !PROVIDERS.contains(&provider.as_str()) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"candidates": [], "error": "unknown provider"})),
        )
            .into_response();
    }
    let base = state.python_base.clone();
    let timeout = tokio::time::timeout(
        Duration::from_millis(DEADLINE_MS),
        load_candidates(&base, &provider, &query, limit),
    )
    .await;
    match timeout {
        Ok(Ok(candidates)) => Json(json!({"candidates": candidates})).into_response(),
        _ => Json(json!({"candidates": [], "unavailable": true})).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get as get_route;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn suggests_symbols_and_python_providers() {
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let app = Router::new()
            .route(
                "/skills",
                get_route(|| async {
                    Json(json!({"skills": [
                        {"id": "sk-crypto", "name": "Crypto Toolkit", "description": "Crypto tools", "category": "finance"},
                        {"id": "sk-news", "name": "News", "description": "Headlines", "category": "research"}
                    ]}))
                }),
            )
            .route(
                "/models",
                get_route(|| async {
                    Json(json!({"providers": [{"id": "openai", "label": "OpenAI", "models": ["a", "b"]}]}))
                }),
            );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, app).await;
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let router = build_harness_suggest_router(format!("http://{py_addr}"));
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let skills: Value = client
            .get(format!("{base}/api/harness/suggest?provider=skills&q=crypto&limit=8"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(skills["candidates"].as_array().unwrap().len(), 1);
        assert_eq!(skills["candidates"][0]["value"], "sk-crypto");
        assert_eq!(skills["candidates"][0]["label"], "Crypto Toolkit");

        let models: Value = client
            .get(format!("{base}/api/harness/suggest?provider=models&q=open&limit=8"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(models["candidates"][0]["value"], "openai");
        assert_eq!(models["candidates"][0]["subtitle"], "2 models");

        let symbols: Value = client
            .get(format!("{base}/api/harness/suggest?provider=symbols&q=apple"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(symbols["candidates"][0]["value"], "AAPL");
        assert_eq!(symbols["candidates"][0]["label"], "AAPL");

        let bad = client
            .get(format!("{base}/api/harness/suggest?provider=nope"))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    }
}
