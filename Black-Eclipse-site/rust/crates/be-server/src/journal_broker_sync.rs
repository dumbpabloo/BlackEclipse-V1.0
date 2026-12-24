//! Native `POST /api/journal/broker/sync`.
//!
//! Mirrors the sync half of `src/lib/journal/broker/sync.ts` and
//! `src/app/api/journal/broker/sync/route.ts`: refresh the Python harness
//! broker mirror, project deals/positions, and idempotently upsert journal
//! trades/fills/executions/tags while preserving user-owned fields and
//! tombstones (`ignoredAt`).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::RETRY_AFTER;
use axum::http::header::HeaderValue;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, Sqlite, SqlitePool};

use crate::guard;
use crate::journal_broker_preview::{
    check_rate, client_key, is_valid_connection_id, load_context,
    project_broker_trades, read_broker_mirror, sanitize_projection, sync_broker_mirror,
    Context, ProjectOptions, ProjectedTrade, SourceError,
};
use crate::journal_trades::{ensure_tag, guest_profile, iso_from_ms, new_id, now_ms, parse_ms};

#[derive(Clone)]
struct BrokerSyncState {
    db: JddsDb,
    python_base: String,
}

pub fn build_broker_sync_router(db: JddsDb, python_base: impl Into<String>) -> Router {
    Router::new()
        .route("/api/journal/broker/sync", post(sync_route))
        .with_state(BrokerSyncState {
            db,
            python_base: python_base.into(),
        })
}

/* ------------------------------------------------------------ math */

struct Derived {
    gross_pnl: f64,
    commission: f64,
    fee: f64,
    pnl: f64,
    pnl_pct: f64,
    r_multiple: f64,
    risk_amount: Option<f64>,
    reward_amount: Option<f64>,
    actual_rr: Option<f64>,
    duration_sec: Option<i64>,
}

fn monetary_distance(trade: &ProjectedTrade, distance: f64) -> Option<f64> {
    let multiplier = trade.contract_multiplier?;
    if !(multiplier > 0.0) || !trade.contract_multiplier.map(|m| m > 0.0).unwrap_or(false) {
        return None;
    }
    if !(distance > 0.0) || !trade.quantity.is_finite() || !(trade.quantity > 0.0) {
        return None;
    }
    if let Some(tick) = trade.tick_size {
        if distance <= tick * 1.5 + 1e-12 {
            return None;
        }
    }
    let amount = distance * trade.quantity * multiplier;
    if amount.is_finite() && amount > 0.0 {
        Some(amount)
    } else {
        None
    }
}

fn monetary_risk(trade: &ProjectedTrade) -> Option<f64> {
    let stop = trade.stop_loss?;
    let sign = if trade.direction == "LONG" { 1.0 } else { -1.0 };
    monetary_distance(trade, (trade.entry - stop) * sign)
}

fn monetary_reward(trade: &ProjectedTrade) -> Option<f64> {
    let tp = trade.take_profit?;
    let sign = if trade.direction == "LONG" { 1.0 } else { -1.0 };
    monetary_distance(trade, (tp - trade.entry) * sign)
}

fn derive(trade: &ProjectedTrade) -> Derived {
    let sign = if trade.direction == "LONG" { 1.0 } else { -1.0 };
    let risk_per_unit = trade.stop_loss.map(|s| (trade.entry - s) * sign);
    let reward_per_unit = trade.take_profit.map(|t| (t - trade.entry) * sign);
    let risk_amount = monetary_risk(trade);
    let reward_amount = monetary_reward(trade);
    let is_open = trade.status == "open";
    let entry_ms = parse_ms(&trade.entry_time);
    let exit_ms = trade.exit_time.as_deref().and_then(parse_ms);
    let duration_sec = if !is_open {
        match (entry_ms, exit_ms) {
            (Some(e), Some(x)) => Some((((x - e) as f64) / 1000.0).round().max(0.0) as i64),
            _ => None,
        }
    } else {
        None
    };
    let pnl_pct = if !is_open && trade.entry > 0.0 {
        trade
            .exit
            .map(|exit| ((exit - trade.entry) * sign) / trade.entry)
            .unwrap_or(0.0)
    } else {
        0.0
    };
    let r_multiple = match risk_amount {
        Some(r) if r != 0.0 => trade.net_pnl / r,
        _ => 0.0,
    };
    let actual_rr = match (risk_per_unit, reward_per_unit) {
        (Some(r), Some(w)) if r > 0.0 => Some(w / r),
        _ => None,
    };
    Derived {
        gross_pnl: trade.gross_pnl,
        commission: trade.commission,
        fee: trade.fee,
        pnl: trade.net_pnl,
        pnl_pct,
        r_multiple,
        risk_amount,
        reward_amount,
        actual_rr,
        duration_sec,
    }
}

fn day_date_ms(trade: &ProjectedTrade) -> i64 {
    let stamp = if trade.status == "open" {
        trade.entry_time.as_str()
    } else {
        trade
            .exit_time
            .as_deref()
            .unwrap_or(trade.entry_time.as_str())
    };
    let date = stamp.get(0..10).unwrap_or("1970-01-01");
    parse_ms(&format!("{date}T00:00:00.000Z")).unwrap_or(0)
}

fn same_number(a: Option<f64>, b: Option<f64>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => (x - y).abs() < 1e-9,
        _ => false,
    }
}

