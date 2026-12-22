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
/// `/api/journal/trades`, ...) stay on fallback until individually ported.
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
        } else if ex.contains('*') {
            let pattern: Vec<&str> = ex.split('/').collect();
            let actual: Vec<&str> = path.split('/').collect();
            pattern.len() == actual.len()
                && pattern
                    .iter()
                    .zip(actual.iter())
                    .all(|(p, a)| *p == "*" || p == a)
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

/// Resolve the Python upstream path for a proxied request. Most rules are pure
/// path rewrites; the bare `/api/portfolio` collection maps by method to the
/// Python `list`/`create` endpoints (matching the retired Next wrapper).
fn python_proxy_target<'a>(method: &str, path: &'a str) -> Result<Cow<'a, str>, ()> {
    if path == "/api/portfolio" {
        return match method {
            "GET" => Ok(Cow::Borrowed("/portfolio/list")),
            "POST" => Ok(Cow::Borrowed("/portfolio/create")),
            _ => Err(()),
        };
    }
    Ok(python_upstream_path(path))
}

/// Rewrite a frontend `/api/*` path to the exact path mounted on Python FastAPI:
/// - `/api/ml/*`   -> `/ml/v1/*`
/// - `/api/advisory` (bare) -> `/advisory/decisions`
/// - `/api/canvas` (bare) -> `/canvas/artifacts`
/// - `/api/agent-presets/*` -> `/agents/*`
/// - all other verified prefixes -> strip leading `/api`
fn python_upstream_path(path: &str) -> Cow<'_, str> {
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
    let mut response = proxy_dispatch(State(state), req).await;
    apply_security_headers(&mut response);
    response
}

/// Baseline response headers matching `next.config.ts` so the Rust front door
/// is indistinguishable to the browser during cutover.
fn apply_security_headers(resp: &mut Response) {
    let headers = resp.headers_mut();
    headers.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    headers.insert("x-frame-options", HeaderValue::from_static("SAMEORIGIN"));
    headers.insert(
        "referrer-policy",
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    headers.insert(
        "permissions-policy",
        HeaderValue::from_static("camera=(self), microphone=(self), geolocation=()"),
    );
    if std::env::var("NODE_ENV").ok().as_deref() != Some("development") {
        headers.insert(
            "strict-transport-security",
            HeaderValue::from_static("max-age=31536000"),
        );
    }
}

const MAX_API_BODY_BYTES: usize = 40_000_000;

fn is_public_path(path: &str) -> bool {
    const PUBLIC_PREFIXES: [&str; 6] = [
        "/login",
        "/api/auth/",
        "/api/channels/webhook/",
        "/api/webhooks/",
        "/figure",
        "/offline",
    ];
    PUBLIC_PREFIXES
        .iter()
        .any(|prefix| path == *prefix || path.starts_with(prefix))
}

fn request_host(headers: &HeaderMap) -> String {
    let trust_proxy = std::env::var("BE_TRUST_PROXY")
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"))
        .unwrap_or(false);
    if trust_proxy {
        if let Some(forwarded) = headers.get("x-forwarded-host").and_then(|v| v.to_str().ok()) {
            if let Some(first) = forwarded.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
                return first.to_string();
            }
        }
    }
    headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}

fn origin_host(headers: &HeaderMap) -> Option<String> {
    let origin = headers.get(header::ORIGIN)?.to_str().ok()?.trim();
    if origin.is_empty() || origin == "null" {
        return None;
    }
    let after_scheme = origin.split_once("://").map(|(_, rest)| rest)?;
    let host = after_scheme.split('/').next().unwrap_or(after_scheme).trim();
    (!host.is_empty()).then(|| host.to_string())
}

fn hostname_of(raw: &str) -> String {
    let s = raw.trim().to_ascii_lowercase();
    if s.starts_with('[') {
        if let Some(close) = s.find(']') {
            return s[..=close].to_string();
        }
        return s.trim_matches(|c| c == '[' || c == ']').to_string();
    }
    s.split(':').next().unwrap_or("").to_string()
}

