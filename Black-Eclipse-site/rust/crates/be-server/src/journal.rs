//! Native JDDS journal CRUD routes (profile, accounts, strategies, setups,
//! tags, free-form entries, trade screenshots, execution log and broker fills).
//!
//! Mirrors the Prisma-backed Next handlers and owns `jdds.db` through the Rust
//! layer. Trade create/update/delete plus analytics/broker routes remain on the
//! fallback until ported.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch};
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
struct JournalState {
    db: JddsDb,
}

pub fn build_journal_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/journal/profile",
            get(get_profile).patch(patch_profile),
        )
        .route(
            "/api/journal/accounts",
            get(list_accounts).post(create_account),
        )
        .route(
            "/api/journal/accounts/{id}",
            patch(update_account).delete(delete_account),
        )
        .route(
            "/api/journal/strategies",
            get(list_strategies).post(create_strategy),
        )
        .route("/api/journal/setups", get(list_setups).post(create_setup))
        .route("/api/journal/tags", get(list_tags).post(create_tag))
        .route(
            "/api/journal/entries",
            get(list_entries).post(create_entry),
        )
        .route(
            "/api/journal/entries/{id}",
            patch(update_entry).delete(delete_entry),
        )
        .route(
            "/api/journal/screenshots",
            get(list_screenshots).post(create_screenshot),
        )
        .route(
            "/api/journal/screenshots/{id}",
            axum::routing::delete(delete_screenshot),
        )
        .route(
            "/api/journal/trades/{id}/executions",
            get(list_trade_executions),
        )
        .route("/api/journal/trades/{id}/fills", get(list_trade_fills))
        .route(
            "/api/journal/broker/rules",
            get(list_attribution_rules).post(create_attribution_rule),
        )
        .route(
            "/api/journal/broker/rules/{id}",
            axum::routing::delete(delete_attribution_rule),
        )
        .route("/api/journal/export", get(export_trades))
        .with_state(JournalState { db })
}

fn new_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!(
        "{prefix}{:x}{:x}",
        (nanos & 0xffff_ffff_ffff) as u64,
        seq & 0xfff
    )
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| match v {
            Value::Object(map) => Some(map),
            _ => None,
        })
        .unwrap_or_default()
}

pub(crate) fn iso_z(raw: &str) -> String {
    if let Some(stem) = raw.strip_suffix("+00:00") {
        format!("{stem}Z")
    } else if raw.ends_with('Z') {
        raw.to_string()
    } else {
        format!("{raw}Z")
    }
}

fn auth_required() -> bool {
    let env_truthy = |value: Option<String>| -> Option<bool> {
        let v = value?.trim().to_lowercase();
        match v.as_str() {
            "1" | "true" | "yes" | "on" | "required" | "enable" | "enabled" => Some(true),
            "0" | "false" | "no" | "off" | "none" | "disabled" => Some(false),
            _ => None,
        }
    };
    if let Some(explicit) = env_truthy(std::env::var("HARNESS_AUTH").ok()) {
        return explicit;
    }
    let host = std::env::var("HOST").unwrap_or_default().trim().to_lowercase();
    let loopback = matches!(host.as_str(), "" | "localhost" | "127.0.0.1" | "::1" | "[::1]");
    if !loopback {
        return true;
    }
    std::env::var("NODE_ENV").map(|v| v == "production").unwrap_or(false)
}

fn unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({"error": "Sign in required"})),
    )
        .into_response()
}

async fn guest_profile(pool: &SqlitePool) -> Result<String, sqlx::Error> {
    let existing = sqlx::query(
        "SELECT id FROM JournalProfile WHERE userId IS NULL ORDER BY createdAt ASC LIMIT 1",
    )
    .fetch_optional(pool)
    .await?;
    if let Some(row) = existing {
        return Ok(row.get::<String, _>("id"));
    }
    let id = new_id("jprof");
    sqlx::query(
        r#"INSERT INTO JournalProfile
             (id, userId, name, currency, riskPerTrade, accountSize, createdAt, updatedAt)
           VALUES (?1, NULL, 'Trader', 'USD', 0.01, 10000,
                   strftime('%Y-%m-%dT%H:%M:%f+00:00','now'),
                   strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#,
    )
    .bind(&id)
    .execute(pool)
    .await?;
    Ok(id)
}

fn profile_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<String, _>("id"),
        "userId": row.get::<Option<String>, _>("userId"),
        "name": row.get::<String, _>("name"),
        "currency": row.get::<String, _>("currency"),
        "riskPerTrade": row.get::<f64, _>("riskPerTrade"),
        "accountSize": row.get::<f64, _>("accountSize"),
        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
        "updatedAt": iso_z(&row.get::<String, _>("updatedAt")),
    })
}

async fn load_profile(pool: &SqlitePool, id: &str) -> Result<Option<Value>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT id, userId, name, currency, riskPerTrade, accountSize, createdAt, updatedAt
         FROM JournalProfile WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    Ok(row.as_ref().map(profile_json))
}

/* --------------------------------------------------------------- profile */

async fn get_profile(State(state): State<JournalState>) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to load profile"})),
            )
                .into_response()
        }
    };
    match load_profile(pool, &profile_id).await {
        Ok(profile) => Json(json!({"profile": profile})).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to load profile"})),
        )
            .into_response(),
    }
}

async fn patch_profile(State(state): State<JournalState>, body: Bytes) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let body = parse_body(&body);
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    let current = match sqlx::query(
        "SELECT name, currency, riskPerTrade, accountSize FROM JournalProfile WHERE id = ?1",
    )
    .bind(&profile_id)
    .fetch_optional(pool)
    .await
    {
        Ok(Some(row)) => row,
        Ok(None) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Profile not found"})),
            )
                .into_response()
        }
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| current.get::<String, _>("name"));
    let currency = body
        .get("currency")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| current.get::<String, _>("currency"));
    let risk = body
        .get("riskPerTrade")
        .and_then(Value::as_f64)
        .unwrap_or_else(|| current.get::<f64, _>("riskPerTrade"));
    let size = body
        .get("accountSize")
        .and_then(Value::as_f64)
        .unwrap_or_else(|| current.get::<f64, _>("accountSize"));
    if let Err(err) = sqlx::query(
        r#"UPDATE JournalProfile
           SET name = ?2, currency = ?3, riskPerTrade = ?4, accountSize = ?5,
               updatedAt = strftime('%Y-%m-%dT%H:%M:%f+00:00','now')
           WHERE id = ?1"#,
    )
    .bind(&profile_id)
    .bind(name)
    .bind(currency)
    .bind(risk)
    .bind(size)
    .execute(pool)
    .await
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response();
    }
    match load_profile(pool, &profile_id).await {
        Ok(profile) => Json(json!({"success": true, "profile": profile})).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

/* -------------------------------------------------------------- accounts */

fn account_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<String, _>("id"),
        "profileId": row.get::<String, _>("profileId"),
        "name": row.get::<String, _>("name"),
        "broker": row.get::<Option<String>, _>("broker"),
        "currency": row.get::<String, _>("currency"),
        "initialBalance": row.get::<f64, _>("initialBalance"),
        "archived": row.get::<i64, _>("archived") != 0,
        "brokerConnectionId": row.get::<Option<String>, _>("brokerConnectionId"),
        "brokerLogin": row.get::<Option<i64>, _>("brokerLogin"),
        "brokerServer": row.get::<Option<String>, _>("brokerServer"),
        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
    })
}

