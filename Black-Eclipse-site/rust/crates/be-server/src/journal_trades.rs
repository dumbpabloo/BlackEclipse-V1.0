//! Native journal trade + day routes:
//! - `GET/POST /api/journal/trades`
//! - `PATCH/DELETE /api/journal/trades/{id}`
//! - `GET/POST /api/journal/days/{date}`
//!
//! Mirrors `src/lib/journal/data.ts` (`toTradeRecord`, `createTrade`,
//! `updateTrade`, `deleteTrade`, `loadTrades`) and `trade-math.ts`.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::guard;

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
struct JournalTradesState {
    db: JddsDb,
}

pub fn build_journal_trades_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/journal/trades",
            get(list_trades).post(create_trade_route),
        )
        .route(
            "/api/journal/trades/{id}",
            axum::routing::patch(update_trade_route).delete(delete_trade_route),
        )
        .route(
            "/api/journal/days/{date}",
            get(get_day).post(save_day),
        )
        .with_state(JournalTradesState { db })
}

/* --------------------------------------------------------------- helpers */

pub(crate) fn new_id(prefix: &str) -> String {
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

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn civil_from_days(z_raw: i64) -> (i64, i64, i64) {
    let z = z_raw + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

pub(crate) fn iso_from_ms(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

pub(crate) fn iso_now() -> String {
    iso_from_ms(now_ms())
}

/// Stored ISO timestamp (Prisma `+00:00` or JS `Z`) -> `...Z` for responses.
fn iso_z(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(stem) = trimmed.strip_suffix("+00:00") {
        format!("{stem}Z")
    } else if trimmed.ends_with('Z') {
        trimmed.to_string()
    } else if trimmed.contains(' ') {
        format!("{}Z", trimmed.replacen(' ', "T", 1))
    } else {
        format!("{trimmed}Z")
    }
}

/// Parse an ISO-like timestamp to epoch milliseconds (UTC for naive values).
pub(crate) fn parse_ms(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(n) = s.parse::<f64>() {
        if n.is_finite() {
            return Some(if n > 1e12 { n.round() as i64 } else { (n * 1000.0).round() as i64 });
        }
    }
    let bytes = s.as_bytes();
    if bytes.len() < 10 {
        return None;
    }
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let m: i64 = s.get(5..7)?.parse().ok()?;
    let d: i64 = s.get(8..10)?.parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y_adj = if m <= 2 { y - 1 } else { y };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = y_adj - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let mut ms = (era * 146_097 + doe - 719_468) * 86_400_000;
    if s.len() > 10 {
        let rest = s.get(11..).unwrap_or("");
        let (main, offset_min) = if let Some(stem) = rest.strip_suffix('Z').or_else(|| rest.strip_suffix('z')) {
            (stem, 0i64)
        } else if let Some((stem, off)) = rest.rsplit_once(['+', '-']) {
            let sign = if rest.contains('+') { 1 } else { -1 };
            let mut parts = off.split(':');
            let oh: i64 = parts.next().unwrap_or("0").parse().unwrap_or(0);
            let om: i64 = parts.next().unwrap_or("0").parse().unwrap_or(0);
            (stem, sign * (oh * 60 + om))
        } else {
            (rest, 0i64)
        };
        let mut parts = main.split(':');
        let h: i64 = parts.next().unwrap_or("0").parse().unwrap_or(0);
        let mi: i64 = parts.next().unwrap_or("0").parse().unwrap_or(0);
        let sec_part = parts.next().unwrap_or("0");
        let (sec, frac) = if let Some((sec, frac)) = sec_part.split_once('.') {
            let sec: i64 = sec.parse().unwrap_or(0);
            let mut digits: String = frac.chars().take(3).collect();
            while digits.len() < 3 {
                digits.push('0');
            }
            (sec, digits.parse::<i64>().unwrap_or(0))
        } else {
            (sec_part.parse::<i64>().unwrap_or(0), 0)
        };
        ms += h * 3_600_000 + mi * 60_000 + sec * 1000 + frac;
        ms -= offset_min * 60_000;
    }
    Some(ms)
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn error_json(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

fn json_str(map: &Map<String, Value>, key: &str) -> Option<String> {
    map.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

fn json_num(map: &Map<String, Value>, key: &str) -> Option<f64> {
    map.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn opt_f64(row: &sqlx::sqlite::SqliteRow, col: &str) -> Option<f64> {
    row.get::<Option<f64>, _>(col)
}

fn opt_i64(row: &sqlx::sqlite::SqliteRow, col: &str) -> Option<i64> {
    row.get::<Option<i64>, _>(col)
}

fn opt_string(row: &sqlx::sqlite::SqliteRow, col: &str) -> Option<String> {
    row.get::<Option<String>, _>(col)
}

/// Guest profile used by the zero-config local app (`getOrCreateProfile` guest path).
pub(crate) async fn guest_profile(pool: &SqlitePool) -> Result<String, sqlx::Error> {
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
           VALUES (?1, NULL, 'Trader', 'USD', 0.01, 10000, ?2, ?2)"#,
    )
    .bind(&id)
    .bind(iso_now())
    .execute(pool)
    .await?;
    Ok(id)
}

/* ----------------------------------------------------------- trade math */

struct TradeMath {
    gross_pnl: f64,
    pnl: f64,
    pnl_pct: f64,
    r_multiple: f64,
    risk_amount: Option<f64>,
    reward_amount: Option<f64>,
    actual_rr: Option<f64>,
    duration_sec: Option<i64>,
}

fn compute_trade_math(
    direction: &str,
    entry: f64,
    exit: Option<f64>,
    stop_loss: Option<f64>,
    take_profit: Option<f64>,
    quantity: f64,
    entry_ms: i64,
    exit_ms: i64,
    commission: f64,
    fee: f64,
) -> TradeMath {
    let sign = if direction == "LONG" { 1.0 } else { -1.0 };
    let is_open = exit.is_none();
    let exit_val = exit.unwrap_or(0.0);
    let gross_pnl = if is_open {
        0.0
    } else {
        (exit_val - entry) * sign * quantity
    };
    let fees = if is_open { 0.0 } else { commission + fee };
    let pnl = gross_pnl - fees;
    let pnl_pct = if is_open || entry == 0.0 {
        0.0
    } else {
        ((exit_val - entry) * sign) / entry
    };
    let risk_per_unit = stop_loss.map(|sl| (entry - sl) * sign);
    let reward_per_unit = take_profit.map(|tp| (tp - entry) * sign);
    let risk_amount = risk_per_unit.map(|r| r * quantity);
    let reward_amount = reward_per_unit.map(|r| r * quantity);
    let r_multiple = if is_open {
        0.0
    } else {
        match risk_amount {
            Some(r) if r != 0.0 => pnl / r,
            _ => 0.0,
        }
    };
    let actual_rr = match (risk_per_unit, reward_per_unit) {
        (Some(r), Some(reward)) if r != 0.0 => Some(reward / r),
        _ => None,
    };
    let duration_sec = if is_open {
        None
    } else {
        Some(((exit_ms - entry_ms) as f64 / 1000.0).round().max(0.0) as i64)
    };
    TradeMath {
        gross_pnl,
        pnl,
        pnl_pct,
        r_multiple,
        risk_amount,
        reward_amount,
        actual_rr,
        duration_sec,
    }
}

/* ------------------------------------------------------------ trade rows */

const TRADE_SELECT: &str = r#"SELECT t.id, t.profileId, t.accountId, t.dayId, t.strategyId, t.setupId,
    t.symbol, t.direction, t.entry, t.exit, t.stopLoss, t.takeProfit, t.quantity,
    t.entryTime, t.exitTime, t.timeframe, t.session, t.marketRegime, t.trend,
    t.confluences, t.emotion, t.confidence, t.mistakes, t.notes, t.grade, t.checklist,
    t.status, t.source, t.externalId, t.brokerConnectionId, t.brokerPositionTicket,
    t.magic, t.pnlBasis, t.ignoredAt, t.grossPnl, t.commission, t.fee, t.pnl, t.pnlPct,
    t.rMultiple, t.riskAmount, t.rewardAmount, t.actualRR, t.durationSec, t.mfe, t.mae,
    t.createdAt, t.updatedAt,
    s.name AS strategyName, st.name AS setupName, a.name AS accountName
  FROM Trade t
  LEFT JOIN Strategy s ON s.id = t.strategyId
  LEFT JOIN Setup st ON st.id = t.setupId
  LEFT JOIN TradingAccount a ON a.id = t.accountId"#;

async fn trade_tags(pool: &SqlitePool, trade_id: &str) -> Vec<String> {
    sqlx::query(
        "SELECT tg.name FROM TradeTag tt JOIN Tag tg ON tg.id = tt.tagId WHERE tt.tradeId = ?1 ORDER BY tg.name ASC",
    )
    .bind(trade_id)
    .fetch_all(pool)
    .await
    .map(|rows| rows.iter().map(|r| r.get::<String, _>("name")).collect())
    .unwrap_or_default()
}

fn source_out(raw: &str) -> &'static str {
    match raw {
        "demo" => "demo",
        "broker" => "broker",
        _ => "manual",
    }
}

async fn trade_record_json(pool: &SqlitePool, row: &sqlx::sqlite::SqliteRow) -> Value {
    let id: String = row.get("id");
    let tags = trade_tags(pool, &id).await;
    let entry_time = iso_z(&row.get::<String, _>("entryTime"));
    let exit_time_raw = opt_string(row, "exitTime");
    let exit_time = exit_time_raw
        .as_deref()
        .map(iso_z)
        .unwrap_or_else(|| entry_time.clone());
    let pnl: f64 = row.get("pnl");
    let gross = opt_f64(row, "grossPnl").unwrap_or(pnl);
    let pnl_basis = opt_string(row, "pnlBasis");
    json!({
        "id": id,
        "symbol": row.get::<String, _>("symbol"),
        "direction": row.get::<String, _>("direction"),
        "entry": row.get::<f64, _>("entry"),
        "exit": opt_f64(row, "exit"),
        "stopLoss": opt_f64(row, "stopLoss"),
        "takeProfit": opt_f64(row, "takeProfit"),
        "quantity": row.get::<f64, _>("quantity"),
        "entryTime": entry_time,
        "exitTime": exit_time,
        "timeframe": opt_string(row, "timeframe"),
        "session": opt_string(row, "session"),
        "marketRegime": opt_string(row, "marketRegime"),
        "trend": opt_string(row, "trend"),
        "confluences": opt_i64(row, "confluences"),
        "emotion": opt_string(row, "emotion"),
        "confidence": opt_i64(row, "confidence"),
        "mistakes": opt_string(row, "mistakes"),
        "notes": opt_string(row, "notes"),
        "grade": opt_string(row, "grade"),
        "checklist": opt_string(row, "checklist"),
        "status": row.get::<String, _>("status"),
        "source": source_out(&row.get::<String, _>("source")),
        "externalId": opt_string(row, "externalId"),
        "brokerConnectionId": opt_string(row, "brokerConnectionId"),
        "brokerPositionTicket": opt_i64(row, "brokerPositionTicket"),
        "magic": opt_i64(row, "magic"),
        "pnlBasis": if pnl_basis.as_deref() == Some("broker") { "broker" } else { "computed" },
        "strategyId": opt_string(row, "strategyId"),
        "strategyName": opt_string(row, "strategyName"),
        "setupId": opt_string(row, "setupId"),
        "setupName": opt_string(row, "setupName"),
        "accountId": opt_string(row, "accountId"),
        "accountName": opt_string(row, "accountName"),
        "tags": tags,
        "grossPnl": gross,
        "commission": opt_f64(row, "commission").unwrap_or(0.0),
        "fee": opt_f64(row, "fee").unwrap_or(0.0),
        "pnl": pnl,
        "pnlPct": row.get::<f64, _>("pnlPct"),
        "rMultiple": row.get::<f64, _>("rMultiple"),
        "riskAmount": opt_f64(row, "riskAmount"),
        "rewardAmount": opt_f64(row, "rewardAmount"),
        "actualRR": opt_f64(row, "actualRR"),
        "durationSec": opt_i64(row, "durationSec"),
        "mfe": opt_f64(row, "mfe"),
        "mae": opt_f64(row, "mae"),
    })
}

pub(crate) async fn list_trade_rows(pool: &SqlitePool, profile_id: &str) -> Result<Vec<Value>, sqlx::Error> {
    let sql = format!("{TRADE_SELECT} WHERE t.profileId = ?1 AND t.ignoredAt IS NULL ORDER BY t.entryTime ASC");
    let rows = sqlx::query(&sql).bind(profile_id).fetch_all(pool).await?;
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        out.push(trade_record_json(pool, row).await);
    }
    Ok(out)
}

async fn load_trade_record(pool: &SqlitePool, profile_id: &str, id: &str) -> Option<Value> {
    let sql = format!("{TRADE_SELECT} WHERE t.id = ?1 AND t.profileId = ?2 AND t.ignoredAt IS NULL LIMIT 1");
    let row = sqlx::query(&sql)
        .bind(id)
        .bind(profile_id)
        .fetch_optional(pool)
        .await
        .ok()??;
    Some(trade_record_json(pool, &row).await)
}

pub(crate) async fn ensure_tag(pool: &SqlitePool, profile_id: &str, name: &str) -> Result<String, sqlx::Error> {
    if let Some(row) = sqlx::query("SELECT id FROM Tag WHERE profileId = ?1 AND name = ?2 LIMIT 1")
        .bind(profile_id)
        .bind(name)
        .fetch_optional(pool)
        .await?
    {
        return Ok(row.get::<String, _>("id"));
    }
    let id = new_id("tag");
    sqlx::query("INSERT INTO Tag (id, profileId, name, createdAt) VALUES (?1, ?2, ?3, ?4)")
        .bind(&id)
        .bind(profile_id)
        .bind(name)
        .bind(iso_now())
        .execute(pool)
        .await?;
    Ok(id)
}

pub(crate) async fn upsert_day(pool: &SqlitePool, profile_id: &str, date_ms: i64) -> Result<String, sqlx::Error> {
    let date_iso = iso_from_ms(date_ms);
    if let Some(row) = sqlx::query("SELECT id FROM JournalDay WHERE profileId = ?1 AND date = ?2 LIMIT 1")
        .bind(profile_id)
        .bind(&date_iso)
        .fetch_optional(pool)
        .await?
    {
        return Ok(row.get::<String, _>("id"));
    }
    let id = new_id("day");
    let now = iso_now();
    sqlx::query(
        "INSERT INTO JournalDay (id, profileId, date, createdAt, updatedAt) VALUES (?1, ?2, ?3, ?4, ?4)",
    )
    .bind(&id)
    .bind(profile_id)
    .bind(&date_iso)
    .bind(&now)
    .execute(pool)
    .await?;
    Ok(id)
}

/* ------------------------------------------------------------- GET / POST */

async fn list_trades(
    State(state): State<JournalTradesState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to load trades"),
    };
    let trades = match list_trade_rows(pool, &profile_id).await {
        Ok(t) => t,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to load trades"),
    };
    let total = trades.len();
    let status = params
        .get("status")
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    let raw_limit = params.get("limit").or_else(|| params.get("take"));
    let limit = raw_limit
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|n| *n > 0)
        .map(|n| n.min(1000) as usize);
    let mut filtered: Vec<Value> = trades
        .into_iter()
        .filter(|t| {
            let ok_status = status.is_empty()
                || t["status"]
                    .as_str()
                    .map(|v| v.trim().to_lowercase() == status)
                    .unwrap_or(false);
            let ok_symbol = symbol.is_empty()
                || t["symbol"]
                    .as_str()
                    .map(|v| v.trim().to_uppercase() == symbol)
                    .unwrap_or(false);
            ok_status && ok_symbol
        })
        .collect();
    if let Some(limit) = limit {
        filtered.truncate(limit);
    }
    let count = filtered.len();
    Json(json!({"trades": filtered, "count": count, "total": total})).into_response()
}

/// Insert a trade from a `CreateTradeInput`-shaped body map, computing metrics,
/// linking the day, logging the execution event and connecting tags.
pub(crate) async fn create_trade_record(
    pool: &SqlitePool,
    profile_id: &str,
    body: &Map<String, Value>,
) -> Result<String, String> {
    let symbol = json_str(body, "symbol")
        .map(|s| s.to_uppercase())
        .unwrap_or_default();
    let direction = json_str(body, "direction").unwrap_or_default();
    let entry = json_num(body, "entry");
    let quantity = json_num(body, "quantity");
    let entry_time_raw = json_str(body, "entryTime");
    let exit_input = body.get("exit").and_then(Value::as_f64).filter(|n| n.is_finite());
    let explicit_open = json_str(body, "status").as_deref() == Some("open");
    let is_open = explicit_open || body.get("exit").map(Value::is_null).unwrap_or(true) || exit_input.is_none();
    if symbol.is_empty()
        || entry.is_none()
        || quantity.is_none()
        || entry_time_raw.is_none()
        || direction.is_empty()
    {
        return Err("Invalid trade input".into());
    }
    let entry_time_raw = entry_time_raw.unwrap_or_default();
    let entry_ms = parse_ms(&entry_time_raw).unwrap_or_else(now_ms);
    let entry_iso = iso_from_ms(entry_ms);
    let effective_exit = if is_open { None } else { exit_input };
    let exit_time_raw = if is_open {
        entry_time_raw.clone()
    } else {
        json_str(body, "exitTime").unwrap_or_else(|| entry_time_raw.clone())
    };
    let exit_ms = parse_ms(&exit_time_raw).unwrap_or(entry_ms);
    let exit_iso = iso_from_ms(exit_ms);
    let stop_loss = json_num(body, "stopLoss");
    let take_profit = json_num(body, "takeProfit");
    let commission = json_num(body, "commission").unwrap_or(0.0);
    let fee = json_num(body, "fee").unwrap_or(0.0);
    let math = compute_trade_math(
        &direction,
        entry.unwrap_or(0.0),
        effective_exit,
        stop_loss,
        take_profit,
        quantity.unwrap_or(0.0),
        entry_ms,
        exit_ms,
        commission,
        fee,
    );

    let day_date = exit_time_raw.chars().take(10).collect::<String>();
    let day_ms = parse_ms(&format!("{day_date}T00:00:00Z")).unwrap_or(entry_ms);
    let day_id = upsert_day(pool, profile_id, day_ms)
        .await
        .map_err(|e| e.to_string())?;

    let id = new_id("tr");
    let now = iso_now();
    let mistakes = body
        .get("mistakes")
        .filter(|v| !v.is_null())
        .and_then(|v| if v.as_array().map(|a| a.is_empty()).unwrap_or(true) { None } else { Some(v.to_string()) });
    let checklist = body
        .get("checklist")
        .filter(|v| !v.is_null())
        .and_then(|v| if v.as_object().map(|o| o.is_empty()).unwrap_or(true) { None } else { Some(v.to_string()) });
    let status = if is_open { "open" } else { "closed" };
    let source = json_str(body, "source")
        .filter(|s| s == "demo" || s == "manual")
        .unwrap_or_else(|| "manual".into());
    let confluences = json_num(body, "confluences").map(|n| n.round() as i64);
    let confidence = json_num(body, "confidence").map(|n| n.round() as i64);

    sqlx::query(
        r#"INSERT INTO Trade
             (id, profileId, accountId, dayId, strategyId, setupId, symbol, direction, entry,
              exit, stopLoss, takeProfit, quantity, entryTime, exitTime, timeframe, session,
              marketRegime, trend, confluences, emotion, confidence, mistakes, notes, grade,
              checklist, status, source, pnlBasis, grossPnl, commission, fee, pnl, pnlPct,
              rMultiple, riskAmount, rewardAmount, actualRR, durationSec, mfe, mae, createdAt, updatedAt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17,
                   ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, 'computed', ?29, ?30,
                   ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38, NULL, NULL, ?39, ?39)"#,
    )
    .bind(&id)
    .bind(profile_id)
    .bind(json_str(body, "accountId"))
    .bind(&day_id)
    .bind(json_str(body, "strategyId"))
    .bind(json_str(body, "setupId"))
    .bind(&symbol)
    .bind(&direction)
    .bind(entry.unwrap_or(0.0))
    .bind(effective_exit)
    .bind(stop_loss)
    .bind(take_profit)
    .bind(quantity.unwrap_or(0.0))
    .bind(&entry_iso)
    .bind(if is_open { None } else { Some(exit_iso.clone()) })
    .bind(json_str(body, "timeframe"))
    .bind(json_str(body, "session"))
    .bind(json_str(body, "marketRegime"))
    .bind(json_str(body, "trend"))
    .bind(confluences)
    .bind(json_str(body, "emotion"))
    .bind(confidence)
    .bind(mistakes)
    .bind(json_str(body, "notes"))
    .bind(json_str(body, "grade"))
    .bind(checklist)
    .bind(status)
    .bind(&source)
    .bind(math.gross_pnl)
    .bind(commission)
    .bind(fee)
    .bind(math.pnl)
    .bind(math.pnl_pct)
    .bind(math.r_multiple)
    .bind(math.risk_amount)
    .bind(math.reward_amount)
    .bind(math.actual_rr)
    .bind(math.duration_sec)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    let detail = json!({"entry": entry, "exit": body.get("exit").cloned().unwrap_or(Value::Null)});
    let _ = sqlx::query(
        "INSERT INTO TradeExecution (id, tradeId, kind, detail, createdAt) VALUES (?1, ?2, 'created', ?3, ?4)",
    )
    .bind(new_id("ex"))
    .bind(&id)
    .bind(detail.to_string())
    .bind(&now)
    .execute(pool)
    .await;

    if let Some(Value::Array(names)) = body.get("tagNames") {
        for name in names.iter().filter_map(Value::as_str) {
            if let Ok(tag_id) = ensure_tag(pool, profile_id, name).await {
                let _ = sqlx::query("INSERT OR IGNORE INTO TradeTag (tradeId, tagId) VALUES (?1, ?2)")
                    .bind(&id)
                    .bind(&tag_id)
                    .execute(pool)
                    .await;
            }
        }
    }
    Ok(id)
}

async fn create_trade_route(
    State(state): State<JournalTradesState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body = parse_body(&body);
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create trade"),
    };
    let id = match create_trade_record(pool, &profile_id, &body).await {
        Ok(id) => id,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create trade"),
    };
    match load_trade_record(pool, &profile_id, &id).await {
        Some(trade) => Json(json!({"success": true, "trade": trade})).into_response(),
        None => error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create trade"),
    }
}

/* ------------------------------------------------------- PATCH / DELETE */

const BROKER_OWNED: [&str; 11] = [
    "symbol",
    "direction",
    "entry",
    "exit",
    "stopLoss",
    "takeProfit",
    "quantity",
    "entryTime",
    "exitTime",
    "commission",
    "fee",
];

async fn update_trade_route(
    State(state): State<JournalTradesState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body = parse_body(&body);
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update trade"),
    };
    let existing = match sqlx::query(
        "SELECT id, symbol, direction, entry, exit, stopLoss, takeProfit, quantity, entryTime,
                exitTime, timeframe, session, marketRegime, trend, confluences, emotion, confidence,
                mistakes, notes, grade, checklist, strategyId, setupId, accountId, commission, fee,
                source, pnlBasis
         FROM Trade WHERE id = ?1 AND profileId = ?2 AND ignoredAt IS NULL LIMIT 1",
    )
    .bind(&id)
    .bind(&profile_id)
    .fetch_optional(pool)
    .await
    {
        Ok(Some(row)) => row,
        Ok(None) => return error_json(StatusCode::NOT_FOUND, "Trade not found"),
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update trade"),
    };
    let source: String = existing.get("source");
    let pnl_basis: String = existing.get("pnlBasis");
    let is_broker_pnl = source == "broker" || pnl_basis == "broker";
    if source == "broker" {
        let owned: Vec<&str> = BROKER_OWNED
            .iter()
            .copied()
            .filter(|key| body.contains_key(*key))
            .collect();
        if !owned.is_empty() {
            let verb = if owned.len() == 1 { "is" } else { "are" };
            let msg = format!(
                "This trade is broker-owned. {} {} refreshed from the broker and cannot be edited here.",
                owned.join(", "),
                verb
            );
            return (StatusCode::CONFLICT, Json(json!({"error": msg}))).into_response();
        }
    }

    let get_str = |key: &str| body.get(key).and_then(Value::as_str).map(str::to_string);
    let get_num = |key: &str| body.get(key).and_then(Value::as_f64).filter(|n| n.is_finite());
    let has_key = |key: &str| body.contains_key(key);

    let next_symbol = get_str("symbol")
        .map(|s| s.to_uppercase())
        .unwrap_or_else(|| existing.get::<String, _>("symbol"));
    let next_direction = get_str("direction").unwrap_or_else(|| existing.get::<String, _>("direction"));
    let next_entry = get_num("entry").unwrap_or_else(|| existing.get::<f64, _>("entry"));
    let existing_exit = opt_f64(&existing, "exit");
    let next_exit = if has_key("exit") {
        body.get("exit").and_then(Value::as_f64).filter(|n| n.is_finite())
    } else {
        existing_exit
    };
    let next_stop = if has_key("stopLoss") {
        body.get("stopLoss").and_then(Value::as_f64).filter(|n| n.is_finite())
    } else {
        opt_f64(&existing, "stopLoss")
    };
    let next_take = if has_key("takeProfit") {
        body.get("takeProfit").and_then(Value::as_f64).filter(|n| n.is_finite())
    } else {
        opt_f64(&existing, "takeProfit")
    };
    let next_quantity = get_num("quantity").unwrap_or_else(|| existing.get::<f64, _>("quantity"));
    let existing_entry_time: String = existing.get("entryTime");
    let next_entry_ms = get_str("entryTime")
        .as_deref()
        .and_then(parse_ms)
        .or_else(|| parse_ms(&existing_entry_time))
        .unwrap_or_else(now_ms);
    let existing_exit_time = opt_string(&existing, "exitTime");
    let provided_exit_ms = if let Some(raw) = get_str("exitTime") {
        parse_ms(&raw)
    } else if has_key("exitTime") {
        None
    } else {
        existing_exit_time.as_deref().and_then(parse_ms)
    };
    let is_open = next_exit.is_none();
    let next_exit_ms = if is_open {
        None
    } else {
        provided_exit_ms.or(Some(next_entry_ms))
    };
    let next_timeframe = if has_key("timeframe") { get_str("timeframe") } else { opt_string(&existing, "timeframe") };
    let next_session = if has_key("session") { get_str("session") } else { opt_string(&existing, "session") };
    let next_regime = if has_key("marketRegime") { get_str("marketRegime") } else { opt_string(&existing, "marketRegime") };
    let next_trend = if has_key("trend") { get_str("trend") } else { opt_string(&existing, "trend") };
    let next_confluences = if has_key("confluences") {
        get_num("confluences").map(|n| n.round() as i64)
    } else {
        opt_i64(&existing, "confluences")
    };
    let next_emotion = if has_key("emotion") { get_str("emotion") } else { opt_string(&existing, "emotion") };
    let next_confidence = if has_key("confidence") {
        get_num("confidence").map(|n| n.round() as i64)
    } else {
        opt_i64(&existing, "confidence")
    };
    let next_mistakes = if has_key("mistakes") {
        body.get("mistakes").map(|v| v.to_string())
    } else {
        opt_string(&existing, "mistakes")
    };
    let next_notes = if has_key("notes") { get_str("notes") } else { opt_string(&existing, "notes") };
    let next_grade = if has_key("grade") { get_str("grade") } else { opt_string(&existing, "grade") };
    let next_checklist = if has_key("checklist") {
        body.get("checklist").map(|v| v.to_string())
    } else {
        opt_string(&existing, "checklist")
    };
    let next_strategy = if has_key("strategyId") { get_str("strategyId") } else { opt_string(&existing, "strategyId") };
    let next_setup = if has_key("setupId") { get_str("setupId") } else { opt_string(&existing, "setupId") };
    let next_account = if has_key("accountId") { get_str("accountId") } else { opt_string(&existing, "accountId") };
    let next_commission = if has_key("commission") {
        body.get("commission").and_then(Value::as_f64).filter(|n| n.is_finite()).unwrap_or(0.0)
    } else {
        opt_f64(&existing, "commission").unwrap_or(0.0)
    };
    let next_fee = if has_key("fee") {
        body.get("fee").and_then(Value::as_f64).filter(|n| n.is_finite()).unwrap_or(0.0)
    } else {
        opt_f64(&existing, "fee").unwrap_or(0.0)
    };
    let next_status = if is_open { "open" } else { "closed" };
    let entry_iso = iso_from_ms(next_entry_ms);
    let exit_iso = next_exit_ms.map(iso_from_ms);

    let math = if is_broker_pnl {
        None
    } else {
        Some(compute_trade_math(
            &next_direction,
            next_entry,
            next_exit,
            next_stop,
            next_take,
            next_quantity,
            next_entry_ms,
            next_exit_ms.unwrap_or(next_entry_ms),
            next_commission,
            next_fee,
        ))
    };

    let now = iso_now();
    if let Some(math) = &math {
        if let Err(_) = sqlx::query(
            r#"UPDATE Trade SET symbol = ?2, direction = ?3, entry = ?4, exit = ?5, stopLoss = ?6,
                 takeProfit = ?7, quantity = ?8, entryTime = ?9, exitTime = ?10, timeframe = ?11,
                 session = ?12, marketRegime = ?13, trend = ?14, confluences = ?15, emotion = ?16,
                 confidence = ?17, mistakes = ?18, notes = ?19, grade = ?20, checklist = ?21,
                 strategyId = ?22, setupId = ?23, accountId = ?24, commission = ?25, fee = ?26,
                 status = ?27, grossPnl = ?28, pnl = ?29, pnlPct = ?30, rMultiple = ?31,
                 riskAmount = ?32, rewardAmount = ?33, actualRR = ?34, durationSec = ?35,
                 updatedAt = ?36
               WHERE id = ?1"#,
        )
        .bind(&id)
        .bind(&next_symbol)
        .bind(&next_direction)
        .bind(next_entry)
        .bind(next_exit)
        .bind(next_stop)
        .bind(next_take)
        .bind(next_quantity)
        .bind(&entry_iso)
        .bind(&exit_iso)
        .bind(&next_timeframe)
        .bind(&next_session)
        .bind(&next_regime)
        .bind(&next_trend)
        .bind(next_confluences)
        .bind(&next_emotion)
        .bind(next_confidence)
        .bind(&next_mistakes)
        .bind(&next_notes)
        .bind(&next_grade)
        .bind(&next_checklist)
        .bind(&next_strategy)
        .bind(&next_setup)
        .bind(&next_account)
        .bind(next_commission)
        .bind(next_fee)
        .bind(next_status)
        .bind(math.gross_pnl)
        .bind(math.pnl)
        .bind(math.pnl_pct)
        .bind(math.r_multiple)
        .bind(math.risk_amount)
        .bind(math.reward_amount)
        .bind(math.actual_rr)
        .bind(math.duration_sec)
        .bind(&now)
        .execute(pool)
        .await
        {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update trade");
        }
    } else if let Err(_) = sqlx::query(
        r#"UPDATE Trade SET timeframe = ?2, session = ?3, marketRegime = ?4, trend = ?5,
             confluences = ?6, emotion = ?7, confidence = ?8, mistakes = ?9, notes = ?10,
             grade = ?11, checklist = ?12, strategyId = ?13, setupId = ?14, accountId = ?15,
             updatedAt = ?16
           WHERE id = ?1"#,
    )
    .bind(&id)
    .bind(&next_timeframe)
    .bind(&next_session)
    .bind(&next_regime)
    .bind(&next_trend)
    .bind(next_confluences)
    .bind(&next_emotion)
    .bind(next_confidence)
    .bind(&next_mistakes)
    .bind(&next_notes)
    .bind(&next_grade)
    .bind(&next_checklist)
    .bind(&next_strategy)
    .bind(&next_setup)
    .bind(&next_account)
    .bind(&now)
    .execute(pool)
    .await
    {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update trade");
    }

    let event_kind = get_str("eventKind").unwrap_or_else(|| "updated".into());
    let detail = json!({"entry": next_entry, "exit": next_exit, "stopLoss": next_stop});
    let _ = sqlx::query(
        "INSERT INTO TradeExecution (id, tradeId, kind, detail, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
    )
    .bind(new_id("ex"))
    .bind(&id)
    .bind(&event_kind)
    .bind(detail.to_string())
    .bind(&now)
    .execute(pool)
    .await;

    if let Some(Value::Array(names)) = body.get("tagNames") {
        let _ = sqlx::query("DELETE FROM TradeTag WHERE tradeId = ?1")
            .bind(&id)
            .execute(pool)
            .await;
        for name in names.iter().filter_map(Value::as_str) {
            if let Ok(tag_id) = ensure_tag(pool, &profile_id, name).await {
                let _ = sqlx::query("INSERT OR IGNORE INTO TradeTag (tradeId, tagId) VALUES (?1, ?2)")
                    .bind(&id)
                    .bind(&tag_id)
                    .execute(pool)
                    .await;
            }
        }
    }

    match load_trade_record(pool, &profile_id, &id).await {
        Some(trade) => Json(json!({"success": true, "trade": trade})).into_response(),
        None => error_json(StatusCode::NOT_FOUND, "Trade not found"),
    }
}

