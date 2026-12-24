//! Native `/api/git` — thin loopback proxy over the Python runtime's `/git/*`
//! routes, mirroring the former Next route + `src/lib/git/service.ts`.

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Map, Value};

use crate::guard;

#[derive(Clone)]
struct GitState {
    python_base: String,
}

pub fn build_git_router(python_base: impl Into<String>) -> Router {
    Router::new()
        .route("/api/git", get(get_git).post(post_git))
        .with_state(GitState {
            python_base: python_base.into(),
        })
}

struct GitErr {
    unavailable: bool,
    code: String,
    message: String,
}

async fn py_request(
    base: &str,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, GitErr> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| GitErr {
            unavailable: true,
            code: "RUNTIME_UNAVAILABLE".into(),
            message: e.to_string(),
        })?;
    let mut req = client.request(method, format!("{}{}", base.trim_end_matches('/'), path));
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    if let Some(body) = body {
        req = req.json(&body);
    }
    let resp = req.send().await.map_err(|_| GitErr {
        unavailable: true,
        code: "RUNTIME_UNAVAILABLE".into(),
        message: "The Python agent runtime is not available. Install the runtime: npm run setup:python"
            .into(),
    })?;
    let status = resp.status();
    let value: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let detail = value
            .get("detail")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| {
                value
                    .get("detail")
                    .and_then(|d| d.get("message"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .unwrap_or_else(|| format!("runtime HTTP {}", status.as_u16()));
        let code = value
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("GIT_FAILED")
            .to_string();
        return Err(GitErr {
            unavailable: false,
            code,
            message: detail,
        });
    }
    Ok(value)
}

fn error_response(err: GitErr) -> Response {
    if err.unavailable {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({"error": err.message, "code": "RUNTIME_UNAVAILABLE"})),
        )
            .into_response();
    }
    let status = if matches!(err.code.as_str(), "GIT_UNAVAILABLE" | "RUNTIME_UNAVAILABLE") {
        StatusCode::SERVICE_UNAVAILABLE
    } else {
        StatusCode::BAD_REQUEST
    };
    let mut map = Map::new();
    map.insert("error".into(), json!(err.message));
    map.insert("code".into(), json!(err.code));
    (status, Json(Value::Object(map))).into_response()
}

fn status_letter(state: &str) -> &'static str {
    match state {
        "added" => "A",
        "modified" => "M",
        "deleted" => "D",
        "renamed" => "R",
        "copied" => "C",
        "untracked" => "?",
        "conflicted" => "U",
        "typechanged" => "T",
        _ => "M",
    }
}

fn empty_status(reason: &str) -> Value {
    json!({
        "available": false,
        "branch": Value::Null,
        "upstream": Value::Null,
        "ahead": 0,
        "behind": 0,
        "files": [],
        "stagedCount": 0,
        "unstagedCount": 0,
        "untrackedCount": 0,
        "clean": true,
        "reason": reason,
    })
}

