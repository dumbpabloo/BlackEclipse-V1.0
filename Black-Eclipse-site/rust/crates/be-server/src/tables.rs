//! Native JDDS user data-table routes (`/api/tables`, `/api/tables/{id}`).
//!
//! Ports the Prisma-backed spreadsheet-style user tables (n8n Data Tables
//! equivalent): operator-authored scratch data separate from connector-fed
//! datasets and canonical market tables. Columns/values stay JSON text in
//! `DataTable`/`DataTableRow`; responses match the former Next routes.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

const MAX_NAME: usize = 120;
const MAX_COLUMNS: usize = 60;
const MAX_CELL_JSON_BYTES: usize = 1_000_000;
const COLUMN_TYPES: [&str; 5] = ["string", "number", "boolean", "date", "json"];

#[derive(Clone)]
struct TablesState {
    db: JddsDb,
}

pub fn build_tables_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/tables", get(list_tables).post(create_table))
        .route(
            "/api/tables/{id}",
            get(get_table).post(update_table).delete(delete_table),
        )
        .with_state(TablesState { db })
}

fn new_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}{:x}{:x}", (nanos & 0xffff_ffff_ffff) as u64, seq & 0xfff)
}

fn column_id(used: &mut std::collections::HashSet<String>) -> String {
    loop {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
        let raw = format!("col_{:x}{:x}{:x}", nanos & 0xffff_ffff, (nanos >> 32) & 0xffff, seq);
        let id = raw.chars().take(12).collect::<String>();
        let id = if id.len() < 12 { raw } else { id };
        if used.insert(id.clone()) {
            return id;
        }
    }
}

fn is_column_type(value: Option<&Value>) -> Option<&'static str> {
    value
        .and_then(Value::as_str)
        .and_then(|s| COLUMN_TYPES.iter().find(|t| **t == s).copied())
}

fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn column_id_from(value: Option<&Value>, used: &mut std::collections::HashSet<String>) -> String {
    let candidate = value
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    match candidate {
        Some(id) if !used.contains(&id) => {
            used.insert(id.clone());
            id
        }
        _ => column_id(used),
    }
}

fn parse_columns(raw: &str) -> Vec<Value> {
    let Ok(parsed) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let Some(items) = parsed.as_array() else {
        return Vec::new();
    };
    let mut used = std::collections::HashSet::new();
    let mut columns = Vec::new();
    for item in items {
        let Some(record) = item.as_object() else { continue };
        let name = record
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if name.is_empty() {
            continue;
        }
        let id = column_id_from(record.get("id"), &mut used);
        let kind = is_column_type(record.get("type")).unwrap_or("string");
        columns.push(json!({"id": id, "name": truncate_chars(name, MAX_NAME), "type": kind}));
        if columns.len() >= MAX_COLUMNS {
            break;
        }
    }
    columns
}

fn normalise_columns(input: Option<&Value>) -> Result<Vec<Value>, String> {
    let Some(items) = input.and_then(Value::as_array) else {
        return Err("columns must be an array".into());
    };
    let mut used = std::collections::HashSet::new();
    let mut columns = Vec::new();
    for item in items {
        let Some(record) = item.as_object() else { continue };
        let name = record
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if name.is_empty() {
            continue;
        }
        let id = column_id_from(record.get("id"), &mut used);
        let kind = is_column_type(record.get("type")).unwrap_or("string");
        columns.push(json!({"id": id, "name": truncate_chars(name, MAX_NAME), "type": kind}));
        if columns.len() > MAX_COLUMNS {
            return Err(format!("A table can have at most {MAX_COLUMNS} columns"));
        }
    }
    if columns.is_empty() {
        return Err("A table needs at least one column".into());
    }
    Ok(columns)
}

