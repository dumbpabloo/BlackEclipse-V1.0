//! Native Charts layout/templates persistence routes
//! (`/api/charts/layout`, `/api/charts/templates`).
//!
//! Stored in `SystemConfig` under `charts_layout_v1` / `charts_templates_v1`.
//! Mirrors the strict normalizers in `src/lib/charts/layout.ts`: corrupt or
//! older payloads never crash the page; unknown fields are dropped.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};

const LAYOUT_KEY: &str = "charts_layout_v1";
const TEMPLATES_KEY: &str = "charts_templates_v1";
const LAYOUT_VERSION: i64 = 2;
const MAX_INDICATORS: usize = 8;
const MAX_SYMBOL_LENGTH: usize = 24;
const MAX_MARKET_LENGTH: usize = 16;

const TIMEFRAMES: [&str; 18] = [
    "1s", "5s", "10s", "15s", "30s", "1m", "2m", "3m", "5m", "10m", "15m", "30m", "1H", "2H",
    "4H", "1D", "1W", "1M",
];
const CHART_TYPES: [&str; 9] = [
    "candlestick",
    "ohlc",
    "line",
    "area",
    "baseline",
    "heikin-ashi",
    "histogram",
    "orderflow",
    "renko",
];
const STUDY_KEYS: [&str; 10] = [
    "footprint",
    "profile",
    "tpo",
    "bigTrades",
    "dom",
    "tape",
    "heatmap",
    "liquidations",
    "monitor",
    "book3d",
];

#[derive(Clone)]
struct ChartsState {
    db: JddsDb,
}

pub fn build_charts_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/charts/layout", get(get_layout).put(put_layout))
        .route("/api/charts/templates", get(get_templates).put(put_templates))
        .with_state(ChartsState { db })
}

fn is_record(value: &Value) -> bool {
    value.is_object()
}

fn slice_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn empty_studies() -> Map<String, Value> {
    let mut map = Map::new();
    for key in STUDY_KEYS {
        map.insert(key.to_string(), json!(false));
    }
    map
}

fn sanitize_settings(raw: Option<&Value>) -> Value {
    let mut out = Map::new();
    let Some(obj) = raw.and_then(Value::as_object) else {
        return Value::Object(out);
    };
    for (key, value) in obj.iter().take(24) {
        match value {
            Value::Number(n) if n.as_f64().map(|v| v.is_finite()).unwrap_or(false) => {
                out.insert(key.clone(), value.clone());
            }
            Value::String(s) => {
                out.insert(key.clone(), json!(slice_chars(s, 64)));
            }
            Value::Bool(_) => {
                out.insert(key.clone(), value.clone());
            }
            _ => {}
        }
    }
    Value::Object(out)
}

fn sanitize_indicators(raw: Option<&Value>) -> Vec<Value> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for entry in items {
        let Some(obj) = entry.as_object() else { continue };
        let Some(id) = obj.get("id").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if id.is_empty() || id.chars().count() > 64 || !seen.insert(id.to_string()) {
            continue;
        }
        out.push(json!({
            "id": id,
            "settings": sanitize_settings(obj.get("settings")),
        }));
        if out.len() >= MAX_INDICATORS {
            break;
        }
    }
    out
}

fn sanitize_studies(raw: Option<&Value>) -> Map<String, Value> {
    let mut out = empty_studies();
    let Some(obj) = raw.and_then(Value::as_object) else {
        return out;
    };
    for key in STUDY_KEYS {
        if let Some(Value::Bool(flag)) = obj.get(key) {
            out.insert(key.to_string(), json!(*flag));
        }
    }
    out
}

fn sanitize_tools(raw: Option<&Value>) -> Vec<Value> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for entry in items {
        let Some(obj) = entry.as_object() else { continue };
        let slug = obj
            .get("slug")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(|s| slice_chars(s, 48))
            .unwrap_or_default();
        let instance_id = obj
            .get("instanceId")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(|s| slice_chars(s, 64))
            .unwrap_or_default();
        if slug.is_empty() || instance_id.is_empty() || !seen.insert(instance_id.clone()) {
            continue;
        }
        let placement = match obj.get("placement").and_then(Value::as_str) {
            Some("overlay") => "overlay",
            Some("dock") => "dock",
            _ => "pane",
        };
        let version = obj
            .get("version")
            .and_then(Value::as_str)
            .map(|s| slice_chars(s, 24))
            .unwrap_or_else(|| "1.0.0".to_string());
        let prim = |raw: Option<&Value>| -> Value {
            let mut map = Map::new();
            let Some(source) = raw.and_then(Value::as_object) else {
                return Value::Object(map);
            };
            for (k, v) in source.iter().take(24) {
                if matches!(v, Value::String(_) | Value::Number(_) | Value::Bool(_)) {
                    map.insert(k.clone(), v.clone());
                }
            }
            Value::Object(map)
        };
        out.push(json!({
            "instanceId": instance_id,
            "slug": slug,
            "version": version,
            "placement": placement,
            "params": prim(obj.get("params")),
            "settings": prim(obj.get("settings")),
            "visible": obj.get("visible").and_then(Value::as_bool).unwrap_or(true),
        }));
        if out.len() >= 12 {
            break;
        }
    }
    out
}

