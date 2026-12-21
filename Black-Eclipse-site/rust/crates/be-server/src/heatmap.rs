//! Native `GET /api/heatmap` — sector-grouped treemap data from real JDDS
//! prices (plus feed-backed FOREX/COMMODITIES treemaps from cached Yahoo
//! payloads), with optional whole-market turnover summary. Mirrors the former
//! Next route + `src/lib/heatmap.ts`.

use std::collections::HashMap;

use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::Row;

use crate::global_overview::{heatmap_country, heatmap_meta, market_currency, to_market_id};
use crate::journal_trades::{iso_from_ms, now_ms};

const DEFAULT_LIMIT: i64 = 160;
const MAX_LIMIT: i64 = 220;
const VOLUME_TOP_N: usize = 12;

#[derive(Clone)]
struct HeatmapState {
    db: JddsDb,
}

pub fn build_heatmap_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/heatmap", get(get_heatmap))
        .with_state(HeatmapState { db })
}

fn now_iso() -> String {
    iso_from_ms(now_ms())
}

fn is_feed_market(market: &str) -> bool {
    market == "FOREX" || market == "COMMODITIES"
}

/// Mirrors `parseInt(raw, 10)` + `clampInt` fallback semantics.
fn js_parse_int(raw: Option<&String>) -> Option<i64> {
    let text = raw?.trim_start();
    let bytes = text.as_bytes();
    let mut idx = 0usize;
    if idx < bytes.len() && (bytes[idx] == b'+' || bytes[idx] == b'-') {
        idx += 1;
    }
    let start_digits = idx;
    while idx < bytes.len() && bytes[idx].is_ascii_digit() {
        idx += 1;
    }
    if idx == start_digits {
        return None;
    }
    text[..idx].parse::<i64>().ok()
}

fn clamp_limit(raw: Option<&String>) -> i64 {
    match js_parse_int(raw) {
        Some(n) => n.clamp(20, MAX_LIMIT),
        None => DEFAULT_LIMIT,
    }
}

/* ------------------------------------------------------- assembly helpers */

#[derive(Clone, Debug)]
struct Priced {
    symbol: String,
    name: String,
    sector: String,
    price: f64,
    change_pct: f64,
    market_cap: f64,
    volume: f64,
    size: f64,
}

fn compress_size(size: f64, market: &str) -> f64 {
    if size <= 0.0 {
        return 0.0;
    }
    let exp = if market == "CRYPTO" { 0.5 } else { 0.75 };
    size.powf(exp)
}

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}

fn crypto_bucket(market_cap: f64) -> &'static str {
    if market_cap >= 10e9 {
        "Large Cap"
    } else if market_cap >= 1e9 {
        "Mid Cap"
    } else if market_cap >= 100e6 {
        "Small Cap"
    } else {
        "Micro Cap"
    }
}

fn commodity_sector(name: &str) -> &'static str {
    let n = name.to_lowercase();
    if ["gold", "silver", "platinum", "palladium"]
        .iter()
        .any(|k| n.contains(k))
    {
        "Precious Metals"
    } else if ["copper", "aluminum"].iter().any(|k| n.contains(k)) {
        "Base Metals"
    } else if ["oil", "brent", "gas"].iter().any(|k| n.contains(k)) {
        "Energy"
    } else if [
        "wheat", "corn", "soybean", "cattle", "coffee", "cocoa", "sugar", "cotton",
    ]
    .iter()
    .any(|k| n.contains(k))
    {
        "Agriculture"
    } else {
        "Other"
    }
}

fn fx_bucket(currency: &str) -> Option<&'static str> {
    match currency {
        "EUR" | "GBP" | "JPY" | "CHF" => Some("Majors"),
        "AUD" | "NZD" | "CAD" => Some("Commodity"),
        "CNY" | "INR" | "PKR" | "KRW" | "THB" | "IDR" | "VND" | "SGD" | "HKD" | "PHP"
        | "MYR" | "ILS" => Some("Asia"),
        "PLN" | "SEK" | "NOK" | "DKK" | "HUF" | "CZK" | "TRY" | "RUB" => Some("Europe"),
        "BRL" | "MXN" => Some("Americas"),
        "ZAR" | "EGP" | "NGN" => Some("Africa"),
        "AED" | "SAR" => Some("Middle East"),
        _ => None,
    }
}

