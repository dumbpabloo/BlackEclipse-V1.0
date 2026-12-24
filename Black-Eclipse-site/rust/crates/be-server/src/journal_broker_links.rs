//! Native journal ↔ broker link routes:
//! - `GET/POST /api/journal/broker/links`
//! - `PATCH/DELETE /api/journal/broker/links/{id}`
//!
//! Mirrors `src/lib/journal/broker/links.ts` + `source.ts` + the former Next
//! routes. Links never store broker credentials; connection existence is
//! verified against the Python harness `/trading/connections/{id}` endpoint.

use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::guard;
use crate::journal_trades::{guest_profile, iso_from_ms, iso_now, new_id, parse_ms};

const MIN_BACKFILL_DAYS: f64 = 7.0;
const MAX_BACKFILL_DAYS: f64 = 3650.0;
const DEFAULT_BACKFILL_DAYS: f64 = 90.0;

#[derive(Clone)]
struct BrokerLinksState {
    db: JddsDb,
    python_base: String,
}

pub fn build_journal_broker_links_router(db: JddsDb, python_base: impl Into<String>) -> Router {
    Router::new()
        .route(
            "/api/journal/broker/links",
            get(list_links).post(create_link),
        )
        .route(
            "/api/journal/broker/links/{id}",
            axum::routing::patch(update_link).delete(delete_link),
        )
        .with_state(BrokerLinksState {
            db,
            python_base: python_base.into(),
        })
}

/* --------------------------------------------------------------- helpers */

fn error_json(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

fn body_map(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn iso_out(raw: Option<String>) -> Value {
    match raw {
        None => Value::Null,
        Some(s) => {
            let t = s.trim();
            if let Some(stem) = t.strip_suffix("+00:00") {
                json!(format!("{stem}Z"))
            } else if t.ends_with('Z') {
                json!(t)
            } else if let Some(ms) = parse_ms(t) {
                json!(iso_from_ms(ms))
            } else {
                json!(t)
            }
        }
    }
}

fn is_valid_connection_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn parse_symbol_map(raw: Option<String>) -> Value {
    let Some(raw) = raw else {
        return json!({});
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return json!({});
    };
    let Some(obj) = parsed.as_object() else {
        return json!({});
    };
    let mut out = Map::new();
    for (key, value) in obj {
        let k = key.trim();
        let v = value.as_str().unwrap_or("").trim();
        if !k.is_empty() && !v.is_empty() {
            out.insert(k.to_string(), json!(v));
        }
    }
    Value::Object(out)
}

fn serialize_symbol_map(value: Option<&Value>) -> Option<String> {
    let Some(Value::Object(obj)) = value else {
        return None;
    };
    let mut clean = Map::new();
    for (key, raw) in obj {
        let k = key.trim();
        if k.is_empty() {
            continue;
        }
        let v = match raw {
            Value::String(s) => s.trim().to_string(),
            Value::Number(n) => n.to_string(),
            Value::Bool(b) => b.to_string(),
            _ => String::new(),
        };
        if !v.is_empty() {
            clean.insert(k.to_string(), json!(v));
        }
    }
    if clean.is_empty() {
        None
    } else {
        Some(Value::Object(clean).to_string())
    }
}

fn clamp_backfill(days: Option<f64>, fallback: f64) -> i64 {
    let value = match days {
        Some(v) if v.is_finite() => v,
        _ => fallback,
    };
    value.round().clamp(MIN_BACKFILL_DAYS, MAX_BACKFILL_DAYS) as i64
}

fn js_number(value: Option<&Value>) -> Option<f64> {
    match value {
        None | Some(Value::Null) => Some(0.0),
        Some(Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()),
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Some(0.0)
            } else {
                trimmed.parse::<f64>().ok().filter(|f| f.is_finite())
            }
        }
        _ => None,
    }
}

