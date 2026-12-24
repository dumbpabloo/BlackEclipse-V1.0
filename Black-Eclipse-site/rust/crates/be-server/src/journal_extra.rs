//! Native `/api/journal/demo` and `/api/journal/import` routes.
//!
//! Ports the deterministic demo seeder (`src/lib/journal/demo.ts`) and the CSV
//! import layer (`src/lib/journal/import/{csv,normalize,index}.ts`).

use std::collections::HashMap;

use axum::body::{Body, Bytes};
use axum::extract::{Query, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::guard;
use crate::journal_trades::{
    create_trade_record, guest_profile, iso_from_ms, iso_now, new_id, now_ms, parse_ms,
};

const DEMO_SEEDED_KEY: &str = "journal_demo_seeded_v1";

#[derive(Clone)]
struct JournalExtraState {
    db: JddsDb,
}

pub fn build_journal_extra_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/journal/demo", get(get_demo).post(post_demo))
        .route("/api/journal/import", get(get_import_template).post(post_import))
        .with_state(JournalExtraState { db })
}

fn error_json(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/* ------------------------------------------------------------ demo seed */

const SETUPS: [&str; 5] = [
    "BOS + FVG",
    "Order Block",
    "Breakout",
    "Liquidity Sweep",
    "Trend Continuation",
];
struct DemoStrategy {
    name: &'static str,
    markets: [&'static str; 2],
    confirmation: &'static str,
    entry: &'static str,
    rules: &'static [&'static str],
}
const STRATEGIES: [DemoStrategy; 3] = [
    DemoStrategy {
        name: "BOS + FVG",
        markets: ["XAUUSD", "NQ"],
        confirmation: "15m",
        entry: "1m",
        rules: &["Trend confirmed", "BOS", "FVG", "Retracement", "Risk <= 1%", "Minimum 2R"],
    },
    DemoStrategy {
        name: "Order Block",
        markets: ["XAUUSD", ""],
        confirmation: "1h",
        entry: "15m",
        rules: &["HTF order block", "Rejection", "Risk <= 1%"],
    },
    DemoStrategy {
        name: "Breakout",
        markets: ["NQ", "BTCUSD"],
        confirmation: "15m",
        entry: "5m",
        rules: &["Range defined", "Volume confirmation", "Risk <= 1%"],
    },
];
const SYMBOLS: [&str; 5] = ["XAUUSD", "NQ", "BTCUSD", "EURUSD", "GBPUSD"];
const SESSIONS: [&str; 3] = ["Asia", "London", "New York"];
const EMOTIONS: [&str; 7] = [
    "Calm", "Focused", "Confident", "FOMO", "Revenge", "Bored", "Overconfident",
];
const TIMEFRAMES: [&str; 4] = ["1m", "5m", "15m", "1h"];
const MISTAKES: [&str; 8] = [
    "Early exit", "Moved stop", "Moved target", "Partial exit", "Overtraded", "Revenge", "No stop", "Chased entry",
];

struct Mulberry32 {
    seed: u32,
}

impl Mulberry32 {
    fn new(seed: u32) -> Self {
        Self { seed }
    }
    fn next(&mut self) -> f64 {
        self.seed = self.seed.wrapping_add(0x6d2b_79f5);
        let mut t = self.seed;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4_294_967_296.0
    }
}

fn pick<'a, T>(rng: &mut Mulberry32, arr: &'a [T]) -> &'a T {
    let idx = ((rng.next() * arr.len() as f64).floor() as usize).min(arr.len() - 1);
    &arr[idx]
}

fn rand_range(rng: &mut Mulberry32, min: f64, max: f64) -> f64 {
    min + rng.next() * (max - min)
}

async fn marker_exists(pool: &SqlitePool, key: &str) -> bool {
    sqlx::query("SELECT 1 FROM SystemConfig WHERE key = ?1 LIMIT 1")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .is_some()
}

async fn mark_seeded(pool: &SqlitePool) {
    let now = iso_now();
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(DEMO_SEEDED_KEY)
    .bind(&now)
    .execute(pool)
    .await;
}