fn derive_pane_tree(studies: &Map<String, Value>) -> Vec<Value> {
    let flag = |key: &str| studies.get(key).and_then(Value::as_bool).unwrap_or(false);
    let mut leaves = Vec::new();
    if flag("monitor") {
        leaves.push(json!({"id": "pane-monitor", "kind": "pane", "surface": "builtin.monitor", "title": "Monitor", "height": 0.18}));
    }
    if flag("tpo") {
        leaves.push(json!({"id": "pane-tpo", "kind": "pane", "surface": "builtin.tpo", "title": "TPO", "height": 0.22}));
    }
    if flag("heatmap") {
        leaves.push(json!({"id": "pane-depth", "kind": "pane", "surface": "builtin.depth-heatmap", "title": "Depth heatmap", "height": 0.24}));
    }
    if flag("book3d") {
        leaves.push(json!({"id": "pane-book3d", "kind": "pane", "surface": "builtin.orderbook-3d", "title": "3D order book", "height": 0.26}));
    }
    leaves
}

fn sanitize_pane_tree(raw: Option<&Value>, depth: usize) -> Vec<Value> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    if depth > 3 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for entry in items {
        if !is_record(entry) || out.len() >= 16 {
            continue;
        }
        let Some(obj) = entry.as_object() else { continue };
        if obj.get("kind").and_then(Value::as_str) == Some("split") {
            let children = sanitize_pane_tree(obj.get("children"), depth + 1);
            if children.is_empty() {
                continue;
            }
            let id = match obj.get("id") {
                Some(Value::String(s)) => slice_chars(s, 64),
                Some(Value::Null) | None => format!("split-{depth}-{}", out.len()),
                Some(other) => slice_chars(&other.to_string(), 64),
            };
            let direction = if obj.get("direction").and_then(Value::as_str) == Some("horizontal") {
                "horizontal"
            } else {
                "vertical"
            };
            out.push(json!({
                "id": id,
                "kind": "split",
                "direction": direction,
                "children": children,
            }));
            continue;
        }
        let surface = obj
            .get("surface")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(|s| slice_chars(s, 64))
            .unwrap_or_default();
        if surface.is_empty() {
            continue;
        }
        let id = match obj.get("id") {
            Some(Value::String(s)) => slice_chars(s, 64),
            Some(Value::Null) | None => format!("pane-{}", out.len()),
            Some(other) => slice_chars(&other.to_string(), 64),
        };
        let mut leaf = Map::new();
        leaf.insert("id".into(), json!(id));
        leaf.insert("kind".into(), json!("pane"));
        leaf.insert("surface".into(), json!(surface));
        if let Some(title) = obj.get("title").and_then(Value::as_str) {
            leaf.insert("title".into(), json!(slice_chars(title, 80)));
        }
        if let Some(height) = obj.get("height").and_then(Value::as_f64) {
            if height.is_finite() {
                leaf.insert("height".into(), json!(height.clamp(0.08, 0.6)));
            }
        }
        if let Some(width) = obj.get("width").and_then(Value::as_f64) {
            if width.is_finite() {
                leaf.insert("width".into(), json!(width.clamp(0.05, 1.0)));
            }
        }
        if obj.get("collapsed").and_then(Value::as_bool) == Some(true) {
            leaf.insert("collapsed".into(), json!(true));
        }
        out.push(Value::Object(leaf));
    }
    out
}

fn sanitize_symbol(raw: Option<&Value>) -> String {
    let Some(text) = raw.and_then(Value::as_str) else {
        return "AAPL".into();
    };
    let symbol = slice_chars(&text.trim().to_uppercase(), MAX_SYMBOL_LENGTH);
    if symbol.is_empty() {
        "AAPL".into()
    } else {
        symbol
    }
}

fn sanitize_market(raw: Option<&Value>) -> String {
    let Some(text) = raw.and_then(Value::as_str) else {
        return "US".into();
    };
    let market = slice_chars(&text.trim().to_uppercase(), MAX_MARKET_LENGTH);
    if market.is_empty() {
        "US".into()
    } else {
        market
    }
}

