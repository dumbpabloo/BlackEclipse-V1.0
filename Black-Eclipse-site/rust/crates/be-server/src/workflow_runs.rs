//! Native workflow run routes:
//! - `GET/POST /api/workflows/{id}/runs`
//! - `POST /api/workflows/{id}/trigger`
//!
//! Ports `run-server.ts`, `run-authorization.ts`, `subworkflow-bundle.ts`,
//! `run-input.ts` and the former Next routes: persisted IR is the only trust
//! boundary, pinned subworkflows are loaded from JDDS, grants are derived from
//! the node registry, and the Python runtime re-validates the run.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use be_supervisor::PythonSupervisor;
use reqwest::Url;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::graph_nodes::{get_node_definition, summarize_run_needs_with, RunNeedsSummary};
use crate::guard;
use crate::model_settings::ModelSettingsService;

const MAX_RUN_INPUT_BYTES: usize = 64 * 1024;
const MAX_SUBWORKFLOW_DEPTH: usize = 5;
const MAX_SUBWORKFLOW_BUNDLE: usize = 20;
const LOOP_OR_SUBWORKFLOW_TYPES: [&str; 4] = [
    "flow.subworkflow",
    "flow.for_each",
    "flow.repeat",
    "flow.while",
];
const LIVE_NODE_TYPES: [&str; 4] = [
    "trading.broker_order",
    "trading.broker_close",
    "trading.broker_modify",
    "trading.broker_cancel",
];

#[derive(Clone)]
pub(crate) struct WorkflowRunsState {
    pub(crate) db: JddsDb,
    pub(crate) python_base: String,
    pub(crate) service: ModelSettingsService,
    pub(crate) supervisor: PythonSupervisor,
}

pub fn build_workflow_runs_router(
    db: JddsDb,
    python_base: String,
    service: ModelSettingsService,
    supervisor: PythonSupervisor,
) -> Router {
    Router::new()
        .route(
            "/api/workflows/{id}/runs",
            axum::routing::get(list_runs).post(start_run),
        )
        .route("/api/workflows/{id}/trigger", post(trigger_run))
        .with_state(WorkflowRunsState {
            db,
            python_base,
            service,
            supervisor,
        })
}

/* ------------------------------------------------------------ workflow store */

pub(crate) struct LoadedWorkflow {
    pub(crate) version: i64,
    pub(crate) ir: Value,
}

pub(crate) async fn load_workflow(
    pool: &SqlitePool,
    id: &str,
    version: Option<i64>,
) -> Result<Option<LoadedWorkflow>, String> {
    let row = sqlx::query("SELECT currentVersion FROM Workflow WHERE id = ?1 LIMIT 1")
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = row else {
        return Ok(None);
    };
    let target = version.unwrap_or_else(|| row.get::<i64, _>("currentVersion"));
    let vrow = sqlx::query(
        "SELECT version, ir FROM WorkflowVersion WHERE workflowId = ?1 AND version = ?2 LIMIT 1",
    )
    .bind(id)
    .bind(target)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let Some(vrow) = vrow else {
        return Ok(None);
    };
    let ir_raw: String = vrow.get("ir");
    let ir: Value = serde_json::from_str(&ir_raw)
        .map_err(|_| format!("Workflow {id}@{target} has an unreadable definition."))?;
    Ok(Some(LoadedWorkflow {
        version: vrow.get::<i64, _>("version"),
        ir,
    }))
}

/* ------------------------------------------------------------ subworkflows */

fn js_int(value: &Value) -> Option<i64> {
    match value {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Some(i)
            } else {
                let f = n.as_f64()?;
                if f.is_finite() && f.fract() == 0.0 {
                    Some(f as i64)
                } else {
                    None
                }
            }
        }
        Value::String(s) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

