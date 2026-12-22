//! Native `GET /api/stocks` - the JDDS screener universe with server-side
//! filtering, sorting, pagination and dynamic filter options.
//!
//! Mirrors `src/app/api/stocks/route.ts`, `src/lib/screener/taxonomy.ts`,
//! `src/lib/screener/data.ts` (placeholder dashboard payloads) and the seed
//! universes in `src/lib/scraper/markets.ts` (generated into
//! `stocks_catalog.json`).

use std::collections::{BTreeSet, HashMap};

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::sqlite::SqliteRow;
use sqlx::{QueryBuilder, Row, Sqlite, SqlitePool};

const UNCLASSIFIED: &str = "Unclassified";
const CATALOG_RAW: &str = include_str!("stocks_catalog.json");

#[derive(Clone)]
struct StocksState {
    db: JddsDb,
}

pub fn build_stocks_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/stocks", get(get_stocks))
        .with_state(StocksState { db })
}

fn catalog() -> &'static Value {
    static CATALOG: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    CATALOG.get_or_init(|| serde_json::from_str(CATALOG_RAW).unwrap_or_else(|_| json!({})))
}

fn normalize_sector(value: Option<&str>) -> String {
    match value.filter(|s| !s.is_empty()) {
        None => UNCLASSIFIED.to_string(),
        Some("Financials") => "Financial Services".to_string(),
        Some("Consumer Discretionary") => "Consumer Cyclical".to_string(),
        Some("Consumer Staples") => "Consumer Defensive".to_string(),
        Some("Payment") => "Payments".to_string(),
        Some("Meme") => "Meme Coins".to_string(),
        Some(v) => v.to_string(),
    }
}

fn normalize_industry(value: Option<&str>) -> String {
    match value.filter(|s| !s.is_empty()) {
        None => UNCLASSIFIED.to_string(),
        Some("Layer 1 (L1)") => "Layer 1".to_string(),
        Some("Layer 2 (L2)") => "Layer 2".to_string(),
        Some("Gaming (GameFi)") => "Gaming".to_string(),
        Some("Fiat-backed Stablecoin") | Some("Stablecoin Issuer") | Some("Yield-Bearing Stablecoin") => {
            "Stablecoins".to_string()
        }
        Some(v) => v.to_string(),
    }
}

fn raw_sector_variants(canonical: &str) -> Vec<String> {
    if canonical == UNCLASSIFIED {
        return Vec::new();
    }
    let mut out = vec![canonical.to_string()];
    for (raw, canon) in [
        ("Financials", "Financial Services"),
        ("Consumer Discretionary", "Consumer Cyclical"),
        ("Consumer Staples", "Consumer Defensive"),
        ("Payment", "Payments"),
        ("Meme", "Meme Coins"),
    ] {
        if canon == canonical && raw != canonical && !out.iter().any(|v| v == raw) {
            out.push(raw.to_string());
        }
    }
    out
}

fn raw_industry_variants(canonical: &str) -> Vec<String> {
    if canonical == UNCLASSIFIED {
        return Vec::new();
    }
    let mut out = vec![canonical.to_string()];
    for (raw, canon) in [
        ("Layer 1 (L1)", "Layer 1"),
        ("Layer 2 (L2)", "Layer 2"),
        ("Gaming (GameFi)", "Gaming"),
        ("Fiat-backed Stablecoin", "Stablecoins"),
        ("Stablecoin Issuer", "Stablecoins"),
        ("Yield-Bearing Stablecoin", "Stablecoins"),
    ] {
        if canon == canonical && raw != canonical && !out.iter().any(|v| v == raw) {
            out.push(raw.to_string());
        }
    }
    out
}

fn to_market_id(raw: &str) -> String {
    let key = raw.trim();
    if key.is_empty() {
        return "US".to_string();
    }
    catalog()
        .get("idMap")
        .and_then(|m| m.get(key))
        .and_then(Value::as_str)
        .unwrap_or(key)
        .to_string()
}

fn country_to_market_id(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "US".to_string();
    }
    let key = trimmed.to_lowercase();
    let cat = catalog();
    if let Some(full) = cat.get("fullName").and_then(Value::as_object) {
        for (id, name) in full {
            if name.as_str().map(|s| s.to_lowercase()) == Some(key.clone()) {
                return id.clone();
            }
        }
    }
    if let Some(map) = cat.get("idMap").and_then(Value::as_object) {
        for (k, v) in map {
            if k.to_lowercase() == key {
                if let Some(id) = v.as_str() {
                    return id.to_string();
                }
            }
        }
    }
    trimmed.to_uppercase()
}

fn js_num(v: f64) -> String {
    if !v.is_finite() {
        return "NaN".to_string();
    }
    if v == 0.0 {
        return "0".to_string();
    }
    if v.fract() == 0.0 && v.abs() < 1e21 {
        return format!("{v:.0}");
    }
    format!("{v}")
}

fn num_json(v: f64) -> Value {
    if !v.is_finite() {
        return Value::Null;
    }
    if v == 0.0 {
        return json!(0);
    }
    if v.fract() == 0.0 && v.abs() <= i64::MAX as f64 {
        return json!(v as i64);
    }
    serde_json::Number::from_f64(v)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

fn opt_num(v: Option<f64>) -> Value {
    v.map(num_json).unwrap_or(Value::Null)
}

fn format_vol(v: f64) -> String {
    if v >= 1e9 {
        format!("{:.1}B", v / 1e9)
    } else if v >= 1e6 {
        format!("{:.1}M", v / 1e6)
    } else if v >= 1e3 {
        format!("{:.1}K", v / 1e3)
    } else {
        js_num(v)
    }
}

fn format_cap(v: f64) -> String {
    if v >= 1e12 {
        format!("{:.2}T", v / 1e12)
    } else if v >= 1e9 {
        format!("{:.1}B", v / 1e9)
    } else if v >= 1e6 {
        format!("{:.1}M", v / 1e6)
    } else {
        js_num(v)
    }
}

fn supply_fmt(v: Option<f64>) -> String {
    match v {
        None => "N/A".to_string(),
        Some(v) => {
            if v >= 1e12 {
                format!("{:.2}T", v / 1e12)
            } else if v >= 1e9 {
                format!("{:.1}B", v / 1e9)
            } else if v >= 1e6 {
                format!("{:.1}M", v / 1e6)
            } else if v >= 1e3 {
                format!("{:.1}K", v / 1e3)
            } else {
                format!("{}", v.floor() as i64)
            }
        }
    }
}

fn fixed2(v: f64) -> String {
    format!("{:.2}", v)
}

fn clamp_int(raw: Option<&String>, fallback: i64, min: i64, max: i64) -> i64 {
    let Some(raw) = raw else {
        return fallback;
    };
    let t = raw.trim_start();
    let mut chars = t.chars().peekable();
    let mut sign = 1i64;
    if matches!(chars.peek(), Some('+')) {
        chars.next();
    } else if matches!(chars.peek(), Some('-')) {
        sign = -1;
        chars.next();
    }
    let digits: String = chars.take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return fallback;
    }
    let Ok(mut n) = digits.parse::<i64>() else {
        return fallback;
    };
    n *= sign;
    n.clamp(min, max)
}

