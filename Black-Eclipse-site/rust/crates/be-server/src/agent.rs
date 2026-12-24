//! Native agent status/activity routes.
//!
//! - `GET /api/agent/status` — whether a usable LLM provider is configured,
//!   resolved from `llm_config` + the OS vault (the same resolver as the
//!   harness model-settings route) and the local-endpoint rule.
//! - `GET /api/agent/activity` — real persisted ResearchReport / AgentRun /
//!   ResearchFinding rows from JDDS; never fabricates execution.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::Row;

use crate::journal::iso_z;
use crate::model_settings::ModelSettingsService;

#[derive(Clone)]
struct AgentState {
    db: JddsDb,
    model_settings: ModelSettingsService,
}

pub fn build_agent_router(db: JddsDb, model_settings: ModelSettingsService) -> Router {
    Router::new()
        .route("/api/agent/status", get(agent_status))
        .route("/api/agent/activity", get(agent_activity))
        .with_state(AgentState { db, model_settings })
}

fn is_local_url(base_url: &str) -> bool {
    let lower = base_url.trim().to_lowercase();
    lower.starts_with("http://localhost")
        || lower.starts_with("https://localhost")
        || lower.starts_with("http://127.0.0.1")
        || lower.starts_with("https://127.0.0.1")
        || lower.starts_with("http://0.0.0.0")
        || lower.starts_with("http://[::1]")
        || lower.starts_with("http://host.docker.internal")
}

async fn agent_status(State(state): State<AgentState>) -> Response {
    let resolved = state.model_settings.resolve(None, false, None).await;
    let provider = resolved
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("mock")
        .to_string();
    let model = resolved
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let base_url = resolved
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let api_key = resolved
        .get("apiKey")
        .and_then(Value::as_str)
        .unwrap_or("");
    let local = is_local_url(&base_url);
    let configured = provider != "mock" && (!api_key.is_empty() || local);
    Json(json!({
        "configured": configured,
        "provider": provider,
        "model": model,
        "local": local,
    }))
    .into_response()
}