fn empty_payload(market: &str) -> Value {
    let (index_name, _) = heatmap_meta(market);
    json!({
        "market": market,
        "country": heatmap_country(market),
        "indexName": index_name,
        "currency": market_currency(market),
        "asOf": now_iso(),
        "live": 0,
        "change": 0.0,
        "sectors": [],
        "empty": true,
    })
}

fn assemble_payload(market: &str, stocks: &[Priced]) -> Value {
    let compressed: Vec<Priced> = stocks
        .iter()
        .map(|s| {
            let mut c = s.clone();
            c.size = compress_size(s.size, market);
            c
        })
        .collect();

    let mut order: Vec<String> = Vec::new();
    let mut by_sector: HashMap<String, Vec<&Priced>> = HashMap::new();
    for s in &compressed {
        if !by_sector.contains_key(&s.sector) {
            order.push(s.sector.clone());
        }
        by_sector.entry(s.sector.clone()).or_default().push(s);
    }

    let mut total_size = 0.0_f64;
    let mut total_weighted_change = 0.0_f64;
    let mut sectors: Vec<Value> = Vec::new();
    for name in order {
        let list = by_sector.get(&name).cloned().unwrap_or_default();
        let mut cap = 0.0_f64;
        let mut raw_cap = 0.0_f64;
        let mut weighted = 0.0_f64;
        let mut sector_stocks: Vec<Value> = Vec::new();
        for s in &list {
            cap += s.size;
            raw_cap += s.market_cap;
            weighted += s.size * s.change_pct;
            sector_stocks.push(json!({
                "symbol": s.symbol,
                "name": s.name,
                "sector": name,
                "price": s.price,
                "changePct": s.change_pct,
                "marketCap": s.size,
                "rawMarketCap": s.market_cap,
                "volume": s.volume,
            }));
        }
        let change = if cap > 0.0 { weighted / cap } else { 0.0 };
        total_size += cap;
        total_weighted_change += weighted;
        sectors.push(json!({
            "name": name,
            "change": round4(change),
            "marketCap": cap,
            "rawMarketCap": raw_cap,
            "stocks": sector_stocks,
        }));
    }
    sectors.sort_by(|a, b| {
        let av = a["marketCap"].as_f64().unwrap_or(0.0);
        let bv = b["marketCap"].as_f64().unwrap_or(0.0);
        bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
    });

    let overall = if total_size > 0.0 {
        total_weighted_change / total_size
    } else {
        0.0
    };
    json!({
        "market": market,
        "country": heatmap_country(market),
        "indexName": heatmap_meta(market).0,
        "currency": market_currency(market),
        "asOf": now_iso(),
        "live": stocks.len(),
        "change": round4(overall),
        "sectors": sectors,
        "empty": stocks.is_empty(),
    })
}

/* ---------------------------------------------------------- volume summary */

struct VolumeInput {
    symbol: String,
    name: String,
    sector: String,
    price: f64,
    volume: f64,
    change_pct: f64,
}

#[derive(Clone)]
struct VolumeContributor {
    symbol: String,
    name: String,
    sector: String,
    volume: f64,
    price: f64,
    turnover: f64,
    share_pct: f64,
    change_pct: f64,
}

fn is_notional_volume(market: &str) -> bool {
    market == "CRYPTO"
}

fn turnover_for(volume: f64, price: f64, market: &str) -> f64 {
    if !(volume > 0.0) {
        return 0.0;
    }
    if is_notional_volume(market) {
        volume
    } else {
        volume * price
    }
}