fn opt_row_f64(row: &SqliteRow, name: &str) -> Option<f64> {
    row.try_get::<Option<f64>, _>(name).ok().flatten()
}

fn opt_row_str(row: &SqliteRow, name: &str) -> Option<String> {
    row.try_get::<Option<String>, _>(name).ok().flatten()
}

fn normalize_ts(raw: &str) -> String {
    if raw.trim().chars().all(|c| c.is_ascii_digit() || c == '-') {
        if let Ok(n) = raw.trim().parse::<i64>() {
            return crate::journal_trades::iso_from_ms(n);
        }
    }
    crate::journal::iso_z(raw)
}

#[derive(Default)]
struct PriceRow {
    price: f64,
    change_pct: f64,
    market_cap: Option<f64>,
    volume: Option<f64>,
    pe_ratio: Option<f64>,
    forward_pe: Option<f64>,
    dividend_yield: Option<f64>,
    dividend_rate: Option<f64>,
    eps: Option<f64>,
    beta: Option<f64>,
    day_high: Option<f64>,
    day_low: Option<f64>,
    open: Option<f64>,
    previous_close: Option<f64>,
    fifty_two_week_high: Option<f64>,
    fifty_two_week_low: Option<f64>,
    rank: Option<f64>,
    fdv: Option<f64>,
    circulating_supply: Option<f64>,
    total_supply: Option<f64>,
    max_supply: Option<f64>,
    ath: Option<f64>,
    atl: Option<f64>,
    ath_change_pct: Option<f64>,
    atl_change_pct: Option<f64>,
    source: Option<String>,
    updated_at: Option<String>,
}

impl PriceRow {
    fn from_row(row: &SqliteRow) -> Option<Self> {
        if opt_row_str(row, "p_source").is_none() && opt_row_f64(row, "p_price").is_none() {
            return None;
        }
        Some(Self {
            price: opt_row_f64(row, "p_price").unwrap_or(0.0),
            change_pct: opt_row_f64(row, "p_changePct").unwrap_or(0.0),
            market_cap: opt_row_f64(row, "p_marketCap"),
            volume: opt_row_f64(row, "p_volume"),
            pe_ratio: opt_row_f64(row, "p_peRatio"),
            forward_pe: opt_row_f64(row, "p_forwardPE"),
            dividend_yield: opt_row_f64(row, "p_dividendYield"),
            dividend_rate: opt_row_f64(row, "p_dividendRate"),
            eps: opt_row_f64(row, "p_eps"),
            beta: opt_row_f64(row, "p_beta"),
            day_high: opt_row_f64(row, "p_dayHigh"),
            day_low: opt_row_f64(row, "p_dayLow"),
            open: opt_row_f64(row, "p_open"),
            previous_close: opt_row_f64(row, "p_previousClose"),
            fifty_two_week_high: opt_row_f64(row, "p_fiftyTwoWeekHigh"),
            fifty_two_week_low: opt_row_f64(row, "p_fiftyTwoWeekLow"),
            rank: opt_row_f64(row, "p_rank"),
            fdv: opt_row_f64(row, "p_fdv"),
            circulating_supply: opt_row_f64(row, "p_circulatingSupply"),
            total_supply: opt_row_f64(row, "p_totalSupply"),
            max_supply: opt_row_f64(row, "p_maxSupply"),
            ath: opt_row_f64(row, "p_ath"),
            atl: opt_row_f64(row, "p_atl"),
            ath_change_pct: opt_row_f64(row, "p_athChangePct"),
            atl_change_pct: opt_row_f64(row, "p_atlChangePct"),
            source: opt_row_str(row, "p_source"),
            updated_at: opt_row_str(row, "p_updatedAt"),
        })
    }
}

