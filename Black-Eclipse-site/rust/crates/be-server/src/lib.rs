//! Unified loopback Axum server for BlackEclipse (Phase 5).
//!
//! Composes:
//! - `be-secrets` (`/api/provider-keys`, `/api/auth/me`)
//! - `be-db` (`/api/db/health`, `/api/db/markets`, `/api/db/quote/{symbol}`, `/api/db/indices`)
//! - `be-proxy` (`/health`, Python SSE proxy + optional strangler-fig Next.js fallback)
//! - Optional static Vite SPA serving from `dist-spa/` with path-traversal protection.

pub mod settings;
pub mod workspace;

use std::path::{Component, Path, PathBuf};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use be_proxy::{build_health_router, build_proxy_router, forward_request, ProxyConfig, ProxyState};
use be_secrets::SecretVault;
use be_supervisor::PythonSupervisor;
use serde_json::json;

/// Options for assembling the composed Axum application.
#[derive(Clone)]
pub struct ServerDeps {
    pub db: Option<JddsDb>,
    pub vault: SecretVault,
    pub supervisor: PythonSupervisor,
    pub operator_token: Option<String>,
    pub fallback_base_url: Option<String>,
    pub spa_dir: Option<PathBuf>,
    pub workspace_root: Option<PathBuf>,
}

/// Build the unified Axum router.
///
/// Route precedence:
/// 1. Native Rust API slices (`be-secrets`, `be-db`).
/// 2. Explicit `/health`.
/// 3. For non-`/api/*` requests when `spa_dir` is set: static Vite assets
///    with safe `index.html` SPA fallback.
/// 4. Python SSE proxy + strangler-fig fallback for unported `/api/*` requests.
pub fn build_app(deps: ServerDeps) -> Router {
    let include_aliases = deps.fallback_base_url.is_none()
        || matches!(
            std::env::var("BE_ENABLE_NATIVE_API_ALIASES").ok().as_deref(),
            Some("1" | "true" | "TRUE")
        );

    let mut app = Router::new().route("/api/health", get(health_handler));

    if include_aliases {
        app = app.merge(be_secrets::routes::build_secrets_router(deps.vault.clone()));
    }

    if let Some(db) = deps.db {
        if include_aliases {
            app = app.merge(settings::build_settings_router(db.clone(), deps.vault));
        }
        app = app.merge(be_db::routes::build_db_router_with_aliases(db, include_aliases));
    }

    if include_aliases {
        if let Some(ws_root) = deps.workspace_root {
            app = app.merge(workspace::build_workspace_router(ws_root));
        }
    }

    let proxy_cfg = ProxyConfig::new(deps.supervisor.target().base_url.clone())
        .with_operator_token(deps.operator_token)
        .with_fallback(deps.fallback_base_url)
        .with_supervisor(deps.supervisor);

    if let Some(spa_dir) = deps.spa_dir {
        let proxy_state = ProxyState::new(proxy_cfg);
        let health = build_health_router(proxy_state.clone());
        let fallback = Router::new()
            .fallback(spa_or_proxy_fallback)
            .with_state(FallbackState {
                spa_dir,
                proxy: proxy_state,
            });
        app.merge(health).merge(fallback)
    } else {
        app.merge(build_proxy_router(proxy_cfg))
    }
}

/// Cheap process-identity/liveness endpoint matching `src/app/api/health/route.ts`.
/// The Tauri shell watchdog probes this route every 15 s with a 3 s timeout, so it
/// must never touch the network or the Python sidecar.
fn app_version() -> &'static str {
    static VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    VERSION.get_or_init(|| {
        serde_json::from_str::<serde_json::Value>(include_str!("../../../../package.json"))
            .ok()
            .and_then(|v| v.get("version").and_then(|s| s.as_str()).map(str::to_string))
            .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string())
    })
}

async fn health_handler() -> impl IntoResponse {
    let mut resp = Json(json!({
        "ok": true,
        "app": "black-eclipse",
        "version": app_version(),
    }))
    .into_response();
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp.headers_mut()
        .insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    resp
}

#[derive(Clone)]
struct FallbackState {
    spa_dir: PathBuf,
    proxy: ProxyState,
}

