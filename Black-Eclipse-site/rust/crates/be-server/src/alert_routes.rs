//! Native alert watch CRUD + dispatch routes:
//! - `GET/POST /api/alerts`
//! - `GET/PUT/DELETE/POST /api/alerts/{id}`
//! - `POST /api/news/alert`
//!
//! Mirrors `src/app/api/alerts/route.ts`, `src/app/api/alerts/[id]/route.ts`
//! and `src/app/api/news/alert/route.ts`.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, Sqlite, SqlitePool};

use crate::alert_engine::{
    dispatch_alert, running_watch_count, start_watch, stop_watch, ConditionDetail,
};
use crate::guard;
use crate::journal_trades::{iso_from_ms, new_id, now_ms, parse_ms};

const ALERT_COLUMNS: &str = "id, name, symbols, market, universe, conditions, logic, timeframe, \
    dataSource, mode, intervalSec, cooldownMin, actions, active, status, statusMsg, \
    lastEvalAt, lastFiredAt, createdAt, updatedAt";

#[derive(Clone)]
struct AlertRoutesState {
    db: JddsDb,
}

pub fn build_alert_routes_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/alerts", get(list_alerts).post(create_alert))
        .route(
            "/api/alerts/{id}",
            get(get_alert)
                .put(update_alert)
                .delete(delete_alert)
                .post(alert_action),
        )
        .route("/api/news/alert", post(post_news_alert))
        .with_state(AlertRoutesState { db })
}

/* ------------------------------------------------------------ helpers */

fn opt_iso(raw: Option<String>) -> Value {
    match raw {
        Some(s) if !s.trim().is_empty() => {
            let trimmed = s.trim();
            if let Some(ms) = parse_ms(trimmed) {
                json!(iso_from_ms(ms))
            } else if let Some(stem) = trimmed.strip_suffix("+00:00") {
                json!(format!("{stem}Z"))
            } else {
                json!(trimmed)
            }
        }
        _ => Value::Null,
    }
}

fn parse_json_col(raw: Option<String>, fallback: Value) -> Value {
    raw.and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .unwrap_or(fallback)
}

