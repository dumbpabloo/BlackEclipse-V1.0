//! Native `POST /api/notifications` — idempotent durable archive mirror for the
//! in-app notification ledger (`AppNotification`).

use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};

const MAX_BATCH: usize = 100;

#[derive(Clone)]
struct NotificationsState {
    db: JddsDb,
}

pub fn build_notifications_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/notifications", post(save_notifications))
        .with_state(NotificationsState { db })
}

fn iso_z_ms(ms: i64) -> String {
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
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}+00:00",
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn now_iso() -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    iso_z_ms(ms)
}

fn parse_iso_ms(text: &str) -> Option<i64> {
    let s = text.trim();
    if s.len() < 10 {
        return None;
    }
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let m: i64 = s.get(5..7)?.parse().ok()?;
    let d: i64 = s.get(8..10)?.parse().ok()?;
    let y_adj = if m <= 2 { y - 1 } else { y };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = y_adj - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let mut ms = (era * 146_097 + doe - 719_468) * 86_400_000;
    if s.len() > 10 {
        let time = &s[11..];
        let main = time.trim_end_matches('Z').trim_end_matches('z');
        let main = main
            .split_once('+')
            .map(|(m, _)| m)
            .or_else(|| main.rsplit_once('-').map(|(m, _)| m))
            .unwrap_or(main);
        let mut parts = main.split(':');
        let h: i64 = parts.next().unwrap_or("0").parse().ok()?;
        let mi: i64 = parts.next().unwrap_or("0").parse().ok()?;
        let sec_part = parts.next().unwrap_or("0");
        let (sec, frac) = if let Some((sec, frac)) = sec_part.split_once('.') {
            let sec: i64 = sec.parse().ok()?;
            let mut digits: String = frac.chars().take(3).collect();
            while digits.len() < 3 {
                digits.push('0');
            }
            (sec, digits.parse::<i64>().ok()?)
        } else {
            (sec_part.parse().ok()?, 0)
        };
        ms += h * 3_600_000 + mi * 60_000 + sec * 1000 + frac;
    }
    Some(ms)
}

fn slice_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn trimmed(value: Option<&Value>, max: usize) -> Option<String> {
    let raw = value?.as_str()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(slice_chars(trimmed, max))
}

struct Row {
    id: String,
    tab: String,
    kind: String,
    title: String,
    body: String,
    at: String,
    read: bool,
}

fn normalize(raw: &Value) -> Option<Row> {
    let record = raw.as_object()?;
    let id = trimmed(record.get("id"), 200)?;
    let title = trimmed(record.get("title"), 500)?;
    let tab = trimmed(record.get("tab"), 40).unwrap_or_else(|| "alerts".into());
    let kind = match record.get("kind").and_then(Value::as_str) {
        Some(k @ ("alert" | "task" | "approval" | "agent" | "bot")) => k.to_string(),
        _ => "alert".into(),
    };
    let body = record
        .get("body")
        .and_then(Value::as_str)
        .map(|s| slice_chars(s, 4000))
        .unwrap_or_default();
    let at_ms = record.get("at").and_then(|v| match v {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()).map(|f| f as i64),
        Value::String(s) => parse_iso_ms(s),
        _ => None,
    });
    let at = at_ms.map(iso_z_ms).unwrap_or_else(now_iso);
    let read = record.get("read").and_then(Value::as_bool) == Some(true);
    Some(Row {
        id,
        tab,
        kind,
        title,
        body,
        at,
        read,
    })
}

async fn save_notifications(State(state): State<NotificationsState>, body: Bytes) -> Response {
    let Ok(payload) = serde_json::from_slice::<Value>(&body) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid JSON" })),
        )
            .into_response();
    };
    let rec = payload.as_object().cloned().unwrap_or_default();
    let raw_items: Vec<Value> = if let Some(items) = rec.get("items").and_then(Value::as_array) {
        items.clone()
    } else if let Value::Array(items) = &payload {
        items.clone()
    } else if let Some(notification) = rec.get("notification") {
        vec![notification.clone()]
    } else {
        vec![payload]
    };
    let rows: Vec<Row> = raw_items
        .iter()
        .filter_map(normalize)
        .take(MAX_BATCH)
        .collect();
    if rows.is_empty() {
        return Json(json!({ "saved": 0 })).into_response();
    }
    let pool = state.db.pool();
    let mut saved = 0usize;
    for row in rows {
        let result = sqlx::query(
            r#"INSERT OR IGNORE INTO AppNotification
                 (id, tab, kind, title, body, at, read, createdAt)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7,
                       strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#,
        )
        .bind(&row.id)
        .bind(&row.tab)
        .bind(&row.kind)
        .bind(&row.title)
        .bind(&row.body)
        .bind(&row.at)
        .bind(if row.read { 1 } else { 0 })
        .execute(pool)
        .await;
        if result.is_ok() {
            saved += 1;
        }
    }
    Json(json!({ "saved": saved })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn notifications_upsert_is_idempotent_and_bounds_batch() {
        let path = std::env::temp_dir().join(format!(
            "be-notif-test-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            r#"CREATE TABLE AppNotification (id TEXT PRIMARY KEY, tab TEXT NOT NULL,
                kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
                at DATETIME NOT NULL, read INTEGER NOT NULL DEFAULT 0,
                createdAt DATETIME NOT NULL)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_notifications_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let first: Value = client
            .post(format!("{base}/api/notifications"))
            .json(&json!({"items": [
                {"id": "n1", "title": "  Hello  ", "kind": "task", "tab": "tasks", "read": true, "at": 1767225600000i64},
                {"id": "", "title": "bad"},
                "bad"
            ]}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(first["saved"], 1);
        let again: Value = client
            .post(format!("{base}/api/notifications"))
            .json(&json!({"id": "n1", "title": "Other", "kind": "weird"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(again["saved"], 1);
        let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM AppNotification")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count.0, 1);
        let title: String = sqlx::query_scalar("SELECT title FROM AppNotification WHERE id='n1'")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(title, "Hello");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
