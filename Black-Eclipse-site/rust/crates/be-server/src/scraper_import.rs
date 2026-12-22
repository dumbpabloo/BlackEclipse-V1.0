//! Native `POST /api/scraper/import` — import historical/old prices from a CSV
//! payload. Mirrors `src/lib/scraper/csv.ts`, `seedUniverse`, the shard seeds in
//! `src/lib/scraper/markets.ts` and the former Next route.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::guard;
use crate::journal_trades::{iso_now, new_id};

const MAX_CSV_BYTES: usize = 5 * 1024 * 1024;

#[derive(Clone)]
struct ScraperImportState {
    db: JddsDb,
}

pub fn build_scraper_import_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/scraper/import", post(post_import))
        .with_state(ScraperImportState { db })
}

/* ------------------------------------------------------------ rate limit */

fn rate_buckets() -> &'static Mutex<HashMap<String, Vec<Instant>>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, Vec<Instant>>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn check_rate(key: &str, limit: usize, window: Duration) -> Result<(), u64> {
    let now = Instant::now();
    let mut map = rate_buckets().lock().unwrap_or_else(|e| e.into_inner());
    let entries = map.entry(key.to_string()).or_default();
    entries.retain(|t| now.duration_since(*t) < window);
    if entries.len() >= limit {
        let oldest = entries.iter().min().copied().unwrap_or(now);
        let remaining = window
            .saturating_sub(now.duration_since(oldest))
            .as_millis() as u64;
        return Err(((remaining + 999) / 1000).max(1));
    }
    entries.push(now);
    Ok(())
}

fn client_key(headers: &HeaderMap) -> String {
    if let Some(v) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = v.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
            return first.to_string();
        }
    }
    if let Some(v) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let t = v.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("unknown");
    if let Some(tab) = headers.get("x-be-client").and_then(|v| v.to_str().ok()) {
        if (8..=64).contains(&tab.len())
            && tab.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return format!("{host}:{tab}");
        }
    }
    if host.is_empty() {
        "unknown".to_string()
    } else {
        host.to_string()
    }
}

/* ------------------------------------------------------------ CSV parser */

#[derive(Clone, Debug, Default, PartialEq)]
struct CsvRow {
    symbol: String,
    name: Option<String>,
    price: Option<f64>,
    change_pct: Option<f64>,
    volume: Option<f64>,
    market_cap: Option<f64>,
}

fn header_alias(normalized: &str) -> Option<&'static str> {
    match normalized {
        "symbol" | "ticker" | "code" => Some("symbol"),
        "name" | "company" => Some("name"),
        "price" | "last" | "close" | "last price" => Some("price"),
        "change" | "changepct" | "change pct" | "chg%" => Some("changePct"),
        "volume" | "vol" => Some("volume"),
        "marketcap" | "market cap" | "mktcap" => Some("marketCap"),
        _ => None,
    }
}

fn normalize_header(h: &str) -> String {
    let lower = h.trim().to_lowercase();
    let mut out = String::new();
    let mut prev_space = false;
    for ch in lower.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
            }
            prev_space = true;
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    out
}