fn normalise_values(input: Option<&Value>, columns: &[Value]) -> Result<Map<String, Value>, String> {
    let Some(input) = input else { return Ok(Map::new()) };
    match input {
        Value::Null => return Ok(Map::new()),
        Value::Object(obj) => {
            let allowed: std::collections::HashSet<&str> = columns
                .iter()
                .filter_map(|c| c.get("id").and_then(Value::as_str))
                .collect();
            let mut values = Map::new();
            for (key, value) in obj {
                if !allowed.contains(key.as_str()) {
                    continue;
                }
                values.insert(key.clone(), value.clone());
            }
            let size = serde_json::to_string(&Value::Object(values.clone()))
                .map(|s| s.len())
                .unwrap_or(0);
            if size > MAX_CELL_JSON_BYTES {
                return Err("Row exceeds the 1 MB row limit".into());
            }
            Ok(values)
        }
        _ => Err("values must be an object".into()),
    }
}

fn parse_values(raw: &str) -> Map<String, Value> {
    match serde_json::from_str::<Value>(raw) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

fn iso_z(raw: &str) -> String {
    if let Some(stem) = raw.strip_suffix("+00:00") {
        format!("{stem}Z")
    } else {
        raw.to_string()
    }
}

async fn load_rows(pool: &SqlitePool, table_id: &str) -> Result<Vec<Value>, sqlx::Error> {
    let rows = sqlx::query(
        r#"SELECT id, "values", position, createdAt, updatedAt
           FROM DataTableRow WHERE tableId = ?1
           ORDER BY position ASC, createdAt ASC"#,
    )
    .bind(table_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .iter()
        .map(|row| {
            json!({
                "id": row.get::<String, _>("id"),
                "values": Value::Object(parse_values(&row.get::<String, _>("values"))),
                "position": row.get::<i64, _>("position"),
                "createdAt": iso_z(&row.get::<String, _>("createdAt")),
                "updatedAt": iso_z(&row.get::<String, _>("updatedAt")),
            })
        })
        .collect())
}

async fn load_detail(pool: &SqlitePool, id: &str) -> Result<Option<Value>, sqlx::Error> {
    let table = sqlx::query(
        r#"SELECT id, name, description, columns, createdAt, updatedAt
           FROM DataTable WHERE id = ?1"#,
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    let Some(table) = table else { return Ok(None) };
    let rows = load_rows(pool, id).await?;
    let columns = parse_columns(&table.get::<String, _>("columns"));
    Ok(Some(json!({
        "table": {
            "id": table.get::<String, _>("id"),
            "name": table.get::<String, _>("name"),
            "description": table.get::<Option<String>, _>("description").unwrap_or_default(),
            "columns": columns,
            "createdAt": iso_z(&table.get::<String, _>("createdAt")),
            "updatedAt": iso_z(&table.get::<String, _>("updatedAt")),
        },
        "rows": rows,
    })))
}

async fn list_tables(State(state): State<TablesState>) -> impl IntoResponse {
    let result = sqlx::query(
        r#"SELECT t.id, t.name, t.description, t.columns, t.createdAt, t.updatedAt,
                  (SELECT COUNT(*) FROM DataTableRow r WHERE r.tableId = t.id) AS rowCount
           FROM DataTable t ORDER BY t.updatedAt DESC"#,
    )
    .fetch_all(state.db.pool())
    .await;
    match result {
        Ok(rows) => {
            let tables: Vec<Value> = rows
                .iter()
                .map(|row| {
                    let columns = parse_columns(&row.get::<String, _>("columns"));
                    json!({
                        "id": row.get::<String, _>("id"),
                        "name": row.get::<String, _>("name"),
                        "description": row.get::<Option<String>, _>("description").unwrap_or_default(),
                        "columnCount": columns.len(),
                        "rowCount": row.get::<i64, _>("rowCount"),
                        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
                        "updatedAt": iso_z(&row.get::<String, _>("updatedAt")),
                    })
                })
                .collect();
            Json(json!({"tables": tables})).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to load tables"})),
        )
            .into_response(),
    }
}

async fn create_table(
    State(state): State<TablesState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let obj = body.as_object().cloned().unwrap_or_default();
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if name.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "Table name is required"})))
            .into_response();
    }
    let columns = match normalise_columns(obj.get("columns")) {
        Ok(columns) => columns,
        Err(message) => {
            return (StatusCode::BAD_REQUEST, Json(json!({"error": message}))).into_response();
        }
    };
    let description = match obj.get("description").and_then(Value::as_str) {
        Some(text) => Some(truncate_chars(text.trim(), 500)),
        None => None,
    };
    let id = new_id("tbl");
    let columns_json = serde_json::to_string(&columns).unwrap_or_else(|_| "[]".into());
    let insert = sqlx::query(
        r#"INSERT INTO DataTable (id, name, description, columns, createdAt, updatedAt)
           VALUES (?1, ?2, ?3, ?4,
                   strftime('%Y-%m-%dT%H:%M:%f+00:00','now'),
                   strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#,
    )
    .bind(&id)
    .bind(truncate_chars(name, MAX_NAME))
    .bind(description)
    .bind(columns_json)
    .execute(state.db.pool())
    .await;
    if insert.is_err() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "Failed to create table"})))
            .into_response();
    }
    match load_detail(state.db.pool(), &id).await {
        Ok(Some(detail)) => (StatusCode::CREATED, Json(json!({"table": detail}))).into_response(),
        _ => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to create table"})),
        )
            .into_response(),
    }
}