async fn delete_trade_route(
    State(state): State<JournalTradesState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to delete trade"),
    };
    let row = match sqlx::query("SELECT id, source FROM Trade WHERE id = ?1 AND profileId = ?2 LIMIT 1")
        .bind(&id)
        .bind(&profile_id)
        .fetch_optional(pool)
        .await
    {
        Ok(Some(row)) => row,
        Ok(None) => return error_json(StatusCode::NOT_FOUND, "Trade not found"),
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to delete trade"),
    };
    let source: String = row.get("source");
    if source == "broker" {
        let _ = sqlx::query("UPDATE Trade SET ignoredAt = ?2, updatedAt = ?2 WHERE id = ?1")
            .bind(&id)
            .bind(iso_now())
            .execute(pool)
            .await;
        return Json(json!({"success": true})).into_response();
    }
    for sql in [
        "DELETE FROM TradeTag WHERE tradeId = ?1",
        "DELETE FROM TradeExecution WHERE tradeId = ?1",
        "DELETE FROM TradeScreenshot WHERE tradeId = ?1",
        "DELETE FROM TradeAnnotation WHERE tradeId = ?1",
        "DELETE FROM TradeFill WHERE tradeId = ?1",
        "DELETE FROM MarketContext WHERE tradeId = ?1",
    ] {
        let _ = sqlx::query(sql).bind(&id).execute(pool).await;
    }
    match sqlx::query("DELETE FROM Trade WHERE id = ?1 AND profileId = ?2")
        .bind(&id)
        .bind(&profile_id)
        .execute(pool)
        .await
    {
        Ok(result) if result.rows_affected() > 0 => Json(json!({"success": true})).into_response(),
        _ => error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to delete trade"),
    }
}

