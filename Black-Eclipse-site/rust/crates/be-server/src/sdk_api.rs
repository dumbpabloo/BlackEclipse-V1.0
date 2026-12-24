//! Native Eclipse SDK front door: `GET|POST|PUT|PATCH|DELETE /api/sdk/*`.
//!
//! Mirrors `src/app/api/sdk/[[...path]]/route.ts` and the SDK server helpers:
//! design/theme persistence in JDDS `SystemConfig`, shipped/saved theme presets,
//! app-shell nav state + navigation SSE, dashboard persona templates/reset via
//! the Python layout API, capabilities merge, audit + design-lock checks, and a
//! generic guarded proxy to Python `/sdk/*`.

use std::convert::Infallible;
use std::sync::OnceLock;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{OriginalUri, Path, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};

use crate::guard;
use crate::journal_trades::{iso_from_ms, now_ms};
use crate::theme_api::normalize_theme;

const THEME_KEY: &str = "eclipse_theme";
const THEME_PRESETS_KEY: &str = "eclipse_theme_presets";
const APP_SHELL_KEY: &str = "eclipse_app_shell_nav";
const SDK_CATALOG: &str = include_str!("sdk_catalog.json");

#[derive(Clone)]
struct SdkState {
    db: JddsDb,
    python_base: String,
}

pub fn build_sdk_router(db: JddsDb, python_base: impl Into<String>) -> Router {
    Router::new()
        .route("/api/sdk", any(handle_sdk_root))
        .route("/api/sdk/{*path}", any(handle_sdk))
        .route("/api/ui/stream", get(ui_stream))
        .with_state(SdkState {
            db,
            python_base: python_base.into(),
        })
}

fn catalog() -> &'static Value {
    static CATALOG: OnceLock<Value> = OnceLock::new();
    CATALOG.get_or_init(|| serde_json::from_str(SDK_CATALOG).unwrap_or_else(|_| json!({})))
}

fn default_theme() -> &'static Value {
    static DEFAULT: OnceLock<Value> = OnceLock::new();
    DEFAULT.get_or_init(|| catalog().get("defaultTheme").cloned().unwrap_or_else(|| json!({})))
}

fn shipped_presets() -> Vec<Value> {
    catalog()
        .get("themePresets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn shipped_summaries() -> Vec<Value> {
    shipped_presets()
        .iter()
        .map(|p| {
            json!({
                "id": p.get("id").cloned().unwrap_or(Value::Null),
                "label": p.get("label").cloned().unwrap_or(Value::Null),
                "description": p.get("description").cloned().unwrap_or(Value::Null),
                "primary": p.get("theme").and_then(|t| t.get("colors")).and_then(|c| c.get("primary")).cloned().unwrap_or(Value::Null),
                "scheme": p.get("theme").and_then(|t| t.get("scheme")).cloned().unwrap_or(Value::Null),
            })
        })
        .collect()
}

fn app_nav_sections() -> &'static Vec<Value> {
    static SECTIONS: OnceLock<Vec<Value>> = OnceLock::new();
    SECTIONS.get_or_init(|| {
        catalog()
            .get("appNavSections")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    })
}

fn app_nav_modes() -> Vec<Value> {
    catalog()
        .get("appNavModes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn app_tabs() -> Vec<String> {
    catalog()
        .get("appTabs")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default()
}

fn error_json(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

fn parse_body(bytes: &[u8]) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn encode_component(input: &str) -> String {
    let mut out = String::new();
    for b in input.as_bytes() {
        let c = *b;
        if c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'~') {
            out.push(c as char);
        } else {
            out.push_str(&format!("%{c:02X}"));
        }
    }
    out
}

/* ------------------------------------------------------------ python helpers */

async fn python_reachable(base: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(2))
        .build()
    else {
        return false;
    };
    matches!(
        client
            .get(format!("{}/health/live", base.trim_end_matches('/')))
            .send()
            .await,
        Ok(resp) if resp.status().is_success()
    )
}

fn apply_python_headers(
    mut req: reqwest::RequestBuilder,
    headers: &HeaderMap,
    json_body: bool,
) -> reqwest::RequestBuilder {
    if json_body {
        req = req.header("Content-Type", "application/json");
    }
    if let Some(token) = guard::operator_token() {
        req = req.header("X-Harness-Operator", token);
    }
    if let Some(v) = headers.get("x-eclipse-unlock").and_then(|v| v.to_str().ok()) {
        req = req.header("X-Eclipse-Unlock", v);
    }
    if let Some(v) = headers.get("x-eclipse-user").and_then(|v| v.to_str().ok()) {
        req = req.header("X-Harness-User", v);
    }
    req
}

async fn verify_lock(
    state: &SdkState,
    headers: &HeaderMap,
    resource_type: &str,
) -> Option<Response> {
    if !python_reachable(&state.python_base).await {
        return None;
    }
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(8))
        .build()
    else {
        return None;
    };
    let req = client
        .post(format!("{}/sdk/locks/assert", state.python_base.trim_end_matches('/')))
        .json(&json!({"resourceType": resource_type, "resourceId": "global", "action": "write"}));
    let req = apply_python_headers(req, headers, false);
    match req.send().await {
        Ok(resp) if resp.status().as_u16() == 423 => {
            let body: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            Some((StatusCode::LOCKED, Json(body)).into_response())
        }
        _ => None,
    }
}

async fn design_lock_blocked(state: &SdkState, headers: &HeaderMap) -> Option<Response> {
    if let Some(resp) = verify_lock(state, headers, "theme").await {
        return Some(resp);
    }
    verify_lock(state, headers, "design").await
}

async fn record_audit(state: &SdkState, headers: &HeaderMap, entry: Value) {
    if !python_reachable(&state.python_base).await {
        return;
    }
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(5))
        .build()
    else {
        return;
    };
    let req = client
        .post(format!("{}/sdk/audit", state.python_base.trim_end_matches('/')))
        .json(&entry);
    let req = apply_python_headers(req, headers, false);
    let _ = req.send().await;
}

/* ------------------------------------------------------------ theme state */

struct ThemeState {
    theme: Option<Value>,
    initialized: bool,
}

async fn read_theme_state(state: &SdkState) -> ThemeState {
    match state.db.get_config(THEME_KEY).await.ok().flatten() {
        None => ThemeState {
            theme: None,
            initialized: false,
        },
        Some(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Null) | Ok(Value::Bool(false)) => ThemeState {
                theme: None,
                initialized: true,
            },
            Ok(value) => ThemeState {
                theme: Some(normalize_theme(&value)),
                initialized: true,
            },
            Err(_) => ThemeState {
                theme: None,
                initialized: true,
            },
        },
    }
}

async fn save_theme(state: &SdkState, theme: &Value) -> Result<Value, String> {
    let normalized = normalize_theme(theme);
    state
        .db
        .set_config(THEME_KEY, &normalized.to_string())
        .await
        .map_err(|e| e.to_string())?;
    Ok(normalized)
}

async fn clear_theme(state: &SdkState) -> Result<(), String> {
    state
        .db
        .set_config(THEME_KEY, "null")
        .await
        .map_err(|e| e.to_string())
}

fn is_hex(value: &str) -> Option<String> {
    let s = value.trim().to_lowercase();
    let hex = s.strip_prefix('#')?;
    if !(hex.len() == 3 || hex.len() == 6) || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    if hex.len() == 3 {
        let c: Vec<char> = hex.chars().collect();
        Some(format!("#{}{}{}{}{}{}", c[0], c[0], c[1], c[1], c[2], c[2]))
    } else {
        Some(format!("#{hex}"))
    }
}