async fn list_accounts(State(state): State<JournalState>) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to load accounts"})),
            )
                .into_response()
        }
    };
    match sqlx::query(
        "SELECT id, profileId, name, broker, currency, initialBalance, archived,
                brokerConnectionId, brokerLogin, brokerServer, createdAt
         FROM TradingAccount WHERE profileId = ?1 ORDER BY createdAt ASC",
    )
    .bind(&profile_id)
    .fetch_all(pool)
    .await
    {
        Ok(rows) => {
            let accounts: Vec<Value> = rows.iter().map(account_json).collect();
            Json(json!({"accounts": accounts})).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to load accounts"})),
        )
            .into_response(),
    }
}

async fn create_account(State(state): State<JournalState>, body: Bytes) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let body = parse_body(&body);
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if name.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "name is required"})),
        )
            .into_response();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    let id = new_id("acc_");
    let broker = body.get("broker").and_then(Value::as_str);
    let currency = body
        .get("currency")
        .and_then(Value::as_str)
        .unwrap_or("USD");
    let initial_balance = body
        .get("initialBalance")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    if let Err(err) = sqlx::query(
        r#"INSERT INTO TradingAccount
             (id, profileId, name, broker, currency, initialBalance, archived, createdAt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0,
                   strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#,
    )
    .bind(&id)
    .bind(&profile_id)
    .bind(name)
    .bind(broker)
    .bind(currency)
    .bind(initial_balance)
    .execute(pool)
    .await
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response();
    }
    match sqlx::query(
        "SELECT id, profileId, name, broker, currency, initialBalance, archived,
                brokerConnectionId, brokerLogin, brokerServer, createdAt
         FROM TradingAccount WHERE id = ?1",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    {
        Ok(row) => Json(json!({"success": true, "account": account_json(&row)})).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

async fn update_account(
    State(state): State<JournalState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let body = parse_body(&body);
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    let existing = match sqlx::query(
        "SELECT id, profileId, name, broker, currency, initialBalance, archived,
                brokerConnectionId, brokerLogin, brokerServer, createdAt
         FROM TradingAccount WHERE id = ?1 AND profileId = ?2",
    )
    .bind(&id)
    .bind(&profile_id)
    .fetch_optional(pool)
    .await
    {
        Ok(Some(row)) => row,
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"error": "Account not found"})),
            )
                .into_response()
        }
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| existing.get::<String, _>("name"));
    let broker = if body.contains_key("broker") {
        body.get("broker").and_then(Value::as_str).map(str::to_string)
    } else {
        existing.get::<Option<String>, _>("broker")
    };
    let currency = body
        .get("currency")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| existing.get::<String, _>("currency"));
    let initial_balance = body
        .get("initialBalance")
        .and_then(Value::as_f64)
        .unwrap_or_else(|| existing.get::<f64, _>("initialBalance"));
    let archived = body
        .get("archived")
        .and_then(Value::as_bool)
        .map(|b| if b { 1 } else { 0 })
        .unwrap_or_else(|| existing.get::<i64, _>("archived"));
    if let Err(err) = sqlx::query(
        r#"UPDATE TradingAccount
           SET name = ?2, broker = ?3, currency = ?4, initialBalance = ?5, archived = ?6
           WHERE id = ?1"#,
    )
    .bind(&id)
    .bind(name)
    .bind(broker)
    .bind(currency)
    .bind(initial_balance)
    .bind(archived)
    .execute(pool)
    .await
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response();
    }
    match sqlx::query(
        "SELECT id, profileId, name, broker, currency, initialBalance, archived,
                brokerConnectionId, brokerLogin, brokerServer, createdAt
         FROM TradingAccount WHERE id = ?1",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    {
        Ok(row) => Json(json!({"success": true, "account": account_json(&row)})).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

async fn delete_account(
    State(state): State<JournalState>,
    Path(id): Path<String>,
) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    match sqlx::query("DELETE FROM TradingAccount WHERE id = ?1 AND profileId = ?2")
        .bind(&id)
        .bind(&profile_id)
        .execute(pool)
        .await
    {
        Ok(done) if done.rows_affected() > 0 => Json(json!({"success": true})).into_response(),
        Ok(_) => (
            StatusCode::NOT_FOUND,
            Json(json!({"error": "Account not found"})),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

/* ------------------------------------------------------------ strategies */

fn rule_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<String, _>("id"),
        "strategyId": row.get::<String, _>("strategyId"),
        "text": row.get::<String, _>("text"),
        "category": row.get::<Option<String>, _>("category"),
        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
    })
}

async fn rules_for(pool: &SqlitePool, strategy_id: &str) -> Result<Vec<Value>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT id, strategyId, text, category, createdAt FROM StrategyRule
         WHERE strategyId = ?1 ORDER BY createdAt ASC",
    )
    .bind(strategy_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(rule_json).collect())
}

