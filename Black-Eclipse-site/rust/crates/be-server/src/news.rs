//! Native news alert-policy routes (`/api/news/alerts/policy`).
//!
//! Policy lives in `SystemConfig` under `news_alert_policy`; defaults and
//! clamping mirror `src/lib/news/alert-policy.ts`.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::journal::iso_z;

const POLICY_KEY: &str = "news_alert_policy";

#[derive(Clone)]
struct NewsState {
    db: JddsDb,
}

pub fn build_news_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/news/alerts/policy",
            get(get_policy).post(save_policy),
        )
        .route("/api/news/status", get(news_status))
        .with_state(NewsState { db })
}

fn default_policy() -> Value {
    json!({
        "enabled": false,
        "minScore": 75,
        "lookbackMinutes": 180,
        "maxPerCycle": 3,
        "categories": [],
        "tickers": [],
        "quietHours": { "enabled": false, "startHour": 22, "endHour": 7 },
    })
}

fn js_number(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    }
}

fn clamp_number(value: Option<&Value>, lo: f64, hi: f64, fallback: f64) -> f64 {
    match js_number(value) {
        Some(v) => v.clamp(lo, hi),
        None => fallback,
    }
}

fn sanitize(raw: &Map<String, Value>, default: &Map<String, Value>) -> Value {
    let quiet = raw
        .get("quietHours")
        .and_then(Value::as_object)
        .or_else(|| default.get("quietHours").and_then(Value::as_object));
    let quiet_default = default
        .get("quietHours")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let enabled = raw.get("enabled").and_then(Value::as_bool) == Some(true);
    let min_score = clamp_number(
        raw.get("minScore"),
        0.0,
        100.0,
        js_number(default.get("minScore")).unwrap_or(75.0),
    );
    let lookback = clamp_number(
        raw.get("lookbackMinutes"),
        5.0,
        720.0,
        js_number(default.get("lookbackMinutes")).unwrap_or(180.0),
    );
    let max_per_cycle = clamp_number(
        raw.get("maxPerCycle"),
        1.0,
        10.0,
        js_number(default.get("maxPerCycle")).unwrap_or(3.0),
    );
    let upper_list = |value: Option<&Value>, cap: usize| -> Vec<Value> {
        value
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .map(|item| match item {
                        Value::String(s) => s.to_uppercase(),
                        Value::Null => "NULL".into(),
                        other => other.to_string().to_uppercase(),
                    })
                    .filter(|s| !s.is_empty())
                    .take(cap)
                    .map(Value::String)
                    .collect()
            })
            .unwrap_or_default()
    };
    let categories = upper_list(raw.get("categories"), 30);
    let tickers = upper_list(raw.get("tickers"), 100);
    let qh_enabled = quiet
        .and_then(|q| q.get("enabled"))
        .and_then(Value::as_bool)
        == Some(true);
    let start_hour = clamp_number(
        quiet.and_then(|q| q.get("startHour")),
        0.0,
        23.0,
        js_number(quiet_default.get("startHour")).unwrap_or(22.0),
    );
    let end_hour = clamp_number(
        quiet.and_then(|q| q.get("endHour")),
        0.0,
        23.0,
        js_number(quiet_default.get("endHour")).unwrap_or(7.0),
    );
    json!({
        "enabled": enabled,
        "minScore": min_score,
        "lookbackMinutes": lookback,
        "maxPerCycle": max_per_cycle,
        "categories": categories,
        "tickers": tickers,
        "quietHours": {
            "enabled": qh_enabled,
            "startHour": start_hour,
            "endHour": end_hour,
        },
    })
}

async fn load_policy(db: &JddsDb) -> Value {
    let default = default_policy();
    let Some(default_obj) = default.as_object() else {
        return default;
    };
    let parsed = db
        .get_config(POLICY_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    let mut merged = default_obj.clone();
    if let Some(Value::Object(stored)) = parsed {
        for (key, value) in stored {
            merged.insert(key, value);
        }
    }
    sanitize(&merged, default_obj)
}

async fn get_policy(State(state): State<NewsState>) -> Response {
    let policy = load_policy(&state.db).await;
    Json(json!({ "policy": policy })).into_response()
}

async fn save_policy(State(state): State<NewsState>, body: Bytes) -> Response {
    let Ok(Value::Object(patch)) = serde_json::from_slice::<Value>(&body) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "failed to save policy" })),
        )
            .into_response();
    };
    let default = default_policy();
    let default_obj = default.as_object().cloned().unwrap_or_default();
    let current = load_policy(&state.db).await;
    let current_obj = current.as_object().cloned().unwrap_or_default();
    let mut merged = current_obj.clone();
    for (key, value) in &patch {
        if key == "quietHours" {
            continue;
        }
        merged.insert(key.clone(), value.clone());
    }
    let mut quiet = current_obj
        .get("quietHours")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if let Some(patch_quiet) = patch.get("quietHours").and_then(Value::as_object) {
        for (key, value) in patch_quiet {
            quiet.insert(key.clone(), value.clone());
        }
    }
    merged.insert("quietHours".into(), Value::Object(quiet));
    let next = sanitize(&merged, &default_obj);
    if state
        .db
        .set_config(POLICY_KEY, &next.to_string())
        .await
        .is_err()
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "failed to save policy" })),
        )
            .into_response();
    }
    Json(json!({ "ok": true, "policy": next })).into_response()
}