fn hex_to_rgb(hex: &str) -> (i64, i64, i64) {
    let v = is_hex(hex).unwrap_or_else(|| "#000000".into());
    (
        i64::from_str_radix(&v[1..3], 16).unwrap_or(0),
        i64::from_str_radix(&v[3..5], 16).unwrap_or(0),
        i64::from_str_radix(&v[5..7], 16).unwrap_or(0),
    )
}

fn mix_hex(a: &str, b: &str, t: f64) -> String {
    let (ar, ag, ab) = hex_to_rgb(a);
    let (br, bg, bb) = hex_to_rgb(b);
    let w = t.clamp(0.0, 1.0);
    let mix = |x: i64, y: i64| ((x as f64 * w + y as f64 * (1.0 - w)).round()) as i64;
    format!("#{:02x}{:02x}{:02x}", mix(ar, br), mix(ag, bg), mix(ab, bb))
}

fn merge_theme_patch(base: &Value, patch: &Value) -> Value {
    let Some(patch_obj) = patch.as_object() else {
        return normalize_theme(base);
    };
    let mut next = base.as_object().cloned().unwrap_or_default();
    let base_obj = base.as_object().cloned().unwrap_or_default();
    let default_obj = default_theme().as_object().cloned().unwrap_or_default();
    for (key, value) in patch_obj {
        if !default_obj.contains_key(key) {
            continue;
        }
        let current = base_obj.get(key);
        if value.is_object() && current.map(|c| c.is_object()).unwrap_or(false) {
            let mut merged = current.and_then(Value::as_object).cloned().unwrap_or_default();
            for (k, v) in value.as_object().unwrap() {
                merged.insert(k.clone(), v.clone());
            }
            next.insert(key.clone(), Value::Object(merged));
        } else if !value.is_null() {
            next.insert(key.clone(), value.clone());
        }
    }
    normalize_theme(&Value::Object(next))
}

/* ------------------------------------------------------------ theme spec */

fn normalize_theme_spec(raw: &Value) -> Result<Value, Vec<String>> {
    let Some(obj) = raw.as_object() else {
        return Err(vec!["theme spec must be an object".into()]);
    };
    let allowed = [
        "name", "basePreset", "brand", "scheme", "density", "radius", "shadow",
        "background", "glass", "sidebar", "fontUi", "fontHeading", "fontMono",
        "appName", "logoText", "logoUrl",
    ];
    let mut issues: Vec<String> = Vec::new();
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            issues.push(format!("unknown theme field \"{key}\""));
        }
    }
    let mut spec = Map::new();
    let text = |key: &str, max: usize| -> Option<String> {
        obj.get(key)
            .and_then(Value::as_str)
            .map(|s| s.trim().chars().take(max).collect::<String>())
            .filter(|s| !s.is_empty())
    };
    if let Some(v) = text("name", 80) {
        spec.insert("name".into(), json!(v));
    }
    if let Some(v) = text("basePreset", 60) {
        if !shipped_presets()
            .iter()
            .any(|p| p.get("id").and_then(Value::as_str) == Some(v.as_str()))
        {
            issues.push(format!("unknown basePreset \"{v}\""));
        } else {
            spec.insert("basePreset".into(), json!(v));
        }
    }
    if let Some(v) = obj.get("brand") {
        match v.as_str().and_then(is_hex) {
            Some(hex) => {
                spec.insert("brand".into(), json!(hex));
            }
            None => issues.push("brand must be a hex color such as #ff2bd6".into()),
        }
    }
    if let Some(v) = obj.get("scheme") {
        if matches!(v.as_str(), Some("dark") | Some("light")) {
            spec.insert("scheme".into(), v.clone());
        } else {
            issues.push("scheme must be \"dark\" or \"light\"".into());
        }
    }
    if let Some(v) = obj.get("density") {
        if matches!(v.as_str(), Some("compact") | Some("comfortable") | Some("spacious")) {
            spec.insert("density".into(), v.clone());
        } else {
            issues.push("density must be compact, comfortable or spacious".into());
        }
    }
    if let Some(v) = obj.get("radius") {
        if let Some(n) = v.as_f64().filter(|n| n.is_finite() && *n >= 0.0 && *n <= 1.6) {
            spec.insert("radius".into(), json!(n));
        } else {
            issues.push("radius must be a number between 0 and 1.6".into());
        }
    }
    if let Some(v) = obj.get("shadow") {
        if matches!(v.as_str(), Some("none") | Some("soft") | Some("medium") | Some("dramatic")) {
            spec.insert("shadow".into(), v.clone());
        } else {
            issues.push("shadow must be none, soft, medium or dramatic".into());
        }
    }
    if let Some(v) = obj.get("background") {
        if matches!(v.as_str(), Some("solid") | Some("gradient") | Some("grid")) {
            spec.insert("background".into(), v.clone());
        } else {
            issues.push("background must be solid, gradient or grid".into());
        }
    }
    if let Some(v) = obj.get("glass") {
        let Some(g) = v.as_object() else {
            issues.push("glass must be an object".into());
            return Err(issues);
        };
        for key in g.keys() {
            if !["enabled", "blur", "opacity", "tint"].contains(&key.as_str()) {
                issues.push(format!("unknown glass field \"{key}\""));
            }
        }
        let mut glass = Map::new();
        if let Some(x) = g.get("enabled") {
            if let Some(b) = x.as_bool() {
                glass.insert("enabled".into(), json!(b));
            } else {
                issues.push("glass.enabled must be a boolean".into());
            }
        }
        if let Some(x) = g.get("blur") {
            if let Some(n) = x.as_f64().filter(|n| n.is_finite() && *n >= 0.0 && *n <= 60.0) {
                glass.insert("blur".into(), json!(n));
            } else {
                issues.push("glass.blur must be between 0 and 60".into());
            }
        }
        if let Some(x) = g.get("opacity") {
            if let Some(n) = x.as_f64().filter(|n| n.is_finite() && *n >= 0.0 && *n <= 1.0) {
                glass.insert("opacity".into(), json!(n));
            } else {
                issues.push("glass.opacity must be between 0 and 1".into());
            }
        }
        if let Some(x) = g.get("tint") {
            match x.as_str().and_then(is_hex) {
                Some(hex) => {
                    glass.insert("tint".into(), json!(hex));
                }
                None => issues.push("glass.tint must be a hex color".into()),
            }
        }
        if !glass.is_empty() {
            spec.insert("glass".into(), Value::Object(glass));
        }
    }
    if let Some(v) = obj.get("sidebar") {
        let Some(s) = v.as_object() else {
            issues.push("sidebar must be an object".into());
            return Err(issues);
        };
        for key in s.keys() {
            if !["tint", "opacity", "blur"].contains(&key.as_str()) {
                issues.push(format!("unknown sidebar field \"{key}\""));
            }
        }
        let mut sidebar = Map::new();
        if let Some(x) = s.get("tint") {
            match x.as_str().and_then(is_hex) {
                Some(hex) => {
                    sidebar.insert("tint".into(), json!(hex));
                }
                None => issues.push("sidebar.tint must be a hex color".into()),
            }
        }
        if let Some(x) = s.get("opacity") {
            if let Some(n) = x.as_f64().filter(|n| n.is_finite() && *n >= 0.0 && *n <= 1.0) {
                sidebar.insert("opacity".into(), json!(n));
            } else {
                issues.push("sidebar.opacity must be between 0 and 1".into());
            }
        }
        if let Some(x) = s.get("blur") {
            if let Some(n) = x.as_f64().filter(|n| n.is_finite() && *n >= 0.0 && *n <= 60.0) {
                sidebar.insert("blur".into(), json!(n));
            } else {
                issues.push("sidebar.blur must be between 0 and 60".into());
            }
        }
        if !sidebar.is_empty() {
            spec.insert("sidebar".into(), Value::Object(sidebar));
        }
    }
    for key in ["fontUi", "fontHeading", "fontMono"] {
        if let Some(v) = text(key, 240) {
            spec.insert(key.into(), json!(v));
        }
    }
    for (key, max) in [("appName", 80), ("logoText", 8)] {
        if let Some(v) = text(key, max) {
            spec.insert(key.into(), json!(v));
        }
    }
    if let Some(v) = obj.get("logoUrl") {
        if v.is_null() || v.as_str() == Some("") {
            spec.insert("logoUrl".into(), json!(""));
        } else if let Some(s) = v.as_str() {
            let trimmed = s.trim();
            if trimmed.chars().count() > 200_000 {
                issues.push("logoUrl exceeds the 200 kB limit".into());
            } else if !(trimmed.starts_with("http://")
                || trimmed.starts_with("https://")
                || trimmed.to_lowercase().starts_with("data:image/"))
            {
                issues.push("logoUrl must be an http(s) URL or a data:image URL".into());
            } else {
                spec.insert("logoUrl".into(), json!(trimmed));
            }
        } else {
            issues.push("logoUrl must be a string".into());
        }
    }
    if !issues.is_empty() {
        return Err(issues);
    }
    Ok(Value::Object(spec))
}