fn js_truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|v| v != 0.0 && !v.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                i.to_string()
            } else if let Some(u) = n.as_u64() {
                u.to_string()
            } else {
                n.as_f64()
                    .map(format_js_num)
                    .unwrap_or_else(|| "NaN".to_string())
            }
        }
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(arr)) => arr
            .iter()
            .map(|v| match v {
                Value::Null => String::new(),
                other => js_string(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

fn format_js_num(v: f64) -> String {
    if v.is_nan() {
        return "NaN".into();
    }
    if v == 0.0 {
        return "0".into();
    }
    if v.fract() == 0.0 && v.abs() < 1e21 {
        return format!("{v:.0}");
    }
    format!("{v}")
}

/// JS `Number(value)` coercion for the subset of JSON values used by routes.
fn js_number(value: Option<&Value>) -> f64 {
    match value {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                0.0
            } else {
                t.parse::<f64>().unwrap_or(f64::NAN)
            }
        }
        Some(Value::Array(arr)) => {
            if arr.is_empty() {
                0.0
            } else if arr.len() == 1 {
                js_number(arr.first())
            } else {
                f64::NAN
            }
        }
        Some(Value::Object(_)) => f64::NAN,
    }
}

fn truthy_string(value: Option<&Value>, fallback: &str) -> String {
    if js_truthy(value) {
        js_string(value)
    } else {
        fallback.to_string()
    }
}

fn row_to_alert(row: &sqlx::sqlite::SqliteRow) -> Value {
    let symbols: String = row.try_get("symbols").unwrap_or_else(|_| "[]".into());
    let conditions: String = row.try_get("conditions").unwrap_or_else(|_| "[]".into());
    let actions: String = row.try_get("actions").unwrap_or_else(|_| "{}".into());
    let active = row.try_get::<i64, _>("active").unwrap_or(0) != 0;
    json!({
        "id": row.try_get::<String, _>("id").unwrap_or_default(),
        "name": row.try_get::<String, _>("name").unwrap_or_default(),
        "symbols": parse_json_col(Some(symbols), json!([])),
        "market": row.try_get::<String, _>("market").unwrap_or_else(|_| "US".into()),
        "universe": row.try_get::<String, _>("universe").unwrap_or_else(|_| "CUSTOM".into()),
        "conditions": parse_json_col(Some(conditions), json!([])),
        "logic": row.try_get::<String, _>("logic").unwrap_or_else(|_| "AND".into()),
        "timeframe": row.try_get::<String, _>("timeframe").unwrap_or_else(|_| "1d".into()),
        "dataSource": row.try_get::<String, _>("dataSource").unwrap_or_else(|_| "Auto".into()),
        "mode": row.try_get::<String, _>("mode").unwrap_or_else(|_| "poll".into()),
        "intervalSec": row.try_get::<i64, _>("intervalSec").unwrap_or(60),
        "cooldownMin": row.try_get::<i64, _>("cooldownMin").unwrap_or(15),
        "actions": parse_json_col(Some(actions), json!({})),
        "active": active,
        "status": row.try_get::<String, _>("status").unwrap_or_else(|_| "idle".into()),
        "statusMsg": row.try_get::<Option<String>, _>("statusMsg").ok().flatten(),
        "lastEvalAt": opt_iso(row.try_get::<Option<String>, _>("lastEvalAt").ok().flatten()),
        "lastFiredAt": opt_iso(row.try_get::<Option<String>, _>("lastFiredAt").ok().flatten()),
        "createdAt": opt_iso(row.try_get::<Option<String>, _>("createdAt").ok().flatten()),
        "updatedAt": opt_iso(row.try_get::<Option<String>, _>("updatedAt").ok().flatten()),
    })
}

async fn fetch_alert_row(
    pool: &SqlitePool,
    id: &str,
) -> Result<Option<sqlx::sqlite::SqliteRow>, sqlx::Error> {
    let sql = format!("SELECT {ALERT_COLUMNS} FROM PriceAlert WHERE id = ?1 LIMIT 1");
    sqlx::query(&sql).bind(id).fetch_optional(pool).await
}

async fn fetch_alert_json(pool: &SqlitePool, id: &str) -> Result<Option<Value>, sqlx::Error> {
    Ok(fetch_alert_row(pool, id).await?.as_ref().map(row_to_alert))
}

/* ------------------------------------------------------------ /api/alerts */

async fn list_alerts(State(state): State<AlertRoutesState>) -> Response {
    let sql = format!("SELECT {ALERT_COLUMNS} FROM PriceAlert ORDER BY createdAt DESC");
    match sqlx::query(&sql).fetch_all(state.db.pool()).await {
        Ok(rows) => {
            let alerts: Vec<Value> = rows.iter().map(row_to_alert).collect();
            Json(json!({ "alerts": alerts, "running": running_watch_count() })).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "failed to load alerts" })),
        )
            .into_response(),
    }
}

