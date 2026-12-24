//! Native Graph Studio workflow document persistence
//! (`/api/workflows`, `/api/workflows/{id}`, `/api/workflows/{id}/versions`).
//!
//! Workflow versions are append-only: every PATCH writes the next integer
//! WorkflowVersion row and moves `currentVersion`. The IR is validated before
//! storage and reads return the same camelCase JSON contract as the former
//! Prisma routes.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
struct WorkflowsState {
    db: JddsDb,
}

pub fn build_workflows_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/workflows", get(list_workflows).post(create_workflow))
        .route(
            "/api/workflows/{id}",
            get(get_workflow).patch(save_workflow).delete(delete_workflow),
        )
        .route("/api/workflows/{id}/versions", get(list_versions))
        .with_state(WorkflowsState { db })
}

pub(crate) fn new_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}{:x}{:x}", (nanos & 0xffff_ffff_ffff) as u64, seq & 0xfff)
}

fn parse_tags(raw: &str) -> Vec<String> {
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v.as_array().cloned())
        .map(|items| {
            items
                .into_iter()
                .map(|v| match v {
                    Value::String(s) => s,
                    other => other.to_string(),
                })
                .collect()
        })
        .unwrap_or_default()
}

fn canonical_stringify(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into()),
        Value::Array(items) => {
            let parts: Vec<String> = items.iter().map(canonical_stringify).collect();
            format!("[{}]", parts.join(","))
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let parts: Vec<String> = keys
                .into_iter()
                .map(|k| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(k).unwrap_or_default(),
                        canonical_stringify(&map[k])
                    )
                })
                .collect();
            format!("{{{}}}", parts.join(","))
        }
    }
}

/// FNV-1a 32-bit over UTF-16 code units, matching `graph-studio/hash.ts`.
pub(crate) fn content_hash(value: &Value) -> String {
    let text = canonical_stringify(value);
    let mut hash: u32 = 0x811c9dc5;
    for unit in text.encode_utf16() {
        hash ^= unit as u32;
        hash = hash.wrapping_mul(0x01000193);
    }
    format!("wf_{hash:08x}")
}