fn build_theme_from_spec(raw: &Value) -> Result<Value, Vec<String>> {
    let spec = normalize_theme_spec(raw)?;
    let preset_theme = |id: &str| {
        shipped_presets()
            .into_iter()
            .find(|p| p.get("id").and_then(Value::as_str) == Some(id))
            .and_then(|p| p.get("theme").cloned())
    };
    let mut base = spec
        .get("basePreset")
        .and_then(Value::as_str)
        .and_then(preset_theme)
        .unwrap_or_else(|| default_theme().clone());
    if let Some(scheme) = spec.get("scheme").and_then(Value::as_str) {
        let base_scheme = base.get("scheme").and_then(Value::as_str).unwrap_or("dark");
        if base_scheme != scheme {
            if let Some(same) = shipped_presets()
                .into_iter()
                .find(|p| p.get("theme").and_then(|t| t.get("scheme")).and_then(Value::as_str) == Some(scheme))
                .and_then(|p| p.get("theme").cloned())
            {
                base = same;
            }
        }
    }
    if let Some(brand) = spec.get("brand").and_then(Value::as_str) {
        let mut next = base.as_object().cloned().unwrap_or_default();
        let mut colors = next
            .get("colors")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        colors.insert("primary".into(), json!(brand));
        colors.insert("accent".into(), json!(mix_hex(brand, "#ffffff", 0.72)));
        colors.insert("bullish".into(), json!(brand));
        next.insert("colors".into(), Value::Object(colors));
        base = Value::Object(next);
    }
    let mut next = base.as_object().cloned().unwrap_or_default();
    for key in ["appName", "logoText", "logoUrl", "fontUi", "fontHeading", "fontMono", "density", "radius", "shadow", "background", "scheme"] {
        if let Some(v) = spec.get(key) {
            next.insert(key.into(), v.clone());
        }
    }
    for key in ["glass", "sidebar"] {
        if let Some(patch) = spec.get(key).and_then(Value::as_object) {
            let mut merged = next.get(key).and_then(Value::as_object).cloned().unwrap_or_default();
            for (k, v) in patch {
                merged.insert(k.clone(), v.clone());
            }
            next.insert(key.into(), Value::Object(merged));
        }
    }
    Ok(normalize_theme(&Value::Object(next)))
}

/* ------------------------------------------------------------ saved presets */

async fn read_saved_presets(state: &SdkState) -> Vec<Value> {
    let raw = state.db.get_config(THEME_PRESETS_KEY).await.ok().flatten();
    let Some(raw) = raw else {
        return Vec::new();
    };
    let Ok(Value::Array(entries)) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries {
        let Some(obj) = entry.as_object() else { continue };
        let Some(name) = obj.get("name").and_then(Value::as_str) else { continue };
        if name.trim().is_empty() || name.chars().count() > 60 || name.contains(['/', '\\']) {
            continue;
        }
        let spec = match obj.get("spec").and_then(|s| normalize_theme_spec(s).ok()) {
            Some(s) => s,
            None => continue,
        };
        let (Ok(theme),) = (build_theme_from_spec(&spec),) else { continue };
        let created = obj.get("createdAt").and_then(Value::as_str).unwrap_or("1970-01-01T00:00:00.000Z");
        let updated = obj.get("updatedAt").and_then(Value::as_str).unwrap_or("1970-01-01T00:00:00.000Z");
        out.push(json!({
            "name": name,
            "spec": spec,
            "createdAt": created,
            "updatedAt": updated,
            "theme": theme,
        }));
    }
    out
}

async fn save_presets(state: &SdkState, presets: &[Value]) -> Result<(), String> {
    let stored: Vec<Value> = presets
        .iter()
        .map(|p| {
            json!({
                "name": p.get("name").cloned().unwrap_or(Value::Null),
                "spec": p.get("spec").cloned().unwrap_or(Value::Null),
                "createdAt": p.get("createdAt").cloned().unwrap_or(Value::Null),
                "updatedAt": p.get("updatedAt").cloned().unwrap_or(Value::Null),
            })
        })
        .collect();
    state
        .db
        .set_config(THEME_PRESETS_KEY, &Value::Array(stored).to_string())
        .await
        .map_err(|e| e.to_string())
}

/* ------------------------------------------------------------ handlers */

fn design_manifest(state: &ThemeState) -> Value {
    let presets: Vec<Value> = shipped_presets()
        .iter()
        .map(|p| {
            json!({
                "id": p.get("id").cloned().unwrap_or(Value::Null),
                "label": p.get("label").cloned().unwrap_or(Value::Null),
                "description": p.get("description").cloned().unwrap_or(Value::Null),
                "primary": p.get("theme").and_then(|t| t.get("colors")).and_then(|c| c.get("primary")).cloned().unwrap_or(Value::Null),
                "scheme": p.get("theme").and_then(|t| t.get("scheme")).cloned().unwrap_or(Value::Null),
            })
        })
        .collect();
    json!({
        "canApply": true,
        "hasSavedTheme": state.theme.is_some(),
        "initialized": state.initialized,
        "presets": presets,
    })
}

async fn design_route(state: &SdkState, method: &Method, headers: &HeaderMap, body: &[u8]) -> Response {
    if method != Method::GET {
        if let Err(resp) = guard::mutation_allowed(headers) {
            return resp.into_response();
        }
    }
    let theme_state = read_theme_state(state).await;
    if method == Method::GET {
        return Json(json!({
            "success": true,
            "theme": theme_state.theme.clone().unwrap_or_else(|| default_theme().clone()),
            "initialized": theme_state.initialized,
            "design": design_manifest(&theme_state),
        }))
        .into_response();
    }
    if let Some(locked) = design_lock_blocked(state, headers).await {
        return locked;
    }
    if method == Method::DELETE {
        if let Err(err) = clear_theme(state).await {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err);
        }
        record_audit(state, headers, json!({
            "action": "theme.reset",
            "summary": "Reset the app-wide design",
            "resourceType": "theme",
            "resourceId": "global",
        }))
        .await;
        return Json(json!({"success": true, "theme": default_theme()})).into_response();
    }
    let body = parse_body(body);
    let theme = if let Some(raw) = body.get("theme") {
        normalize_theme(raw)
    } else {
        let base = theme_state
            .theme
            .clone()
            .unwrap_or_else(|| normalize_theme(default_theme()));
        merge_theme_patch(&base, body.get("patch").unwrap_or(&Value::Null))
    };
    match save_theme(state, &theme).await {
        Ok(saved) => {
            record_audit(state, headers, json!({
                "action": "theme.apply",
                "summary": "Updated the app-wide design",
                "resourceType": "theme",
                "resourceId": "global",
            }))
            .await;
            Json(json!({"success": true, "theme": saved})).into_response()
        }
        Err(err) => error_json(StatusCode::INTERNAL_SERVER_ERROR, &err),
    }
}