fn link_to_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<String, _>("id"),
        "profileId": row.get::<String, _>("profileId"),
        "connectionId": row.get::<String, _>("connectionId"),
        "accountId": row.get::<Option<String>, _>("accountId"),
        "enabled": row.get::<i64, _>("enabled") != 0,
        "autoSync": row.get::<i64, _>("autoSync") != 0,
        "backfillDays": row.get::<i64, _>("backfillDays"),
        "lastDealAt": row.get::<Option<i64>, _>("lastDealAt"),
        "lastSyncedAt": iso_out(row.get::<Option<String>, _>("lastSyncedAt")),
        "lastSyncStatus": row.get::<String, _>("lastSyncStatus"),
        "lastError": row.get::<Option<String>, _>("lastError"),
        "symbolMap": parse_symbol_map(row.get::<Option<String>, _>("symbolMap")),
        "createdAt": iso_out(row.get::<String, _>("createdAt").into()),
        "updatedAt": iso_out(row.get::<String, _>("updatedAt").into()),
    })
}

const LINK_SELECT: &str = "SELECT id, profileId, connectionId, accountId, enabled, autoSync, backfillDays, lastDealAt, lastSyncedAt, lastSyncStatus, lastError, symbolMap, createdAt, updatedAt FROM JournalBrokerLink";

async fn fetch_link_by_id(
    pool: &sqlx::SqlitePool,
    profile_id: &str,
    id: &str,
) -> Result<Option<sqlx::sqlite::SqliteRow>, sqlx::Error> {
    sqlx::query(&format!("{LINK_SELECT} WHERE id = ?1 AND profileId = ?2 LIMIT 1"))
        .bind(id)
        .bind(profile_id)
        .fetch_optional(pool)
        .await
}

async fn assert_account(
    pool: &sqlx::SqlitePool,
    profile_id: &str,
    account_id: Option<&str>,
) -> Result<Result<(), String>, sqlx::Error> {
    let Some(account_id) = account_id.filter(|s| !s.is_empty()) else {
        return Ok(Ok(()));
    };
    let found = sqlx::query("SELECT id FROM TradingAccount WHERE id = ?1 AND profileId = ?2 LIMIT 1")
        .bind(account_id)
        .bind(profile_id)
        .fetch_optional(pool)
        .await?;
    if found.is_none() {
        return Ok(Err("Trading account not found for this profile".into()));
    }
    Ok(Ok(()))
}

async fn account_conflict(
    pool: &sqlx::SqlitePool,
    profile_id: &str,
    account_id: &str,
    exclude_connection: Option<&str>,
    exclude_id: Option<&str>,
) -> Result<bool, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT id, connectionId FROM JournalBrokerLink WHERE profileId = ?1 AND accountId = ?2",
    )
    .bind(profile_id)
    .bind(account_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().any(|row| {
        let conn: String = row.get("connectionId");
        let id: String = row.get("id");
        let conn_ok = exclude_connection.map(|c| c != conn).unwrap_or(true);
        let id_ok = exclude_id.map(|i| i != id).unwrap_or(true);
        conn_ok && id_ok
    }))
}

async fn verify_connection(python_base: &str, connection_id: &str) -> Result<Result<(), (u16, String)>, ()> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|_| ())?;
    let url = format!(
        "{}/trading/connections/{}",
        python_base.trim_end_matches('/'),
        connection_id
    );
    let mut req = client.get(url);
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    let resp = req.send().await.map_err(|_| ())?;
    let status = resp.status();
    let body: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        return Ok(Err((
            400,
            "Unknown broker connection. Create it in the broker panel first.".into(),
        )));
    }
    let has_connection = body
        .get("connection")
        .map(|v| !v.is_null())
        .unwrap_or(false);
    if !has_connection {
        return Ok(Err((
            400,
            "Unknown broker connection. Create it in the broker panel first.".into(),
        )));
    }
    Ok(Ok(()))
}

/* ---------------------------------------------------------------- routes */

async fn list_links(State(state): State<BrokerLinksState>) -> Response {
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to load broker links")
        }
    };
    let rows = match sqlx::query(&format!(
        "{LINK_SELECT} WHERE profileId = ?1 ORDER BY createdAt ASC"
    ))
    .bind(&profile_id)
    .fetch_all(pool)
    .await
    {
        Ok(rows) => rows,
        Err(_) => {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to load broker links")
        }
    };
    let links: Vec<Value> = rows.iter().map(link_to_json).collect();
    Json(json!({"links": links})).into_response()
}

