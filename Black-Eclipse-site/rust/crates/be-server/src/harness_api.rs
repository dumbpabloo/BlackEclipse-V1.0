//! Native harness-adjacent runtime routes:
//! - `POST /api/harness/runtime/restart` — restart the managed Python runtime.
//! - `POST /api/skill-drafts/{id}/{action}` — submit-review / approve / reject
//!   forwarded to the Python runtime with the operator flag derived from the
//!   mutation guard.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_supervisor::PythonSupervisor;
use serde_json::{json, Map, Value};

use crate::guard;

#[derive(Clone)]
struct HarnessApiState {
    supervisor: PythonSupervisor,
    python_base: String,
}

pub fn build_harness_api_router(
    supervisor: PythonSupervisor,
    python_base: impl Into<String>,
) -> Router {
    Router::new()
        .route("/api/harness/runtime/restart", post(restart_runtime))
        .route("/api/skill-drafts/{id}/{action}", post(skill_draft_action))
        .with_state(HarnessApiState {
            supervisor,
            python_base: python_base.into(),
        })
}

async fn restart_runtime(
    State(state): State<HarnessApiState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    state.supervisor.shutdown().await;
    match state.supervisor.ensure().await {
        Ok(_) => Json(json!({"success": true, "healthy": true})).into_response(),
        Err(err) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "success": false,
                "healthy": false,
                "error": err.to_string(),
            })),
        )
            .into_response(),
    }
}

fn encode_path_segment(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        let ch = byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn error_json(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

async fn skill_draft_action(
    State(state): State<HarnessApiState>,
    Path((id, action)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !matches!(action.as_str(), "submit-review" | "approve" | "reject") {
        return error_json(StatusCode::NOT_FOUND, "unsupported action");
    }
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body: Map<String, Value> = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let text = |key: &str| -> Option<String> {
        body.get(key).and_then(Value::as_str).map(str::to_string)
    };
    let py_path = format!("/skill-drafts/{}/{}", encode_path_segment(&id), action);
    let payload = match action.as_str() {
        "submit-review" => {
            let mut p = Map::new();
            p.insert("operator".into(), json!(true));
            p.insert(
                "reason".into(),
                json!(text("reason").unwrap_or_else(|| "submit for review".into())),
            );
            if let Some(eval_id) = text("evaluationId") {
                p.insert("evaluationId".into(), json!(eval_id));
            }
            Value::Object(p)
        }
        "approve" => {
            let Some(request_id) = text("requestId").filter(|s| !s.is_empty()) else {
                return error_json(StatusCode::BAD_REQUEST, "requestId is required");
            };
            json!({
                "operator": true,
                "requestId": request_id,
                "notes": text("notes").unwrap_or_default(),
            })
        }
        _ => {
            let Some(request_id) = text("requestId").filter(|s| !s.is_empty()) else {
                return error_json(StatusCode::BAD_REQUEST, "requestId is required");
            };
            json!({
                "operator": true,
                "requestId": request_id,
                "reason": text("reason").unwrap_or_else(|| "rejected".into()),
            })
        }
    };

    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
    {
        Ok(client) => client,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "client error"),
    };
    let mut req = client
        .post(format!(
            "{}{}",
            state.python_base.trim_end_matches('/'),
            py_path
        ))
        .json(&payload);
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    let resp = match req.send().await {
        Ok(resp) => resp,
        Err(_) => {
            return error_json(
                StatusCode::SERVICE_UNAVAILABLE,
                "The Python agent runtime is not available.",
            )
        }
    };
    let status = resp.status();
    let value: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let message = value
            .get("detail")
            .and_then(Value::as_str)
            .or_else(|| value.get("error").and_then(Value::as_str))
            .map(str::to_string)
            .unwrap_or_else(|| format!("{} failed", action));
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, &message);
    }
    let success = value
        .get("success")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let status = if success {
        StatusCode::OK
    } else {
        StatusCode::FORBIDDEN
    };
    (status, Json(value)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::post as post_route;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn skill_draft_actions_forward_operator_flag() {
        let received = std::sync::Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));
        let received_clone = received.clone();
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new().route(
            "/skill-drafts/{id}/{action}",
            post_route(
                move |Path((id, action)): Path<(String, String)>, Json(body): Json<Value>| {
                    let received = received_clone.clone();
                    async move {
                        received.lock().await.push(json!({
                            "id": id, "action": action, "body": body
                        }));
                        Json(json!({"success": true, "id": id, "action": action}))
                    }
                },
            ),
        );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });

        let target = be_core::HarnessTarget::from_explicit_url("http://127.0.0.1:1").unwrap();
        let supervisor = PythonSupervisor::new(be_supervisor::SupervisorConfig::probe_only(target));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_harness_api_router(supervisor, format!("http://{py_addr}"));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let ok: Value = client
            .post(format!("{base}/api/skill-drafts/sk1/submit-review"))
            .json(&json!({"reason": "please review", "evaluationId": "ev1"}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(ok["success"], true);
        let rows = received.lock().await.clone();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], "sk1");
        assert_eq!(rows[0]["action"], "submit-review");
        assert_eq!(rows[0]["body"]["operator"], true);
        assert_eq!(rows[0]["body"]["reason"], "please review");
        assert_eq!(rows[0]["body"]["evaluationId"], "ev1");

        let bad = client
            .post(format!("{base}/api/skill-drafts/sk1/approve"))
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        let unknown = client
            .post(format!("{base}/api/skill-drafts/sk1/nope"))
            .send()
            .await
            .unwrap();
        assert_eq!(unknown.status(), StatusCode::NOT_FOUND);
    }
}