async fn theme_route(
    state: &SdkState,
    sub: &[&str],
    method: &Method,
    headers: &HeaderMap,
    body: &[u8],
) -> Response {
    if method != Method::GET {
        if let Err(resp) = guard::mutation_allowed(headers) {
            return resp.into_response();
        }
        if let Some(locked) = design_lock_blocked(state, headers).await {
            return locked;
        }
    }
    let audit = |action: &str, summary: String, resource_id: String, detail: Option<Value>| {
        let mut entry = json!({
            "action": action,
            "summary": summary,
            "resourceType": "theme",
            "resourceId": resource_id,
        });
        if let Some(detail) = detail {
            entry["detail"] = detail;
        }
        entry
    };
    if sub.is_empty() {
        let theme_state = read_theme_state(state).await;
        match *method {
            Method::GET => {
                let saved = read_saved_presets(state).await;
                return Json(json!({
                    "success": true,
                    "theme": theme_state.theme.clone().unwrap_or_else(|| default_theme().clone()),
                    "initialized": theme_state.initialized,
                    "presets": shipped_summaries(),
                    "savedPresets": saved,
                }))
                .into_response();
            }
            Method::POST => {
                let body = parse_body(body);
                let spec = body.get("spec").cloned().unwrap_or(Value::Null);
                let built = match build_theme_from_spec(&spec) {
                    Ok(theme) => theme,
                    Err(issues) => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(json!({
                                "error": issues.first().cloned().unwrap_or_else(|| "invalid theme specification".into()),
                                "issues": issues,
                            })),
                        )
                            .into_response();
                    }
                };
                let normalized_spec = normalize_theme_spec(&spec).unwrap_or(Value::Null);
                let saved = match save_theme(state, &built).await {
                    Ok(t) => t,
                    Err(err) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err),
                };
                let app_name = saved.get("appName").and_then(Value::as_str).unwrap_or("BlackEclipse");
                let detail = json!({
                    "basePreset": normalized_spec.get("basePreset").cloned().unwrap_or(Value::Null),
                    "scheme": normalized_spec.get("scheme").cloned().unwrap_or(Value::Null),
                });
                record_audit(state, headers, audit("theme.create", format!("Created the theme \"{app_name}\""), "global".into(), Some(detail))).await;
                return Json(json!({"success": true, "theme": saved, "spec": normalized_spec})).into_response();
            }
            Method::PUT => {
                let body = parse_body(body);
                let theme = if let Some(raw) = body.get("theme") {
                    normalize_theme(raw)
                } else {
                    let base = theme_state.theme.clone().unwrap_or_else(|| normalize_theme(default_theme()));
                    merge_theme_patch(&base, body.get("patch").unwrap_or(&Value::Null))
                };
                let saved = match save_theme(state, &theme).await {
                    Ok(t) => t,
                    Err(err) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err),
                };
                record_audit(state, headers, audit("theme.apply", "Updated the app-wide theme".into(), "global".into(), None)).await;
                return Json(json!({"success": true, "theme": saved})).into_response();
            }
            Method::DELETE => {
                if let Err(err) = clear_theme(state).await {
                    return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err);
                }
                record_audit(state, headers, audit("theme.reset", "Reset the app-wide theme".into(), "global".into(), None)).await;
                return Json(json!({"success": true, "theme": default_theme()})).into_response();
            }
            _ => return error_json(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"),
        }
    }
    if sub[0] != "presets" {
        return error_json(StatusCode::NOT_FOUND, "unknown theme route");
    }
    let mut presets = read_saved_presets(state).await;
    if sub.len() == 1 {
        return match *method {
            Method::GET => Json(json!({"success": true, "presets": presets})).into_response(),
            Method::POST => {
                let body = parse_body(body);
                let raw_name = body.get("name").and_then(Value::as_str).unwrap_or("").trim().to_string();
                if raw_name.is_empty() {
                    return error_json(StatusCode::INTERNAL_SERVER_ERROR, "a theme preset name is required");
                }
                if raw_name.chars().count() > 60 {
                    return error_json(StatusCode::INTERNAL_SERVER_ERROR, "a theme preset name is limited to 60 characters");
                }
                if raw_name.contains(['/', '\\']) {
                    return error_json(StatusCode::INTERNAL_SERVER_ERROR, "a theme preset name cannot contain slashes or control characters");
                }
                let spec = match normalize_theme_spec(body.get("spec").unwrap_or(&Value::Null)) {
                    Ok(s) => s,
                    Err(issues) => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(json!({
                                "error": issues.first().cloned().unwrap_or_else(|| "invalid theme specification".into()),
                                "issues": issues,
                            })),
                        )
                            .into_response();
                    }
                };
                let theme = match build_theme_from_spec(&spec) {
                    Ok(t) => t,
                    Err(issues) => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(json!({"error": issues[0], "issues": issues})),
                        )
                            .into_response();
                    }
                };
                let key = raw_name.to_lowercase();
                let now = iso_from_ms(now_ms());
                let existing = presets.iter().position(|p| {
                    p.get("name").and_then(Value::as_str).map(|n| n.to_lowercase()) == Some(key.clone())
                });
                let (created_at, updated_at) = match existing {
                    Some(i) => (
                        presets[i].get("createdAt").cloned().unwrap_or_else(|| json!(now)),
                        now.clone(),
                    ),
                    None => {
                        if presets.len() >= 50 {
                            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "at most 50 named theme presets are supported");
                        }
                        (json!(now.clone()), now.clone())
                    }
                };
                let preset = json!({
                    "name": raw_name,
                    "spec": spec,
                    "createdAt": created_at,
                    "updatedAt": updated_at,
                    "theme": theme,
                });
                if let Some(i) = existing {
                    presets[i] = preset.clone();
                } else {
                    presets.push(preset.clone());
                }
                if let Err(err) = save_presets(state, &presets).await {
                    return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err);
                }
                let name = preset.get("name").and_then(Value::as_str).unwrap_or("");
                record_audit(state, headers, audit("theme.preset_save", format!("Saved the theme preset \"{name}\""), name.into(), None)).await;
                Json(json!({"success": true, "preset": preset})).into_response()
            }
            _ => error_json(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"),
        };
    }
    if sub.len() == 2 && sub[1] == "apply" && *method == Method::POST {
        let body = parse_body(body);
        let wanted = body.get("preset").and_then(Value::as_str).unwrap_or("").trim().to_string();
        if wanted.is_empty() {
            return error_json(StatusCode::BAD_REQUEST, "a preset id or name is required");
        }
        let lower = wanted.to_lowercase();
        if let Some(shipped) = shipped_presets().into_iter().find(|p| {
            p.get("id").and_then(Value::as_str).map(str::to_lowercase) == Some(lower.clone())
                || p.get("label").and_then(Value::as_str).map(str::to_lowercase) == Some(lower.clone())
        }) {
            let label = shipped.get("label").and_then(Value::as_str).unwrap_or("").to_string();
            let id = shipped.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let theme = match save_theme(state, shipped.get("theme").unwrap_or(default_theme())).await {
                Ok(t) => t,
                Err(err) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err),
            };
            record_audit(state, headers, audit("theme.apply_preset", format!("Applied the theme preset \"{label}\""), id.clone(), None)).await;
            return Json(json!({
                "success": true,
                "theme": theme,
                "preset": {"kind": "shipped", "id": id, "label": label},
            }))
            .into_response();
        }
        if let Some(saved) = presets.iter().find(|p| {
            p.get("name").and_then(Value::as_str).map(str::to_lowercase) == Some(lower.clone())
        }) {
            let name = saved.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            let spec = saved.get("spec").cloned().unwrap_or(Value::Null);
            let theme = match save_theme(state, saved.get("theme").unwrap_or(default_theme())).await {
                Ok(t) => t,
                Err(err) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err),
            };
            record_audit(state, headers, audit("theme.apply_preset", format!("Applied the theme preset \"{name}\""), name.clone(), None)).await;
            return Json(json!({
                "success": true,
                "theme": theme,
                "preset": {"kind": "saved", "name": name, "label": name, "spec": spec},
            }))
            .into_response();
        }
        return error_json(StatusCode::NOT_FOUND, &format!("unknown theme preset \"{wanted}\""));
    }
    if sub.len() == 2 && *method == Method::DELETE {
        let name = sub[1].to_string();
        let lower = name.to_lowercase();
        if shipped_presets().iter().any(|p| {
            p.get("id").and_then(Value::as_str).map(str::to_lowercase) == Some(lower.clone())
                || p.get("label").and_then(Value::as_str).map(str::to_lowercase) == Some(lower.clone())
        }) {
            return error_json(StatusCode::BAD_REQUEST, "shipped theme presets cannot be deleted");
        }
        let before = presets.len();
        presets.retain(|p| {
            p.get("name").and_then(Value::as_str).map(str::to_lowercase) != Some(lower.clone())
        });
        if presets.len() == before {
            return error_json(StatusCode::NOT_FOUND, &format!("unknown theme preset \"{name}\""));
        }
        if let Err(err) = save_presets(state, &presets).await {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err);
        }
        record_audit(state, headers, audit("theme.preset_delete", format!("Deleted the theme preset \"{name}\""), name.clone(), None)).await;
        return Json(json!({"success": true, "removed": true})).into_response();
    }
    error_json(StatusCode::NOT_FOUND, "unknown theme preset route")
}