async fn create_link(
    State(state): State<BrokerLinksState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = body_map(&body);
    let connection_id = body
        .get("connectionId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if !is_valid_connection_id(&connection_id) {
        return error_json(
            StatusCode::BAD_REQUEST,
            "A valid connectionId is required",
        );
    }
    match verify_connection(&state.python_base, &connection_id).await {
        Ok(Ok(())) => {}
        Ok(Err((status, message))) => {
            return error_json(
                StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
                &message,
            )
        }
        Err(_) => {
            return error_json(
                StatusCode::SERVICE_UNAVAILABLE,
                "The broker runtime is unavailable, so the connection cannot be verified",
            )
        }
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create broker link")
        }
    };
    let account_id = body
        .get("accountId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let account_ref = account_id.as_deref().filter(|s| !s.is_empty());
    match assert_account(pool, &profile_id, account_ref).await {
        Ok(Ok(())) => {}
        Ok(Err(message)) => return error_json(StatusCode::BAD_REQUEST, &message),
        Err(_) => {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create broker link")
        }
    }
    if let Some(account) = account_ref {
        match account_conflict(pool, &profile_id, account, Some(&connection_id), None).await {
            Ok(true) => {
                return error_json(
                    StatusCode::BAD_REQUEST,
                    "This trading account is already linked to another broker connection",
                )
            }
            Ok(false) => {}
            Err(_) => {
                return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create broker link")
            }
        }
    }
    let enabled = body.get("enabled").map(|v| v != &Value::Bool(false)).unwrap_or(true);
    let auto_sync = body.get("autoSync").and_then(Value::as_bool) == Some(true);
    let backfill_days = clamp_backfill(
        body.get("backfillDays").and_then(Value::as_f64),
        DEFAULT_BACKFILL_DAYS,
    );
    let symbol_map = serialize_symbol_map(body.get("symbolMap"));
    let existing = sqlx::query("SELECT id FROM JournalBrokerLink WHERE profileId = ?1 AND connectionId = ?2 LIMIT 1")
        .bind(&profile_id)
        .bind(&connection_id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    let now = iso_now();
    let result = if let Some(row) = existing {
        let id: String = row.get("id");
        sqlx::query(
            r#"UPDATE JournalBrokerLink
               SET accountId = ?2, enabled = ?3, autoSync = ?4, backfillDays = ?5,
                   symbolMap = ?6, updatedAt = ?7
               WHERE id = ?1"#,
        )
        .bind(&id)
        .bind(&account_id)
        .bind(if enabled { 1_i64 } else { 0 })
        .bind(if auto_sync { 1_i64 } else { 0 })
        .bind(backfill_days)
        .bind(&symbol_map)
        .bind(&now)
        .execute(pool)
        .await
        .map(|_| id)
    } else {
        let id = new_id("jbl");
        sqlx::query(
            r#"INSERT INTO JournalBrokerLink
                 (id, profileId, connectionId, accountId, enabled, autoSync, backfillDays,
                  lastDealAt, lastSyncedAt, lastSyncStatus, lastError, symbolMap, createdAt, updatedAt)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, NULL, 'never', NULL, ?8, ?9, ?9)"#,
        )
        .bind(&id)
        .bind(&profile_id)
        .bind(&connection_id)
        .bind(&account_id)
        .bind(if enabled { 1_i64 } else { 0 })
        .bind(if auto_sync { 1_i64 } else { 0 })
        .bind(backfill_days)
        .bind(&symbol_map)
        .bind(&now)
        .execute(pool)
        .await
        .map(|_| id)
    };
    let link_id = match result {
        Ok(id) => id,
        Err(_) => {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create broker link")
        }
    };
    let _ = sqlx::query(
        "UPDATE TradingAccount SET brokerConnectionId = NULL WHERE profileId = ?1 AND brokerConnectionId = ?2",
    )
    .bind(&profile_id)
    .bind(&connection_id)
    .execute(pool)
    .await;
    if let Some(account) = account_ref {
        let _ = sqlx::query(
            "UPDATE TradingAccount SET brokerConnectionId = ?1 WHERE id = ?2 AND profileId = ?3",
        )
        .bind(&connection_id)
        .bind(account)
        .bind(&profile_id)
        .execute(pool)
        .await;
    }
    match fetch_link_by_id(pool, &profile_id, &link_id).await {
        Ok(Some(row)) => Json(json!({"success": true, "link": link_to_json(&row)})).into_response(),
        _ => error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create broker link"),
    }
}