fn subworkflow_refs(ir: &Value) -> Vec<(String, i64)> {
    let mut refs = Vec::new();
    let Some(nodes) = ir.get("nodes").and_then(Value::as_array) else {
        return refs;
    };
    for node in nodes {
        let node_type = node.get("type").and_then(Value::as_str).unwrap_or("");
        if !LOOP_OR_SUBWORKFLOW_TYPES.contains(&node_type) {
            continue;
        }
        let Some(cfg) = node.get("config").and_then(Value::as_object) else {
            continue;
        };
        let workflow_id = cfg
            .get("workflowId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let Some(version) = cfg.get("version").and_then(js_int).filter(|v| *v >= 1) else {
            continue;
        };
        if workflow_id.is_empty() {
            continue;
        }
        refs.push((workflow_id, version));
    }
    refs
}

async fn collect_subworkflows(
    pool: &SqlitePool,
    root: &Value,
    root_key: String,
) -> Result<Vec<Value>, String> {
    let mut bundle_order: Vec<(String, i64)> = Vec::new();
    let mut bundle_irs: HashMap<String, Value> = HashMap::new();
    let mut stack: Vec<(Value, usize, Vec<String>)> = vec![(root.clone(), 0, vec![root_key])];

    while let Some((ir, depth, path_stack)) = stack.pop() {
        let refs = subworkflow_refs(&ir);
        let mut children: Vec<(String, i64)> = Vec::new();
        for (id, version) in refs {
            let key = format!("{id}@{version}");
            if path_stack.iter().any(|k| k == &key) {
                let mut chain = path_stack.clone();
                chain.push(key);
                return Err(format!("Subworkflow cycle detected: {}", chain.join(" -> ")));
            }
            if depth >= MAX_SUBWORKFLOW_DEPTH {
                return Err(format!(
                    "Subworkflow nesting exceeds the maximum depth ({MAX_SUBWORKFLOW_DEPTH})."
                ));
            }
            if bundle_irs.contains_key(&key) {
                continue;
            }
            if bundle_irs.len() >= MAX_SUBWORKFLOW_BUNDLE {
                return Err(format!(
                    "Too many subworkflows (max {MAX_SUBWORKFLOW_BUNDLE})."
                ));
            }
            let child = load_workflow(pool, &id, Some(version))
                .await
                .map_err(|e| e.to_string())?
                .map(|w| w.ir)
                .ok_or_else(|| format!("Subworkflow {key} was not found."))?;
            bundle_order.push((id.clone(), version));
            bundle_irs.insert(key, child);
            children.push((id, version));
        }
        for (id, version) in children.into_iter().rev() {
            let key = format!("{id}@{version}");
            let Some(child) = bundle_irs.get(&key).cloned() else {
                continue;
            };
            let mut next_stack = path_stack.clone();
            next_stack.push(key);
            stack.push((child, depth + 1, next_stack));
        }
    }

    let mut out = Vec::new();
    for (id, version) in bundle_order {
        let key = format!("{id}@{version}");
        let Some(mut ir) = bundle_irs.remove(&key) else {
            continue;
        };
        if let Some(obj) = ir.as_object_mut() {
            obj.insert("id".into(), json!(id));
        }
        out.push(json!({"id": id, "version": version, "ir": ir}));
    }
    Ok(out)
}

/* ------------------------------------------------------------ authorization */

#[derive(Default, Clone)]
pub(crate) struct AuthOptions {
    pub(crate) operator: bool,
    pub(crate) allow_network: bool,
    pub(crate) allow_paper_trading: bool,
    pub(crate) allow_local_write: bool,
    pub(crate) allow_write_scopes: Vec<String>,
    pub(crate) allow_live_trading: bool,
}

fn node_side_effect(node: &Value) -> Option<&'static str> {
    let node_type = node.get("type").and_then(Value::as_str)?;
    let version = node.get("version").and_then(Value::as_str);
    get_node_definition(node_type, version).map(|m| match m.side_effects.as_str() {
        "model" => "model",
        "network" => "network",
        "write" => "write",
        "trading" => "trading",
        _ => "none",
    })
}

fn execution_mode(ir: &Value) -> &str {
    ir.get("settings")
        .and_then(|s| s.get("executionMode"))
        .and_then(Value::as_str)
        .unwrap_or("")
}