async fn list_strategies(State(state): State<JournalState>) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to load strategies"})),
            )
                .into_response()
        }
    };
    let rows = match sqlx::query(
        "SELECT id, profileId, name, description, markets, confirmation, entry, active, createdAt, updatedAt
         FROM Strategy WHERE profileId = ?1 ORDER BY createdAt ASC",
    )
    .bind(&profile_id)
    .fetch_all(pool)
    .await
    {
        Ok(rows) => rows,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to load strategies"})),
            )
                .into_response()
        }
    };
    let mut strategies = Vec::new();
    for row in rows {
        let id: String = row.get("id");
        let rules = rules_for(pool, &id).await.unwrap_or_default();
        strategies.push(json!({
            "id": id,
            "profileId": row.get::<String, _>("profileId"),
            "name": row.get::<String, _>("name"),
            "description": row.get::<Option<String>, _>("description"),
            "markets": row.get::<String, _>("markets"),
            "confirmation": row.get::<Option<String>, _>("confirmation"),
            "entry": row.get::<Option<String>, _>("entry"),
            "active": row.get::<i64, _>("active") != 0,
            "createdAt": iso_z(&row.get::<String, _>("createdAt")),
            "updatedAt": iso_z(&row.get::<String, _>("updatedAt")),
            "rules": rules,
        }));
    }
    Json(json!({"strategies": strategies})).into_response()
}

async fn load_strategy(
    pool: &SqlitePool,
    id: &str,
) -> Result<Option<Value>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT id, profileId, name, description, markets, confirmation, entry, active, createdAt, updatedAt
         FROM Strategy WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    let Some(row) = row else { return Ok(None) };
    let rules = rules_for(pool, id).await.unwrap_or_default();
    Ok(Some(json!({
        "id": row.get::<String, _>("id"),
        "profileId": row.get::<String, _>("profileId"),
        "name": row.get::<String, _>("name"),
        "description": row.get::<Option<String>, _>("description"),
        "markets": row.get::<String, _>("markets"),
        "confirmation": row.get::<Option<String>, _>("confirmation"),
        "entry": row.get::<Option<String>, _>("entry"),
        "active": row.get::<i64, _>("active") != 0,
        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
        "updatedAt": iso_z(&row.get::<String, _>("updatedAt")),
        "rules": rules,
    })))
}

async fn create_strategy(State(state): State<JournalState>, body: Bytes) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let body = parse_body(&body);
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if name.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "name is required"})),
        )
            .into_response();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    let id = new_id("strat_");
    let description = body.get("description").and_then(Value::as_str);
    let markets = match body.get("markets") {
        Some(v) if v.is_array() => v.to_string(),
        _ => "[]".into(),
    };
    let confirmation = body.get("confirmation").and_then(Value::as_str);
    let entry = body.get("entry").and_then(Value::as_str);
    let mut tx = match pool.begin().await {
        Ok(tx) => tx,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    if let Err(err) = sqlx::query(
        r#"INSERT INTO Strategy
             (id, profileId, name, description, markets, confirmation, entry, active, createdAt, updatedAt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1,
                   strftime('%Y-%m-%dT%H:%M:%f+00:00','now'),
                   strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#,
    )
    .bind(&id)
    .bind(&profile_id)
    .bind(name)
    .bind(description)
    .bind(markets)
    .bind(confirmation)
    .bind(entry)
    .execute(&mut *tx)
    .await
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response();
    }
    if let Some(Value::Array(rules)) = body.get("rules") {
        for rule in rules {
            let text = match rule {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            let rule_id = new_id("rule_");
            if let Err(err) = sqlx::query(
                r#"INSERT INTO StrategyRule (id, strategyId, text, category, createdAt)
                   VALUES (?1, ?2, ?3, NULL, strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#,
            )
            .bind(&rule_id)
            .bind(&id)
            .bind(text)
            .execute(&mut *tx)
            .await
            {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"error": err.to_string()})),
                )
                    .into_response();
            }
        }
    }
    if let Err(err) = tx.commit().await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response();
    }
    match load_strategy(pool, &id).await {
        Ok(Some(strategy)) => Json(json!({"success": true, "strategy": strategy})).into_response(),
        Ok(None) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Strategy not found"}))).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    }
}

/* ------------------------------------------------------------- setups/tags */

fn simple_named_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<String, _>("id"),
        "profileId": row.get::<String, _>("profileId"),
        "name": row.get::<String, _>("name"),
        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
    })
}

async fn list_named(pool: &SqlitePool, table: &str, profile_id: &str) -> Result<Vec<Value>, sqlx::Error> {
    let sql = format!(
        "SELECT id, profileId, name, createdAt FROM {table} WHERE profileId = ?1 ORDER BY name ASC"
    );
    let rows = sqlx::query(&sql).bind(profile_id).fetch_all(pool).await?;
    Ok(rows.iter().map(simple_named_json).collect())
}

async fn upsert_named(
    state: JournalState,
    body: Bytes,
    table: &str,
    key: &str,
    err_label: &str,
) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let body = parse_body(&body);
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if name.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "name is required"})),
        )
            .into_response();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    let existing = {
        let sql = format!("SELECT id FROM {table} WHERE profileId = ?1 AND name = ?2");
        sqlx::query_scalar::<_, String>(&sql)
            .bind(&profile_id)
            .bind(name)
            .fetch_optional(pool)
            .await
    };
    let id = match existing {
        Ok(Some(id)) => id,
        Ok(None) => {
            let id = new_id("jn_");
            let sql = format!(
                r#"INSERT INTO {table} (id, profileId, name, createdAt)
                   VALUES (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#
            );
            if let Err(err) = sqlx::query(&sql)
                .bind(&id)
                .bind(&profile_id)
                .bind(name)
                .execute(pool)
                .await
            {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"error": err.to_string()})),
                )
                    .into_response();
            }
            id
        }
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    let sql = format!("SELECT id, profileId, name, createdAt FROM {table} WHERE id = ?1");
    match sqlx::query(&sql).bind(&id).fetch_one(pool).await {
        Ok(row) => {
            let mut out = Map::new();
            out.insert("success".into(), json!(true));
            out.insert(key.into(), simple_named_json(&row));
            Json(Value::Object(out)).into_response()
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": format!("{err_label}: {err}")})),
        )
            .into_response(),
    }
}

async fn list_setups(State(state): State<JournalState>) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load setups"}))).into_response(),
    };
    match list_named(pool, "Setup", &profile_id).await {
        Ok(setups) => Json(json!({"setups": setups})).into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load setups"}))).into_response(),
    }
}

async fn create_setup(State(state): State<JournalState>, body: Bytes) -> Response {
    upsert_named(state, body, "Setup", "setup", "Failed to create setup").await
}

async fn list_tags(State(state): State<JournalState>) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load tags"}))).into_response(),
    };
    match list_named(pool, "Tag", &profile_id).await {
        Ok(tags) => Json(json!({"tags": tags})).into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load tags"}))).into_response(),
    }
}