async fn ensure_setup(pool: &SqlitePool, profile_id: &str, name: &str) -> Result<String, sqlx::Error> {
    if let Some(row) = sqlx::query("SELECT id FROM Setup WHERE profileId = ?1 AND name = ?2 LIMIT 1")
        .bind(profile_id)
        .bind(name)
        .fetch_optional(pool)
        .await?
    {
        return Ok(row.get::<String, _>("id"));
    }
    let id = new_id("setup");
    sqlx::query("INSERT INTO Setup (id, profileId, name, createdAt) VALUES (?1, ?2, ?3, ?4)")
        .bind(&id)
        .bind(profile_id)
        .bind(name)
        .bind(iso_now())
        .execute(pool)
        .await?;
    Ok(id)
}

struct SeedResult {
    seeded: bool,
    trades: i64,
    reason: Option<String>,
}

async fn seed_journal_demo(pool: &SqlitePool, profile_id: &str) -> Result<SeedResult, String> {
    if marker_exists(pool, DEMO_SEEDED_KEY).await {
        return Ok(SeedResult {
            seeded: false,
            trades: 0,
            reason: Some("already seeded (marker set)".into()),
        });
    }
    let existing: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM Trade WHERE profileId = ?1")
        .bind(profile_id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
    if existing > 0 {
        mark_seeded(pool).await;
        return Ok(SeedResult {
            seeded: false,
            trades: 0,
            reason: Some(format!("journal already has {existing} trades")),
        });
    }

    let profile = sqlx::query("SELECT accountSize, riskPerTrade FROM JournalProfile WHERE id = ?1 LIMIT 1")
        .bind(profile_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;
    let account_size = profile
        .as_ref()
        .and_then(|r| r.get::<Option<f64>, _>("accountSize"))
        .filter(|v| *v > 0.0)
        .unwrap_or(10_000.0);
    let risk_per_trade = profile
        .as_ref()
        .and_then(|r| r.get::<Option<f64>, _>("riskPerTrade"))
        .filter(|v| *v > 0.0)
        .unwrap_or(0.01);

    let now = iso_now();
    let mut strategy_ids: HashMap<&'static str, String> = HashMap::new();
    for strategy in &STRATEGIES {
        let id = new_id("strat");
        let markets: Vec<&str> = strategy.markets.iter().copied().filter(|m| !m.is_empty()).collect();
        sqlx::query(
            r#"INSERT INTO Strategy (id, profileId, name, description, markets, confirmation, entry, active, createdAt, updatedAt)
               VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, 1, ?7, ?7)"#,
        )
        .bind(&id)
        .bind(profile_id)
        .bind(strategy.name)
        .bind(serde_json::to_string(&markets).unwrap_or_else(|_| "[]".into()))
        .bind(strategy.confirmation)
        .bind(strategy.entry)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
        for rule in strategy.rules {
            let _ = sqlx::query(
                "INSERT INTO StrategyRule (id, strategyId, text, category, createdAt) VALUES (?1, ?2, ?3, NULL, ?4)",
            )
            .bind(new_id("rule"))
            .bind(&id)
            .bind(rule)
            .bind(&now)
            .execute(pool)
            .await;
        }
        strategy_ids.insert(strategy.name, id);
    }

    let mut setup_ids: HashMap<&'static str, String> = HashMap::new();
    for name in SETUPS {
        let id = ensure_setup(pool, profile_id, name)
            .await
            .map_err(|e| e.to_string())?;
        setup_ids.insert(name, id);
    }

    let mut rng = Mulberry32::new(20_260_909);
    let today_days = now_ms().div_euclid(86_400_000);
    let mut count: i64 = 0;
    for back in (0..=90).rev() {
        let day_days = today_days - back;
        let dow = (day_days + 4).rem_euclid(7);
        if dow == 0 || dow == 6 {
            if rng.next() > 0.15 {
                continue;
            }
        }
        if rng.next() > 0.7 {
            continue;
        }
        let num_trades = 1 + (rng.next() * 3.0).floor() as i64;
        for _ in 0..num_trades {
            let symbol = *pick(&mut rng, &SYMBOLS);
            let direction = if rng.next() > 0.5 { "LONG" } else { "SHORT" };
            let setup = *pick(&mut rng, &SETUPS);
            let strategy = pick(&mut rng, &STRATEGIES).name;
            let session = *pick(&mut rng, &SESSIONS);
            let emotion = *pick(&mut rng, &EMOTIONS);
            let timeframe = *pick(&mut rng, &TIMEFRAMES);

            let base = match symbol {
                "XAUUSD" => 2650.0,
                "NQ" => 20500.0,
                "BTCUSD" => 64000.0,
                "EURUSD" => 1.09,
                _ => 1.27,
            };
            let entry = base * (1.0 + rand_range(&mut rng, -0.004, 0.004));
            let stop_dist = entry * rand_range(&mut rng, 0.0015, 0.004);
            let stop_loss = if direction == "LONG" { entry - stop_dist } else { entry + stop_dist };
            let target_dist = stop_dist * rand_range(&mut rng, 1.5, 3.0);
            let take_profit = if direction == "LONG" { entry + target_dist } else { entry - target_dist };
            let risk_target = account_size * risk_per_trade * rand_range(&mut rng, 0.7, 1.0);
            let quantity = risk_target / stop_dist;

            let emotion_bias: f64 = match emotion {
                "FOMO" | "Revenge" | "Bored" => -0.25,
                "Calm" | "Focused" => 0.15,
                _ => 0.0,
            };
            let win_chance = (0.55 + emotion_bias).clamp(0.1, 0.9);
            let won = rng.next() < win_chance;
            let exit = if won {
                let r = rand_range(&mut rng, 0.6, 1.0);
                if direction == "LONG" { entry + target_dist * r } else { entry - target_dist * r }
            } else {
                let r = rand_range(&mut rng, 0.8, 1.2);
                if direction == "LONG" { entry - stop_dist * r } else { entry + stop_dist * r }
            };
            let hour = match session {
                "Asia" => 3 + (rng.next() * 4.0).floor() as i64,
                "London" => 8 + (rng.next() * 4.0).floor() as i64,
                _ => 13 + (rng.next() * 4.0).floor() as i64,
            };
            let minute = (rng.next() * 60.0).floor() as i64;
            let entry_ms = day_days * 86_400_000 + hour * 3_600_000 + minute * 60_000;
            let exit_ms = entry_ms + (15 + (rng.next() * 120.0).floor() as i64) * 60_000;

            let mistakes: Vec<String> = if won && rng.next() < 0.2 {
                vec![pick(&mut rng, &MISTAKES).to_string()]
            } else if !won && rng.next() < 0.5 {
                vec![pick(&mut rng, &MISTAKES).to_string()]
            } else {
                Vec::new()
            };
            let market_regime = if rng.next() > 0.5 { "Trending" } else { "Ranging" };
            let trend = if direction == "LONG" { "Bullish" } else { "Bearish" };
            let confluences = 1 + (rng.next() * 3.0).floor() as i64;
            let confidence = 2 + (rng.next() * 4.0).floor() as i64;

            let mut body = Map::new();
            body.insert("symbol".into(), json!(symbol));
            body.insert("direction".into(), json!(direction));
            body.insert("entry".into(), json!(entry));
            body.insert("exit".into(), json!(exit));
            body.insert("stopLoss".into(), json!(stop_loss));
            body.insert("takeProfit".into(), json!(take_profit));
            body.insert("quantity".into(), json!(quantity));
            body.insert("entryTime".into(), json!(iso_from_ms(entry_ms)));
            body.insert("exitTime".into(), json!(iso_from_ms(exit_ms)));
            body.insert("timeframe".into(), json!(timeframe));
            body.insert("session".into(), json!(session));
            body.insert("marketRegime".into(), json!(market_regime));
            body.insert("trend".into(), json!(trend));
            body.insert("confluences".into(), json!(confluences));
            body.insert("emotion".into(), json!(emotion));
            body.insert("confidence".into(), json!(confidence));
            body.insert("mistakes".into(), json!(mistakes));
            body.insert(
                "notes".into(),
                json!(if won {
                    "Followed the plan."
                } else {
                    "Setup was valid but timing was off."
                }),
            );
            body.insert("strategyId".into(), json!(strategy_ids.get(strategy)));
            body.insert("setupId".into(), json!(setup_ids.get(setup)));
            body.insert("tagNames".into(), json!(mistakes));
            body.insert("source".into(), json!("demo"));
            create_trade_record(pool, profile_id, &body)
                .await
                .map_err(|e| format!("demo seed trade failed: {e}"))?;
            count += 1;
        }
    }
    mark_seeded(pool).await;
    Ok(SeedResult {
        seeded: true,
        trades: count,
        reason: None,
    })
}

async fn get_demo(State(state): State<JournalExtraState>) -> Response {
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read demo state"),
    };
    let demo_trades: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM Trade WHERE profileId = ?1 AND source = 'demo'")
            .bind(&profile_id)
            .fetch_one(pool)
            .await
            .unwrap_or(0);
    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM Trade WHERE profileId = ?1")
        .bind(&profile_id)
        .fetch_one(pool)
        .await
        .unwrap_or(0);
    Json(json!({
        "demoTrades": demo_trades,
        "totalTrades": total,
        "hasDemo": demo_trades > 0,
        "onlyDemo": demo_trades > 0 && demo_trades == total,
    }))
    .into_response()
}

