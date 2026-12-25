//! Native desktop control routes:
//! - `POST /api/harness/desktop/preview` — launch the Dev preview channel.
//! - `POST /api/harness/desktop/refresh` — trigger the Stable desktop rebuild/refresh.
//!
//! Transitional: these spawn the existing Node orchestration scripts until the
//! Tauri bootstrap hosts the same lifecycle natively.

use std::process::{Command, Stdio};

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::json;

use crate::guard;

#[derive(Clone)]
struct DesktopControlState {
    root: std::path::PathBuf,
}

pub fn build_desktop_control_router(root: std::path::PathBuf) -> Router {
    Router::new()
        .route("/api/harness/desktop/preview", post(preview))
        .route("/api/harness/desktop/refresh", post(refresh))
        .with_state(DesktopControlState { root })
}

pub(crate) fn node_bin() -> String {
    std::env::var("BE_NODE_BIN")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "node".to_string())
}

fn spawn_script(state: &DesktopControlState, script: &str) -> Result<(), String> {
    let path = state.root.join("scripts").join(script);
    let mut cmd = Command::new(node_bin());
    cmd.arg(&path)
        .current_dir(&state.root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        cmd.creation_flags(0x0000_0008 | 0x0000_0200);
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

async fn preview(State(state): State<DesktopControlState>, headers: HeaderMap) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let script = state.root.join("scripts").join("desktop-dev.js");
    if !script.exists() {
        return (
            StatusCode::NOT_IMPLEMENTED,
            Json(json!({
                "success": false,
                "error": "dev preview launcher (scripts/desktop-dev.js) is retired in the Node-free Rust build; use `npm run vite:dev` or `npm run desktop:live`"
            })),
        )
            .into_response();
    }
    match spawn_script(&state, "desktop-dev.js") {
        Ok(_) => Json(json!({
            "success": true,
            "url": "http://127.0.0.1:3101",
            "status": "launching",
        }))
        .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"success": false, "error": format!("failed to launch dev preview: {err}")})),
        )
            .into_response(),
    }
}

async fn refresh(State(state): State<DesktopControlState>, headers: HeaderMap) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    match spawn_script(&state, "desktop-refresh.js") {
        Ok(_) => Json(json!({"success": true, "status": "rebuilding"})).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"success": false, "error": format!("failed to start desktop refresh: {err}")})),
        )
            .into_response(),
    }
}