async fn create_alert(
    State(state): State<AlertRoutesState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let parsed: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "failed to create alert" })),
            )
                .into_response()
        }
    };
    let Some(body) = parsed.as_object() else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "name, symbols[], conditions[] required" })),
        )
            .into_response();
    };
    let name_ok = js_truthy(body.get("name"));
    let symbols_ok = body
        .get("symbols")
        .and_then(Value::as_array)
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    let conditions_ok = body.get("conditions").map(Value::is_array).unwrap_or(false);
    if !name_ok || !symbols_ok || !conditions_ok {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "name, symbols[], conditions[] required" })),
        )
            .into_response();
    }
    let name = js_string(body.get("name"));
    let symbols = body.get("symbols").cloned().unwrap_or_else(|| json!([]));
    let conditions = body.get("conditions").cloned().unwrap_or_else(|| json!([]));
    let market = truthy_string(body.get("market"), "US");
    let universe = truthy_string(body.get("universe"), "CUSTOM");
    let logic = if body.get("logic").and_then(Value::as_str) == Some("OR") {
        "OR"
    } else {
        "AND"
    };
    let timeframe = truthy_string(body.get("timeframe"), "1d");
    let data_source = truthy_string(body.get("dataSource"), "Auto");
    let interval_raw = js_number(body.get("intervalSec"));
    let interval_v = if !interval_raw.is_finite() || interval_raw == 0.0 {
        60.0
    } else {
        interval_raw
    };
    let interval_sec = interval_v.max(30.0) as i64;
    let cooldown_raw = js_number(body.get("cooldownMin"));
    let cooldown_v = if !cooldown_raw.is_finite() || cooldown_raw == 0.0 {
        15.0
    } else {
        cooldown_raw
    };
    let cooldown_min = cooldown_v.max(0.0) as i64;
    let actions = if js_truthy(body.get("actions")) {
        body.get("actions").cloned().unwrap_or_else(|| json!({}))
    } else {
        json!({})
    };
    let active = !matches!(body.get("active"), Some(Value::Bool(false)));
    let id = new_id("pa");
    let now = iso_from_ms(now_ms());
    let pool = state.db.pool();
    let inserted = sqlx::query(
        "INSERT INTO PriceAlert (id, name, symbols, market, universe, conditions, logic, timeframe, \
         dataSource, mode, intervalSec, cooldownMin, actions, active, status, createdAt, updatedAt) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'poll', ?10, ?11, ?12, ?13, 'idle', ?14, ?14)",
    )
    .bind(&id)
    .bind(&name)
    .bind(symbols.to_string())
    .bind(&market)
    .bind(&universe)
    .bind(conditions.to_string())
    .bind(logic)
    .bind(&timeframe)
    .bind(&data_source)
    .bind(interval_sec)
    .bind(cooldown_min)
    .bind(actions.to_string())
    .bind(if active { 1_i64 } else { 0_i64 })
    .bind(&now)
    .execute(pool)
    .await;
    if inserted.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "failed to create alert" })),
        )
            .into_response();
    }
    let alert = match fetch_alert_json(pool, &id).await {
        Ok(Some(a)) => a,
        _ => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "failed to create alert" })),
            )
                .into_response()
        }
    };
    if active {
        start_watch(state.db.clone(), &id);
    }
    (StatusCode::CREATED, Json(json!({ "alert": alert }))).into_response()
}

/* ------------------------------------------------------------ /api/alerts/{id} */

async fn get_alert(State(state): State<AlertRoutesState>, Path(id): Path<String>) -> Response {
    let pool = state.db.pool();
    let alert_row = match fetch_alert_row(pool, &id).await {
        Ok(row) => row,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "failed" })),
            )
                .into_response()
        }
    };
    let Some(row) = alert_row else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "not found" }))).into_response();
    };
    let events_rows = sqlx::query(
        "SELECT id, alertId, symbol, detail, firedAt FROM PriceAlertEvent \
         WHERE alertId = ?1 ORDER BY firedAt DESC LIMIT 50",
    )
    .bind(&id)
    .fetch_all(pool)
    .await;
    let events: Vec<Value> = match events_rows {
        Ok(rows) => rows
            .iter()
            .map(|r| {
                json!({
                    "id": r.try_get::<String, _>("id").unwrap_or_default(),
                    "alertId": r.try_get::<String, _>("alertId").unwrap_or_default(),
                    "symbol": r.try_get::<String, _>("symbol").unwrap_or_default(),
                    "detail": r.try_get::<String, _>("detail").unwrap_or_default(),
                    "firedAt": opt_iso(r.try_get::<Option<String>, _>("firedAt").ok().flatten()),
                })
            })
            .collect(),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "failed" })),
            )
                .into_response()
        }
    };
    Json(json!({ "alert": row_to_alert(&row), "events": events })).into_response()
}

