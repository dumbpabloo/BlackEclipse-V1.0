//! Native `GET /api/asset-details` — full detail record for the stock-detail
//! overlay. Resolves any asset in JDDS (with Price), commodity/forex catalog
//! symbols, cached IndexQuote rows, and finally on-demand Yahoo chart metadata.
//!
//! Mirrors `src/app/api/asset-details/route.ts`.

use std::collections::HashMap;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::global_overview::market_currency;
use crate::index_registry::resolve_index;
use crate::journal::iso_z;
use crate::journal_trades::{iso_from_ms, now_ms};
use crate::market_feeds::{catalog_commodity, catalog_forex};
use crate::yahoo_chart::{fetch_yahoo_chart_series, yahoo_chart_candidates};

#[derive(Clone)]
struct AssetDetailsState {
    db: JddsDb,
}

pub fn build_asset_details_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/asset-details", get(get_asset_details))
        .with_state(AssetDetailsState { db })
}

fn value_from_f64(v: f64) -> Value {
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

fn opt_num(value: Option<f64>) -> Value {
    value.map(value_from_f64).unwrap_or(Value::Null)
}

fn js_num(v: f64) -> String {
    if v.fract() == 0.0 && v.abs() < 1e21 {
        format!("{v:.0}")
    } else {
        format!("{v}")
    }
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

fn opt_iso(raw: Option<String>) -> Value {
    match raw {
        Some(s) if !s.is_empty() => json!(iso_z(&s)),
        _ => Value::Null,
    }
}

fn opt_row_f64(row: &sqlx::sqlite::SqliteRow, name: &str) -> Option<f64> {
    row.try_get::<Option<f64>, _>(name).ok().flatten()
}

fn opt_row_str(row: &sqlx::sqlite::SqliteRow, name: &str) -> Option<String> {
    row.try_get::<Option<String>, _>(name).ok().flatten()
}

#[derive(Default)]
struct PriceData {
    price: Option<f64>,
    change_pct: Option<f64>,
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

struct AssetRow {
    symbol: String,
    name: String,
    market_id: String,
    sector: Option<String>,
    industry: Option<String>,
    country: Option<String>,
    security_type: Option<String>,
    asset_class: Option<String>,
    price: Option<PriceData>,
}

fn row_to_asset(row: &sqlx::sqlite::SqliteRow) -> AssetRow {
    let price = if opt_row_f64(row, "price").is_some()
        || opt_row_str(row, "priceSource").is_some()
        || opt_row_str(row, "priceUpdatedAt").is_some()
    {
        Some(PriceData {
            price: opt_row_f64(row, "price"),
            change_pct: opt_row_f64(row, "changePct"),
            market_cap: opt_row_f64(row, "marketCap"),
            volume: opt_row_f64(row, "volume"),
            pe_ratio: opt_row_f64(row, "peRatio"),
            forward_pe: opt_row_f64(row, "forwardPE"),
            dividend_yield: opt_row_f64(row, "dividendYield"),
            dividend_rate: opt_row_f64(row, "dividendRate"),
            eps: opt_row_f64(row, "eps"),
            beta: opt_row_f64(row, "beta"),
            day_high: opt_row_f64(row, "dayHigh"),
            day_low: opt_row_f64(row, "dayLow"),
            open: opt_row_f64(row, "open"),
            previous_close: opt_row_f64(row, "previousClose"),
            fifty_two_week_high: opt_row_f64(row, "fiftyTwoWeekHigh"),
            fifty_two_week_low: opt_row_f64(row, "fiftyTwoWeekLow"),
            rank: opt_row_f64(row, "rank"),
            fdv: opt_row_f64(row, "fdv"),
            circulating_supply: opt_row_f64(row, "circulatingSupply"),
            total_supply: opt_row_f64(row, "totalSupply"),
            max_supply: opt_row_f64(row, "maxSupply"),
            ath: opt_row_f64(row, "ath"),
            atl: opt_row_f64(row, "atl"),
            ath_change_pct: opt_row_f64(row, "athChangePct"),
            atl_change_pct: opt_row_f64(row, "atlChangePct"),
            source: opt_row_str(row, "priceSource"),
            updated_at: opt_row_str(row, "priceUpdatedAt"),
        })
    } else {
        None
    };
    AssetRow {
        symbol: row.try_get::<String, _>("symbol").unwrap_or_default(),
        name: row.try_get::<String, _>("name").unwrap_or_default(),
        market_id: row.try_get::<String, _>("marketId").unwrap_or_default(),
        sector: opt_row_str(row, "sector"),
        industry: opt_row_str(row, "industry"),
        country: opt_row_str(row, "country"),
        security_type: opt_row_str(row, "securityType"),
        asset_class: opt_row_str(row, "assetClass"),
        price,
    }
}

fn asset_currency(market_id: &str) -> String {
    market_currency(market_id).to_string()
}

fn nonempty(value: &Option<String>) -> Option<&str> {
    value.as_deref().filter(|s| !s.is_empty())
}

fn asset_json_from_row(best: &AssetRow) -> Value {
    let p = best.price.as_ref();
    let is_crypto = best.market_id == "CRYPTO";
    let market_id = best.market_id.clone();
    let country = nonempty(&best.country)
        .map(str::to_string)
        .unwrap_or_else(|| {
            if is_crypto {
                "CRYPTO".to_string()
            } else {
                market_id.clone()
            }
        });
    let security_type = nonempty(&best.security_type)
        .map(str::to_string)
        .unwrap_or_else(|| if is_crypto { "Crypto" } else { "Stock" }.to_string());
    let asset_class = nonempty(&best.asset_class)
        .map(str::to_string)
        .unwrap_or_else(|| if is_crypto { "Crypto" } else { "Equity" }.to_string());
    let sector = nonempty(&best.sector).unwrap_or("Other").to_string();
    let industry = nonempty(&best.industry).unwrap_or("Other").to_string();

    let price = p.and_then(|p| p.price).unwrap_or(0.0);
    let change_pct = p.and_then(|p| p.change_pct).unwrap_or(0.0);
    let volume_raw = p.and_then(|p| p.volume);
    let market_cap_raw = p.and_then(|p| p.market_cap);

    let mut asset = Map::new();
    asset.insert("symbol".into(), json!(best.symbol));
    asset.insert("name".into(), json!(best.name));
    asset.insert("sector".into(), json!(sector));
    asset.insert("industry".into(), json!(industry));
    asset.insert("country".into(), json!(country));
    asset.insert("securityType".into(), json!(security_type));
    asset.insert("assetClass".into(), json!(asset_class));
    asset.insert("marketId".into(), json!(market_id));
    asset.insert("currency".into(), json!(asset_currency(&market_id)));
    asset.insert("price".into(), value_from_f64(price));
    asset.insert("changePercent".into(), value_from_f64(change_pct));
    asset.insert(
        "volume".into(),
        json!(volume_raw
            .filter(|v| *v > 0.0)
            .map(format_vol)
            .unwrap_or_else(|| "N/A".to_string())),
    );
    asset.insert(
        "volumeRaw".into(),
        value_from_f64(volume_raw.unwrap_or(0.0)),
    );
    asset.insert(
        "marketCap".into(),
        json!(market_cap_raw
            .filter(|v| *v > 0.0)
            .map(format_cap)
            .unwrap_or_else(|| "N/A".to_string())),
    );
    asset.insert(
        "marketCapRaw".into(),
        value_from_f64(market_cap_raw.unwrap_or(0.0)),
    );
    asset.insert(
        "peRatio".into(),
        json!(p
            .and_then(|p| p.pe_ratio)
            .map(fixed2)
            .unwrap_or_else(|| "N/A".to_string())),
    );
    asset.insert(
        "forwardPE".into(),
        json!(p
            .and_then(|p| p.forward_pe)
            .map(fixed2)
            .unwrap_or_else(|| "N/A".to_string())),
    );
    asset.insert(
        "dividendYield".into(),
        json!(match p.and_then(|p| p.dividend_yield) {
            Some(v) if v > 0.0 => format!("{:.2}%", v),
            _ => "None".to_string(),
        }),
    );
    asset.insert(
        "dividendRate".into(),
        json!(p
            .and_then(|p| p.dividend_rate)
            .map(fixed2)
            .unwrap_or_else(|| "N/A".to_string())),
    );
    asset.insert(
        "eps".into(),
        json!(p
            .and_then(|p| p.eps)
            .map(fixed2)
            .unwrap_or_else(|| "N/A".to_string())),
    );
    asset.insert(
        "beta".into(),
        json!(p
            .and_then(|p| p.beta)
            .map(fixed2)
            .unwrap_or_else(|| "N/A".to_string())),
    );
    asset.insert("dayHigh".into(), opt_num(p.and_then(|p| p.day_high)));
    asset.insert("dayLow".into(), opt_num(p.and_then(|p| p.day_low)));
    asset.insert("dayOpen".into(), opt_num(p.and_then(|p| p.open)));
    asset.insert(
        "previousClose".into(),
        opt_num(p.and_then(|p| p.previous_close)),
    );
    asset.insert(
        "fiftyTwoWeekHigh".into(),
        opt_num(p.and_then(|p| p.fifty_two_week_high)),
    );
    asset.insert(
        "fiftyTwoWeekLow".into(),
        opt_num(p.and_then(|p| p.fifty_two_week_low)),
    );
    asset.insert(
        "circulatingSupply".into(),
        json!(supply_fmt(p.and_then(|p| p.circulating_supply))),
    );
    asset.insert(
        "totalSupply".into(),
        json!(supply_fmt(p.and_then(|p| p.total_supply))),
    );
    asset.insert(
        "maxSupply".into(),
        json!(supply_fmt(p.and_then(|p| p.max_supply))),
    );
    asset.insert(
        "ath".into(),
        json!(p.and_then(|p| p.ath).map(js_num).unwrap_or_else(|| "N/A".to_string())),
    );
    asset.insert(
        "atl".into(),
        json!(p.and_then(|p| p.atl).map(js_num).unwrap_or_else(|| "N/A".to_string())),
    );
    asset.insert(
        "athChangePercent".into(),
        value_from_f64(p.and_then(|p| p.ath_change_pct).unwrap_or(0.0)),
    );
    asset.insert(
        "atlChangePercent".into(),
        value_from_f64(p.and_then(|p| p.atl_change_pct).unwrap_or(0.0)),
    );
    asset.insert(
        "fdv".into(),
        json!(p
            .and_then(|p| p.fdv)
            .map(format_cap)
            .unwrap_or_else(|| "N/A".to_string())),
    );
    asset.insert(
        "source".into(),
        p.and_then(|p| nonempty(&p.source))
            .map(|s| json!(s))
            .unwrap_or(Value::Null),
    );
    asset.insert(
        "updatedAt".into(),
        opt_iso(p.and_then(|p| p.updated_at.clone())),
    );
    if let Some(rank) = p.and_then(|p| p.rank) {
        asset.insert("rank".into(), value_from_f64(rank));
    }
    if let Some(v) = p.and_then(|p| p.circulating_supply) {
        asset.insert("circulatingSupplyRaw".into(), value_from_f64(v));
    }
    if let Some(v) = p.and_then(|p| p.total_supply) {
        asset.insert("totalSupplyRaw".into(), value_from_f64(v));
    }
    if let Some(v) = p.and_then(|p| p.max_supply) {
        asset.insert("maxSupplyRaw".into(), value_from_f64(v));
    }
    Value::Object(asset)
}

fn base_asset(
    symbol: &str,
    name: &str,
    sector: &str,
    industry: &str,
    country: &str,
    security_type: &str,
    asset_class: &str,
    market_id: &str,
    currency: &str,
    price: f64,
    change_percent: f64,
    previous_close: Option<f64>,
    source: &str,
    updated_at: Value,
) -> Value {
    json!({
        "symbol": symbol,
        "name": name,
        "sector": sector,
        "industry": industry,
        "country": country,
        "securityType": security_type,
        "assetClass": asset_class,
        "marketId": market_id,
        "currency": currency,
        "price": value_from_f64(price),
        "changePercent": value_from_f64(change_percent),
        "volume": "N/A",
        "volumeRaw": 0,
        "marketCap": "N/A",
        "marketCapRaw": 0,
        "peRatio": "N/A",
        "forwardPE": "N/A",
        "dividendYield": "N/A",
        "dividendRate": "N/A",
        "eps": "N/A",
        "beta": "N/A",
        "dayHigh": null,
        "dayLow": null,
        "dayOpen": null,
        "previousClose": opt_num(previous_close),
        "fiftyTwoWeekHigh": null,
        "fiftyTwoWeekLow": null,
        "circulatingSupply": "N/A",
        "totalSupply": "N/A",
        "maxSupply": "N/A",
        "ath": "N/A",
        "atl": "N/A",
        "athChangePercent": 0,
        "atlChangePercent": 0,
        "fdv": "N/A",
        "source": source,
        "updatedAt": updated_at,
    })
}

fn rank_row(row: &AssetRow, market_hint: Option<&str>) -> i64 {
    let priced = row
        .price
        .as_ref()
        .and_then(|p| p.price)
        .map(|p| p > 0.0)
        .unwrap_or(false);
    let hint = market_hint == Some(row.market_id.as_str());
    (if priced { 4 } else { 0 }) + (if hint { 2 } else { 0 }) + (if row.market_id == "US" { 1 } else { 0 })
}

async fn lookup(
    pool: &SqlitePool,
    symbol: &str,
    market_hint: Option<&str>,
) -> Result<Value, sqlx::Error> {
    let base_sql = "SELECT a.symbol AS symbol, a.name AS name, a.marketId AS marketId, \
        a.sector AS sector, a.industry AS industry, a.country AS country, \
        a.securityType AS securityType, a.assetClass AS assetClass, \
        p.price AS price, p.changePct AS changePct, p.marketCap AS marketCap, \
        p.volume AS volume, p.peRatio AS peRatio, p.forwardPE AS forwardPE, \
        p.dividendYield AS dividendYield, p.dividendRate AS dividendRate, \
        p.eps AS eps, p.beta AS beta, p.dayHigh AS dayHigh, p.dayLow AS dayLow, \
        p.open AS open, p.previousClose AS previousClose, \
        p.fiftyTwoWeekHigh AS fiftyTwoWeekHigh, p.fiftyTwoWeekLow AS fiftyTwoWeekLow, \
        p.rank AS rank, p.fdv AS fdv, p.circulatingSupply AS circulatingSupply, \
        p.totalSupply AS totalSupply, p.maxSupply AS maxSupply, \
        p.ath AS ath, p.atl AS atl, p.athChangePct AS athChangePct, \
        p.atlChangePct AS atlChangePct, p.source AS priceSource, \
        p.updatedAt AS priceUpdatedAt \
        FROM Asset a LEFT JOIN Price p ON p.assetId = a.id \
        WHERE a.symbol = ?1 AND a.isActive = 1";
    let rows = if let Some(hint) = market_hint {
        let sql = format!("{base_sql} AND a.marketId = ?2 LIMIT 10");
        sqlx::query(&sql)
            .bind(symbol)
            .bind(hint)
            .fetch_all(pool)
            .await?
    } else {
        let sql = format!("{base_sql} LIMIT 10");
        sqlx::query(&sql).bind(symbol).fetch_all(pool).await?
    };

    if rows.is_empty() {
        // Commodity / FX catalog symbols live outside JDDS.
        let commodity = catalog_commodity(symbol);
        let forex = catalog_forex(symbol);
        if commodity.is_some() || forex.is_some() {
            let is_fx = forex.is_some() && commodity.is_none();
            let (name, industry) = match (commodity, forex) {
                (Some((_, cname, unit)), _) => (cname.to_string(), unit.to_string()),
                (None, Some((_, fname))) => (fname.to_string(), "Currency pair".to_string()),
                _ => unreachable!(),
            };
            let sector = if is_fx { "Foreign Exchange" } else { "Commodity" };
            let security_type = if is_fx { "Currency Pair" } else { "Commodity Future" };
            let asset_class = if is_fx { "FX" } else { "Commodity" };
            let market_id = if is_fx { "FX" } else { "COMMODITY" };
            let source = if is_fx { "forex" } else { "commodity" };
            return Ok(json!({
                "found": true,
                "asset": base_asset(
                    symbol, &name, sector, &industry, "GLOBAL", security_type,
                    asset_class, market_id, "USD", 0.0, 0.0, None, source,
                    json!(iso_from_ms(now_ms())),
                )
            }));
        }

        // Indices live in IndexQuote (keyed by canonical ticker + aliases).
        if let Some(def) = resolve_index(symbol) {
            let mut index_symbols: Vec<String> = Vec::new();
            if let Some(sym) = def.get("symbol").and_then(Value::as_str) {
                index_symbols.push(sym.to_uppercase());
            }
            if let Some(aliases) = def.get("aliases").and_then(Value::as_array) {
                for alias in aliases.iter().filter_map(Value::as_str) {
                    index_symbols.push(alias.to_uppercase());
                }
            }
            index_symbols.push(symbol.to_string());
            let placeholders = vec!["?"; index_symbols.len()].join(",");
            let sql = format!(
                "SELECT symbol, name, marketId, price, changePct, updatedAt FROM IndexQuote WHERE symbol IN ({placeholders}) LIMIT 1"
            );
            let mut q = sqlx::query(&sql);
            for s in &index_symbols {
                q = q.bind(s);
            }
            if let Some(idx) = q.fetch_optional(pool).await? {
                let price = opt_row_f64(&idx, "price").unwrap_or(0.0);
                if price > 0.0 {
                    let market_id = opt_row_str(&idx, "marketId").unwrap_or_else(|| "US".to_string());
                    let currency = asset_currency(&market_id);
                    let updated_at = opt_iso(opt_row_str(&idx, "updatedAt"));
                    return Ok(json!({
                        "found": true,
                        "asset": base_asset(
                            &opt_row_str(&idx, "symbol").unwrap_or_default(),
                            &opt_row_str(&idx, "name").unwrap_or_default(),
                            "Index",
                            "Index",
                            &market_id,
                            "Index",
                            "Index",
                            &market_id,
                            &currency,
                            price,
                            opt_row_f64(&idx, "changePct").unwrap_or(0.0),
                            None,
                            "index",
                            updated_at,
                        )
                    }));
                }
            }
        }

        // On-demand resolution through the Yahoo chart endpoint.
        let market = market_hint.unwrap_or("US");
        for candidate in yahoo_chart_candidates(symbol, market) {
            if let Some(chart) = fetch_yahoo_chart_series(&candidate, "1mo", "1d", None).await {
                let meta = chart.meta;
                let market_id = market_hint.unwrap_or("US");
                let name = meta
                    .long_name
                    .clone()
                    .or(meta.short_name.clone())
                    .unwrap_or_else(|| symbol.to_string());
                let currency = meta
                    .currency
                    .clone()
                    .unwrap_or_else(|| asset_currency(market_id));
                return Ok(json!({
                    "found": true,
                    "asset": base_asset(
                        symbol,
                        &name,
                        "Other",
                        "Other",
                        market_id,
                        meta.instrument_type.as_deref().unwrap_or("Unknown"),
                        "Other",
                        market_id,
                        &currency,
                        meta.price.unwrap_or(0.0),
                        meta.change_pct.unwrap_or(0.0),
                        meta.previous_close,
                        "yahoo",
                        json!(iso_from_ms(now_ms())),
                    )
                }));
            }
        }
        return Ok(json!({ "found": false }));
    }

    let parsed: Vec<AssetRow> = rows.iter().map(row_to_asset).collect();
    let mut best = 0usize;
    for i in 1..parsed.len() {
        if rank_row(&parsed[i], market_hint) > rank_row(&parsed[best], market_hint) {
            best = i;
        }
    }
    Ok(json!({ "found": true, "asset": asset_json_from_row(&parsed[best]) }))
}

async fn get_asset_details(
    State(state): State<AssetDetailsState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let symbol = query
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    let market_hint = query
        .get("market")
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty());
    if symbol.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "found": false, "error": "symbol required" })),
        )
            .into_response();
    }
    match lookup(state.db.pool(), &symbol, market_hint.as_deref()).await {
        Ok(value) => Json(value).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "found": false, "error": "lookup failed" })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-asset-details-test-{}-{}.db",
            std::process::id(),
            now_ms()
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            r#"CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, name TEXT, marketId TEXT,
               sector TEXT, industry TEXT, country TEXT, securityType TEXT, assetClass TEXT,
               isActive INTEGER DEFAULT 1)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            r#"CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL, changePct REAL,
               marketCap REAL, volume REAL, peRatio REAL, forwardPE REAL, dividendYield REAL,
               dividendRate REAL, eps REAL, beta REAL, dayHigh REAL, dayLow REAL, open REAL,
               previousClose REAL, fiftyTwoWeekHigh REAL, fiftyTwoWeekLow REAL, rank REAL,
               fdv REAL, circulatingSupply REAL, totalSupply REAL, maxSupply REAL, ath REAL,
               atl REAL, athChangePct REAL, atlChangePct REAL, source TEXT, updatedAt TEXT)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            r#"CREATE TABLE IndexQuote (id TEXT PRIMARY KEY, marketId TEXT, symbol TEXT,
               name TEXT, price REAL, change REAL, changePct REAL, updatedAt TEXT)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        (db, path)
    }

    #[tokio::test]
    async fn resolves_jdds_assets_catalogs_indices_and_validates_symbol() {
        let (db, path) = test_db().await;
        sqlx::query(
            "INSERT INTO Asset (id, symbol, name, marketId, sector, industry, country, securityType, assetClass, isActive) VALUES ('a1','AAPL','Apple Inc.','US','Technology','Consumer Electronics','US','Common Stock','Equity',1)",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO Price (assetId, price, changePct, marketCap, volume, peRatio, forwardPE, dividendYield, dividendRate, eps, beta, dayHigh, dayLow, open, previousClose, fiftyTwoWeekHigh, fiftyTwoWeekLow, circulatingSupply, totalSupply, maxSupply, ath, atl, athChangePct, atlChangePct, fdv, source, updatedAt) VALUES ('a1', 190.5, 1.25, 2950000000000, 52000000, 30.123, 28.5, 0.55, 0.96, 6.42, 1.3, 191.2, 189.1, 189.5, 188.15, 199.0, 164.0, 15000000000, 15500000000, 16000000000, 199.0, 134.0, -4.27, 42.16, 2500000000000, 'yfinance', '2026-12-21T10:00:00.000+00:00')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO IndexQuote (id, marketId, symbol, name, price, change, changePct, updatedAt) VALUES ('i1','US','^GSPC','S&P 500', 6100.5, 12.5, 0.2, '2026-12-21T10:00:00.000+00:00')",
        )
        .execute(db.pool())
        .await
        .unwrap();

        let state = AssetDetailsState { db: db.clone() };
        let mut q = HashMap::new();
        let resp = get_asset_details(State(state.clone()), Query(q.clone())).await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        q.insert("symbol".to_string(), "aapl".to_string());
        let resp = get_asset_details(State(state.clone()), Query(q)).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["found"], true);
        let asset = &json["asset"];
        assert_eq!(asset["symbol"], "AAPL");
        assert_eq!(asset["name"], "Apple Inc.");
        assert_eq!(asset["sector"], "Technology");
        assert_eq!(asset["marketId"], "US");
        assert_eq!(asset["currency"], "$");
        assert_eq!(asset["price"], 190.5);
        assert_eq!(asset["changePercent"], 1.25);
        assert_eq!(asset["volume"], "52.0M");
        assert_eq!(asset["volumeRaw"], 52000000);
        assert_eq!(asset["marketCap"], "2.95T");
        assert_eq!(asset["peRatio"], "30.12");
        assert_eq!(asset["forwardPE"], "28.50");
        assert_eq!(asset["dividendYield"], "0.55%");
        assert_eq!(asset["dividendRate"], "0.96");
        assert_eq!(asset["eps"], "6.42");
        assert_eq!(asset["beta"], "1.30");
        assert_eq!(asset["dayHigh"], 191.2);
        assert_eq!(asset["dayOpen"], 189.5);
        assert_eq!(asset["previousClose"], 188.15);
        assert_eq!(asset["fiftyTwoWeekHigh"], 199);
        assert_eq!(asset["circulatingSupply"], "15.0B");
        assert_eq!(asset["circulatingSupplyRaw"], 15000000000.0);
        assert_eq!(asset["ath"], "199");
        assert_eq!(asset["fdv"], "2.50T");
        assert_eq!(asset["source"], "yfinance");
        assert_eq!(asset["updatedAt"], "2026-12-21T10:00:00.000Z");
        assert!(asset.get("rank").is_none());

        let mut q = HashMap::new();
        q.insert("symbol".to_string(), "GC=F".to_string());
        let resp = get_asset_details(State(state.clone()), Query(q)).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        let asset = &json["asset"];
        assert_eq!(asset["name"], "Gold");
        assert_eq!(asset["sector"], "Commodity");
        assert_eq!(asset["industry"], "USD/oz");
        assert_eq!(asset["marketId"], "COMMODITY");
        assert_eq!(asset["source"], "commodity");

        let mut q = HashMap::new();
        q.insert("symbol".to_string(), "EURUSD=X".to_string());
        let resp = get_asset_details(State(state.clone()), Query(q)).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        let asset = &json["asset"];
        assert_eq!(asset["sector"], "Foreign Exchange");
        assert_eq!(asset["marketId"], "FX");
        assert_eq!(asset["source"], "forex");

        let mut q = HashMap::new();
        q.insert("symbol".to_string(), "SPX".to_string());
        let resp = get_asset_details(State(state), Query(q)).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        let asset = &json["asset"];
        assert_eq!(asset["symbol"], "^GSPC");
        assert_eq!(asset["name"], "S&P 500");
        assert_eq!(asset["sector"], "Index");
        assert_eq!(asset["price"], 6100.5);
        assert_eq!(asset["source"], "index");
        assert_eq!(asset["updatedAt"], "2026-12-21T10:00:00.000Z");

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