fn default_layout() -> Value {
    let mut studies = empty_studies();
    studies.insert("profile".into(), json!(true));
    json!({
        "version": LAYOUT_VERSION,
        "symbol": "AAPL",
        "market": "US",
        "timeframe": "1D",
        "chartType": "candlestick",
        "panes": 1,
        "indicators": [],
        "studies": studies,
        "tools": [],
        "paneTree": [],
        "templateId": "clean",
    })
}

fn normalize_layout(raw: Option<&Value>) -> Value {
    let Some(raw) = raw else { return default_layout() };
    let Some(obj) = raw.as_object() else {
        return default_layout();
    };
    let timeframe = obj
        .get("timeframe")
        .and_then(Value::as_str)
        .filter(|v| TIMEFRAMES.contains(v))
        .unwrap_or("1D");
    let chart_type = obj
        .get("chartType")
        .and_then(Value::as_str)
        .filter(|v| CHART_TYPES.contains(v))
        .unwrap_or("candlestick");
    let studies = sanitize_studies(obj.get("studies"));
    let pane_tree = match obj.get("paneTree") {
        None => derive_pane_tree(&studies),
        Some(value) => sanitize_pane_tree(Some(value), 0),
    };
    let panes = match obj.get("panes").and_then(Value::as_i64) {
        Some(4) => 4,
        Some(2) => 2,
        _ => 1,
    };
    let template_id = obj
        .get("templateId")
        .and_then(Value::as_str)
        .map(|s| slice_chars(s, 40))
        .unwrap_or_else(|| String::new());
    json!({
        "version": LAYOUT_VERSION,
        "symbol": sanitize_symbol(obj.get("symbol")),
        "market": sanitize_market(obj.get("market")),
        "timeframe": timeframe,
        "chartType": chart_type,
        "panes": panes,
        "indicators": sanitize_indicators(obj.get("indicators")),
        "studies": studies,
        "tools": sanitize_tools(obj.get("tools")),
        "paneTree": pane_tree,
        "templateId": if template_id.is_empty() { Value::Null } else { json!(template_id) },
    })
}

fn normalize_templates(raw: Option<&Value>) -> Vec<Value> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for entry in items {
        if !is_record(entry) || out.len() >= 24 {
            continue;
        }
        let Some(obj) = entry.as_object() else { continue };
        let id = obj
            .get("id")
            .and_then(Value::as_str)
            .map(|s| slice_chars(s.trim(), 64))
            .unwrap_or_default();
        let label = obj
            .get("label")
            .and_then(Value::as_str)
            .map(|s| slice_chars(s.trim(), 60))
            .unwrap_or_default();
        if id.is_empty() || label.is_empty() || !seen.insert(id.clone()) {
            continue;
        }
        let timeframe = obj
            .get("timeframe")
            .and_then(Value::as_str)
            .filter(|v| TIMEFRAMES.contains(v))
            .unwrap_or("1D");
        let chart_type = obj
            .get("chartType")
            .and_then(Value::as_str)
            .filter(|v| CHART_TYPES.contains(v))
            .unwrap_or("candlestick");
        let description = obj
            .get("description")
            .and_then(Value::as_str)
            .map(|s| slice_chars(s, 160))
            .unwrap_or_default();
        let mut row = Map::new();
        row.insert("id".into(), json!(id));
        row.insert("label".into(), json!(label));
        row.insert("description".into(), json!(description));
        row.insert("timeframe".into(), json!(timeframe));
        row.insert("chartType".into(), json!(chart_type));
        row.insert(
            "indicators".into(),
            Value::Array(sanitize_indicators(obj.get("indicators"))),
        );
        if obj.contains_key("studies") {
            row.insert(
                "studies".into(),
                Value::Object(sanitize_studies(obj.get("studies"))),
            );
        }
        if obj.contains_key("paneTree") {
            row.insert(
                "paneTree".into(),
                Value::Array(sanitize_pane_tree(obj.get("paneTree"), 0)),
            );
        }
        if obj.contains_key("tools") {
            row.insert("tools".into(), Value::Array(sanitize_tools(obj.get("tools"))));
        }
        row.insert("custom".into(), json!(true));
        out.push(Value::Object(row));
    }
    out
}