/* ------------------------------------------------------------ day routes */

fn day_row_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<String, _>("id"),
        "profileId": row.get::<String, _>("profileId"),
        "date": iso_z(&row.get::<String, _>("date")),
        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
        "updatedAt": iso_z(&row.get::<String, _>("updatedAt")),
    })
}

fn review_row_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<String, _>("id"),
        "dayId": row.get::<String, _>("dayId"),
        "marketBias": opt_string(row, "marketBias"),
        "tradingPlan": opt_string(row, "tradingPlan"),
        "marketsWatching": opt_string(row, "marketsWatching"),
        "keyLevels": opt_string(row, "keyLevels"),
        "wentWell": opt_string(row, "wentWell"),
        "wentWrong": opt_string(row, "wentWrong"),
        "followedStrategy": opt_string(row, "followedStrategy"),
        "biggestMistake": opt_string(row, "biggestMistake"),
        "lesson": opt_string(row, "lesson"),
        "tomorrow": opt_string(row, "tomorrow"),
        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
        "updatedAt": iso_z(&row.get::<String, _>("updatedAt")),
    })
}

fn emotion_row_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    json!({
        "id": row.get::<String, _>("id"),
        "dayId": row.get::<String, _>("dayId"),
        "state": opt_string(row, "state"),
        "confidence": opt_i64(row, "confidence").map(|v| v as i32),
        "discipline": opt_i64(row, "discipline").map(|v| v as i32),
        "notes": opt_string(row, "notes"),
        "createdAt": iso_z(&row.get::<String, _>("createdAt")),
        "updatedAt": iso_z(&row.get::<String, _>("updatedAt")),
    })
}

