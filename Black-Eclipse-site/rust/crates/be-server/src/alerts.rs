//! Native alert history/live/channels routes.
//!
//! - `GET /api/alerts/history` — unified AppNotification + legacy
//!   PriceAlertEvent archive with q/kind/tab/range/limit/offset.
//! - `GET /api/alerts/live` — watch status, recent events and in-app notices.
//! - `GET/POST /api/alerts/channels` — masked notification channel config and
//!   honest per-channel configured status (SystemConfig `alert_channels`).
//!
//! The poll monitor and CRUD routes stay on fallback until the monitor runtime
//! itself is ported.

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::journal::iso_z;

const ALERT_CHANNELS_KEY: &str = "alert_channels";
const CHANNEL_IDS: [&str; 5] = ["telegram", "discord", "ntfy", "email", "webhook"];

#[derive(Clone)]
struct AlertsState {
    db: JddsDb,
}

pub fn build_alerts_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/alerts/history", get(alerts_history))
        .route("/api/alerts/live", get(alerts_live))
        .route(
            "/api/alerts/channels",
            get(get_channels).post(save_channels),
        )
        .with_state(AlertsState { db })
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| match v {
            Value::Object(map) => Some(map),
            _ => None,
        })
        .unwrap_or_default()
}

fn ms_to_iso_z(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn opt_iso_z(raw: Option<String>) -> Value {
    match raw {
        Some(s) if !s.is_empty() => json!(iso_z(&s)),
        _ => Value::Null,
    }
}

/* ---------------------------------------------------------------- history */

async fn alerts_history(
    State(state): State<AlertsState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let q = params
        .get("q")
        .map(|s| s.trim().chars().take(200).collect::<String>())
        .unwrap_or_default();
    let kind_param = params
        .get("kind")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let kind = if matches!(kind_param.as_str(), "alert" | "task" | "approval" | "agent" | "bot") {
        kind_param
    } else {
        String::new()
    };
    let tab = params
        .get("tab")
        .map(|s| s.trim().chars().take(40).collect::<String>())
        .unwrap_or_default();
    let range = params
        .get("range")
        .cloned()
        .unwrap_or_else(|| "30d".into());
    let limit = params
        .get("limit")
        .and_then(|s| s.trim().parse::<f64>().ok())
        .map(|n| (n as i64).clamp(1, 200))
        .unwrap_or(100);
    let offset = params
        .get("offset")
        .and_then(|s| s.trim().parse::<f64>().ok())
        .map(|n| (n as i64).max(0))
        .unwrap_or(0);
    let take = (limit + offset).min(2000);
    let since_hours: Option<i64> = match range.as_str() {
        "24h" => Some(24),
        "7d" => Some(168),
        "30d" => Some(720),
        _ => None,
    };
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let since_ms = since_hours.map(|h| now_ms - h * 3_600_000);
    let since_iso = since_ms.map(ms_to_iso_z).unwrap_or_default();

    let pool = state.db.pool();
    let want_price = (kind.is_empty() || kind == "alert") && (tab.is_empty() || tab == "alerts");

    let mut app_sql = String::from(
        "SELECT id, tab, kind, title, body, at, read FROM AppNotification WHERE 1=1",
    );
    if !kind.is_empty() {
        app_sql.push_str(" AND kind = ?");
    }
    if !tab.is_empty() {
        app_sql.push_str(" AND tab = ?");
    }
    if since_ms.is_some() {
        app_sql.push_str(" AND at >= ?");
    }
    if !q.is_empty() {
        app_sql.push_str(" AND (title LIKE ? OR body LIKE ?)");
    }
    app_sql.push_str(" ORDER BY at DESC LIMIT ?");

    let mut q_cur = sqlx::query(&app_sql);
    if !kind.is_empty() {
        q_cur = q_cur.bind(&kind);
    }
    if !tab.is_empty() {
        q_cur = q_cur.bind(&tab);
    }
    if since_ms.is_some() {
        q_cur = q_cur.bind(&since_iso);
    }
    if !q.is_empty() {
        let like = format!("%{q}%");
        q_cur = q_cur.bind(like.clone()).bind(like);
    }
    let app_rows = match q_cur.bind(take).fetch_all(pool).await {
        Ok(rows) => rows,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({"alerts": [], "total": 0, "error": "Could not read alert history."})),
            )
                .into_response()
        }
    };

    let mut seen = std::collections::HashSet::new();
    let mut rows: Vec<Value> = Vec::new();
    for row in &app_rows {
        let id: String = row.get("id");
        seen.insert(id.clone());
        rows.push(json!({
            "id": id,
            "tab": row.get::<String, _>("tab"),
            "kind": row.get::<String, _>("kind"),
            "title": row.get::<String, _>("title"),
            "body": row.get::<String, _>("body"),
            "at": iso_z(&row.get::<String, _>("at")),
            "read": row.get::<i64, _>("read") != 0,
            "legacy": false,
        }));
    }

    if want_price {
        let mut price_sql =
            String::from("SELECT id, symbol, detail, firedAt FROM PriceAlertEvent WHERE 1=1");
        if since_ms.is_some() {
            price_sql.push_str(" AND firedAt >= ?");
        }
        if !q.is_empty() {
            price_sql.push_str(" AND (detail LIKE ? OR symbol LIKE ?)");
        }
        price_sql.push_str(" ORDER BY firedAt DESC LIMIT ?");
        let mut q_cur = sqlx::query(&price_sql);
        if since_ms.is_some() {
            q_cur = q_cur.bind(&since_iso);
        }
        if !q.is_empty() {
            let like = format!("%{q}%");
            q_cur = q_cur.bind(like.clone()).bind(like);
        }
        if let Ok(events) = q_cur.bind(take).fetch_all(pool).await {
            for row in &events {
                let id: String = row.get("id");
                if !seen.insert(id.clone()) {
                    continue;
                }
                rows.push(json!({
                    "id": id,
                    "tab": "alerts",
                    "kind": "alert",
                    "title": row.get::<String, _>("symbol"),
                    "body": row.get::<String, _>("detail"),
                    "at": iso_z(&row.get::<String, _>("firedAt")),
                    "read": true,
                    "legacy": true,
                }));
            }
        }
    }

    rows.sort_by(|a, b| {
        let left = a.get("at").and_then(Value::as_str).unwrap_or("");
        let right = b.get("at").and_then(Value::as_str).unwrap_or("");
        right.cmp(left)
    });
    let total = rows.len() as i64;
    let start = offset as usize;
    let end = (offset + limit) as usize;
    let page: Vec<Value> = if start >= rows.len() {
        Vec::new()
    } else {
        rows[start..end.min(rows.len())].to_vec()
    };
    Json(json!({
        "alerts": page,
        "total": total,
        "capped": total >= take,
        "range": range,
    }))
    .into_response()
}