async fn get_layout(State(state): State<ChartsState>) -> impl IntoResponse {
    let raw = match state.db.get_config(LAYOUT_KEY).await {
        Ok(value) => value,
        Err(_) => return Json(json!({"layout": Value::Null})).into_response(),
    };
    let Some(raw) = raw.filter(|s| !s.is_empty()) else {
        return Json(json!({"layout": Value::Null})).into_response();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return Json(json!({"layout": Value::Null})).into_response();
    };
    Json(json!({"layout": normalize_layout(Some(&parsed))})).into_response()
}

async fn put_layout(
    State(state): State<ChartsState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let layout = normalize_layout(body.get("layout"));
    let layout_json = layout.to_string();
    if state.db.set_config(LAYOUT_KEY, &layout_json).await.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to save chart layout"})),
        )
            .into_response();
    }
    Json(json!({"success": true, "layout": layout})).into_response()
}

async fn get_templates(State(state): State<ChartsState>) -> impl IntoResponse {
    let raw = match state.db.get_config(TEMPLATES_KEY).await {
        Ok(value) => value,
        Err(_) => return Json(json!({"templates": []})).into_response(),
    };
    let Some(raw) = raw.filter(|s| !s.is_empty()) else {
        return Json(json!({"templates": []})).into_response();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return Json(json!({"templates": []})).into_response();
    };
    Json(json!({"templates": normalize_templates(Some(&parsed))})).into_response()
}

async fn put_templates(
    State(state): State<ChartsState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let templates = Value::Array(normalize_templates(body.get("templates")));
    let template_json = templates.to_string();
    if state.db.set_config(TEMPLATES_KEY, &template_json).await.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to save chart templates"})),
        )
            .into_response();
    }
    Json(json!({"success": true, "templates": templates})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-charts-test-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        (db, path)
    }

    async fn start(app: Router) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn layout_and_templates_round_trip_with_normalization() {
        let (db, path) = temp_db().await;
        let base = start(build_charts_router(db.clone())).await;
        let client = crate::safe_http::shared_client();

        let empty: Value = client
            .get(format!("{base}/api/charts/layout"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(empty["layout"], Value::Null);

        let saved: Value = client
            .put(format!("{base}/api/charts/layout"))
            .json(&json!({"layout": {
                "symbol": " msft ", "market": "us", "timeframe": "5m", "chartType": "renko",
                "panes": 2, "studies": {"tpo": true, "bogus": true},
                "indicators": [{"id": "ema", "settings": {"period": 50, "junk": null}}, {"id": "ema"}],
                "templateId": "custom"
            }}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(saved["success"], true);
        assert_eq!(saved["layout"]["symbol"], "MSFT");
        assert_eq!(saved["layout"]["timeframe"], "5m");
        assert_eq!(saved["layout"]["panes"], 2);
        assert_eq!(saved["layout"]["studies"]["tpo"], true);
        assert!(saved["layout"]["studies"].get("bogus").is_none());
        assert_eq!(saved["layout"]["indicators"].as_array().unwrap().len(), 1);
        assert_eq!(saved["layout"]["indicators"][0]["settings"]["period"], 50);
        assert!(saved["layout"]["indicators"][0]["settings"].get("junk").is_none());
        assert_eq!(saved["layout"]["paneTree"].as_array().unwrap().len(), 1);
        assert_eq!(saved["layout"]["paneTree"][0]["id"], "pane-tpo");

        let loaded: Value = client
            .get(format!("{base}/api/charts/layout"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(loaded["layout"]["symbol"], "MSFT");
        assert_eq!(loaded["layout"]["paneTree"][0]["id"], "pane-tpo");

        let templates: Value = client
            .put(format!("{base}/api/charts/templates"))
            .json(&json!({"templates": [
                {"id": "mine", "label": "Mine", "timeframe": "4H", "chartType": "line", "indicators": []},
                {"id": "mine", "label": "Dup"},
                {"id": "", "label": "Invalid"}
            ]}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(templates["templates"].as_array().unwrap().len(), 1);
        assert_eq!(templates["templates"][0]["label"], "Mine");
        assert_eq!(templates["templates"][0]["custom"], true);

        let listed: Value = client
            .get(format!("{base}/api/charts/templates"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(listed["templates"][0]["id"], "mine");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    #[test]
    fn normalize_layout_defaults_for_malformed_payloads() {
        let layout = normalize_layout(Some(&json!({"symbol": 5, "timeframe": "nope"})));
        assert_eq!(layout["symbol"], "AAPL");
        assert_eq!(layout["timeframe"], "1D");
        assert_eq!(layout["studies"]["profile"], false);
        assert_eq!(layout["studies"]["footprint"], false);
        assert_eq!(normalize_layout(Some(&json!([])))["version"], 2);
    }
}