async fn day_trades_json(pool: &SqlitePool, day_id: &str) -> Vec<Value> {
    let sql = format!(
        "{TRADE_SELECT} WHERE t.dayId = ?1 AND t.ignoredAt IS NULL ORDER BY t.entryTime ASC"
    );
    let rows = sqlx::query(&sql).bind(day_id).fetch_all(pool).await.unwrap_or_default();
    let mut out = Vec::new();
    for row in &rows {
        let trade_id: String = row.get("id");
        let tags = sqlx::query(
            "SELECT tg.name FROM TradeTag tt JOIN Tag tg ON tg.id = tt.tagId WHERE tt.tradeId = ?1",
        )
        .bind(&trade_id)
        .fetch_all(pool)
        .await
        .unwrap_or_default()
        .iter()
        .map(|r| json!({"tag": {"name": r.get::<String, _>("name")}}))
        .collect::<Vec<_>>();
        let strategy = opt_string(row, "strategyName").map(|name| json!({"name": name}));
        let setup = opt_string(row, "setupName").map(|name| json!({"name": name}));
        out.push(json!({
            "id": trade_id,
            "profileId": row.get::<String, _>("profileId"),
            "accountId": opt_string(row, "accountId"),
            "dayId": opt_string(row, "dayId"),
            "strategyId": opt_string(row, "strategyId"),
            "setupId": opt_string(row, "setupId"),
            "symbol": row.get::<String, _>("symbol"),
            "direction": row.get::<String, _>("direction"),
            "entry": row.get::<f64, _>("entry"),
            "exit": opt_f64(row, "exit"),
            "stopLoss": opt_f64(row, "stopLoss"),
            "takeProfit": opt_f64(row, "takeProfit"),
            "quantity": row.get::<f64, _>("quantity"),
            "entryTime": iso_z(&row.get::<String, _>("entryTime")),
            "exitTime": opt_string(row, "exitTime").map(|s| iso_z(&s)),
            "timeframe": opt_string(row, "timeframe"),
            "session": opt_string(row, "session"),
            "marketRegime": opt_string(row, "marketRegime"),
            "trend": opt_string(row, "trend"),
            "confluences": opt_i64(row, "confluences").map(|v| v as i32),
            "emotion": opt_string(row, "emotion"),
            "confidence": opt_i64(row, "confidence").map(|v| v as i32),
            "mistakes": opt_string(row, "mistakes"),
            "notes": opt_string(row, "notes"),
            "grade": opt_string(row, "grade"),
            "checklist": opt_string(row, "checklist"),
            "status": row.get::<String, _>("status"),
            "source": row.get::<String, _>("source"),
            "externalId": opt_string(row, "externalId"),
            "brokerConnectionId": opt_string(row, "brokerConnectionId"),
            "brokerPositionTicket": opt_i64(row, "brokerPositionTicket").map(|v| v as i32),
            "magic": opt_i64(row, "magic").map(|v| v as i32),
            "pnlBasis": row.get::<String, _>("pnlBasis"),
            "ignoredAt": opt_string(row, "ignoredAt").map(|s| iso_z(&s)),
            "grossPnl": opt_f64(row, "grossPnl"),
            "commission": opt_f64(row, "commission").unwrap_or(0.0),
            "fee": opt_f64(row, "fee").unwrap_or(0.0),
            "pnl": row.get::<f64, _>("pnl"),
            "pnlPct": row.get::<f64, _>("pnlPct"),
            "rMultiple": row.get::<f64, _>("rMultiple"),
            "riskAmount": opt_f64(row, "riskAmount"),
            "rewardAmount": opt_f64(row, "rewardAmount"),
            "actualRR": opt_f64(row, "actualRR"),
            "durationSec": opt_i64(row, "durationSec").map(|v| v as i32),
            "mfe": opt_f64(row, "mfe"),
            "mae": opt_f64(row, "mae"),
            "createdAt": iso_z(&row.get::<String, _>("createdAt")),
            "updatedAt": iso_z(&row.get::<String, _>("updatedAt")),
            "strategy": strategy,
            "setup": setup,
            "tags": tags,
        }));
    }
    out
}