async fn clear_demo_data(pool: &SqlitePool, profile_id: &str) -> Result<i64, sqlx::Error> {
    let trades: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM Trade WHERE profileId = ?1 AND source = 'demo'")
            .bind(profile_id)
            .fetch_one(pool)
            .await?;
    if trades == 0 {
        return Ok(0);
    }
    for sql in [
        "DELETE FROM TradeTag WHERE tradeId IN (SELECT id FROM Trade WHERE profileId = ?1 AND source = 'demo')",
        "DELETE FROM TradeExecution WHERE tradeId IN (SELECT id FROM Trade WHERE profileId = ?1 AND source = 'demo')",
        "DELETE FROM TradeScreenshot WHERE tradeId IN (SELECT id FROM Trade WHERE profileId = ?1 AND source = 'demo')",
        "DELETE FROM TradeAnnotation WHERE tradeId IN (SELECT id FROM Trade WHERE profileId = ?1 AND source = 'demo')",
        "DELETE FROM TradeFill WHERE tradeId IN (SELECT id FROM Trade WHERE profileId = ?1 AND source = 'demo')",
        "DELETE FROM MarketContext WHERE tradeId IN (SELECT id FROM Trade WHERE profileId = ?1 AND source = 'demo')",
    ] {
        let _ = sqlx::query(sql).bind(profile_id).execute(pool).await;
    }
    sqlx::query("DELETE FROM Trade WHERE profileId = ?1 AND source = 'demo'")
        .bind(profile_id)
        .execute(pool)
        .await?;
    for sql in [
        "DELETE FROM JournalDay WHERE profileId = ?1",
        "DELETE FROM StrategyRule WHERE strategyId IN (SELECT id FROM Strategy WHERE profileId = ?1)",
        "DELETE FROM Strategy WHERE profileId = ?1",
        "DELETE FROM Setup WHERE profileId = ?1",
        "DELETE FROM Tag WHERE profileId = ?1",
        "DELETE FROM Review WHERE profileId = ?1 AND source = 'demo'",
    ] {
        let _ = sqlx::query(sql).bind(profile_id).execute(pool).await;
    }
    Ok(trades)
}