fn normalize_host(raw: &str) -> String {
    let s = raw.trim().to_ascii_lowercase();
    let name = hostname_of(&s);
    if matches!(name.as_str(), "localhost" | "127.0.0.1" | "[::1]" | "::1" | "blackeclipse") {
        let port = if s.starts_with('[') {
            s.split_once(']')
                .and_then(|(_, rest)| rest.strip_prefix(':'))
                .unwrap_or("")
        } else if s.matches(':').count() == 1 {
            s.split_once(':').map(|(_, p)| p).unwrap_or("")
        } else {
            ""
        };
        return format!("loopback:{port}");
    }
    s
}

fn is_local_host(raw: &str) -> bool {
    matches!(
        hostname_of(raw).as_str(),
        "localhost" | "127.0.0.1" | "[::1]" | "::1" | "blackeclipse"
    )
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn check_mutation_allowed(
    headers: &HeaderMap,
    cron_secret: Option<&str>,
) -> Result<(), &'static str> {
    if let Some(secret) = cron_secret.filter(|s| {
        let t = s.trim();
        !t.is_empty() && t != "change-me-to-a-random-secret"
    }) {
        let bearer = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .unwrap_or("");
        let api_key = headers
            .get("x-api-key")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if constant_time_eq(bearer.as_bytes(), secret.as_bytes())
            || constant_time_eq(api_key.as_bytes(), secret.as_bytes())
        {
            return Ok(());
        }
    }

    let host = request_host(headers);
    if let Some(origin) = origin_host(headers) {
        if normalize_host(&origin) == normalize_host(&host) {
            return Ok(());
        }
        return Err("Cross-origin requests are not allowed");
    }
    if is_local_host(&host) {
        return Ok(());
    }
    Err("Set CRON_SECRET and send it as 'Authorization: Bearer <secret>' for programmatic access")
}

fn guard_api_request(method: &axum::http::Method, path: &str, headers: &HeaderMap) -> Option<Response> {
    if !path.starts_with("/api/") || is_public_path(path) {
        return None;
    }
    if headers
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.eq_ignore_ascii_case("cross-site"))
        .unwrap_or(false)
    {
        return Some(
            (
                StatusCode::FORBIDDEN,
                Json(json!({
                    "error": "Cross-site API requests are not allowed",
                    "code": "CROSS_SITE_BLOCKED",
                })),
            )
                .into_response(),
        );
    }
    if let Some(len) = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok())
    {
        if len > MAX_API_BODY_BYTES {
            return Some(
                (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    Json(json!({
                        "error": "Request body is too large",
                        "code": "PAYLOAD_TOO_LARGE",
                    })),
                )
                    .into_response(),
            );
        }
    }
    let mutating = matches!(
        method.as_str(),
        "POST" | "PUT" | "PATCH" | "DELETE"
    );
    if mutating {
        let secret = std::env::var("CRON_SECRET").ok();
        if let Err(reason) = check_mutation_allowed(headers, secret.as_deref()) {
            return Some(
                (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": reason })),
                )
                    .into_response(),
            );
        }
    }
    None
}

async fn proxy_dispatch(State(state): State<ProxyState>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    let query = req
        .uri()
        .query()
        .map(|q| format!("?{q}"))
        .unwrap_or_default();

    if let Some(blocked) = guard_api_request(req.method(), &path, req.headers()) {
        return blocked;
    }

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
        let upstream_path = match python_proxy_target(req.method().as_str(), &path) {
            Ok(target) => target,
            Err(()) => {
                return (
                    StatusCode::METHOD_NOT_ALLOWED,
                    Json(json!({ "error": "method not allowed" })),
                )
                    .into_response();
            }
        };
        (state.config.python_base_url.as_str(), upstream_path)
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

    let body_bytes = match axum::body::to_bytes(req.into_body(), MAX_API_BODY_BYTES).await {
        Ok(b) => b,
        Err(_) => {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({
                    "error": "Request body is too large",
                    "code": "PAYLOAD_TOO_LARGE",
                })),
            )
                .into_response();
        }
    };

    let original_host = req_headers.get(header::HOST).cloned();
    let mut upstream_req = state.client.request(method.clone(), &target_url);
    for (name, value) in &req_headers {
        if is_hop_by_hop(name.as_str()) || name == header::HOST {
            continue;
        }
        // Never trust caller-supplied harness credentials; the front door is
        // the only party allowed to mint them.
        if name.as_str().eq_ignore_ascii_case("x-harness-operator")
            || name.as_str().eq_ignore_ascii_case("x-harness-identity")
        {
            continue;
        }
        upstream_req = upstream_req.header(name, value);
    }

    // The Next.js fallback enforces the same-origin mutation guard against the
    // Host it receives. Without the original Host, reqwest sets Host to the
    // fallback's random internal port, so a browser POST from 127.0.0.1:3100
    // carrying Origin http://127.0.0.1:3100 is misread as cross-origin (403
    // MUTATION_FORBIDDEN on unported routes such as /api/harness/chat).
    if !to_python {
        if let Some(host) = original_host {
            upstream_req = upstream_req.header(header::HOST, host);
        }
    }

    // Only inject the operator secret toward the trusted Python harness sidecar.
    if to_python {
        if let Some(tok) = state.config.operator_token.as_deref() {
            if let Ok(hv) = HeaderValue::from_str(tok) {
                upstream_req = upstream_req.header("X-Harness-Operator", hv);
            }
        }
    }

    let body_bytes = maybe_inject_operator(&path, &method, &req_headers, body_bytes);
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