#[allow(clippy::too_many_arguments)]
fn to_stock_item(
    symbol: &str,
    name: &str,
    sector: Option<&str>,
    industry: Option<&str>,
    country_raw: Option<&str>,
    security_type: Option<&str>,
    asset_class: Option<&str>,
    price: Option<&PriceRow>,
    market_id: &str,
) -> Value {
    let is_crypto = market_id == "CRYPTO";
    let display_country =
        country_to_market_id(country_raw.filter(|s| !s.is_empty()).unwrap_or(market_id));
    let market_cap = price.and_then(|p| p.market_cap).unwrap_or(0.0);
    let volume = price.and_then(|p| p.volume).unwrap_or(0.0);
    let mut obj = Map::new();
    obj.insert("symbol".into(), json!(symbol));
    obj.insert("name".into(), json!(name));
    obj.insert("sector".into(), json!(normalize_sector(sector)));
    obj.insert("industry".into(), json!(normalize_industry(industry)));
    obj.insert(
        "securityType".into(),
        json!(security_type
            .filter(|s| !s.is_empty())
            .unwrap_or(if is_crypto { "Crypto" } else { "Stock" })),
    );
    obj.insert(
        "assetClass".into(),
        json!(asset_class
            .filter(|s| !s.is_empty())
            .unwrap_or(if is_crypto { "Crypto" } else { "Equity" })),
    );
    obj.insert("country".into(), json!(display_country));
    obj.insert(
        "price".into(),
        num_json(price.map(|p| p.price).unwrap_or(0.0)),
    );
    obj.insert(
        "changePercent".into(),
        num_json(price.map(|p| p.change_pct).unwrap_or(0.0)),
    );
    obj.insert("priceMissing".into(), json!(price.is_none()));
    obj.insert(
        "priceSource".into(),
        price
            .and_then(|p| p.source.clone())
            .filter(|s| !s.is_empty())
            .map(Value::String)
            .unwrap_or(Value::Null),
    );
    obj.insert(
        "updatedAt".into(),
        price
            .and_then(|p| p.updated_at.as_deref())
            .filter(|s| !s.is_empty())
            .map(|s| Value::String(normalize_ts(s)))
            .unwrap_or(Value::Null),
    );
    obj.insert(
        "volume".into(),
        json!(if volume > 0.0 {
            format_vol(volume)
        } else {
            "N/A".into()
        }),
    );
    obj.insert(
        "marketCap".into(),
        json!(if market_cap > 0.0 {
            format_cap(market_cap)
        } else {
            "N/A".into()
        }),
    );
    obj.insert(
        "peRatio".into(),
        json!(price
            .and_then(|p| p.pe_ratio)
            .map(fixed2)
            .unwrap_or_else(|| "N/A".into())),
    );
    obj.insert(
        "dividendYield".into(),
        json!(match price.and_then(|p| p.dividend_yield) {
            Some(v) if v > 0.0 => format!("{}%", fixed2(v)),
            _ => "None".to_string(),
        }),
    );
    obj.insert("index".into(), json!("JDDS"));
    obj.insert("recommendation".into(), json!("N/A"));
    obj.insert(
        "exchange".into(),
        json!(if is_crypto { "GLOBAL" } else { display_country.as_str() }),
    );
    let optional_price_fields = [
        ("forwardPE", price.and_then(|p| p.forward_pe)),
        ("eps", price.and_then(|p| p.eps)),
        ("beta", price.and_then(|p| p.beta)),
        ("dividendRate", price.and_then(|p| p.dividend_rate)),
    ];
    for (key, val) in optional_price_fields {
        obj.insert(
            key.into(),
            json!(val.map(fixed2).unwrap_or_else(|| "N/A".into())),
        );
    }
    for key in [
        "peg",
        "ps",
        "pb",
        "evEbitda",
        "grossMargin",
        "operatingMargin",
        "netProfitMargin",
        "insiderOwnership",
        "institutionalOwnership",
        "shortFloat",
        "rsi14",
        "sma20",
        "sma50",
        "sma200",
    ] {
        obj.insert(key.into(), json!("N/A"));
    }
    obj.insert("marketCapRaw".into(), num_json(market_cap));
    obj.insert("volumeRaw".into(), num_json(volume));
    if let Some(rank) = price.and_then(|p| p.rank) {
        obj.insert("rank".into(), num_json(rank));
    }
    if let Some(v) = price.and_then(|p| p.circulating_supply) {
        obj.insert("circulatingSupplyRaw".into(), num_json(v));
    }
    if let Some(v) = price.and_then(|p| p.max_supply) {
        obj.insert("maxSupplyRaw".into(), num_json(v));
    }
    obj.insert(
        "circulatingSupply".into(),
        json!(supply_fmt(price.and_then(|p| p.circulating_supply))),
    );
    obj.insert(
        "maxSupply".into(),
        json!(supply_fmt(price.and_then(|p| p.max_supply))),
    );
    obj.insert(
        "athChangePercent".into(),
        num_json(price.and_then(|p| p.ath_change_pct).unwrap_or(0.0)),
    );
    obj.insert(
        "ath".into(),
        json!(price
            .and_then(|p| p.ath)
            .map(js_num)
            .unwrap_or_else(|| "N/A".into())),
    );
    obj.insert("athDate".into(), json!("N/A"));
    obj.insert(
        "atl".into(),
        json!(price
            .and_then(|p| p.atl)
            .map(js_num)
            .unwrap_or_else(|| "N/A".into())),
    );
    obj.insert(
        "atlChangePercent".into(),
        num_json(price.and_then(|p| p.atl_change_pct).unwrap_or(0.0)),
    );
    obj.insert(
        "totalSupply".into(),
        json!(supply_fmt(price.and_then(|p| p.total_supply))),
    );
    obj.insert(
        "fiftyTwoWeekHigh".into(),
        opt_num(price.and_then(|p| p.fifty_two_week_high)),
    );
    obj.insert(
        "fiftyTwoWeekLow".into(),
        opt_num(price.and_then(|p| p.fifty_two_week_low)),
    );
    obj.insert("dayHigh".into(), opt_num(price.and_then(|p| p.day_high)));
    obj.insert("dayLow".into(), opt_num(price.and_then(|p| p.day_low)));
    obj.insert("dayOpen".into(), opt_num(price.and_then(|p| p.open)));
    obj.insert(
        "previousClose".into(),
        opt_num(price.and_then(|p| p.previous_close)),
    );
    obj.insert(
        "fdv".into(),
        json!(price
            .and_then(|p| p.fdv)
            .map(format_cap)
            .unwrap_or_else(|| "N/A".into())),
    );
    Value::Object(obj)
}

#[derive(Clone)]
enum Bind {
    Text(String),
    Num(f64),
}

#[derive(Clone)]
enum Part {
    Sql(String),
    Bind(Bind),
}

#[derive(Clone)]
struct Cond {
    parts: Vec<Part>,
}

impl Cond {
    fn sql(s: &str) -> Self {
        Self {
            parts: vec![Part::Sql(s.to_string())],
        }
    }
    fn eq(col: &str, value: &str) -> Self {
        Self {
            parts: vec![
                Part::Sql(format!("{col} = ")),
                Part::Bind(Bind::Text(value.to_string())),
            ],
        }
    }
    fn like(col: &str, value: &str) -> Self {
        Self {
            parts: vec![
                Part::Sql(format!("{col} LIKE ")),
                Part::Bind(Bind::Text(format!("%{value}%"))),
            ],
        }
    }
    fn cmp(col: &str, op: &str, value: f64) -> Self {
        Self {
            parts: vec![
                Part::Sql(format!("{col} {op} ")),
                Part::Bind(Bind::Num(value)),
            ],
        }
    }
    fn or(conds: Vec<Cond>) -> Self {
        let mut parts = vec![Part::Sql("(".into())];
        for (i, c) in conds.into_iter().enumerate() {
            if i > 0 {
                parts.push(Part::Sql(" OR ".into()));
            }
            parts.extend(c.parts);
        }
        parts.push(Part::Sql(")".into()));
        Self { parts }
    }
    fn and(conds: Vec<Cond>) -> Self {
        let mut parts = Vec::new();
        for (i, c) in conds.into_iter().enumerate() {
            if i > 0 {
                parts.push(Part::Sql(" AND ".into()));
            }
            parts.push(Part::Sql("(".into()));
            parts.extend(c.parts);
            parts.push(Part::Sql(")".into()));
        }
        Self { parts }
    }
}

fn push_cond(qb: &mut QueryBuilder<'_, Sqlite>, cond: &Cond) {
    for part in &cond.parts {
        match part {
            Part::Sql(s) => {
                qb.push(s.as_str());
            }
            Part::Bind(Bind::Text(s)) => {
                qb.push_bind(s.clone());
            }
            Part::Bind(Bind::Num(n)) => {
                qb.push_bind(*n);
            }
        }
    }
}