async fn update_alert(
    State(state): State<AlertRoutesState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let parsed: Value = match serde_json::from_slice(&bytes) {
        Ok(Value::Null) | Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "failed to update" })),
            )
                .into_response()
        }
        Ok(v) => v,
    };
    let body = parsed.as_object().cloned().unwrap_or_default();
    let mut qb = sqlx::QueryBuilder::<Sqlite>::new("UPDATE PriceAlert SET ");
    let mut first = false;
    qb.push("updatedAt = ");
    qb.push_bind(iso_from_ms(now_ms()));
    let mut add = |qb: &mut sqlx::QueryBuilder<'_, Sqlite>, col: &str| {
        if !first {
            qb.push(", ");
        }
        first = false;
        qb.push(col);
        qb.push(" = ");
    };
    if let Some(v) = body.get("name") {
        add(&mut qb, "name");
        qb.push_bind(js_string(Some(v)));
    }
    if let Some(v) = body.get("symbols") {
        add(&mut qb, "symbols");
        qb.push_bind(v.to_string());
    }
    if let Some(v) = body.get("market") {
        add(&mut qb, "market");
        qb.push_bind(js_string(Some(v)));
    }
    if let Some(v) = body.get("conditions") {
        add(&mut qb, "conditions");
        qb.push_bind(v.to_string());
    }
    if let Some(v) = body.get("logic") {
        add(&mut qb, "logic");
        qb.push_bind(if v.as_str() == Some("OR") { "OR" } else { "AND" });
    }
    if let Some(v) = body.get("timeframe") {
        add(&mut qb, "timeframe");
        qb.push_bind(js_string(Some(v)));
    }
    if let Some(v) = body.get("dataSource") {
        add(&mut qb, "dataSource");
        qb.push_bind(js_string(Some(v)));
    }
    if let Some(v) = body.get("intervalSec") {
        let raw = js_number(Some(v));
        let val = if !raw.is_finite() || raw == 0.0 { 60.0 } else { raw };
        add(&mut qb, "intervalSec");
        qb.push_bind(val.max(30.0) as i64);
    }
    if let Some(v) = body.get("cooldownMin") {
        let raw = js_number(Some(v));
        let val = if !raw.is_finite() || raw == 0.0 { 15.0 } else { raw };
        add(&mut qb, "cooldownMin");
        qb.push_bind(val.max(0.0) as i64);
    }
    if let Some(v) = body.get("actions") {
        add(&mut qb, "actions");
        qb.push_bind(v.to_string());
    }
    if let Some(v) = body.get("active") {
        add(&mut qb, "active");
        qb.push_bind(if js_truthy(Some(v)) { 1_i64 } else { 0_i64 });
    }
    qb.push(" WHERE id = ");
    qb.push_bind(id.clone());
    let result = qb.build().execute(state.db.pool()).await;
    match result {
        Ok(done) if done.rows_affected() > 0 => {}
        _ => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "failed to update" })),
            )
                .into_response()
        }
    }
    let active = sqlx::query_scalar::<_, i64>("SELECT active FROM PriceAlert WHERE id = ?1")
        .bind(&id)
        .fetch_optional(state.db.pool())
        .await
        .ok()
        .flatten()
        .unwrap_or(0);
    if active != 0 {
        stop_watch(&id);
        start_watch(state.db.clone(), &id);
    } else {
        stop_watch(&id);
    }
    Json(json!({ "ok": true })).into_response()
}

async fn delete_alert(
    State(state): State<AlertRoutesState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    stop_watch(&id);
    match sqlx::query("DELETE FROM PriceAlert WHERE id = ?1")
        .bind(&id)
        .execute(state.db.pool())
        .await
    {
        Ok(done) if done.rows_affected() > 0 => Json(json!({ "ok": true })).into_response(),
        _ => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "failed to delete" })),
        )
            .into_response(),
    }
}