async fn post_demo(
    State(state): State<JournalExtraState>,
    headers: axum::http::HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body = parse_body(&body);
    let action = if body.get("action").and_then(Value::as_str) == Some("clear") {
        "clear"
    } else {
        "seed"
    };
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update demo data"),
    };
    if action == "clear" {
        let removed = match clear_demo_data(pool, &profile_id).await {
            Ok(n) => n,
            Err(_) => {
                return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update demo data")
            }
        };
        mark_seeded(pool).await;
        return Json(json!({"success": true, "action": "clear", "removed": removed})).into_response();
    }
    match seed_journal_demo(pool, &profile_id).await {
        Ok(result) => {
            let mut map = Map::new();
            map.insert("success".into(), json!(true));
            map.insert("action".into(), json!("seed"));
            map.insert("seeded".into(), json!(result.seeded));
            map.insert("trades".into(), json!(result.trades));
            if let Some(reason) = result.reason {
                map.insert("reason".into(), json!(reason));
            }
            Json(Value::Object(map)).into_response()
        }
        Err(message) => error_json(StatusCode::INTERNAL_SERVER_ERROR, &message),
    }
}

/* ------------------------------------------------------------ CSV import */

const IMPORT_FORMATS: [(&str, &str, &str); 5] = [
    (
        "generic",
        "symbol,direction,entry,exit,stopLoss,takeProfit,quantity,entryTime,exitTime,session,timeframe,emotion,confidence,notes",
        "XAUUSD,LONG,2650.5,2662.0,2648.0,2680.0,1,2026-09-01 09:30,2026-09-01 10:00,New York,15m,Calm,4,Followed the plan",
    ),
    (
        "mt4",
        "Ticket,Open Time,Type,Size,Item,Price,S/L,T/P,Close Time,Price,Commission,Taxes,Swap,Profit",
        "123456,2026.09.01 09:30,buy,1.00,xauusd,2650.50,2648.00,2680.00,2026.09.01 10:00,2662.00,0.00,0.00,0.00,11.50",
    ),
    (
        "mt5",
        "Ticket,Time,Type,Volume,Symbol,Price,S/L,T/P,Time,Price,Commission,Swap,Profit",
        "123456,2026.09.01 09:30,buy,1.00,XAUUSD,2650.50,2648.00,2680.00,2026.09.01 10:00,2662.00,0.00,0.00,11.50",
    ),
    (
        "binance",
        "Symbol,Side,Price,Qty,Realized PnL,Time",
        "BTCUSDT,BUY,64000.0,0.1,120.5,2026-09-01 09:30:00",
    ),
    (
        "coinbase",
        "trade_id,product_id,side,size,price,created_at",
        "123456,BTC-USD,BUY,0.1,64000.0,2026-09-01 09:30:00",
    ),
];

