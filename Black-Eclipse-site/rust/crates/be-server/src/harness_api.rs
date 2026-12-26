//! Native harness-adjacent runtime routes:
//! - `POST /api/harness/runtime/restart` — restart the managed Python runtime.
//! - `POST /api/skill-drafts/{id}/{action}` — submit-review / approve / reject
//!   forwarded to the Python runtime with the operator flag derived from the
//!   mutation guard.

use std::path::{Component, Path as FsPath, PathBuf};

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

fn is_safe_segment(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
}

fn resolve_within_root(root: &FsPath, rel: &str) -> Option<PathBuf> {
    let rel_path = FsPath::new(rel);
    if rel_path.is_absolute() {
        return None;
    }
    let mut clean = PathBuf::new();
    for comp in rel_path.components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            _ => return None,
        }
    }
    if clean.as_os_str().is_empty() {
        return None;
    }
    Some(root.join(clean))
}

/// Pure-Rust emergency rollback of a promoted snapshot.
/// Runs inside `be-server` when the Python runtime fails to boot after a
/// self-host restart — zero dependency on Python being alive.
fn restore_promotion_rollback(root: &FsPath, rollback_id: &str) -> Result<usize, String> {
    if !is_safe_segment(rollback_id) {
        return Err("invalid rollbackId".to_string());
    }
    let promo_dir = root
        .join(".black-eclipse")
        .join("promotions")
        .join(rollback_id);
    let manifest_path = promo_dir.join("manifest.json");
    let raw = std::fs::read_to_string(&manifest_path)
        .map_err(|e| format!("unable to read rollback manifest: {e}"))?;
    let manifest: Value =
        serde_json::from_str(&raw).map_err(|e| format!("invalid rollback manifest: {e}"))?;
    let files = manifest
        .get("files")
        .and_then(Value::as_array)
        .ok_or_else(|| "rollback manifest missing files".to_string())?;
    let mut restored = 0usize;
    for entry in files {
        let Some(rel) = entry.get("path").and_then(Value::as_str) else {
            continue;
        };
        let op = entry.get("op").and_then(Value::as_str).unwrap_or("");
        let target = resolve_within_root(root, rel)
            .ok_or_else(|| format!("unsafe rollback path: {rel}"))?;
        if op == "create" {
            if target.exists() {
                std::fs::remove_file(&target)
                    .map_err(|e| format!("failed to remove created file {rel}: {e}"))?;
            }
            restored += 1;
        } else {
            let backup_name = entry
                .get("backup")
                .and_then(Value::as_str)
                .ok_or_else(|| format!("missing backup filename for {rel}"))?;
            if !is_safe_segment(&backup_name.replace('.', "_")) {
                return Err(format!("unsafe backup filename: {backup_name}"));
            }
            let backup_path = promo_dir.join(backup_name);
            let bytes = std::fs::read(&backup_path)
                .map_err(|e| format!("failed to read backup for {rel}: {e}"))?;
            if let Some(parent) = target.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            std::fs::write(&target, bytes)
                .map_err(|e| format!("failed to restore {rel}: {e}"))?;
            restored += 1;
        }
    }
    Ok(restored)
}

async fn restart_runtime(
    State(state): State<HarnessApiState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let parsed: Map<String, Value> = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let rollback_id = parsed
        .get("rollbackId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    state.supervisor.shutdown().await;
    match state.supervisor.ensure().await {
        Ok(_) => Json(json!({
            "success": true,
            "healthy": true,
            "rolledBack": false,
        }))
        .into_response(),
        Err(err) => {
            if let Some(rb_id) = rollback_id {
                let root = std::env::current_dir().unwrap_or_default();
                match restore_promotion_rollback(&root, &rb_id) {
                    Ok(restored_files) => {
                        let recovered = state.supervisor.ensure().await.is_ok();
                        return (
                            if recovered {
                                StatusCode::OK
                            } else {
                                StatusCode::SERVICE_UNAVAILABLE
                            },
                            Json(json!({
                                "success": false,
                                "healthy": false,
                                "rolledBack": true,
                                "recovered": recovered,
                                "restoredFiles": restored_files,
                                "error": err.to_string(),
                            })),
                        )
                            .into_response();
                    }
                    Err(rb_err) => {
                        return (
                            StatusCode::SERVICE_UNAVAILABLE,
                            Json(json!({
                                "success": false,
                                "healthy": false,
                                "rolledBack": false,
                                "rollbackError": rb_err,
                                "error": err.to_string(),
                            })),
                        )
                            .into_response();
                    }
                }
            }
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({
                    "success": false,
                    "healthy": false,
                    "rolledBack": false,
                    "error": err.to_string(),
                })),
            )
                .into_response()
        }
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

    #[test]
    fn pure_rust_rollback_restores_overwritten_and_deletes_created() {
        let dir = std::env::temp_dir().join(format!(
            "be-rollback-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("python/harness")).unwrap();
        std::fs::write(dir.join("python/harness/mod.py"), "broken(").unwrap();
        std::fs::write(dir.join("python/harness/extra.py"), "new").unwrap();

        let promo = dir.join(".black-eclipse/promotions/rb_test_1");
        std::fs::create_dir_all(&promo).unwrap();
        std::fs::write(promo.join("python__harness__mod.py"), "ok = True\n").unwrap();
        std::fs::write(
            promo.join("manifest.json"),
            serde_json::to_string(&json!({
                "rollbackId": "rb_test_1",
                "files": [
                    {"path": "python/harness/mod.py", "op": "overwrite", "backup": "python__harness__mod.py"},
                    {"path": "python/harness/extra.py", "op": "create"}
                ]
            }))
            .unwrap(),
        )
        .unwrap();

        let restored = restore_promotion_rollback(&dir, "rb_test_1").unwrap();
        assert_eq!(restored, 2);
        assert_eq!(
            std::fs::read_to_string(dir.join("python/harness/mod.py")).unwrap(),
            "ok = True\n"
        );
        assert!(!dir.join("python/harness/extra.py").exists());

        // Path traversal rollbackId must be refused.
        assert!(restore_promotion_rollback(&dir, "../escape").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
