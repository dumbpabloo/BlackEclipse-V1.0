//! Native `GET /api/bots/diagnostics` — privacy-safe bot/room/audit shape and
//! counts (no transcripts, paths, tokens or credentials).

use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::guard;

#[derive(Clone)]
struct BotsDiagState {
    db: JddsDb,
    python_base: String,
}

pub fn build_bots_diag_router(db: JddsDb, python_base: impl Into<String>) -> Router {
    Router::new()
        .route("/api/bots/diagnostics", get(get_diagnostics))
        .with_state(BotsDiagState {
            db,
            python_base: python_base.into(),
        })
}

fn iso_now() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    format!(
        "{:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        y + if m <= 2 { 1 } else { 0 },
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

async fn py_get(base: &str, path: &str) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.get(format!("{}{}", base.trim_end_matches('/'), path));
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    let resp = req.send().await.map_err(|_| {
        "The Python agent runtime is not available. Install the runtime: npm run setup:python"
            .to_string()
    })?;
    let status = resp.status();
    let value: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let detail = value
            .get("detail")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("runtime HTTP {}", status.as_u16()));
        return Err(detail);
    }
    Ok(value)
}

fn error_json(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

fn nested_string<'a>(value: &'a Value, path: &[&str]) -> Option<&'a str> {
    let mut current = value;
    for key in path {
        current = current.get(*key)?;
    }
    current.as_str()
}

