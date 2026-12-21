//! Zero-buffering HTTP/SSE reverse proxy for BlackEclipse.
//!
//! Security & routing invariants:
//! - Only TRUE passthrough Python prefixes are forwarded directly to FastAPI.
//!   `/api/harness/*` is intentionally excluded because those Next.js routes
//!   perform payload assembly before calling Python; they stay on fallback
//!   until individually ported.
//! - Strips the `/api` prefix before forwarding to Python FastAPI
//!   (`/api/security/status` -> `/security/status`, `/api/ledger/*` -> `/ledger/*`).
//! - Calls `supervisor.ensure().await` lazily before forwarding so
//!   `BE_AUTO_SPAWN_PYTHON=1` actually starts the Python sidecar on demand.
//! - Injects `X-Harness-Operator` ONLY toward the trusted Python upstream.
//! - Tracks every legacy fallback hit in `fallback_hits` (exposed on `/health`).

use std::borrow::Cow;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_supervisor::{PythonSupervisor, RuntimeState};
use futures_util::TryStreamExt;
use serde_json::json;

/// One verified `/api/*` -> Python FastAPI passthrough rule.
///
/// The table is compiled into the binary from `rust/route-parity.json` so the
/// Rust proxy and `scripts/rust-migration-status.js` share one source of truth.
/// A rule only lands here after confirming the Next route is a pure passthrough
/// (or has an explicit `exact`/`strip` + `prepend` rewrite). Groups with custom
/// payload assembly (`/api/harness`, `/api/evolution`, `/api/bots`,
/// `/api/evaluations`, ...) stay on fallback until individually ported.
#[derive(Debug, Clone, serde::Deserialize)]
struct RouteRule {
    prefix: String,
    /// Exact upstream path when the request is the bare prefix.
    #[serde(default)]
    exact: Option<String>,
    /// Optional prefix stripped before `prepend` (defaults to stripping `/api`).
    #[serde(default)]
    strip: Option<String>,
    /// Optional replacement prefix for the stripped path.
    #[serde(default)]
    prepend: Option<String>,
    /// Exact request paths (or path prefixes ending with `/*`) that must NOT
    /// be proxied to Python even though they match `prefix`.
    #[serde(default)]
    exclude: Vec<String>,
}

#[derive(Debug, serde::Deserialize)]
struct RouteTable {
    python: Vec<RouteRule>,
}

fn route_table() -> &'static [RouteRule] {
    static TABLE: std::sync::OnceLock<Vec<RouteRule>> = std::sync::OnceLock::new();
    TABLE.get_or_init(|| {
        let parsed: RouteTable = serde_json::from_str(include_str!("../../../route-parity.json"))
            .expect("rust/route-parity.json must be valid JSON");
        parsed.python
    })
}

fn rule_matches_prefix(prefix: &str, path: &str) -> bool {
    path == prefix || path.starts_with(&format!("{prefix}/"))
}

fn rule_excluded(rule: &RouteRule, path: &str) -> bool {
    rule.exclude.iter().any(|ex| {
        if let Some(prefix) = ex.strip_suffix("/*") {
            path == prefix || path.starts_with(&format!("{prefix}/"))
        } else {
            path == ex
        }
    })
}

fn matching_rule(path: &str) -> Option<&'static RouteRule> {
    route_table().iter().find(|rule| {
        rule_matches_prefix(&rule.prefix, path) && !rule_excluded(rule, path)
    })
}

/// Returns true when a request path is a verified direct passthrough to Python FastAPI.
pub fn is_python_route(path: &str) -> bool {
    matching_rule(path).is_some()
}

/// Rewrite a frontend `/api/*` path to the exact path mounted on Python FastAPI:
/// - `/api/ml/*`   -> `/ml/v1/*`
/// - `/api/advisory` (bare) -> `/advisory/decisions`
/// - `/api/canvas` (bare) -> `/canvas/artifacts`
/// - `/api/agent-presets/*` -> `/agents/*`
/// - all other verified prefixes -> strip leading `/api`
pub fn python_upstream_path(path: &str) -> Cow<'_, str> {
    let Some(rule) = matching_rule(path) else {
        return Cow::Borrowed(path.strip_prefix("/api").unwrap_or(path));
    };
    if let Some(exact) = rule.exact.as_deref() {
        if path == rule.prefix {
            return Cow::Borrowed(exact);
        }
    }
    if let (Some(strip), Some(prepend)) = (rule.strip.as_deref(), rule.prepend.as_deref()) {
        let rest = path.strip_prefix(strip).unwrap_or(path);
        if rest.is_empty() {
            return Cow::Borrowed(prepend);
        }
        if rest.starts_with('/') {
            return Cow::Owned(format!("{prepend}{rest}"));
        }
        return Cow::Owned(format!("{prepend}/{rest}"));
    }
    Cow::Borrowed(path.strip_prefix("/api").unwrap_or(path))
}