/// Next route handlers frequently passed a server-derived `operator: true` in
/// the JSON body (never trusted from the client; derived from the same mutation
/// guard). Direct Rust→Python proxying bypasses those wrappers, so for an
/// already-authorized JSON mutation the front door sets the same flag.
fn maybe_inject_operator(
    path: &str,
    method: &axum::http::Method,
    headers: &HeaderMap,
    body: bytes::Bytes,
) -> bytes::Bytes {
    let mutating = matches!(method.as_str(), "POST" | "PUT" | "PATCH" | "DELETE");
    if !mutating || body.is_empty() || is_public_path(path) {
        return body;
    }
    // Chart render/code routes take the ChartSpec itself as the JSON body and
    // validate it with extra fields forbidden. The operator flag is already
    // carried by the injected header, so adding it to the spec makes every
    // chart fail validation.
    if matches!(path, "/api/harness/charts" | "/api/harness/charts/code") {
        return body;
    }
    let is_json = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.to_ascii_lowercase().starts_with("application/json"))
        .unwrap_or(false);
    if !is_json {
        return body;
    }
    let Ok(mut parsed) = serde_json::from_slice::<serde_json::Value>(&body) else {
        return body;
    };
    let Some(map) = parsed.as_object_mut() else {
        return body;
    };
    if map.get("operator").and_then(|v| v.as_bool()) == Some(true) {
        return body;
    }
    map.insert("operator".to_string(), serde_json::Value::Bool(true));
    serde_json::to_vec(&parsed)
        .map(bytes::Bytes::from)
        .unwrap_or(body)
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
        // Newly retired groups now proxy directly to Python FastAPI.
        assert!(is_python_route("/api/evolution/candidates"));
        assert_eq!(
            python_upstream_path("/api/evolution/prompt-lab/sessions"),
            "/evolution/prompt-lab/sessions"
        );
        assert!(is_python_route("/api/skill-bundles"));
        assert!(is_python_route("/api/learning-review"));
        assert!(is_python_route("/api/sessions"));
        assert!(is_python_route("/api/session-search"));
        assert!(is_python_route("/api/profiles"));
        assert!(is_python_route("/api/jobs/templates"));
        assert!(is_python_route("/api/automations/monitors"));
        assert_eq!(
            python_upstream_path("/api/channels/webhook/slack"),
            "/channels/webhook/slack"
        );
        assert!(is_python_route("/api/code/shell"));
        assert_eq!(python_upstream_path("/api/code/shell"), "/code/shell");
        assert!(is_python_route("/api/learning/candidates"));
        assert!(is_python_route("/api/skills/discover"));
        assert!(is_python_route("/api/skills/some-skill/pin"));
        // Execute/evaluate now resolve model settings in the Rust front door.
        assert!(is_python_route("/api/skills/some-skill/execute"));
        assert!(is_python_route("/api/skills/some-skill/evaluate"));
        assert!(is_python_route("/api/code/tasks"));
        assert!(is_python_route("/api/portfolio"));
        assert_eq!(
            python_proxy_target("GET", "/api/portfolio").unwrap().as_ref(),
            "/portfolio/list"
        );
        assert_eq!(
            python_proxy_target("POST", "/api/portfolio").unwrap().as_ref(),
            "/portfolio/create"
        );
        assert!(python_proxy_target("DELETE", "/api/portfolio").is_err());
        assert_eq!(
            python_upstream_path("/api/portfolio/p1/history"),
            "/portfolio/p1/history"
        );
        assert!(is_python_route("/api/graphs/assist"));
        assert!(is_python_route("/api/graphs/plan"));
        // Harness sub-surfaces with a verified Python path/rewrite.
        assert_eq!(
            python_upstream_path("/api/harness/grants/g1/revoke"),
            "/grants/g1/revoke"
        );
        assert_eq!(
            python_upstream_path("/api/harness/annotations"),
            "/charts/annotations"
        );
        assert_eq!(
            python_upstream_path("/api/harness/model-runtime/routing"),
            "/model-runtime/routing"
        );
        assert_eq!(
            python_upstream_path("/api/harness/mcp/test"),
            "/mcp/servers/test"
        );
        assert_eq!(python_upstream_path("/api/harness/mcp/servers"), "/mcp/servers");
        assert!(!is_python_route("/api/harness/mcp/secrets"));
        assert!(!is_python_route("/api/harness/mcp/diagnostics"));
        assert_eq!(
            python_upstream_path("/api/harness/mcp/meta"),
            "/mcp/meta"
        );
        assert_eq!(
            python_upstream_path("/api/harness/charts"),
            "/charts/render"
        );
        assert_eq!(
            python_upstream_path("/api/harness/charts/code"),
            "/charts/code"
        );
        assert_eq!(
            python_upstream_path("/api/harness/charts/plotly"),
            "/charts/plotly"
        );
        assert_eq!(
            python_upstream_path("/api/graph-studio/assets/a1/content"),
            "/graph/assets/a1/content"
        );
        assert_eq!(
            python_upstream_path("/api/graph-studio/images"),
            "/graph/assets/images"
        );
        assert!(is_python_route("/api/fabric/jobs"));
        assert!(is_python_route("/api/runtime/status"));
        assert!(is_python_route("/api/terminal/sessions"));
        assert_eq!(python_upstream_path("/api/video"), "/video/capabilities");
        assert_eq!(
            python_upstream_path("/api/video/projects/p1/render"),
            "/video/projects/p1/render"
        );
        assert_eq!(python_upstream_path("/api/harness/runs"), "/runs");
        assert_eq!(
            python_upstream_path("/api/harness/runs/r1/receipt"),
            "/runs/r1/receipt"
        );
        assert_eq!(
            python_upstream_path("/api/harness/runs/r1/events"),
            "/runs/r1/events"
        );
        assert_eq!(
            python_upstream_path("/api/harness/runs/r1/stream"),
            "/runs/r1/stream"
        );
        assert_eq!(
            python_upstream_path("/api/harness/market/history/AAPL"),
            "/market/history/AAPL"
        );
        assert_eq!(
            python_upstream_path("/api/graph-runs/node-test"),
            "/graphs/nodes/test"
        );
        assert_eq!(
            python_upstream_path("/api/graph-runs/run_1/stream"),
            "/graphs/run_1/stream"
        );
        assert!(!is_python_route("/api/graph-runs/run_1/credentials"));
        // Catch-all Python passthroughs retired from Next.js wrappers.
        assert!(is_python_route("/api/backtest/run"));
        assert_eq!(python_upstream_path("/api/backtest/run"), "/quant/run");
        assert!(is_python_route("/api/capabilities"));
        assert_eq!(
            python_upstream_path("/api/capabilities/registry"),
            "/capabilities/registry"
        );
        assert_eq!(python_upstream_path("/api/factors/registry"), "/factors/v1/registry");
        assert_eq!(python_upstream_path("/api/personas/p1"), "/personas/p1");
        assert_eq!(python_upstream_path("/api/plans/t1"), "/plans/t1");
        assert_eq!(
            python_upstream_path("/api/presentations/themes"),
            "/presentations/themes"
        );
        assert_eq!(python_upstream_path("/api/recovery/incidents"), "/recovery/incidents");
        assert_eq!(
            python_upstream_path("/api/research/sessions"),
            "/research/web/sessions"
        );
        assert_eq!(
            python_upstream_path("/api/research-data/datasets"),
            "/research-data/datasets"
        );
        assert_eq!(python_upstream_path("/api/sources/catalog"), "/sources/catalog");
        assert_eq!(python_upstream_path("/api/stats/describe"), "/stats/v1/describe");
        assert_eq!(python_upstream_path("/api/team/runs"), "/team/runs");
        // Non-passthrough groups stay on Next.js fallback until individually ported.
        assert!(!is_python_route("/api/harness/chat/stream"));
        assert!(!is_python_route("/api/bots/diagnostics"));
        assert!(!is_python_route("/api/bots/messages"));
        assert!(!is_python_route("/api/bots/rooms"));
        assert!(!is_python_route("/api/bots/state/default"));
        assert!(!is_python_route("/api/journal/trades"));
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

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (k, v) in pairs {
            map.insert(*k, HeaderValue::from_static(v));
        }
        map
    }

    #[test]
    fn mutation_guard_enforces_same_origin_and_loopback_rules() {
        // Same-origin browser POST (loopback aliases normalize to one origin).
        let same = headers(&[("host", "127.0.0.1:3100"), ("origin", "http://localhost:3100")]);
        assert!(check_mutation_allowed(&same, None).is_ok());

        // Cross-origin browser POST is rejected.
        let cross = headers(&[("host", "127.0.0.1:3100"), ("origin", "https://evil.example")]);
        assert!(check_mutation_allowed(&cross, None).is_err());

        // No Origin: loopback Host is trusted, remote Host requires CRON_SECRET.
        let local = headers(&[("host", "localhost:3100")]);
        assert!(check_mutation_allowed(&local, None).is_ok());
        let remote = headers(&[("host", "app.example.com")]);
        assert!(check_mutation_allowed(&remote, None).is_err());

        // CRON_SECRET bearer or x-api-key authorizes remote callers.
        let bearer = headers(&[
            ("host", "app.example.com"),
            ("authorization", "Bearer s3cret-token"),
        ]);
        assert!(check_mutation_allowed(&bearer, Some("s3cret-token")).is_ok());
        let bad = headers(&[("host", "app.example.com"), ("authorization", "Bearer nope")]);
        assert!(check_mutation_allowed(&bad, Some("s3cret-token")).is_err());

        // Placeholder secret is never accepted.
        let placeholder = headers(&[
            ("host", "app.example.com"),
            ("authorization", "Bearer change-me-to-a-random-secret"),
        ]);
        assert!(check_mutation_allowed(&placeholder, Some("change-me-to-a-random-secret")).is_err());
    }

    #[test]
    fn chart_spec_routes_do_not_receive_the_operator_flag() {
        let headers = headers(&[("content-type", "application/json")]);
        let spec = br#"{"kind":"line","series":[{"name":"s","data":[1,2]}]}"#;
        for path in ["/api/harness/charts", "/api/harness/charts/code"] {
            let out = maybe_inject_operator(
                path,
                &axum::http::Method::POST,
                &headers,
                bytes::Bytes::from_static(spec),
            );
            assert_eq!(out.as_ref(), spec, "{path} must forward the pure ChartSpec body");
        }
        let other = maybe_inject_operator(
            "/api/skills/s1/enable",
            &axum::http::Method::POST,
            &headers,
            bytes::Bytes::from_static(br#"{"version":"1.0.0"}"#),
        );
        let parsed: serde_json::Value = serde_json::from_slice(&other).unwrap();
        assert_eq!(parsed["operator"], true);
    }

    #[test]
    fn api_guard_blocks_cross_site_headers_and_public_webhooks_stay_exempt() {
        let cross_site = headers(&[("sec-fetch-site", "cross-site")]);
        let blocked = guard_api_request(&axum::http::Method::GET, "/api/evolution/candidates", &cross_site);
        assert_eq!(blocked.unwrap().status(), StatusCode::FORBIDDEN);

        // The public webhook prefix bypasses the session/guard layer (its
        // handler proves HMAC authenticity over the raw body).
        let exempt = guard_api_request(
            &axum::http::Method::POST,
            "/api/webhooks/workflow-1",
            &cross_site,
        );
        assert!(exempt.is_none());
    }
}