async fn get_diagnostics(State(state): State<BotsDiagState>) -> Response {
    let automations = match py_get(&state.python_base, "/automations").await {
        Ok(body) => body
            .get("automations")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        Err(message) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, &message),
    };
    let audit = match py_get(&state.python_base, "/automations/audit?limit=200").await {
        Ok(body) => body
            .get("events")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        Err(message) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, &message),
    };
    let pool = state.db.pool();
    let rooms = sqlx::query(
        "SELECT id, name, memberIds, mode, routingMode, leadId FROM BotRoom ORDER BY createdAt ASC",
    )
    .fetch_all(pool)
    .await;
    let rooms = match rooms {
        Ok(rows) => rows,
        Err(err) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err.to_string()),
    };
    let chat_messages: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM BotChatMessage")
        .fetch_one(pool)
        .await
        .unwrap_or(0);
    let group_messages: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM BotGroupMessage")
        .fetch_one(pool)
        .await
        .unwrap_or(0);

    let bots: Vec<Value> = automations
        .iter()
        .map(|bot| {
            let action = bot.get("action").cloned().unwrap_or_else(|| json!({}));
            let config = action.get("config").cloned().unwrap_or_else(|| json!({}));
            let model = nested_string(&config, &["modelSettings", "model"])
                .filter(|s| !s.is_empty())
                .map(|s| json!(s))
                .unwrap_or(Value::Null);
            let backup = nested_string(&config, &["backupModelSettings", "model"])
                .filter(|s| !s.is_empty())
                .map(|s| json!(s))
                .unwrap_or(Value::Null);
            let tags = bot
                .get("tags")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let workspace = action
                .get("workspaceRoot")
                .map(|v| !v.is_null() && v.as_str() != Some("") && v.as_bool() != Some(false))
                .unwrap_or(false);
            json!({
                "id": bot.get("id").cloned().unwrap_or(Value::Null),
                "name": bot.get("name").cloned().unwrap_or(Value::Null),
                "state": bot.get("state").cloned().unwrap_or(Value::Null),
                "version": bot.get("version").cloned().unwrap_or(Value::Null),
                "triggerType": bot.get("trigger").and_then(|t| t.get("type")).cloned().unwrap_or(Value::Null),
                "actionType": action.get("type").cloned().unwrap_or(Value::Null),
                "agentId": action.get("agentId").cloned().unwrap_or(Value::Null),
                "model": model,
                "backupModel": backup,
                "hasWorkspace": workspace,
                "tags": tags,
            })
        })
        .collect();

    let room_rows: Vec<Value> = rooms
        .iter()
        .map(|room| {
            let member_ids: String = room.get("memberIds");
            let member_count = serde_json::from_str::<Value>(&member_ids)
                .ok()
                .and_then(|v| v.as_array().map(|a| a.len()))
                .unwrap_or(0);
            let lead_id: Option<String> = room.get("leadId");
            json!({
                "id": room.get::<String, _>("id"),
                "name": room.get::<String, _>("name"),
                "mode": room.get::<String, _>("mode"),
                "routingMode": room.get::<String, _>("routingMode"),
                "hasLead": lead_id.map(|s| !s.is_empty()).unwrap_or(false),
                "memberCount": member_count,
            })
        })
        .collect();

    let audit_rows: Vec<Value> = audit
        .iter()
        .map(|event| {
            let mut map = Map::new();
            map.insert("id".into(), event.get("id").cloned().unwrap_or(Value::Null));
            map.insert(
                "automationId".into(),
                event.get("automationId").cloned().unwrap_or(Value::Null),
            );
            map.insert(
                "action".into(),
                event.get("action").cloned().unwrap_or(Value::Null),
            );
            map.insert(
                "actor".into(),
                event.get("actor").cloned().unwrap_or(Value::Null),
            );
            map.insert(
                "createdAt".into(),
                event.get("createdAt").cloned().unwrap_or(Value::Null),
            );
            Value::Object(map)
        })
        .collect();

    Json(json!({
        "success": true,
        "diagnostics": {
            "format": "eclipse.bots.diagnostics",
            "version": 1,
            "generatedAt": iso_now(),
            "counts": {
                "bots": bots.len(),
                "rooms": room_rows.len(),
                "chatMessages": chat_messages,
                "groupMessages": group_messages,
                "auditEvents": audit_rows.len(),
            },
            "bots": bots,
            "rooms": room_rows,
            "audit": audit_rows,
        }
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get as get_route;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn diagnostics_shape_merges_runtime_and_db() {
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new()
            .route(
                "/automations",
                get_route(|| async {
                    Json(json!({"automations": [{
                        "id": "b1", "name": "Watch", "state": "active", "version": 2,
                        "trigger": {"type": "schedule"},
                        "action": {
                            "type": "agent", "agentId": "research", "workspaceRoot": "/x",
                            "config": {
                                "modelSettings": {"model": "gpt-5"},
                                "backupModelSettings": {"model": "gpt-4"}
                            }
                        },
                        "tags": ["a"]
                    }]}))
                }),
            )
            .route(
                "/automations/audit",
                get_route(|| async {
                    Json(json!({"events": [{"id": "e1", "automationId": "b1", "action": "run", "actor": "system", "createdAt": "t"}]}))
                }),
            );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });
        let path = std::env::temp_dir().join(format!(
            "be-bots-diag-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE BotRoom (id TEXT PRIMARY KEY, name TEXT, memberIds TEXT, mode TEXT, routingMode TEXT, leadId TEXT, createdAt TEXT)",
            "CREATE TABLE BotChatMessage (id TEXT PRIMARY KEY, content TEXT)",
            "CREATE TABLE BotGroupMessage (id TEXT PRIMARY KEY, content TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        sqlx::query("INSERT INTO BotRoom (id, name, memberIds, mode, routingMode, leadId, createdAt) VALUES ('r1','Room','[\"b1\",\"b2\"]','parallel','all',NULL,'t1')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO BotChatMessage (id, content) VALUES ('m1','x'),('m2','y')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO BotGroupMessage (id, content) VALUES ('g1','z')")
            .execute(db.pool())
            .await
            .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_bots_diag_router(db.clone(), format!("http://{py_addr}"));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let body: Value = crate::safe_http::shared_client()
            .get(format!("http://{addr}/api/bots/diagnostics"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let diag = &body["diagnostics"];
        assert_eq!(body["success"], true);
        assert_eq!(diag["format"], "eclipse.bots.diagnostics");
        assert_eq!(diag["counts"]["bots"], 1);
        assert_eq!(diag["counts"]["rooms"], 1);
        assert_eq!(diag["counts"]["chatMessages"], 2);
        assert_eq!(diag["counts"]["groupMessages"], 1);
        assert_eq!(diag["counts"]["auditEvents"], 1);
        assert_eq!(diag["bots"][0]["model"], "gpt-5");
        assert_eq!(diag["bots"][0]["backupModel"], "gpt-4");
        assert_eq!(diag["bots"][0]["hasWorkspace"], true);
        assert_eq!(diag["bots"][0]["triggerType"], "schedule");
        assert_eq!(diag["rooms"][0]["memberCount"], 2);
        assert_eq!(diag["rooms"][0]["hasLead"], false);
        assert_eq!(diag["audit"][0]["id"], "e1");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