async fn get_day(
    State(state): State<JournalTradesState>,
    Path(date): Path<String>,
) -> Response {
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to load day"),
    };
    let date_key = date.chars().take(10).collect::<String>();
    let day_ms = parse_ms(&format!("{date_key}T00:00:00Z")).unwrap_or_else(now_ms);
    let date_iso = iso_from_ms(day_ms);
    let row = match sqlx::query("SELECT id, profileId, date, createdAt, updatedAt FROM JournalDay WHERE profileId = ?1 AND date = ?2 LIMIT 1")
        .bind(&profile_id)
        .bind(&date_iso)
        .fetch_optional(pool)
        .await
    {
        Ok(Some(row)) => row,
        Ok(None) => return Json(json!({"day": Value::Null})).into_response(),
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to load day"),
    };
    let day_id: String = row.get("id");
    let review = sqlx::query("SELECT * FROM DailyReview WHERE dayId = ?1 LIMIT 1")
        .bind(&day_id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    let emotion = sqlx::query("SELECT * FROM DailyEmotion WHERE dayId = ?1 LIMIT 1")
        .bind(&day_id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    let trades = day_trades_json(pool, &day_id).await;
    let mut day = day_row_json(&row);
    if let Some(map) = day.as_object_mut() {
        map.insert(
            "review".into(),
            review.as_ref().map(review_row_json).unwrap_or(Value::Null),
        );
        map.insert(
            "emotion".into(),
            emotion.as_ref().map(emotion_row_json).unwrap_or(Value::Null),
        );
        map.insert("trades".into(), json!(trades));
    }
    Json(json!({"day": day})).into_response()
}

async fn save_day(
    State(state): State<JournalTradesState>,
    Path(date): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body = parse_body(&body);
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to save day"),
    };
    let date_key = date.chars().take(10).collect::<String>();
    let day_ms = parse_ms(&format!("{date_key}T00:00:00Z")).unwrap_or_else(now_ms);
    let day_id = match upsert_day(pool, &profile_id, day_ms).await {
        Ok(id) => id,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to save day"),
    };
    let now = iso_now();

    let get_str = |key: &str| body.get(key).and_then(Value::as_str).map(str::to_string);
    let markets_watching: Option<String> = match body.get("marketsWatching") {
        Some(Value::Array(items)) => Some(Value::Array(items.clone()).to_string()),
        _ => None,
    };
    let review_vals = [
        get_str("marketBias"),
        get_str("tradingPlan"),
        markets_watching,
        get_str("keyLevels"),
        get_str("wentWell"),
        get_str("wentWrong"),
        get_str("followedStrategy"),
        get_str("biggestMistake"),
        get_str("lesson"),
        get_str("tomorrow"),
    ];
    let existing_review = sqlx::query("SELECT id FROM DailyReview WHERE dayId = ?1 LIMIT 1")
        .bind(&day_id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .map(|r| r.get::<String, _>("id"));
    let review_result = if let Some(review_id) = existing_review {
        sqlx::query(
            r#"UPDATE DailyReview SET marketBias=?2, tradingPlan=?3, marketsWatching=?4,
                 keyLevels=?5, wentWell=?6, wentWrong=?7, followedStrategy=?8,
                 biggestMistake=?9, lesson=?10, tomorrow=?11, updatedAt=?12 WHERE id=?1"#,
        )
        .bind(&review_id)
        .bind(&review_vals[0])
        .bind(&review_vals[1])
        .bind(&review_vals[2])
        .bind(&review_vals[3])
        .bind(&review_vals[4])
        .bind(&review_vals[5])
        .bind(&review_vals[6])
        .bind(&review_vals[7])
        .bind(&review_vals[8])
        .bind(&review_vals[9])
        .bind(&now)
        .execute(pool)
        .await
        .map(|_| review_id)
    } else {
        let review_id = new_id("rev");
        sqlx::query(
            r#"INSERT INTO DailyReview
                 (id, dayId, marketBias, tradingPlan, marketsWatching, keyLevels, wentWell,
                  wentWrong, followedStrategy, biggestMistake, lesson, tomorrow, createdAt, updatedAt)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)"#,
        )
        .bind(&review_id)
        .bind(&day_id)
        .bind(&review_vals[0])
        .bind(&review_vals[1])
        .bind(&review_vals[2])
        .bind(&review_vals[3])
        .bind(&review_vals[4])
        .bind(&review_vals[5])
        .bind(&review_vals[6])
        .bind(&review_vals[7])
        .bind(&review_vals[8])
        .bind(&review_vals[9])
        .bind(&now)
        .execute(pool)
        .await
        .map(|_| review_id)
    };

    let state_val = get_str("state");
    let confidence = body.get("confidence").and_then(Value::as_f64).filter(|n| n.is_finite()).map(|n| n.round() as i64);
    let discipline = body.get("discipline").and_then(Value::as_f64).filter(|n| n.is_finite()).map(|n| n.round() as i64);
    let notes = get_str("notes");
    let existing_emotion = sqlx::query("SELECT id FROM DailyEmotion WHERE dayId = ?1 LIMIT 1")
        .bind(&day_id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .map(|r| r.get::<String, _>("id"));
    let emotion_result = if let Some(emotion_id) = existing_emotion {
        sqlx::query(
            "UPDATE DailyEmotion SET state=?2, confidence=?3, discipline=?4, notes=?5, updatedAt=?6 WHERE id=?1",
        )
        .bind(&emotion_id)
        .bind(&state_val)
        .bind(confidence)
        .bind(discipline)
        .bind(&notes)
        .bind(&now)
        .execute(pool)
        .await
        .map(|_| emotion_id)
    } else {
        let emotion_id = new_id("emo");
        sqlx::query(
            "INSERT INTO DailyEmotion (id, dayId, state, confidence, discipline, notes, createdAt, updatedAt) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        )
        .bind(&emotion_id)
        .bind(&day_id)
        .bind(&state_val)
        .bind(confidence)
        .bind(discipline)
        .bind(&notes)
        .bind(&now)
        .execute(pool)
        .await
        .map(|_| emotion_id)
    };

    let review_json = match review_result {
        Ok(id) => sqlx::query("SELECT * FROM DailyReview WHERE id = ?1 LIMIT 1")
            .bind(&id)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten()
            .map(|r| review_row_json(&r))
            .unwrap_or(Value::Null),
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to save day"),
    };
    let emotion_json = match emotion_result {
        Ok(id) => sqlx::query("SELECT * FROM DailyEmotion WHERE id = ?1 LIMIT 1")
            .bind(&id)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten()
            .map(|r| emotion_row_json(&r))
            .unwrap_or(Value::Null),
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to save day"),
    };
    Json(json!({"success": true, "review": review_json, "emotion": emotion_json})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-journal-trades-test-{}-{}.db",
            std::process::id(),
            now_ms()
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
            r#"CREATE TABLE Setup (id TEXT PRIMARY KEY, profileId TEXT NOT NULL,
                name TEXT NOT NULL, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE Tag (id TEXT PRIMARY KEY, profileId TEXT NOT NULL,
                name TEXT NOT NULL, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE JournalDay (id TEXT PRIMARY KEY, profileId TEXT NOT NULL,
                date DATETIME NOT NULL, createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE DailyReview (id TEXT PRIMARY KEY, dayId TEXT NOT NULL,
                marketBias TEXT, tradingPlan TEXT, marketsWatching TEXT, keyLevels TEXT,
                wentWell TEXT, wentWrong TEXT, followedStrategy TEXT, biggestMistake TEXT,
                lesson TEXT, tomorrow TEXT, createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE DailyEmotion (id TEXT PRIMARY KEY, dayId TEXT NOT NULL,
                state TEXT, confidence INTEGER, discipline INTEGER, notes TEXT,
                createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE Trade (id TEXT PRIMARY KEY, profileId TEXT NOT NULL, dayId TEXT,
                accountId TEXT, strategyId TEXT, setupId TEXT, symbol TEXT NOT NULL,
                direction TEXT NOT NULL, entry REAL NOT NULL, exit REAL, stopLoss REAL,
                takeProfit REAL, quantity REAL NOT NULL, entryTime DATETIME NOT NULL,
                exitTime DATETIME, timeframe TEXT, session TEXT, marketRegime TEXT, trend TEXT,
                confluences INTEGER, emotion TEXT, confidence INTEGER, mistakes TEXT, notes TEXT,
                grade TEXT, checklist TEXT, status TEXT NOT NULL DEFAULT 'closed',
                source TEXT NOT NULL DEFAULT 'manual', externalId TEXT, brokerConnectionId TEXT,
                brokerPositionTicket INTEGER, magic INTEGER, pnlBasis TEXT NOT NULL DEFAULT 'computed',
                ignoredAt DATETIME, grossPnl REAL, commission REAL NOT NULL DEFAULT 0,
                fee REAL NOT NULL DEFAULT 0, pnl REAL NOT NULL DEFAULT 0, pnlPct REAL NOT NULL DEFAULT 0,
                rMultiple REAL NOT NULL DEFAULT 0, riskAmount REAL, rewardAmount REAL,
                actualRR REAL, durationSec INTEGER, mfe REAL, mae REAL,
                createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE TradeTag (tradeId TEXT NOT NULL, tagId TEXT NOT NULL)"#,
            r#"CREATE TABLE TradeExecution (id TEXT PRIMARY KEY, tradeId TEXT NOT NULL,
                kind TEXT NOT NULL, detail TEXT, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE TradeScreenshot (id TEXT PRIMARY KEY, tradeId TEXT NOT NULL,
                url TEXT NOT NULL, phase TEXT, caption TEXT, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE TradeAnnotation (id TEXT PRIMARY KEY, tradeId TEXT NOT NULL,
                kind TEXT NOT NULL, label TEXT, x REAL, y REAL, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE TradeFill (id TEXT PRIMARY KEY, tradeId TEXT NOT NULL,
                dealTicket INTEGER NOT NULL, orderTicket INTEGER, positionTicket INTEGER,
                side TEXT NOT NULL, entry TEXT NOT NULL, volume REAL NOT NULL, price REAL NOT NULL,
                commission REAL NOT NULL DEFAULT 0, swap REAL NOT NULL DEFAULT 0,
                profit REAL NOT NULL DEFAULT 0, magic INTEGER NOT NULL DEFAULT 0,
                comment TEXT, dealtAt DATETIME NOT NULL, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE MarketContext (id TEXT PRIMARY KEY, tradeId TEXT NOT NULL,
                trend TEXT, vwap TEXT, ema50AboveEma200 INTEGER, adx REAL, atr REAL, regime TEXT,
                volatility TEXT, session TEXT, raw TEXT, createdAt DATETIME NOT NULL)"#,
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    #[tokio::test]
    async fn trades_crud_math_and_day_round_trip() {
        let (db, path) = temp_db().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_journal_trades_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let created: Value = client
            .post(format!("{base}/api/journal/trades"))
            .json(&json!({
                "symbol": "aapl",
                "direction": "LONG",
                "entry": 100.0,
                "exit": 105.0,
                "stopLoss": 98.0,
                "quantity": 2.0,
                "entryTime": "2026-01-02T10:00:00.000Z",
                "exitTime": "2026-01-02T12:30:00.000Z",
                "session": "New York",
                "tagNames": ["news", "breakout"]
            }))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(created["success"], true);
        let trade = &created["trade"];
        let id = trade["id"].as_str().unwrap().to_string();
        assert_eq!(trade["symbol"], "AAPL");
        assert_eq!(trade["status"], "closed");
        assert_eq!(trade["pnl"], 10.0);
        assert_eq!(trade["rMultiple"], 2.5);
        assert_eq!(trade["durationSec"], 9000);
        assert_eq!(trade["tags"], json!(["breakout", "news"]));

        let list: Value = client
            .get(format!("{base}/api/journal/trades?status=closed&symbol=AAPL&limit=1"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(list["count"], 1);
        assert_eq!(list["total"], 1);

        let patched: Value = client
            .patch(format!("{base}/api/journal/trades/{id}"))
            .json(&json!({"exit": 104.0, "stopLoss": 99.0, "eventKind": "stop_modified", "tagNames": ["news"]}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(patched["trade"]["pnl"], 8.0);
        assert_eq!(patched["trade"]["rMultiple"], 4.0);
        assert_eq!(patched["trade"]["tags"], json!(["news"]));

        let day: Value = client
            .get(format!("{base}/api/journal/days/2026-01-02"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(day["day"]["trades"].as_array().unwrap().len(), 1);

        let saved: Value = client
            .post(format!("{base}/api/journal/days/2026-01-02"))
            .json(&json!({
                "marketBias": "Bullish",
                "marketsWatching": ["AAPL"],
                "state": "Calm",
                "confidence": 4
            }))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(saved["review"]["marketBias"], "Bullish");
        assert_eq!(saved["review"]["marketsWatching"], "[\"AAPL\"]");
        assert_eq!(saved["emotion"]["state"], "Calm");

        let deleted: Value = client
            .delete(format!("{base}/api/journal/trades/{id}"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(deleted["success"], true);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