fn split_csv_line(line: &str, delimiter: char) -> Vec<String> {
    let chars: Vec<char> = line.chars().collect();
    let mut cells = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut i = 0usize;
    while i < chars.len() {
        let ch = chars[i];
        if in_quotes {
            if ch == '"' {
                if i + 1 < chars.len() && chars[i + 1] == '"' {
                    cur.push('"');
                    i += 1;
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(ch);
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == delimiter {
            cells.push(cur);
            cur = String::new();
        } else {
            cur.push(ch);
        }
        i += 1;
    }
    cells.push(cur);
    cells
}

/// Mirrors `parseNumber`: strip `$`/`,`, then parseFloat-style prefix parsing.
fn parse_number(raw: &str) -> Option<f64> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| *c != '$' && *c != ',')
        .collect::<String>()
        .trim()
        .to_string();
    if cleaned.is_empty() {
        return None;
    }
    let chars: Vec<char> = cleaned.chars().collect();
    let mut i = 0usize;
    if i < chars.len() && (chars[i] == '+' || chars[i] == '-') {
        i += 1;
    }
    let mut digits = 0usize;
    while i < chars.len() && chars[i].is_ascii_digit() {
        i += 1;
        digits += 1;
    }
    if i < chars.len() && chars[i] == '.' {
        i += 1;
        while i < chars.len() && chars[i].is_ascii_digit() {
            i += 1;
            digits += 1;
        }
    }
    if digits == 0 {
        return None;
    }
    // Optional exponent.
    if i < chars.len() && (chars[i] == 'e' || chars[i] == 'E') {
        let e_start = i;
        i += 1;
        if i < chars.len() && (chars[i] == '+' || chars[i] == '-') {
            i += 1;
        }
        let exp_digits_start = i;
        while i < chars.len() && chars[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_digits_start {
            i = e_start;
        }
    }
    let prefix: String = chars[..i].iter().collect();
    prefix.parse::<f64>().ok().filter(|n| n.is_finite())
}

fn parse_csv(text: &str) -> Vec<CsvRow> {
    let lines: Vec<String> = text
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line).trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    if lines.is_empty() {
        return Vec::new();
    }
    let delimiter = if lines[0].contains('\t') { '\t' } else { ',' };
    let first_cells: Vec<String> = split_csv_line(&lines[0], delimiter)
        .iter()
        .map(|c| normalize_header(c))
        .collect();
    let has_header = first_cells
        .iter()
        .any(|c| header_alias(c).is_some());
    let data_lines = if has_header { &lines[1..] } else { &lines[..] };

    let mut rows = Vec::new();
    for line in data_lines {
        let cells: Vec<String> = split_csv_line(line, delimiter)
            .into_iter()
            .map(|c| c.trim().to_string())
            .collect();
        let mut row = CsvRow::default();
        if has_header {
            for (idx, cell) in cells.iter().enumerate() {
                let Some(key) = first_cells.get(idx).and_then(|h| header_alias(h)) else {
                    continue;
                };
                if cell.is_empty() {
                    continue;
                }
                match key {
                    "symbol" => row.symbol = cell.clone(),
                    "name" => row.name = Some(cell.clone()),
                    "price" => row.price = parse_number(cell),
                    "changePct" => row.change_pct = parse_number(cell),
                    "volume" => row.volume = parse_number(cell),
                    "marketCap" => row.market_cap = parse_number(cell),
                    _ => {}
                }
            }
        } else {
            row.symbol = cells.first().cloned().unwrap_or_default();
            if let Some(name) = cells.get(1).filter(|s| !s.is_empty()) {
                row.name = Some(name.clone());
            }
            row.price = cells.get(2).and_then(|c| parse_number(c));
            row.change_pct = cells.get(3).and_then(|c| parse_number(c));
            row.volume = cells.get(4).and_then(|c| parse_number(c));
            row.market_cap = cells.get(5).and_then(|c| parse_number(c));
        }
        if !row.symbol.is_empty() {
            rows.push(row);
        }
    }
    rows
}

/* ------------------------------------------------------------ seed universe */

struct SeedSymbol {
    symbol: &'static str,
    name: &'static str,
    sector: Option<&'static str>,
    industry: Option<&'static str>,
    security_type: Option<&'static str>,
}

struct MarketSeed {
    id: &'static str,
    country: &'static str,
    exchange: &'static str,
    timezone: &'static str,
    open_hour: i64,
    close_hour: i64,
    is_crypto: bool,
    symbols: &'static [SeedSymbol],
}

macro_rules! sym {
    ($symbol:expr, $name:expr, $sector:expr, $industry:expr) => {
        SeedSymbol {
            symbol: $symbol,
            name: $name,
            sector: Some($sector),
            industry: Some($industry),
            security_type: None,
        }
    };
    ($symbol:expr, $name:expr, $sector:expr, $industry:expr, $type:expr) => {
        SeedSymbol {
            symbol: $symbol,
            name: $name,
            sector: Some($sector),
            industry: Some($industry),
            security_type: Some($type),
        }
    };
}

const MARKET_SEEDS: &[MarketSeed] = &[
    MarketSeed {
        id: "US",
        country: "US",
        exchange: "NYSE/NASDAQ",
        timezone: "America/New_York",
        open_hour: 9,
        close_hour: 16,
        is_crypto: false,
        symbols: &[
            sym!("SPY", "SPDR S&P 500 ETF Trust", "Index Fund", "Broad Market", "ETF"),
            sym!("QQQ", "Invesco QQQ Trust", "Index Fund", "Large Growth", "ETF"),
            sym!("IWM", "iShares Russell 2000 ETF", "Index Fund", "Small Blend", "ETF"),
            sym!("DIA", "SPDR Dow Jones Industrial Average ETF", "Index Fund", "Large Value", "ETF"),
            sym!("VTI", "Vanguard Total Stock Market ETF", "Index Fund", "Broad Market", "ETF"),
            sym!("VOO", "Vanguard S&P 500 ETF", "Index Fund", "Broad Market", "ETF"),
            sym!("AAPL", "Apple Inc.", "Technology", "Consumer Electronics"),
            sym!("MSFT", "Microsoft Corp.", "Technology", "Software - Infrastructure"),
            sym!("NVDA", "NVIDIA Corp.", "Technology", "Semiconductors"),
            sym!("TSLA", "Tesla Inc.", "Consumer Discretionary", "Auto Manufacturers"),
            sym!("AMZN", "Amazon.com Inc.", "Consumer Discretionary", "Internet Retail"),
            sym!("META", "Meta Platforms", "Communication Services", "Internet Content"),
            sym!("GOOGL", "Alphabet Inc.", "Communication Services", "Internet Content"),
            sym!("GOOG", "Alphabet Inc. (Class C)", "Communication Services", "Internet Content"),
            sym!("BRK.B", "Berkshire Hathaway", "Financials", "Insurance"),
            sym!("LLY", "Eli Lilly", "Healthcare", "Drug Manufacturers"),
            sym!("AVGO", "Broadcom", "Technology", "Semiconductors"),
            sym!("JPM", "JPMorgan Chase & Co.", "Financials", "Diversified Banks"),
            sym!("V", "Visa Inc.", "Financials", "Credit Services"),
            sym!("JNJ", "Johnson & Johnson", "Healthcare", "Drug Manufacturers"),
            sym!("XOM", "Exxon Mobil", "Energy", "Oil & Gas"),
            sym!("WMT", "Walmart", "Consumer Staples", "Discount Stores"),
            sym!("MA", "Mastercard", "Financials", "Credit Services"),
            sym!("PG", "Procter & Gamble", "Consumer Staples", "Household Products"),
            sym!("UNH", "UnitedHealth Group", "Healthcare", "Healthcare Plans"),
            sym!("HD", "Home Depot", "Consumer Discretionary", "Home Improvement"),
            sym!("ORCL", "Oracle", "Technology", "Software - Infrastructure"),
            sym!("COST", "Costco Wholesale", "Consumer Staples", "Discount Stores"),
            sym!("MRK", "Merck & Co.", "Healthcare", "Drug Manufacturers"),
            sym!("ABBV", "AbbVie", "Healthcare", "Drug Manufacturers"),
            sym!("BAC", "Bank of America", "Financials", "Diversified Banks"),
            sym!("KO", "Coca-Cola", "Consumer Staples", "Beverages"),
            sym!("PEP", "PepsiCo", "Consumer Staples", "Beverages"),
            sym!("CSCO", "Cisco Systems", "Technology", "Communication Equipment"),
            sym!("MCD", "McDonald's", "Consumer Discretionary", "Restaurants"),
            sym!("AMD", "Advanced Micro Devices", "Technology", "Semiconductors"),
            sym!("CRM", "Salesforce", "Technology", "Software - Application"),
            sym!("ADBE", "Adobe", "Technology", "Software - Infrastructure"),
            sym!("NFLX", "Netflix", "Communication Services", "Entertainment"),
            sym!("TMO", "Thermo Fisher Scientific", "Healthcare", "Diagnostics"),
            sym!("ACN", "Accenture", "Technology", "Information Technology Services"),
            sym!("CVX", "Chevron", "Energy", "Oil & Gas"),
            sym!("DIS", "Walt Disney", "Communication Services", "Entertainment"),
            sym!("WFC", "Wells Fargo", "Financials", "Diversified Banks"),
            sym!("ABT", "Abbott Laboratories", "Healthcare", "Medical Devices"),
            sym!("DHR", "Danaher", "Healthcare", "Diagnostics"),
            sym!("INTC", "Intel", "Technology", "Semiconductors"),
            sym!("CMCSA", "Comcast", "Communication Services", "Entertainment"),
            sym!("PFE", "Pfizer", "Healthcare", "Drug Manufacturers"),
            sym!("VZ", "Verizon", "Communication Services", "Telecom"),
            sym!("T", "AT&T", "Communication Services", "Telecom"),
            sym!("QCOM", "Qualcomm", "Technology", "Semiconductors"),
            sym!("NKE", "Nike", "Consumer Discretionary", "Apparel"),
            sym!("TXN", "Texas Instruments", "Technology", "Semiconductors"),
            sym!("CAT", "Caterpillar", "Industrials", "Farm Machinery"),
            sym!("GE", "GE Aerospace", "Industrials", "Aerospace & Defense"),
        ],
    },
    MarketSeed {
        id: "PK",
        country: "PK",
        exchange: "PSX",
        timezone: "Asia/Karachi",
        open_hour: 9,
        close_hour: 15,
        is_crypto: false,
        symbols: &[
            sym!("LUCK", "Lucky Cement", "Materials", "Construction Materials"),
            sym!("HUBC", "Hub Power Company", "Utilities", "Electric Utilities"),
            sym!("ENGRO", "Engro Corporation", "Materials", "Fertilizers"),
            sym!("FFC", "Fauji Fertilizer", "Materials", "Fertilizers"),
            sym!("OGDC", "Oil & Gas Development", "Energy", "Oil & Gas"),
            sym!("SYS", "Systems Limited", "Technology", "Software"),
            sym!("MCB", "MCB Bank", "Financials", "Banks"),
            sym!("MARI", "Mari Petroleum", "Energy", "Oil & Gas"),
        ],
    },
    MarketSeed {
        id: "IN",
        country: "IN",
        exchange: "NSE",
        timezone: "Asia/Kolkata",
        open_hour: 9,
        close_hour: 15,
        is_crypto: false,
        symbols: &[
            sym!("RELIANCE", "Reliance Industries", "Energy", "Conglomerate"),
            sym!("TCS", "Tata Consultancy Services", "Technology", "IT Services"),
            sym!("HDFCBANK", "HDFC Bank", "Financials", "Banks"),
            sym!("INFY", "Infosys", "Technology", "IT Services"),
            sym!("TATAMOTORS", "Tata Motors", "Consumer Discretionary", "Autos"),
            sym!("ITC", "ITC Limited", "Consumer Staples", "Tobacco/Agri"),
            sym!("ICICIBANK", "ICICI Bank", "Financials", "Banks"),
        ],
    },
    MarketSeed {
        id: "CRYPTO",
        country: "CRYPTO",
        exchange: "Global",
        timezone: "UTC",
        open_hour: 0,
        close_hour: 24,
        is_crypto: true,
        symbols: &[
            sym!("BTC", "Bitcoin", "Layer 1", "Layer 1"),
            sym!("ETH", "Ethereum", "Layer 1", "Layer 1"),
            sym!("SOL", "Solana", "Layer 1", "Layer 1"),
            sym!("BNB", "BNB", "Layer 1", "Layer 1"),
            sym!("XRP", "Ripple", "Payments", "Payments"),
            sym!("DOGE", "Dogecoin", "Meme", "Meme"),
            sym!("ADA", "Cardano", "Layer 1", "Layer 1"),
            sym!("AVAX", "Avalanche", "Layer 1", "Layer 1"),
        ],
    },
];

pub(crate) async fn seed_universe(pool: &SqlitePool, markets: &[String]) -> Result<(), String> {
    for seed in MARKET_SEEDS {
        if !markets.iter().any(|m| m == seed.id) {
            continue;
        }
        let existing = sqlx::query("SELECT id FROM Market WHERE id = ?1 LIMIT 1")
            .bind(seed.id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;
        if existing.is_some() {
            sqlx::query("UPDATE Market SET enabled = 1 WHERE id = ?1")
                .bind(seed.id)
                .execute(pool)
                .await
                .map_err(|e| e.to_string())?;
        } else {
            sqlx::query(
                "INSERT INTO Market (id, country, exchange, timezone, openHour, closeHour, isCrypto, enabled, createdAt) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8)",
            )
            .bind(seed.id)
            .bind(seed.country)
            .bind(seed.exchange)
            .bind(seed.timezone)
            .bind(seed.open_hour)
            .bind(seed.close_hour)
            .bind(if seed.is_crypto { 1_i64 } else { 0_i64 })
            .bind(iso_now())
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
        }
        for s in seed.symbols {
            let maybe_id = sqlx::query("SELECT id FROM Asset WHERE marketId = ?1 AND symbol = ?2 LIMIT 1")
                .bind(seed.id)
                .bind(s.symbol)
                .fetch_optional(pool)
                .await;
            let id = match maybe_id {
                Ok(Some(row)) => {
                    let id: String = row.get("id");
                    let _ = sqlx::query(
                        "UPDATE Asset SET name = ?1, sector = COALESCE(?2, sector), industry = COALESCE(?3, industry), \
                         securityType = COALESCE(?4, securityType), isActive = 1 WHERE id = ?5",
                    )
                    .bind(s.name)
                    .bind(s.sector)
                    .bind(s.industry)
                    .bind(s.security_type)
                    .bind(&id)
                    .execute(pool)
                    .await;
                    id
                }
                Ok(None) => {
                    let id = new_id("asset");
                    let res = sqlx::query(
                        "INSERT INTO Asset (id, symbol, name, marketId, sector, industry, securityType, isActive, createdAt) \
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8)",
                    )
                    .bind(&id)
                    .bind(s.symbol)
                    .bind(s.name)
                    .bind(seed.id)
                    .bind(s.sector)
                    .bind(s.industry)
                    .bind(s.security_type)
                    .bind(iso_now())
                    .execute(pool)
                    .await;
                    if res.is_err() {
                        break; // DB busy — stop this market; a later pass heals.
                    }
                    id
                }
                Err(_) => break,
            };
            let _ = id;
        }
    }
    Ok(())
}

/* ------------------------------------------------------------ import */

struct ImportOutcome {
    imported: u64,
    skipped: u64,
}

async fn import_csv(pool: &SqlitePool, market: &str, csv: &str) -> Result<ImportOutcome, (StatusCode, String)> {
    let rows = parse_csv(csv);
    if rows.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "No rows could be parsed from the CSV".into()));
    }
    seed_universe(pool, &[market.to_string()])
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to import CSV prices".to_string()))?;
    let market_row = sqlx::query("SELECT id FROM Market WHERE id = ?1 LIMIT 1")
        .bind(market)
        .fetch_optional(pool)
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to import CSV prices".to_string()))?;
    if market_row.is_none() {
        return Err((StatusCode::BAD_REQUEST, format!("Unknown market: {market}")));
    }

    let mut imported = 0u64;
    let mut skipped = 0u64;
    for row in rows {
        let Some(price) = row.price.filter(|p| *p > 0.0) else {
            skipped += 1;
            continue;
        };
        let existing_asset = sqlx::query("SELECT id FROM Asset WHERE marketId = ?1 AND symbol = ?2 LIMIT 1")
            .bind(market)
            .bind(&row.symbol)
            .fetch_optional(pool)
            .await
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to import CSV prices".to_string()))?;
        let asset_id = if let Some(a) = existing_asset {
            let id: String = a.get("id");
            if let Some(name) = row.name.as_deref() {
                sqlx::query("UPDATE Asset SET name = ?1, isActive = 1 WHERE id = ?2")
                    .bind(name)
                    .bind(&id)
                    .execute(pool)
                    .await
                    .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to import CSV prices".to_string()))?;
            } else {
                sqlx::query("UPDATE Asset SET isActive = 1 WHERE id = ?1")
                    .bind(&id)
                    .execute(pool)
                    .await
                    .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to import CSV prices".to_string()))?;
            }
            id
        } else {
            let id = new_id("asset");
            sqlx::query(
                "INSERT INTO Asset (id, symbol, name, marketId, isActive, createdAt) VALUES (?1, ?2, ?3, ?4, 1, ?5)",
            )
            .bind(&id)
            .bind(&row.symbol)
            .bind(row.name.clone().unwrap_or_else(|| row.symbol.clone()))
            .bind(market)
            .bind(iso_now())
            .execute(pool)
            .await
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to import CSV prices".to_string()))?;
            id
        };

        let existing_price = sqlx::query("SELECT marketCap, volume FROM Price WHERE assetId = ?1 LIMIT 1")
            .bind(&asset_id)
            .fetch_optional(pool)
            .await
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to import CSV prices".to_string()))?;
        let change_pct = row.change_pct.unwrap_or(0.0);
        if let Some(existing) = existing_price {
            let old_cap: Option<f64> = existing.get("marketCap");
            let old_vol: Option<f64> = existing.get("volume");
            let market_cap = row.market_cap.or(old_cap);
            let volume = row.volume.or(old_vol);
            sqlx::query(
                "UPDATE Price SET price = ?1, changePct = ?2, marketCap = ?3, volume = ?4, source = 'csv', updatedAt = ?5 WHERE assetId = ?6",
            )
            .bind(price)
            .bind(change_pct)
            .bind(market_cap)
            .bind(volume)
            .bind(iso_now())
            .bind(&asset_id)
            .execute(pool)
            .await
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to import CSV prices".to_string()))?;
        } else {
            sqlx::query(
                "INSERT INTO Price (assetId, price, changePct, marketCap, volume, source, updatedAt) \
                 VALUES (?1, ?2, ?3, ?4, ?5, 'csv', ?6)",
            )
            .bind(&asset_id)
            .bind(price)
            .bind(change_pct)
            .bind(row.market_cap)
            .bind(row.volume)
            .bind(iso_now())
            .execute(pool)
            .await
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Failed to import CSV prices".to_string()))?;
        }
        imported += 1;
    }
    Ok(ImportOutcome { imported, skipped })
}