async fn get_import_template(
    State(_state): State<JournalExtraState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let format = params.get("format").map(|s| s.as_str()).unwrap_or("generic");
    let Some((_, header, row)) = IMPORT_FORMATS.iter().find(|(id, _, _)| *id == format) else {
        return error_json(StatusCode::BAD_REQUEST, "Unknown format");
    };
    let csv = format!("{header}\n{row}\n");
    let mut resp = Response::new(Body::from(csv));
    *resp.status_mut() = StatusCode::OK;
    let headers = resp.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/csv"));
    if let Ok(value) = HeaderValue::from_str(&format!(
        "attachment; filename=\"blackeclipse-{format}-template.csv\""
    )) {
        headers.insert(header::CONTENT_DISPOSITION, value);
    }
    resp
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let chars: Vec<char> = line.chars().collect();
    let mut cells = Vec::new();
    let mut cur = String::new();
    let mut in_q = false;
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '"' {
            if in_q && chars.get(i + 1) == Some(&'"') {
                cur.push('"');
                i += 1;
            } else {
                in_q = !in_q;
            }
        } else if ch == ',' && !in_q {
            cells.push(cur.clone());
            cur.clear();
        } else {
            cur.push(ch);
        }
        i += 1;
    }
    cells.push(cur);
    cells
}

fn parse_csv(text: &str) -> (Vec<String>, Vec<HashMap<String, String>>) {
    let lines: Vec<&str> = text
        .trim()
        .split('\n')
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.trim().is_empty())
        .collect();
    if lines.len() < 2 {
        return (Vec::new(), Vec::new());
    }
    let raw_header: Vec<String> = lines[0]
        .split(',')
        .map(|h| h.trim().to_lowercase().trim_matches('"').to_string())
        .collect();
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut header = Vec::with_capacity(raw_header.len());
    for h in raw_header {
        let count = *seen.get(&h).unwrap_or(&0);
        seen.insert(h.clone(), count + 1);
        header.push(if count == 0 { h } else { format!("{h}.{count}") });
    }
    let mut rows = Vec::new();
    for line in &lines[1..] {
        let cells = parse_csv_line(line);
        let mut rec = HashMap::new();
        for (idx, h) in header.iter().enumerate() {
            let val = cells.get(idx).map(|s| s.trim().to_string()).unwrap_or_default();
            rec.insert(h.clone(), val);
        }
        rows.push(rec);
    }
    (header, rows)
}

fn detect_format(header: &[String]) -> &'static str {
    let has = |name: &str| header.iter().any(|h| h == name);
    let joined = header.join(",");
    if has("ticket") && has("open time") && has("close time") {
        return "mt4";
    }
    if has("ticket") && has("time") && has("volume") && has("symbol") {
        return "mt5";
    }
    if has("symbol") && has("side") && has("realized pnl") {
        return "binance";
    }
    if has("product_id") && has("side") && has("created_at") {
        return "coinbase";
    }
    if joined.contains("entry") && joined.contains("exit") {
        return "generic";
    }
    "generic"
}

fn row_str(r: &HashMap<String, String>, keys: &[&str]) -> String {
    for key in keys {
        if let Some(v) = r.get(*key) {
            if !v.is_empty() {
                return v.clone();
            }
        }
    }
    String::new()
}