fn error_for(message: String) -> Response {
    let status = if message.to_lowercase().contains("not found") {
        StatusCode::NOT_FOUND
    } else {
        StatusCode::BAD_REQUEST
    };
    (status, Json(json!({"error": message}))).into_response()
}

async fn get_table(
    State(state): State<TablesState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match load_detail(state.db.pool(), &id).await {
        Ok(Some(detail)) => Json(json!({"table": detail})).into_response(),
        Ok(None) => (StatusCode::NOT_FOUND, Json(json!({"error": "Table not found"})))
            .into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to load table"})),
        )
            .into_response(),
    }
}

async fn update_table(
    State(state): State<TablesState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let obj = body.as_object().cloned().unwrap_or_default();
    let action = obj.get("action").and_then(Value::as_str).unwrap_or("");
    let pool = state.db.pool();

    if action == "update_meta" {
        let existing = sqlx::query("SELECT id, name, description FROM DataTable WHERE id = ?1")
            .bind(&id)
            .fetch_optional(pool)
            .await;
        let existing = match existing {
            Ok(Some(row)) => row,
            Ok(None) => return error_for("Table not found".into()),
            Err(err) => return error_for(err.to_string()),
        };
        let new_name = obj
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| truncate_chars(s, MAX_NAME))
            .unwrap_or_else(|| existing.get::<String, _>("name"));
        let new_desc = match obj.get("description").and_then(Value::as_str) {
            Some(text) => Some(truncate_chars(text.trim(), 500)),
            None => existing.get::<Option<String>, _>("description"),
        };
        if let Err(err) = sqlx::query(
            r#"UPDATE DataTable SET name = ?2, description = ?3,
                      updatedAt = strftime('%Y-%m-%dT%H:%M:%f+00:00','now')
               WHERE id = ?1"#,
        )
        .bind(&id)
        .bind(new_name)
        .bind(new_desc)
        .execute(pool)
        .await
        {
            return error_for(err.to_string());
        }
        return match load_detail(pool, &id).await {
            Ok(Some(detail)) => Json(json!({"table": detail})).into_response(),
            _ => error_for("Table not found".into()),
        };
    }

    if action == "update_columns" {
        let columns = match normalise_columns(obj.get("columns")) {
            Ok(columns) => columns,
            Err(message) => return error_for(message),
        };
        let exists = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM DataTable WHERE id = ?1")
            .bind(&id)
            .fetch_one(pool)
            .await
            .unwrap_or(0);
        if exists == 0 {
            return error_for("Table not found".into());
        }
        let columns_json = serde_json::to_string(&columns).unwrap_or_else(|_| "[]".into());
        if let Err(err) = sqlx::query(
            r#"UPDATE DataTable SET columns = ?2,
                      updatedAt = strftime('%Y-%m-%dT%H:%M:%f+00:00','now')
               WHERE id = ?1"#,
        )
        .bind(&id)
        .bind(columns_json)
        .execute(pool)
        .await
        {
            return error_for(err.to_string());
        }
        return match load_detail(pool, &id).await {
            Ok(Some(detail)) => Json(json!({"table": detail})).into_response(),
            _ => error_for("Table not found".into()),
        };
    }

    let detail = match load_detail(pool, &id).await {
        Ok(Some(detail)) => detail,
        Ok(None) => return error_for("Table not found".into()),
        Err(err) => return error_for(err.to_string()),
    };
    let columns = detail["table"]["columns"].as_array().cloned().unwrap_or_default();

    match action {
        "add_row" => {
            let values = match normalise_values(obj.get("values"), &columns) {
                Ok(values) => values,
                Err(message) => return error_for(message),
            };
            let max_position: Option<i64> =
                sqlx::query_scalar("SELECT MAX(position) FROM DataTableRow WHERE tableId = ?1")
                    .bind(&id)
                    .fetch_one(pool)
                    .await
                    .ok()
                    .flatten();
            let position = max_position.unwrap_or(-1) + 1;
            let row_id = new_id("row");
            let values_json =
                serde_json::to_string(&Value::Object(values)).unwrap_or_else(|_| "{}".into());
            if let Err(err) = sqlx::query(
                r#"INSERT INTO DataTableRow (id, tableId, "values", position, createdAt, updatedAt)
                   VALUES (?1, ?2, ?3, ?4,
                           strftime('%Y-%m-%dT%H:%M:%f+00:00','now'),
                           strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#,
            )
            .bind(&row_id)
            .bind(&id)
            .bind(values_json)
            .bind(position)
            .execute(pool)
            .await
            {
                return error_for(err.to_string());
            }
            let _ = touch_table(pool, &id).await;
            return match load_detail(pool, &id).await {
                Ok(Some(detail)) => Json(json!({ "table": detail })).into_response(),
                _ => error_for("Table not found".into()),
            };
        }
        "update_row" => {
            let Some(row_id) = obj.get("rowId").and_then(Value::as_str) else {
                return (StatusCode::BAD_REQUEST, Json(json!({"error": "rowId is required"})))
                    .into_response();
            };
            let values = match normalise_values(obj.get("values"), &columns) {
                Ok(values) => values,
                Err(message) => return error_for(message),
            };
            let values_json =
                serde_json::to_string(&Value::Object(values)).unwrap_or_else(|_| "{}".into());
            let done = sqlx::query(
                r#"UPDATE DataTableRow SET "values" = ?3,
                          updatedAt = strftime('%Y-%m-%dT%H:%M:%f+00:00','now')
                   WHERE id = ?1 AND tableId = ?2"#,
            )
            .bind(row_id)
            .bind(&id)
            .bind(values_json)
            .execute(pool)
            .await;
            match done {
                Ok(result) if result.rows_affected() > 0 => {}
                Ok(_) => return error_for("Row not found".into()),
                Err(err) => return error_for(err.to_string()),
            }
            let _ = touch_table(pool, &id).await;
            return match load_detail(pool, &id).await {
                Ok(Some(detail)) => Json(json!({ "table": detail })).into_response(),
                _ => error_for("Row not found".into()),
            };
        }
        "delete_row" => {
            let Some(row_id) = obj.get("rowId").and_then(Value::as_str) else {
                return (StatusCode::BAD_REQUEST, Json(json!({"error": "rowId is required"})))
                    .into_response();
            };
            let done =
                sqlx::query("DELETE FROM DataTableRow WHERE id = ?1 AND tableId = ?2")
                    .bind(row_id)
                    .bind(&id)
                    .execute(pool)
                    .await;
            match done {
                Ok(result) if result.rows_affected() > 0 => {}
                Ok(_) => return error_for("Row not found".into()),
                Err(err) => return error_for(err.to_string()),
            }
            let _ = touch_table(pool, &id).await;
            return match load_detail(pool, &id).await {
                Ok(Some(detail)) => Json(json!({ "table": detail })).into_response(),
                _ => error_for("Row not found".into()),
            };
        }
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": format!("Unknown action \"{action}\"")})),
            )
                .into_response();
        }
    }
}