/* ------------------------------------------------------------ route */

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

async fn post_import(
    State(state): State<ScraperImportState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let key = format!("scraper-import:{}", client_key(&headers));
    if let Err(retry) = check_rate(&key, 10, Duration::from_secs(60)) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(RETRY_AFTER, retry.to_string())],
            Json(json!({"error": "Too many requests - slow down"})),
        )
            .into_response();
    }
    let body = parse_body(&bytes);
    let market = body
        .get("market")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("US")
        .to_uppercase();
    let csv = body
        .get("csv")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if csv.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "Empty CSV payload"})),
        )
            .into_response();
    }
    if csv.encode_utf16().count() > MAX_CSV_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({"error": "CSV payload too large (max 5 MB)"})),
        )
            .into_response();
    }
    match import_csv(state.db.pool(), &market, &csv).await {
        Ok(outcome) => Json(json!({
            "success": true,
            "imported": outcome.imported,
            "skipped": outcome.skipped,
            "market": market,
        }))
        .into_response(),
        Err((status, message)) => (status, Json(json!({"error": message}))).into_response(),
    }
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn parses_header_aliases_quotes_numbers_and_tabs() {
        let csv = "Ticker,Company,Last,Change Pct,Vol,Market Cap\n\"BRK.B\",\"Berkshire, Inc.\",\"$1,234.50\",\"+1.25%\",\"1000\",\"$2,000,000\"\nAAPL,Apple,NaN,,-,,\n,Missing,10,,,\n";
        let rows = parse_csv(csv);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].symbol, "BRK.B");
        assert_eq!(rows[0].name.as_deref(), Some("Berkshire, Inc."));
        assert_eq!(rows[0].price, Some(1234.5));
        assert_eq!(rows[0].change_pct, Some(1.25));
        assert_eq!(rows[0].volume, Some(1000.0));
        assert_eq!(rows[0].market_cap, Some(2_000_000.0));
        assert_eq!(rows[1].symbol, "AAPL");
        assert_eq!(rows[1].price, None);
        assert_eq!(rows[1].change_pct, None);

        // Headerless + tab fallback: symbol, name, price, change, volume, marketCap.
        let tsv = "OGDC\tOil & Gas\t123.4\t-0.5\t500\t10000\n";
        let rows = parse_csv(tsv);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].symbol, "OGDC");
        assert_eq!(rows[0].name.as_deref(), Some("Oil & Gas"));
        assert_eq!(rows[0].price, Some(123.4));
        assert_eq!(rows[0].change_pct, Some(-0.5));
        assert_eq!(rows[0].volume, Some(500.0));
        assert_eq!(rows[0].market_cap, Some(10000.0));

        assert!(parse_csv("   \n\n").is_empty());
        assert_eq!(parse_number("$ 12.5xyz"), Some(12.5));
        assert_eq!(parse_number("abc"), None);
    }

    #[tokio::test]
    async fn seeds_market_and_imports_rows_preserving_missing_price_fields() {
        let path = std::env::temp_dir().join(format!(
            "be-scraper-import-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        let pool = db.pool();
        for sql in [
            "CREATE TABLE Market (id TEXT PRIMARY KEY, country TEXT, exchange TEXT, timezone TEXT, openHour INTEGER, closeHour INTEGER, isCrypto INTEGER, enabled INTEGER, createdAt TEXT)",
            "CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, name TEXT, marketId TEXT, sector TEXT, industry TEXT, securityType TEXT, assetClass TEXT, country TEXT, isActive INTEGER, createdAt TEXT)",
            "CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL, changePct REAL, marketCap REAL, volume REAL, source TEXT, updatedAt TEXT)",
        ] {
            sqlx::query(sql).execute(pool).await.unwrap();
        }

        // Unknown market (not seeded) -> 400 after the CSV itself parsed.
        let err = import_csv(pool, "ZZ", "symbol,price\nFOO,10").await.err().unwrap();
        assert_eq!(err.0, StatusCode::BAD_REQUEST);
        assert_eq!(err.1, "Unknown market: ZZ");

        // Seed PK creates market + assets; OGDC already has a Price row with cap/vol.
        seed_universe(pool, &["PK".to_string()]).await.unwrap();
        let ogdc_id: String = sqlx::query_scalar("SELECT id FROM Asset WHERE marketId='PK' AND symbol='OGDC'")
            .fetch_one(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO Price (assetId, price, changePct, marketCap, volume, source, updatedAt) VALUES (?1, 1, 0, 999, 10, 'scraper', 't')")
            .bind(&ogdc_id)
            .execute(pool)
            .await
            .unwrap();

        let csv = "symbol,name,price,changePct,volume\nOGDC,Updated OGDC,250.5,1.2,\nNEWCO,New Co,50,-0.5,123\nBAD,Zero,0,1,\n,\n";
        let outcome = import_csv(pool, "PK", csv).await.unwrap();
        assert_eq!(outcome.imported, 2);
        assert_eq!(outcome.skipped, 1);

        // Updated existing asset + price; omitted marketCap/volume preserved.
        let name: String = sqlx::query_scalar("SELECT name FROM Asset WHERE id = ?1")
            .bind(&ogdc_id)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(name, "Updated OGDC");
        let row = sqlx::query("SELECT price, changePct, marketCap, volume, source FROM Price WHERE assetId = ?1")
            .bind(&ogdc_id)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(row.get::<f64, _>("price"), 250.5);
        assert_eq!(row.get::<f64, _>("changePct"), 1.2);
        assert_eq!(row.get::<Option<f64>, _>("marketCap"), Some(999.0));
        assert_eq!(row.get::<Option<f64>, _>("volume"), Some(10.0));
        assert_eq!(row.get::<String, _>("source"), "csv");

        // Created new asset + price row.
        let new_id: String = sqlx::query_scalar("SELECT id FROM Asset WHERE marketId='PK' AND symbol='NEWCO'")
            .fetch_one(pool)
            .await
            .unwrap();
        let new_row = sqlx::query("SELECT price, changePct, volume, source FROM Price WHERE assetId = ?1")
            .bind(&new_id)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(new_row.get::<f64, _>("price"), 50.0);
        assert_eq!(new_row.get::<f64, _>("changePct"), -0.5);
        assert_eq!(new_row.get::<Option<f64>, _>("volume"), Some(123.0));
        assert_eq!(new_row.get::<String, _>("source"), "csv");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