async fn engine_status(base: &str) -> Result<Value, GitErr> {
    let info = match py_request(base, reqwest::Method::GET, "/git/info", None).await {
        Ok(v) => v,
        Err(err) => {
            if err.unavailable {
                return Err(err);
            }
            return Ok(empty_status(if err.message.is_empty() {
                "Git is not available here."
            } else {
                &err.message
            }));
        }
    };
    if info.get("is_repository").and_then(Value::as_bool) != Some(true) {
        return Ok(empty_status("This folder is not set up to track versions yet."));
    }
    let body = py_request(base, reqwest::Method::GET, "/git/status", None).await?;
    let s = body.get("status").cloned().unwrap_or_else(|| json!({}));
    let arr = |key: &str| -> Vec<Value> {
        s.get(key)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let staged = arr("staged");
    let unstaged = arr("unstaged");
    let untracked_arr = arr("untracked");
    let mut files = Vec::new();
    for f in &staged {
        files.push(json!({
            "path": f.get("path").cloned().unwrap_or(Value::Null),
            "index": status_letter(f.get("status").and_then(Value::as_str).unwrap_or("")),
            "worktree": " ",
            "staged": true,
        }));
    }
    for f in &unstaged {
        files.push(json!({
            "path": f.get("path").cloned().unwrap_or(Value::Null),
            "index": " ",
            "worktree": status_letter(f.get("status").and_then(Value::as_str).unwrap_or("")),
            "staged": false,
        }));
    }
    for p in &untracked_arr {
        files.push(json!({"path": p, "index": "?", "worktree": "?", "staged": false}));
    }
    let summary = s.get("summary").cloned().unwrap_or_else(|| json!({}));
    let count = |key: &str, fallback: usize| -> usize {
        summary
            .get(key)
            .and_then(Value::as_u64)
            .map(|v| v as usize)
            .unwrap_or(fallback)
    };
    let clean = s
        .get("clean")
        .and_then(Value::as_bool)
        .unwrap_or(files.is_empty());
    Ok(json!({
        "available": true,
        "branch": s.get("branch").cloned().filter(|v| !v.is_null()).unwrap_or(Value::Null),
        "upstream": s.get("upstream").cloned().filter(|v| !v.is_null()).unwrap_or(Value::Null),
        "ahead": s.get("ahead").and_then(Value::as_i64).unwrap_or(0),
        "behind": s.get("behind").and_then(Value::as_i64).unwrap_or(0),
        "files": files,
        "stagedCount": count("staged", staged.len()),
        "unstagedCount": count("unstaged", unstaged.len()),
        "untrackedCount": count("untracked", untracked_arr.len()),
        "clean": clean,
    }))
}

async fn engine_diff(base: &str, staged: bool) -> Result<String, GitErr> {
    let path = if staged { "/git/diff?cached=1" } else { "/git/diff" };
    let body = py_request(base, reqwest::Method::GET, path, None).await?;
    Ok(body
        .get("diff")
        .and_then(|d| d.get("patch"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string())
}

async fn engine_log(base: &str) -> Result<Vec<Value>, GitErr> {
    let body = py_request(base, reqwest::Method::GET, "/git/log?maxCount=15", None).await?;
    Ok(body
        .get("commits")
        .and_then(Value::as_array)
        .map(|commits| {
            commits
                .iter()
                .map(|c| {
                    json!({
                        "hash": c.get("sha").cloned().unwrap_or(Value::Null),
                        "shortHash": c.get("short_sha").cloned().unwrap_or(Value::Null),
                        "subject": c.get("subject").cloned().unwrap_or(Value::Null),
                        "author": c.get("author").cloned().unwrap_or(Value::Null),
                        "date": c.get("date").cloned().unwrap_or(Value::Null),
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

async fn engine_draft(base: &str) -> Result<String, GitErr> {
    let body = py_request(base, reqwest::Method::GET, "/git/draft-message", None).await?;
    Ok(body
        .get("draft")
        .and_then(|d| d.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string())
}

async fn engine_mutation(base: &str, path: &str, payload: Value) -> Result<Value, GitErr> {
    let body = py_request(base, reqwest::Method::POST, path, Some(payload)).await?;
    let outcome = body.get("outcome").cloned().unwrap_or_else(|| json!({}));
    let failed = body.get("success").and_then(Value::as_bool) == Some(false)
        || outcome.get("success").and_then(Value::as_bool) == Some(false);
    if failed {
        let err = outcome.get("error").cloned().unwrap_or_else(|| json!({}));
        return Err(GitErr {
            unavailable: false,
            code: err
                .get("code")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("GIT_FAILED")
                .to_string(),
            message: err
                .get("message")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("The version operation did not complete.")
                .to_string(),
        });
    }
    Ok(outcome)
}

async fn get_git(
    State(state): State<GitState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let action = params
        .get("action")
        .cloned()
        .unwrap_or_else(|| "status".to_string());
    match action.as_str() {
        "status" => match engine_status(&state.python_base).await {
            Ok(status) => Json(json!({"success": true, "status": status})).into_response(),
            Err(err) => error_response(err),
        },
        "diff" => {
            let staged = params.get("staged").map(String::as_str) == Some("1");
            match engine_diff(&state.python_base, staged).await {
                Ok(diff) => Json(json!({"success": true, "diff": diff})).into_response(),
                Err(err) => error_response(err),
            }
        }
        "log" => match engine_log(&state.python_base).await {
            Ok(commits) => Json(json!({"success": true, "commits": commits})).into_response(),
            Err(err) => error_response(err),
        },
        "draft" => match engine_draft(&state.python_base).await {
            Ok(message) => Json(json!({"success": true, "message": message})).into_response(),
            Err(err) => error_response(err),
        },
        _ => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": format!("Unknown action: {action}")})),
        )
            .into_response(),
    }
}

fn paths_from(body: &Map<String, Value>) -> Vec<String> {
    body.get("paths")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

async fn post_git(
    State(state): State<GitState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body: Map<String, Value> = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let action = body.get("action").and_then(Value::as_str).unwrap_or("");
    match action {
        "stage" => {
            let paths = paths_from(&body);
            if paths.is_empty() {
                return error_response(GitErr {
                    unavailable: false,
                    code: "NOTHING_TO_STAGE".into(),
                    message: "No paths to stage.".into(),
                });
            }
            if let Err(err) = engine_mutation(
                &state.python_base,
                "/git/stage",
                json!({"paths": paths}),
            )
            .await
            {
                return error_response(err);
            }
            match engine_status(&state.python_base).await {
                Ok(status) => Json(json!({"success": true, "status": status})).into_response(),
                Err(err) => error_response(err),
            }
        }
        "unstage" => {
            let paths = paths_from(&body);
            if !paths.is_empty() {
                if let Err(err) = engine_mutation(
                    &state.python_base,
                    "/git/unstage",
                    json!({"paths": paths}),
                )
                .await
                {
                    return error_response(err);
                }
            }
            match engine_status(&state.python_base).await {
                Ok(status) => Json(json!({"success": true, "status": status})).into_response(),
                Err(err) => error_response(err),
            }
        }
        "commit" => {
            let message = body
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if message.is_empty() {
                return error_response(GitErr {
                    unavailable: false,
                    code: "EMPTY_MESSAGE".into(),
                    message: "A commit message is required".into(),
                });
            }
            let outcome = match engine_mutation(
                &state.python_base,
                "/git/commit",
                json!({"message": message}),
            )
            .await
            {
                Ok(o) => o,
                Err(err) => return error_response(err),
            };
            let result = outcome.get("result").cloned().unwrap_or_else(|| json!({}));
            let commit = json!({
                "hash": result.get("commit").and_then(Value::as_str).unwrap_or(""),
                "subject": result.get("summary").and_then(Value::as_str).unwrap_or("").trim(),
            });
            match engine_status(&state.python_base).await {
                Ok(status) => {
                    Json(json!({"success": true, "commit": commit, "status": status}))
                        .into_response()
                }
                Err(err) => error_response(err),
            }
        }
        "push" => {
            let set_upstream = body.get("setUpstream").and_then(Value::as_bool) == Some(true);
            let outcome = match engine_mutation(
                &state.python_base,
                "/git/push",
                json!({"setUpstream": set_upstream}),
            )
            .await
            {
                Ok(o) => o,
                Err(err) => return error_response(err),
            };
            let result = outcome.get("result").cloned().unwrap_or_else(|| json!({}));
            let push = json!({
                "branch": result.get("branch").and_then(Value::as_str).unwrap_or(""),
                "output": result.get("output").and_then(Value::as_str).unwrap_or(""),
            });
            match engine_status(&state.python_base).await {
                Ok(status) => {
                    Json(json!({"success": true, "push": push, "status": status})).into_response()
                }
                Err(err) => error_response(err),
            }
        }
        _ => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": format!("Unknown action: {action}")})),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::post as post_route;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn git_actions_proxy_to_python_runtime() {
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new()
            .route("/git/info", get(|| async { Json(json!({"is_repository": true})) }))
            .route(
                "/git/status",
                get(|| async {
                    Json(json!({
                        "status": {
                            "branch": "main", "upstream": "origin/main", "ahead": 1, "behind": 0,
                            "staged": [{"path": "a.ts", "status": "modified"}],
                            "unstaged": [{"path": "b.ts", "status": "deleted"}],
                            "untracked": ["c.ts"], "clean": false,
                            "summary": {"staged": 1, "unstaged": 1, "untracked": 1}
                        }
                    }))
                }),
            )
            .route("/git/diff", get(|| async { Json(json!({"diff": {"patch": "PATCH"}})) }))
            .route(
                "/git/log",
                get(|| async {
                    Json(json!({"commits": [{"sha": "abc", "short_sha": "abc", "subject": "msg", "author": "me", "date": "t"}]}))
                }),
            )
            .route(
                "/git/stage",
                post_route(|| async {
                    Json(json!({"success": true, "outcome": {"success": true, "result": {}}}))
                }),
            )
            .route(
                "/git/commit",
                post_route(|| async {
                    Json(json!({"success": true, "outcome": {"success": true, "result": {"commit": "abc", "summary": "msg"}}}))
                }),
            );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_git_router(format!("http://{py_addr}"));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let status: Value = client
            .get(format!("{base}/api/git?action=status"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(status["status"]["branch"], "main");
        assert_eq!(status["status"]["files"][0]["index"], "M");
        assert_eq!(status["status"]["files"][2]["index"], "?");
        assert_eq!(status["status"]["stagedCount"], 1);

        let diff: Value = client
            .get(format!("{base}/api/git?action=diff&staged=1"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(diff["diff"], "PATCH");

        let log: Value = client
            .get(format!("{base}/api/git?action=log"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(log["commits"][0]["hash"], "abc");

        let staged: Value = client
            .post(format!("{base}/api/git"))
            .json(&json!({"action": "stage", "paths": ["a.ts"]}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(staged["success"], true);
        assert_eq!(staged["status"]["available"], true);

        let committed: Value = client
            .post(format!("{base}/api/git"))
            .json(&json!({"action": "commit", "message": "msg"}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(committed["commit"]["hash"], "abc");
        assert_eq!(committed["commit"]["subject"], "msg");

        let empty = client
            .post(format!("{base}/api/git"))
            .json(&json!({"action": "stage", "paths": []}))
            .send()
            .await
            .unwrap();
        assert_eq!(empty.status(), StatusCode::BAD_REQUEST);

        let unknown = client
            .get(format!("{base}/api/git?action=nope"))
            .send()
            .await
            .unwrap();
        assert_eq!(unknown.status(), StatusCode::BAD_REQUEST);
    }
}
