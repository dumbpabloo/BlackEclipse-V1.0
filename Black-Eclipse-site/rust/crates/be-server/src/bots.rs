//! Native Bots-mode JDDS routes (`/api/bots/state/{key}`, `/api/bots/messages`,
//! `/api/bots/rooms`).
//!
//! Mirrors the Prisma-backed Next routes: BotState is the fast presentation
//! snapshot with a stale-write conflict authority, BotChatMessage /
//! BotGroupMessage are the durable transcript logs, and BotRoom persists room
//! identity/membership so a cleared snapshot cannot orphan a transcript.

use std::collections::HashSet;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::Row;

const ALLOWED_STATE_KEYS: [&str; 4] = ["chat", "groups", "queue", "faces"];
const MAX_DOCUMENT_BYTES: usize = 8 * 1024 * 1024;
const MAX_CONTENT: usize = 200_000;
const MAX_LIMIT: i64 = 5_000;

#[derive(Clone)]
struct BotsState {
    db: JddsDb,
}

pub fn build_bots_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/bots/state/{key}",
            get(get_state).put(put_state),
        )
        .route(
            "/api/bots/messages",
            get(list_messages)
                .post(save_message)
                .put(replace_messages)
                .delete(clear_messages),
        )
        .route("/api/bots/rooms", get(list_rooms).put(save_room).delete(delete_room))
        .with_state(BotsState { db })
}

fn bad(message: &str, status: StatusCode) -> axum::response::Response {
    (status, Json(json!({ "error": message }))).into_response()
}

fn is_iso_timestamp(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' || !value.contains('T') {
        return false;
    }
    b[0..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..10].iter().all(u8::is_ascii_digit)
}

async fn get_state(State(state): State<BotsState>, Path(key): Path<String>) -> impl IntoResponse {
    if !ALLOWED_STATE_KEYS.contains(&key.as_str()) {
        return bad(&format!("unknown bot state key {key}"), StatusCode::NOT_FOUND);
    }
    let row = sqlx::query(
        r#"SELECT document, stateUpdatedAt, revision FROM BotState WHERE key = ?1"#,
    )
    .bind(&key)
    .fetch_optional(state.db.pool())
    .await;
    match row {
        Ok(Some(row)) => Json(json!({
            "success": true,
            "state": {
                "document": row.get::<String, _>("document"),
                "updatedAt": row.get::<String, _>("stateUpdatedAt"),
                "revision": row.get::<i64, _>("revision"),
            }
        }))
        .into_response(),
        Ok(None) => Json(json!({ "success": true, "state": null })).into_response(),
        Err(err) => bad(&err.to_string(), StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn put_state(
    State(state): State<BotsState>,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    if !ALLOWED_STATE_KEYS.contains(&key.as_str()) {
        return bad(&format!("unknown bot state key {key}"), StatusCode::NOT_FOUND);
    }
    let Some(obj) = body.as_object() else {
        return bad("invalid JSON body", StatusCode::BAD_REQUEST);
    };
    let Some(document) = obj.get("document").and_then(Value::as_str) else {
        return bad("document must be a JSON string", StatusCode::BAD_REQUEST);
    };
    if document.len() > MAX_DOCUMENT_BYTES {
        return bad("bot state document is too large", StatusCode::PAYLOAD_TOO_LARGE);
    }
    let Some(updated_at) = obj
        .get("updatedAt")
        .and_then(Value::as_str)
        .filter(|s| is_iso_timestamp(s))
    else {
        return bad("updatedAt must be an ISO timestamp", StatusCode::BAD_REQUEST);
    };
    let existing = sqlx::query(
        r#"SELECT document, stateUpdatedAt, revision FROM BotState WHERE key = ?1"#,
    )
    .bind(&key)
    .fetch_optional(state.db.pool())
    .await;
    let existing = match existing {
        Ok(row) => row,
        Err(err) => return bad(&err.to_string(), StatusCode::INTERNAL_SERVER_ERROR),
    };
    if let Some(row) = &existing {
        let previous = row.get::<String, _>("stateUpdatedAt");
        if updated_at < previous.as_str() {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "success": false,
                    "error": "stale bot state",
                    "state": {
                        "document": row.get::<String, _>("document"),
                        "updatedAt": previous,
                        "revision": row.get::<i64, _>("revision"),
                    }
                })),
            )
                .into_response();
        }
    }
    let saved = sqlx::query(
        r#"INSERT INTO BotState (key, document, stateUpdatedAt, revision, updatedAt)
           VALUES (?1, ?2, ?3, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
           ON CONFLICT(key) DO UPDATE SET
             document = excluded.document,
             stateUpdatedAt = excluded.stateUpdatedAt,
             revision = BotState.revision + 1,
             updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           RETURNING document, stateUpdatedAt, revision"#,
    )
    .bind(&key)
    .bind(document)
    .bind(updated_at)
    .fetch_one(state.db.pool())
    .await;
    match saved {
        Ok(row) => Json(json!({
            "success": true,
            "state": {
                "document": row.get::<String, _>("document"),
                "updatedAt": row.get::<String, _>("stateUpdatedAt"),
                "revision": row.get::<i64, _>("revision"),
            }
        }))
        .into_response(),
        Err(err) => bad(&err.to_string(), StatusCode::INTERNAL_SERVER_ERROR),
    }
}