fn authorize_graph_run(
    ir: &Value,
    subworkflow_irs: &[Value],
    options: &AuthOptions,
) -> Result<(Value, RunNeedsSummary), String> {
    let summary = summarize_run_needs_with(ir, subworkflow_irs);
    let safe = json!({
        "testRun": true,
        "grantedCapabilities": [],
        "allowNetwork": false,
        "allowTrading": false,
        "allowWrite": false,
        "allowedWriteScopes": [],
        "allowLiveTrading": false,
    });
    if !options.operator {
        return Ok((safe, summary));
    }
    let base_auth = json!({
        "testRun": true,
        "grantedCapabilities": summary.required_capabilities,
        "allowNetwork": false,
        "allowTrading": false,
        "allowWrite": false,
        "allowedWriteScopes": [],
        "allowLiveTrading": false,
    });
    if !summary.unknown_nodes.is_empty() {
        return Err(format!(
            "Unknown node type(s): {}",
            summary.unknown_nodes.join(", ")
        ));
    }
    let mode = execution_mode(ir);
    if !summary.trading_nodes.is_empty() {
        if mode == "live" {
            let nodes = ir.get("nodes").and_then(Value::as_array).cloned().unwrap_or_default();
            let paper_only: Vec<String> = nodes
                .iter()
                .filter(|node| {
                    let Some(node_type) = node.get("type").and_then(Value::as_str) else {
                        return false;
                    };
                    if LIVE_NODE_TYPES.contains(&node_type) {
                        return false;
                    }
                    node_side_effect(node) == Some("trading")
                })
                .filter_map(|node| node.get("type").and_then(Value::as_str).map(str::to_string))
                .collect();
            if !paper_only.is_empty() {
                return Err(format!(
                    "Paper-only trading nodes cannot run in live mode ({}).",
                    paper_only.join(", ")
                ));
            }
            if !options.allow_live_trading {
                return Err(format!(
                    "This workflow can place LIVE broker orders ({}); confirm live trading to run it.",
                    summary.trading_nodes.join(", ")
                ));
            }
            let missing = nodes
                .iter()
                .filter(|node| node_side_effect(node) == Some("trading"))
                .any(|node| {
                    let cfg = node.get("config").and_then(Value::as_object);
                    let connection_ok = cfg
                        .and_then(|c| c.get("connectionId"))
                        .and_then(Value::as_str)
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                    if !connection_ok {
                        return true;
                    }
                    if node.get("type").and_then(Value::as_str) == Some("trading.broker_order") {
                        let mandate_ok = cfg
                            .and_then(|c| c.get("mandateId"))
                            .and_then(Value::as_str)
                            .map(|s| !s.trim().is_empty())
                            .unwrap_or(false);
                        return !mandate_ok;
                    }
                    false
                });
            if missing {
                return Err(
                    "Every live trading node needs a pinned connection; broker orders also need a live mandate.".to_string(),
                );
            }
        } else {
            if mode != "paper" {
                return Err(format!(
                    "Trading nodes require the workflow's execution mode to be paper or live ({}).",
                    summary.trading_nodes.join(", ")
                ));
            }
            if !options.allow_paper_trading {
                return Err(format!(
                    "This workflow contains paper-trading nodes ({}); confirm paper trading to run it.",
                    summary.trading_nodes.join(", ")
                ));
            }
        }
    }
    if !summary.write_nodes.is_empty() {
        let unsupported: Vec<&String> = summary
            .write_node_types
            .iter()
            .filter(|ty| ty.as_str() != "video.render" && ty.as_str() != "file.write")
            .collect();
        if !unsupported.is_empty() {
            return Err(format!(
                "External write-effect nodes are not enabled in operator runs yet ({}).",
                summary.write_nodes.join(", ")
            ));
        }
        if summary.write_node_types.iter().any(|ty| ty == "video.render") && !options.allow_local_write {
            return Err(format!(
                "This workflow writes local render files ({}); confirm the local render to run it.",
                summary.write_nodes.join(", ")
            ));
        }
        if !summary.write_scopes.is_empty() {
            let granted: HashSet<&str> = options.allow_write_scopes.iter().map(String::as_str).collect();
            let missing: Vec<&String> = summary
                .write_scopes
                .iter()
                .filter(|scope| !granted.contains(scope.as_str()))
                .collect();
            if !missing.is_empty() {
                let joined = missing
                    .iter()
                    .map(|s| s.as_str())
                    .collect::<Vec<_>>()
                    .join(", ");
                return Err(format!(
                    "This workflow writes to the {joined} scope(s); confirm them to run it."
                ));
            }
        }
    }
    if summary.requires_network && !options.allow_network {
        return Err(format!(
            "This workflow requires network access ({}); confirm network access to run it.",
            summary.network_nodes.join(", ")
        ));
    }
    let _ = base_auth;
    let allowed_write_scopes: Vec<String> = summary
        .write_scopes
        .iter()
        .filter(|scope| options.allow_write_scopes.iter().any(|a| a == *scope))
        .cloned()
        .collect();
    let auth = json!({
        "testRun": false,
        "grantedCapabilities": summary.required_capabilities,
        "allowNetwork": summary.requires_network && options.allow_network,
        "allowTrading": mode == "paper" && !summary.trading_nodes.is_empty() && options.allow_paper_trading,
        "allowWrite": summary.write_node_types.iter().any(|t| t == "video.render") && options.allow_local_write,
        "allowedWriteScopes": allowed_write_scopes,
        "allowLiveTrading": mode == "live" && !summary.trading_nodes.is_empty() && options.allow_live_trading,
    });
    Ok((auth, summary))
}