/* ------------------------------------------------------- channels config */

fn read_channels(cfg_raw: Option<String>) -> (bool, Map<String, Value>) {
    let parsed = cfg_raw
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.as_object().cloned());
    let Some(parsed) = parsed else {
        return (true, Map::new());
    };
    let in_app = parsed.get("inApp").and_then(Value::as_bool).unwrap_or(true);
    let channels = parsed
        .get("channels")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    (in_app, channels)
}

async fn load_channels(db: &JddsDb) -> (bool, Map<String, Value>) {
    read_channels(db.get_config(ALERT_CHANNELS_KEY).await.ok().flatten())
}

fn nonempty_str(map: &Map<String, Value>, key: &str) -> bool {
    map.get(key)
        .and_then(Value::as_str)
        .map(|s| !s.is_empty())
        .unwrap_or(false)
}

fn channel_configured(id: &str, channel: Option<&Value>) -> bool {
    let Some(map) = channel.and_then(Value::as_object) else {
        return false;
    };
    let enabled = map.get("enabled").map(truthy).unwrap_or(false);
    if !enabled {
        return false;
    }
    match id {
        "telegram" => nonempty_str(map, "telegramBotToken") && nonempty_str(map, "telegramChatId"),
        "discord" => nonempty_str(map, "discordWebhookUrl"),
        "ntfy" => nonempty_str(map, "ntfyTopic"),
        "email" => nonempty_str(map, "smtpHost") && nonempty_str(map, "emailTo"),
        "webhook" => nonempty_str(map, "webhookUrl"),
        _ => false,
    }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Bool(b) => *b,
        Value::Null => false,
        Value::Number(n) => n.as_f64().map(|v| v != 0.0).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(_) => true,
    }
}

fn channels_status(channels: &Map<String, Value>) -> Vec<Value> {
    CHANNEL_IDS
        .iter()
        .map(|id| {
            let channel = channels.get(*id);
            let enabled = channel
                .and_then(Value::as_object)
                .and_then(|m| m.get("enabled"))
                .map(truthy)
                .unwrap_or(false);
            json!({
                "id": id,
                "enabled": enabled,
                "configured": channel_configured(id, channel),
            })
        })
        .collect()
}

async fn get_channels(State(state): State<AlertsState>) -> Response {
    let (in_app, channels) = load_channels(&state.db).await;
    let status = channels_status(&channels);
    Json(json!({
        "channels": Value::Object(channels),
        "inApp": in_app,
        "status": status,
    }))
    .into_response()
}

async fn save_channels(State(state): State<AlertsState>, body: Bytes) -> Response {
    let body = parse_body(&body);
    let (_, current) = load_channels(&state.db).await;
    let in_app = body.get("inApp").and_then(Value::as_bool).unwrap_or(true);
    let mut next = current.clone();
    if let Some(patches) = body.get("channels").and_then(Value::as_object) {
        for (id, patch) in patches {
            let mut merged = current
                .get(id)
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            if let Some(patch_map) = patch.as_object() {
                for (key, value) in patch_map {
                    merged.insert(key.clone(), value.clone());
                }
            }
            next.insert(id.clone(), Value::Object(merged));
        }
    }
    let stored = json!({
        "inApp": in_app,
        "channels": Value::Object(next.clone()),
    });
    if state
        .db
        .set_config(ALERT_CHANNELS_KEY, &stored.to_string())
        .await
        .is_err()
    {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "failed to save"})))
            .into_response();
    }
    let status = channels_status(&next);
    Json(json!({"ok": true, "status": status})).into_response()
}