/* ------------------------------------------------------------ app shell */

fn default_nav() -> Value {
    let sections: Vec<Value> = app_nav_sections()
        .iter()
        .filter_map(|s| s.get("id").and_then(Value::as_str))
        .map(|id| json!({"id": id, "enabled": true}))
        .collect();
    json!({"sections": sections, "mode": "agentic"})
}

fn normalize_app_nav(raw: &Value) -> Value {
    let modes = app_nav_modes();
    let mode = raw
        .get("mode")
        .and_then(Value::as_str)
        .filter(|m| modes.iter().any(|v| v.as_str() == Some(*m)))
        .unwrap_or("agentic")
        .to_string();
    let known_ids: Vec<String> = app_nav_sections()
        .iter()
        .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
        .collect();
    let mut sections: Vec<Value> = Vec::new();
    if let Some(arr) = raw.get("sections").and_then(Value::as_array) {
        for entry in arr {
            let Some(id) = entry.get("id").and_then(Value::as_str) else { continue };
            if !known_ids.iter().any(|k| k == id) {
                continue;
            }
            if sections.iter().any(|s| s.get("id").and_then(Value::as_str) == Some(id)) {
                continue;
            }
            sections.push(json!({"id": id, "enabled": entry.get("enabled").and_then(Value::as_bool).unwrap_or(true)}));
        }
    }
    for id in &known_ids {
        if !sections.iter().any(|s| s.get("id").and_then(Value::as_str) == Some(id.as_str())) {
            sections.push(json!({"id": id, "enabled": true}));
        }
    }
    json!({"sections": sections, "mode": mode})
}

async fn read_app_shell(state: &SdkState) -> Value {
    let raw = state.db.get_config(APP_SHELL_KEY).await.ok().flatten();
    let Some(raw) = raw else {
        return json!({"revision": 0, "initialized": false, "updatedAt": "", "nav": default_nav()});
    };
    let Ok(Value::Object(parsed)) = serde_json::from_str::<Value>(&raw) else {
        return json!({"revision": 1, "initialized": true, "updatedAt": "", "nav": default_nav()});
    };
    let revision = parsed
        .get("revision")
        .and_then(Value::as_f64)
        .filter(|v| v.fract() == 0.0 && *v > 0.0)
        .map(|v| v as i64)
        .unwrap_or(1);
    let updated_at = parsed.get("updatedAt").and_then(Value::as_str).unwrap_or("").to_string();
    let nav_src = parsed.get("nav").unwrap_or(&Value::Null);
    let nav = if nav_src.is_object() {
        normalize_app_nav(nav_src)
    } else {
        normalize_app_nav(&Value::Object(parsed))
    };
    json!({"revision": revision, "initialized": true, "updatedAt": updated_at, "nav": nav})
}

fn app_state_payload(state: &Value) -> Value {
    let mut obj = Map::new();
    obj.insert("success".into(), json!(true));
    if let Some(fields) = state.as_object() {
        for (k, v) in fields {
            obj.insert(k.clone(), v.clone());
        }
    }
    obj.insert("sections".into(), Value::Array(app_nav_sections().clone()));
    obj.insert("modes".into(), Value::Array(app_nav_modes()));
    Value::Object(obj)
}

fn nav_sender() -> &'static tokio::sync::broadcast::Sender<Value> {
    static TX: OnceLock<tokio::sync::broadcast::Sender<Value>> = OnceLock::new();
    TX.get_or_init(|| tokio::sync::broadcast::channel(32).0)
}

/* ------------------------------------------------------------ /api/ui/stream */

/// Latest durable UI blueprint marker, or None when the runtime is unavailable.
/// Mirrors the old Next route's one-row probe: the client only needs to know
/// when `(id, revision, updatedAt)` changes, never the full page payload.
async fn ui_latest_marker(state: &SdkState) -> Option<Value> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?;
    let url = format!(
        "{}/ui/blueprints?limit=1",
        state.python_base.trim_end_matches('/')
    );
    let mut req = client.get(url);
    if let Some(token) = guard::operator_token() {
        req = req.header("X-Harness-Operator", token);
    }
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    let b = body.get("blueprints")?.as_array()?.first()?;
    let id = b.get("id")?.as_str()?;
    let revision = b.get("revision").and_then(Value::as_i64).unwrap_or(0);
    let updated = b.get("updatedAt").and_then(Value::as_str).unwrap_or("");
    let path = b.get("path").and_then(Value::as_str);
    let kind = if path
        .unwrap_or("")
        .to_lowercase()
        .starts_with("/dashboard/")
    {
        "dashboard"
    } else {
        "ui"
    };
    Some(json!({
        "key": format!("{id}:{revision}:{updated}"),
        "kind": kind,
        "blueprintId": id,
        "revision": revision,
        "path": path,
    }))
}

async fn ui_stream(
    State(state): State<SdkState>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let updates = futures_util::stream::unfold(
        (state, None::<String>, true),
        |(state, last, first)| async move {
            if first {
                return Some((
                    Ok(Event::default().comment("connected")),
                    (state, last, false),
                ));
            }
            loop {
                tokio::time::sleep(Duration::from_secs(4)).await;
                let Some(marker) = ui_latest_marker(&state).await else {
                    continue;
                };
                let key = marker
                    .get("key")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if last.as_deref() == Some(key.as_str()) {
                    continue;
                }
                let data = json!({
                    "at": now_ms(),
                    "kind": marker.get("kind").cloned().unwrap_or_else(|| json!("ui")),
                    "blueprintId": marker.get("blueprintId").cloned().unwrap_or(Value::Null),
                    "revision": marker.get("revision").cloned().unwrap_or(Value::Null),
                    "path": marker.get("path").cloned().unwrap_or(Value::Null),
                });
                let event = Event::default()
                    .event("changed")
                    .json_data(data)
                    .unwrap_or_else(|_| Event::default().comment("changed"));
                return Some((Ok(event), (state, Some(key), false)));
            }
        },
    );
    Sse::new(updates).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
}

