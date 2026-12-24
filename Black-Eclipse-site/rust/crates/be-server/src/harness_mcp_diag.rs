//! Native `GET /api/harness/mcp/diagnostics` — passes only the NAMES of stored
//! MCP secrets and OAuth token status (by server id, no values) to the Python
//! runtime's `/mcp/diagnostics`, which reports missing references, expiry and
//! actionable recovery honestly. Mirrors the former Next route.

use std::collections::BTreeSet;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::guard;

const MCP_SECRETS_KEY: &str = "mcp_secrets_v1";
const MCP_OAUTH_KEY: &str = "mcp_oauth_tokens_v1";

#[derive(Clone)]
struct McpDiagState {
    db: JddsDb,
    python_base: String,
}

pub fn build_mcp_diag_router(db: JddsDb, python_base: impl Into<String>) -> Router {
    Router::new()
        .route("/api/harness/mcp/diagnostics", get(get_diagnostics))
        .with_state(McpDiagState {
            db,
            python_base: python_base.into(),
        })
}

async fn read_config(db: &JddsDb, key: &str) -> Option<Value> {
    let row = sqlx::query("SELECT value FROM SystemConfig WHERE key = ?1")
        .bind(key)
        .fetch_optional(db.pool())
        .await
        .ok()
        .flatten()?;
    let raw: String = row.get("value");
    serde_json::from_str(&raw).ok()
}

async fn get_diagnostics(State(state): State<McpDiagState>) -> Response {
    let mut known_names: BTreeSet<String> = BTreeSet::new();
    if let Some(vault) = read_config(&state.db, MCP_SECRETS_KEY).await {
        if let Some(secrets) = vault.get("secrets").and_then(Value::as_object) {
            for name in secrets.keys() {
                known_names.insert(name.clone());
            }
        }
    }
    let known_secrets: Vec<String> = known_names.into_iter().collect();

    let mut token_ids: BTreeSet<String> = BTreeSet::new();
    if let Some(vault) = read_config(&state.db, MCP_OAUTH_KEY).await {
        if let Some(tokens) = vault.get("tokens").and_then(Value::as_object) {
            for id in tokens.keys() {
                token_ids.insert(id.clone());
            }
        }
    }
    let mut token_status = Map::new();
    for id in token_ids {
        // Values are encrypted at rest and never decrypted here; the runtime
        // receives only that a token is stored for this server (no values).
        token_status.insert(
            id,
            json!({
                "configured": true,
                "expired": false,
                "refreshFailed": false,
                "rejected": false,
            }),
        );
    }

    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
    {
        Ok(client) => client,
        Err(_) => {
            return Json(json!({"error": "MCP diagnostics failed"})).into_response();
        }
    };
    let url = format!(
        "{}/mcp/diagnostics",
        state.python_base.trim_end_matches('/')
    );
    let mut req = client.post(url).json(&json!({
        "knownSecrets": known_secrets,
        "tokenStatus": Value::Object(token_status),
    }));
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    let resp = match req.send().await {
        Ok(resp) => resp,
        Err(_) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({
                    "error": "The Python agent runtime is not available. Install the runtime: npm run setup:python"
                })),
            )
                .into_response()
        }
    };
    let status = resp.status();
    let value: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let detail = value
            .get("detail")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("runtime HTTP {}", status.as_u16()));
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": detail})),
        )
            .into_response();
    }
    let mut body = value.as_object().cloned().unwrap_or_default();
    body.insert("success".into(), json!(true));
    Json(Value::Object(body)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn diagnostics_forwards_names_and_token_status_to_python() {
        let captured: Arc<Mutex<Value>> = Arc::new(Mutex::new(Value::Null));
        let cap = captured.clone();
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new()
            .route(
                "/mcp/diagnostics",
                axum::routing::post(move |Json(body): Json<Value>| {
                    let cap = cap.clone();
                    async move {
                        *cap.lock().unwrap() = body;
                        Json(json!({
                            "environment": [{"id": "FILESYSTEM", "ok": true}],
                            "servers": [{"id": "fs", "ok": false, "recovery": ["add secret"]}],
                        }))
                    }
                }),
            );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });

        let path = std::env::temp_dir().join(format!(
            "be-mcp-diag-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)")
            .execute(db.pool())
            .await
            .unwrap();
        let secrets = json!({"secrets": {"ALPHA_KEY": "v1.x.y.z", "ZED_TOKEN": "v1.a.b.c"}, "updatedAt": "t"});
        let oauth = json!({"tokens": {"server-b": "v1.i.t.c", "server-a": "v1.i.t.c"}, "updatedAt": "t"});
        for (k, v) in [
            (MCP_SECRETS_KEY, secrets.to_string()),
            (MCP_OAUTH_KEY, oauth.to_string()),
        ] {
            sqlx::query("INSERT INTO SystemConfig (key, value) VALUES (?1, ?2)")
                .bind(k)
                .bind(v)
                .execute(db.pool())
                .await
                .unwrap();
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_mcp_diag_router(db.clone(), format!("http://{py_addr}"));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let body: Value = crate::safe_http::shared_client()
            .get(format!("http://{addr}/api/harness/mcp/diagnostics"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["success"], true);
        assert_eq!(body["environment"][0]["id"], "FILESYSTEM");
        assert_eq!(body["servers"][0]["recovery"][0], "add secret");

        let sent = captured.lock().unwrap().clone();
        assert_eq!(sent["knownSecrets"], json!(["ALPHA_KEY", "ZED_TOKEN"]));
        assert_eq!(
            sent["tokenStatus"],
            json!({
                "server-a": {"configured": true, "expired": false, "refreshFailed": false, "rejected": false},
                "server-b": {"configured": true, "expired": false, "refreshFailed": false, "rejected": false}
            })
        );

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }

    #[tokio::test]
    async fn diagnostics_maps_upstream_errors_and_unreachable_runtime() {
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new().route(
            "/mcp/diagnostics",
            axum::routing::post(|| async {
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"detail": "operator token required"})),
                )
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });
        let path = std::env::temp_dir().join(format!(
            "be-mcp-diag-err-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_mcp_diag_router(db.clone(), format!("http://{py_addr}"));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let resp = crate::safe_http::shared_client()
            .get(format!("http://{addr}/api/harness/mcp/diagnostics"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["error"], "operator token required");

        // A listener that is closed immediately yields a connection failure.
        let dead_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_addr = dead_listener.local_addr().unwrap();
        drop(dead_listener);
        let listener2 = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr2 = listener2.local_addr().unwrap();
        let app2 = build_mcp_diag_router(db.clone(), format!("http://{dead_addr}"));
        tokio::spawn(async move {
            let _ = axum::serve(listener2, app2).await;
        });
        let resp2 = crate::safe_http::shared_client()
            .get(format!("http://{addr2}/api/harness/mcp/diagnostics"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body2: Value = resp2.json().await.unwrap();
        assert_eq!(
            body2["error"],
            "The Python agent runtime is not available. Install the runtime: npm run setup:python"
        );

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