async fn update_link(
    State(state): State<BrokerLinksState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = body_map(&body);
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update broker link")
        }
    };
    let existing = match fetch_link_by_id(pool, &profile_id, &id).await {
        Ok(Some(row)) => row,
        Ok(None) => return error_json(StatusCode::NOT_FOUND, "Broker link not found"),
        Err(_) => {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update broker link")
        }
    };
    let existing_connection: String = existing.get("connectionId");
    let account_id_patch: Option<Option<String>> = body.get("accountId").map(|v| {
        v.as_str().map(str::to_string)
    });
    let new_account_ref = account_id_patch
        .as_ref()
        .and_then(|v| v.as_deref())
        .filter(|s| !s.is_empty());
    if account_id_patch.is_some() {
        match assert_account(pool, &profile_id, new_account_ref).await {
            Ok(Ok(())) => {}
            Ok(Err(message)) => return error_json(StatusCode::BAD_REQUEST, &message),
            Err(_) => {
                return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update broker link")
            }
        }
        if let Some(account) = new_account_ref {
            match account_conflict(pool, &profile_id, account, None, Some(&id)).await {
                Ok(true) => {
                    return error_json(
                        StatusCode::BAD_REQUEST,
                        "This trading account is already linked to another broker connection",
                    )
                }
                Ok(false) => {}
                Err(_) => {
                    return error_json(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Failed to update broker link",
                    )
                }
            }
        }
    }
    let enabled = body
        .get("enabled")
        .map(|v| if v == &Value::Bool(true) { 1_i64 } else { 0 });
    let auto_sync = body
        .get("autoSync")
        .map(|v| if v == &Value::Bool(true) { 1_i64 } else { 0 });
    let backfill_days = body
        .get("backfillDays")
        .map(|v| clamp_backfill(js_number(Some(v)), DEFAULT_BACKFILL_DAYS));
    let symbol_map_patch: Option<Option<String>> = body
        .get("symbolMap")
        .map(|v| serialize_symbol_map(Some(v)));
    let mut sets: Vec<&str> = Vec::new();
    if account_id_patch.is_some() {
        sets.push("accountId = ?");
    }
    if enabled.is_some() {
        sets.push("enabled = ?");
    }
    if auto_sync.is_some() {
        sets.push("autoSync = ?");
    }
    if backfill_days.is_some() {
        sets.push("backfillDays = ?");
    }
    if symbol_map_patch.is_some() {
        sets.push("symbolMap = ?");
    }
    sets.push("updatedAt = ?");
    let sql = format!("UPDATE JournalBrokerLink SET {} WHERE id = ?", sets.join(", "));
    let mut query = sqlx::query(&sql);
    if let Some(account) = &account_id_patch {
        query = query.bind(account.clone());
    }
    if let Some(v) = enabled {
        query = query.bind(v);
    }
    if let Some(v) = auto_sync {
        query = query.bind(v);
    }
    if let Some(v) = backfill_days {
        query = query.bind(v);
    }
    if let Some(v) = &symbol_map_patch {
        query = query.bind(v.clone());
    }
    query = query.bind(iso_now()).bind(&id);
    if query.execute(pool).await.is_err() {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update broker link");
    }
    if account_id_patch.is_some() {
        let _ = sqlx::query(
            "UPDATE TradingAccount SET brokerConnectionId = NULL WHERE profileId = ?1 AND brokerConnectionId = ?2",
        )
        .bind(&profile_id)
        .bind(&existing_connection)
        .execute(pool)
        .await;
        if let Some(account) = new_account_ref {
            let _ = sqlx::query(
                "UPDATE TradingAccount SET brokerConnectionId = ?1 WHERE id = ?2 AND profileId = ?3",
            )
            .bind(&existing_connection)
            .bind(account)
            .bind(&profile_id)
            .execute(pool)
            .await;
        }
    }
    match fetch_link_by_id(pool, &profile_id, &id).await {
        Ok(Some(row)) => Json(json!({"success": true, "link": link_to_json(&row)})).into_response(),
        _ => error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update broker link"),
    }
}