async fn create_tag(State(state): State<JournalState>, body: Bytes) -> Response {
    upsert_named(state, body, "Tag", "tag", "Failed to create tag").await
}

/* --------------------------------------------------------------- entries */

fn entry_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<String, _>("id"),
        "profileId": row.get::<String, _>("profileId"),
        "title": row.get::<String, _>("title"),
        "body": row.get::<String, _>("body"),
        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
        "updatedAt": iso_z(&row.get::<String, _>("updatedAt")),
    })
}

async fn list_entries(State(state): State<JournalState>) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load entries"}))).into_response(),
    };
    match sqlx::query(
        "SELECT id, profileId, title, body, createdAt, updatedAt
         FROM JournalEntry WHERE profileId = ?1 ORDER BY createdAt DESC",
    )
    .bind(&profile_id)
    .fetch_all(pool)
    .await
    {
        Ok(rows) => Json(json!({"entries": rows.iter().map(entry_json).collect::<Vec<_>>()})).into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load entries"}))).into_response(),
    }
}

async fn create_entry(State(state): State<JournalState>, body: Bytes) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let body = parse_body(&body);
    let title = body
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let content = body
        .get("body")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if title.is_empty() && content.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "title or body is required"})),
        )
            .into_response();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    };
    let id = new_id("jentry_");
    let title = if title.is_empty() { "Untitled".to_string() } else { title };
    if let Err(err) = sqlx::query(
        r#"INSERT INTO JournalEntry (id, profileId, title, body, createdAt, updatedAt)
           VALUES (?1, ?2, ?3, ?4,
                   strftime('%Y-%m-%dT%H:%M:%f+00:00','now'),
                   strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#,
    )
    .bind(&id)
    .bind(&profile_id)
    .bind(&title)
    .bind(&content)
    .execute(pool)
    .await
    {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response();
    }
    match sqlx::query(
        "SELECT id, profileId, title, body, createdAt, updatedAt FROM JournalEntry WHERE id = ?1",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    {
        Ok(row) => Json(json!({"success": true, "entry": entry_json(&row)})).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    }
}

async fn update_entry(
    State(state): State<JournalState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let body = parse_body(&body);
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    };
    let existing = match sqlx::query(
        "SELECT id, profileId, title, body, createdAt, updatedAt
         FROM JournalEntry WHERE id = ?1 AND profileId = ?2",
    )
    .bind(&id)
    .bind(&profile_id)
    .fetch_optional(pool)
    .await
    {
        Ok(Some(row)) => row,
        Ok(None) => return (StatusCode::NOT_FOUND, Json(json!({"error": "Entry not found"}))).into_response(),
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    };
    let title = body
        .get("title")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| existing.get::<String, _>("title"));
    let content = body
        .get("body")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| existing.get::<String, _>("body"));
    if let Err(err) = sqlx::query(
        r#"UPDATE JournalEntry SET title = ?2, body = ?3,
                  updatedAt = strftime('%Y-%m-%dT%H:%M:%f+00:00','now')
           WHERE id = ?1"#,
    )
    .bind(&id)
    .bind(title)
    .bind(content)
    .execute(pool)
    .await
    {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response();
    }
    match sqlx::query(
        "SELECT id, profileId, title, body, createdAt, updatedAt FROM JournalEntry WHERE id = ?1",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    {
        Ok(row) => Json(json!({"success": true, "entry": entry_json(&row)})).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    }
}

async fn delete_entry(State(state): State<JournalState>, Path(id): Path<String>) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    };
    match sqlx::query("DELETE FROM JournalEntry WHERE id = ?1 AND profileId = ?2")
        .bind(&id)
        .bind(&profile_id)
        .execute(pool)
        .await
    {
        Ok(done) if done.rows_affected() > 0 => Json(json!({"success": true})).into_response(),
        Ok(_) => (StatusCode::NOT_FOUND, Json(json!({"error": "Entry not found"}))).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    }
}

/* ----------------------------------------------------------- screenshots */

fn screenshot_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<String, _>("id"),
        "tradeId": row.get::<String, _>("tradeId"),
        "url": row.get::<String, _>("url"),
        "phase": row.get::<Option<String>, _>("phase"),
        "caption": row.get::<Option<String>, _>("caption"),
        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
    })
}

async fn list_screenshots(
    State(state): State<JournalState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let trade_id = params.get("tradeId").cloned().unwrap_or_default();
    if trade_id.is_empty() {
        return Json(json!({"screenshots": []})).into_response();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load screenshots"}))).into_response(),
    };
    let exists = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM Trade WHERE id = ?1 AND profileId = ?2 AND ignoredAt IS NULL",
    )
    .bind(&trade_id)
    .bind(&profile_id)
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    if exists == 0 {
        return Json(json!({"screenshots": []})).into_response();
    }
    match sqlx::query(
        "SELECT id, tradeId, url, phase, caption, createdAt
         FROM TradeScreenshot WHERE tradeId = ?1 ORDER BY createdAt ASC",
    )
    .bind(&trade_id)
    .fetch_all(pool)
    .await
    {
        Ok(rows) => Json(json!({"screenshots": rows.iter().map(screenshot_json).collect::<Vec<_>>()})).into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load screenshots"}))).into_response(),
    }
}

