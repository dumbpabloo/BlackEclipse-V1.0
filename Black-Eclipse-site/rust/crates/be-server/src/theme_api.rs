//! Native `/api/theme` — app-wide Eclipse theme persisted in JDdS SystemConfig
//! (`eclipse_theme`) with design-lock check + best-effort SDK audit.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};

use crate::guard;

const THEME_CONFIG_KEY: &str = "eclipse_theme";

#[derive(Clone)]
struct ThemeState {
    db: JddsDb,
    python_base: String,
}

pub fn build_theme_router(db: JddsDb, python_base: impl Into<String>) -> Router {
    Router::new()
        .route(
            "/api/theme",
            get(get_theme).put(put_theme).delete(delete_theme),
        )
        .with_state(ThemeState {
            db,
            python_base: python_base.into(),
        })
}

fn normalize_hex(raw: Option<&Value>) -> Option<String> {
    let s = raw?.as_str()?.trim().to_lowercase();
    let hex = s.strip_prefix('#')?;
    if !(hex.len() == 3 || hex.len() == 6) || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    if hex.len() == 3 {
        let chars: Vec<char> = hex.chars().collect();
        Some(format!(
            "#{}{}{}{}{}{}",
            chars[0], chars[0], chars[1], chars[1], chars[2], chars[2]
        ))
    } else {
        Some(format!("#{hex}"))
    }
}

fn color(raw: Option<&Value>, fallback: &str) -> String {
    normalize_hex(raw).unwrap_or_else(|| fallback.to_string())
}

fn theme_str(raw: Option<&Value>, fallback: &str, max: usize) -> String {
    match raw.and_then(Value::as_str) {
        Some(s) if s.chars().count() <= max => s.to_string(),
        _ => fallback.to_string(),
    }
}

fn enum_str(raw: Option<&Value>, fallback: &str, allowed: &[&str]) -> String {
    match raw.and_then(Value::as_str) {
        Some(s) if allowed.contains(&s) => s.to_string(),
        _ => fallback.to_string(),
    }
}

fn clamp_num(raw: Option<&Value>, fallback: f64, min: f64, max: f64) -> f64 {
    match raw.and_then(Value::as_f64) {
        Some(n) if n.is_finite() => n.max(min).min(max),
        _ => fallback,
    }
}

pub(crate) fn normalize_theme(raw: &Value) -> Value {
    let empty = Map::new();
    let value = raw.as_object().unwrap_or(&empty);
    let colors_empty = Map::new();
    let colors_raw = value
        .get("colors")
        .and_then(Value::as_object)
        .unwrap_or(&colors_empty);
    let glass_empty = Map::new();
    let glass_raw = value
        .get("glass")
        .and_then(Value::as_object)
        .unwrap_or(&glass_empty);
    let sidebar_empty = Map::new();
    let sidebar_raw = value
        .get("sidebar")
        .and_then(Value::as_object)
        .unwrap_or(&sidebar_empty);

    let mut colors = Map::new();
    colors.insert("primary".into(), json!(color(colors_raw.get("primary"), "#b4ff42")));
    colors.insert("accent".into(), json!(color(colors_raw.get("accent"), "#c9ff77")));
    colors.insert("background".into(), json!(color(colors_raw.get("background"), "#000000")));
    colors.insert("surface".into(), json!(color(colors_raw.get("surface"), "#0f0f0f")));
    colors.insert("border".into(), json!(color(colors_raw.get("border"), "#2a2a2e")));
    colors.insert("text".into(), json!(color(colors_raw.get("text"), "#f4f4f5")));
    colors.insert("bullish".into(), json!(color(colors_raw.get("bullish"), "#b4ff42")));
    colors.insert("bearish".into(), json!(color(colors_raw.get("bearish"), "#ff3e3e")));
    for key in ["secondary", "muted", "mutedForeground", "accentSurface"] {
        if let Some(hex) = normalize_hex(colors_raw.get(key)) {
            colors.insert(key.into(), json!(hex));
        }
    }

    json!({
        "appName": theme_str(value.get("appName"), "BlackEclipse", 48),
        "logoText": theme_str(value.get("logoText"), "", 4),
        "logoUrl": theme_str(value.get("logoUrl"), "", 500_000),
        "faviconUrl": theme_str(value.get("faviconUrl"), "", 500_000),
        "fontUi": theme_str(
            value.get("fontUi"),
            "-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Helvetica Neue\", Arial, sans-serif",
            300
        ),
        "fontHeading": theme_str(
            value.get("fontHeading"),
            "-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Helvetica Neue\", Arial, sans-serif",
            300
        ),
        "fontMono": theme_str(
            value.get("fontMono"),
            "\"JetBrains Mono\", \"IBM Plex Mono\", \"SF Mono\", Consolas, monospace",
            300
        ),
        "colors": Value::Object(colors),
        "radius": clamp_num(value.get("radius"), 0.6, 0.0, 1.6),
        "density": enum_str(value.get("density"), "comfortable", &["compact", "comfortable", "spacious"]),
        "fontScale": clamp_num(value.get("fontScale"), 1.0, 0.8, 1.4),
        "logoScale": clamp_num(value.get("logoScale"), 1.0, 0.6, 1.8),
        "glass": {
            "enabled": glass_raw.get("enabled").map(|v| v.as_bool() != Some(false)).unwrap_or(true),
            "blur": clamp_num(glass_raw.get("blur"), 18.0, 0.0, 48.0),
            "opacity": clamp_num(glass_raw.get("opacity"), 0.55, 0.0, 1.0),
            "tint": color(glass_raw.get("tint"), "#121214"),
        },
        "sidebar": {
            "tint": color(sidebar_raw.get("tint"), "#1a1a1e"),
            "opacity": clamp_num(sidebar_raw.get("opacity"), 0.55, 0.0, 1.0),
            "blur": clamp_num(sidebar_raw.get("blur"), 34.0, 0.0, 48.0),
        },
        "shadow": enum_str(value.get("shadow"), "dramatic", &["none", "soft", "medium", "dramatic"]),
        "background": enum_str(value.get("background"), "solid", &["solid", "gradient", "grid"]),
        "scheme": enum_str(value.get("scheme"), "dark", &["dark", "light"]),
        "glow": value.get("glow").map(|v| v.as_bool() != Some(false)).unwrap_or(true),
        "animations": value.get("animations").map(|v| v.as_bool() != Some(false)).unwrap_or(true),
    })
}

