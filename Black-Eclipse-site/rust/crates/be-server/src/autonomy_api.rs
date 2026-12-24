//! Native autonomy front-door routes:
//! - `GET/POST /api/loops`
//! - `GET/POST /api/goals`
//!
//! Thin validation + model-settings resolution ahead of the Python runtime's
//! `/loops` and `/goals` endpoints (`src/lib/harness/clients/autonomy-client.ts`).

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Map, Value};

use crate::guard;
use crate::model_settings::ModelSettingsService;

#[derive(Clone)]
struct AutonomyState {
    python_base: String,
    model_settings: ModelSettingsService,
}

pub fn build_autonomy_router(
    python_base: impl Into<String>,
    model_settings: ModelSettingsService,
) -> Router {
    Router::new()
        .route("/api/loops", get(list_loops).post(create_loop))
        .route("/api/goals", get(list_goals).post(create_goal))
        .with_state(AutonomyState {
            python_base: python_base.into(),
            model_settings,
        })
}

struct PyError {
    unavailable: bool,
    message: String,
}

fn extract_detail(body: &Value, status: u16) -> String {
    match body.get("detail") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Object(obj)) => obj
            .get("message")
            .and_then(Value::as_str)
            .or_else(|| obj.get("error").and_then(Value::as_str))
            .map(str::to_string)
            .unwrap_or_else(|| format!("runtime HTTP {status}")),
        _ => body
            .get("error")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("runtime HTTP {status}")),
    }
}

async fn py_request(
    base: &str,
    method: reqwest::Method,
    path_and_query: &str,
    body: Option<Value>,
) -> Result<Value, PyError> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| PyError {
            unavailable: true,
            message: e.to_string(),
        })?;
    let mut req = client.request(method, format!("{}{}", base.trim_end_matches('/'), path_and_query));
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    if let Some(body) = body {
        req = req.json(&body);
    }
    let resp = req.send().await.map_err(|_| PyError {
        unavailable: true,
        message: "The Python agent runtime is not available. Install the runtime: npm run setup:python".into(),
    })?;
    let status = resp.status();
    let value: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(PyError {
            unavailable: false,
            message: extract_detail(&value, status.as_u16()),
        });
    }
    Ok(value)
}