async fn create_screenshot(State(state): State<JournalState>, body: Bytes) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let body = parse_body(&body);
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    };
    let trade_id = body
        .get("tradeId")
        .map(|v| match v {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        })
        .unwrap_or_default();
    let url = body
        .get("url")
        .map(|v| match v {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        })
        .unwrap_or_default();
    let phase = body.get("phase").and_then(Value::as_str);
    let caption = body.get("caption").and_then(Value::as_str);
    let exists = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM Trade WHERE id = ?1 AND profileId = ?2 AND ignoredAt IS NULL",
    )
    .bind(&trade_id)
    .bind(&profile_id)
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    if exists == 0 {
        return (StatusCode::NOT_FOUND, Json(json!({"error": "Trade not found"}))).into_response();
    }
    let id = new_id("shot_");
    if let Err(err) = sqlx::query(
        r#"INSERT INTO TradeScreenshot (id, tradeId, url, phase, caption, createdAt)
           VALUES (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#,
    )
    .bind(&id)
    .bind(&trade_id)
    .bind(&url)
    .bind(phase)
    .bind(caption)
    .execute(pool)
    .await
    {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response();
    }
    match sqlx::query(
        "SELECT id, tradeId, url, phase, caption, createdAt FROM TradeScreenshot WHERE id = ?1",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    {
        Ok(row) => Json(json!({"success": true, "screenshot": screenshot_json(&row)})).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    }
}

async fn delete_screenshot(State(state): State<JournalState>, Path(id): Path<String>) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    };
    let shot = match sqlx::query("SELECT tradeId FROM TradeScreenshot WHERE id = ?1")
        .bind(&id)
        .fetch_optional(pool)
        .await
    {
        Ok(Some(row)) => row.get::<String, _>("tradeId"),
        Ok(None) => return (StatusCode::NOT_FOUND, Json(json!({"error": "Screenshot not found"}))).into_response(),
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    };
    let owned = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM Trade WHERE id = ?1 AND profileId = ?2 AND ignoredAt IS NULL",
    )
    .bind(&shot)
    .bind(&profile_id)
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    if owned == 0 {
        return (StatusCode::NOT_FOUND, Json(json!({"error": "Screenshot not found"}))).into_response();
    }
    match sqlx::query("DELETE FROM TradeScreenshot WHERE id = ?1")
        .bind(&id)
        .execute(pool)
        .await
    {
        Ok(_) => Json(json!({"success": true})).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": err.to_string()}))).into_response(),
    }
}

/* -------------------------------------------- executions / broker fills */

async fn trade_owned(pool: &SqlitePool, profile_id: &str, trade_id: &str) -> bool {
    sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM Trade WHERE id = ?1 AND profileId = ?2 AND ignoredAt IS NULL",
    )
    .bind(trade_id)
    .bind(profile_id)
    .fetch_one(pool)
    .await
    .unwrap_or(0)
        > 0
}

async fn list_trade_executions(
    State(state): State<JournalState>,
    Path(id): Path<String>,
) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load executions"}))).into_response(),
    };
    if !trade_owned(pool, &profile_id, &id).await {
        return Json(json!({"executions": []})).into_response();
    }
    match sqlx::query(
        "SELECT id, tradeId, kind, detail, createdAt FROM TradeExecution
         WHERE tradeId = ?1 ORDER BY createdAt DESC",
    )
    .bind(&id)
    .fetch_all(pool)
    .await
    {
        Ok(rows) => {
            let executions: Vec<Value> = rows
                .iter()
                .map(|row| {
                    json!({
                        "id": row.get::<String, _>("id"),
                        "tradeId": row.get::<String, _>("tradeId"),
                        "kind": row.get::<String, _>("kind"),
                        "detail": row.get::<Option<String>, _>("detail"),
                        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
                    })
                })
                .collect();
            Json(json!({"executions": executions})).into_response()
        }
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load executions"}))).into_response(),
    }
}

async fn list_trade_fills(State(state): State<JournalState>, Path(id): Path<String>) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load broker fills"}))).into_response(),
    };
    if !trade_owned(pool, &profile_id, &id).await {
        return Json(json!({"fills": []})).into_response();
    }
    match sqlx::query(
        "SELECT id, tradeId, dealTicket, orderTicket, positionTicket, side, entry, volume,
                price, commission, swap, profit, magic, comment, dealtAt, createdAt
         FROM TradeFill WHERE tradeId = ?1 ORDER BY dealtAt ASC",
    )
    .bind(&id)
    .fetch_all(pool)
    .await
    {
        Ok(rows) => {
            let fills: Vec<Value> = rows
                .iter()
                .map(|row| {
                    json!({
                        "id": row.get::<String, _>("id"),
                        "tradeId": row.get::<String, _>("tradeId"),
                        "dealTicket": row.get::<i64, _>("dealTicket"),
                        "orderTicket": row.get::<Option<i64>, _>("orderTicket"),
                        "positionTicket": row.get::<Option<i64>, _>("positionTicket"),
                        "side": row.get::<String, _>("side"),
                        "entry": row.get::<String, _>("entry"),
                        "volume": row.get::<f64, _>("volume"),
                        "price": row.get::<f64, _>("price"),
                        "commission": row.get::<f64, _>("commission"),
                        "swap": row.get::<f64, _>("swap"),
                        "profit": row.get::<f64, _>("profit"),
                        "magic": row.get::<i64, _>("magic"),
                        "comment": row.get::<Option<String>, _>("comment"),
                        "dealtAt": iso_z(&row.get::<String, _>("dealtAt")),
                        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
                    })
                })
                .collect();
            Json(json!({"fills": fills})).into_response()
        }
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "Failed to load broker fills"}))).into_response(),
    }
}

/* -------------------------------------------- broker attribution rules */

fn parse_tag_names(raw: Option<String>) -> Vec<String> {
    raw.and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_array().cloned())
        .map(|items| {
            items
                .into_iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

async fn list_attribution_rules(State(state): State<JournalState>) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to load attribution rules"})),
            )
                .into_response()
        }
    };
    match sqlx::query(
        "SELECT id, connectionId, magic, commentMatch, symbolMatch, strategyId, setupId,
                tagNames, priority
         FROM BrokerAttributionRule WHERE profileId = ?1
         ORDER BY priority DESC, createdAt ASC",
    )
    .bind(&profile_id)
    .fetch_all(pool)
    .await
    {
        Ok(rows) => {
            let rules: Vec<Value> = rows
                .iter()
                .map(|row| {
                    json!({
                        "id": row.get::<String, _>("id"),
                        "connectionId": row.get::<Option<String>, _>("connectionId"),
                        "magic": row.get::<Option<i64>, _>("magic"),
                        "commentMatch": row.get::<Option<String>, _>("commentMatch"),
                        "symbolMatch": row.get::<Option<String>, _>("symbolMatch"),
                        "strategyId": row.get::<Option<String>, _>("strategyId"),
                        "setupId": row.get::<Option<String>, _>("setupId"),
                        "tagNames": parse_tag_names(row.get::<Option<String>, _>("tagNames")),
                        "priority": row.get::<i64, _>("priority"),
                    })
                })
                .collect();
            Json(json!({"rules": rules})).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to load attribution rules"})),
        )
            .into_response(),
    }
}