async fn agent_activity(State(state): State<AgentState>) -> Response {
    let pool = state.db.pool();
    let reports = match sqlx::query(
        "SELECT id, query, ticker, market, status, verdict, confidence, createdAt
         FROM ResearchReport ORDER BY createdAt DESC LIMIT 20",
    )
    .fetch_all(pool)
    .await
    {
        Ok(rows) => rows
            .iter()
            .map(|row| {
                json!({
                    "id": row.get::<String, _>("id"),
                    "query": row.get::<String, _>("query"),
                    "ticker": row.get::<Option<String>, _>("ticker"),
                    "market": row.get::<Option<String>, _>("market"),
                    "status": row.get::<String, _>("status"),
                    "verdict": row.get::<Option<String>, _>("verdict"),
                    "confidence": row.get::<Option<f64>, _>("confidence"),
                    "createdAt": iso_z(&row.get::<String, _>("createdAt")),
                })
            })
            .collect::<Vec<_>>(),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "reports": [], "runs": [], "findings": [],
                    "activeRuns": 0, "runningReports": 0, "totalReports": 0
                })),
            )
                .into_response();
        }
    };
    let runs = match sqlx::query(
        "SELECT id, agent, status, toolCalls, toolErrors, startedAt, finishedAt
         FROM AgentRun ORDER BY startedAt DESC LIMIT 20",
    )
    .fetch_all(pool)
    .await
    {
        Ok(rows) => rows
            .iter()
            .map(|row| {
                let status = row.get::<String, _>("status");
                json!({
                    "id": row.get::<String, _>("id"),
                    "agent": row.get::<String, _>("agent"),
                    "status": status,
                    "toolCalls": row.get::<i64, _>("toolCalls"),
                    "toolErrors": row.get::<i64, _>("toolErrors"),
                    "startedAt": iso_z(&row.get::<String, _>("startedAt")),
                    "finishedAt": row.get::<Option<String>, _>("finishedAt").map(|s| iso_z(&s)),
                })
            })
            .collect::<Vec<_>>(),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "reports": [], "runs": [], "findings": [],
                    "activeRuns": 0, "runningReports": 0, "totalReports": 0
                })),
            )
                .into_response();
        }
    };
    let findings = match sqlx::query(
        "SELECT id, agent, kind, ticker, title, createdAt
         FROM ResearchFinding ORDER BY createdAt DESC LIMIT 20",
    )
    .fetch_all(pool)
    .await
    {
        Ok(rows) => rows
            .iter()
            .map(|row| {
                json!({
                    "id": row.get::<String, _>("id"),
                    "agent": row.get::<String, _>("agent"),
                    "kind": row.get::<String, _>("kind"),
                    "ticker": row.get::<Option<String>, _>("ticker"),
                    "title": row.get::<String, _>("title"),
                    "createdAt": iso_z(&row.get::<String, _>("createdAt")),
                })
            })
            .collect::<Vec<_>>(),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "reports": [], "runs": [], "findings": [],
                    "activeRuns": 0, "runningReports": 0, "totalReports": 0
                })),
            )
                .into_response();
        }
    };
    let active_runs = runs
        .iter()
        .filter(|r| r.get("status").and_then(Value::as_str) == Some("running"))
        .count();
    let running_reports = reports
        .iter()
        .filter(|r| r.get("status").and_then(Value::as_str) == Some("running"))
        .count();
    Json(json!({
        "reports": reports,
        "runs": runs,
        "findings": findings,
        "activeRuns": active_runs,
        "runningReports": running_reports,
        "totalReports": reports.len(),
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_secrets::{MemorySecretStore, SecretVault};
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-agent-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
            r#"CREATE TABLE ResearchReport (id TEXT PRIMARY KEY, query TEXT NOT NULL,
                ticker TEXT, market TEXT, status TEXT NOT NULL DEFAULT 'running',
                verdict TEXT, confidence REAL, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE AgentRun (id TEXT PRIMARY KEY, agent TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'running', toolCalls INTEGER NOT NULL DEFAULT 0,
                toolErrors INTEGER NOT NULL DEFAULT 0, startedAt DATETIME NOT NULL,
                finishedAt DATETIME)"#,
            r#"CREATE TABLE ResearchFinding (id TEXT PRIMARY KEY, agent TEXT NOT NULL,
                kind TEXT NOT NULL, ticker TEXT, title TEXT NOT NULL,
                createdAt DATETIME NOT NULL)"#,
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
    async fn agent_status_and_activity_contracts() {
        let (db, path) = temp_db().await;
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));
        db.set_config(
            "llm_config",
            r#"{"provider":"ollama","baseUrl":"http://127.0.0.1:11434/v1","model":"llama3.1"}"#,
        )
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO ResearchReport (id, query, ticker, market, status, verdict, confidence, createdAt)
             VALUES ('r1', 'research AAPL', 'AAPL', 'US', 'done', 'bullish', 0.7, '2026-01-01T00:00:00.000+00:00')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO AgentRun (id, agent, status, toolCalls, toolErrors, startedAt)
             VALUES ('run1', 'news', 'running', 3, 1, '2026-01-01T00:00:00.000+00:00')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO ResearchFinding (id, agent, kind, ticker, title, createdAt)
             VALUES ('f1', 'news', 'news', 'AAPL', 'Headline', '2026-01-01T00:00:00.000+00:00')",
        )
        .execute(db.pool())
        .await
        .unwrap();

        let service = ModelSettingsService::new(db.clone(), vault);
        let base = start(build_agent_router(db.clone(), service)).await;
        let client = crate::safe_http::shared_client();

        let status: Value = client
            .get(format!("{base}/api/agent/status"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(status["configured"], true);
        assert_eq!(status["local"], true);
        assert_eq!(status["model"], "llama3.1");

        let activity: Value = client
            .get(format!("{base}/api/agent/activity"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(activity["totalReports"], 1);
        assert_eq!(activity["activeRuns"], 1);
        assert_eq!(activity["runningReports"], 0);
        assert_eq!(activity["runs"][0]["finishedAt"], Value::Null);
        assert!(activity["reports"][0]["createdAt"]
            .as_str()
            .unwrap()
            .ends_with('Z'));

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