/* ------------------------------------------------------------ run input */

pub(crate) fn validate_run_input(value: &Value) -> Result<(), String> {
    let serialized = serde_json::to_string(value)
        .map_err(|_| "Run input is not JSON-serializable.".to_string())?;
    let bytes = serialized.as_bytes().len();
    if bytes > MAX_RUN_INPUT_BYTES {
        return Err(format!(
            "Run input must be {MAX_RUN_INPUT_BYTES} bytes or fewer (got {bytes})."
        ));
    }
    Ok(())
}

/* ------------------------------------------------------------ runtime calls */

fn runtime_base_url() -> String {
    if let Ok(v) = std::env::var("HARNESS_CALLBACK_URL") {
        if !v.trim().is_empty() {
            return v;
        }
    }
    let port = ["BE_STABLE_PORT", "BE_DESKTOP_PORT", "PORT"]
        .iter()
        .find_map(|k| std::env::var(k).ok().and_then(|v| v.trim().parse::<u16>().ok()))
        .unwrap_or(3100);
    format!("http://127.0.0.1:{port}")
}

fn runtime_headers(headers: &HeaderMap) -> reqwest::header::HeaderMap {
    let mut out = reqwest::header::HeaderMap::new();
    out.insert(
        reqwest::header::CONTENT_TYPE,
        reqwest::header::HeaderValue::from_static("application/json"),
    );
    if let Some(token) = guard::operator_token() {
        if let Ok(v) = reqwest::header::HeaderValue::from_str(&token) {
            out.insert("x-harness-operator", v);
        }
    }
    if let Some(user) = headers
        .get("x-eclipse-user")
        .and_then(|v| v.to_str().ok())
        .filter(|s| !s.trim().is_empty())
    {
        if let Ok(v) = reqwest::header::HeaderValue::from_str(user) {
            out.insert("x-harness-user", v);
        }
    }
    out
}

async fn ensure_runtime(state: &WorkflowRunsState) -> Result<(), String> {
    state
        .supervisor
        .ensure()
        .await
        .map(|_| ())
        .map_err(|_| "The Python agent runtime is not available. Install the runtime: npm run setup:python".to_string())
}

pub(crate) struct StartRunResult {
    pub(crate) ok: bool,
    pub(crate) status: u16,
    pub(crate) run: Option<Value>,
    pub(crate) error: Option<String>,
    pub(crate) detail: Option<Value>,
}

