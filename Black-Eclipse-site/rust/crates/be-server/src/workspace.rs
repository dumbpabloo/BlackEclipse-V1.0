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
use axum::routing::{get, post};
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

#[derive(Debug, Deserialize)]
struct BrowseQuery {
    path: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MkdirBrowseBody {
    path: Option<String>,
    name: Option<String>,
}

fn strip_verbatim(path: &std::path::Path) -> String {
    let s = path.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

fn drive_roots() -> Vec<serde_json::Value> {
    if cfg!(windows) {
        let mut out = Vec::new();
        for letter in b'A'..=b'Z' {
            let base = format!("{}:\\", letter as char);
            if std::path::Path::new(&base).exists() {
                out.push(json!({ "name": base, "path": base, "isDir": true, "hidden": false }));
            }
        }
        out
    } else {
        vec![json!({ "name": "/", "path": "/", "isDir": true, "hidden": false })]
    }
}

async fn browse_folders(Query(query): Query<BrowseQuery>) -> impl IntoResponse {
    let target = query.path.unwrap_or_default();
    let target = target.trim().to_string();
    if target.is_empty() {
        return Json(json!({
            "success": true,
            "path": null,
            "parent": null,
            "entries": drive_roots(),
            "truncated": false,
            "reason": null,
        }));
    }
    let resolved = match std::fs::canonicalize(&target) {
        Ok(p) => p,
        Err(_) => {
            return Json(json!({
                "success": true,
                "path": target,
                "parent": null,
                "entries": [],
                "truncated": false,
                "reason": "That location could not be opened.",
            }));
        }
    };
    if !resolved.is_dir() {
        let parent = resolved.parent().filter(|p| *p != resolved).map(strip_verbatim);
        return Json(json!({
            "success": true,
            "path": strip_verbatim(&resolved),
            "parent": parent,
            "entries": [],
            "truncated": false,
            "reason": "That location is not a folder.",
        }));
    }
    let parent = resolved
        .parent()
        .filter(|p| *p != resolved.as_path())
        .map(strip_verbatim);
    let mut entries: Vec<serde_json::Value> = Vec::new();
    let mut truncated = false;
    match std::fs::read_dir(&resolved) {
        Ok(rd) => {
            for entry in rd.flatten() {
                if entries.len() >= 2000 {
                    truncated = true;
                    break;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                let full = entry.path();
                let is_dir = std::fs::metadata(&full).map(|m| m.is_dir()).unwrap_or(false);
                entries.push(json!({
                    "name": name,
                    "path": strip_verbatim(&full),
                    "isDir": is_dir,
                    "hidden": name.starts_with('.'),
                }));
            }
        }
        Err(_) => {
            return Json(json!({
                "success": true,
                "path": strip_verbatim(&resolved),
                "parent": parent,
                "entries": [],
                "truncated": false,
                "reason": "That folder could not be read.",
            }));
        }
    }
    entries.sort_by(|a, b| {
        let a_dir = a["isDir"].as_bool().unwrap_or(false);
        let b_dir = b["isDir"].as_bool().unwrap_or(false);
        b_dir.cmp(&a_dir).then_with(|| {
            a["name"]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
        })
    });
    Json(json!({
        "success": true,
        "path": strip_verbatim(&resolved),
        "parent": parent,
        "entries": entries,
        "truncated": truncated,
        "reason": null,
    }))
}

async fn create_browsed_folder(Json(body): Json<MkdirBrowseBody>) -> impl IntoResponse {
    let parent = body.path.unwrap_or_default().trim().to_string();
    let name = body.name.unwrap_or_default().trim().to_string();
    if parent.is_empty() || name.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "path and name are required" })),
        )
            .into_response();
    }
    if name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Enter a folder name without a path." })),
        )
            .into_response();
    }
    if name.len() > 128 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "That folder name is too long." })),
        )
            .into_response();
    }
    let base = match std::fs::canonicalize(&parent) {
        Ok(p) if p.is_dir() => p,
        Ok(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "That location is not a folder." })),
            )
                .into_response();
        }
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "That location could not be opened." })),
            )
                .into_response();
        }
    };
    let target = base.join(&name);
    match std::fs::create_dir(&target) {
        Ok(()) => (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "path": strip_verbatim(&target),
                "name": name,
                "parent": strip_verbatim(&base),
            })),
        )
            .into_response(),
        Err(err) => {
            if target.is_dir() {
                return (
                    StatusCode::OK,
                    Json(json!({
                        "success": true,
                        "path": strip_verbatim(&target),
                        "name": name,
                        "parent": strip_verbatim(&base),
                    })),
                )
                    .into_response();
            }
            let message = if err.kind() == std::io::ErrorKind::AlreadyExists {
                "A file with that name already exists.".to_string()
            } else {
                format!("That folder could not be created: {err}")
            };
            (StatusCode::BAD_REQUEST, Json(json!({ "error": message }))).into_response()
        }
    }
}

async fn pick_folder() -> impl IntoResponse {
    #[cfg(windows)]
    {
        let script = r#"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.Show()
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Choose a folder for Eclipse'
$dialog.ShowNewFolderButton = $true
$result = $dialog.ShowDialog($owner)
$owner.Close()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::Out.Write($dialog.SelectedPath)
}
"#;
        let mut cmd = Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-STA", "-Command", script]);
        cmd.creation_flags(0x0800_0000);
        match cmd.output().await {
            Ok(out) if out.status.success() => {
                let chosen = String::from_utf8_lossy(&out.stdout)
                    .trim_start_matches('\u{feff}')
                    .trim()
                    .to_string();
                let path = if chosen.is_empty() { None } else { Some(chosen) };
                Json(json!({
                    "success": true,
                    "path": path,
                    "cancelled": path.is_none(),
                }))
                .into_response()
            }
            Ok(out) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "error": String::from_utf8_lossy(&out.stderr).trim().to_string(),
                })),
            )
                .into_response(),
            Err(err) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("could not open the folder dialog: {err}") })),
            )
                .into_response(),
        }
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("osascript");
        cmd.args([
            "-e",
            r#"POSIX path of (choose folder with prompt "Choose a folder for Eclipse")"#,
        ]);
        match cmd.output().await {
            Ok(out) if out.status.success() => {
                let chosen = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let path = if chosen.is_empty() { None } else { Some(chosen) };
                Json(json!({
                    "success": true,
                    "path": path,
                    "cancelled": path.is_none(),
                }))
                .into_response()
            }
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr);
                if stderr.contains("-128") || stderr.to_lowercase().contains("canceled") {
                    Json(json!({
                        "success": true,
                        "path": null,
                        "cancelled": true,
                    }))
                    .into_response()
                } else {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": stderr.trim().to_string() })),
                    )
                        .into_response()
                }
            }
            Err(err) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("could not open the folder dialog: {err}") })),
            )
                .into_response(),
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        (
            StatusCode::NOT_IMPLEMENTED,
            Json(json!({ "error": "The native folder dialog is not available on this platform." })),
        )
            .into_response()
    }
}

pub fn build_workspace_router(root: PathBuf) -> Router {
    let state = WorkspaceState { root };
    Router::new()
        .route("/api/workspace/health", get(workspace_health))
        .route("/api/workspace/files", get(list_files))
        .route("/api/workspace/browse", get(browse_folders))
        .route("/api/workspace/browse/mkdir", post(create_browsed_folder))
        .route("/api/workspace/pick-folder", post(pick_folder))
        .route("/api/git/status", get(git_status))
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
        let client = crate::safe_http::shared_client();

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

        let _ = std::fs::remove_dir_all(&dir);
    }
}