fn error_json(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

async fn read_theme_state(db: &JddsDb) -> Value {
    let raw = db.get_config(THEME_CONFIG_KEY).await.ok().flatten();
    match raw {
        None => json!({"theme": Value::Null, "initialized": false}),
        Some(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Null) => json!({"theme": Value::Null, "initialized": true}),
            Ok(Value::Bool(false)) => json!({"theme": Value::Null, "initialized": true}),
            Ok(value) => json!({"theme": normalize_theme(&value), "initialized": true}),
            Err(_) => json!({"theme": Value::Null, "initialized": true}),
        },
    }
}

async fn get_theme(State(state): State<ThemeState>) -> Response {
    Json(read_theme_state(&state.db).await).into_response()
}

async fn python_reachable(base: &str) -> bool {
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
    {
        Ok(c) => c,
        Err(_) => return false,
    };
    matches!(
        client.get(format!("{}/health/live", base.trim_end_matches('/'))).send().await,
        Ok(resp) if resp.status().is_success()
    )
}

async fn lock_check(state: &ThemeState, headers: &HeaderMap, resource_type: &str) -> Option<Response> {
    if !python_reachable(&state.python_base).await {
        return None;
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .ok()?;
    let mut req = client
        .post(format!("{}/sdk/locks/assert", state.python_base.trim_end_matches('/')))
        .json(&json!({"resourceType": resource_type, "resourceId": "global", "action": "write"}));
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    for (from, to) in [("x-eclipse-unlock", "x-eclipse-unlock"), ("x-eclipse-user", "x-harness-user")] {
        if let Some(value) = headers.get(from).and_then(|v| v.to_str().ok()) {
            req = req.header(to, value.to_string());
        }
    }
    match req.send().await {
        Ok(resp) if resp.status().as_u16() == 423 => {
            let body: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            Some((StatusCode::from_u16(423).unwrap(), Json(body)).into_response())
        }
        _ => None,
    }
}

async fn design_lock_blocked(state: &ThemeState, headers: &HeaderMap) -> Option<Response> {
    if let Some(resp) = lock_check(state, headers, "theme").await {
        return Some(resp);
    }
    lock_check(state, headers, "design").await
}

async fn record_audit(state: &ThemeState, headers: &HeaderMap, entry: Value) {
    if !python_reachable(&state.python_base).await {
        return;
    }
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
    else {
        return;
    };
    let mut req = client
        .post(format!("{}/sdk/audit", state.python_base.trim_end_matches('/')))
        .json(&entry);
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    if let Some(user) = headers.get("x-eclipse-user").and_then(|v| v.to_str().ok()) {
        req = req.header("x-harness-user", user.to_string());
    }
    let _ = req.send().await;
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

async fn put_theme(
    State(state): State<ThemeState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    if let Some(locked) = design_lock_blocked(&state, &headers).await {
        return locked;
    }
    let body = parse_body(&body);
    let theme = normalize_theme(body.get("theme").unwrap_or(&Value::Null));
    if state
        .db
        .set_config(THEME_CONFIG_KEY, &theme.to_string())
        .await
        .is_err()
    {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to save theme");
    }
    record_audit(
        &state,
        &headers,
        json!({
            "action": "theme.apply",
            "summary": "Updated the app-wide theme from Settings",
            "resourceType": "theme",
            "resourceId": "global",
        }),
    )
    .await;
    Json(json!({"success": true, "theme": theme})).into_response()
}

async fn delete_theme(State(state): State<ThemeState>, headers: HeaderMap) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    if let Some(locked) = design_lock_blocked(&state, &headers).await {
        return locked;
    }
    if state
        .db
        .set_config(THEME_CONFIG_KEY, "null")
        .await
        .is_err()
    {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to reset theme");
    }
    record_audit(
        &state,
        &headers,
        json!({
            "action": "theme.reset",
            "summary": "Reset the app-wide theme from Settings",
            "resourceType": "theme",
            "resourceId": "global",
        }),
    )
    .await;
    Json(json!({"success": true})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn normalizes_theme_defaults_and_overrides() {
        let out = normalize_theme(&json!({
            "appName": "MyTerm",
            "colors": {"primary": "#ABC", "secondary": "bad"},
            "radius": 9,
            "density": "compact",
            "glass": {"enabled": false, "blur": 99, "opacity": 0.2, "tint": "#111"},
            "glow": false
        }));
        assert_eq!(out["appName"], "MyTerm");
        assert_eq!(out["colors"]["primary"], "#aabbcc");
        assert!(out["colors"].get("secondary").is_none());
        assert_eq!(out["radius"], 1.6);
        assert_eq!(out["density"], "compact");
        assert_eq!(out["glass"]["enabled"], false);
        assert_eq!(out["glass"]["blur"], 48.0);
        assert_eq!(out["glass"]["tint"], "#111111");
        assert_eq!(out["glow"], false);
        assert_eq!(out["fontUi"], "-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Helvetica Neue\", Arial, sans-serif");
        assert_eq!(out["colors"]["bearish"], "#ff3e3e");
    }

    #[tokio::test]
    async fn theme_route_round_trips_and_handles_lock() {
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let lock = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let lock_clone = lock.clone();
        let py_app = Router::new()
            .route("/health", get(|| async { Json(json!({"ok": true})) }))
            .route("/health/live", get(|| async { Json(json!({"ok": true})) }))
            .route(
                "/sdk/locks/assert",
                axum::routing::post(move || {
                    let locked = lock_clone.load(std::sync::atomic::Ordering::Relaxed);
                    async move {
                        if locked {
                            (StatusCode::LOCKED, Json(json!({"error": "locked"}))).into_response()
                        } else {
                            Json(json!({"ok": true})).into_response()
                        }
                    }
                }),
            )
            .route("/sdk/audit", axum::routing::post(|| async { Json(json!({"ok": true})) }));
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });

        let path = std::env::temp_dir().join(format!(
            "be-theme-test-{}-{}.db",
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
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_theme_router(db.clone(), format!("http://{py_addr}"));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let initial: Value = client
            .get(format!("{base}/api/theme"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(initial["initialized"], false);
        assert!(initial["theme"].is_null());

        let saved: Value = client
            .put(format!("{base}/api/theme"))
            .json(&json!({"theme": {"appName": "Term", "colors": {"primary": "#fff"}}}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(saved["success"], true);
        assert_eq!(saved["theme"]["colors"]["primary"], "#ffffff");

        lock.store(true, std::sync::atomic::Ordering::Relaxed);
        let blocked = client
            .delete(format!("{base}/api/theme"))
            .send()
            .await
            .unwrap();
        assert_eq!(blocked.status(), StatusCode::LOCKED);

        lock.store(false, std::sync::atomic::Ordering::Relaxed);
        let reset: Value = client
            .delete(format!("{base}/api/theme"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(reset["success"], true);
        let after: Value = client
            .get(format!("{base}/api/theme"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(after["initialized"], true);
        assert!(after["theme"].is_null());

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