pub(crate) async fn start_test_run(
    state: &WorkflowRunsState,
    workflow_id: &str,
    version: Option<i64>,
    run_input: Option<Value>,
) -> StartRunResult {
    start_persisted_run(
        state,
        workflow_id,
        version,
        AuthOptions::default(),
        run_input,
        None,
        &HeaderMap::new(),
    )
    .await
}

pub(crate) async fn start_persisted_run(
    state: &WorkflowRunsState,
    workflow_id: &str,
    version: Option<i64>,
    opts: AuthOptions,
    run_input: Option<Value>,
    trigger_context: Option<&Value>,
    request_headers: &HeaderMap,
) -> StartRunResult {
    if let Err(error) = ensure_runtime(state).await {
        return StartRunResult {
            ok: false,
            status: 503,
            run: None,
            error: Some(error),
            detail: None,
        };
    }
    let pool = state.db.pool();
    let workflow = match load_workflow(pool, workflow_id, version).await {
        Ok(Some(w)) => w,
        Ok(None) => {
            return StartRunResult {
                ok: false,
                status: 404,
                run: None,
                error: Some("Workflow not found".into()),
                detail: None,
            };
        }
        Err(err) => {
            return StartRunResult {
                ok: false,
                status: 500,
                run: None,
                error: Some(err),
                detail: None,
            };
        }
    };
    let mut runtime_ir = workflow.ir.clone();
    if let Some(obj) = runtime_ir.as_object_mut() {
        obj.insert("id".into(), json!(workflow_id));
    }
    let subworkflows = match collect_subworkflows(
        pool,
        &runtime_ir,
        format!("{workflow_id}@{}", workflow.version),
    )
    .await
    {
        Ok(v) => v,
        Err(err) => {
            return StartRunResult {
                ok: false,
                status: 400,
                run: None,
                error: Some(err),
                detail: None,
            };
        }
    };
    let sub_irs: Vec<Value> = subworkflows
        .iter()
        .filter_map(|s| s.get("ir").cloned())
        .collect();
    let (authorization, summary) = match authorize_graph_run(&runtime_ir, &sub_irs, &opts) {
        Ok(v) => v,
        Err(err) => {
            return StartRunResult {
                ok: false,
                status: 400,
                run: None,
                error: Some(err),
                detail: None,
            };
        }
    };
    let needs_model = summary
        .required_capabilities
        .iter()
        .any(|c| c == "agent.run" || c == "model.vision");
    let mut model_settings: Option<Value> = None;
    if needs_model {
        let resolved = state.service.resolve(None, false, None).await;
        if resolved.get("provider").and_then(Value::as_str) == Some("mock") {
            return StartRunResult {
                ok: false,
                status: 400,
                run: None,
                error: Some("This workflow uses a model node, but no model provider is configured. Configure one in Settings.".into()),
                detail: None,
            };
        }
        model_settings = Some(resolved);
    }
    let mut body = Map::new();
    body.insert("ir".into(), runtime_ir);
    body.insert("workflowVersion".into(), json!(workflow.version));
    body.insert("callbackBaseUrl".into(), json!(runtime_base_url()));
    body.insert("subworkflows".into(), json!(subworkflows));
    if let Some(input) = run_input {
        body.insert("runInput".into(), input);
    }
    if let Some(context) = trigger_context {
        body.insert("triggerContext".into(), context.clone());
    }
    if let Some(auth_obj) = authorization.as_object() {
        for (k, v) in auth_obj {
            body.insert(k.clone(), v.clone());
        }
    }
    if let Some(ms) = model_settings {
        body.insert("modelSettings".into(), ms);
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_else(|_| crate::safe_http::shared_client());
    let url = format!("{}/graphs/runs", state.python_base.trim_end_matches('/'));
    let resp = client
        .post(&url)
        .headers(runtime_headers(request_headers))
        .json(&Value::Object(body))
        .send()
        .await;
    let resp = match resp {
        Ok(r) => r,
        Err(err) => {
            return StartRunResult {
                ok: false,
                status: 502,
                run: None,
                error: Some(err.to_string()),
                detail: None,
            };
        }
    };
    let status = resp.status().as_u16();
    let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !(200..300).contains(&status) {
        let detail = data.get("detail").cloned();
        let error = detail
            .as_ref()
            .and_then(|d| d.get("message"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| data.get("error").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| format!("Run rejected ({status})"));
        return StartRunResult {
            ok: false,
            status,
            run: None,
            error: Some(error),
            detail,
        };
    }
    StartRunResult {
        ok: true,
        status,
        run: data.get("run").cloned(),
        error: None,
        detail: None,
    }
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn auth_from_body(body: &Map<String, Value>, operator: bool) -> AuthOptions {
    AuthOptions {
        operator,
        allow_network: body.get("allowNetwork").and_then(Value::as_bool).unwrap_or(false),
        allow_paper_trading: body.get("allowPaperTrading").and_then(Value::as_bool).unwrap_or(false),
        allow_local_write: body.get("allowLocalWrite").and_then(Value::as_bool).unwrap_or(false),
        allow_write_scopes: body
            .get("allowWriteScopes")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
        allow_live_trading: body.get("allowLiveTrading").and_then(Value::as_bool).unwrap_or(false),
    }
}

async fn list_runtime_runs(
    state: &WorkflowRunsState,
    headers: &HeaderMap,
    workflow_id: &str,
) -> Result<(u16, Value), String> {
    let base = state.python_base.trim_end_matches('/');
    let base_url = format!("{base}/graphs/runs");
    let mut url = Url::parse(&base_url).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("workflowId", workflow_id)
        .append_pair("limit", "50");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(url)
        .headers(runtime_headers(headers))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    Ok((status, data))
}

/* ------------------------------------------------------------ routes */

async fn list_runs(
    State(state): State<WorkflowRunsState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err(error) = ensure_runtime(&state).await {
        return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({"error": error}))).into_response();
    }
    let (status, primary) = match list_runtime_runs(&state, &headers, &id).await {
        Ok(v) => v,
        Err(err) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({"error": err})),
            )
                .into_response();
        }
    };
    if !(200..300).contains(&status) {
        return (
            StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY),
            Json(primary),
        )
            .into_response();
    }
    let mut runs: Vec<Value> = primary
        .get("runs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    // Merge legacy runs keyed by IR document id.
    let legacy_id = load_workflow(state.db.pool(), &id, None)
        .await
        .ok()
        .flatten()
        .and_then(|w| w.ir.get("id").and_then(Value::as_str).map(str::to_string));
    if let Some(legacy_id) = legacy_id.filter(|l| l != &id) {
        if let Ok((lstatus, legacy)) = list_runtime_runs(&state, &headers, &legacy_id).await {
            if (200..300).contains(&lstatus) {
                let seen: HashSet<String> = runs
                    .iter()
                    .filter_map(|r| r.get("id").and_then(Value::as_str).map(str::to_string))
                    .collect();
                if let Some(extra) = legacy.get("runs").and_then(Value::as_array) {
                    for run in extra {
                        let run_id = run.get("id").and_then(Value::as_str).unwrap_or("");
                        if !seen.contains(run_id) {
                            runs.push(run.clone());
                        }
                    }
                }
            }
        }
    }
    let mut out = primary;
    if let Some(obj) = out.as_object_mut() {
        obj.insert("runs".into(), json!(runs));
    }
    Json(out).into_response()
}