async fn alert_action(
    State(state): State<AlertRoutesState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body: Map<String, Value> = serde_json::from_slice::<Value>(&bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    if body.get("action").and_then(Value::as_str) != Some("test") {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "unknown action" }))).into_response();
    }
    let pool = state.db.pool();
    let row = match sqlx::query("SELECT name FROM PriceAlert WHERE id = ?1 LIMIT 1")
        .bind(&id)
        .fetch_optional(pool)
        .await
    {
        Ok(Some(row)) => row,
        Ok(None) => {
            return (StatusCode::NOT_FOUND, Json(json!({ "error": "not found" }))).into_response()
        }
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "test dispatch failed" })),
            )
                .into_response()
        }
    };
    let name: String = row.try_get("name").unwrap_or_default();
    let details = vec![ConditionDetail {
        indicator: "TEST".into(),
        op: "manual".into(),
        target_value: None,
        ok: true,
        error: None,
    }];
    let result = dispatch_alert(
        pool,
        &id,
        &name,
        &["TEST".to_string()],
        &details,
        true,
    )
    .await;
    let _ = sqlx::query("UPDATE PriceAlert SET lastFiredAt = ?1 WHERE id = ?2")
        .bind(iso_from_ms(now_ms()))
        .bind(&id)
        .execute(pool)
        .await;
    Json(result).into_response()
}

/* ------------------------------------------------------------ /api/news/alert */

