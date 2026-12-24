//! Native `POST /api/workflows/generate` — asks the Python graph planner for a
//! validated workflow IR with in-memory model credentials and saves it through
//! the same JDDS store the workflow gallery uses. Mirrors the former Next route.

use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use be_secrets::SecretVault;
use serde_json::{json, Map, Value};

use crate::guard;
use crate::model_settings::ModelSettingsService;
use crate::workflows::{content_hash, new_id, validate_ir};

#[derive(Clone)]
struct GenerateState {
    db: JddsDb,
    python_base: String,
    model_settings: ModelSettingsService,
}

pub fn build_workflow_generate_router(
    db: JddsDb,
    python_base: impl Into<String>,
    vault: SecretVault,
) -> Router {
    let model_settings = ModelSettingsService::new(db.clone(), vault);
    Router::new()
        .route("/api/workflows/generate", post(post_generate))
        .with_state(GenerateState {
            db,
            python_base: python_base.into(),
            model_settings,
        })
}

fn error_json(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

fn model_settings_payload(active: &Value) -> Value {
    let mut out = Map::new();
    for key in ["provider", "baseUrl", "apiKey", "model"] {
        if let Some(v) = active.get(key) {
            out.insert(key.into(), v.clone());
        }
    }
    for key in [
        "apiKeyHeader",
        "apiKeyPrefix",
        "extraHeaders",
        "privacyMode",
        "contextWindow",
    ] {
        if let Some(v) = active.get(key) {
            out.insert(key.into(), v.clone());
        }
    }
    Value::Object(out)
}

fn plan_failure(plan: &Value) -> String {
    let messages: Vec<String> = plan
        .get("errors")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|e| e.get("message").and_then(Value::as_str))
                .filter(|m| !m.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if messages.is_empty() {
        "The model did not return a usable workflow.".into()
    } else {
        messages.join("; ")
    }
}

async fn post_generate(
    State(state): State<GenerateState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body: Map<String, Value> = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let objective = body
        .get("objective")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if objective.chars().count() < 8 {
        return error_json(
            StatusCode::BAD_REQUEST,
            "Describe the workflow you want in a sentence (at least a few words).",
        );
    }
    if objective.chars().count() > 4000 {
        return error_json(StatusCode::BAD_REQUEST, "That description is too long.");
    }

    let active = state
        .model_settings
        .resolve(None, false, None)
        .await;
    if active.get("provider").and_then(Value::as_str) == Some("mock") {
        return error_json(
            StatusCode::BAD_REQUEST,
            "Creating a workflow needs a configured model provider. Configure one in Settings.",
        );
    }
    let model_settings = model_settings_payload(&active);

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(110))
        .build()
    {
        Ok(client) => client,
        Err(err) => return error_json(StatusCode::BAD_GATEWAY, &err.to_string()),
    };
    let url = format!(
        "{}/graphs/plan",
        state.python_base.trim_end_matches('/')
    );
    let mut req = client.post(url).json(&json!({
        "objective": objective,
        "modelSettings": model_settings,
    }));
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    if let Some(user) = headers.get("x-eclipse-user").and_then(|v| v.to_str().ok()) {
        req = req.header("x-harness-user", user);
    }
    let resp = match req.send().await {
        Ok(resp) => resp,
        Err(err) => {
            let message = if err.to_string().trim().is_empty() {
                "Graph planning failed".to_string()
            } else {
                err.to_string()
            };
            return error_json(StatusCode::BAD_GATEWAY, &message);
        }
    };
    let status = resp.status();
    let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let detail = data
            .get("detail")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| {
                data.get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .unwrap_or_else(|| format!("Graph planning failed ({}).", status.as_u16()));
        let mapped = StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        return error_json(mapped, &detail);
    }
    let plan = data;
    let plan_ok = plan.get("ok").and_then(Value::as_bool) == Some(true);
    let plan_ir = plan.get("ir").filter(|v| !v.is_null());
    if !plan_ok || plan_ir.is_none() {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "error": plan_failure(&plan),
                "errors": plan.get("errors").cloned().unwrap_or_else(|| json!([])),
                "warnings": plan.get("warnings").cloned().unwrap_or_else(|| json!([])),
            })),
        )
            .into_response();
    }
    let raw_ir = plan_ir.unwrap().clone();
    let mut ir = match validate_ir(&raw_ir) {
        Ok(ir) => ir,
        Err(message) => return error_json(StatusCode::BAD_REQUEST, &message),
    };
    let requested_name: String = body
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .map(|s| s.chars().take(120).collect())
        .unwrap_or_default();
    let ir_name = ir
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let name = if !requested_name.is_empty() {
        requested_name
    } else if !ir_name.is_empty() {
        ir_name
    } else {
        "Generated workflow".to_string()
    };
    if let Some(obj) = ir.as_object_mut() {
        obj.insert("name".into(), json!(name));
    }
    let ir_description = ir
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let description = if ir_description.is_empty() {
        format!("Generated from: {objective}")
    } else {
        ir_description
    };
    let tags = vec!["generated".to_string()];
    let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".into());
    let ir_json = ir.to_string();
    let hash = content_hash(&ir);
    let id = new_id("wf_");
    let pool = state.db.pool();
    let mut tx = match pool.begin().await {
        Ok(tx) => tx,
        Err(err) => return error_json(StatusCode::BAD_REQUEST, &err.to_string()),
    };
    let insert = sqlx::query(
        r#"INSERT INTO Workflow
             (id, name, description, tags, owner, currentVersion, archived, createdAt, updatedAt)
           VALUES (?1, ?2, ?3, ?4, 'guest', 1, 0,
                   strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                   strftime('%Y-%m-%dT%H:%M:%fZ','now'))"#,
    )
    .bind(&id)
    .bind(&name)
    .bind(&description)
    .bind(&tags_json)
    .execute(&mut *tx)
    .await;
    if let Err(err) = insert {
        return error_json(StatusCode::BAD_REQUEST, &err.to_string());
    }
    let version = sqlx::query(
        r#"INSERT INTO WorkflowVersion (id, workflowId, version, ir, contentHash, note, createdAt)
           VALUES (?1, ?2, 1, ?3, ?4, 'Initial version', strftime('%Y-%m-%dT%H:%M:%fZ','now'))"#,
    )
    .bind(new_id("wfv_"))
    .bind(&id)
    .bind(&ir_json)
    .bind(&hash)
    .execute(&mut *tx)
    .await;
    if let Err(err) = version {
        return error_json(StatusCode::BAD_REQUEST, &err.to_string());
    }
    if let Err(err) = tx.commit().await {
        return error_json(StatusCode::BAD_REQUEST, &err.to_string());
    }

    let node_count = plan
        .get("nodeCount")
        .and_then(Value::as_i64)
        .unwrap_or_else(|| {
            ir.get("nodes")
                .and_then(Value::as_array)
                .map(|a| a.len() as i64)
                .unwrap_or(0)
        });
    let edge_count = plan
        .get("edgeCount")
        .and_then(Value::as_i64)
        .unwrap_or_else(|| {
            ir.get("edges")
                .and_then(Value::as_array)
                .map(|a| a.len() as i64)
                .unwrap_or(0)
        });
    let execution_mode = plan
        .get("executionMode")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| {
            ir.get("settings")
                .and_then(|s| s.get("executionMode"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| "research".into());
    let warnings = plan
        .get("warnings")
        .cloned()
        .unwrap_or_else(|| json!([]));

    (
        StatusCode::CREATED,
        Json(json!({
            "workflow": {
                "id": id,
                "name": name,
                "description": description,
                "currentVersion": 1,
            },
            "plan": {
                "nodeCount": node_count,
                "edgeCount": edge_count,
                "executionMode": execution_mode,
                "warnings": warnings,
            },
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_secrets::MemorySecretStore;
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    fn ir_json() -> Value {
        json!({
            "irVersion": 1,
            "id": "wf_plan_1",
            "name": "Planned workflow",
            "description": "",
            "meta": {"createdAt": "", "updatedAt": "", "tags": []},
            "nodes": [{
                "id": "n1",
                "type": "trigger.manual",
                "version": "1",
                "label": "Start",
                "config": {},
                "layout": {"x": 0, "y": 0}
            }],
            "edges": [],
            "settings": {"executionMode": "research", "failFast": false, "maxConcurrency": 4, "timeoutMs": 0},
            "requiredCapabilities": []
        })
    }

    #[tokio::test]
    async fn generate_saves_planned_workflow_and_maps_plan_failures() {
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new().route(
            "/graphs/plan",
            post(|Json(body): Json<Value>| async move {
                let obj = body.get("objective").and_then(Value::as_str).unwrap_or("");
                if obj.contains("fail") {
                    return (
                        StatusCode::OK,
                        Json(json!({
                            "ok": false,
                            "errors": [{"message": "missing trigger"}, {"message": "bad edge"}],
                            "warnings": ["w1"]
                        })),
                    );
                }
                if obj.contains("upstream") {
                    return (
                        StatusCode::BAD_GATEWAY,
                        Json(json!({"detail": "planner exploded"})),
                    );
                }
                let model_settings = body.get("modelSettings").cloned().unwrap_or(Value::Null);
                let mut ir = ir_json();
                // Echo whether credentials reached the planner (in memory only).
                if model_settings.get("provider").and_then(Value::as_str) == Some("openai") {
                    ir["description"] = json!(format!(
                        "plans with {}",
                        model_settings.get("model").and_then(Value::as_str).unwrap_or("")
                    ));
                }
                (
                    StatusCode::OK,
                    Json(json!({
                        "ok": true,
                        "ir": ir,
                        "nodeCount": 1,
                        "edgeCount": 0,
                        "executionMode": "research",
                        "warnings": ["note"]
                    })),
                )
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });

        let path = std::env::temp_dir().join(format!(
            "be-workflow-generate-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)",
            "CREATE TABLE Workflow (id TEXT PRIMARY KEY, name TEXT, description TEXT, tags TEXT, owner TEXT, currentVersion INTEGER, archived INTEGER, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE WorkflowVersion (id TEXT PRIMARY KEY, workflowId TEXT, version INTEGER, ir TEXT, contentHash TEXT, note TEXT, createdAt TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        sqlx::query("INSERT INTO SystemConfig (key, value) VALUES ('llm_config', ?1)")
            .bind(
                json!({
                    "provider": "openai",
                    "baseUrl": "https://api.openai.com/v1",
                    "model": "gpt-5",
                    "apiKey": "sk-test"
                })
                .to_string(),
            )
            .execute(db.pool())
            .await
            .unwrap();
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_workflow_generate_router(db.clone(), format!("http://{py_addr}"), vault);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let short = client
            .post(format!("{base}/api/workflows/generate"))
            .json(&json!({"objective": "short"}))
            .send()
            .await
            .unwrap();
        assert_eq!(short.status(), StatusCode::BAD_REQUEST);

        let created: Value = client
            .post(format!("{base}/api/workflows/generate"))
            .json(&json!({"objective": "Watch oil shipping each morning", "name": "Oil Watch"}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let wf = &created["workflow"];
        assert_eq!(wf["name"], "Oil Watch");
        let id = wf["id"].as_str().unwrap();
        assert_eq!(created["plan"]["nodeCount"], 1);
        assert_eq!(created["plan"]["edgeCount"], 0);
        assert_eq!(created["plan"]["warnings"], json!(["note"]));
        let stored = sqlx::query_as::<_, (String, String, String, String)>(
            "SELECT name, description, tags, owner FROM Workflow WHERE id = ?1",
        )
        .bind(id)
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(stored.0, "Oil Watch");
        // The IR description was empty (planner echoed model settings into the
        // IR only when provider matched), wait: it did match, so description set.
        assert_eq!(stored.1, "plans with gpt-5");
        assert_eq!(stored.2, "[\"generated\"]");
        assert_eq!(stored.3, "guest");
        let ver = sqlx::query_as::<_, (i64, String, String)>(
            "SELECT version, contentHash, ir FROM WorkflowVersion WHERE workflowId = ?1",
        )
        .bind(id)
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(ver.0, 1);
        assert!(ver.1.starts_with("wf_"));
        let parsed: Value = serde_json::from_str(&ver.2).unwrap();
        assert_eq!(parsed["name"], "Oil Watch");

        let failed = client
            .post(format!("{base}/api/workflows/generate"))
            .json(&json!({"objective": "please fail this workflow"}))
            .send()
            .await
            .unwrap();
        assert_eq!(failed.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let failed_body: Value = failed.json().await.unwrap();
        assert_eq!(failed_body["error"], "missing trigger; bad edge");
        assert_eq!(failed_body["warnings"], json!(["w1"]));

        let upstream = client
            .post(format!("{base}/api/workflows/generate"))
            .json(&json!({"objective": "please hit upstream error"}))
            .send()
            .await
            .unwrap();
        assert_eq!(upstream.status(), StatusCode::BAD_GATEWAY);
        let upstream_body: Value = upstream.json().await.unwrap();
        assert_eq!(upstream_body["error"], "planner exploded");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
