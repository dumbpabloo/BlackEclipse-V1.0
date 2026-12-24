//! Small fully-ported routes that need no database.
//!
//! - `GET /api/markets/global` — the live index-quote feed was retired with the
//!   scraper subsystem; the Markets tab expects an honest empty list.
//! - `GET /api/dev/cache-reset` — dev-only Clear-Site-Data repair (404 in
//!   production, matching the former Next route).
//! - `GET/POST /api/desktop/session` — desktop launcher heartbeat file beacon.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::Query;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Map, Value};

pub fn build_misc_router() -> Router {
    Router::new()
        .route("/api/markets/global", get(markets_global))
        .route("/api/dev/cache-reset", get(cache_reset))
        .route(
            "/api/desktop/session",
            get(desktop_session).post(desktop_session),
        )
}

async fn markets_global() -> impl IntoResponse {
    Json(json!({ "markets": [], "total": 0 }))
}

async fn cache_reset() -> Response {
    let production = std::env::var("NODE_ENV")
        .map(|v| v.eq_ignore_ascii_case("production"))
        .unwrap_or(false);
    if production {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "Not found" }))).into_response();
    }
    let mut resp = Json(json!({
        "ok": true,
        "message": "Browser cache cleared. Reload the app.",
    }))
    .into_response();
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp.headers_mut()
        .insert("clear-site-data", HeaderValue::from_static("\"cache\""));
    resp
}

static DESKTOP_SESSION_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn heartbeat_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

async fn write_desktop_heartbeat(file: &Path, event: &str, tab: Option<&str>) {
    let now = heartbeat_now_ms();
    let prev: Map<String, Value> = match tokio::fs::read_to_string(file).await {
        Ok(raw) => serde_json::from_str::<Value>(&raw)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default(),
        Err(_) => Map::new(),
    };
    let mut tabs: Map<String, Value> = prev
        .get("tabs")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if let Some(tab_id) = tab {
        if event == "leave" {
            tabs.remove(tab_id);
        } else {
            tabs.insert(tab_id.to_string(), json!(now));
        }
    }
    if tabs.len() > 64 {
        let mut entries: Vec<(String, i64)> = tabs
            .iter()
            .map(|(k, v)| (k.clone(), v.as_i64().unwrap_or(0)))
            .collect();
        entries.sort_by_key(|(_, ts)| *ts);
        let remove_count = entries.len() - 64;
        for (key, _) in entries.into_iter().take(remove_count) {
            tabs.remove(&key);
        }
    }
    let mut payload = Map::new();
    payload.insert("event".into(), json!(event));
    payload.insert("at".into(), json!(now));
    if !tabs.is_empty() {
        payload.insert("tabs".into(), Value::Object(tabs));
    }
    if let Some(parent) = file.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = tokio::fs::create_dir_all(parent).await;
        }
    }
    let tmp = PathBuf::from(format!("{}.tmp", file.display()));
    if tokio::fs::write(&tmp, Value::Object(payload).to_string())
        .await
        .is_ok()
    {
        let _ = tokio::fs::rename(&tmp, file).await;
    }
}

async fn desktop_session(Query(params): Query<HashMap<String, String>>) -> StatusCode {
    let file = std::env::var("BE_DESKTOP_HEARTBEAT_FILE")
        .ok()
        .filter(|v| !v.is_empty());
    if let Some(file) = file {
        let event = if params.get("event").map(String::as_str) == Some("leave") {
            "leave"
        } else {
            "alive"
        };
        let tab = params.get("tab").and_then(|raw| {
            let valid = !raw.is_empty()
                && raw.len() <= 64
                && raw
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
            valid.then_some(raw.as_str())
        });
        let lock = DESKTOP_SESSION_LOCK.get_or_init(|| tokio::sync::Mutex::new(()));
        let _guard = lock.lock().await;
        write_desktop_heartbeat(Path::new(&file), event, tab).await;
    }
    StatusCode::NO_CONTENT
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn desktop_heartbeat_tracks_tabs_and_prunes() {
        let file = std::env::temp_dir().join(format!(
            "be-desktop-heartbeat-{}-{}.json",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = tokio::fs::remove_file(&file).await;
        std::env::set_var("BE_DESKTOP_HEARTBEAT_FILE", &file);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_misc_router();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        for tab in ["a", "b"] {
            let resp = client
                .get(format!("{base}/api/desktop/session?event=alive&tab={tab}"))
                .send()
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::NO_CONTENT);
        }
        let state: Value =
            serde_json::from_str(&tokio::fs::read_to_string(&file).await.unwrap()).unwrap();
        assert_eq!(state["tabs"].as_object().unwrap().len(), 2);

        let resp = client
            .post(format!("{base}/api/desktop/session?event=leave&tab=a"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NO_CONTENT);
        let state: Value =
            serde_json::from_str(&tokio::fs::read_to_string(&file).await.unwrap()).unwrap();
        assert!(state["tabs"].get("a").is_none());
        assert!(state["tabs"].get("b").is_some());

        for i in 0..70 {
            write_desktop_heartbeat(&file, "alive", Some(&format!("t{i}"))).await;
        }
        let state: Value =
            serde_json::from_str(&tokio::fs::read_to_string(&file).await.unwrap()).unwrap();
        assert_eq!(state["tabs"].as_object().unwrap().len(), 64);
        let _ = std::fs::remove_file(&file);
        std::env::remove_var("BE_DESKTOP_HEARTBEAT_FILE");
    }
}
