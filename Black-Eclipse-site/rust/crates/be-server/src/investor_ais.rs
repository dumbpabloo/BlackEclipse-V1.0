//! Native `GET /api/investor-eye/ais` — optional live AIS vessel sample.
//!
//! Mirrors `src/app/api/investor-eye/ais/route.ts` and `src/lib/investor-eye/ais.ts`.
//! Samples AISStream over a short WebSocket window via `scripts/ais_sample.py`
//! (vendored `websockets`), coalescing concurrent requests and caching only a
//! successful sample for 45 seconds.

use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use axum::extract::State;
use axum::http::header::{CACHE_CONTROL, HeaderValue};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::http::StatusCode;
use axum::Json;
use axum::Router;
use be_db::JddsDb;
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::journal_trades::{iso_from_ms, now_ms};
use crate::provider_vault::resolve_provider_key;
use crate::yahoo_bridge::{app_root, python_candidates};

const SAMPLE_MS: u64 = 12_000;
const CACHE_TTL_MS: i64 = 45_000;
const MAX_NODES: usize = 800;
const AIS_ATTRIBUTION: &str =
    "Live AIS sample via AISStream (aisstream.io). Coverage is partial; vessels can go dark.";
const AIS_DISCLAIMER: &str =
    "A short live sample around key chokepoints/ports, deduped by MMSI. It is not a complete global vessel picture and is not for navigation.";

const BOXES: [[[f64; 2]; 2]; 12] = [
    [[24.0, 54.0], [28.0, 58.0]],
    [[11.0, 41.0], [15.0, 45.0]],
    [[28.0, 31.0], [32.0, 34.0]],
    [[1.0, 99.0], [6.0, 105.0]],
    [[7.0, -81.0], [11.0, -77.0]],
    [[34.0, -8.0], [38.0, -4.0]],
    [[21.0, 118.0], [26.0, 122.0]],
    [[29.0, 120.0], [34.0, 124.0]],
    [[50.0, 2.0], [53.0, 6.0]],
    [[32.0, -120.0], [35.0, -117.0]],
    [[33.0, 127.0], [37.0, 131.0]],
    [[-35.0, 17.0], [-32.0, 20.0]],
];

#[derive(Clone)]
struct InvestorAisState {
    db: JddsDb,
}

pub fn build_investor_ais_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/ais", get(get_ais))
        .with_state(InvestorAisState { db })
}

fn payload(
    status: &str,
    nodes: Vec<Value>,
    error: Option<&str>,
) -> Value {
    json!({
        "generatedAt": iso_from_ms(now_ms()),
        "status": status,
        "source": "AISSTREAM",
        "nodes": nodes,
        "error": error,
        "attribution": AIS_ATTRIBUTION,
        "disclaimer": AIS_DISCLAIMER,
    })
}

fn empty_payload(error: &str) -> Value {
    payload("unavailable", Vec::new(), Some(error))
}

fn cache() -> &'static Mutex<Option<(i64, Value)>> {
    static CACHE: OnceLock<Mutex<Option<(i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn sample_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

async fn run_sample(api_key: &str) -> Value {
    let root = app_root();
    let script = root.join("scripts").join("ais_sample.py");
    if !script.exists() {
        return empty_payload("AISStream helper missing.");
    }
    let input = json!({
        "api_key": api_key,
        "boxes": BOXES,
        "sample_ms": SAMPLE_MS,
        "max_nodes": MAX_NODES,
    })
    .to_string();
    for candidate in python_candidates(&root) {
        let mut cmd = Command::new(&candidate);
        cmd.arg(&script)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        let Ok(mut child) = cmd.spawn() else {
            continue;
        };
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(input.as_bytes()).await;
        }
        let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(22), child.wait_with_output()).await
        else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let parsed: Value = match serde_json::from_slice(&output.stdout) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if let Some(err) = parsed.get("error").and_then(Value::as_str) {
            return empty_payload(err);
        }
        let nodes: Vec<Value> = parsed
            .get("nodes")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if nodes.is_empty() {
            return payload(
                "unavailable",
                Vec::new(),
                Some("No position reports arrived in the live sample window."),
            );
        }
        return payload("ok", nodes, None);
    }
    empty_payload("AISStream connection failed")
}

async fn get_ais(State(state): State<InvestorAisState>) -> Response {
    if let Some((at, cached)) = cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
    {
        if now_ms() - at < CACHE_TTL_MS {
            let mut resp = Json(cached).into_response();
            resp.headers_mut()
                .insert(CACHE_CONTROL, HeaderValue::from_static("private, max-age=15"));
            return resp;
        }
    }
    let api_key = resolve_provider_key(state.db.pool(), "AISSTREAM_API_KEY")
        .await
        .filter(|k| !k.trim().is_empty());
    let Some(api_key) = api_key else {
        return Json(payload(
            "key_required",
            Vec::new(),
            Some("Add an AISStream key in Settings \u{2192} Investor Eye."),
        ))
        .into_response();
    };
    let _guard = sample_lock().lock().await;
    if let Some((at, cached)) = cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
    {
        if now_ms() - at < CACHE_TTL_MS {
            let mut resp = Json(cached).into_response();
            resp.headers_mut()
                .insert(CACHE_CONTROL, HeaderValue::from_static("private, max-age=15"));
            return resp;
        }
    }
    let result = run_sample(&api_key).await;
    if result.get("status").and_then(Value::as_str) == Some("ok") {
        *cache().lock().unwrap_or_else(|e| e.into_inner()) = Some((now_ms(), result.clone()));
    }
    let mut resp = Json(result).into_response();
    resp.headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("private, max-age=15"));
    let _ = StatusCode::OK;
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn ais_route_requires_key_without_network() {
        std::env::remove_var("AISSTREAM_API_KEY");
        let path = std::env::temp_dir().join(format!(
            "be-ais-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            crate::journal_trades::new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)")
            .execute(db.pool())
            .await
            .unwrap();
        *cache().lock().unwrap_or_else(|e| e.into_inner()) = None;
        let state = InvestorAisState { db: db.clone() };
        let resp = get_ais(State(state)).await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get(CACHE_CONTROL).is_none());
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["status"], "key_required");
        assert_eq!(body["source"], "AISSTREAM");
        assert_eq!(body["nodes"], json!([]));
        assert_eq!(
            body["error"],
            "Add an AISStream key in Settings \u{2192} Investor Eye."
        );
        assert_eq!(body["attribution"], AIS_ATTRIBUTION);
        assert_eq!(body["disclaimer"], AIS_DISCLAIMER);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