async fn create_attribution_rule(State(state): State<JournalState>, body: Bytes) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let body = parse_body(&body);
    let comment = body
        .get("commentMatch")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let symbol = body
        .get("symbolMatch")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let magic = body.get("magic").and_then(|v| match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    });
    if magic.is_none() && comment.is_none() && symbol.is_none() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "A rule needs at least one matcher (magic, commentMatch or symbolMatch)"})),
        )
            .into_response();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    let id = new_id("rule_");
    let connection_id = body
        .get("connectionId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let magic_i = magic.map(|n| n.trunc() as i64);
    let strategy_id = body
        .get("strategyId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let setup_id = body
        .get("setupId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let tag_names: Option<Vec<String>> = body
        .get("tagNames")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .filter(|items: &Vec<String>| !items.is_empty());
    let tag_json = tag_names.as_ref().map(|names| json!(names).to_string());
    let priority = body
        .get("priority")
        .and_then(|v| match v {
            Value::Number(n) => n.as_f64(),
            Value::String(s) => s.trim().parse::<f64>().ok(),
            _ => None,
        })
        .filter(|n| n.is_finite())
        .unwrap_or(0.0);
    if let Err(err) = sqlx::query(
        r#"INSERT INTO BrokerAttributionRule
             (id, profileId, connectionId, magic, commentMatch, symbolMatch,
              strategyId, setupId, tagNames, priority, createdAt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
                   strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#,
    )
    .bind(&id)
    .bind(&profile_id)
    .bind(connection_id)
    .bind(magic_i)
    .bind(&comment)
    .bind(&symbol)
    .bind(strategy_id)
    .bind(setup_id)
    .bind(&tag_json)
    .bind(priority as i64)
    .execute(pool)
    .await
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response();
    }
    match sqlx::query(
        "SELECT id, profileId, connectionId, magic, commentMatch, symbolMatch,
                strategyId, setupId, tagNames, priority, createdAt
         FROM BrokerAttributionRule WHERE id = ?1",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    {
        Ok(row) => Json(json!({
            "success": true,
            "rule": {
                "id": row.get::<String, _>("id"),
                "profileId": row.get::<String, _>("profileId"),
                "connectionId": row.get::<Option<String>, _>("connectionId"),
                "magic": row.get::<Option<i64>, _>("magic"),
                "commentMatch": row.get::<Option<String>, _>("commentMatch"),
                "symbolMatch": row.get::<Option<String>, _>("symbolMatch"),
                "strategyId": row.get::<Option<String>, _>("strategyId"),
                "setupId": row.get::<Option<String>, _>("setupId"),
                "tagNames": row.get::<Option<String>, _>("tagNames"),
                "priority": row.get::<i64, _>("priority"),
                "createdAt": iso_z(&row.get::<String, _>("createdAt")),
            }
        }))
        .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

async fn delete_attribution_rule(
    State(state): State<JournalState>,
    Path(id): Path<String>,
) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    match sqlx::query("DELETE FROM BrokerAttributionRule WHERE id = ?1 AND profileId = ?2")
        .bind(&id)
        .bind(&profile_id)
        .execute(pool)
        .await
    {
        Ok(done) if done.rows_affected() > 0 => {
            Json(json!({"success": true, "deleted": true})).into_response()
        }
        Ok(_) => (
            StatusCode::NOT_FOUND,
            Json(json!({"error": "Rule not found"})),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

/* ------------------------------------------------------------ csv export */

fn today_utc_date() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let days = ms.div_euclid(86_400_000) + 719_468;
    let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
    let doe = days - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

fn csv_cell(value: Option<String>) -> String {
    let Some(text) = value else {
        return String::new();
    };
    if text.contains(',') || text.contains('"') || text.contains('\n') {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text
    }
}

fn csv_num(value: Option<f64>) -> Option<String> {
    value.map(|v| {
        if v.fract() == 0.0 && v.abs() < 1e15 {
            format!("{}", v as i64)
        } else {
            format!("{v}")
        }
    })
}

fn parse_mistakes(raw: Option<String>) -> Option<String> {
    let raw = raw?;
    if raw.trim().is_empty() {
        return None;
    }
    let arr = serde_json::from_str::<Value>(&raw).ok()?;
    let items: Vec<String> = arr
        .as_array()?
        .iter()
        .filter_map(|v| v.as_str().map(str::to_string))
        .collect();
    Some(items.join("; "))
}

async fn export_trades(State(state): State<JournalState>) -> Response {
    if auth_required() {
        return unauthorized();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to export trades"})),
            )
                .into_response()
        }
    };
    let rows = match sqlx::query(
        r#"SELECT t.id, t.symbol, t.direction, t.entry, t.exit, t.stopLoss, t.takeProfit,
                  t.quantity, t.entryTime, t.exitTime, t.timeframe, t.session, t.emotion,
                  t.confidence, t.mistakes, t.notes, t.grade, t.status,
                  t.grossPnl, t.commission, t.fee, t.pnl, t.rMultiple, t.riskAmount,
                  t.durationSec,
                  s.name AS strategyName, st.name AS setupName, a.name AS accountName
           FROM Trade t
           LEFT JOIN Strategy s ON s.id = t.strategyId
           LEFT JOIN Setup st ON st.id = t.setupId
           LEFT JOIN TradingAccount a ON a.id = t.accountId
           WHERE t.profileId = ?1 AND t.ignoredAt IS NULL
           ORDER BY t.entryTime ASC"#,
    )
    .bind(&profile_id)
    .fetch_all(pool)
    .await
    {
        Ok(rows) => rows,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to export trades"})),
            )
                .into_response()
        }
    };
    let header = "Date,Symbol,Direction,Entry,Exit,StopLoss,TakeProfit,Quantity,EntryTime,ExitTime,Timeframe,Session,Emotion,Confidence,Strategy,Setup,Account,Tags,Mistakes,Grade,GrossPnL,Commission,Fee,PnL,RMultiple,DurationSec,Status,Notes";
    let mut lines = vec![header.to_string()];
    for row in rows {
        let trade_id: String = row.get("id");
        let entry_time = iso_z(&row.get::<String, _>("entryTime"));
        let exit_time_raw: Option<String> = row.get("exitTime");
        let exit_time = exit_time_raw.as_deref().map(iso_z).unwrap_or_else(|| entry_time.clone());
        let date = exit_time.get(0..10).unwrap_or("").to_string();
        let tags: Vec<String> = {
            let tag_rows = sqlx::query(
                "SELECT tg.name FROM TradeTag tt JOIN Tag tg ON tg.id = tt.tagId WHERE tt.tradeId = ?1",
            )
            .bind(&trade_id)
            .fetch_all(pool)
            .await
            .unwrap_or_default();
            tag_rows
                .iter()
                .map(|r| r.get::<String, _>("name"))
                .collect()
        };
        let tags_text = if tags.is_empty() {
            None
        } else {
            Some(tags.join("; "))
        };
        let gross: Option<f64> = row
            .get::<Option<f64>, _>("grossPnl")
            .or_else(|| row.get::<Option<f64>, _>("pnl"));
        let commission = row.get::<Option<f64>, _>("commission").unwrap_or(0.0);
        let fee = row.get::<Option<f64>, _>("fee").unwrap_or(0.0);
        let risk_amount: Option<f64> = row.get("riskAmount");
        let r_multiple = if risk_amount.map(|r| r > 0.0).unwrap_or(false) {
            csv_num(Some(row.get::<f64, _>("rMultiple")))
        } else {
            None
        };
        let confidence = row
            .get::<Option<i64>, _>("confidence")
            .map(|v| v.to_string());
        let duration = row
            .get::<Option<i64>, _>("durationSec")
            .map(|v| v.to_string());
        let fields: Vec<String> = vec![
            Some(date),
            Some(row.get::<String, _>("symbol")),
            Some(row.get::<String, _>("direction")),
            csv_num(Some(row.get::<f64, _>("entry"))),
            csv_num(row.get::<Option<f64>, _>("exit")),
            csv_num(row.get::<Option<f64>, _>("stopLoss")),
            csv_num(row.get::<Option<f64>, _>("takeProfit")),
            csv_num(Some(row.get::<f64, _>("quantity"))),
            Some(entry_time),
            Some(exit_time),
            row.get::<Option<String>, _>("timeframe"),
            row.get::<Option<String>, _>("session"),
            row.get::<Option<String>, _>("emotion"),
            confidence,
            row.get::<Option<String>, _>("strategyName"),
            row.get::<Option<String>, _>("setupName"),
            row.get::<Option<String>, _>("accountName"),
            tags_text,
            parse_mistakes(row.get::<Option<String>, _>("mistakes")),
            row.get::<Option<String>, _>("grade"),
            csv_num(gross),
            csv_num(Some(commission)),
            csv_num(Some(fee)),
            csv_num(Some(row.get::<f64, _>("pnl"))),
            r_multiple,
            duration,
            Some(row.get::<String, _>("status")),
            row.get::<Option<String>, _>("notes"),
        ]
        .into_iter()
        .map(csv_cell)
        .collect();
        lines.push(fields.join(","));
    }
    let csv = lines.join("\r\n");
    let stamp = today_utc_date();
    let mut resp = Response::new(axum::body::Body::from(csv));
    *resp.status_mut() = StatusCode::OK;
    let headers = resp.headers_mut();
    headers.insert(
        axum::http::header::CONTENT_TYPE,
        axum::http::HeaderValue::from_static("text/csv; charset=utf-8"),
    );
    if let Ok(value) = axum::http::HeaderValue::from_str(&format!(
        "attachment; filename=\"trading-journal-{stamp}.csv\""
    )) {
        headers.insert(axum::http::header::CONTENT_DISPOSITION, value);
    }
    headers.insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    resp
}

/* ----------------------------------------------------------------- tests */

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-journal-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            r#"CREATE TABLE JournalProfile (id TEXT PRIMARY KEY, userId TEXT,
                name TEXT NOT NULL DEFAULT 'Trader', currency TEXT NOT NULL DEFAULT 'USD',
                riskPerTrade REAL NOT NULL DEFAULT 0.01, accountSize REAL NOT NULL DEFAULT 10000,
                createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE TradingAccount (id TEXT PRIMARY KEY, profileId TEXT NOT NULL,
                name TEXT NOT NULL, broker TEXT, currency TEXT NOT NULL DEFAULT 'USD',
                initialBalance REAL NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
                brokerConnectionId TEXT, brokerLogin INTEGER, brokerServer TEXT,
                createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE Strategy (id TEXT PRIMARY KEY, profileId TEXT NOT NULL,
                name TEXT NOT NULL, description TEXT, markets TEXT NOT NULL DEFAULT '[]',
                confirmation TEXT, entry TEXT, active INTEGER NOT NULL DEFAULT 1,
                createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE StrategyRule (id TEXT PRIMARY KEY, strategyId TEXT NOT NULL,
                text TEXT NOT NULL, category TEXT, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE Setup (id TEXT PRIMARY KEY, profileId TEXT NOT NULL,
                name TEXT NOT NULL, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE Tag (id TEXT PRIMARY KEY, profileId TEXT NOT NULL,
                name TEXT NOT NULL, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE JournalEntry (id TEXT PRIMARY KEY, profileId TEXT NOT NULL,
                title TEXT NOT NULL, body TEXT NOT NULL, createdAt DATETIME NOT NULL,
                updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE Trade (id TEXT PRIMARY KEY, profileId TEXT NOT NULL,
                accountId TEXT, strategyId TEXT, setupId TEXT, symbol TEXT NOT NULL DEFAULT '',
                direction TEXT NOT NULL DEFAULT 'LONG', entry REAL NOT NULL DEFAULT 0,
                exit REAL, stopLoss REAL, takeProfit REAL, quantity REAL NOT NULL DEFAULT 0,
                entryTime DATETIME NOT NULL DEFAULT '2026-01-01T00:00:00.000+00:00',
                exitTime DATETIME, timeframe TEXT, session TEXT, emotion TEXT,
                confidence INTEGER, mistakes TEXT, notes TEXT, grade TEXT,
                status TEXT NOT NULL DEFAULT 'closed', grossPnl REAL, commission REAL NOT NULL DEFAULT 0,
                fee REAL NOT NULL DEFAULT 0, pnl REAL NOT NULL DEFAULT 0, rMultiple REAL NOT NULL DEFAULT 0,
                riskAmount REAL, durationSec INTEGER, ignoredAt DATETIME)"#,
            r#"CREATE TABLE TradeTag (tradeId TEXT NOT NULL, tagId TEXT NOT NULL)"#,
            r#"CREATE TABLE TradeScreenshot (id TEXT PRIMARY KEY, tradeId TEXT NOT NULL,
                url TEXT NOT NULL, phase TEXT, caption TEXT, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE TradeExecution (id TEXT PRIMARY KEY, tradeId TEXT NOT NULL,
                kind TEXT NOT NULL, detail TEXT, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE TradeFill (id TEXT PRIMARY KEY, tradeId TEXT NOT NULL,
                dealTicket INTEGER NOT NULL, orderTicket INTEGER, positionTicket INTEGER,
                side TEXT NOT NULL, entry TEXT NOT NULL, volume REAL NOT NULL,
                price REAL NOT NULL, commission REAL NOT NULL DEFAULT 0,
                swap REAL NOT NULL DEFAULT 0, profit REAL NOT NULL DEFAULT 0,
                magic INTEGER NOT NULL DEFAULT 0, comment TEXT, dealtAt DATETIME NOT NULL,
                createdAt DATETIME NOT NULL)"#,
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
    async fn journal_crud_round_trip() {
        std::env::set_var("HARNESS_AUTH", "off");
        let (db, path) = temp_db().await;
        let base = start(build_journal_router(db.clone())).await;
        let client = crate::safe_http::shared_client();

        let profile: Value = client
            .get(format!("{base}/api/journal/profile"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(profile["profile"]["name"], "Trader");

        let patched: Value = client
            .patch(format!("{base}/api/journal/profile"))
            .json(&json!({"name": "Alex", "riskPerTrade": 0.02}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(patched["profile"]["name"], "Alex");
        assert_eq!(patched["profile"]["riskPerTrade"], 0.02);

        let account: Value = client
            .post(format!("{base}/api/journal/accounts"))
            .json(&json!({"name": "Main", "broker": "IC", "initialBalance": 5000}))
            .send().await.unwrap().json().await.unwrap();
        let account_id = account["account"]["id"].as_str().unwrap().to_string();
        assert_eq!(account["account"]["archived"], false);

        let accounts: Value = client
            .get(format!("{base}/api/journal/accounts"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(accounts["accounts"].as_array().unwrap().len(), 1);

        let updated: Value = client
            .patch(format!("{base}/api/journal/accounts/{account_id}"))
            .json(&json!({"archived": true, "name": "Main 2"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(updated["account"]["archived"], true);
        assert_eq!(updated["account"]["name"], "Main 2");

        let strategy: Value = client
            .post(format!("{base}/api/journal/strategies"))
            .json(&json!({"name": "Breakout", "markets": ["US"], "rules": ["Risk 1%"]}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(strategy["strategy"]["rules"].as_array().unwrap().len(), 1);

        let setup: Value = client
            .post(format!("{base}/api/journal/setups"))
            .json(&json!({"name": "FVG"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(setup["setup"]["name"], "FVG");
        let tag: Value = client
            .post(format!("{base}/api/journal/tags"))
            .json(&json!({"name": "news"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(tag["tag"]["name"], "news");

        let entry: Value = client
            .post(format!("{base}/api/journal/entries"))
            .json(&json!({"title": "", "body": "notes"}))
            .send().await.unwrap().json().await.unwrap();
        let entry_id = entry["entry"]["id"].as_str().unwrap().to_string();
        assert_eq!(entry["entry"]["title"], "Untitled");

        let entry_list: Value = client
            .get(format!("{base}/api/journal/entries"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(entry_list["entries"].as_array().unwrap().len(), 1);

        let edited: Value = client
            .patch(format!("{base}/api/journal/entries/{entry_id}"))
            .json(&json!({"title": "Updated"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(edited["entry"]["title"], "Updated");

        let gone: Value = client
            .delete(format!("{base}/api/journal/entries/{entry_id}"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(gone["success"], true);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    #[tokio::test]
    async fn journal_export_csv_round_trip() {
        std::env::set_var("HARNESS_AUTH", "off");
        let (db, path) = temp_db().await;
        let pool = db.pool();
        let profile_id = guest_profile(pool).await.unwrap();
        sqlx::query("INSERT INTO Setup (id, profileId, name, createdAt) VALUES ('s1', ?1, 'FVG', '2026-01-01T00:00:00.000+00:00')")
            .bind(&profile_id).execute(pool).await.unwrap();
        sqlx::query("INSERT INTO Tag (id, profileId, name, createdAt) VALUES ('t1', ?1, 'news', '2026-01-01T00:00:00.000+00:00'),('t2', ?1, 'breakout', '2026-01-01T00:00:00.000+00:00')")
            .bind(&profile_id).execute(pool).await.unwrap();
        sqlx::query(
            r#"INSERT INTO Trade (id, profileId, setupId, symbol, direction, entry, exit, quantity,
                 entryTime, exitTime, session, emotion, confidence, mistakes, notes, grade, status,
                 grossPnl, commission, fee, pnl, rMultiple, riskAmount, durationSec)
               VALUES ('tr1', ?1, 's1', 'AAPL', 'LONG', 100, 105, 2,
                 '2026-01-02T10:00:00.000+00:00', '2026-01-02T12:30:00.000+00:00',
                 'New York', 'Calm', 5, '["Early exit","No stop"]', 'note, "quoted"', 'A', 'closed',
                 10.5, 0.5, 0.25, 9.75, 2.5, 4, 9000)"#,
        ).bind(&profile_id).execute(pool).await.unwrap();
        sqlx::query("INSERT INTO TradeTag (tradeId, tagId) VALUES ('tr1','t1'),('tr1','t2')")
            .execute(pool).await.unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_journal_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let resp = crate::safe_http::shared_client()
            .get(format!("{base}/api/journal/export"))
            .send().await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let content_type = resp.headers().get("content-type").unwrap().to_str().unwrap().to_string();
        assert_eq!(content_type, "text/csv; charset=utf-8");
        let disposition = resp.headers().get("content-disposition").unwrap().to_str().unwrap().to_string();
        assert!(disposition.starts_with("attachment; filename=\"trading-journal-"));
        let body = resp.text().await.unwrap();
        let lines: Vec<&str> = body.split("\r\n").collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].starts_with("Date,Symbol,Direction,Entry,Exit,StopLoss,TakeProfit,Quantity,EntryTime,ExitTime,Timeframe,Session,Emotion,Confidence,Strategy,Setup,Account,Tags,Mistakes,Grade,GrossPnL,Commission,Fee,PnL,RMultiple,DurationSec,Status,Notes"));
        assert!(lines[1].starts_with("2026-01-02,AAPL,LONG,100,105,,,2,2026-01-02T10:00:00.000Z,2026-01-02T12:30:00.000Z,,New York,Calm,5,,FVG,,news; breakout,Early exit; No stop,A,10.5,0.5,0.25,9.75,2.5,9000,closed,\"note, \"\"quoted\"\"\""));

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