fn taxonomy_cond(field: &str, value: &str) -> Option<Cond> {
    if value == UNCLASSIFIED {
        return Some(Cond::or(vec![
            Cond::sql(&format!("a.{field} IS NULL")),
            Cond::eq(&format!("a.{field}"), UNCLASSIFIED),
        ]));
    }
    let variants = if field == "sector" {
        raw_sector_variants(value)
    } else {
        raw_industry_variants(value)
    };
    if variants.is_empty() {
        return None;
    }
    if variants.len() == 1 {
        return Some(Cond::eq(&format!("a.{field}"), &variants[0]));
    }
    Some(Cond::or(
        variants
            .iter()
            .map(|v| Cond::eq(&format!("a.{field}"), v))
            .collect(),
    ))
}

fn type_predicate(type_filter: &str) -> Option<Cond> {
    if type_filter.is_empty() || type_filter == "all" {
        return None;
    }
    let types: Vec<String> = type_filter
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if types.is_empty() {
        return None;
    }
    if types.len() == 1 {
        return Some(Cond::like("a.securityType", &types[0]));
    }
    Some(Cond::or(
        types
            .iter()
            .map(|t| Cond::like("a.securityType", t))
            .collect(),
    ))
}

fn order_clause(sort: &str, dir: &str) -> String {
    let price_fields: &[(&str, &str, bool)] = &[
        ("price", "p.price", false),
        ("changePercent", "p.changePct", false),
        ("marketCap", "p.marketCap", true),
        ("peRatio", "p.peRatio", true),
        ("volume", "p.volume", true),
        ("rank", "p.rank", true),
    ];
    let asset_fields: &[(&str, &str)] = &[
        ("symbol", "a.symbol"),
        ("name", "a.name"),
        ("securityType", "a.securityType"),
        ("industry", "a.industry"),
        ("sector", "a.sector"),
        ("country", "a.country"),
    ];
    if let Some((_, col, nullable)) = price_fields.iter().find(|(k, _, _)| *k == sort) {
        if *nullable {
            return format!("CASE WHEN {col} IS NULL THEN 1 ELSE 0 END ASC, {col} {dir}");
        }
        return format!("{col} {dir}");
    }
    if let Some((_, col)) = asset_fields.iter().find(|(k, _)| *k == sort) {
        return format!("{col} {dir}");
    }
    "a.symbol ASC".to_string()
}