fn summarize_volume(rows: &[VolumeInput], market: &str, currency: &str) -> Option<Value> {
    let with_volume: Vec<&VolumeInput> = rows
        .iter()
        .filter(|r| r.volume > 0.0 && r.price > 0.0)
        .collect();
    if with_volume.is_empty() {
        return None;
    }
    let mut contributors: Vec<VolumeContributor> = with_volume
        .iter()
        .map(|r| VolumeContributor {
            symbol: r.symbol.clone(),
            name: r.name.clone(),
            sector: r.sector.clone(),
            volume: r.volume,
            price: r.price,
            turnover: turnover_for(r.volume, r.price, market),
            share_pct: 0.0,
            change_pct: r.change_pct,
        })
        .collect();
    let total_volume: f64 = contributors.iter().map(|c| c.volume).sum();
    let turnover: f64 = contributors.iter().map(|c| c.turnover).sum();
    if !(turnover > 0.0) {
        return None;
    }
    for c in contributors.iter_mut() {
        c.share_pct = (c.turnover / turnover) * 100.0;
    }

    let mut sorted = contributors.clone();
    sorted.sort_by(|a, b| {
        b.turnover
            .partial_cmp(&a.turnover)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let top: Vec<Value> = sorted
        .iter()
        .take(VOLUME_TOP_N)
        .map(|c| {
            json!({
                "symbol": c.symbol,
                "name": c.name,
                "sector": c.sector,
                "volume": c.volume,
                "price": c.price,
                "turnover": c.turnover,
                "sharePct": c.share_pct,
                "changePct": c.change_pct,
            })
        })
        .collect();

    let mut values: Vec<f64> = sorted.iter().map(|c| c.turnover).collect();
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = values.len() / 2;
    let median_turnover = if values.len() % 2 == 0 {
        (values[mid - 1] + values[mid]) / 2.0
    } else {
        values[mid]
    };

    let top10_share: f64 = sorted.iter().take(10).map(|c| c.share_pct).sum();
    let hhi: f64 = contributors
        .iter()
        .map(|c| c.share_pct * c.share_pct)
        .sum();

    let bands: [(&str, f64); 4] = [
        ("Dominant (≥10%)", 0.10),
        ("Major (2–10%)", 0.02),
        ("Notable (0.5–2%)", 0.005),
        ("Minor (<0.5%)", 0.0),
    ];
    let tiers: Vec<Value> = bands
        .iter()
        .enumerate()
        .map(|(i, (label, min_share))| {
            let upper = if i == 0 {
                f64::INFINITY
            } else {
                bands[i - 1].1
            };
            let members: Vec<&VolumeContributor> = contributors
                .iter()
                .filter(|c| {
                    let f = c.turnover / turnover;
                    f >= *min_share && f < upper
                })
                .collect();
            let band_turnover: f64 = members.iter().map(|c| c.turnover).sum();
            json!({
                "label": label,
                "minShare": min_share,
                "count": members.len(),
                "turnover": band_turnover,
                "sharePct": (band_turnover / turnover) * 100.0,
            })
        })
        .collect();

    Some(json!({
        "unit": if is_notional_volume(market) { "notional" } else { "shares" },
        "currency": currency,
        "instruments": contributors.len(),
        "marketAssets": rows.len(),
        "totalVolume": total_volume,
        "turnover": turnover,
        "averageTurnover": turnover / contributors.len() as f64,
        "medianTurnover": median_turnover,
        "maxTurnover": sorted.first().map(|c| c.turnover).unwrap_or(0.0),
        "top": top,
        "top10SharePct": top10_share,
        "hhi": hhi,
        "tiers": tiers,
    }))
}

/* --------------------------------------------------------- feed heatmap */

struct FeedQuote {
    symbol: String,
    name: String,
    price: f64,
    change_pct: f64,
    found: bool,
    base: Option<String>,
    quote: Option<String>,
}

fn parse_feed_quotes(raw: &str, market: &str) -> Vec<FeedQuote> {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let key = if market == "FOREX" { "pairs" } else { "commodities" };
    let Some(arr) = value.get(key).and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|q| {
            let obj = q.as_object()?;
            let str_field = |name: &str| obj.get(name).and_then(Value::as_str).map(str::to_string);
            Some(FeedQuote {
                symbol: str_field("symbol")?,
                name: str_field("name").unwrap_or_default(),
                price: obj.get("price").and_then(Value::as_f64).unwrap_or(0.0),
                change_pct: obj.get("changePct").and_then(Value::as_f64).unwrap_or(0.0),
                found: obj.get("found").and_then(Value::as_bool).unwrap_or(false),
                base: str_field("base"),
                quote: str_field("quote"),
            })
        })
        .collect()
}

async fn build_feed_heatmap(db: &JddsDb, market: &str, limit: i64) -> Value {
    let key = if market == "FOREX" {
        "api_cache:forex"
    } else {
        "api_cache:commodities"
    };
    let quotes = match sqlx::query("SELECT value FROM SystemConfig WHERE key = ?1")
        .bind(key)
        .fetch_optional(db.pool())
        .await
    {
        Ok(Some(row)) => {
            let value: Option<String> = row.get("value");
            value
                .as_deref()
                .map(|raw| parse_feed_quotes(raw, market))
                .unwrap_or_default()
        }
        _ => Vec::new(),
    };

    let mut priced: Vec<Priced> = Vec::new();
    for q in quotes.into_iter().filter(|q| q.found && q.price > 0.0) {
        let sector = if market == "FOREX" {
            let fx_leg = if q.base.as_deref() == Some("USD") {
                q.quote.clone().unwrap_or_default()
            } else {
                q.base.clone().unwrap_or_default()
            };
            fx_bucket(&fx_leg)
                .or_else(|| fx_bucket(q.base.as_deref().unwrap_or("")))
                .or_else(|| fx_bucket(q.quote.as_deref().unwrap_or("")))
                .unwrap_or("Other")
        } else {
            commodity_sector(&q.name)
        };
        let size = if market == "FOREX" { 1.0 } else { q.price };
        let symbol = if market == "FOREX" {
            q.symbol.replacen("=X", "", 1)
        } else {
            q.symbol.replacen("=F", "", 1)
        };
        priced.push(Priced {
            symbol,
            name: q.name,
            sector: sector.to_string(),
            price: q.price,
            change_pct: q.change_pct,
            market_cap: 0.0,
            volume: q.price,
            size,
        });
        if priced.len() as i64 >= limit {
            break;
        }
    }
    assemble_payload(market, &priced)
}

/* ------------------------------------------------------------ equity DB */

struct AssetRow {
    symbol: String,
    name: String,
    sector: Option<String>,
    price: f64,
    change_pct: f64,
    market_cap: Option<f64>,
    volume: Option<f64>,
}

fn row_to_asset(row: &sqlx::sqlite::SqliteRow) -> AssetRow {
    AssetRow {
        symbol: row.get("symbol"),
        name: row.get("name"),
        sector: row.get("sector"),
        price: row.get::<Option<f64>, _>("price_val").unwrap_or(0.0),
        change_pct: row.get::<Option<f64>, _>("change_pct").unwrap_or(0.0),
        market_cap: row.get("market_cap"),
        volume: row.get("volume"),
    }
}

async fn build_equity_heatmap(
    db: &JddsDb,
    market: &str,
    limit: i64,
    with_volume: bool,
) -> Result<Value, String> {
    let pool = db.pool();
    let equity_filter = if market == "CRYPTO" {
        ""
    } else {
        " AND (a.securityType IS NULL OR a.securityType LIKE '%Stock%')"
    };

    let rows_sql = format!(
        "SELECT a.symbol AS symbol, a.name AS name, a.sector AS sector, \
                p.price AS price_val, p.changePct AS change_pct, \
                p.marketCap AS market_cap, p.volume AS volume \
         FROM Asset a JOIN Price p ON p.assetId = a.id \
         WHERE a.marketId = ?1 AND a.isActive = 1{equity_filter} \
         ORDER BY (p.marketCap IS NULL) ASC, p.marketCap DESC, \
                  (p.volume IS NULL) ASC, p.volume DESC LIMIT ?2"
    );
    let rows = sqlx::query(&rows_sql)
        .bind(market)
        .bind(limit * 4)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut priced: Vec<Priced> = Vec::new();
    for row in rows {
        let r = row_to_asset(&row);
        if !(r.price > 0.0) {
            continue;
        }
        let market_cap = r.market_cap.filter(|v| *v > 0.0).unwrap_or(0.0);
        let volume = r.volume.filter(|v| *v > 0.0).unwrap_or(0.0);
        let size = if market_cap > 0.0 { market_cap } else { volume };
        if size <= 0.0 {
            continue;
        }
        let raw_sector = r.sector.filter(|s| !s.is_empty() && s != "Other");
        let sector = if market == "CRYPTO" {
            raw_sector.unwrap_or_else(|| crypto_bucket(market_cap).to_string())
        } else {
            raw_sector.unwrap_or_else(|| "Other".to_string())
        };
        priced.push(Priced {
            symbol: r.symbol,
            name: r.name,
            sector,
            price: r.price,
            change_pct: r.change_pct,
            market_cap,
            volume,
            size,
        });
    }
    priced.sort_by(|a, b| {
        b.size
            .partial_cmp(&a.size)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let take = priced.len().min(limit as usize);
    priced.truncate(take);
    let mut payload = assemble_payload(market, &priced);

    if with_volume {
        let volume_sql = format!(
            "SELECT a.symbol AS symbol, a.name AS name, a.sector AS sector, \
                    p.price AS price_val, p.volume AS volume, p.changePct AS change_pct, \
                    NULL AS market_cap \
             FROM Asset a JOIN Price p ON p.assetId = a.id \
             WHERE a.marketId = ?1 AND a.isActive = 1{equity_filter}"
        );
        let volume_rows = sqlx::query(&volume_sql)
            .bind(market)
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;
        let mut inputs: Vec<VolumeInput> = Vec::new();
        for row in volume_rows {
            let r = row_to_asset(&row);
            if !(r.price > 0.0) {
                continue;
            }
            inputs.push(VolumeInput {
                symbol: r.symbol,
                name: r.name,
                sector: r.sector.unwrap_or_else(|| "Other".to_string()),
                price: r.price,
                volume: r.volume.unwrap_or(0.0),
                change_pct: r.change_pct,
            });
        }
        if let Some(summary) = summarize_volume(&inputs, market, market_currency(market)) {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("volume".to_string(), summary);
            }
        }
    }
    Ok(payload)
}

async fn get_heatmap(
    State(state): State<HeatmapState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let raw_market = params
        .get("market")
        .filter(|m| !m.is_empty())
        .cloned()
        .unwrap_or_else(|| "US".to_string())
        .to_uppercase();
    let market = to_market_id(&raw_market);
    let limit = clamp_limit(params.get("limit"));
    let with_volume = params.get("volume").map(|v| v == "1").unwrap_or(false);

    if is_feed_market(&market) {
        let payload = build_feed_heatmap(&state.db, &market, limit).await;
        return Json(payload).into_response();
    }
    match build_equity_heatmap(&state.db, &market, limit, with_volume).await {
        Ok(payload) => Json(payload).into_response(),
        Err(err) => {
            tracing::error!(error = %err, "heatmap GET error");
            Json(empty_payload(&market)).into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn sample(symbol: &str, sector: &str, cap: f64, change: f64) -> Priced {
        Priced {
            symbol: symbol.to_string(),
            name: symbol.to_string(),
            sector: sector.to_string(),
            price: 10.0,
            change_pct: change,
            market_cap: cap,
            volume: 100.0,
            size: cap,
        }
    }

    #[test]
    fn parse_int_and_limit_match_js() {
        assert_eq!(js_parse_int(Some(&"160".to_string())), Some(160));
        assert_eq!(js_parse_int(Some(&" 12abc".to_string())), Some(12));
        assert_eq!(js_parse_int(Some(&"abc".to_string())), None);
        assert_eq!(clamp_limit(Some(&"5".to_string())), 20);
        assert_eq!(clamp_limit(Some(&"999".to_string())), MAX_LIMIT);
        assert_eq!(clamp_limit(None), DEFAULT_LIMIT);
        assert_eq!(clamp_limit(Some(&"not-a-number".to_string())), DEFAULT_LIMIT);
    }

    #[test]
    fn assembles_sectors_with_compressed_sizes_and_weighted_change() {
        let stocks = vec![
            sample("BK", "Banks", 4.0, 2.0),
            sample("BK2", "Banks", 1.0, -2.0),
            sample("TECH", "Tech", 9.0, 4.0),
        ];
        let payload = assemble_payload("US", &stocks);
        assert_eq!(payload["market"], "US");
        assert_eq!(payload["country"], "United States");
        assert_eq!(payload["indexName"], "S&P 500");
        assert_eq!(payload["currency"], "$");
        assert_eq!(payload["live"], 3);
        assert_eq!(payload["empty"], false);
        let sectors = payload["sectors"].as_array().unwrap();
        assert_eq!(sectors.len(), 2);
        // sqrt/0.75 compression keeps Tech (9^.75) above Banks (4^.75 + 1).
        assert_eq!(sectors[0]["name"], "Tech");
        let tech_stock = &sectors[0]["stocks"][0];
        assert_eq!(tech_stock["marketCap"], 9.0_f64.powf(0.75));
        assert_eq!(tech_stock["rawMarketCap"], 9.0);
        let banks = &sectors[1];
        let bank_cap = 4.0_f64.powf(0.75) + 1.0;
        let expected_change = (4.0_f64.powf(0.75) * 2.0 + 1.0 * -2.0) / bank_cap;
        assert!((banks["change"].as_f64().unwrap() - round4(expected_change)).abs() < 1e-9);

        let empty = assemble_payload("PK", &[]);
        assert_eq!(empty["empty"], true);
        assert_eq!(empty["country"], "Pakistan");
        assert_eq!(empty["indexName"], "KSE 100");
        assert_eq!(empty["currency"], "PKR");
    }

    #[test]
    fn crypto_sectors_bucket_other_and_compress_with_sqrt() {
        assert_eq!(crypto_bucket(11e9), "Large Cap");
        assert_eq!(crypto_bucket(2e9), "Mid Cap");
        assert_eq!(crypto_bucket(200e6), "Small Cap");
        assert_eq!(crypto_bucket(1e6), "Micro Cap");
        assert_eq!(compress_size(16.0, "CRYPTO"), 4.0);
        assert_eq!(compress_size(0.0, "US"), 0.0);
    }

    #[test]
    fn summarize_volume_medians_hhi_and_tiers() {
        let rows = vec![
            VolumeInput { symbol: "A".into(), name: "A".into(), sector: "S".into(), price: 10.0, volume: 10.0, change_pct: 1.0 },
            VolumeInput { symbol: "B".into(), name: "B".into(), sector: "S".into(), price: 10.0, volume: 5.0, change_pct: 2.0 },
            VolumeInput { symbol: "C".into(), name: "C".into(), sector: "S".into(), price: 10.0, volume: 5.0, change_pct: 3.0 },
            VolumeInput { symbol: "D".into(), name: "D".into(), sector: "S".into(), price: 10.0, volume: 0.0, change_pct: 4.0 },
        ];
        let summary = summarize_volume(&rows, "US", "$").unwrap();
        assert_eq!(summary["unit"], "shares");
        assert_eq!(summary["instruments"], 3);
        assert_eq!(summary["marketAssets"], 4);
        assert_eq!(summary["totalVolume"], 20.0);
        assert_eq!(summary["turnover"], 200.0);
        assert_eq!(summary["medianTurnover"], 50.0);
        assert_eq!(summary["maxTurnover"], 100.0);
        assert_eq!(summary["top"][0]["symbol"], "A");
        assert_eq!(summary["top"][0]["sharePct"], 50.0);
        // 50% share -> HHI = 2500 + 625 + 625 = 3750.
        assert_eq!(summary["hhi"], 3750.0);
        assert_eq!(summary["top10SharePct"], 100.0);
        let tiers = summary["tiers"].as_array().unwrap();
        assert_eq!(tiers[0]["label"], "Dominant (≥10%)");
        assert_eq!(tiers[0]["count"], 3);
        assert_eq!(tiers[0]["sharePct"], 100.0);
        assert_eq!(tiers[1]["count"], 0);

        // Crypto volume is already quote notional: no price multiplication.
        let crypto = vec![VolumeInput {
            symbol: "BTC".into(),
            name: "Bitcoin".into(),
            sector: "L1".into(),
            price: 100.0,
            volume: 7.0,
            change_pct: 0.0,
        }];
        let c = summarize_volume(&crypto, "CRYPTO", "$").unwrap();
        assert_eq!(c["unit"], "notional");
        assert_eq!(c["turnover"], 7.0);

        // No positive volume -> null (UNAVAILABLE, never zeroed).
        let zero = vec![VolumeInput {
            symbol: "Z".into(),
            name: "Z".into(),
            sector: "S".into(),
            price: 5.0,
            volume: 0.0,
            change_pct: 0.0,
        }];
        assert!(summarize_volume(&zero, "US", "$").is_none());
    }

    #[tokio::test]
    async fn equity_heatmap_filters_equity_and_adds_volume_summary() {
        let path = std::env::temp_dir().join(format!(
            "be-heatmap-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, name TEXT, marketId TEXT, sector TEXT, securityType TEXT, isActive INTEGER)",
            "CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL, changePct REAL, marketCap REAL, volume REAL)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        for sql in [
            "INSERT INTO Asset VALUES ('a1','AAA','Alpha','US','Tech','Common Stock',1)",
            "INSERT INTO Asset VALUES ('a2','BBB','Beta','US','Banks','Common Stock',1)",
            "INSERT INTO Asset VALUES ('a3','ETF','Fund','US','Other','ETF',1)",
            "INSERT INTO Asset VALUES ('a4','CCC','Gamma','US','Energy','Common Stock',1)",
            "INSERT INTO Price VALUES ('a1',10.0,1.0,100.0,5.0)",
            "INSERT INTO Price VALUES ('a2',20.0,-1.0,50.0,10.0)",
            "INSERT INTO Price VALUES ('a3',5.0,0.0,999.0,100.0)",
            "INSERT INTO Price VALUES ('a4',1.0,0.0,0.0,0.0)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        let payload = build_equity_heatmap(&db, "US", 160, true).await.unwrap();
        assert_eq!(payload["live"], 2);
        let symbols: Vec<&str> = payload["sectors"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|s| s["stocks"].as_array().unwrap())
            .map(|s| s["symbol"].as_str().unwrap())
            .collect();
        assert!(symbols.contains(&"AAA"));
        assert!(symbols.contains(&"BBB"));
        assert!(!symbols.contains(&"ETF"));
        let volume = &payload["volume"];
        assert_eq!(volume["instruments"], 2);
        assert_eq!(volume["turnover"], 10.0 * 5.0 + 20.0 * 10.0);

        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn parses_feed_quotes_and_sectors() {
        let raw = json!({
            "pairs": [
                {"symbol": "EURUSD=X", "name": "Euro / US Dollar", "price": 1.1, "changePct": 0.2, "found": true, "base": "EUR", "quote": "USD"},
                {"symbol": "XAUUSD=X", "name": "Gold / US Dollar", "price": 0, "changePct": 0, "found": false, "base": "XAU", "quote": "USD"}
            ]
        })
        .to_string();
        let quotes = parse_feed_quotes(&raw, "FOREX");
        assert_eq!(quotes.len(), 2);
        assert_eq!(quotes[0].symbol, "EURUSD=X");
        assert_eq!(quotes[0].price, 1.1);
        assert!(quotes[0].found);
        assert!(!quotes[1].found);

        assert_eq!(commodity_sector("Gold"), "Precious Metals");
        assert_eq!(commodity_sector("Brent Crude Oil"), "Energy");
        assert_eq!(commodity_sector("Wheat"), "Agriculture");
        assert_eq!(commodity_sector("Copper"), "Base Metals");
        assert_eq!(commodity_sector("Mystery"), "Other");
        assert_eq!(fx_bucket("EUR"), Some("Majors"));
        assert_eq!(fx_bucket("PKR"), Some("Asia"));
        assert_eq!(fx_bucket("ZZZ"), None);
    }
}