async fn spa_or_proxy_fallback(State(state): State<FallbackState>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    let is_api = path == "/api" || path.starts_with("/api/");

    if !is_api {
        if let Some(resp) = serve_spa_asset(&state.spa_dir, &path).await {
            return resp;
        }
        return (
            StatusCode::NOT_FOUND,
            axum::Json(json!({ "error": "NOT_FOUND", "path": path })),
        )
            .into_response();
    }

    forward_request(&state.proxy, req).await
}

async fn serve_spa_asset(spa_dir: &Path, request_path: &str) -> Option<Response> {
    let clean = request_path.trim_start_matches('/');
    if !clean.is_empty() {
        let rel = Path::new(clean);
        // Reject traversal segments or rooted paths.
        if rel
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
        {
            return None;
        }
        let candidate = spa_dir.join(rel);
        if candidate.is_file() {
            let bytes = tokio::fs::read(&candidate).await.ok()?;
            return Some(bytes_response(bytes, content_type_for(&candidate)));
        }
        // Unknown asset with an explicit file extension stays a 404 (not index.html).
        if rel.extension().is_some() {
            return None;
        }
    }

    let index = spa_dir.join("index.html");
    let bytes = tokio::fs::read(&index).await.ok()?;
    Some(bytes_response(bytes, "text/html; charset=utf-8"))
}

fn bytes_response(bytes: Vec<u8>, content_type: &'static str) -> Response {
    let mut resp = Response::new(Body::from(bytes));
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    resp
}

fn content_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use axum::Json;
    use be_core::HarnessTarget;
    use be_secrets::MemorySecretStore;
    use be_supervisor::SupervisorConfig;
    use std::sync::Arc;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn unified_server_handles_secrets_spa_and_python_proxy() {
        // Mock Python upstream.
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new()
            .route("/health", get(|| async { Json(json!({ "status": "ok" })) }))
            .route(
                "/security/ping",
                get(|| async { Json(json!({ "from": "python-sidecar" })) }),
            );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });

        // Temporary SPA directory with index.html.
        let spa_dir = std::env::temp_dir().join(format!("be-server-spa-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&spa_dir);
        std::fs::create_dir_all(&spa_dir).unwrap();
        std::fs::write(spa_dir.join("index.html"), "<html><body>BlackEclipse SPA</body></html>")
            .unwrap();

        let target = HarnessTarget::from_explicit_url(&format!("http://{py_addr}")).unwrap();
        let supervisor = PythonSupervisor::new(SupervisorConfig::probe_only(target));
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));

        let app = build_app(ServerDeps {
            db: None,
            vault,
            supervisor,
            operator_token: None,
            fallback_base_url: None,
            spa_dir: Some(spa_dir.clone()),
            workspace_root: None,
        });

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        // 1. /health reports Rust + Python status.
        let health = client
            .get(format!("{base}/health"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(health["rust"], "ok");
        assert_eq!(health["python"]["state"], "healthy");

        // 1b. Native Rust /api/health matches the Next liveness contract so the
        // desktop shell watchdog works with the Rust front door.
        let health_api = client
            .get(format!("{base}/api/health"))
            .send()
            .await
            .unwrap();
        assert_eq!(health_api.status(), StatusCode::OK);
        assert_eq!(
            health_api.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        let health_api = health_api.json::<serde_json::Value>().await.unwrap();
        assert_eq!(health_api["ok"], true);
        assert_eq!(health_api["app"], "black-eclipse");
        assert!(!health_api["version"].as_str().unwrap_or("").is_empty());

        // 2. Native Rust /api/auth/me works.
        let me = client
            .get(format!("{base}/api/auth/me"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(me["mode"], "local-desktop");

        // 3. Python route strips `/api` and proxies cleanly to FastAPI.
        let py = client
            .get(format!("{base}/api/security/ping"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(py["from"], "python-sidecar");

        // 4. SPA serves index.html.
        let spa = client
            .get(format!("{base}/"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(spa.contains("BlackEclipse SPA"));

        // 5. Path traversal attempt is blocked.
        let trav = client
            .get(format!("{base}/../Cargo.toml"))
            .send()
            .await
            .unwrap();
        assert_eq!(trav.status(), StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&spa_dir);
    }
}