async fn post_news_alert(
    State(state): State<AlertRoutesState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let parsed: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "failed to create alert" })),
            )
                .into_response()
        }
    };
    let body = parsed.as_object().cloned().unwrap_or_default();
    let ticker_raw = body.get("ticker").cloned().unwrap_or(Value::Null);
    let ticker = if js_truthy(Some(&ticker_raw)) {
        js_string(Some(&ticker_raw))
    } else {
        String::new()
    }
    .trim()
    .to_uppercase();
    let direction = if body.get("direction").and_then(Value::as_str) == Some("down") {
        "down"
    } else {
        "up"
    };
    let move_raw = js_number(body.get("movePct"));
    let move_base = if !move_raw.is_finite() || move_raw == 0.0 {
        2.0
    } else {
        move_raw
    };
    let move_pct = move_base.clamp(0.5, 50.0);
    if ticker.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "ticker required" }))).into_response();
    }
    let pool = state.db.pool();
    let asset_market: Option<String> = match sqlx::query_scalar::<_, String>(
        "SELECT marketId FROM Asset WHERE symbol = ?1 AND isActive = 1 LIMIT 1",
    )
    .bind(&ticker)
    .fetch_optional(pool)
    .await
    {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "failed to create alert" })),
            )
                .into_response()
        }
    };
    let market = asset_market.unwrap_or_else(|| "US".to_string());
    let name = format!(
        "{} {} \u{2265} {}% (from news)",
        ticker,
        if direction == "up" { "rally" } else { "drop" },
        format_js_num(move_pct)
    );
    let conditions = json!([{
        "indicator": "CHANGE_PCT",
        "operator": if direction == "up" { ">" } else { "<" },
        "compareMode": "value",
        "value": if direction == "up" { move_pct } else { -move_pct },
    }]);
    let id = new_id("pa");
    let now = iso_from_ms(now_ms());
    let inserted = sqlx::query(
        "INSERT INTO PriceAlert (id, name, symbols, market, universe, conditions, logic, timeframe, \
         dataSource, mode, intervalSec, cooldownMin, actions, active, status, createdAt, updatedAt) \
         VALUES (?1, ?2, ?3, ?4, 'CUSTOM', ?5, 'AND', '1d', 'Auto', 'poll', 60, 15, '{\"toast\":true}', 1, 'idle', ?6, ?6)",
    )
    .bind(&id)
    .bind(&name)
    .bind(json!([ticker]).to_string())
    .bind(&market)
    .bind(conditions.to_string())
    .bind(&now)
    .execute(pool)
    .await;
    if inserted.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "failed to create alert" })),
        )
            .into_response();
    }
    start_watch(state.db.clone(), &id);
    (
        StatusCode::CREATED,
        Json(json!({ "success": true, "alert": { "id": id, "name": name } })),
    )
        .into_response()
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-alert-routes-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)",
            "CREATE TABLE PriceAlert (id TEXT PRIMARY KEY, name TEXT NOT NULL, symbols TEXT DEFAULT '[]', market TEXT DEFAULT 'US', universe TEXT DEFAULT 'CUSTOM', conditions TEXT DEFAULT '[]', logic TEXT DEFAULT 'AND', timeframe TEXT DEFAULT '1d', dataSource TEXT DEFAULT 'Auto', mode TEXT DEFAULT 'poll', intervalSec INTEGER DEFAULT 60, cooldownMin INTEGER DEFAULT 15, actions TEXT DEFAULT '{}', active INTEGER DEFAULT 1, status TEXT DEFAULT 'idle', statusMsg TEXT, lastEvalAt TEXT, lastFiredAt TEXT, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE PriceAlertEvent (id TEXT PRIMARY KEY, alertId TEXT NOT NULL, symbol TEXT NOT NULL, detail TEXT NOT NULL, firedAt TEXT NOT NULL)",
            "CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, marketId TEXT, isActive INTEGER DEFAULT 1)",
            "CREATE TABLE Candles (symbol TEXT, timeframe TEXT, ts TEXT, o REAL, h REAL, l REAL, c REAL, v REAL, PRIMARY KEY(symbol,timeframe,ts))",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    async fn body_json(resp: Response) -> Value {
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn alert_crud_test_dispatch_and_news_alert() {
        std::env::set_var("BE_HEADLESS_SELFTEST", "1");
        let (db, path) = setup_db().await;
        let state = AlertRoutesState { db: db.clone() };
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3100"));

        // List empty.
        let resp = list_alerts(State(state.clone())).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let body = body_json(resp).await;
        assert_eq!(body["alerts"].as_array().unwrap().len(), 0);
        assert_eq!(body["running"], 0);

        // Invalid create -> 400.
        let resp = create_alert(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"name": "x", "symbols": []}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Create inactive watch.
        let create_body = json!({
            "name": "AAPL breakout",
            "symbols": ["AAPL"],
            "conditions": [{"indicator": "CLOSE", "operator": ">", "compareMode": "value", "value": 200}],
            "logic": "AND",
            "intervalSec": 10,
            "cooldownMin": 0,
            "actions": {"toast": true},
            "active": false
        });
        let resp = create_alert(
            State(state.clone()),
            headers.clone(),
            Bytes::from(create_body.to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::CREATED);
        let created = body_json(resp).await;
        let alert = &created["alert"];
        let id = alert["id"].as_str().unwrap().to_string();
        assert_eq!(alert["name"], "AAPL breakout");
        assert_eq!(alert["symbols"], json!(["AAPL"]));
        assert_eq!(
            alert["conditions"],
            json!([{"indicator":"CLOSE","operator":">","compareMode":"value","value":200}])
        );
        assert_eq!(alert["actions"], json!({"toast": true}));
        assert_eq!(alert["intervalSec"], 30);
        assert_eq!(alert["cooldownMin"], 15);
        assert_eq!(alert["active"], false);
        assert_eq!(alert["status"], "idle");

        // List now contains it.
        let resp = list_alerts(State(state.clone())).await;
        let body = body_json(resp).await;
        assert_eq!(body["alerts"].as_array().unwrap().len(), 1);
        assert_eq!(body["alerts"][0]["id"], id);

        // Unknown id GET -> 404.
        let resp = get_alert(State(state.clone()), Path("nope".into())).await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        // GET alert -> alert + empty events.
        let resp = get_alert(State(state.clone()), Path(id.clone())).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let body = body_json(resp).await;
        assert_eq!(body["alert"]["id"], id);
        assert_eq!(body["events"].as_array().unwrap().len(), 0);

        // Update name + actions; active stays false.
        let resp = update_alert(
            State(state.clone()),
            Path(id.clone()),
            headers.clone(),
            Bytes::from(json!({"name": "Renamed", "actions": {"toast": false}}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(body_json(resp).await["ok"], true);
        let resp = get_alert(State(state.clone()), Path(id.clone())).await;
        let body = body_json(resp).await;
        assert_eq!(body["alert"]["name"], "Renamed");
        assert_eq!(body["alert"]["actions"], json!({"toast": false}));

        // Unknown action -> 400; test dispatch records event and returns
        // delivered/failed arrays (no channels configured).
        let resp = alert_action(
            State(state.clone()),
            Path(id.clone()),
            headers.clone(),
            Bytes::from(json!({"action": "nope"}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let resp = alert_action(
            State(state.clone()),
            Path(id.clone()),
            headers.clone(),
            Bytes::from(json!({"action": "test"}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let body = body_json(resp).await;
        assert_eq!(body["delivered"], json!([]));
        assert_eq!(body["failed"], json!([]));
        let resp = get_alert(State(state.clone()), Path(id.clone())).await;
        let body = body_json(resp).await;
        assert_eq!(body["events"].as_array().unwrap().len(), 1);
        let detail = body["events"][0]["detail"].as_str().unwrap();
        assert!(detail.starts_with("TEST \u{2014} Renamed: TEST \u{2014} TEST manual"));
        assert_eq!(body["events"][0]["symbol"], "TEST");

        // Delete -> ok; second delete -> 500 (Prisma throws on missing).
        let resp = delete_alert(State(state.clone()), Path(id.clone()), headers.clone()).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let resp = delete_alert(State(state.clone()), Path(id.clone()), headers.clone()).await;
        assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);

        // News alert validation + create.
        let resp = post_news_alert(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"ticker": ""}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        sqlx::query("INSERT INTO Asset (id, symbol, marketId, isActive) VALUES ('a1','AAPL','US',1)")
            .execute(db.pool())
            .await
            .unwrap();
        let resp = post_news_alert(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"ticker": " aapl ", "direction": "down", "movePct": 3.5}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::CREATED);
        let body = body_json(resp).await;
        assert_eq!(body["success"], true);
        let name = body["alert"]["name"].as_str().unwrap().to_string();
        assert_eq!(name, "AAPL drop \u{2265} 3.5% (from news)");
        let row = sqlx::query("SELECT symbols, conditions, actions, market, universe, logic FROM PriceAlert WHERE id = ?1")
            .bind(body["alert"]["id"].as_str().unwrap())
            .fetch_one(db.pool())
            .await
            .unwrap();
        use sqlx::Row;
        assert_eq!(row.try_get::<String, _>("symbols").unwrap(), "[\"AAPL\"]");
        let conditions: Value =
            serde_json::from_str(&row.try_get::<String, _>("conditions").unwrap()).unwrap();
        assert_eq!(
            conditions,
            json!([{"indicator":"CHANGE_PCT","operator":"<","compareMode":"value","value":-3.5}])
        );
        assert_eq!(row.try_get::<String, _>("actions").unwrap(), "{\"toast\":true}");
        assert_eq!(row.try_get::<String, _>("market").unwrap(), "US");
        assert_eq!(row.try_get::<String, _>("universe").unwrap(), "CUSTOM");
        assert_eq!(row.try_get::<String, _>("logic").unwrap(), "AND");

        // Cross-origin blocked.
        let mut bad = headers.clone();
        bad.insert("origin", HeaderValue::from_static("https://evil.example"));
        let resp = create_alert(
            State(state.clone()),
            bad,
            Bytes::from(create_body.to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        std::env::remove_var("BE_HEADLESS_SELFTEST");
        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