fn parse_target(raw: &Value) -> Option<Value> {
    let obj = raw.as_object()?;
    let tab = obj.get("tab").and_then(Value::as_str)?.trim();
    if !app_tabs().iter().any(|t| t == tab) {
        return None;
    }
    let mut target = Map::new();
    target.insert("tab".into(), json!(tab));
    if let Some(page) = obj.get("page").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
        target.insert("page".into(), json!(page.chars().take(300).collect::<String>()));
    }
    if let Some(d) = obj.get("dashboardId").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
        target.insert("dashboardId".into(), json!(d.chars().take(240).collect::<String>()));
    }
    if let Some(s) = obj.get("subroute").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
        target.insert("subroute".into(), json!(s.chars().take(200).collect::<String>()));
    }
    if let Some(params) = obj.get("params").and_then(Value::as_object) {
        let mut clean = Map::new();
        for (k, v) in params {
            if let Some(s) = v.as_str() {
                let key: String = k.trim().chars().take(80).collect();
                if !key.is_empty() {
                    clean.insert(key, json!(s.chars().take(400).collect::<String>()));
                }
            }
        }
        if !clean.is_empty() {
            target.insert("params".into(), Value::Object(clean));
        }
    }
    Some(Value::Object(target))
}

async fn app_route(
    state: &SdkState,
    sub: &[&str],
    method: &Method,
    headers: &HeaderMap,
    body: &[u8],
) -> Response {
    if sub == ["stream"] && *method == Method::GET {
        let current = read_app_shell(state).await;
        let frame = format!(": connected\n\nevent: nav\ndata: {}\n\n", current);
        return Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", "text/event-stream; charset=utf-8")
            .header("Cache-Control", "no-cache, no-transform")
            .header("Connection", "keep-alive")
            .header("X-Accel-Buffering", "no")
            .body(Body::from(frame))
            .unwrap_or_else(|_| error_json(StatusCode::INTERNAL_SERVER_ERROR, "stream failed"));
    }
    if sub == ["navigate"] && *method == Method::POST {
        if let Err(resp) = guard::mutation_allowed(headers) {
            return resp.into_response();
        }
        let body = parse_body(body);
        let Some(target) = parse_target(body.get("target").unwrap_or(&Value::Null)) else {
            return error_json(StatusCode::BAD_REQUEST, "a valid target.tab is required");
        };
        let _ = nav_sender().send(json!({"type": "navigate", "target": target}));
        let tab = target.get("tab").and_then(Value::as_str).unwrap_or("");
        record_audit(state, headers, json!({
            "action": "app.navigate",
            "summary": format!("Opened {tab}"),
            "resourceType": "app",
            "resourceId": tab,
            "detail": target,
        }))
        .await;
        return Json(json!({"success": true, "target": target})).into_response();
    }
    if !sub.is_empty() {
        return error_json(StatusCode::NOT_FOUND, "unknown app route");
    }
    if *method == Method::GET {
        let current = read_app_shell(state).await;
        return Json(app_state_payload(&current)).into_response();
    }
    if *method == Method::PUT || *method == Method::PATCH {
        if let Err(resp) = guard::mutation_allowed(headers) {
            return resp.into_response();
        }
        let body = parse_body(body);
        let patch = body
            .get("nav")
            .filter(|v| v.is_object())
            .cloned()
            .unwrap_or_else(|| Value::Object(body.clone()));
        let modes = app_nav_modes();
        if let Some(mode) = patch.get("mode") {
            if !mode.as_str().map(|m| modes.iter().any(|v| v.as_str() == Some(m))).unwrap_or(false) {
                let names: Vec<&str> = modes.iter().filter_map(Value::as_str).collect();
                return error_json(StatusCode::BAD_REQUEST, &format!("mode must be one of: {}", names.join(", ")));
            }
        }
        let current = read_app_shell(state).await;
        let current_nav = current.get("nav").cloned().unwrap_or_else(default_nav);
        let sections = patch.get("sections").cloned().unwrap_or_else(|| current_nav.get("sections").cloned().unwrap_or(json!([])));
        let mode = patch.get("mode").cloned().unwrap_or_else(|| current_nav.get("mode").cloned().unwrap_or(json!("agentic")));
        let nav = normalize_app_nav(&json!({"sections": sections, "mode": mode}));
        let revision = current.get("revision").and_then(Value::as_i64).unwrap_or(0) + 1;
        let updated_at = iso_from_ms(now_ms());
        let saved = json!({"revision": revision, "updatedAt": updated_at, "nav": nav});
        if state.db.set_config(APP_SHELL_KEY, &saved.to_string()).await.is_err() {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "failed to save app nav");
        }
        let full = json!({"revision": revision, "initialized": true, "updatedAt": updated_at, "nav": nav});
        let _ = nav_sender().send(json!({"type": "nav", "state": full}));
        let enabled_count = full["nav"]["sections"].as_array().map(|a| a.iter().filter(|s| s["enabled"] == true).count()).unwrap_or(0);
        let nav_mode = full["nav"]["mode"].as_str().unwrap_or("agentic");
        record_audit(state, headers, json!({
            "action": "app.nav_update",
            "summary": "Updated the app navigation",
            "resourceType": "app",
            "resourceId": "nav",
            "detail": {"mode": nav_mode, "visibleSections": enabled_count},
        }))
        .await;
        return Json(app_state_payload(&full)).into_response();
    }
    if *method == Method::DELETE {
        if let Err(resp) = guard::mutation_allowed(headers) {
            return resp.into_response();
        }
        let current = read_app_shell(state).await;
        let revision = current.get("revision").and_then(Value::as_i64).unwrap_or(0) + 1;
        let updated_at = iso_from_ms(now_ms());
        let nav = default_nav();
        let saved = json!({"revision": revision, "updatedAt": updated_at, "nav": nav});
        if state.db.set_config(APP_SHELL_KEY, &saved.to_string()).await.is_err() {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "failed to reset app nav");
        }
        let full = json!({"revision": revision, "initialized": true, "updatedAt": updated_at, "nav": nav});
        let _ = nav_sender().send(json!({"type": "nav", "state": full}));
        record_audit(state, headers, json!({
            "action": "app.nav_reset",
            "summary": "Reset the app navigation",
            "resourceType": "app",
            "resourceId": "nav",
        }))
        .await;
        return Json(app_state_payload(&full)).into_response();
    }
    error_json(StatusCode::METHOD_NOT_ALLOWED, "method not allowed")
}

/* ------------------------------------------------------------ capabilities */

async fn capabilities_route(state: &SdkState, headers: &HeaderMap) -> Response {
    let theme_state = read_theme_state(state).await;
    let design = design_manifest(&theme_state);
    let mut runtime: Option<Value> = None;
    if python_reachable(&state.python_base).await {
        if let Ok(client) = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(15))
            .build()
        {
            let req = client.get(format!("{}/sdk/capabilities", state.python_base.trim_end_matches('/')));
            let req = apply_python_headers(req, headers, false);
            if let Ok(resp) = req.send().await {
                if resp.status().is_success() {
                    runtime = resp.json::<Value>().await.ok();
                }
            }
        }
    }
    match runtime {
        None => Json(json!({
            "success": true,
            "sdkVersion": "1.0.0",
            "runtime": "unavailable",
            "widgets": {"canCreate": false, "canDelete": false, "count": 0},
            "pages": {"canCreate": false, "canCompose": false},
            "portfolio": {"available": false, "canAddStock": false, "canCreateFund": false},
            "locks": {"canCreate": false, "canUnlock": false, "resources": ["page", "widget", "portfolio", "design"]},
            "design": design,
        }))
        .into_response(),
        Some(rt) => {
            let mut obj = rt.as_object().cloned().unwrap_or_default();
            obj.insert("design".into(), design);
            obj.insert("runtime".into(), json!("available"));
            Json(Value::Object(obj)).into_response()
        }
    }
}