fn row_opt_str(r: &HashMap<String, String>, keys: &[&str]) -> Option<String> {
    let v = row_str(r, keys);
    if v.is_empty() {
        None
    } else {
        Some(v)
    }
}

fn row_num(r: &HashMap<String, String>, keys: &[&str]) -> Option<f64> {
    let v = row_str(r, keys);
    if v.is_empty() {
        return None;
    }
    v.parse::<f64>().ok().filter(|n| n.is_finite())
}

fn normalize_time(v: Option<&str>) -> Option<String> {
    let t = v?.trim();
    if t.is_empty() {
        return None;
    }
    let b = t.as_bytes();
    let parse = |date: &str, time: &str| -> Option<String> {
        parse_ms(&format!("{date}T{time}:00")).map(iso_from_ms)
    };
    if b.len() >= 16
        && b[4] == b'.'
        && b[7] == b'.'
        && (b[10] == b' ' || b[10] == b'T')
        && b[13] == b':'
    {
        let date = format!("{}-{}-{}", &t[0..4], &t[5..7], &t[8..10]);
        if let Some(iso) = parse(&date, &t[11..16]) {
            return Some(iso);
        }
    }
    if b.len() >= 16
        && b[4] == b'-'
        && b[7] == b'-'
        && (b[10] == b' ' || b[10] == b'T')
        && b[13] == b':'
    {
        if let Some(iso) = parse(&t[0..10], &t[11..16]) {
            return Some(iso);
        }
    }
    parse_ms(t).map(iso_from_ms)
}

fn put_if_some(map: &mut Map<String, Value>, key: &str, value: Option<String>) {
    if let Some(v) = value {
        map.insert(key.into(), Value::String(v));
    }
}

fn normalize_row(format: &str, r: &HashMap<String, String>) -> Option<Map<String, Value>> {
    if format == "mt4" || format == "mt5" {
        let typ = row_str(r, &["type"]).to_lowercase();
        if !typ.contains("buy") && !typ.contains("sell") {
            return None;
        }
        let direction = if typ.contains("buy") { "LONG" } else { "SHORT" };
        let entry = row_num(r, &["price"])?;
        let exit = row_num(r, &["price.1", "price_1", "close_price"])?;
        let entry_time = normalize_time(Some(&row_str(r, &["open time", "time"])))?;
        let exit_time = normalize_time(Some(&row_str(r, &["close time", "time.1", "time_1"])))?;
        let symbol = row_str(r, &["item", "symbol"]).to_uppercase();
        if symbol.is_empty() {
            return None;
        }
        let mut map = Map::new();
        map.insert("symbol".into(), json!(symbol));
        map.insert("direction".into(), json!(direction));
        map.insert("entry".into(), json!(entry));
        map.insert("exit".into(), json!(exit));
        map.insert("stopLoss".into(), json!(row_num(r, &["s/l", "sl"])));
        map.insert("takeProfit".into(), json!(row_num(r, &["t/p", "tp"])));
        map.insert("quantity".into(), json!(row_num(r, &["size", "volume"]).unwrap_or(1.0)));
        map.insert("entryTime".into(), json!(entry_time));
        map.insert("exitTime".into(), json!(exit_time));
        let profit = row_str(r, &["profit"]);
        if !profit.is_empty() {
            map.insert("notes".into(), json!(format!("Profit: {profit}")));
        }
        return Some(map);
    }
    if format == "binance" {
        let side = row_str(r, &["side"]).to_uppercase();
        if side != "BUY" && side != "SELL" {
            return None;
        }
        let price = row_num(r, &["price"])?;
        let qty = row_num(r, &["qty"])?;
        let time = normalize_time(Some(&row_str(r, &["time"])))?;
        let mut map = Map::new();
        map.insert("symbol".into(), json!(row_str(r, &["symbol"]).to_uppercase()));
        map.insert(
            "direction".into(),
            json!(if side == "BUY" { "LONG" } else { "SHORT" }),
        );
        map.insert("entry".into(), json!(price));
        map.insert("exit".into(), json!(price));
        map.insert("quantity".into(), json!(qty));
        map.insert("entryTime".into(), json!(time));
        map.insert("exitTime".into(), json!(time));
        let pnl = row_str(r, &["realized pnl"]);
        if !pnl.is_empty() {
            map.insert("notes".into(), json!(format!("Realized PnL: {pnl}")));
        }
        return Some(map);
    }
    if format == "coinbase" {
        let side = row_str(r, &["side"]).to_uppercase();
        if side != "BUY" && side != "SELL" {
            return None;
        }
        let price = row_num(r, &["price"])?;
        let size = row_num(r, &["size"])?;
        let time = normalize_time(Some(&row_str(r, &["created_at"])))?;
        let mut map = Map::new();
        map.insert("symbol".into(), json!(row_str(r, &["product_id"]).to_uppercase()));
        map.insert(
            "direction".into(),
            json!(if side == "BUY" { "LONG" } else { "SHORT" }),
        );
        map.insert("entry".into(), json!(price));
        map.insert("exit".into(), json!(price));
        map.insert("quantity".into(), json!(size));
        map.insert("entryTime".into(), json!(time));
        map.insert("exitTime".into(), json!(time));
        return Some(map);
    }
    // generic
    let direction = row_str(r, &["direction", "dir"]).to_uppercase();
    if direction != "LONG" && direction != "SHORT" {
        return None;
    }
    let entry = row_num(r, &["entry"])?;
    let exit = row_num(r, &["exit"])?;
    let entry_time = normalize_time(Some(&row_str(r, &["entrytime", "entry_time"])))?;
    let exit_time = normalize_time(Some(&row_str(r, &["exittime", "exit_time"])))?;
    let mut map = Map::new();
    map.insert("symbol".into(), json!(row_str(r, &["symbol"]).to_uppercase()));
    map.insert("direction".into(), json!(direction));
    map.insert("entry".into(), json!(entry));
    map.insert("exit".into(), json!(exit));
    map.insert("stopLoss".into(), json!(row_num(r, &["stoploss", "stop_loss"])));
    map.insert("takeProfit".into(), json!(row_num(r, &["takeprofit", "take_profit"])));
    map.insert("quantity".into(), json!(row_num(r, &["quantity", "qty"]).unwrap_or(1.0)));
    map.insert("entryTime".into(), json!(entry_time));
    map.insert("exitTime".into(), json!(exit_time));
    put_if_some(&mut map, "session", row_opt_str(r, &["session"]));
    put_if_some(&mut map, "timeframe", row_opt_str(r, &["timeframe", "tf"]));
    put_if_some(&mut map, "emotion", row_opt_str(r, &["emotion"]));
    map.insert("confidence".into(), json!(row_num(r, &["confidence"])));
    put_if_some(&mut map, "notes", row_opt_str(r, &["notes"]));
    Some(map)
}