#[derive(Debug, Default, serde::Deserialize)]
struct MessageQuery {
    kind: Option<String>,
    #[serde(rename = "scopeId")]
    scope_id: Option<String>,
    limit: Option<i64>,
}

fn parse_kind(value: Option<&str>) -> Option<&'static str> {
    match value {
        Some("chat") => Some("chat"),
        Some("groups") => Some("groups"),
        _ => None,
    }
}

fn payload_json(value: Option<&Value>) -> Option<String> {
    value.and_then(|v| {
        if v.is_null() {
            None
        } else {
            serde_json::to_string(v).ok()
        }
    })
}

fn text_field(obj: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn valid_message(value: &Value) -> bool {
    let Some(m) = value.as_object() else {
        return false;
    };
    let id_ok = m.get("id").and_then(Value::as_str).is_some_and(|s| !s.is_empty());
    let role_ok = matches!(m.get("role").and_then(Value::as_str), Some("user" | "assistant"));
    let content_ok = m
        .get("content")
        .and_then(Value::as_str)
        .is_some_and(|s| s.len() <= MAX_CONTENT);
    let at_ok = m.get("at").and_then(Value::as_str).is_some();
    id_ok && role_ok && content_ok && at_ok
}

fn message_row(row: &sqlx::sqlite::SqliteRow, kind: &str) -> Value {
    let mut out = serde_json::Map::new();
    out.insert("id".into(), json!(row.get::<String, _>("id")));
    if kind == "chat" {
        out.insert("botId".into(), json!(row.get::<String, _>("botId")));
        out.insert("threadId".into(), json!(row.get::<Option<String>, _>("threadId")));
    } else {
        out.insert("groupId".into(), json!(row.get::<String, _>("groupId")));
        out.insert("authorId".into(), json!(row.get::<Option<String>, _>("authorId")));
        out.insert("authorName".into(), json!(row.get::<Option<String>, _>("authorName")));
    }
    out.insert("role".into(), json!(row.get::<String, _>("role")));
    out.insert("content".into(), json!(row.get::<String, _>("content")));
    out.insert("at".into(), json!(row.get::<String, _>("at")));
    out.insert("scheduled".into(), json!(row.get::<i64, _>("scheduled") != 0));
    out.insert("runId".into(), json!(row.get::<Option<String>, _>("runId")));
    out.insert("error".into(), json!(row.get::<i64, _>("error") != 0));
    out.insert("feedback".into(), json!(row.get::<Option<String>, _>("feedback")));
    out.insert("payload".into(), json!(row.get::<Option<String>, _>("payload")));
    out.insert("revision".into(), json!(row.get::<i64, _>("revision")));
    out.insert("updatedAt".into(), json!(row.get::<String, _>("updatedAt")));
    Value::Object(out)
}

async fn list_messages(
    State(state): State<BotsState>,
    Query(query): Query<MessageQuery>,
) -> impl IntoResponse {
    let Some(kind) = parse_kind(query.kind.as_deref()) else {
        return bad("kind must be chat or groups", StatusCode::BAD_REQUEST);
    };
    let scope_id = query
        .scope_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let limit = query.limit.unwrap_or(2000).clamp(1, MAX_LIMIT);
    let rows = if kind == "chat" {
        sqlx::query(
            r#"SELECT id, botId, threadId, role, content, at, scheduled, runId, error,
                      feedback, payload, revision, updatedAt
               FROM BotChatMessage WHERE (?1 IS NULL OR botId = ?1)
               ORDER BY at ASC LIMIT ?2"#,
        )
        .bind(&scope_id)
        .bind(limit)
        .fetch_all(state.db.pool())
        .await
    } else {
        sqlx::query(
            r#"SELECT id, groupId, role, content, at, authorId, authorName, scheduled,
                      runId, error, feedback, payload, revision, updatedAt
               FROM BotGroupMessage WHERE (?1 IS NULL OR groupId = ?1)
               ORDER BY at ASC LIMIT ?2"#,
        )
        .bind(&scope_id)
        .bind(limit)
        .fetch_all(state.db.pool())
        .await
    };
    match rows {
        Ok(rows) => {
            let messages: Vec<Value> = rows.iter().map(|r| message_row(r, kind)).collect();
            Json(json!({ "success": true, "messages": messages })).into_response()
        }
        Err(err) => bad(&err.to_string(), StatusCode::INTERNAL_SERVER_ERROR),
    }
}

fn parse_message_common(
    message: &Value,
) -> (
    String,
    String,
    String,
    String,
    i64,
    Option<String>,
    i64,
    Option<String>,
    Option<String>,
) {
    let m = message.as_object().expect("validated message");
    let id = m.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    let role = m.get("role").and_then(Value::as_str).unwrap_or("user").to_string();
    let content = m.get("content").and_then(Value::as_str).unwrap_or("").to_string();
    let at = m.get("at").and_then(Value::as_str).unwrap_or("").to_string();
    let scheduled = i64::from(m.get("scheduled").and_then(Value::as_bool) == Some(true));
    let run_id = m.get("runId").and_then(Value::as_str).map(str::to_string);
    let error = i64::from(m.get("error").and_then(Value::as_bool) == Some(true));
    let feedback = m.get("feedback").and_then(Value::as_str).map(str::to_string);
    let payload = payload_json(m.get("payload"));
    (id, role, content, at, scheduled, run_id, error, feedback, payload)
}

async fn save_message(
    State(state): State<BotsState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let Some(obj) = body.as_object() else {
        return bad("invalid JSON body", StatusCode::BAD_REQUEST);
    };
    let Some(kind) = parse_kind(obj.get("kind").and_then(Value::as_str)) else {
        return bad("kind must be chat or groups", StatusCode::BAD_REQUEST);
    };
    let Some(scope_id) = text_field(obj, "scopeId") else {
        return bad("scopeId is required", StatusCode::BAD_REQUEST);
    };
    let Some(message) = obj.get("message").filter(|v| valid_message(v)) else {
        return bad("invalid message", StatusCode::BAD_REQUEST);
    };
    let (id, role, content, at, scheduled, run_id, error, feedback, payload) =
        parse_message_common(message);
    let m = message.as_object().unwrap();
    let thread_id = m
        .get("threadId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("main")
        .to_string();
    let result = if kind == "chat" {
        sqlx::query(
            r#"INSERT INTO BotChatMessage
                 (id, botId, threadId, role, content, at, scheduled, runId, error,
                  feedback, payload, revision, updatedAt)
               VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               ON CONFLICT(id) DO UPDATE SET
                 role=excluded.role, content=excluded.content, at=excluded.at,
                 scheduled=excluded.scheduled, runId=excluded.runId, error=excluded.error,
                 feedback=excluded.feedback, payload=excluded.payload,
                 threadId=CASE WHEN ?12 THEN excluded.threadId ELSE BotChatMessage.threadId END,
                 revision=BotChatMessage.revision+1,
                 updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
        )
        .bind(&id)
        .bind(&scope_id)
        .bind(&thread_id)
        .bind(&role)
        .bind(&content)
        .bind(&at)
        .bind(scheduled)
        .bind(&run_id)
        .bind(error)
        .bind(&feedback)
        .bind(&payload)
        .bind(m.get("threadId").and_then(Value::as_str).is_some())
        .execute(state.db.pool())
        .await
    } else {
        let author_id = m.get("authorId").and_then(Value::as_str).map(str::to_string);
        let author_name = m.get("authorName").and_then(Value::as_str).map(str::to_string);
        sqlx::query(
            r#"INSERT INTO BotGroupMessage
                 (id, groupId, role, content, at, authorId, authorName, scheduled,
                  runId, error, feedback, payload, revision, updatedAt)
               VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               ON CONFLICT(id) DO UPDATE SET
                 role=excluded.role, content=excluded.content, at=excluded.at,
                 authorId=excluded.authorId, authorName=excluded.authorName,
                 scheduled=excluded.scheduled, runId=excluded.runId, error=excluded.error,
                 feedback=excluded.feedback, payload=excluded.payload,
                 revision=BotGroupMessage.revision+1,
                 updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
        )
        .bind(&id)
        .bind(&scope_id)
        .bind(&role)
        .bind(&content)
        .bind(&at)
        .bind(&author_id)
        .bind(&author_name)
        .bind(scheduled)
        .bind(&run_id)
        .bind(error)
        .bind(&feedback)
        .bind(&payload)
        .execute(state.db.pool())
        .await
    };
    match result {
        Ok(_) => Json(json!({ "success": true })).into_response(),
        Err(err) => bad(&err.to_string(), StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn replace_messages(
    State(state): State<BotsState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let Some(obj) = body.as_object() else {
        return bad("invalid JSON body", StatusCode::BAD_REQUEST);
    };
    let Some(kind) = parse_kind(obj.get("kind").and_then(Value::as_str)) else {
        return bad("kind must be chat or groups", StatusCode::BAD_REQUEST);
    };
    let Some(scope_id) = text_field(obj, "scopeId") else {
        return bad("scopeId is required", StatusCode::BAD_REQUEST);
    };
    let Some(raw_messages) = obj.get("messages").and_then(Value::as_array) else {
        return bad("messages must be an array", StatusCode::BAD_REQUEST);
    };
    if raw_messages.len() > MAX_LIMIT as usize {
        return bad("too many messages", StatusCode::PAYLOAD_TOO_LARGE);
    }
    if !raw_messages.iter().all(valid_message) {
        return bad("invalid message", StatusCode::BAD_REQUEST);
    }
    let thread_id = obj
        .get("threadId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(120).collect::<String>());
    let mut tx = match state.db.pool().begin().await {
        Ok(tx) => tx,
        Err(err) => return bad(&err.to_string(), StatusCode::INTERNAL_SERVER_ERROR),
    };
    let result: Result<(), sqlx::Error> = async {
        if kind == "chat" {
            match thread_id.as_deref() {
                Some("main") => {
                    sqlx::query(
                        "DELETE FROM BotChatMessage WHERE botId=?1 AND (threadId='main' OR threadId IS NULL)",
                    )
                    .bind(&scope_id)
                    .execute(&mut *tx)
                    .await?;
                }
                Some(tid) => {
                    sqlx::query("DELETE FROM BotChatMessage WHERE botId=?1 AND threadId=?2")
                        .bind(&scope_id)
                        .bind(tid)
                        .execute(&mut *tx)
                        .await?;
                }
                None => {
                    sqlx::query("DELETE FROM BotChatMessage WHERE botId=?1")
                        .bind(&scope_id)
                        .execute(&mut *tx)
                        .await?;
                }
            }
            for message in raw_messages {
                let (id, role, content, at, scheduled, run_id, error, feedback, payload) =
                    parse_message_common(message);
                let m = message.as_object().unwrap();
                let msg_thread = thread_id
                    .clone()
                    .or_else(|| {
                        m.get("threadId")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                    })
                    .unwrap_or_else(|| "main".into());
                sqlx::query(
                    r#"INSERT INTO BotChatMessage
                         (id, botId, threadId, role, content, at, scheduled, runId, error,
                          feedback, payload, revision, updatedAt)
                       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))"#,
                )
                .bind(&id)
                .bind(&scope_id)
                .bind(&msg_thread)
                .bind(&role)
                .bind(&content)
                .bind(&at)
                .bind(scheduled)
                .bind(&run_id)
                .bind(error)
                .bind(&feedback)
                .bind(&payload)
                .execute(&mut *tx)
                .await?;
            }
        } else {
            sqlx::query("DELETE FROM BotGroupMessage WHERE groupId=?1")
                .bind(&scope_id)
                .execute(&mut *tx)
                .await?;
            for message in raw_messages {
                let (id, role, content, at, scheduled, run_id, error, feedback, payload) =
                    parse_message_common(message);
                let m = message.as_object().unwrap();
                let author_id = m.get("authorId").and_then(Value::as_str).map(str::to_string);
                let author_name = m.get("authorName").and_then(Value::as_str).map(str::to_string);
                sqlx::query(
                    r#"INSERT INTO BotGroupMessage
                         (id, groupId, role, content, at, authorId, authorName, scheduled,
                          runId, error, feedback, payload, revision, updatedAt)
                       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))"#,
                )
                .bind(&id)
                .bind(&scope_id)
                .bind(&role)
                .bind(&content)
                .bind(&at)
                .bind(&author_id)
                .bind(&author_name)
                .bind(scheduled)
                .bind(&run_id)
                .bind(error)
                .bind(&feedback)
                .bind(&payload)
                .execute(&mut *tx)
                .await?;
            }
        }
        Ok(())
    }
    .await;
    if result.is_err() || tx.commit().await.is_err() {
        return bad("failed to replace messages", StatusCode::INTERNAL_SERVER_ERROR);
    }
    Json(json!({ "success": true })).into_response()
}

async fn clear_messages(
    State(state): State<BotsState>,
    Query(query): Query<MessageQuery>,
) -> impl IntoResponse {
    let Some(kind) = parse_kind(query.kind.as_deref()) else {
        return bad("kind must be chat or groups", StatusCode::BAD_REQUEST);
    };
    let Some(scope_id) = query.scope_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return bad("scopeId is required", StatusCode::BAD_REQUEST);
    };
    let result = if kind == "chat" {
        sqlx::query("DELETE FROM BotChatMessage WHERE botId=?1")
            .bind(&scope_id)
            .execute(state.db.pool())
            .await
    } else {
        sqlx::query("DELETE FROM BotGroupMessage WHERE groupId=?1")
            .bind(&scope_id)
            .execute(state.db.pool())
            .await
    };
    match result {
        Ok(_) => Json(json!({ "success": true })).into_response(),
        Err(err) => bad(&err.to_string(), StatusCode::INTERNAL_SERVER_ERROR),
    }
}

fn room_view(row: &sqlx::sqlite::SqliteRow) -> Value {
    let members_raw = row.get::<String, _>("memberIds");
    let members: Vec<String> = serde_json::from_str::<Value>(&members_raw)
        .ok()
        .and_then(|v| v.as_array().cloned())
        .map(|a| {
            a.into_iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let mode = row.get::<String, _>("mode");
    let routing = row.get::<String, _>("routingMode");
    json!({
        "id": row.get::<String, _>("id"),
        "name": row.get::<String, _>("name"),
        "memberIds": members,
        "mode": if mode == "roundtable" { "roundtable" } else { "parallel" },
        "routingMode": if routing == "lead" { "lead" } else { "all" },
        "leadId": row.get::<Option<String>, _>("leadId"),
        "image": row.get::<Option<String>, _>("image"),
        "createdAt": row.get::<String, _>("createdAt"),
        "updatedAt": row.get::<String, _>("updatedAt"),
    })
}

async fn list_rooms(State(state): State<BotsState>) -> impl IntoResponse {
    let rows = sqlx::query(
        r#"SELECT id, name, memberIds, mode, routingMode, leadId, image, createdAt, updatedAt
           FROM BotRoom ORDER BY createdAt ASC"#,
    )
    .fetch_all(state.db.pool())
    .await;
    match rows {
        Ok(rows) => {
            let rooms: Vec<Value> = rows.iter().map(room_view).collect();
            Json(json!({ "success": true, "rooms": rooms })).into_response()
        }
        Err(err) => bad(&err.to_string(), StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn save_room(State(state): State<BotsState>, Json(body): Json<Value>) -> impl IntoResponse {
    let Some(room) = body.get("room").and_then(Value::as_object) else {
        return bad("invalid room", StatusCode::BAD_REQUEST);
    };
    let id = room
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let name = room
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (Some(id), Some(name)) = (id, name) else {
        return bad("invalid room", StatusCode::BAD_REQUEST);
    };
    let Some(member_values) = room.get("memberIds").and_then(Value::as_array) else {
        return bad("invalid room", StatusCode::BAD_REQUEST);
    };
    let member_ids: Vec<String> = member_values
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if member_ids.len() < 2 || member_ids.len() > 50 {
        return bad("invalid room", StatusCode::BAD_REQUEST);
    }
    let image = room
        .get("image")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 512 * 1024)
        .map(str::to_string);
    if room.get("image").and_then(Value::as_str).is_some_and(|s| s.len() > 512 * 1024) {
        return bad("invalid room", StatusCode::BAD_REQUEST);
    }
    let mode = if room.get("mode").and_then(Value::as_str) == Some("roundtable") {
        "roundtable"
    } else {
        "parallel"
    };
    let routing_mode = if room.get("routingMode").and_then(Value::as_str) == Some("lead") {
        "lead"
    } else {
        "all"
    };
    let lead_id = room
        .get("leadId")
        .and_then(Value::as_str)
        .filter(|lead| member_ids.iter().any(|m| m == lead))
        .map(str::to_string);
    let created_at = room
        .get("createdAt")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| String::new());
    let id = id.chars().take(120).collect::<String>();
    let name = name.chars().take(200).collect::<String>();
    let members_json = serde_json::to_string(&member_ids).unwrap_or_else(|_| "[]".into());
    let saved = sqlx::query(
        r#"INSERT INTO BotRoom
             (id, name, memberIds, mode, routingMode, leadId, image, createdAt, updatedAt)
           VALUES (?1,?2,?3,?4,?5,?6,?7,
                   CASE WHEN ?8 = '' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE ?8 END,
                   strftime('%Y-%m-%dT%H:%M:%fZ','now'))
           ON CONFLICT(id) DO UPDATE SET
             name=excluded.name, memberIds=excluded.memberIds, mode=excluded.mode,
             routingMode=excluded.routingMode, leadId=excluded.leadId, image=excluded.image,
             updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
           RETURNING id, name, memberIds, mode, routingMode, leadId, image, createdAt, updatedAt"#,
    )
    .bind(&id)
    .bind(&name)
    .bind(&members_json)
    .bind(mode)
    .bind(routing_mode)
    .bind(&lead_id)
    .bind(&image)
    .bind(&created_at)
    .fetch_one(state.db.pool())
    .await;
    match saved {
        Ok(row) => Json(json!({ "success": true, "room": room_view(&row) })).into_response(),
        Err(err) => bad(&err.to_string(), StatusCode::INTERNAL_SERVER_ERROR),
    }
}

#[derive(Debug, Default, serde::Deserialize)]
struct RoomQuery {
    id: Option<String>,
}

async fn delete_room(
    State(state): State<BotsState>,
    Query(query): Query<RoomQuery>,
) -> impl IntoResponse {
    let Some(id) = query.id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return bad("id is required", StatusCode::BAD_REQUEST);
    };
    match sqlx::query("DELETE FROM BotRoom WHERE id=?1")
        .bind(&id)
        .execute(state.db.pool())
        .await
    {
        Ok(_) => Json(json!({ "success": true })).into_response(),
        Err(err) => bad(&err.to_string(), StatusCode::INTERNAL_SERVER_ERROR),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-bots-test-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            r#"CREATE TABLE BotState (key TEXT PRIMARY KEY, document TEXT NOT NULL,
                stateUpdatedAt TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
                updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE BotChatMessage (id TEXT PRIMARY KEY, botId TEXT NOT NULL,
                threadId TEXT, role TEXT NOT NULL, content TEXT NOT NULL, at TEXT NOT NULL,
                scheduled INTEGER NOT NULL DEFAULT 0, runId TEXT, error INTEGER NOT NULL DEFAULT 0,
                feedback TEXT, payload TEXT, revision INTEGER NOT NULL DEFAULT 1,
                updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE BotGroupMessage (id TEXT PRIMARY KEY, groupId TEXT NOT NULL,
                role TEXT NOT NULL, content TEXT NOT NULL, at TEXT NOT NULL,
                authorId TEXT, authorName TEXT, scheduled INTEGER NOT NULL DEFAULT 0,
                runId TEXT, error INTEGER NOT NULL DEFAULT 0, feedback TEXT, payload TEXT,
                revision INTEGER NOT NULL DEFAULT 1, updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE BotRoom (id TEXT PRIMARY KEY, name TEXT NOT NULL, memberIds TEXT NOT NULL,
                mode TEXT NOT NULL DEFAULT 'parallel', routingMode TEXT NOT NULL DEFAULT 'all',
                leadId TEXT, image TEXT, createdAt TEXT NOT NULL, updatedAt DATETIME NOT NULL)"#,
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
            "PUT" => client.put(format!("{base}{uri}")),
            "POST" => client.post(format!("{base}{uri}")),
            "DELETE" => client.delete(format!("{base}{uri}")),
            _ => unreachable!(),
        };
        if let Some(body) = body {
            req = req.json(&body);
        }
        let resp = req.send().await.unwrap();
        let status = StatusCode::from_u16(resp.status().as_u16()).unwrap();
        let value = resp.json::<Value>().await.unwrap_or(Value::Null);
        (status, value)
    }

    #[tokio::test]
    async fn bot_state_messages_rooms_round_trip() {
        let (db, path) = temp_db().await;
        let base = start(build_bots_router(db.clone())).await;
        let client = crate::safe_http::shared_client();

        // State: create, stale write 409, valid update revision increments.
        let (status, saved) = call(
            &client,
            &base,
            "PUT",
            "/api/bots/state/chat",
            Some(json!({"document": "{\"v\":1}", "updatedAt": "2026-12-21T10:00:00.000Z"})),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(saved["state"]["revision"], 1);
        let (status, stale) = call(
            &client,
            &base,
            "PUT",
            "/api/bots/state/chat",
            Some(json!({"document": "{\"v\":0}", "updatedAt": "2026-12-21T09:00:00.000Z"})),
        )
        .await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(stale["error"], "stale bot state");
        let (status, updated) = call(
            &client,
            &base,
            "PUT",
            "/api/bots/state/chat",
            Some(json!({"document": "{\"v\":2}", "updatedAt": "2026-12-21T11:00:00.000Z"})),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(updated["state"]["revision"], 2);
        let (_, got) = call(&client, &base, "GET", "/api/bots/state/chat", None).await;
        assert_eq!(got["state"]["document"], "{\"v\":2}");

        // Chat messages: upsert, list, replace, delete.
        let (status, _) = call(
            &client,
            &base,
            "POST",
            "/api/bots/messages",
            Some(json!({"kind": "chat", "scopeId": "bot1", "message": {
                "id": "m1", "role": "user", "content": "hello", "at": "t1"
            }})),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let (_, listed) = call(&client, &base, "GET", "/api/bots/messages?kind=chat&scopeId=bot1", None).await;
        assert_eq!(listed["messages"].as_array().unwrap().len(), 1);
        assert_eq!(listed["messages"][0]["content"], "hello");
        let (status, _) = call(
            &client,
            &base,
            "PUT",
            "/api/bots/messages",
            Some(json!({"kind": "chat", "scopeId": "bot1", "threadId": "main", "messages": [
                {"id": "m2", "role": "assistant", "content": "hi", "at": "t2", "scheduled": true}
            ]})),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let (_, listed) = call(&client, &base, "GET", "/api/bots/messages?kind=chat&scopeId=bot1", None).await;
        let msgs = listed["messages"].as_array().unwrap();
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0]["id"], "m2");
        assert_eq!(msgs[0]["scheduled"], true);
        let (status, _) = call(&client, &base, "DELETE", "/api/bots/messages?kind=chat&scopeId=bot1", None).await;
        assert_eq!(status, StatusCode::OK);
        let (_, listed) = call(&client, &base, "GET", "/api/bots/messages?kind=chat&scopeId=bot1", None).await;
        assert_eq!(listed["messages"].as_array().unwrap().len(), 0);

        // Rooms: upsert, list, delete.
        let (status, saved) = call(
            &client,
            &base,
            "PUT",
            "/api/bots/rooms",
            Some(json!({"room": {"id": "r1", "name": "Desk", "memberIds": ["b1", "b2"],
                "mode": "roundtable", "routingMode": "lead", "leadId": "b1"}})),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(saved["room"]["mode"], "roundtable");
        assert_eq!(saved["room"]["memberIds"].as_array().unwrap().len(), 2);
        let (_, listed) = call(&client, &base, "GET", "/api/bots/rooms", None).await;
        assert_eq!(listed["rooms"].as_array().unwrap().len(), 1);
        let (status, _) = call(&client, &base, "DELETE", "/api/bots/rooms?id=r1", None).await;
        assert_eq!(status, StatusCode::OK);
        let (_, listed) = call(&client, &base, "GET", "/api/bots/rooms", None).await;
        assert_eq!(listed["rooms"].as_array().unwrap().len(), 0);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