fn simulated_dashboard(is_crypto: bool) -> (Value, Value, Value) {
    if is_crypto {
        let indices = json!([
            {"name":"Bitcoin","symbol":"BTC","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]},
            {"name":"Ethereum","symbol":"ETH","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]},
            {"name":"Solana","symbol":"SOL","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]},
            {"name":"Binance Coin","symbol":"BNB","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]},
            {"name":"Ripple","symbol":"XRP","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]},
            {"name":"Dogecoin","symbol":"DOGE","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]}
        ]);
        let sectors = json!([
            {"name":"Layer 1","change":0},
            {"name":"DeFi","change":0},
            {"name":"Stablecoins","change":0},
            {"name":"Meme Coins","change":0},
            {"name":"Exchange Tokens","change":0},
            {"name":"Layer 2","change":0}
        ]);
        let shifters = json!({
            "gainers":[
                {"symbol":"DOGE","name":"Dogecoin","price":0,"changePercent":0},
                {"symbol":"SOL","name":"Solana","price":0,"changePercent":0},
                {"symbol":"ETH","name":"Ethereum","price":0,"changePercent":0}
            ],
            "losers":[
                {"symbol":"BNB","name":"Binance Coin","price":0,"changePercent":0},
                {"symbol":"XRP","name":"Ripple","price":0,"changePercent":0},
                {"symbol":"BTC","name":"Bitcoin","price":0,"changePercent":0}
            ]
        });
        (indices, sectors, shifters)
    } else {
        let indices = json!([
            {"name":"S&P 500","symbol":"SPX","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]},
            {"name":"Nasdaq Composite","symbol":"IXIC","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]},
            {"name":"Dow Jones","symbol":"DJI","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]},
            {"name":"Russell 2000","symbol":"RUT","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]},
            {"name":"Bitcoin","symbol":"BTC","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]},
            {"name":"Gold","symbol":"GC=F","price":0,"change":0,"changePercent":0,"sparkline":[0,0,0,0,0]}
        ]);
        let sectors = json!([
            {"name":"Information Technology","change":0},
            {"name":"Communication Services","change":0},
            {"name":"Health Care","change":0},
            {"name":"Financials","change":0},
            {"name":"Materials","change":0},
            {"name":"Energy","change":0},
            {"name":"Industrials","change":0},
            {"name":"Consumer Staples","change":0},
            {"name":"Real Estate","change":0},
            {"name":"Utilities","change":0},
            {"name":"Consumer Discretionary","change":0}
        ]);
        let shifters = json!({
            "gainers":[
                {"symbol":"NVDA","name":"NVIDIA Corp.","price":0,"changePercent":0},
                {"symbol":"LLY","name":"Eli Lilly & Co.","price":0,"changePercent":0},
                {"symbol":"NFLX","name":"Netflix Inc.","price":0,"changePercent":0}
            ],
            "losers":[
                {"symbol":"TSLA","name":"Tesla Inc.","price":0,"changePercent":0},
                {"symbol":"META","name":"Meta Platforms","price":0,"changePercent":0},
                {"symbol":"UNH","name":"UnitedHealth Group","price":0,"changePercent":0}
            ]
        });
        (indices, sectors, shifters)
    }
}

async fn filter_options(
    pool: &SqlitePool,
    market_id: &str,
    type_cond: Option<&Cond>,
) -> Result<Value, sqlx::Error> {
    let mut scope_qb =
        QueryBuilder::<Sqlite>::new("SELECT a.sector AS v FROM Asset a WHERE a.marketId = ");
    scope_qb.push_bind(market_id.to_string());
    scope_qb.push(" AND a.isActive = 1");
    if let Some(tc) = type_cond {
        scope_qb.push(" AND ");
        push_cond(&mut scope_qb, tc);
    }
    let sector_rows = scope_qb
        .build_query_as::<(Option<String>,)>()
        .fetch_all(pool)
        .await?;
    let sector_vals: Vec<String> = sector_rows
        .into_iter()
        .filter_map(|(v,)| v)
        .filter(|s| !s.is_empty())
        .map(|s| normalize_sector(Some(&s)))
        .collect();

    let mut ind_qb =
        QueryBuilder::<Sqlite>::new("SELECT a.industry AS v FROM Asset a WHERE a.marketId = ");
    ind_qb.push_bind(market_id.to_string());
    ind_qb.push(" AND a.isActive = 1");
    if let Some(tc) = type_cond {
        ind_qb.push(" AND ");
        push_cond(&mut ind_qb, tc);
    }
    let industry_rows = ind_qb
        .build_query_as::<(Option<String>,)>()
        .fetch_all(pool)
        .await?;
    let industry_vals: Vec<String> = industry_rows
        .into_iter()
        .filter_map(|(v,)| v)
        .filter(|s| !s.is_empty())
        .map(|s| normalize_industry(Some(&s)))
        .collect();

    let type_rows = sqlx::query(
        "SELECT DISTINCT a.securityType AS v FROM Asset a WHERE a.marketId = ?1 AND a.isActive = 1 AND a.securityType IS NOT NULL",
    )
    .bind(market_id)
    .fetch_all(pool)
    .await?;
    let type_vals: Vec<String> = type_rows
        .into_iter()
        .filter_map(|r| r.try_get::<Option<String>, _>("v").ok().flatten())
        .filter(|s| !s.is_empty())
        .collect();

    let country_rows = sqlx::query(
        "SELECT DISTINCT a.country AS v FROM Asset a WHERE a.marketId = ?1 AND a.isActive = 1 AND a.country IS NOT NULL",
    )
    .bind(market_id)
    .fetch_all(pool)
    .await?;
    let country_vals: Vec<String> = country_rows
        .into_iter()
        .filter_map(|r| r.try_get::<Option<String>, _>("v").ok().flatten())
        .filter(|s| !s.is_empty())
        .map(|s| country_to_market_id(&s))
        .collect();

    let mut ns_qb = QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM Asset a WHERE a.marketId = ");
    ns_qb.push_bind(market_id.to_string());
    ns_qb.push(" AND a.isActive = 1 AND a.sector IS NULL");
    if let Some(tc) = type_cond {
        ns_qb.push(" AND ");
        push_cond(&mut ns_qb, tc);
    }
    let null_sector: i64 = ns_qb.build_query_scalar().fetch_one(pool).await?;

    let mut ni_qb = QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM Asset a WHERE a.marketId = ");
    ni_qb.push_bind(market_id.to_string());
    ni_qb.push(" AND a.isActive = 1 AND a.industry IS NULL");
    if let Some(tc) = type_cond {
        ni_qb.push(" AND ");
        push_cond(&mut ni_qb, tc);
    }
    let null_industry: i64 = ni_qb.build_query_scalar().fetch_one(pool).await?;

    let mut sectors: BTreeSet<(String, String)> = sector_vals
        .into_iter()
        .map(|v| (v.to_lowercase(), v))
        .collect();
    if null_sector > 0 {
        sectors.insert((UNCLASSIFIED.to_lowercase(), UNCLASSIFIED.to_string()));
    }
    let mut industries: BTreeSet<(String, String)> = industry_vals
        .into_iter()
        .map(|v| (v.to_lowercase(), v))
        .collect();
    if null_industry > 0 {
        industries.insert((UNCLASSIFIED.to_lowercase(), UNCLASSIFIED.to_string()));
    }
    let sectors: Vec<String> = sectors.into_iter().map(|(_, v)| v).collect();
    let industries: Vec<String> = industries.into_iter().map(|(_, v)| v).collect();
    let types: Vec<String> = type_vals
        .into_iter()
        .map(|v| (v.to_lowercase(), v))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(|(_, v)| v)
        .collect();
    let countries: Vec<String> = country_vals.into_iter().collect::<BTreeSet<_>>().into_iter().collect();
    Ok(json!({
        "sectors": sectors,
        "industries": industries,
        "types": types,
        "countries": countries,
    }))
}

fn param(params: &HashMap<String, String>, key: &str) -> String {
    params.get(key).map(|s| s.trim().to_string()).unwrap_or_default()
}

async fn fetch_stocks(pool: &SqlitePool, params: &HashMap<String, String>) -> Result<Value, String> {
    let raw_country = params
        .get("country")
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| "US".to_string());
    let country = if raw_country.to_uppercase() == "CRYPTO" {
        "CRYPTO".to_string()
    } else {
        raw_country.clone()
    };
    let _ = country;
    let type_filter = params
        .get("type")
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let search = params
        .get("search")
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let sector = param(params, "sector");
    let industry = param(params, "industry");
    let country_filter = param(params, "countryFilter");
    let market_cap_filter = param(params, "marketCap");
    let pe_filter = param(params, "pe");
    let price_filter = param(params, "price");
    let change_filter = param(params, "change");
    let volume_filter = param(params, "volume");
    let dividend_filter = param(params, "dividend");
    let sort_param = param(params, "sort");
    let page = clamp_int(params.get("page"), 1, 1, 100_000);
    let limit = clamp_int(params.get("limit"), 20, 1, 100);
    let dir = if params.get("dir").map(|s| s.to_lowercase()).as_deref() == Some("desc") {
        "DESC"
    } else {
        "ASC"
    };
    let market_id = to_market_id(&raw_country);
    let type_cond = type_predicate(&type_filter);

    let mut conds: Vec<Cond> = vec![
        Cond::eq("a.marketId", &market_id),
        Cond::sql("a.isActive = 1"),
        Cond::sql("m.enabled = 1"),
    ];
    if let Some(tc) = &type_cond {
        conds.push(tc.clone());
    }
    if !sector.is_empty() && sector != "All" {
        if let Some(c) = taxonomy_cond("sector", &sector) {
            conds.push(c);
        }
    }
    if !industry.is_empty() && industry != "All" {
        if let Some(c) = taxonomy_cond("industry", &industry) {
            conds.push(c);
        }
    }
    if !country_filter.is_empty() && country_filter != "All" {
        let target = country_to_market_id(&country_filter);
        let mut variants: BTreeSet<String> = BTreeSet::new();
        variants.insert(country_filter.clone());
        variants.insert(target.clone());
        if let Some(full) = catalog().get("fullName").and_then(Value::as_object) {
            for (id, name) in full {
                if let Some(name) = name.as_str() {
                    if country_to_market_id(name) == target {
                        variants.insert(id.clone());
                        variants.insert(name.to_string());
                    }
                }
            }
        }
        conds.push(Cond::or(
            variants.iter().map(|v| Cond::eq("a.country", v)).collect(),
        ));
    }
    if !search.is_empty() {
        conds.push(Cond::or(vec![
            Cond::like("a.symbol", &search),
            Cond::like("a.name", &search),
        ]));
    }

    let mut price_conds: Vec<Cond> = Vec::new();
    if !market_cap_filter.is_empty() && market_cap_filter != "All" {
        match market_cap_filter.as_str() {
            "Small" => {
                price_conds.push(Cond::cmp("p.marketCap", ">", 0.0));
                price_conds.push(Cond::cmp("p.marketCap", "<", 2e9));
            }
            "Mega" => price_conds.push(Cond::cmp("p.marketCap", ">=", 100e9)),
            "Large" => {
                price_conds.push(Cond::cmp("p.marketCap", ">=", 10e9));
                price_conds.push(Cond::cmp("p.marketCap", "<", 100e9));
            }
            "Mid" => {
                price_conds.push(Cond::cmp("p.marketCap", ">=", 2e9));
                price_conds.push(Cond::cmp("p.marketCap", "<", 10e9));
            }
            _ => {}
        }
    }
    if !pe_filter.is_empty() && pe_filter != "All" {
        match pe_filter.as_str() {
            "Under15" => price_conds.push(Cond::cmp("p.peRatio", "<", 15.0)),
            "Under20" => price_conds.push(Cond::cmp("p.peRatio", "<", 20.0)),
            "Under30" => price_conds.push(Cond::cmp("p.peRatio", "<", 30.0)),
            "Over30" => price_conds.push(Cond::cmp("p.peRatio", ">=", 30.0)),
            "Over50" => price_conds.push(Cond::cmp("p.peRatio", ">=", 50.0)),
            _ => {}
        }
    }
    if !price_filter.is_empty() && price_filter != "All" {
        match price_filter.as_str() {
            "Under10" => price_conds.push(Cond::cmp("p.price", "<", 10.0)),
            "Under50" => price_conds.push(Cond::cmp("p.price", "<", 50.0)),
            "Under100" => price_conds.push(Cond::cmp("p.price", "<", 100.0)),
            "Over100" => price_conds.push(Cond::cmp("p.price", ">=", 100.0)),
            "Over500" => price_conds.push(Cond::cmp("p.price", ">=", 500.0)),
            _ => {}
        }
    }
    if !change_filter.is_empty() && change_filter != "All" {
        match change_filter.as_str() {
            "Positive" => price_conds.push(Cond::cmp("p.changePct", ">", 0.0)),
            "Negative" => price_conds.push(Cond::cmp("p.changePct", "<", 0.0)),
            "Over2" => price_conds.push(Cond::cmp("p.changePct", ">=", 2.0)),
            "UnderMinus2" => price_conds.push(Cond::cmp("p.changePct", "<=", -2.0)),
            _ => {}
        }
    }
    if !volume_filter.is_empty() && volume_filter != "All" {
        match volume_filter.as_str() {
            "Under1" => price_conds.push(Cond::cmp("p.volume", "<", 1e6)),
            "1to10" => {
                price_conds.push(Cond::cmp("p.volume", ">=", 1e6));
                price_conds.push(Cond::cmp("p.volume", "<", 10e6));
            }
            "Over10" => price_conds.push(Cond::cmp("p.volume", ">=", 10e6)),
            "Over30" => price_conds.push(Cond::cmp("p.volume", ">=", 30e6)),
            _ => {}
        }
    }
    if !dividend_filter.is_empty() && dividend_filter != "All" {
        match dividend_filter.as_str() {
            "None" => price_conds.push(Cond::or(vec![
                Cond::sql("p.dividendYield IS NULL"),
                Cond::cmp("p.dividendYield", "<=", 0.0),
            ])),
            "Positive" => price_conds.push(Cond::cmp("p.dividendYield", ">", 0.0)),
            "Over2" => price_conds.push(Cond::cmp("p.dividendYield", ">=", 2.0)),
            "Over5" => price_conds.push(Cond::cmp("p.dividendYield", ">=", 5.0)),
            _ => {}
        }
    }
    if !price_conds.is_empty() {
        conds.push(Cond::sql("p.assetId IS NOT NULL"));
        conds.extend(price_conds);
    }
    let where_cond = Cond::and(conds);

    let mut count_qb = QueryBuilder::<Sqlite>::new(
        "SELECT COUNT(*) FROM Asset a JOIN Market m ON m.id = a.marketId LEFT JOIN Price p ON p.assetId = a.id WHERE ",
    );
    push_cond(&mut count_qb, &where_cond);
    let total: i64 = count_qb
        .build_query_scalar()
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let order = if sort_param.is_empty() && market_id == "CRYPTO" {
        "CASE WHEN p.rank IS NULL THEN 1 ELSE 0 END ASC, p.rank ASC".to_string()
    } else {
        order_clause(&sort_param, dir)
    };

    let mut qb = QueryBuilder::<Sqlite>::new(
        "SELECT a.symbol AS symbol, a.name AS name, a.sector AS sector, a.industry AS industry, \
         a.country AS country, a.securityType AS securityType, a.assetClass AS assetClass, \
         p.price AS p_price, p.changePct AS p_changePct, p.marketCap AS p_marketCap, \
         p.volume AS p_volume, p.peRatio AS p_peRatio, p.forwardPE AS p_forwardPE, \
         p.dividendYield AS p_dividendYield, p.dividendRate AS p_dividendRate, p.eps AS p_eps, \
         p.beta AS p_beta, p.dayHigh AS p_dayHigh, p.dayLow AS p_dayLow, p.open AS p_open, \
         p.previousClose AS p_previousClose, p.fiftyTwoWeekHigh AS p_fiftyTwoWeekHigh, \
         p.fiftyTwoWeekLow AS p_fiftyTwoWeekLow, p.rank AS p_rank, p.fdv AS p_fdv, \
         p.circulatingSupply AS p_circulatingSupply, p.totalSupply AS p_totalSupply, \
         p.maxSupply AS p_maxSupply, p.ath AS p_ath, p.atl AS p_atl, \
         p.athChangePct AS p_athChangePct, p.atlChangePct AS p_atlChangePct, \
         p.source AS p_source, p.updatedAt AS p_updatedAt \
         FROM Asset a JOIN Market m ON m.id = a.marketId LEFT JOIN Price p ON p.assetId = a.id WHERE ",
    );
    push_cond(&mut qb, &where_cond);
    qb.push(format!(" ORDER BY {order} LIMIT "));
    qb.push_bind(limit);
    qb.push(" OFFSET ");
    qb.push_bind((page - 1) * limit);
    let rows = qb
        .build()
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut stocks: Vec<Value> = Vec::new();
    for row in &rows {
        let price = PriceRow::from_row(row);
        let symbol: String = row.try_get("symbol").unwrap_or_default();
        let name: String = row.try_get("name").unwrap_or_default();
        let sector: Option<String> = row.try_get("sector").ok().flatten();
        let industry: Option<String> = row.try_get("industry").ok().flatten();
        let country_raw: Option<String> = row.try_get("country").ok().flatten();
        let security_type: Option<String> = row.try_get("securityType").ok().flatten();
        let asset_class: Option<String> = row.try_get("assetClass").ok().flatten();
        stocks.push(to_stock_item(
            &symbol,
            &name,
            sector.as_deref(),
            industry.as_deref(),
            country_raw.as_deref(),
            security_type.as_deref(),
            asset_class.as_deref(),
            price.as_ref(),
            &market_id,
        ));
    }

    if total == 0 {
        if let Some(seeds) = catalog().get("seeds").and_then(Value::as_array) {
            if let Some(seed) = seeds
                .iter()
                .find(|s| s.get("id").and_then(Value::as_str) == Some(market_id.as_str()))
            {
                if let Some(symbols) = seed.get("symbols").and_then(Value::as_array) {
                    for s in symbols {
                        let symbol = s.get("symbol").and_then(Value::as_str).unwrap_or("");
                        let name = s.get("name").and_then(Value::as_str).unwrap_or("");
                        let sector = s.get("sector").and_then(Value::as_str);
                        let industry = s.get("industry").and_then(Value::as_str);
                        stocks.push(to_stock_item(
                            symbol,
                            name,
                            sector,
                            industry,
                            Some(market_id.as_str()),
                            None,
                            None,
                            None,
                            &market_id,
                        ));
                    }
                }
            }
        }
    }

    let total_pages = if limit > 0 { (total + limit - 1) / limit } else { 0 }.max(1);
    let (indices, sectors, shifters) = simulated_dashboard(market_id == "CRYPTO");
    let options = filter_options(pool, &market_id, type_cond.as_ref())
        .await
        .map_err(|e| e.to_string())?;

    Ok(json!({
        "stocks": stocks,
        "indices": indices,
        "sectors": sectors,
        "shifters": shifters,
        "filterOptions": options,
        "source": if total > 0 { "jdds" } else { "seed" },
        "simulated": total == 0,
        "pagination": {
            "total": total,
            "page": page,
            "limit": limit,
            "totalPages": total_pages,
        }
    }))
}

async fn get_stocks(
    State(state): State<StocksState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let pool = state.db.pool();
    match fetch_stocks(pool, &params).await {
        Ok(payload) => Json(payload).into_response(),
        Err(_) => {
            let is_crypto = params
                .get("country")
                .map(|c| c.to_uppercase() == "CRYPTO")
                .unwrap_or(false);
            let (indices, sectors, shifters) = simulated_dashboard(is_crypto);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "stocks": [],
                    "indices": indices,
                    "sectors": sectors,
                    "shifters": shifters,
                    "source": "error",
                    "simulated": true,
                    "pagination": {"total": 0, "page": 1, "limit": 0, "totalPages": 0}
                })),
            )
                .into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-stocks-test-{}-{}-{}.db",
            std::process::id(),
            crate::journal_trades::now_ms(),
            crate::journal_trades::new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE Market (id TEXT PRIMARY KEY, country TEXT, exchange TEXT, timezone TEXT, openHour INTEGER, closeHour INTEGER, enabled INTEGER DEFAULT 1, isCrypto INTEGER DEFAULT 0, createdAt TEXT)",
            "CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, name TEXT, marketId TEXT, sector TEXT, industry TEXT, country TEXT, securityType TEXT, assetClass TEXT, isActive INTEGER DEFAULT 1, createdAt TEXT)",
            "CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL, changePct REAL, marketCap REAL, volume REAL, peRatio REAL, forwardPE REAL, dividendYield REAL, dividendRate REAL, eps REAL, beta REAL, dayHigh REAL, dayLow REAL, open REAL, previousClose REAL, fiftyTwoWeekHigh REAL, fiftyTwoWeekLow REAL, rank REAL, fdv REAL, circulatingSupply REAL, totalSupply REAL, maxSupply REAL, ath REAL, atl REAL, athChangePct REAL, atlChangePct REAL, source TEXT, updatedAt TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        sqlx::query("INSERT INTO Market (id, country, exchange, timezone, openHour, closeHour, enabled, isCrypto) VALUES ('US','US','NYSE','America/New_York',9,16,1,0),('PK','PK','PSX','Asia/Karachi',9,15,1,0)")
            .execute(db.pool()).await.unwrap();
        (db, path)
    }

    #[allow(clippy::too_many_arguments)]
    async fn seed_asset(
        db: &JddsDb,
        id: &str,
        symbol: &str,
        name: &str,
        market: &str,
        sector: Option<&str>,
        industry: Option<&str>,
        sec_type: Option<&str>,
        country: Option<&str>,
        price: Option<(f64, f64, Option<f64>, Option<f64>, Option<f64>, Option<f64>, Option<f64>, Option<f64>)>,
    ) {
        sqlx::query("INSERT INTO Asset (id, symbol, name, marketId, sector, industry, country, securityType, assetClass, isActive) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'Equity',1)")
            .bind(id).bind(symbol).bind(name).bind(market).bind(sector).bind(industry).bind(country).bind(sec_type)
            .execute(db.pool()).await.unwrap();
        if let Some((p, ch, cap, vol, pe, div, fpe, rank)) = price {
            sqlx::query("INSERT INTO Price (assetId, price, changePct, marketCap, volume, peRatio, forwardPE, dividendYield, eps, beta, dayHigh, dayLow, open, previousClose, fiftyTwoWeekHigh, fiftyTwoWeekLow, rank, source, updatedAt) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,6.42,1.3,191.2,189.1,189.5,188.15,199.0,164.0,?9,'yfinance','2026-12-21T10:00:00.000+00:00')")
                .bind(id).bind(p).bind(ch).bind(cap).bind(vol).bind(pe).bind(fpe).bind(div).bind(rank)
                .execute(db.pool()).await.unwrap();
        }
    }

    async fn start_app(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    async fn get_json(base: &str, path: &str) -> (StatusCode, Value) {
        let resp = reqwest::get(format!("{base}{path}")).await.unwrap();
        let status = resp.status();
        let body: Value = resp.json().await.unwrap();
        (status, body)
    }

    #[test]
    fn taxonomy_and_formatting_match_next() {
        assert_eq!(normalize_sector(Some("Financials")), "Financial Services");
        assert_eq!(normalize_sector(None), "Unclassified");
        assert_eq!(normalize_industry(Some("Fiat-backed Stablecoin")), "Stablecoins");
        assert_eq!(raw_sector_variants("Financial Services"), vec!["Financial Services", "Financials"]);
        assert_eq!(format_cap(2_950_000_000_000.0), "2.95T");
        assert_eq!(format_vol(52_000_000.0), "52.0M");
        assert_eq!(supply_fmt(Some(15_000_000_000.0)), "15.0B");
        assert_eq!(supply_fmt(None), "N/A");
        assert_eq!(clamp_int(Some(&"50abc".to_string()), 20, 1, 100), 50);
        assert_eq!(clamp_int(Some(&"abc".to_string()), 20, 1, 100), 20);
        assert_eq!(to_market_id("China"), "CN");
        assert_eq!(country_to_market_id("United States"), "US");
    }

    #[tokio::test]
    async fn stocks_route_filters_sorts_paginates_and_normalizes() {
        let (db, path) = setup_db().await;
        seed_asset(&db, "a1", "AAPL", "Apple Inc.", "US", Some("Technology"), Some("Consumer Electronics"), Some("Common Stock"), Some("United States"), Some((190.5, 1.25, Some(2_950_000_000_000.0), Some(52_000_000.0), Some(30.123), Some(0.55), Some(28.5), Some(1.0)))).await;
        seed_asset(&db, "a2", "JPM", "JPMorgan Chase", "US", Some("Financials"), Some("Diversified Banks"), Some("Common Stock"), Some("US"), Some((200.0, -0.5, Some(500_000_000_000.0), Some(9_000_000.0), Some(12.0), None, None, Some(2.0)))).await;
        seed_asset(&db, "a3", "SPY", "SPDR S&P 500 ETF", "US", Some("Index Fund"), Some("Broad Market"), Some("ETF"), Some("US"), Some((500.0, 0.2, Some(400_000_000_000.0), Some(70_000_000.0), Some(22.0), Some(1.2), None, Some(3.0)))).await;
        seed_asset(&db, "a4", "NOPRICE", "No Price Inc.", "US", None, None, None, None, None).await;
        seed_asset(&db, "a5", "LUCK", "Lucky Cement", "PK", Some("Materials"), Some("Construction Materials"), None, Some("Pakistan"), Some((900.0, 0.1, Some(300_000_000_000.0), Some(100_000.0), Some(8.0), Some(4.0), None, None))).await;

        let base = start_app(build_stocks_router(db.clone())).await;

        let (status, body) = get_json(&base, "/api/stocks?country=US&limit=2&page=1").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["source"], "jdds");
        assert_eq!(body["simulated"], false);
        assert_eq!(body["pagination"]["total"], 4);
        assert_eq!(body["pagination"]["totalPages"], 2);
        let stocks = body["stocks"].as_array().unwrap();
        assert_eq!(stocks.len(), 2);
        assert_eq!(stocks[0]["symbol"], "AAPL");
        assert_eq!(stocks[0]["sector"], "Technology");
        assert_eq!(stocks[0]["country"], "US");
        assert_eq!(stocks[0]["exchange"], "US");
        assert_eq!(stocks[0]["price"], 190.5);
        assert_eq!(stocks[0]["marketCap"], "2.95T");
        assert_eq!(stocks[0]["volume"], "52.0M");
        assert_eq!(stocks[0]["peRatio"], "30.12");
        assert_eq!(stocks[0]["forwardPE"], "28.50");
        assert_eq!(stocks[0]["dividendYield"], "0.55%");
        assert_eq!(stocks[0]["eps"], "6.42");
        assert_eq!(stocks[0]["beta"], "1.30");
        assert_eq!(stocks[0]["updatedAt"], "2026-12-21T10:00:00.000Z");
        assert_eq!(stocks[0]["priceMissing"], false);
        assert_eq!(stocks[0]["rank"], 1);

        assert_eq!(stocks[1]["symbol"], "JPM");
        assert_eq!(stocks[1]["sector"], "Financial Services");
        assert_eq!(stocks[1]["changePercent"], -0.5);
        assert_eq!(stocks[1]["dividendYield"], "None");

        let (_, body) = get_json(&base, "/api/stocks?country=US&type=stock&sector=Financial%20Services").await;
        let stocks = body["stocks"].as_array().unwrap();
        assert_eq!(stocks.len(), 1);
        assert_eq!(stocks[0]["symbol"], "JPM");
        let opts = &body["filterOptions"];
        assert!(!opts["sectors"].as_array().unwrap().iter().any(|v| v == "Index Fund"));
        assert!(!opts["sectors"].as_array().unwrap().iter().any(|v| v == "Unclassified"));
        assert_eq!(opts["types"], json!(["Common Stock", "ETF"]));

        let (_, body) = get_json(&base, "/api/stocks?country=US&marketCap=Mega&sort=marketCap&dir=desc").await;
        let stocks = body["stocks"].as_array().unwrap();
        let syms: Vec<&str> = stocks.iter().map(|s| s["symbol"].as_str().unwrap()).collect();
        assert_eq!(syms, vec!["AAPL", "JPM", "SPY"]);

        let (_, body) = get_json(&base, "/api/stocks?country=US&sector=Unclassified&search=noprice").await;
        let stocks = body["stocks"].as_array().unwrap();
        assert_eq!(stocks.len(), 1);
        assert_eq!(stocks[0]["symbol"], "NOPRICE");
        assert_eq!(stocks[0]["sector"], "Unclassified");
        assert_eq!(stocks[0]["securityType"], "Stock");
        assert_eq!(stocks[0]["priceMissing"], true);
        assert_eq!(stocks[0]["priceSource"], Value::Null);
        assert_eq!(stocks[0]["updatedAt"], Value::Null);
        assert_eq!(stocks[0]["marketCapRaw"], 0);

        let (_, body) = get_json(&base, "/api/stocks?country=PK").await;
        let stocks = body["stocks"].as_array().unwrap();
        assert_eq!(stocks.len(), 1);
        assert_eq!(stocks[0]["symbol"], "LUCK");
        assert_eq!(body["source"], "jdds");

        let (_, body) = get_json(&base, "/api/stocks?country=IN&limit=100").await;
        assert_eq!(body["source"], "seed");
        assert_eq!(body["simulated"], true);
        assert_eq!(body["stocks"].as_array().unwrap().len(), 7);
        assert_eq!(body["stocks"][0]["priceMissing"], true);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