async fn touch_table(pool: &SqlitePool, id: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"UPDATE DataTable SET updatedAt = strftime('%Y-%m-%dT%H:%M:%f+00:00','now')
           WHERE id = ?1"#,
    )
    .bind(id)
    .execute(pool)
    .await
    .map(|_| ())
}

async fn delete_table(
    State(state): State<TablesState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match sqlx::query("DELETE FROM DataTable WHERE id = ?1")
        .bind(&id)
        .execute(state.db.pool())
        .await
    {
        Ok(_) => Json(json!({"ok": true})).into_response(),
        Err(err) => error_for(err.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-tables-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            r#"CREATE TABLE DataTable (id TEXT PRIMARY KEY, name TEXT NOT NULL,
                description TEXT, columns TEXT NOT NULL, createdAt DATETIME NOT NULL,
                updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE DataTableRow (id TEXT PRIMARY KEY, tableId TEXT NOT NULL
                REFERENCES DataTable(id) ON DELETE CASCADE, "values" TEXT NOT NULL,
                position INTEGER NOT NULL DEFAULT 0, createdAt DATETIME NOT NULL,
                updatedAt DATETIME NOT NULL)"#,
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

    #[tokio::test]
    async fn tables_crud_and_rows_round_trip() {
        let (db, path) = temp_db().await;
        let base = start(build_tables_router(db.clone())).await;
        let client = crate::safe_http::shared_client();

        let created: Value = client
            .post(format!("{base}/api/tables"))
            .json(&json!({"name": "Watchlist", "description": "d", "columns": [
                {"name": "Symbol", "type": "string"},
                {"id": "qty", "name": "Qty", "type": "number"}
            ]}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let id = created["table"]["table"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["table"]["table"]["columns"].as_array().unwrap().len(), 2);

        let listed: Value = client
            .get(format!("{base}/api/tables"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(listed["tables"].as_array().unwrap().len(), 1);
        assert_eq!(listed["tables"][0]["rowCount"], 0);

        let added: Value = client
            .post(format!("{base}/api/tables/{id}"))
            .json(&json!({"action": "add_row", "values": {"qty": 3, "ignored": 1}}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let row_id = added["table"]["rows"][0]["id"].as_str().unwrap().to_string();
        assert_eq!(added["table"]["rows"][0]["values"]["qty"], 3);
        assert!(added["table"]["rows"][0]["values"].get("ignored").is_none());

        let updated: Value = client
            .post(format!("{base}/api/tables/{id}"))
            .json(&json!({"action": "update_row", "rowId": row_id, "values": {"qty": 9}}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(updated["table"]["rows"][0]["values"]["qty"], 9);

        let deleted: Value = client
            .post(format!("{base}/api/tables/{id}"))
            .json(&json!({"action": "delete_row", "rowId": row_id}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(deleted["table"]["rows"].as_array().unwrap().len(), 0);

        let bad = client
            .post(format!("{base}/api/tables/{id}"))
            .json(&json!({"action": "nope"}))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        let gone = client
            .delete(format!("{base}/api/tables/{id}"))
            .send()
            .await
            .unwrap();
        assert_eq!(gone.status(), StatusCode::OK);
        let missing = client
            .get(format!("{base}/api/tables/{id}"))
            .send()
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    #[test]
    fn parse_columns_assigns_ids_and_fallbacks() {
        let columns = parse_columns(
            r#"[{"id":"a","name":"Name","type":"string"},{"name":"Qty","type":"number"},{"id":"a","name":"Dup","type":"wat"}]"#,
        );
        assert_eq!(columns.len(), 3);
        assert_eq!(columns[0]["id"], "a");
        assert_eq!(columns[1]["type"], "number");
        assert_ne!(columns[1]["id"], "a");
        assert_ne!(columns[2]["id"], "a");
        assert_eq!(columns[2]["type"], "string");
        assert!(parse_columns("{not json").is_empty());
    }
}