/* ------------------------------------------------------------ dashboards */

fn dashboard_class(market: &str) -> &'static str {
    match market {
        "FOREX" => "forex",
        "COMMODITIES" => "commodities",
        "CRYPTO" => "crypto",
        _ => "equity",
    }
}

async fn snapshot(
    state: &SdkState,
    id: &str,
    headers: &HeaderMap,
) -> (StatusCode, Value) {
    let path = if id.eq_ignore_ascii_case("active") {
        "/sdk/dashboards/active".to_string()
    } else {
        format!("/sdk/dashboards/{}", encode_component(id))
    };
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(15))
        .build()
    else {
        return (StatusCode::BAD_GATEWAY, json!({"error": "client error"}));
    };
    let req = client.get(format!("{}{}", state.python_base.trim_end_matches('/'), path));
    let req = apply_python_headers(req, headers, false);
    match req.send().await {
        Ok(resp) => {
            let status = resp.status();
            let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            (StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY), data)
        }
        Err(err) => (StatusCode::BAD_GATEWAY, json!({"error": err.to_string()})),
    }
}

async fn put_layout(
    state: &SdkState,
    id: &str,
    layout: &Value,
    revision: i64,
    headers: &HeaderMap,
) -> (StatusCode, Value) {
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(30))
        .build()
    else {
        return (StatusCode::BAD_GATEWAY, json!({"error": "client error"}));
    };
    let mut req = client.put(format!(
        "{}/sdk/dashboards/{}/layout",
        state.python_base.trim_end_matches('/'),
        encode_component(id)
    ));
    req = apply_python_headers(req, headers, false);
    let req = req.json(&json!({"layout": layout, "expectedRevision": revision}));
    match req.send().await {
        Ok(resp) => {
            let status = resp.status();
            let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            (StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY), data)
        }
        Err(err) => (StatusCode::BAD_GATEWAY, json!({"error": err.to_string()})),
    }
}

fn snapshot_id(data: &Value) -> Option<String> {
    data.get("dashboard")
        .and_then(|d| d.get("dashboardId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn snapshot_revision(data: &Value) -> Option<i64> {
    data.get("revision")
        .and_then(Value::as_f64)
        .filter(|v| v.fract() == 0.0 && *v > 0.0)
        .map(|v| v as i64)
}

async fn dashboard_route(
    state: &SdkState,
    segments: &[&str],
    method: &Method,
    headers: &HeaderMap,
    body: &[u8],
) -> Response {
    if segments.len() == 2 && segments[1] == "templates" {
        if *method != Method::GET {
            return error_json(StatusCode::METHOD_NOT_ALLOWED, "method not allowed");
        }
        let templates = catalog()
            .get("dashboardTemplates")
            .cloned()
            .unwrap_or_else(|| json!([]));
        return Json(json!({"success": true, "templates": templates})).into_response();
    }
    if *method != Method::POST {
        return error_json(StatusCode::METHOD_NOT_ALLOWED, "method not allowed");
    }
    if let Err(resp) = guard::mutation_allowed(headers) {
        return resp.into_response();
    }
    if !python_reachable(&state.python_base).await {
        return error_json(
            StatusCode::SERVICE_UNAVAILABLE,
            "The Python agent runtime is not available. Install the runtime: npm run setup:python",
        );
    }
    let requested_id = segments.get(1).map(|s| s.trim().to_string()).unwrap_or_default();
    if requested_id.is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "a dashboard id is required");
    }
    let body = parse_body(body);
    let market = body
        .get("market")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("US")
        .to_string();
    let explicit_revision = body
        .get("expectedRevision")
        .and_then(Value::as_f64)
        .filter(|v| v.fract() == 0.0 && *v > 0.0)
        .map(|v| v as i64);
    let class = dashboard_class(&market);
    let is_reset = segments.get(2).copied() == Some("reset");
    let template_id = body
        .get("templateId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let layout = if is_reset {
        catalog()
            .get("defaultDashboardLayouts")
            .and_then(|d| d.get(class))
            .cloned()
    } else {
        if template_id.is_empty() {
            return error_json(StatusCode::BAD_REQUEST, "templateId is required");
        }
        let known = catalog()
            .get("dashboardTemplates")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().any(|t| t.get("id").and_then(Value::as_str) == Some(template_id.as_str())))
            .unwrap_or(false);
        if !known {
            return error_json(StatusCode::BAD_REQUEST, &format!("unknown dashboard template \"{template_id}\""));
        }
        catalog()
            .get("dashboardLayouts")
            .and_then(|d| d.get(class))
            .and_then(|c| c.get(&template_id))
            .cloned()
            .or_else(|| {
                catalog()
                    .get("dashboardLayouts")
                    .and_then(|d| d.get("equity"))
                    .and_then(|c| c.get(&template_id))
                    .cloned()
            })
    };
    let Some(layout) = layout else {
        return error_json(StatusCode::BAD_REQUEST, "could not build the dashboard layout");
    };
    let (status, current) = snapshot(state, &requested_id, headers).await;
    if status.as_u16() >= 400 {
        return (status, Json(current)).into_response();
    }
    let Some(dashboard_id) = snapshot_id(&current) else {
        return error_json(StatusCode::BAD_GATEWAY, "the dashboard snapshot did not include an id");
    };
    let Some(revision) = explicit_revision.or_else(|| snapshot_revision(&current)) else {
        return error_json(StatusCode::BAD_GATEWAY, "the dashboard snapshot did not include a revision");
    };
    let (mut saved_status, mut saved) =
        put_layout(state, &dashboard_id, &layout, revision, headers).await;
    if saved_status.as_u16() == 409 && explicit_revision.is_none() {
        let (fresh_status, fresh) = snapshot(state, &dashboard_id, headers).await;
        if fresh_status.as_u16() < 400 {
            if let Some(fresh_rev) = snapshot_revision(&fresh) {
                let (s, d) = put_layout(state, &dashboard_id, &layout, fresh_rev, headers).await;
                saved_status = s;
                saved = d;
            }
        }
    }
    if saved_status.as_u16() < 400 {
        let action = if is_reset { "dashboard.reset" } else { "dashboard.apply_template" };
        let summary = if is_reset {
            "Reset the Command Center board".to_string()
        } else {
            format!("Applied the {template_id} template")
        };
        record_audit(state, headers, json!({
            "action": action,
            "summary": summary,
            "resourceType": "dashboard",
            "resourceId": dashboard_id,
            "detail": {
                "templateId": if is_reset { Value::Null } else { json!(template_id) },
                "market": market,
                "revision": snapshot_revision(&saved).unwrap_or(revision),
            },
        }))
        .await;
    }
    (saved_status, Json(saved)).into_response()
}

/* ------------------------------------------------------------ generic proxy */