#[derive(Clone)]
pub struct ProxyConfig {
    pub python_base_url: String,
    pub operator_token: Option<String>,
    /// Optional Next.js fallback server used during incremental migration.
    pub fallback_base_url: Option<String>,
    pub supervisor: Option<PythonSupervisor>,
}

impl ProxyConfig {
    pub fn new(python_base_url: impl Into<String>) -> Self {
        Self {
            python_base_url: python_base_url.into().trim_end_matches('/').to_string(),
            operator_token: None,
            fallback_base_url: None,
            supervisor: None,
        }
    }

    pub fn with_operator_token(mut self, token: Option<String>) -> Self {
        self.operator_token = token.filter(|s| !s.trim().is_empty());
        self
    }

    pub fn with_fallback(mut self, fallback: Option<String>) -> Self {
        self.fallback_base_url = fallback
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());
        self
    }

    pub fn with_supervisor(mut self, supervisor: PythonSupervisor) -> Self {
        self.supervisor = Some(supervisor);
        self
    }
}

#[derive(Clone)]
pub struct ProxyState {
    config: Arc<ProxyConfig>,
    client: reqwest::Client,
    /// Counts every request that fell through to the legacy Next.js server.
    /// Final cutover requires this to stay at 0 during desktop smoke runs.
    fallback_hits: Arc<AtomicU64>,
}

impl ProxyState {
    pub fn new(config: ProxyConfig) -> Self {
        let client = reqwest::Client::builder()
            // Fail fast on dead sockets without capping long-lived SSE streams.
            .connect_timeout(Duration::from_secs(3))
            .build()
            .expect("reqwest streaming client");
        Self {
            config: Arc::new(config),
            client,
            fallback_hits: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn fallback_hits(&self) -> u64 {
        self.fallback_hits.load(Ordering::Relaxed)
    }
}

/// Build an Axum router with `/health` and the strangler-fig proxy fallback.
pub fn build_proxy_router(config: ProxyConfig) -> Router {
    let state = ProxyState::new(config);
    Router::new()
        .route("/health", get(health_handler))
        .fallback(proxy_handler)
        .with_state(state)
}

/// Forward a single request directly through the proxy without router `oneshot`.
pub async fn forward_request(state: &ProxyState, req: Request) -> Response {
    proxy_handler(State(state.clone()), req).await
}

/// Build only the `/health` route so callers can compose their own fallback.
pub fn build_health_router(state: ProxyState) -> Router {
    Router::new()
        .route("/health", get(health_handler))
        .with_state(state)
}

async fn health_handler(State(state): State<ProxyState>) -> impl IntoResponse {
    let python = if let Some(sup) = state.config.supervisor.as_ref() {
        let snap = sup.status().await;
        json!({
            "state": snap.state,
            "base_url": snap.base_url,
            "remote": snap.remote,
            "managed_pid": snap.managed_pid,
        })
    } else {
        json!({
            "state": RuntimeState::Healthy,
            "base_url": state.config.python_base_url,
            "note": "no supervisor attached",
        })
    };

    Json(json!({
        "status": "ok",
        "rust": "ok",
        "mode": "strangler-fig",
        "fallback_configured": state.config.fallback_base_url.is_some(),
        "fallback_hits": state.fallback_hits(),
        "python": python,
    }))
}

async fn proxy_handler(State(state): State<ProxyState>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    let query = req
        .uri()
        .query()
        .map(|q| format!("?{q}"))
        .unwrap_or_default();

    let to_python = is_python_route(&path);
    let (upstream_base, upstream_path) = if to_python {
        // Ensure managed Python sidecar is running before forwarding (no-op if cached/healthy).
        if let Some(sup) = state.config.supervisor.as_ref() {
            if let Err(err) = sup.ensure().await {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(json!({
                        "error": "RUNTIME_UNAVAILABLE",
                        "upstream": state.config.python_base_url,
                        "detail": err.to_string(),
                    })),
                )
                    .into_response();
            }
        }
        (
            state.config.python_base_url.as_str(),
            python_upstream_path(&path),
        )
    } else if let Some(fallback) = state.config.fallback_base_url.as_deref() {
        state.fallback_hits.fetch_add(1, Ordering::Relaxed);
        tracing::warn!(method = %req.method(), path = %path, "strangler-fig fallback to legacy Next.js server");
        (fallback, Cow::Borrowed(path.as_str()))
    } else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({
                "error": "ROUTE_NOT_PORTED",
                "path": path,
            })),
        )
            .into_response();
    };

    let target_url = format!("{upstream_base}{upstream_path}{query}");
    let method = req.method().clone();
    let req_headers = req.headers().clone();

    let body_bytes = match axum::body::to_bytes(req.into_body(), 16 * 1024 * 1024).await {
        Ok(b) => b,
        Err(err) => {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({ "error": "REQUEST_BODY_ERROR", "detail": err.to_string() })),
            )
                .into_response();
        }
    };

    let mut upstream_req = state.client.request(method, &target_url);
    for (name, value) in &req_headers {
        if is_hop_by_hop(name.as_str()) || name == header::HOST {
            continue;
        }
        upstream_req = upstream_req.header(name, value);
    }

    // Only inject the operator secret toward the trusted Python harness sidecar.
    if to_python {
        if let Some(tok) = state.config.operator_token.as_deref() {
            if let Ok(hv) = HeaderValue::from_str(tok) {
                upstream_req = upstream_req.header("X-Harness-Operator", hv);
            }
        }
    }

    if !body_bytes.is_empty() {
        upstream_req = upstream_req.body(body_bytes);
    }

    let upstream_resp = match upstream_req.send().await {
        Ok(r) => r,
        Err(err) => {
            let code = if to_python {
                "RUNTIME_UNAVAILABLE"
            } else {
                "FALLBACK_UNAVAILABLE"
            };
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({
                    "error": code,
                    "upstream": upstream_base,
                    "detail": err.to_string(),
                })),
            )
                .into_response();
        }
    };

    let status = upstream_resp.status();
    let mut out_headers = HeaderMap::new();
    for (name, value) in upstream_resp.headers() {
        if is_hop_by_hop(name.as_str()) {
            continue;
        }
        out_headers.insert(name.clone(), value.clone());
    }

    // Zero-buffering stream: SSE chunks are forwarded as soon as reqwest yields them.
    let stream = upstream_resp.bytes_stream().map_err(std::io::Error::other);
    let body = Body::from_stream(stream);

    let mut response = Response::new(body);
    *response.status_mut() = status;
    *response.headers_mut() = out_headers;
    response
}