fn opt_iso(raw: Option<String>) -> Value {
    match raw {
        Some(s) if !s.is_empty() => json!(iso_z(&s)),
        _ => Value::Null,
    }
}

async fn news_status(State(state): State<NewsState>) -> Response {
    let pool = state.db.pool();
    let job = match sqlx::query(
        "SELECT enabled, intervalMinutes, lastRunAt, nextRunAt FROM CronJob WHERE type = 'news_refresh'",
    )
    .fetch_optional(pool)
    .await
    {
        Ok(row) => row,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "failed to load news status"})),
            )
                .into_response()
        }
    };
    let health: Map<String, Value> = state
        .db
        .get_config("news_feed_health")
        .await
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let stored_feeds = state
        .db
        .get_config("news_feeds")
        .await
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.as_array().cloned())
        .filter(|items| !items.is_empty());
    let feeds: Vec<Value> = match stored_feeds {
        Some(items) => items,
        None => {
            serde_json::from_str::<Vec<Value>>(include_str!("news_feeds.json")).unwrap_or_default()
        }
    };
    let total_items: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM NewsItem")
        .fetch_one(pool)
        .await
        .unwrap_or(0);
    let newest_item: Option<String> =
        sqlx::query_scalar("SELECT timestamp FROM NewsItem ORDER BY timestamp DESC LIMIT 1")
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();
    let mut feed_rows = Vec::with_capacity(feeds.len());
    let mut failing = 0usize;
    for feed in feeds {
        let id = feed.get("id").cloned().unwrap_or(Value::Null);
        let health_value = id
            .as_str()
            .and_then(|key| health.get(key).cloned())
            .unwrap_or(Value::Null);
        if health_value.get("status").and_then(Value::as_str) == Some("error")
            && health_value
                .get("consecutiveFails")
                .and_then(Value::as_i64)
                .unwrap_or(0)
                >= 3
        {
            failing += 1;
        }
        feed_rows.push(json!({
            "id": id,
            "source": feed.get("source").cloned().unwrap_or(Value::Null),
            "category": feed.get("category").cloned().unwrap_or(Value::Null),
            "tier": feed.get("tier").cloned().unwrap_or(Value::Null),
            "enabled": feed.get("enabled").and_then(Value::as_bool).unwrap_or(false),
            "health": health_value,
        }));
    }
    let (enabled, interval_minutes, last_run_at, next_run_at) = match job {
        Some(row) => (
            row.get::<i64, _>("enabled") != 0,
            row.get::<i64, _>("intervalMinutes"),
            opt_iso(row.get::<Option<String>, _>("lastRunAt")),
            opt_iso(row.get::<Option<String>, _>("nextRunAt")),
        ),
        None => (true, 5, Value::Null, Value::Null),
    };
    Json(json!({
        "enabled": enabled,
        "intervalMinutes": interval_minutes,
        "lastRunAt": last_run_at,
        "nextRunAt": next_run_at,
        "totalItems": total_items,
        "newestItemAt": opt_iso(newest_item),
        "feeds": feed_rows,
        "failing": failing,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn news_alert_policy_clamps_and_merges_quiet_hours() {
        let path = std::env::temp_dir().join(format!(
            "be-news-test-{}-{}.db",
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
        for sql in [
            r#"CREATE TABLE CronJob (id TEXT PRIMARY KEY, type TEXT NOT NULL,
                intervalMinutes INTEGER NOT NULL DEFAULT 15, lastRunAt DATETIME,
                nextRunAt DATETIME, enabled INTEGER NOT NULL DEFAULT 1)"#,
            r#"CREATE TABLE NewsItem (id TEXT PRIMARY KEY, timestamp DATETIME NOT NULL)"#,
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        sqlx::query("INSERT INTO NewsItem (id, timestamp) VALUES ('n1','2026-01-02T03:04:05.000+00:00')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO SystemConfig (key, value) VALUES ('news_feed_health', ?1)",
        )
        .bind(r#"{"sec-press":{"status":"error","consecutiveFails":3}}"#)
        .execute(db.pool())
        .await
        .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_news_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let initial: Value = client
            .get(format!("{base}/api/news/alerts/policy"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(initial["policy"]["minScore"], 75.0);
        assert_eq!(initial["policy"]["quietHours"]["startHour"], 22.0);

        let saved: Value = client
            .post(format!("{base}/api/news/alerts/policy"))
            .json(&json!({
                "enabled": true, "minScore": 200, "lookbackMinutes": 1,
                "categories": ["macro", ""], "tickers": ["nvda"],
                "quietHours": {"enabled": true, "startHour": 30}
            }))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(saved["ok"], true);
        assert_eq!(saved["policy"]["enabled"], true);
        assert_eq!(saved["policy"]["minScore"], 100.0);
        assert_eq!(saved["policy"]["lookbackMinutes"], 5.0);
        assert_eq!(saved["policy"]["categories"][0], "MACRO");
        assert_eq!(saved["policy"]["quietHours"]["startHour"], 23.0);
        assert_eq!(saved["policy"]["quietHours"]["endHour"], 7.0);

        let status: Value = client
            .get(format!("{base}/api/news/status"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(status["totalItems"], 1);
        assert_eq!(status["intervalMinutes"], 5);
        assert_eq!(status["newestItemAt"], "2026-01-02T03:04:05.000Z");
        assert_eq!(status["feeds"].as_array().unwrap().len(), 74);
        assert_eq!(status["failing"], 1);
        assert_eq!(status["feeds"][0]["health"]["status"], "error");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