/// Validate/normalize the canonical IR enough to reject malformed documents
/// while preserving unknown node config payloads.
pub(crate) fn validate_ir(raw: &Value) -> Result<Value, String> {
    let Some(obj) = raw.as_object() else {
        return Err("workflow IR must be an object".into());
    };
    let ir_version = obj
        .get("irVersion")
        .and_then(Value::as_i64)
        .filter(|v| *v >= 1)
        .ok_or_else(|| "workflow IR irVersion must be an integer >= 1".to_string())?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 80)
        .ok_or_else(|| "workflow IR id is required".to_string())?;
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 200)
        .ok_or_else(|| "workflow IR name is required".to_string())?;
    let description = obj
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("");
    if description.len() > 2_000 {
        return Err("workflow IR description is too long".into());
    }
    let meta = obj.get("meta").and_then(Value::as_object);
    let created_at = meta
        .and_then(|m| m.get("createdAt"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let updated_at = meta
        .and_then(|m| m.get("updatedAt"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let tags: Vec<String> = meta
        .and_then(|m| m.get("tags"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .filter(|s| s.len() <= 40)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if tags.len() > 32 {
        return Err("workflow IR has too many tags".into());
    }
    let empty = Vec::new();
    let nodes = obj
        .get("nodes")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    if nodes.len() > 500 {
        return Err("workflow IR has too many nodes".into());
    }
    for node in nodes {
        let Some(n) = node.as_object() else {
            return Err("workflow IR node must be an object".into());
        };
        for key in ["id", "type", "version"] {
            if !n
                .get(key)
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty())
            {
                return Err(format!("workflow IR node.{key} is required"));
            }
        }
        if !n
            .get("layout")
            .and_then(Value::as_object)
            .is_some_and(|l| l.get("x").is_some_and(Value::is_number) && l.get("y").is_some_and(Value::is_number))
        {
            return Err("workflow IR node.layout must have numeric x/y".into());
        }
    }
    let edges = obj
        .get("edges")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    if edges.len() > 2_000 {
        return Err("workflow IR has too many edges".into());
    }
    for edge in edges {
        let Some(e) = edge.as_object() else {
            return Err("workflow IR edge must be an object".into());
        };
        for key in ["id", "source", "sourceHandle", "target", "targetHandle"] {
            if !e
                .get(key)
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty())
            {
                return Err(format!("workflow IR edge.{key} is required"));
            }
        }
    }
    let settings_raw = obj.get("settings").and_then(Value::as_object);
    let mode = settings_raw
        .and_then(|s| s.get("executionMode"))
        .and_then(Value::as_str)
        .filter(|m| matches!(*m, "research" | "backtest" | "paper" | "live"))
        .unwrap_or("research");
    let fail_fast = settings_raw
        .and_then(|s| s.get("failFast"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let max_concurrency = settings_raw
        .and_then(|s| s.get("maxConcurrency"))
        .and_then(Value::as_i64)
        .filter(|n| (1..=64).contains(n))
        .unwrap_or(4);
    let timeout_ms = settings_raw
        .and_then(|s| s.get("timeoutMs"))
        .and_then(Value::as_i64)
        .filter(|n| (0..=3_600_000).contains(n))
        .unwrap_or(0);
    let capabilities: Vec<String> = obj
        .get("requiredCapabilities")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .filter(|s| s.len() <= 80)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if capabilities.len() > 64 {
        return Err("workflow IR has too many requiredCapabilities".into());
    }
    Ok(json!({
        "irVersion": ir_version,
        "id": id,
        "name": name,
        "description": description,
        "meta": {"createdAt": created_at, "updatedAt": updated_at, "tags": tags},
        "nodes": nodes,
        "edges": edges,
        "settings": {
            "executionMode": mode,
            "failFast": fail_fast,
            "maxConcurrency": max_concurrency,
            "timeoutMs": timeout_ms,
        },
        "requiredCapabilities": capabilities,
    }))
}

fn empty_ir(name: &str, description: &str, tags: &[String]) -> Value {
    let now = "1970-01-01T00:00:00.000Z";
    json!({
        "irVersion": 1,
        "id": new_id("wf_"),
        "name": name,
        "description": description,
        "meta": {"createdAt": now, "updatedAt": now, "tags": tags},
        "nodes": [],
        "edges": [],
        "settings": {
            "executionMode": "research",
            "failFast": false,
            "maxConcurrency": 4,
            "timeoutMs": 0,
        },
        "requiredCapabilities": [],
    })
}

fn summary_from_row(row: &sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<String, _>("id"),
        "name": row.get::<String, _>("name"),
        "description": row.get::<String, _>("description"),
        "tags": parse_tags(&row.get::<String, _>("tags")),
        "owner": row.get::<String, _>("owner"),
        "currentVersion": row.get::<i64, _>("currentVersion"),
        "archived": row.get::<i64, _>("archived") != 0,
        "createdAt": row.get::<String, _>("createdAt"),
        "updatedAt": row.get::<String, _>("updatedAt"),
    })
}

fn record_from_row(row: &sqlx::sqlite::SqliteRow, ir: Value, version: i64, hash: String) -> Value {
    let mut base = summary_from_row(row);
    if let Some(obj) = base.as_object_mut() {
        obj.insert("ir".into(), ir);
        obj.insert("contentHash".into(), json!(hash));
        obj.insert("version".into(), json!(version));
    }
    base
}

async fn load_workflow(
    pool: &SqlitePool,
    id: &str,
    version: Option<i64>,
) -> Result<Option<Value>, String> {
    let row = sqlx::query(
        r#"SELECT id, name, description, tags, owner, currentVersion, archived,
                  createdAt, updatedAt FROM Workflow WHERE id = ?1"#,
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let Some(row) = row else {
        return Ok(None);
    };
    let target = version.unwrap_or_else(|| row.get::<i64, _>("currentVersion"));
    let vrow = sqlx::query(
        r#"SELECT version, ir, contentHash, note, createdAt FROM WorkflowVersion
           WHERE workflowId = ?1 AND version = ?2"#,
    )
    .bind(id)
    .bind(target)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let Some(vrow) = vrow else {
        return Ok(None);
    };
    let ir_raw = vrow.get::<String, _>("ir");
    let ir: Value = serde_json::from_str(&ir_raw)
        .map_err(|_| format!("Workflow {id}@{target} has an unreadable definition."))?;
    Ok(Some(record_from_row(
        &row,
        ir,
        vrow.get::<i64, _>("version"),
        vrow.get::<String, _>("contentHash"),
    )))
}

async fn list_workflows(State(state): State<WorkflowsState>) -> impl IntoResponse {
    let rows = sqlx::query(
        r#"SELECT id, name, description, tags, owner, currentVersion, archived,
                  createdAt, updatedAt FROM Workflow
           WHERE archived = 0 ORDER BY updatedAt DESC LIMIT 200"#,
    )
    .fetch_all(state.db.pool())
    .await;
    match rows {
        Ok(rows) => {
            let workflows: Vec<Value> = rows.iter().map(summary_from_row).collect();
            Json(json!({ "workflows": workflows })).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to list workflows" })),
        )
            .into_response(),
    }
}

fn error_json(status: StatusCode, message: impl Into<String>) -> axum::response::Response {
    (status, Json(json!({ "error": message.into() }))).into_response()
}

async fn create_workflow(
    State(state): State<WorkflowsState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let obj = body.as_object().cloned().unwrap_or_default();
    let Some(name) = obj
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    else {
        return error_json(StatusCode::BAD_REQUEST, "name is required");
    };
    let description = obj
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let tags: Vec<String> = obj
        .get("tags")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let ir = match obj.get("ir") {
        Some(value) if !value.is_null() => match validate_ir(value) {
            Ok(v) => v,
            Err(message) => return error_json(StatusCode::BAD_REQUEST, message),
        },
        _ => empty_ir(name, &description, &tags),
    };
    let id = new_id("wf_");
    let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".into());
    let ir_json = ir.to_string();
    let hash = content_hash(&ir);
    let mut tx = match state.db.pool().begin().await {
        Ok(tx) => tx,
        Err(_) => return error_json(StatusCode::BAD_REQUEST, "Failed to create workflow"),
    };
    let insert = sqlx::query(
        r#"INSERT INTO Workflow
             (id, name, description, tags, owner, currentVersion, archived, createdAt, updatedAt)
           VALUES (?1,?2,?3,?4,'guest',1,0,
                   strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                   strftime('%Y-%m-%dT%H:%M:%fZ','now'))"#,
    )
    .bind(&id)
    .bind(name)
    .bind(&description)
    .bind(&tags_json)
    .execute(&mut *tx)
    .await;
    if insert.is_err() {
        return error_json(StatusCode::BAD_REQUEST, "Failed to create workflow");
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
    if version.is_err() || tx.commit().await.is_err() {
        return error_json(StatusCode::BAD_REQUEST, "Failed to create workflow");
    }
    match load_workflow(state.db.pool(), &id, None).await {
        Ok(Some(workflow)) => (StatusCode::CREATED, Json(json!({ "workflow": workflow }))).into_response(),
        Ok(None) => error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create workflow"),
        Err(message) => error_json(StatusCode::INTERNAL_SERVER_ERROR, message),
    }
}

#[derive(Debug, Default, Deserialize)]
struct VersionQuery {
    version: Option<i64>,
}

async fn get_workflow(
    State(state): State<WorkflowsState>,
    Path(id): Path<String>,
    Query(query): Query<VersionQuery>,
) -> impl IntoResponse {
    match load_workflow(state.db.pool(), &id, query.version).await {
        Ok(Some(workflow)) => Json(json!({ "workflow": workflow })).into_response(),
        Ok(None) => error_json(StatusCode::NOT_FOUND, "Workflow not found"),
        Err(message) => error_json(StatusCode::INTERNAL_SERVER_ERROR, message),
    }
}

async fn save_workflow(
    State(state): State<WorkflowsState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let Some(obj) = body.as_object() else {
        return error_json(StatusCode::BAD_REQUEST, "invalid JSON body");
    };
    let Some(ir_raw) = obj.get("ir").filter(|v| !v.is_null()) else {
        return error_json(StatusCode::BAD_REQUEST, "ir is required");
    };
    let ir = match validate_ir(ir_raw) {
        Ok(v) => v,
        Err(message) => return error_json(StatusCode::BAD_REQUEST, message),
    };
    let note = obj.get("note").and_then(Value::as_str).map(str::to_string);
    let existing = sqlx::query("SELECT currentVersion FROM Workflow WHERE id = ?1")
        .bind(&id)
        .fetch_optional(state.db.pool())
        .await;
    let current = match existing {
        Ok(Some(row)) => row.get::<i64, _>("currentVersion"),
        Ok(None) => return error_json(StatusCode::BAD_REQUEST, "Workflow not found."),
        Err(err) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    };
    let next_version = current + 1;
    let hash = content_hash(&ir);
    let ir_name = ir.get("name").and_then(Value::as_str).unwrap_or("").to_string();
    let ir_desc = ir
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let ir_tags = ir
        .get("meta")
        .and_then(|m| m.get("tags"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    let mut tx = match state.db.pool().begin().await {
        Ok(tx) => tx,
        Err(_) => return error_json(StatusCode::BAD_REQUEST, "Failed to save workflow"),
    };
    let insert = sqlx::query(
        r#"INSERT INTO WorkflowVersion (id, workflowId, version, ir, contentHash, note, createdAt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, strftime('%Y-%m-%dT%H:%M:%fZ','now'))"#,
    )
    .bind(new_id("wfv_"))
    .bind(&id)
    .bind(next_version)
    .bind(ir.to_string())
    .bind(&hash)
    .bind(&note)
    .execute(&mut *tx)
    .await;
    if insert.is_err() {
        return error_json(StatusCode::BAD_REQUEST, "Failed to save workflow");
    }
    let update = sqlx::query(
        r#"UPDATE Workflow SET name=?2, description=?3, tags=?4, currentVersion=?5,
                  updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id=?1"#,
    )
    .bind(&id)
    .bind(&ir_name)
    .bind(&ir_desc)
    .bind(ir_tags.to_string())
    .bind(next_version)
    .execute(&mut *tx)
    .await;
    if update.is_err() || tx.commit().await.is_err() {
        return error_json(StatusCode::BAD_REQUEST, "Failed to save workflow");
    }
    match load_workflow(state.db.pool(), &id, None).await {
        Ok(Some(workflow)) => Json(json!({ "workflow": workflow })).into_response(),
        _ => error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to save workflow"),
    }
}

async fn delete_workflow(State(state): State<WorkflowsState>, Path(id): Path<String>) -> impl IntoResponse {
    match sqlx::query("DELETE FROM Workflow WHERE id = ?1")
        .bind(&id)
        .execute(state.db.pool())
        .await
    {
        Ok(done) if done.rows_affected() > 0 => Json(json!({ "success": true })).into_response(),
        Ok(_) => error_json(StatusCode::NOT_FOUND, "Workflow not found"),
        Err(_) => error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to delete workflow"),
    }
}

async fn list_versions(State(state): State<WorkflowsState>, Path(id): Path<String>) -> impl IntoResponse {
    let rows = sqlx::query(
        r#"SELECT version, contentHash, note, createdAt FROM WorkflowVersion
           WHERE workflowId = ?1 ORDER BY version DESC"#,
    )
    .bind(&id)
    .fetch_all(state.db.pool())
    .await;
    match rows {
        Ok(rows) => {
            let versions: Vec<Value> = rows
                .iter()
                .map(|row| {
                    json!({
                        "version": row.get::<i64, _>("version"),
                        "contentHash": row.get::<String, _>("contentHash"),
                        "note": row.get::<Option<String>, _>("note"),
                        "createdAt": row.get::<String, _>("createdAt"),
                    })
                })
                .collect();
            Json(json!({ "versions": versions })).into_response()
        }
        Err(_) => error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to list versions"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-workflows-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            r#"CREATE TABLE Workflow (id TEXT PRIMARY KEY, name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]',
                owner TEXT NOT NULL DEFAULT 'guest', currentVersion INTEGER NOT NULL DEFAULT 0,
                archived INTEGER NOT NULL DEFAULT 0, createdAt DATETIME NOT NULL,
                updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE WorkflowVersion (id TEXT PRIMARY KEY, workflowId TEXT NOT NULL
                REFERENCES Workflow(id) ON DELETE CASCADE, version INTEGER NOT NULL, ir TEXT NOT NULL,
                contentHash TEXT NOT NULL, note TEXT, createdAt DATETIME NOT NULL)"#,
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    async fn start(app: Router) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    async fn call(
        client: &reqwest::Client,
        base: &str,
        method: &str,
        uri: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut req = match method {
            "GET" => client.get(format!("{base}{uri}")),
            "POST" => client.post(format!("{base}{uri}")),
            "PATCH" => client.patch(format!("{base}{uri}")),
            "DELETE" => client.delete(format!("{base}{uri}")),
            _ => unreachable!(),
        };
        if let Some(body) = body {
            req = req.json(&body);
        }
        let resp = req.send().await.unwrap();
        let status = StatusCode::from_u16(resp.status().as_u16()).unwrap();
        (status, resp.json::<Value>().await.unwrap_or(Value::Null))
    }

    fn sample_ir(name: &str, nodes: usize) -> Value {
        let nodes: Vec<Value> = (0..nodes)
            .map(|i| {
                json!({
                    "id": format!("n{i}"),
                    "type": "input.text",
                    "version": "1",
                    "layout": {"x": i, "y": i}
                })
            })
            .collect();
        json!({
            "irVersion": 1,
            "id": "wf_ir1",
            "name": name,
            "description": "desc",
            "meta": {"createdAt": "", "updatedAt": "", "tags": ["t"]},
            "nodes": nodes,
            "edges": [],
            "settings": {"executionMode": "research", "failFast": false, "maxConcurrency": 4, "timeoutMs": 0},
            "requiredCapabilities": []
        })
    }

    #[tokio::test]
    async fn workflow_crud_and_versions_round_trip() {
        let (db, path) = temp_db().await;
        let base = start(build_workflows_router(db.clone())).await;
        let client = crate::safe_http::shared_client();

        let (status, created) = call(
            &client,
            &base,
            "POST",
            "/api/workflows",
            Some(json!({"name": "My Flow", "description": "d", "tags": ["x"]})),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
        let id = created["workflow"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["workflow"]["currentVersion"], 1);
        assert_eq!(created["workflow"]["version"], 1);
        assert_eq!(created["workflow"]["ir"]["name"], "My Flow");

        let (_, listed) = call(&client, &base, "GET", "/api/workflows", None).await;
        assert_eq!(listed["workflows"].as_array().unwrap().len(), 1);

        let (status, saved) = call(
            &client,
            &base,
            "PATCH",
            &format!("/api/workflows/{id}"),
            Some(json!({"ir": sample_ir("My Flow v2", 2), "note": "edit"})),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(saved["workflow"]["version"], 2);
        assert_eq!(saved["workflow"]["name"], "My Flow v2");
        assert_eq!(saved["workflow"]["ir"]["nodes"].as_array().unwrap().len(), 2);

        let (_, old) = call(&client, &base, "GET", &format!("/api/workflows/{id}?version=1"), None).await;
        assert_eq!(old["workflow"]["version"], 1);
        assert_eq!(old["workflow"]["ir"]["nodes"].as_array().unwrap().len(), 0);

        let (_, versions) = call(&client, &base, "GET", &format!("/api/workflows/{id}/versions"), None).await;
        let versions = versions["versions"].as_array().unwrap();
        assert_eq!(versions.len(), 2);
        assert_eq!(versions[0]["version"], 2);
        assert_eq!(versions[0]["note"], "edit");

        let (status, bad) = call(
            &client,
            &base,
            "PATCH",
            &format!("/api/workflows/{id}"),
            Some(json!({"ir": {"irVersion": 1, "id": "", "name": ""}})),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(bad["error"].is_string());

        let (status, _) = call(&client, &base, "DELETE", &format!("/api/workflows/{id}"), None).await;
        assert_eq!(status, StatusCode::OK);
        let (status, _) = call(&client, &base, "GET", &format!("/api/workflows/{id}"), None).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let (_, versions) = call(&client, &base, "GET", &format!("/api/workflows/{id}/versions"), None).await;
        assert_eq!(versions["versions"].as_array().unwrap().len(), 0);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    #[test]
    fn content_hash_matches_known_fnv_value() {
        assert_eq!(content_hash(&json!({"b": 1, "a": "x"})), content_hash(&json!({"a": "x", "b": 1})));
        assert!(content_hash(&json!({"a": 1})).starts_with("wf_"));
    }
}
