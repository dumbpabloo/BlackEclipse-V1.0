//! Sprint 4 local OS / workspace / git / updates routes for `be-server`.
//!
//! Security invariants:
//! - Strictly rejects path traversal (`..`, rooted paths, drive prefixes).
//! - Blocks direct exposure of protected runtime databases (`jdds.db`,
//!   `agent-memory.db`, `eclipse-memory.db`) and secret files (`.env*`).
//! - Offline-safe: `/api/updates` reads local metadata only (no network probes).

use std::path::{Component, Path, PathBuf};

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use tokio::process::Command;

const PROTECTED_NAMES: &[&str] = &[
    "jdds.db",
    "jdds.db-wal",
    "jdds.db-shm",
    "agent-memory.db",
    "agent-memory.db-wal",
    "agent-memory.db-shm",
    "eclipse-memory.db",
    "eclipse-memory.db-wal",
    "eclipse-memory.db-shm",
];

const IGNORED_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    ".next",
    ".next-desktop-dev",
    "dist",
    "dist-spa",
];

#[derive(Clone)]
pub struct WorkspaceState {
    pub root: PathBuf,
}

#[derive(Debug, Deserialize)]
struct FilesQuery {
    dir: Option<String>,
}

pub fn build_workspace_router(root: PathBuf) -> Router {
    let state = WorkspaceState { root };
    Router::new()
        .route("/api/workspace/health", get(workspace_health))
        .route("/api/workspace/files", get(list_files))
        .route("/api/git/status", get(git_status))
        .route("/api/updates", get(updates_status))
        .with_state(state)
}

pub fn is_protected_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    PROTECTED_NAMES.iter().any(|p| *p == lower)
        || lower == ".env"
        || lower.starts_with(".env.")
}

fn safe_join(root: &Path, rel_raw: &str) -> Option<PathBuf> {
    let clean = rel_raw.trim().trim_start_matches(['/', '\\']);
    if clean.is_empty() {
        return Some(root.to_path_buf());
    }
    let rel = Path::new(clean);
    if rel.components().any(|c| {
        matches!(
            c,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    }) {
        return None;
    }
    if let Some(name) = rel.file_name().and_then(|n| n.to_str()) {
        if is_protected_name(name) {
            return None;
        }
    }
    Some(root.join(rel))
}

async fn workspace_health(State(state): State<WorkspaceState>) -> impl IntoResponse {
    Json(json!({
        "status": "ok",
        "root": state.root,
        "exists": state.root.is_dir(),
    }))
}

async fn list_files(
    State(state): State<WorkspaceState>,
    Query(query): Query<FilesQuery>,
) -> impl IntoResponse {
    let rel = query.dir.unwrap_or_default();
    let Some(target) = safe_join(&state.root, &rel) else {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "PATH_FORBIDDEN" })),
        );
    };
    if !target.is_dir() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "DIR_NOT_FOUND" })),
        );
    }

    let entries = match tokio::task::spawn_blocking(move || -> Result<Vec<serde_json::Value>, ()> {
        let rd = std::fs::read_dir(&target).map_err(|_| ())?;
        let mut out = Vec::new();
        for entry in rd.flatten().take(200) {
            let name = entry.file_name().to_string_lossy().to_string();
            if is_protected_name(&name) || IGNORED_DIRS.iter().any(|d| *d == name) {
                continue;
            }
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            out.push(json!({
                "name": name,
                "kind": if is_dir { "dir" } else { "file" },
            }));
        }
        Ok(out)
    })
    .await
    {
        Ok(Ok(e)) => e,
        _ => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "READ_DIR_FAILED" })),
            );
        }
    };

    (
        StatusCode::OK,
        Json(json!({
            "dir": rel,
            "entries": entries,
        })),
    )
}

async fn git_status(State(state): State<WorkspaceState>) -> impl IntoResponse {
    let mut cmd = Command::new("git");
    cmd.args(["status", "--short", "--branch"])
        .current_dir(&state.root);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }
    match cmd.output().await {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let mut lines = stdout.lines();
            let branch = lines.next().unwrap_or("").to_string();
            let changes: Vec<&str> = lines.collect();
            (
                StatusCode::OK,
                Json(json!({
                    "available": true,
                    "branch": branch,
                    "clean": changes.is_empty(),
                    "changes": changes,
                })),
            )
        }
        Ok(out) => (
            StatusCode::OK,
            Json(json!({
                "available": false,
                "error": String::from_utf8_lossy(&out.stderr).trim().to_string(),
            })),
        ),
        Err(err) => (
            StatusCode::OK,
            Json(json!({
                "available": false,
                "error": err.to_string(),
            })),
        ),
    }
}

async fn updates_status(State(state): State<WorkspaceState>) -> impl IntoResponse {
    let pkg_path = state.root.join("package.json");
    let current_version = tokio::fs::read_to_string(&pkg_path)
        .await
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("version").and_then(|x| x.as_str()).map(String::from))
        .unwrap_or_else(|| "0.0.0".to_string());

    let updates_cfg_present = tokio::fs::try_exists(state.root.join("config").join("updates.json"))
        .await
        .unwrap_or(false);

    Json(json!({
        "currentVersion": current_version,
        "updatesConfigured": updates_cfg_present,
        "offline": true,
        "updateAvailable": false,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn blocks_traversal_and_protected_files() {
        let root = Path::new("C:/workspace");
        assert!(safe_join(root, "../secret.txt").is_none());
        assert!(safe_join(root, "jdds.db").is_none());
        assert!(safe_join(root, ".env.local").is_none());
        assert!(safe_join(root, "src/index.ts").is_some());
    }

    #[tokio::test]
    async fn lists_safe_entries_and_hides_databases() {
        let dir = std::env::temp_dir().join(format!("be-ws-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("README.md"), "# hi").unwrap();
        std::fs::write(dir.join("jdds.db"), "secret").unwrap();
        std::fs::write(dir.join(".env"), "KEY=123").unwrap();
        std::fs::write(dir.join("package.json"), r#"{"version":"0.4.40"}"#).unwrap();

        let app = build_workspace_router(dir.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let files = client
            .get(format!("{base}/api/workspace/files"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        let text = files.to_string();
        assert!(text.contains("README.md"));
        assert!(!text.contains("jdds.db"));
        assert!(!text.contains(".env"));

        let trav = client
            .get(format!("{base}/api/workspace/files?dir=.."))
            .send()
            .await
            .unwrap();
        assert_eq!(trav.status(), StatusCode::FORBIDDEN);

        let upd = client
            .get(format!("{base}/api/updates"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(upd["currentVersion"], "0.4.40");
        assert_eq!(upd["offline"], true);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