fn same_time(a: Option<&str>, b: Option<&str>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => match (parse_ms(x), parse_ms(y)) {
            (Some(xm), Some(ym)) => xm == ym,
            _ => false,
        },
        _ => false,
    }
}

fn js_number_json(v: f64) -> Value {
    if v.fract() == 0.0 && v.is_finite() && v.abs() < 9e15 {
        json!(v as i64)
    } else {
        serde_json::Number::from_f64(v)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

/* ------------------------------------------------------------ summaries */

fn empty_summary(
    connection_id: &str,
    link_id: Option<&str>,
    status: &str,
    error: Option<&str>,
) -> Value {
    let mut obj = Map::new();
    obj.insert("ok".into(), json!(false));
    obj.insert("connectionId".into(), json!(connection_id));
    obj.insert(
        "linkId".into(),
        link_id.map(|s| json!(s)).unwrap_or(Value::Null),
    );
    obj.insert("status".into(), json!(status));
    obj.insert("imported".into(), json!(0));
    obj.insert("updated".into(), json!(0));
    obj.insert("unchanged".into(), json!(0));
    obj.insert("ignored".into(), json!(0));
    obj.insert("openPositions".into(), json!(0));
    obj.insert("totalProjected".into(), json!(0));
    obj.insert("skippedDeals".into(), json!(0));
    obj.insert("warnings".into(), json!([]));
    obj.insert("backfillDays".into(), Value::Null);
    if let Some(err) = error {
        obj.insert("error".into(), json!(err));
    }
    Value::Object(obj)
}

fn history_window_days(ctx: &Context) -> Option<f64> {
    let backfill = ctx.backfill_days as f64;
    let Some(last) = ctx.last_synced_at.as_deref() else {
        return Some(backfill);
    };
    let Some(last_ms) = parse_ms(last) else {
        return Some(backfill);
    };
    let gap_days = (((now_ms() - last_ms) as f64) / 86_400_000.0).ceil();
    if gap_days <= 5.0 {
        return None;
    }
    Some(backfill.min((gap_days + 2.0).max(7.0)))
}

/* ------------------------------------------------------------ db helpers */

async fn upsert_day_safe(pool: &SqlitePool, profile_id: &str, date_ms: i64) -> Result<String, String> {
    let date_iso = iso_from_ms(date_ms);
    if let Some(id) = sqlx::query_scalar::<_, String>(
        "SELECT id FROM JournalDay WHERE profileId = ?1 AND date = ?2 LIMIT 1",
    )
    .bind(profile_id)
    .bind(&date_iso)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    {
        return Ok(id);
    }
    let date_part = &date_iso[..10.min(date_iso.len())];
    if let Some(id) = sqlx::query_scalar::<_, String>(
        "SELECT id FROM JournalDay WHERE profileId = ?1 AND substr(date,1,10) = ?2 LIMIT 1",
    )
    .bind(profile_id)
    .bind(date_part)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    {
        return Ok(id);
    }
    let id = new_id("day");
    let now = iso_from_ms(now_ms());
    let insert = sqlx::query(
        "INSERT INTO JournalDay (id, profileId, date, createdAt, updatedAt) VALUES (?1, ?2, ?3, ?4, ?4)",
    )
    .bind(&id)
    .bind(profile_id)
    .bind(&date_iso)
    .bind(&now)
    .execute(pool)
    .await;
    match insert {
        Ok(_) => Ok(id),
        Err(err) => {
            let existing = sqlx::query_scalar::<_, String>(
                "SELECT id FROM JournalDay WHERE profileId = ?1 AND substr(date,1,10) = ?2 LIMIT 1",
            )
            .bind(profile_id)
            .bind(date_part)
            .fetch_optional(pool)
            .await
            .map_err(|_| err.to_string())?;
            existing.ok_or_else(|| err.to_string())
        }
    }
}

async fn mark_link(
    pool: &SqlitePool,
    link_id: Option<&str>,
    status: &str,
    error: Option<&str>,
    last_deal_at: Option<i64>,
    synced: bool,
) {
    let Some(link_id) = link_id else {
        return;
    };
    let now = iso_from_ms(now_ms());
    let mut qb = sqlx::QueryBuilder::<Sqlite>::new(
        "UPDATE JournalBrokerLink SET lastSyncStatus = ",
    );
    qb.push_bind(status.to_string());
    qb.push(", lastError = ");
    qb.push_bind(error.map(str::to_string));
    if let Some(at) = last_deal_at {
        qb.push(", lastDealAt = ");
        qb.push_bind(at);
    }
    if synced {
        qb.push(", lastSyncedAt = ");
        qb.push_bind(now.clone());
    }
    qb.push(", updatedAt = ");
    qb.push_bind(now);
    qb.push(" WHERE id = ");
    qb.push_bind(link_id.to_string());
    let _ = qb.build().execute(pool).await;
}

async fn sync_fills(
    pool: &SqlitePool,
    trade_id: &str,
    fills: &[crate::journal_broker_preview::ProjectedFill],
) -> Result<(), String> {
    if fills.is_empty() {
        return Ok(());
    }
    let existing: HashSet<i64> = sqlx::query_scalar::<_, i64>(
        "SELECT dealTicket FROM TradeFill WHERE tradeId = ?1",
    )
    .bind(trade_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?
    .into_iter()
    .collect();
    let now = iso_from_ms(now_ms());
    for fill in fills {
        let ticket = fill.deal_ticket.round() as i64;
        if existing.contains(&ticket) {
            continue;
        }
        let res = sqlx::query(
            "INSERT OR IGNORE INTO TradeFill (id, tradeId, dealTicket, orderTicket, positionTicket, \
             side, entry, volume, price, commission, swap, profit, magic, comment, dealtAt, createdAt) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        )
        .bind(new_id("tf"))
        .bind(trade_id)
        .bind(ticket)
        .bind(fill.order_ticket.map(|v| v.round() as i64))
        .bind(Some(fill.position_ticket.round() as i64))
        .bind(&fill.side)
        .bind(&fill.entry)
        .bind(fill.volume)
        .bind(fill.price)
        .bind(fill.commission)
        .bind(fill.swap)
        .bind(fill.profit)
        .bind(fill.magic.round() as i64)
        .bind(&fill.comment)
        .bind(&fill.dealt_at)
        .bind(&now)
        .execute(pool)
        .await;
        if let Err(err) = res {
            if !err.to_string().to_lowercase().contains("unique") {
                return Err(err.to_string());
            }
        }
    }
    Ok(())
}

async fn add_tags(
    pool: &SqlitePool,
    profile_id: &str,
    trade_id: &str,
    tag_names: &[String],
) -> Result<(), String> {
    let mut seen: HashSet<&str> = HashSet::new();
    for name in tag_names {
        if name.is_empty() || !seen.insert(name.as_str()) {
            continue;
        }
        if let Ok(tag_id) = ensure_tag(pool, profile_id, name).await {
            let _ = sqlx::query("INSERT OR IGNORE INTO TradeTag (tradeId, tagId) VALUES (?1, ?2)")
                .bind(trade_id)
                .bind(&tag_id)
                .execute(pool)
                .await;
        }
    }
    Ok(())
}

async fn insert_execution(
    pool: &SqlitePool,
    trade_id: &str,
    kind: &str,
    detail: Value,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO TradeExecution (id, tradeId, kind, detail, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
    )
    .bind(new_id("ex"))
    .bind(trade_id)
    .bind(kind)
    .bind(detail.to_string())
    .bind(iso_from_ms(now_ms()))
    .execute(pool)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[derive(Clone)]
struct ExistingTrade {
    id: String,
    #[allow(dead_code)]
    external_id: String,
    account_id: Option<String>,
    day_id: Option<String>,
    strategy_id: Option<String>,
    setup_id: Option<String>,
    symbol: String,
    direction: String,
    entry: f64,
    exit: Option<f64>,
    stop_loss: Option<f64>,
    take_profit: Option<f64>,
    quantity: f64,
    entry_time: Option<String>,
    exit_time: Option<String>,
    status: String,
    magic: Option<f64>,
    pnl_basis: String,
    ignored_at: Option<String>,
    pnl: f64,
    pnl_pct: f64,
    commission: f64,
    fee: f64,
    gross_pnl: Option<f64>,
    r_multiple: f64,
    risk_amount: Option<f64>,
    reward_amount: Option<f64>,
    actual_rr: Option<f64>,
    duration_sec: Option<i64>,
    tags: Vec<String>,
    fills_count: i64,
}

async fn load_existing(pool: &SqlitePool, profile_id: &str, connection_id: &str) -> Result<HashMap<String, ExistingTrade>, String> {
    let rows = sqlx::query(
        "SELECT id, externalId, accountId, dayId, strategyId, setupId, symbol, direction, entry, exit, \
         stopLoss, takeProfit, quantity, entryTime, exitTime, status, magic, pnlBasis, ignoredAt, \
         pnl, pnlPct, commission, fee, grossPnl, rMultiple, riskAmount, rewardAmount, actualRR, durationSec \
         FROM Trade WHERE profileId = ?1 AND brokerConnectionId = ?2 AND externalId IS NOT NULL",
    )
    .bind(profile_id)
    .bind(connection_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let mut out = HashMap::new();
    for row in &rows {
        let id: String = row.try_get("id").unwrap_or_default();
        let external_id: String = row.try_get("externalId").unwrap_or_default();
        let tags: Vec<String> = sqlx::query_scalar::<_, String>(
            "SELECT t.name FROM TradeTag tt JOIN Tag t ON t.id = tt.tagId WHERE tt.tradeId = ?1",
        )
        .bind(&id)
        .fetch_all(pool)
        .await
        .unwrap_or_default();
        let fills_count: i64 = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM TradeFill WHERE tradeId = ?1")
            .bind(&id)
            .fetch_one(pool)
            .await
            .unwrap_or(0);
        let magic: Option<f64> = row
            .try_get::<Option<i64>, _>("magic")
            .ok()
            .flatten()
            .map(|v| v as f64)
            .or_else(|| row.try_get::<Option<f64>, _>("magic").ok().flatten());
        out.insert(
            external_id.clone(),
            ExistingTrade {
                id,
                external_id,
                account_id: row.try_get("accountId").ok().flatten(),
                day_id: row.try_get("dayId").ok().flatten(),
                strategy_id: row.try_get("strategyId").ok().flatten(),
                setup_id: row.try_get("setupId").ok().flatten(),
                symbol: row.try_get("symbol").unwrap_or_default(),
                direction: row.try_get("direction").unwrap_or_default(),
                entry: row.try_get("entry").unwrap_or(0.0),
                exit: row.try_get("exit").ok().flatten(),
                stop_loss: row.try_get("stopLoss").ok().flatten(),
                take_profit: row.try_get("takeProfit").ok().flatten(),
                quantity: row.try_get("quantity").unwrap_or(0.0),
                entry_time: row.try_get("entryTime").ok().flatten(),
                exit_time: row.try_get("exitTime").ok().flatten(),
                status: row.try_get("status").unwrap_or_else(|_| "closed".into()),
                magic,
                pnl_basis: row.try_get("pnlBasis").unwrap_or_else(|_| "computed".into()),
                ignored_at: row.try_get("ignoredAt").ok().flatten(),
                pnl: row.try_get("pnl").unwrap_or(0.0),
                pnl_pct: row.try_get("pnlPct").unwrap_or(0.0),
                commission: row.try_get("commission").unwrap_or(0.0),
                fee: row.try_get("fee").unwrap_or(0.0),
                gross_pnl: row.try_get("grossPnl").ok().flatten(),
                r_multiple: row.try_get("rMultiple").unwrap_or(0.0),
                risk_amount: row.try_get("riskAmount").ok().flatten(),
                reward_amount: row.try_get("rewardAmount").ok().flatten(),
                actual_rr: row.try_get("actualRR").ok().flatten(),
                duration_sec: row.try_get("durationSec").ok().flatten(),
                tags,
                fills_count,
            },
        );
    }
    Ok(out)
}

/* ------------------------------------------------------------ sync engine */

fn locks() -> &'static Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) async fn sync_journal_broker(
    pool: &SqlitePool,
    python_base: &str,
    profile_id: &str,
    connection_id: &str,
    full_backfill: bool,
) -> Result<Value, String> {
    let lock = {
        let mut map = locks().lock().unwrap_or_else(|e| e.into_inner());
        if map.len() >= 512 {
            map.clear();
        }
        map.entry(format!("{profile_id}:{connection_id}"))
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _guard = lock.lock().await;
    let ctx = load_context(pool, profile_id, connection_id).await?;
    let Some(link_id) = ctx.link_id.clone() else {
        return Ok(empty_summary(
            connection_id,
            None,
            "error",
            Some("No journal link for this broker connection"),
        ));
    };
    if !ctx.enabled {
        return Ok(empty_summary(
            connection_id,
            Some(&link_id),
            "error",
            Some("This journal link is disabled"),
        ));
    }
    let window_days = if full_backfill {
        Some(ctx.backfill_days as f64)
    } else {
        history_window_days(&ctx)
    };
    // Refresh the broker mirror through the harness.
    match sync_broker_mirror(python_base, connection_id, window_days).await {
        Ok(result) => {
            if result.get("ok").and_then(Value::as_bool) != Some(true) {
                let reason = match result.get("error") {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Object(obj)) => obj
                        .get("reason")
                        .and_then(Value::as_str)
                        .or_else(|| obj.get("message").and_then(Value::as_str))
                        .unwrap_or("broker sync failed")
                        .to_string(),
                    _ => "broker sync failed".to_string(),
                };
                mark_link(pool, Some(&link_id), "unavailable", Some(&reason), None, false).await;
                return Ok(empty_summary(
                    connection_id,
                    Some(&link_id),
                    "unavailable",
                    Some(&reason),
                ));
            }
        }
        Err(err) => {
            let status = match &err {
                SourceError::RequestFailed(_) => "error",
                _ => "unavailable",
            };
            let message = err.message().to_string();
            mark_link(pool, Some(&link_id), status, Some(&message), None, false).await;
            return Ok(empty_summary(
                connection_id,
                Some(&link_id),
                status,
                Some(&message),
            ));
        }
    }
    let mirror = match read_broker_mirror(python_base, connection_id).await {
        Ok(m) => m,
        Err(err) => {
            let status = match &err {
                SourceError::RequestFailed(_) => "error",
                _ => "unavailable",
            };
            let message = err.message().to_string();
            mark_link(pool, Some(&link_id), status, Some(&message), None, false).await;
            return Ok(empty_summary(
                connection_id,
                Some(&link_id),
                status,
                Some(&message),
            ));
        }
    };
    let result = project_broker_trades(
        &mirror.deals,
        &mirror.positions,
        ProjectOptions {
            connection_id,
            symbol_map: &ctx.symbol_map,
            rules: &ctx.rules,
        },
    );
    let projected: Vec<ProjectedTrade> = result
        .trades
        .into_iter()
        .map(|t| sanitize_projection(t, &ctx.valid_strategies, &ctx.valid_setups))
        .collect();
    let warnings = result.warnings;
    let skipped_deals = result.skipped_deals;
    let last_deal_at = mirror
        .deals
        .iter()
        .map(|d| d.dealt_at)
        .max()
        .filter(|v| *v > 0);

    let mut existing = load_existing(pool, profile_id, connection_id).await?;
    let mut imported = 0usize;
    let mut updated = 0usize;
    let mut unchanged = 0usize;
    let mut ignored = 0usize;
    let now = iso_from_ms(now_ms());

    for (i, trade) in projected.iter().enumerate() {
        if let Some(current) = existing.get(&trade.external_id) {
            if current.ignored_at.is_some() {
                ignored += 1;
                continue;
            }
        }
        let derived = derive(trade);
        let day_id = upsert_day_safe(pool, profile_id, day_date_ms(trade)).await?;
        let current_opt = existing.get(&trade.external_id).cloned();
        if let Some(current) = current_opt {
            let desired_strategy = current.strategy_id.clone().or_else(|| trade.strategy_id.clone());
            let desired_setup = current.setup_id.clone().or_else(|| trade.setup_id.clone());
            let desired_account = ctx.account_id.clone().or_else(|| current.account_id.clone());
            let desired_stop = trade.stop_loss.or(current.stop_loss);
            let desired_tp = trade.take_profit.or(current.take_profit);
            let mut adjusted = trade.clone();
            adjusted.stop_loss = desired_stop;
            adjusted.take_profit = desired_tp;
            let update_derived = derive(&adjusted);
            let current_tags: HashSet<&str> = current.tags.iter().map(String::as_str).collect();
            let mut missing_tags: Vec<String> = Vec::new();
            for name in &trade.tag_names {
                if !name.is_empty() && !current_tags.contains(name.as_str()) && !missing_tags.contains(name) {
                    missing_tags.push(name.clone());
                }
            }
            let symbol_upper = trade.symbol.to_uppercase();
            let changed = current.symbol != symbol_upper
                || current.direction != trade.direction
                || !same_number(Some(current.entry), Some(trade.entry))
                || !same_number(current.exit, trade.exit)
                || !same_number(current.stop_loss, desired_stop)
                || !same_number(current.take_profit, desired_tp)
                || !same_number(Some(current.quantity), Some(trade.quantity))
                || !same_time(current.entry_time.as_deref(), Some(trade.entry_time.as_str()))
                || !same_time(current.exit_time.as_deref(), trade.exit_time.as_deref())
                || current.status != trade.status
                || !same_number(current.magic, Some(trade.magic))
                || !same_number(Some(current.pnl), Some(update_derived.pnl))
                || !same_number(Some(current.pnl_pct), Some(update_derived.pnl_pct))
                || !same_number(Some(current.commission), Some(update_derived.commission))
                || !same_number(Some(current.fee), Some(update_derived.fee))
                || !same_number(current.gross_pnl, Some(update_derived.gross_pnl))
                || !same_number(Some(current.r_multiple), Some(update_derived.r_multiple))
                || !same_number(current.risk_amount, update_derived.risk_amount)
                || !same_number(current.reward_amount, update_derived.reward_amount)
                || !same_number(current.actual_rr, update_derived.actual_rr)
                || current.duration_sec != update_derived.duration_sec
                || current.day_id.as_deref() != Some(day_id.as_str())
                || current.account_id != desired_account
                || current.strategy_id != desired_strategy
                || current.setup_id != desired_setup
                || current.pnl_basis != trade.pnl_basis;
            if !changed && missing_tags.is_empty() {
                if current.fills_count < trade.fills.len() as i64 {
                    sync_fills(pool, &current.id, &trade.fills).await?;
                }
                unchanged += 1;
                continue;
            }
            sqlx::query(
                "UPDATE Trade SET accountId = ?1, dayId = ?2, strategyId = ?3, setupId = ?4, \
                 symbol = ?5, direction = ?6, entry = ?7, exit = ?8, stopLoss = ?9, takeProfit = ?10, \
                 quantity = ?11, entryTime = ?12, exitTime = ?13, status = ?14, magic = ?15, \
                 pnlBasis = ?16, grossPnl = ?17, commission = ?18, fee = ?19, pnl = ?20, pnlPct = ?21, \
                 rMultiple = ?22, riskAmount = ?23, rewardAmount = ?24, actualRR = ?25, durationSec = ?26, \
                 updatedAt = ?27 WHERE id = ?28",
            )
            .bind(&desired_account)
            .bind(&day_id)
            .bind(&desired_strategy)
            .bind(&desired_setup)
            .bind(&symbol_upper)
            .bind(&trade.direction)
            .bind(trade.entry)
            .bind(trade.exit)
            .bind(desired_stop)
            .bind(desired_tp)
            .bind(trade.quantity)
            .bind(&trade.entry_time)
            .bind(&trade.exit_time)
            .bind(&trade.status)
            .bind(if trade.magic.is_finite() { Some(trade.magic.round() as i64) } else { None })
            .bind(&trade.pnl_basis)
            .bind(update_derived.gross_pnl)
            .bind(update_derived.commission)
            .bind(update_derived.fee)
            .bind(update_derived.pnl)
            .bind(update_derived.pnl_pct)
            .bind(update_derived.r_multiple)
            .bind(update_derived.risk_amount)
            .bind(update_derived.reward_amount)
            .bind(update_derived.actual_rr)
            .bind(update_derived.duration_sec)
            .bind(&now)
            .bind(&current.id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
            if changed {
                let detail = json!({
                    "externalId": trade.external_id,
                    "previous": {
                        "entry": current.entry,
                        "exit": current.exit,
                        "quantity": current.quantity,
                        "status": current.status,
                        "pnl": current.pnl,
                    },
                    "next": {
                        "entry": trade.entry,
                        "exit": trade.exit,
                        "quantity": trade.quantity,
                        "status": trade.status,
                        "pnl": update_derived.pnl,
                    },
                });
                insert_execution(pool, &current.id, "broker_reconciled", detail).await?;
            }
            if !missing_tags.is_empty() {
                add_tags(pool, profile_id, &current.id, &missing_tags).await?;
            }
            sync_fills(pool, &current.id, &trade.fills).await?;
            updated += 1;
            if i > 0 && i % 25 == 0 {
                tokio::task::yield_now().await;
            }
            continue;
        }

        // New trade insert.
        let id = new_id("tr");
        let symbol_upper = trade.symbol.to_uppercase();
        let insert = sqlx::query(
            "INSERT INTO Trade (id, profileId, accountId, dayId, strategyId, setupId, symbol, direction, \
             entry, exit, stopLoss, takeProfit, quantity, entryTime, exitTime, status, source, externalId, \
             brokerConnectionId, brokerPositionTicket, magic, pnlBasis, grossPnl, commission, fee, pnl, \
             pnlPct, rMultiple, riskAmount, rewardAmount, actualRR, durationSec, createdAt, updatedAt) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 'broker', ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?32)",
        )
        .bind(&id)
        .bind(profile_id)
        .bind(&ctx.account_id)
        .bind(&day_id)
        .bind(&trade.strategy_id)
        .bind(&trade.setup_id)
        .bind(&symbol_upper)
        .bind(&trade.direction)
        .bind(trade.entry)
        .bind(trade.exit)
        .bind(trade.stop_loss)
        .bind(trade.take_profit)
        .bind(trade.quantity)
        .bind(&trade.entry_time)
        .bind(&trade.exit_time)
        .bind(&trade.status)
        .bind(&trade.external_id)
        .bind(connection_id)
        .bind(trade.broker_position_ticket.round() as i64)
        .bind(if trade.magic.is_finite() { Some(trade.magic.round() as i64) } else { None })
        .bind(&trade.pnl_basis)
        .bind(derived.gross_pnl)
        .bind(derived.commission)
        .bind(derived.fee)
        .bind(derived.pnl)
        .bind(derived.pnl_pct)
        .bind(derived.r_multiple)
        .bind(derived.risk_amount)
        .bind(derived.reward_amount)
        .bind(derived.actual_rr)
        .bind(derived.duration_sec)
        .bind(&now)
        .execute(pool)
        .await;
        if let Err(err) = insert {
            let msg = err.to_string();
            if msg.to_lowercase().contains("unique") {
                if let Some(raced_id) = sqlx::query_scalar::<_, String>(
                    "SELECT id FROM Trade WHERE profileId = ?1 AND externalId = ?2 LIMIT 1",
                )
                .bind(profile_id)
                .bind(&trade.external_id)
                .fetch_optional(pool)
                .await
                .ok()
                .flatten()
                {
                    sync_fills(pool, &raced_id, &trade.fills).await?;
                    continue;
                }
            }
            return Err(msg);
        }
        let detail = json!({
            "source": "broker",
            "externalId": trade.external_id,
            "fillCount": trade.fill_count,
        });
        insert_execution(pool, &id, "created", detail).await?;
        add_tags(pool, profile_id, &id, &trade.tag_names).await?;
        sync_fills(pool, &id, &trade.fills).await?;
        imported += 1;
        // Keep the local map coherent if the same external id appears twice.
        existing.insert(
            trade.external_id.clone(),
            ExistingTrade {
                id,
                external_id: trade.external_id.clone(),
                account_id: ctx.account_id.clone(),
                day_id: Some(day_id),
                strategy_id: trade.strategy_id.clone(),
                setup_id: trade.setup_id.clone(),
                symbol: symbol_upper,
                direction: trade.direction.clone(),
                entry: trade.entry,
                exit: trade.exit,
                stop_loss: trade.stop_loss,
                take_profit: trade.take_profit,
                quantity: trade.quantity,
                entry_time: Some(trade.entry_time.clone()),
                exit_time: trade.exit_time.clone(),
                status: trade.status.clone(),
                magic: Some(trade.magic),
                pnl_basis: trade.pnl_basis.clone(),
                ignored_at: None,
                pnl: derived.pnl,
                pnl_pct: derived.pnl_pct,
                commission: derived.commission,
                fee: derived.fee,
                gross_pnl: Some(derived.gross_pnl),
                r_multiple: derived.r_multiple,
                risk_amount: derived.risk_amount,
                reward_amount: derived.reward_amount,
                actual_rr: derived.actual_rr,
                duration_sec: derived.duration_sec,
                tags: trade.tag_names.clone(),
                fills_count: trade.fills.len() as i64,
            },
        );
    }

    let warning_text = if warnings.is_empty() {
        None
    } else {
        Some(warnings.iter().take(3).cloned().collect::<Vec<_>>().join("; "))
    };
    mark_link(
        pool,
        Some(&link_id),
        "ok",
        warning_text.as_deref(),
        last_deal_at,
        true,
    )
    .await;
    let synced_at = iso_from_ms(now_ms());
    let mut obj = Map::new();
    obj.insert("ok".into(), json!(true));
    obj.insert("connectionId".into(), json!(connection_id));
    obj.insert("linkId".into(), json!(link_id));
    obj.insert("status".into(), json!("ok"));
    obj.insert("imported".into(), json!(imported));
    obj.insert("updated".into(), json!(updated));
    obj.insert("unchanged".into(), json!(unchanged));
    obj.insert("ignored".into(), json!(ignored));
    obj.insert(
        "openPositions".into(),
        json!(projected.iter().filter(|t| t.status == "open").count()),
    );
    obj.insert("totalProjected".into(), json!(projected.len()));
    obj.insert("skippedDeals".into(), json!(skipped_deals));
    obj.insert("warnings".into(), json!(warnings));
    obj.insert(
        "backfillDays".into(),
        window_days.map(js_number_json).unwrap_or(Value::Null),
    );
    obj.insert("lastSyncedAt".into(), json!(synced_at));
    Ok(Value::Object(obj))
}

/* ------------------------------------------------------------ route */

async fn sync_route(
    State(state): State<BrokerSyncState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let rate_key = format!("journal-broker-sync:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 6, Duration::from_secs(60)) {
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Too many requests - slow down" })),
        )
            .into_response();
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(RETRY_AFTER, value);
        }
        return resp;
    }
    let body: Map<String, Value> = match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(map)) => map,
        Ok(Value::Null) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Broker sync failed" })),
            )
                .into_response()
        }
        Ok(_) => Map::new(),
        Err(_) => Map::new(),
    };
    let connection_id = body
        .get("connectionId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if !is_valid_connection_id(&connection_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "A valid connectionId is required" })),
        )
            .into_response();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Broker sync failed" })),
            )
                .into_response()
        }
    };
    let full_backfill = matches!(body.get("fullBackfill"), Some(Value::Bool(true)));
    match sync_journal_broker(
        pool,
        &state.python_base,
        &profile_id,
        &connection_id,
        full_backfill,
    )
    .await
    {
        Ok(summary) => Json(summary).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Broker sync failed" })),
        )
            .into_response(),
    }
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-broker-sync-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE JournalProfile (id TEXT PRIMARY KEY, userId TEXT, name TEXT, currency TEXT, riskPerTrade REAL, accountSize REAL, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE JournalBrokerLink (id TEXT PRIMARY KEY, profileId TEXT, connectionId TEXT, accountId TEXT, enabled INTEGER DEFAULT 1, autoSync INTEGER DEFAULT 0, backfillDays INTEGER DEFAULT 90, lastDealAt INTEGER, lastSyncedAt TEXT, lastSyncStatus TEXT DEFAULT 'idle', lastError TEXT, symbolMap TEXT, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE BrokerAttributionRule (id TEXT PRIMARY KEY, profileId TEXT, connectionId TEXT, magic INTEGER, commentMatch TEXT, symbolMatch TEXT, strategyId TEXT, setupId TEXT, tagNames TEXT, priority INTEGER DEFAULT 0, createdAt TEXT)",
            "CREATE TABLE Strategy (id TEXT PRIMARY KEY, profileId TEXT)",
            "CREATE TABLE Setup (id TEXT PRIMARY KEY, profileId TEXT)",
            "CREATE TABLE Tag (id TEXT PRIMARY KEY, profileId TEXT, name TEXT, createdAt TEXT, UNIQUE(profileId, name))",
            "CREATE TABLE TradeTag (tradeId TEXT, tagId TEXT, PRIMARY KEY(tradeId, tagId))",
            "CREATE TABLE JournalDay (id TEXT PRIMARY KEY, profileId TEXT, date TEXT, createdAt TEXT, updatedAt TEXT, UNIQUE(profileId, date))",
            "CREATE TABLE Trade (id TEXT PRIMARY KEY, profileId TEXT, accountId TEXT, dayId TEXT, strategyId TEXT, setupId TEXT, symbol TEXT, direction TEXT, entry REAL, exit REAL, stopLoss REAL, takeProfit REAL, quantity REAL, entryTime TEXT, exitTime TEXT, status TEXT, source TEXT, externalId TEXT, brokerConnectionId TEXT, brokerPositionTicket INTEGER, magic INTEGER, pnlBasis TEXT, ignoredAt TEXT, grossPnl REAL, commission REAL DEFAULT 0, fee REAL DEFAULT 0, pnl REAL, pnlPct REAL, rMultiple REAL, riskAmount REAL, rewardAmount REAL, actualRR REAL, durationSec INTEGER, notes TEXT, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE TradeFill (id TEXT PRIMARY KEY, tradeId TEXT, dealTicket INTEGER, orderTicket INTEGER, positionTicket INTEGER, side TEXT, entry TEXT, volume REAL, price REAL, commission REAL DEFAULT 0, swap REAL DEFAULT 0, profit REAL DEFAULT 0, magic INTEGER DEFAULT 0, comment TEXT, dealtAt TEXT, createdAt TEXT, UNIQUE(tradeId, dealTicket))",
            "CREATE TABLE TradeExecution (id TEXT PRIMARY KEY, tradeId TEXT, kind TEXT, detail TEXT, createdAt TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    async fn start_mock_runtime() -> String {
        use axum::routing::{get as axum_get, post as axum_post};
        let app = Router::new()
            .route(
                "/trading/connections/conn1/sync",
                axum_post(|| async { Json(json!({"ok": true})) }),
            )
            .route(
                "/trading/connections/conn1/reconciliation",
                axum_get(|| async {
                    Json(json!({
                        "available": true,
                        "state": {"status": "ok", "error": null},
                        "positions": []
                    }))
                }),
            )
            .route(
                "/trading/connections/conn1/fills",
                axum_get(|| async {
                    Json(json!({
                        "fills": [
                            {"id": 1, "dealTicket": 101, "orderTicket": 11, "positionTicket": 100, "symbol": "AAPL", "side": "buy", "entry": "in", "volume": 2, "price": 100, "commission": -1, "swap": 0, "profit": 0, "magic": 7, "comment": "breakout", "dealtAt": 1000},
                            {"id": 2, "dealTicket": 102, "orderTicket": 12, "positionTicket": 100, "symbol": "AAPL", "side": "sell", "entry": "out", "volume": 2, "price": 110, "commission": -1, "swap": 0, "profit": 20, "magic": 7, "comment": "breakout", "dealtAt": 2000}
                        ]
                    }))
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn sync_imports_updates_idempotently_and_preserves_user_fields() {
        let (db, path) = setup_db().await;
        let pool = db.pool();
        let profile_id = guest_profile(pool).await.unwrap();
        sqlx::query("INSERT INTO Strategy (id, profileId) VALUES ('s1', ?1)")
            .bind(&profile_id)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO BrokerAttributionRule (id, profileId, magic, strategyId, tagNames, priority, createdAt) VALUES ('r1', ?1, 7, 's1', '[\"breakout\"]', 5, '2026-01-01T00:00:00Z')")
            .bind(&profile_id)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO JournalBrokerLink (id, profileId, connectionId, accountId, enabled, backfillDays, symbolMap, createdAt, updatedAt) VALUES ('l1', ?1, 'conn1', 'acct1', 1, 90, '{}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')")
            .bind(&profile_id)
            .execute(pool)
            .await
            .unwrap();
        let base = start_mock_runtime().await;
        let state = BrokerSyncState {
            db: db.clone(),
            python_base: base,
        };
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3100"));

        let resp = sync_route(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"connectionId": "conn1"}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["ok"], true);
        assert_eq!(body["status"], "ok");
        assert_eq!(body["linkId"], "l1");
        assert_eq!(body["imported"], 1);
        assert_eq!(body["updated"], 0);
        assert_eq!(body["unchanged"], 0);
        assert_eq!(body["ignored"], 0);
        assert_eq!(body["totalProjected"], 1);
        assert_eq!(body["backfillDays"], 90);
        assert!(body["lastSyncedAt"].is_string());

        let trade = sqlx::query("SELECT * FROM Trade WHERE externalId = 'broker:conn1:100'")
            .fetch_one(pool)
            .await
            .unwrap();
        let trade_id: String = trade.try_get("id").unwrap();
        assert_eq!(trade.try_get::<String, _>("symbol").unwrap(), "AAPL");
        assert_eq!(trade.try_get::<String, _>("source").unwrap(), "broker");
        assert_eq!(trade.try_get::<String, _>("status").unwrap(), "closed");
        assert_eq!(trade.try_get::<String, _>("strategyId").unwrap(), "s1");
        assert_eq!(trade.try_get::<f64, _>("entry").unwrap(), 100.0);
        assert_eq!(trade.try_get::<f64, _>("exit").unwrap(), 110.0);
        assert_eq!(trade.try_get::<f64, _>("netPnl").ok(), None);
        assert!((trade.try_get::<f64, _>("pnl").unwrap() - 18.0).abs() < 1e-9);
        // day created from exitTime 1970-01-01.
        assert!(trade.try_get::<Option<String>, _>("dayId").unwrap().is_some());
        let fills: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM TradeFill WHERE tradeId = ?1")
            .bind(&trade_id)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(fills, 2);
        let tags: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM TradeTag WHERE tradeId = ?1")
            .bind(&trade_id)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(tags, 1);
        let execs: Vec<String> = sqlx::query_scalar("SELECT kind FROM TradeExecution WHERE tradeId = ?1")
            .bind(&trade_id)
            .fetch_all(pool)
            .await
            .unwrap();
        assert_eq!(execs, vec!["created"]);

        // User edits notes and strategy attribution; second sync is unchanged
        // and preserves those user-owned fields.
        sqlx::query("UPDATE Trade SET notes = 'my note', strategyId = NULL WHERE id = ?1")
            .bind(&trade_id)
            .execute(pool)
            .await
            .unwrap();
        let resp = sync_route(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"connectionId": "conn1", "fullBackfill": true}).to_string()),
        )
        .await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        // strategyId was user-cleared -> rule would re-apply? desiredStrategyId
        // is current.strategyId ?? trade.strategyId, so NULL gets rule strategy.
        // The broker-owned facts remain unchanged; notes stay.
        assert_eq!(body["imported"], 0);
        assert_eq!(body["unchanged"], 0);
        assert_eq!(body["updated"], 1);
        let notes: Option<String> = sqlx::query_scalar("SELECT notes FROM Trade WHERE id = ?1")
            .bind(&trade_id)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(notes.as_deref(), Some("my note"));
        let strategy: Option<String> = sqlx::query_scalar("SELECT strategyId FROM Trade WHERE id = ?1")
            .bind(&trade_id)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(strategy.as_deref(), Some("s1"));
        let exec_kinds: Vec<String> = sqlx::query_scalar("SELECT kind FROM TradeExecution WHERE tradeId = ?1 ORDER BY createdAt ASC")
            .bind(&trade_id)
            .fetch_all(pool)
            .await
            .unwrap();
        assert!(exec_kinds.contains(&"broker_reconciled".to_string()));

        // Third sync is genuinely unchanged.
        let resp = sync_route(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"connectionId": "conn1"}).to_string()),
        )
        .await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["unchanged"], 1);
        assert_eq!(body["updated"], 0);
        assert_eq!(body["imported"], 0);

        // Tombstoned trade stays ignored.
        sqlx::query("UPDATE Trade SET ignoredAt = '2026-01-02T00:00:00Z' WHERE id = ?1")
            .bind(&trade_id)
            .execute(pool)
            .await
            .unwrap();
        let resp = sync_route(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"connectionId": "conn1"}).to_string()),
        )
        .await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["ignored"], 1);

        // Invalid body -> 400.
        let resp = sync_route(
            State(state),
            headers,
            Bytes::from(json!({"connectionId": "bad id!"}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