async fn delete_link(
    State(state): State<BrokerLinksState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to delete broker link")
        }
    };
    let existing = match fetch_link_by_id(pool, &profile_id, &id).await {
        Ok(Some(row)) => row,
        Ok(None) => return error_json(StatusCode::NOT_FOUND, "Broker link not found"),
        Err(_) => {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to delete broker link")
        }
    };
    let connection_id: String = existing.get("connectionId");
    if sqlx::query("DELETE FROM JournalBrokerLink WHERE id = ?1")
        .bind(&id)
        .execute(pool)
        .await
        .is_err()
    {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to delete broker link");
    }
    let _ = sqlx::query(
        "UPDATE TradingAccount SET brokerConnectionId = NULL WHERE profileId = ?1 AND brokerConnectionId = ?2",
    )
    .bind(&profile_id)
    .bind(&connection_id)
    .execute(pool)
    .await;
    Json(json!({"success": true, "deleted": true})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    async fn setup() -> (JddsDb, std::path::PathBuf, String) {
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new().route(
            "/trading/connections/{id}",
            get(|Path(id): Path<String>| async move {
                if id == "conn1" || id == "conn2" {
                    (
                        StatusCode::OK,
                        Json(json!({"connection": {"id": id, "kind": "mt5", "label": "Demo", "mode": "paper", "status": "connected"}})),
                    )
                } else {
                    (
                        StatusCode::NOT_FOUND,
                        Json(json!({"error": "connection not found"})),
                    )
                }
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });
        let path = std::env::temp_dir().join(format!(
            "be-journal-broker-links-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE JournalProfile (id TEXT PRIMARY KEY, userId TEXT, name TEXT, currency TEXT, riskPerTrade REAL, accountSize REAL, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE TradingAccount (id TEXT PRIMARY KEY, profileId TEXT, name TEXT, broker TEXT, currency TEXT, initialBalance REAL, brokerConnectionId TEXT, archived INTEGER, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE JournalBrokerLink (id TEXT PRIMARY KEY, profileId TEXT, connectionId TEXT, accountId TEXT, enabled INTEGER, autoSync INTEGER, backfillDays INTEGER, lastDealAt INTEGER, lastSyncedAt TEXT, lastSyncStatus TEXT, lastError TEXT, symbolMap TEXT, createdAt TEXT, updatedAt TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        sqlx::query("INSERT INTO JournalProfile VALUES ('p', NULL, 'Trader', 'USD', 0.01, 10000, 't', 't')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO TradingAccount (id, profileId, name, broker, currency, initialBalance, brokerConnectionId, archived, createdAt, updatedAt) VALUES ('a1','p','Main',NULL,'USD',10000,NULL,0,'t','t')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO TradingAccount (id, profileId, name, broker, currency, initialBalance, brokerConnectionId, archived, createdAt, updatedAt) VALUES ('a2','p','Second',NULL,'USD',5000,NULL,0,'t','t')")
            .execute(db.pool())
            .await
            .unwrap();
        (db, path, format!("http://{py_addr}"))
    }

    #[tokio::test]
    async fn broker_links_crud_binds_accounts_and_verifies_connections() {
        let (db, path, py_base) = setup().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_journal_broker_links_router(db.clone(), py_base);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let initial: Value = client
            .get(format!("{base}/api/journal/broker/links"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(initial["links"], json!([]));

        let bad = client
            .post(format!("{base}/api/journal/broker/links"))
            .json(&json!({"connectionId": "bad id!"}))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        let unknown = client
            .post(format!("{base}/api/journal/broker/links"))
            .json(&json!({"connectionId": "nope"}))
            .send()
            .await
            .unwrap();
        assert_eq!(unknown.status(), StatusCode::BAD_REQUEST);
        let unknown_body: Value = unknown.json().await.unwrap();
        assert_eq!(
            unknown_body["error"],
            "Unknown broker connection. Create it in the broker panel first."
        );

        let missing_account = client
            .post(format!("{base}/api/journal/broker/links"))
            .json(&json!({"connectionId": "conn1", "accountId": "missing"}))
            .send()
            .await
            .unwrap();
        assert_eq!(missing_account.status(), StatusCode::BAD_REQUEST);

        let created: Value = client
            .post(format!("{base}/api/journal/broker/links"))
            .json(&json!({
                "connectionId": "conn1",
                "accountId": "a2",
                "enabled": true,
                "autoSync": true,
                "backfillDays": 5000,
                "symbolMap": {" EURUSD.a ": " EURUSD ", "": "x", "BAD": ""}
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(created["success"], true);
        let link = &created["link"];
        let link_id = link["id"].as_str().unwrap().to_string();
        assert_eq!(link["connectionId"], "conn1");
        assert_eq!(link["accountId"], "a2");
        assert_eq!(link["enabled"], true);
        assert_eq!(link["autoSync"], true);
        assert_eq!(link["backfillDays"], 3650);
        assert_eq!(link["lastSyncStatus"], "never");
        assert_eq!(link["symbolMap"], json!({"EURUSD.a": "EURUSD"}));
        let bound: Option<String> =
            sqlx::query_scalar("SELECT brokerConnectionId FROM TradingAccount WHERE id = 'a2'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(bound.as_deref(), Some("conn1"));

        // Another connection cannot grab the same account.
        let conflict = client
            .post(format!("{base}/api/journal/broker/links"))
            .json(&json!({"connectionId": "conn2", "accountId": "a2"}))
            .send()
            .await
            .unwrap();
        assert_eq!(conflict.status(), StatusCode::BAD_REQUEST);
        let conflict_body: Value = conflict.json().await.unwrap();
        assert_eq!(
            conflict_body["error"],
            "This trading account is already linked to another broker connection"
        );

        let updated: Value = client
            .patch(format!("{base}/api/journal/broker/links/{link_id}"))
            .json(&json!({
                "accountId": "a1",
                "enabled": false,
                "autoSync": false,
                "backfillDays": 2,
                "symbolMap": null
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(updated["success"], true);
        assert_eq!(updated["link"]["accountId"], "a1");
        assert_eq!(updated["link"]["enabled"], false);
        assert_eq!(updated["link"]["autoSync"], false);
        assert_eq!(updated["link"]["backfillDays"], 7);
        assert_eq!(updated["link"]["symbolMap"], json!({}));
        let a2_bound: Option<String> =
            sqlx::query_scalar("SELECT brokerConnectionId FROM TradingAccount WHERE id = 'a2'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(a2_bound, None);
        let a1_bound: Option<String> =
            sqlx::query_scalar("SELECT brokerConnectionId FROM TradingAccount WHERE id = 'a1'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(a1_bound.as_deref(), Some("conn1"));

        let missing_patch = client
            .patch(format!("{base}/api/journal/broker/links/unknown"))
            .json(&json!({"enabled": true}))
            .send()
            .await
            .unwrap();
        assert_eq!(missing_patch.status(), StatusCode::NOT_FOUND);

        let listed: Value = client
            .get(format!("{base}/api/journal/broker/links"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(listed["links"].as_array().unwrap().len(), 1);
        assert_eq!(listed["links"][0]["id"], link_id);

        let deleted: Value = client
            .delete(format!("{base}/api/journal/broker/links/{link_id}"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(deleted, json!({"success": true, "deleted": true}));
        let a1_bound: Option<String> =
            sqlx::query_scalar("SELECT brokerConnectionId FROM TradingAccount WHERE id = 'a1'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(a1_bound, None);
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM JournalBrokerLink")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 0);

        let missing_delete = client
            .delete(format!("{base}/api/journal/broker/links/{link_id}"))
            .send()
            .await
            .unwrap();
        assert_eq!(missing_delete.status(), StatusCode::NOT_FOUND);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