async fn post_import(
    State(state): State<JournalExtraState>,
    headers: axum::http::HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body = parse_body(&body);
    let text = body
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if text.trim().is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "No CSV text provided");
    }
    let forced = body
        .get("format")
        .and_then(Value::as_str)
        .map(str::to_string);
    let (header, raw_rows) = parse_csv(&text);
    if raw_rows.is_empty() {
        return Json(json!({
            "error": "No valid rows found in the CSV",
            "skipped": 0
        }))
        .into_response();
    }
    let detected = forced.clone().unwrap_or_else(|| detect_format(&header).to_string());
    let mut rows = Vec::new();
    let mut skipped = 0usize;
    for row in &raw_rows {
        match normalize_row(&detected, row) {
            Some(normalized) => rows.push(normalized),
            None => skipped += 1,
        }
    }
    if rows.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "No valid rows found in the CSV", "skipped": skipped})),
        )
            .into_response();
    }
    if rows.len() > 500 {
        return error_json(StatusCode::BAD_REQUEST, "Too many rows (max 500)");
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, "Import failed"),
    };
    let mut imported = 0usize;
    let mut errors = Vec::new();
    for (i, row) in rows.iter().enumerate() {
        match create_trade_record(pool, &profile_id, row).await {
            Ok(_) => imported += 1,
            Err(message) => errors.push(format!("Row {}: {message}", i + 1)),
        }
    }
    Json(json!({
        "success": true,
        "format": detected,
        "skipped": skipped,
        "imported": imported,
        "errors": errors,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-journal-extra-test-{}-{}.db",
            std::process::id(),
            now_ms()
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            r#"CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)"#,
            r#"CREATE TABLE JournalProfile (id TEXT PRIMARY KEY, userId TEXT,
                name TEXT NOT NULL DEFAULT 'Trader', currency TEXT NOT NULL DEFAULT 'USD',
                riskPerTrade REAL NOT NULL DEFAULT 0.01, accountSize REAL NOT NULL DEFAULT 10000,
                createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL)"#,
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
            r#"CREATE TABLE JournalDay (id TEXT PRIMARY KEY, profileId TEXT NOT NULL,
                date DATETIME NOT NULL, createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL)"#,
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
            r#"CREATE TABLE Review (id TEXT PRIMARY KEY, profileId TEXT NOT NULL, kind TEXT NOT NULL,
                title TEXT NOT NULL, body TEXT NOT NULL, tradeId TEXT, periodStart DATETIME,
                periodEnd DATETIME, source TEXT NOT NULL DEFAULT 'manual', createdAt DATETIME NOT NULL)"#,
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    #[tokio::test]
    async fn csv_parse_and_normalize_formats() {
        let text = "Symbol,Side,Price,Qty,Realized PnL,Time\nBTCUSDT,BUY,64000.0,0.1,120.5,2026-09-01 09:30:00\n";
        let (header, rows) = parse_csv(text);
        assert_eq!(detect_format(&header), "binance");
        let row = normalize_row("binance", &rows[0]).unwrap();
        assert_eq!(row["symbol"], "BTCUSDT");
        assert_eq!(row["direction"], "LONG");
        assert_eq!(row["notes"], "Realized PnL: 120.5");
        assert_eq!(row["entryTime"], "2026-09-01T09:30:00.000Z");

        let mt = "Ticket,Open Time,Type,Size,Item,Price,S/L,T/P,Close Time,Price,Commission,Taxes,Swap,Profit\n123,2026.09.01 09:30,buy,1,xauusd,2650.5,2648,2680,2026.09.01 10:00,2662,0,0,0,11.5\n";
        let (h, r) = parse_csv(mt);
        assert_eq!(detect_format(&h), "mt4");
        let row = normalize_row("mt4", &r[0]).unwrap();
        assert_eq!(row["symbol"], "XAUUSD");
        assert_eq!(row["stopLoss"], 2648.0);
        assert_eq!(row["entryTime"], "2026-09-01T09:30:00.000Z");
    }

    #[tokio::test]
    async fn demo_seed_status_and_clear_round_trip() {
        let (db, path) = temp_db().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_journal_extra_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let seeded: Value = client
            .post(format!("{base}/api/journal/demo"))
            .json(&json!({}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(seeded["success"], true);
        assert_eq!(seeded["action"], "seed");
        assert_eq!(seeded["seeded"], true);
        let count = seeded["trades"].as_i64().unwrap();
        assert!(count > 0, "demo seed should create trades");

        let status: Value = client
            .get(format!("{base}/api/journal/demo"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(status["hasDemo"], true);
        assert_eq!(status["onlyDemo"], true);
        assert_eq!(status["totalTrades"].as_i64().unwrap(), count);

        // A second seed is skipped because the marker is already set.
        let again: Value = client
            .post(format!("{base}/api/journal/demo"))
            .json(&json!({}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(again["seeded"], false);
        assert!(again["reason"].as_str().unwrap().contains("marker"));

        let cleared: Value = client
            .post(format!("{base}/api/journal/demo"))
            .json(&json!({"action": "clear"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(cleared["removed"].as_i64().unwrap(), count);
        let after: Value = client
            .get(format!("{base}/api/journal/demo"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(after["totalTrades"], 0);

        let tpl = client
            .get(format!("{base}/api/journal/import?format=mt4"))
            .send().await.unwrap();
        assert_eq!(tpl.status(), StatusCode::OK);
        let text = tpl.text().await.unwrap();
        assert!(text.starts_with("Ticket,Open Time,Type,Size,Item,Price,S/L,T/P,Close Time,Price,"));

        let imported: Value = client
            .post(format!("{base}/api/journal/import"))
            .json(&json!({
                "text": "symbol,direction,entry,exit,stopLoss,takeProfit,quantity,entryTime,exitTime,session,timeframe,emotion,confidence,notes\nAAPL,LONG,100,105,98,110,2,2026-09-01 09:30,2026-09-01 10:00,New York,15m,Calm,4,ok\n"
            }))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(imported["success"], true);
        assert_eq!(imported["format"], "generic");
        assert_eq!(imported["imported"], 1);
        assert_eq!(imported["skipped"], 0);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