fn is_hop_by_hop(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
            | "content-length"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::Request;
    use axum::response::sse::{Event, KeepAlive, Sse};
    use axum::routing::{any, get};
    use std::convert::Infallible;
    use tokio::net::TcpListener;

    async fn start_server(app: Router) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    #[test]
    fn classifies_python_and_rewrites_verified_paths() {
        assert!(is_python_route("/api/security/status"));
        assert!(is_python_route("/api/ledger/trial-balance"));
        assert!(is_python_route("/api/ml/models"));
        assert!(is_python_route("/api/advisory"));
        assert_eq!(python_upstream_path("/api/security/status"), "/security/status");
        assert_eq!(python_upstream_path("/api/ledger/trial-balance"), "/ledger/trial-balance");
        assert_eq!(python_upstream_path("/api/ml"), "/ml/v1");
        assert_eq!(python_upstream_path("/api/ml/models"), "/ml/v1/models");
        assert_eq!(python_upstream_path("/api/advisory"), "/advisory/decisions");
        assert_eq!(python_upstream_path("/api/advisory/d1"), "/advisory/d1");
        // Newly verified pure passthroughs from rust/route-parity.json.
        assert!(is_python_route("/api/conversations/abc"));
        assert_eq!(python_upstream_path("/api/conversations/abc"), "/conversations/abc");
        assert!(is_python_route("/api/tasks/t1/start"));
        assert_eq!(python_upstream_path("/api/tasks/t1/start"), "/tasks/t1/start");
        assert!(is_python_route("/api/eclipse-memory/overview"));
        assert_eq!(python_upstream_path("/api/eclipse-memory/overview"), "/eclipse-memory/overview");
        assert!(is_python_route("/api/artifacts/a1/download"));
        assert!(is_python_route("/api/chart-tools/layout"));
        assert!(is_python_route("/api/channels/webhook/discord"));
        assert!(is_python_route("/api/ui/blueprints"));
        assert_eq!(python_upstream_path("/api/agent-presets/p1"), "/agents/p1");
        assert_eq!(python_upstream_path("/api/agent-presets"), "/agents");
        assert_eq!(python_upstream_path("/api/canvas"), "/canvas/artifacts");
        assert_eq!(python_upstream_path("/api/canvas/a1"), "/canvas/a1");
        assert!(is_python_route("/api/harness/plugins/registry"));
        assert_eq!(python_upstream_path("/api/harness/plugins"), "/plugins");
        assert_eq!(
            python_upstream_path("/api/harness/plugins/registry"),
            "/plugins/registry"
        );
        assert_eq!(
            python_upstream_path("/api/harness/notebook/cells/c1/run"),
            "/notebook/cells/c1/run"
        );
        assert_eq!(
            python_upstream_path("/api/harness/projects/p1/digest"),
            "/projects/p1/digest"
        );
        assert_eq!(
            python_upstream_path("/api/harness/gallery/pub_1/clone"),
            "/gallery/pub_1/clone"
        );
        // Explicit exclusions stay on Next.js fallback.
        assert!(!is_python_route("/api/ui/stream"));
        // Non-passthrough groups stay on Next.js fallback until individually ported.
        assert!(!is_python_route("/api/harness/chat/stream"));
        assert!(!is_python_route("/api/evolution/candidates"));
        assert!(!is_python_route("/api/bots/diagnostics"));
        assert!(!is_python_route("/api/bots/messages"));
        assert!(!is_python_route("/api/bots/rooms"));
        assert!(!is_python_route("/api/bots/state/default"));
        assert!(!is_python_route("/api/evaluations/123"));
        assert!(!is_python_route("/api/stocks/AAPL"));
        assert!(!is_python_route("/api/settings"));
    }

    #[tokio::test]
    async fn streams_sse_strips_api_and_injects_operator_token_for_python_only() {
        // FastAPI mounts at `/security/stream` (no `/api` prefix).
        let py_app = Router::new().route(
            "/security/stream",
            get(|req: Request| async move {
                let op = req
                    .headers()
                    .get("x-harness-operator")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                let last_id = req
                    .headers()
                    .get("last-event-id")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string();

                let stream = futures_util::stream::iter(vec![
                    Ok::<Event, Infallible>(Event::default().id("1").data(format!("op={op}"))),
                    Ok::<Event, Infallible>(Event::default().id("2").data(format!("last={last_id}"))),
                ]);
                Sse::new(stream).keep_alive(KeepAlive::default())
            }),
        );
        let py_url = start_server(py_app).await;

        let next_app = Router::new().route(
            "/api/stocks/AAPL",
            any(|req: Request| async move {
                let leaked = req.headers().contains_key("x-harness-operator");
                Json(json!({ "source": "nextjs-fallback", "operator_leaked": leaked }))
            }),
        );
        let next_url = start_server(next_app).await;

        let proxy_url = start_server(build_proxy_router(
            ProxyConfig::new(py_url)
                .with_operator_token(Some("secret-op-token".to_string()))
                .with_fallback(Some(next_url)),
        ))
        .await;

        let client = reqwest::Client::new();

        // 1. SSE route strips `/api`, injects operator token, preserves Last-Event-ID.
        let sse_resp = client
            .get(format!("{proxy_url}/api/security/stream"))
            .header("Last-Event-ID", "42")
            .send()
            .await
            .unwrap();
        assert_eq!(sse_resp.status(), StatusCode::OK);
        assert!(sse_resp
            .headers()
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("text/event-stream"));
        let sse_body = sse_resp.text().await.unwrap();
        assert!(sse_body.contains("op=secret-op-token"), "body was: {sse_body}");
        assert!(sse_body.contains("last=42"), "body was: {sse_body}");

        // 2. Unported route falls back to Next.js WITHOUT leaking operator token.
        let fb_resp = client
            .get(format!("{proxy_url}/api/stocks/AAPL"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(fb_resp["source"], "nextjs-fallback");
        assert_eq!(fb_resp["operator_leaked"], false);

        // 3. /health exposes the fallback hit counter.
        let health = client
            .get(format!("{proxy_url}/health"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(health["fallback_hits"], 1);
    }

    #[tokio::test]
    async fn returns_honest_503_when_python_is_unreachable() {
        let proxy_url = start_server(build_proxy_router(ProxyConfig::new("http://127.0.0.1:1"))).await;
        let resp = reqwest::Client::new()
            .get(format!("{proxy_url}/api/security/status"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body = resp.json::<serde_json::Value>().await.unwrap();
        assert_eq!(body["error"], "RUNTIME_UNAVAILABLE");
    }
}