fn error_message(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

fn encode_query_value(value: &str) -> String {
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

fn query_suffix(params: &HashMap<String, String>, keys: &[&str]) -> String {
    let mut parts = Vec::new();
    for key in keys {
        if let Some(value) = params.get(*key).filter(|v| !v.is_empty()) {
            parts.push(format!("{key}={}", encode_query_value(value)));
        }
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!("?{}", parts.join("&"))
    }
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn body_str<'a>(body: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str)
}

fn body_num(body: &Map<String, Value>, key: &str) -> Option<f64> {
    body.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn string_list(body: &Map<String, Value>, key: &str) -> Vec<String> {
    body.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .take(24)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

async fn resolve_model(state: &AutonomyState, body: &Map<String, Value>) -> (String, String, String, String) {
    let resolved = state.model_settings.resolve(None, false, None).await;
    let override_model = body.get("model").and_then(Value::as_object);
    let has_provider = override_model
        .and_then(|m| m.get("provider"))
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    let has_model = override_model
        .and_then(|m| m.get("model"))
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    let mut provider = resolved.get("provider").and_then(Value::as_str).unwrap_or("").to_string();
    let mut model = resolved.get("model").and_then(Value::as_str).unwrap_or("").to_string();
    let mut base_url = resolved.get("baseUrl").and_then(Value::as_str).unwrap_or("").to_string();
    let api_key = resolved.get("apiKey").and_then(Value::as_str).unwrap_or("").to_string();
    if (has_provider || has_model) && override_model.is_some() {
        let m = override_model.unwrap();
        if let Some(p) = m.get("provider").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            provider = p.to_string();
        }
        if let Some(mo) = m.get("model").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            model = mo.to_string();
        }
        if let Some(bu) = m.get("baseUrl").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            base_url = bu.to_string();
        }
    }
    (provider, model, base_url, api_key)
}

/* ----------------------------------------------------------------- loops */

async fn list_loops(
    State(state): State<AutonomyState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let path = format!("/loops{}", query_suffix(&params, &["sessionId", "status"]));
    match py_request(&state.python_base, reqwest::Method::GET, &path, None).await {
        Ok(body) => {
            let loops = body.get("loops").cloned().unwrap_or_else(|| json!([]));
            Json(json!({"success": true, "loops": loops})).into_response()
        }
        Err(err) => error_message(
            if err.unavailable {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            },
            &err.message,
        ),
    }
}

async fn create_loop(
    State(state): State<AutonomyState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body = parse_body(&body);
    let session_id = body_str(&body, "sessionId").unwrap_or("").trim().to_string();
    let prompt = body_str(&body, "prompt").unwrap_or("").trim().to_string();
    if session_id.is_empty() {
        return error_message(StatusCode::BAD_REQUEST, "sessionId is required");
    }
    if prompt.is_empty() {
        return error_message(StatusCode::BAD_REQUEST, "prompt is required");
    }
    let kind = body_str(&body, "kind").unwrap_or("loop");
    if !matches!(kind, "loop" | "heartbeat") {
        return error_message(StatusCode::BAD_REQUEST, "unknown loop kind");
    }
    let mode = body_str(&body, "mode").unwrap_or("fixed");
    if !matches!(mode, "fixed" | "self_paced") {
        return error_message(StatusCode::BAD_REQUEST, "unknown loop mode");
    }
    let (provider, model, base_url, _api_key) = resolve_model(&state, &body).await;
    let mut payload = Map::new();
    payload.insert("sessionId".into(), json!(session_id));
    payload.insert("kind".into(), json!(kind));
    payload.insert("prompt".into(), json!(prompt));
    payload.insert("mode".into(), json!(mode));
    if let Some(interval) = body_num(&body, "intervalSeconds") {
        payload.insert("intervalSeconds".into(), json!(interval.round() as i64));
    }
    if let Some(max_ticks) = body_num(&body, "maxTicks") {
        payload.insert("maxTicks".into(), json!(max_ticks.round() as i64));
    }
    if let Some(workspace) = body_str(&body, "workspaceId") {
        payload.insert("workspaceId".into(), json!(workspace));
    }
    payload.insert(
        "model".into(),
        json!({"provider": provider, "model": model, "baseUrl": base_url}),
    );
    match py_request(
        &state.python_base,
        reqwest::Method::POST,
        "/loops",
        Some(Value::Object(payload)),
    )
    .await
    {
        Ok(response) => {
            let loop_value = response.get("loop").cloned().unwrap_or(Value::Null);
            Json(json!({"success": true, "loop": loop_value})).into_response()
        }
        Err(err) => error_message(
            if err.unavailable {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::BAD_REQUEST
            },
            &err.message,
        ),
    }
}

/* ----------------------------------------------------------------- goals */

async fn list_goals(
    State(state): State<AutonomyState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let path = format!("/goals{}", query_suffix(&params, &["sessionId", "status"]));
    match py_request(&state.python_base, reqwest::Method::GET, &path, None).await {
        Ok(body) => {
            let goals = body.get("goals").cloned().unwrap_or_else(|| json!([]));
            Json(json!({"success": true, "goals": goals})).into_response()
        }
        Err(err) => error_message(
            if err.unavailable {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            },
            &err.message,
        ),
    }
}

async fn create_goal(
    State(state): State<AutonomyState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body = parse_body(&body);
    let objective = body_str(&body, "objective").unwrap_or("").trim().to_string();
    if objective.is_empty() {
        return error_message(StatusCode::BAD_REQUEST, "objective is required");
    }
    if let Some(autonomy) = body.get("autonomy").filter(|v| !v.is_null()) {
        let ok = autonomy
            .as_str()
            .map(|s| matches!(s, "plan_only" | "edit_verify" | "approve_external"))
            .unwrap_or(false);
        if !ok {
            return error_message(StatusCode::BAD_REQUEST, "unknown autonomy");
        }
    }
    if let Some(task_type) = body.get("taskType").filter(|v| !v.is_null()) {
        let ok = task_type
            .as_str()
            .map(|s| {
                matches!(
                    s,
                    "code" | "research" | "document" | "workflow" | "finance" | "data" | "general"
                )
            })
            .unwrap_or(false);
        if !ok {
            return error_message(StatusCode::BAD_REQUEST, "unknown task type");
        }
    }
    let (provider, model_name, base_url, api_key) = resolve_model(&state, &body).await;
    let is_local = base_url.contains("localhost") || base_url.contains("127.0.0.1");
    if api_key.is_empty() && !is_local {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": "No LLM provider key is configured for this goal. Add one in Settings -> AI, then try /goal again.",
                "code": "PROVIDER_NOT_CONFIGURED",
            })),
        )
            .into_response();
    }
    let mut payload = Map::new();
    payload.insert("objective".into(), json!(objective));
    payload.insert("acceptance".into(), json!(string_list(&body, "acceptance")));
    payload.insert("constraints".into(), json!(string_list(&body, "constraints")));
    payload.insert("deliverables".into(), json!(string_list(&body, "deliverables")));
    payload.insert("boundaries".into(), json!(string_list(&body, "boundaries")));
    payload.insert("stopWhen".into(), json!(string_list(&body, "stopWhen")));
    let gates = body
        .get("gates")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().take(24).cloned().collect::<Vec<_>>())
        .unwrap_or_default();
    payload.insert("gates".into(), json!(gates));
    if let Some(max_turns) = body_num(&body, "maxTurns") {
        payload.insert("maxTurns".into(), json!(max_turns.round() as i64));
    }
    if let Some(session_id) = body_str(&body, "sessionId") {
        payload.insert("sessionId".into(), json!(session_id));
    }
    if let Some(workspace_id) = body_str(&body, "workspaceId") {
        payload.insert("workspaceId".into(), json!(workspace_id));
    }
    if let Some(autonomy) = body_str(&body, "autonomy") {
        payload.insert("autonomy".into(), json!(autonomy));
    }
    if let Some(task_type) = body_str(&body, "taskType") {
        payload.insert("taskType".into(), json!(task_type));
    }
    payload.insert(
        "model".into(),
        json!({"provider": provider, "model": model_name, "baseUrl": base_url}),
    );
    payload.insert(
        "start".into(),
        json!(body.get("start").map(|v| v.as_bool() != Some(false)).unwrap_or(true)),
    );
    payload.insert(
        "allowParallel".into(),
        json!(body.get("allowParallel").and_then(Value::as_bool).unwrap_or(false)),
    );
    match py_request(
        &state.python_base,
        reqwest::Method::POST,
        "/goals",
        Some(Value::Object(payload)),
    )
    .await
    {
        Ok(response) => {
            let goal = response.get("goal").cloned().unwrap_or(Value::Null);
            Json(json!({"success": true, "goal": goal})).into_response()
        }
        Err(err) => {
            if err.unavailable {
                return error_message(StatusCode::SERVICE_UNAVAILABLE, &err.message);
            }
            let conflict = err.message.contains("goal loop is off")
                || err.message.contains("already has an active goal");
            error_message(
                if conflict {
                    StatusCode::CONFLICT
                } else {
                    StatusCode::BAD_REQUEST
                },
                &err.message,
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_db::JddsDb;
    use be_secrets::{MemorySecretStore, SecretVault};
    use std::sync::Arc;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn loops_and_goals_forward_with_model_and_errors() {
        let received = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let loops_post = received.clone();
        let goals_post = received.clone();
        let py_app = Router::new()
            .route(
                "/loops",
                get(|| async { Json(json!({"success": true, "loops": [{"id": "l1"}]})) }).post(
                    move |Json(body): Json<Value>| {
                        let c = loops_post.clone();
                        async move {
                            c.lock().await.push(body);
                            Json(json!({"success": true, "loop": {"id": "new-loop"}}))
                        }
                    },
                ),
            )
            .route(
                "/goals",
                get(|| async { Json(json!({"success": true, "goals": [{"id": "g1"}]})) }).post(
                    move |Json(body): Json<Value>| {
                        let c = goals_post.clone();
                        async move {
                            c.lock().await.push(body.clone());
                            if body["objective"] == "blocked" {
                                return (
                                    StatusCode::CONFLICT,
                                    Json(json!({"detail": {"message": "goal loop is off"}})),
                                )
                                    .into_response();
                            }
                            (
                                StatusCode::OK,
                                Json(json!({"success": true, "goal": {"id": "new-goal"}})),
                            )
                            .into_response()
                        }
                    },
                ),
            );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });

        let path = std::env::temp_dir().join(format!(
            "be-autonomy-test-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        db.set_config(
            "llm_config",
            r#"{"provider":"custom","baseUrl":"http://127.0.0.1:11434/v1","model":"qwen","apiKey":""}"#,
        )
        .await
        .unwrap();
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));
        let model_settings = ModelSettingsService::new(db.clone(), vault);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_autonomy_router(format!("http://{py_addr}"), model_settings);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let loops: Value = client
            .get(format!("{base}/api/loops?sessionId=s1&status=active"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(loops["success"], true);
        assert_eq!(loops["loops"][0]["id"], "l1");

        let created_loop: Value = client
            .post(format!("{base}/api/loops"))
            .json(&json!({"sessionId": "s1", "prompt": "keep going", "kind": "loop", "mode": "fixed"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(created_loop["loop"]["id"], "new-loop");

        let bad_loop = client
            .post(format!("{base}/api/loops"))
            .json(&json!({"sessionId": "s1", "prompt": "x", "kind": "nope"}))
            .send().await.unwrap();
        assert_eq!(bad_loop.status(), StatusCode::BAD_REQUEST);

        let goals: Value = client
            .get(format!("{base}/api/goals"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(goals["goals"][0]["id"], "g1");

        let created_goal: Value = client
            .post(format!("{base}/api/goals"))
            .json(&json!({"objective": "ship it", "acceptance": ["tests pass", 3], "start": true}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(created_goal["goal"]["id"], "new-goal");

        let conflict = client
            .post(format!("{base}/api/goals"))
            .json(&json!({"objective": "blocked"}))
            .send().await.unwrap();
        assert_eq!(conflict.status(), StatusCode::CONFLICT);

        let rows = received.lock().await.clone();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["model"]["baseUrl"], "http://127.0.0.1:11434/v1");
        assert_eq!(rows[1]["acceptance"], json!(["tests pass"]));
        assert_eq!(rows[2]["objective"], "blocked");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