/* ------------------------------------------------------------------- live */

async fn alerts_live(State(state): State<AlertsState>) -> Response {
    let pool = state.db.pool();
    let watches = match sqlx::query(
        "SELECT id, name, status, statusMsg, active, lastEvalAt, lastFiredAt FROM PriceAlert",
    )
    .fetch_all(pool)
    .await
    {
        Ok(rows) => rows
            .iter()
            .map(|row| {
                json!({
                    "id": row.get::<String, _>("id"),
                    "name": row.get::<String, _>("name"),
                    "status": row.get::<String, _>("status"),
                    "statusMsg": row.get::<Option<String>, _>("statusMsg"),
                    "active": row.get::<i64, _>("active") != 0,
                    "lastEvalAt": opt_iso_z(row.get::<Option<String>, _>("lastEvalAt")),
                    "lastFiredAt": opt_iso_z(row.get::<Option<String>, _>("lastFiredAt")),
                })
            })
            .collect::<Vec<_>>(),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "failed"})),
            )
                .into_response()
        }
    };
    let events = match sqlx::query(
        "SELECT id, alertId, symbol, detail, firedAt FROM PriceAlertEvent
         ORDER BY firedAt DESC LIMIT 50",
    )
    .fetch_all(pool)
    .await
    {
        Ok(rows) => rows
            .iter()
            .map(|row| {
                json!({
                    "id": row.get::<String, _>("id"),
                    "alertId": row.get::<String, _>("alertId"),
                    "symbol": row.get::<String, _>("symbol"),
                    "detail": row.get::<String, _>("detail"),
                    "firedAt": iso_z(&row.get::<String, _>("firedAt")),
                })
            })
            .collect::<Vec<_>>(),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "failed"})),
            )
                .into_response()
        }
    };
    let (in_app, _) = load_channels(&state.db).await;
    let notices: Vec<Value> = if in_app {
        events
            .iter()
            .take(100)
            .map(|event| {
                let detail = event.get("detail").and_then(Value::as_str).unwrap_or("");
                json!({
                    "msg": detail,
                    "firedAt": event.get("firedAt").cloned().unwrap_or(Value::Null),
                    "test": detail.starts_with("TEST \u{2014}"),
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    Json(json!({
        "watches": watches,
        "events": events,
        "notices": notices,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-alerts-test-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
            r#"CREATE TABLE AppNotification (id TEXT PRIMARY KEY, tab TEXT NOT NULL,
                kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
                at DATETIME NOT NULL, read INTEGER NOT NULL DEFAULT 0,
                createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE PriceAlert (id TEXT PRIMARY KEY, name TEXT NOT NULL,
                status TEXT NOT NULL, statusMsg TEXT, active INTEGER NOT NULL DEFAULT 1,
                lastEvalAt DATETIME, lastFiredAt DATETIME)"#,
            r#"CREATE TABLE PriceAlertEvent (id TEXT PRIMARY KEY, alertId TEXT NOT NULL,
                symbol TEXT NOT NULL, detail TEXT NOT NULL, firedAt DATETIME NOT NULL)"#,
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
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
    async fn alerts_history_live_and_channels() {
        let (db, path) = temp_db().await;
        sqlx::query(
            "INSERT INTO AppNotification (id, tab, kind, title, body, at, read, createdAt)
             VALUES ('n1','alerts','alert','AAPL ran','body', '2026-01-02T00:00:00.000+00:00', 0, '2026-01-02T00:00:00.000+00:00')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO PriceAlertEvent (id, alertId, symbol, detail, firedAt)
             VALUES ('e1','a1','MSFT','TEST \u{2014} fired','2026-01-03T00:00:00.000+00:00')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO PriceAlert (id, name, status, active) VALUES ('a1','Watch','idle',1)",
        )
        .execute(db.pool())
        .await
        .unwrap();
        let base = start(build_alerts_router(db.clone())).await;
        let client = crate::safe_http::shared_client();

        let history: Value = client
            .get(format!("{base}/api/alerts/history?kind=alert&range=all"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(history["total"], 2);
        assert_eq!(history["alerts"][0]["legacy"], true);
        assert_eq!(history["alerts"][1]["id"], "n1");

        let live: Value = client
            .get(format!("{base}/api/alerts/live"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(live["watches"].as_array().unwrap().len(), 1);
        assert_eq!(live["notices"][0]["test"], true);

        let saved: Value = client
            .post(format!("{base}/api/alerts/channels"))
            .json(&json!({"inApp": false, "channels": {"telegram": {"enabled": true, "telegramBotToken": "t", "telegramChatId": "c"}}}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(saved["ok"], true);
        assert_eq!(saved["status"][0]["configured"], true);

        let channels: Value = client
            .get(format!("{base}/api/alerts/channels"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(channels["inApp"], false);
        assert_eq!(channels["channels"]["telegram"]["telegramChatId"], "c");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