async fn proxy_python(
    state: &SdkState,
    path: &str,
    query: Option<&str>,
    method: &Method,
    headers: &HeaderMap,
    body: &[u8],
) -> Response {
    if !python_reachable(&state.python_base).await {
        return error_json(
            StatusCode::SERVICE_UNAVAILABLE,
            "The Python agent runtime is not available. Install the runtime: npm run setup:python",
        );
    }
    let target = if path.is_empty() {
        "/sdk".to_string()
    } else {
        format!("/sdk/{path}")
    };
    let url = match query {
        Some(q) if !q.is_empty() => format!("{}{target}?{q}", state.python_base.trim_end_matches('/')),
        _ => format!("{}{target}", state.python_base.trim_end_matches('/')),
    };
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(60))
        .build()
    else {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, "client error");
    };
    let req_method = reqwest::Method::from_bytes(method.as_str().as_bytes()).unwrap_or(reqwest::Method::GET);
    let mut req = client.request(req_method, url);
    req = apply_python_headers(req, headers, true);
    if *method != Method::GET && *method != Method::DELETE {
        req = req.body(body.to_vec());
    }
    match req.send().await {
        Ok(resp) => {
            let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            (status, Json(data)).into_response()
        }
        Err(err) => error_json(StatusCode::BAD_GATEWAY, &err.to_string()),
    }
}

/* ------------------------------------------------------------ entry points */

async fn handle_inner(
    state: SdkState,
    path: &str,
    query: Option<&str>,
    method: Method,
    headers: HeaderMap,
    body: Vec<u8>,
) -> Response {
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    if segments.first() == Some(&"app") {
        return app_route(&state, &segments[1..], &method, &headers, &body).await;
    }
    if segments.first() == Some(&"dashboards")
        && ((segments.len() == 2 && segments[1] == "templates")
            || (segments.len() == 3 && matches!(segments[2], "template" | "reset")))
    {
        return dashboard_route(&state, &segments, &method, &headers, &body).await;
    }
    if segments.as_slice() == ["design"] {
        return design_route(&state, &method, &headers, &body).await;
    }
    if segments.first() == Some(&"theme") {
        return theme_route(&state, &segments[1..], &method, &headers, &body).await;
    }
    if segments.as_slice() == ["capabilities"] && method == Method::GET {
        return capabilities_route(&state, &headers).await;
    }
    if method != Method::GET {
        if let Err(resp) = guard::mutation_allowed(&headers) {
            return resp.into_response();
        }
    }
    proxy_python(&state, &segments.join("/"), query, &method, &headers, &body).await
}

async fn handle_sdk(
    State(state): State<SdkState>,
    OriginalUri(uri): OriginalUri,
    Path(path): Path<String>,
    method: Method,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    handle_inner(state, &path, uri.query(), method, headers, body.to_vec()).await
}

async fn handle_sdk_root(
    State(state): State<SdkState>,
    OriginalUri(uri): OriginalUri,
    method: Method,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    handle_inner(state, "", uri.query(), method, headers, body.to_vec()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-sdk-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            crate::journal_trades::new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        (db, path)
    }

    async fn start(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn theme_design_and_presets_round_trip() {
        let (db, path) = setup_db().await;
        let base = start(build_sdk_router(db.clone(), "http://127.0.0.1:1")).await;
        let client = crate::safe_http::shared_client();
        let body: Value = client
            .get(format!("{base}/api/sdk/theme"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["success"], true);
        assert_eq!(body["initialized"], false);
        assert!(body["presets"].as_array().unwrap().iter().any(|p| p["id"] == "midnight"));

        // Create from a spec (brand color + scheme).
        let resp = client
            .post(format!("{base}/api/sdk/theme"))
            .header("origin", base.clone())
            .json(&json!({"spec": {"brand": "#ff2bd6", "scheme": "dark"}}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["theme"]["colors"]["primary"], "#ff2bd6");
        assert_eq!(body["spec"]["brand"], "#ff2bd6");

        // Invalid spec -> 400 with issues.
        let resp = client
            .post(format!("{base}/api/sdk/theme"))
            .header("origin", base.clone())
            .json(&json!({"spec": {"brand": "nope"}}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body: Value = resp.json().await.unwrap();
        assert!(body["issues"][0].as_str().unwrap().contains("brand"));

        // Apply a shipped preset by label.
        let resp = client
            .post(format!("{base}/api/sdk/theme/presets/apply"))
            .header("origin", base.clone())
            .json(&json!({"preset": "Midnight"}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["preset"]["id"], "midnight");
        assert_eq!(body["theme"]["scheme"], "dark");

        // Refuse deleting a shipped preset.
        let resp = client
            .delete(format!("{base}/api/sdk/theme/presets/midnight"))
            .header("origin", base.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Design GET returns saved theme + manifest.
        let body: Value = client
            .get(format!("{base}/api/sdk/design"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["success"], true);
        assert_eq!(body["initialized"], true);
        assert_eq!(body["design"]["hasSavedTheme"], true);

        // Save + list + delete a custom preset.
        let resp = client
            .post(format!("{base}/api/sdk/theme/presets"))
            .header("origin", base.clone())
            .json(&json!({"name": "My Preset", "spec": {"brand": "#112233"}}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value = client
            .get(format!("{base}/api/sdk/theme/presets"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(body["presets"].as_array().unwrap().iter().any(|p| p["name"] == "My Preset"));

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn app_shell_state_nav_patch_and_navigation() {
        let (db, path) = setup_db().await;
        let base = start(build_sdk_router(db.clone(), "http://127.0.0.1:1")).await;
        let client = crate::safe_http::shared_client();
        let body: Value = client
            .get(format!("{base}/api/sdk/app"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["revision"], 0);
        assert!(body["sections"].as_array().unwrap().iter().any(|s| s["id"] == "dashboard"));
        assert!(body["modes"].as_array().unwrap().iter().any(|m| m == "agentic"));

        let resp = client
            .put(format!("{base}/api/sdk/app"))
            .header("origin", base.clone())
            .json(&json!({"nav": {"mode": "agentic", "sections": [{"id": "chat", "enabled": false}]}}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["revision"], 1);
        assert_eq!(body["nav"]["sections"][0]["id"], "chat");
        assert_eq!(body["nav"]["sections"][0]["enabled"], false);
        assert_eq!(body["nav"]["sections"].as_array().unwrap().len(), body["sections"].as_array().unwrap().len());

        let resp = client
            .put(format!("{base}/api/sdk/app"))
            .header("origin", base.clone())
            .json(&json!({"mode": "everything"}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        let resp = client
            .post(format!("{base}/api/sdk/app/navigate"))
            .header("origin", base.clone())
            .json(&json!({"target": {"tab": "dashboard", "dashboardId": "main"}}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["target"]["tab"], "dashboard");

        let resp = client
            .post(format!("{base}/api/sdk/app/navigate"))
            .header("origin", base)
            .json(&json!({"target": {"tab": "not-a-tab"}}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn dashboard_templates_list_and_unknown_template_rejected() {
        let (db, path) = setup_db().await;
        // Lightweight mock Python runtime answering reachability + snapshot.
        let py = Router::new()
            .route("/health/live", axum::routing::get(|| async { Json(json!({"ok": true})) }))
            .route(
                "/sdk/dashboards/main",
                axum::routing::get(|| async { Json(json!({"dashboard": {"dashboardId": "main"}, "revision": 7})) }),
            );
        let py_base = start(py).await;
        let base = start(build_sdk_router(db.clone(), py_base)).await;
        let client = crate::safe_http::shared_client();
        let body: Value = client
            .get(format!("{base}/api/sdk/dashboards/templates"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(body["templates"].as_array().unwrap().iter().any(|t| t["id"] == "rates-desk"));

        let resp = client
            .post(format!("{base}/api/sdk/dashboards/main/template"))
            .header("origin", base.clone())
            .json(&json!({"templateId": "not-real"}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        let resp = client
            .post(format!("{base}/api/sdk/dashboards/main/template"))
            .header("origin", base)
            .json(&json!({"templateId": "rates-desk", "market": "US"}))
            .send()
            .await
            .unwrap();
        // Mock runtime has no layout route -> 404/405 from it, but the request was not rejected client-side.
        assert_ne!(resp.status(), StatusCode::BAD_REQUEST);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
