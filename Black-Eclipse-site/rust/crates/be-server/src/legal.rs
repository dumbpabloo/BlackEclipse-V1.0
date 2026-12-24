//! Native legal risk-acknowledgement routes (`/api/legal/risk-ack`).
//!
//! Acceptance is stored in SystemConfig `risk_ack_v1` and only counts when its
//! version matches `RISK_DISCLOSURE_VERSION`.

use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};

const RISK_ACK_CONFIG_KEY: &str = "risk_ack_v1";
const RISK_DISCLOSURE_VERSION: &str = "2026-11-12";

#[derive(Clone)]
struct LegalState {
    db: JddsDb,
}

pub fn build_legal_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/legal/risk-ack",
            get(get_risk_ack).post(post_risk_ack),
        )
        .with_state(LegalState { db })
}

fn now_iso_z() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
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

fn parse_ack(raw: &str) -> Option<Map<String, Value>> {
    let parsed = serde_json::from_str::<Value>(raw).ok()?;
    let obj = parsed.as_object()?;
    if !obj.get("version").map(Value::is_string).unwrap_or(false)
        || !obj.get("acceptedAt").map(Value::is_string).unwrap_or(false)
    {
        return None;
    }
    Some(obj.clone())
}

async fn read_ack(db: &JddsDb) -> Option<Map<String, Value>> {
    let raw = db.get_config(RISK_ACK_CONFIG_KEY).await.ok().flatten()?;
    parse_ack(&raw)
}

async fn get_risk_ack(State(state): State<LegalState>) -> Response {
    let ack = read_ack(&state.db).await;
    let version = ack
        .as_ref()
        .and_then(|a| a.get("version"))
        .and_then(Value::as_str);
    let current = version == Some(RISK_DISCLOSURE_VERSION);
    let mut out = Map::new();
    out.insert("requiredVersion".into(), json!(RISK_DISCLOSURE_VERSION));
    if let Some(ack) = &ack {
        if let Some(v) = ack.get("version") {
            out.insert("acceptedVersion".into(), v.clone());
        }
        if current {
            if let Some(at) = ack.get("acceptedAt") {
                out.insert("acceptedAt".into(), at.clone());
            }
        }
    }
    out.insert("accepted".into(), json!(current));
    Json(Value::Object(out)).into_response()
}

async fn post_risk_ack(State(state): State<LegalState>, body: Bytes) -> Response {
    let Ok(Value::Object(body)) = serde_json::from_slice::<Value>(&body) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "Invalid JSON body"})),
        )
            .into_response();
    };
    if body.get("version").and_then(Value::as_str) != Some(RISK_DISCLOSURE_VERSION) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "Please acknowledge the current risk notice."})),
        )
            .into_response();
    }
    let mode = match body.get("mode").and_then(Value::as_str) {
        Some("commercial") => Some("commercial"),
        Some("personal") => Some("personal"),
        _ => None,
    };
    let accepted_at = now_iso_z();
    let mut ack = Map::new();
    ack.insert("version".into(), json!(RISK_DISCLOSURE_VERSION));
    ack.insert("acceptedAt".into(), json!(accepted_at));
    if let Some(mode) = mode {
        ack.insert("mode".into(), json!(mode));
    }
    let stored = Value::Object(ack.clone()).to_string();
    if state
        .db
        .set_config(RISK_ACK_CONFIG_KEY, &stored)
        .await
        .is_err()
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to record risk acknowledgement"})),
        )
            .into_response();
    }
    let mut out = Map::new();
    out.insert("ok".into(), json!(true));
    for (k, v) in ack {
        out.insert(k, v);
    }
    Json(Value::Object(out)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn risk_ack_requires_current_version_and_round_trips() {
        let path = std::env::temp_dir().join(format!(
            "be-legal-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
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
        let app = build_legal_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let initial: Value = client
            .get(format!("{base}/api/legal/risk-ack"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(initial["accepted"], false);
        assert_eq!(initial["requiredVersion"], RISK_DISCLOSURE_VERSION);
        assert!(initial.get("acceptedVersion").is_none());

        let stale = client
            .post(format!("{base}/api/legal/risk-ack"))
            .json(&json!({"version": "2020-01-01"}))
            .send().await.unwrap();
        assert_eq!(stale.status(), StatusCode::BAD_REQUEST);

        let saved: Value = client
            .post(format!("{base}/api/legal/risk-ack"))
            .json(&json!({"version": RISK_DISCLOSURE_VERSION, "mode": "personal"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(saved["ok"], true);
        assert_eq!(saved["mode"], "personal");
        assert_eq!(saved["version"], RISK_DISCLOSURE_VERSION);

        let accepted: Value = client
            .get(format!("{base}/api/legal/risk-ack"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(accepted["accepted"], true);
        assert_eq!(accepted["acceptedVersion"], RISK_DISCLOSURE_VERSION);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