async fn start_run(
    State(state): State<WorkflowRunsState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = parse_body(&bytes);
    let run_input = body.get("runInput").cloned();
    if let Some(ref input) = run_input {
        if let Err(error) = validate_run_input(input) {
            return (StatusCode::BAD_REQUEST, Json(json!({"error": error}))).into_response();
        }
    }
    let version = body
        .get("version")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .map(|v| v as i64);
    let operator = body.get("operator").and_then(Value::as_bool).unwrap_or(false);
    let opts = auth_from_body(&body, operator);
    let result = start_persisted_run(&state, &id, version, opts, run_input, None, &headers).await;
    if !result.ok {
        let mut obj = Map::new();
        obj.insert("error".into(), json!(result.error.unwrap_or_else(|| "Run failed".into())));
        if let Some(detail) = result.detail {
            obj.insert("detail".into(), detail);
        }
        return (
            StatusCode::from_u16(result.status).unwrap_or(StatusCode::BAD_REQUEST),
            Json(Value::Object(obj)),
        )
            .into_response();
    }
    (
        StatusCode::from_u16(result.status).unwrap_or(StatusCode::OK),
        Json(json!({"run": result.run.unwrap_or(Value::Null)})),
    )
        .into_response()
}

async fn trigger_run(
    State(state): State<WorkflowRunsState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let raw = String::from_utf8_lossy(&bytes).to_string();
    let run_input = if raw.trim().is_empty() {
        None
    } else {
        match serde_json::from_str::<Value>(&raw) {
            Ok(v) => Some(v),
            Err(_) => Some(json!({"text": raw})),
        }
    };
    if let Some(ref input) = run_input {
        if let Err(error) = validate_run_input(input) {
            return (StatusCode::BAD_REQUEST, Json(json!({"error": error}))).into_response();
        }
    }
    let result = start_persisted_run(
        &state,
        &id,
        None,
        AuthOptions::default(),
        run_input,
        None,
        &headers,
    )
    .await;
    if !result.ok {
        let mut obj = Map::new();
        obj.insert("error".into(), json!(result.error.unwrap_or_else(|| "Run failed".into())));
        if let Some(detail) = result.detail {
            obj.insert("detail".into(), detail);
        }
        return (
            StatusCode::from_u16(result.status).unwrap_or(StatusCode::BAD_REQUEST),
            Json(Value::Object(obj)),
        )
            .into_response();
    }
    (
        StatusCode::from_u16(result.status).unwrap_or(StatusCode::OK),
        Json(json!({"run": result.run.unwrap_or(Value::Null)})),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_run_input_size_and_subworkflow_refs() {
        assert!(validate_run_input(&json!({"a": 1})).is_ok());
        let huge = "x".repeat(MAX_RUN_INPUT_BYTES + 10);
        assert!(validate_run_input(&json!({"text": huge})).is_err());

        let ir = json!({"nodes": [
            {"type": "trigger.webhook"},
            {"type": "flow.subworkflow", "config": {"workflowId": " wf1 ", "version": 2}},
            {"type": "flow.for_each", "config": {"workflowId": "wf2", "version": "3"}},
            {"type": "flow.repeat", "config": {"workflowId": "", "version": 1}},
            {"type": "flow.while", "config": {"workflowId": "wf3", "version": 0}},
            {"type": "data.dataset.load", "config": {"workflowId": "ignored", "version": 1}}
        ]});
        assert_eq!(subworkflow_refs(&ir), vec![("wf1".into(), 2), ("wf2".into(), 3)]);
    }

    #[tokio::test]
    async fn collects_pinned_subworkflows_aligns_ids_and_rejects_cycles() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let path = std::env::temp_dir().join(format!(
            "be-workflow-runs-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE Workflow (id TEXT PRIMARY KEY, currentVersion INTEGER)",
            "CREATE TABLE WorkflowVersion (workflowId TEXT, version INTEGER, ir TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        let child_ir = json!({
            "id": "wf_legacy_child",
            "nodes": [{"type": "data.dataset.load", "version": "1.0.0"}]
        });
        sqlx::query("INSERT INTO Workflow VALUES ('child', 1)")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO WorkflowVersion VALUES ('child', 1, ?1)")
            .bind(child_ir.to_string())
            .execute(db.pool())
            .await
            .unwrap();
        let root = json!({
            "nodes": [{
                "type": "flow.subworkflow",
                "config": {"workflowId": "child", "version": 1}
            }]
        });
        let bundle = collect_subworkflows(db.pool(), &root, "root@1".into())
            .await
            .unwrap();
        assert_eq!(bundle.len(), 1);
        assert_eq!(bundle[0]["id"], "child");
        assert_eq!(bundle[0]["version"], 1);
        assert_eq!(bundle[0]["ir"]["id"], "child");

        // Missing pinned version fails honestly.
        let missing_root = json!({
            "nodes": [{"type": "flow.subworkflow", "config": {"workflowId": "child", "version": 9}}]
        });
        let err = collect_subworkflows(db.pool(), &missing_root, "root@1".into())
            .await
            .unwrap_err();
        assert!(err.contains("Subworkflow child@9 was not found"));

        // Self-cycle is refused.
        let cycle_ir = json!({
            "id": "cycle",
            "nodes": [{"type": "flow.subworkflow", "config": {"workflowId": "cycle", "version": 1}}]
        });
        sqlx::query("INSERT INTO Workflow VALUES ('cycle', 1)")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO WorkflowVersion VALUES ('cycle', 1, ?1)")
            .bind(cycle_ir.to_string())
            .execute(db.pool())
            .await
            .unwrap();
        let cycle_root = json!({
            "nodes": [{"type": "flow.subworkflow", "config": {"workflowId": "cycle", "version": 1}}]
        });
        let err = collect_subworkflows(db.pool(), &cycle_root, "root@1".into())
            .await
            .unwrap_err();
        assert!(err.contains("Subworkflow cycle detected"));

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn authorization_derives_grants_and_refusals_like_ts() {
        let safe_ir = json!({
            "nodes": [
                {"type": "trigger.webhook", "version": "1.0.0"},
                {"type": "data.dataset.load", "version": "1.0.0"}
            ],
            "settings": {}
        });
        // Non-operator is always a safe TEST run.
        let (auth, summary) =
            authorize_graph_run(&safe_ir, &[], &AuthOptions::default()).unwrap();
        assert_eq!(auth["testRun"], true);
        assert_eq!(auth["allowNetwork"], false);
        assert_eq!(summary.required_capabilities, vec!["dataset.read", "webhook.receive"]);

        let net_ir = json!({
            "nodes": [
                {"type": "trigger.webhook", "version": "1.0.0"},
                {"type": "integration.http", "version": "1.0.0"}
            ],
            "settings": {}
        });
        let err = authorize_graph_run(
            &net_ir,
            &[],
            &AuthOptions { operator: true, ..Default::default() },
        )
        .unwrap_err();
        assert!(err.contains("requires network access"));
        let (auth, _) = authorize_graph_run(
            &net_ir,
            &[],
            &AuthOptions { operator: true, allow_network: true, ..Default::default() },
        )
        .unwrap();
        assert_eq!(auth["testRun"], false);
        assert_eq!(auth["allowNetwork"], true);

        let paper_ir = json!({
            "nodes": [{"type": "trading.paper_order", "version": "1.0.0"}],
            "settings": {"executionMode": "paper"}
        });
        let err = authorize_graph_run(
            &paper_ir,
            &[],
            &AuthOptions { operator: true, allow_network: true, ..Default::default() },
        )
        .unwrap_err();
        assert!(err.contains("confirm paper trading"));
        let (auth, _) = authorize_graph_run(
            &paper_ir,
            &[],
            &AuthOptions {
                operator: true,
                allow_network: true,
                allow_paper_trading: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(auth["allowTrading"], true);

        let write_ir = json!({
            "nodes": [{"type": "file.write", "version": "1.0.0", "config": {"scope": "exports"}}],
            "settings": {}
        });
        let err = authorize_graph_run(
            &write_ir,
            &[],
            &AuthOptions { operator: true, allow_network: true, ..Default::default() },
        )
        .unwrap_err();
        assert!(err.contains("exports scope(s)"));
        let (auth, _) = authorize_graph_run(
            &write_ir,
            &[],
            &AuthOptions {
                operator: true,
                allow_network: true,
                allow_write_scopes: vec!["exports".into()],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(auth["allowedWriteScopes"], json!(["exports"]));
    }
}
