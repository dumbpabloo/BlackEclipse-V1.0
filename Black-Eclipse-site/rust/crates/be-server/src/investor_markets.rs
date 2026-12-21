//! Native `GET /api/investor-eye/markets` — index quotes for capital-market
//! countries (Yahoo bridge first, cached `IndexQuote` rows fallback), shared
//! with the risk route's transmissions. Mirrors `buildMarketObservations` in
//! `state.ts` and the former Next route.

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::Row;

use crate::yahoo_bridge::{fetch_quotes, quote_from_payload};

/// Market id -> (Yahoo index ticker, display label) — mirrors `MARKET_INDEX`.
const MARKET_INDEX: &[(&str, &str, &str)] = &[
    ("US", "^GSPC", "S&P 500"),
    ("CA", "^GSPTSE", "S&P/TSX"),
    ("MX", "^MXX", "IPC Mexico"),
    ("BR", "^BVSP", "Ibovespa"),
    ("UK", "^FTSE", "FTSE 100"),
    ("DE", "^GDAXI", "DAX"),
    ("FR", "^FCHI", "CAC 40"),
    ("NL", "^AEX", "AEX"),
    ("JP", "^N225", "Nikkei 225"),
    ("KR", "^KS11", "KOSPI"),
    ("CN", "000001.SS", "Shanghai Composite"),
    ("HK", "^HSI", "Hang Seng"),
    ("TW", "^TWII", "TAIEX"),
    ("SG", "^STI", "Straits Times"),
    ("MY", "^KLSE", "FTSE Bursa KLCI"),
    ("AU", "^AXJO", "S&P/ASX 200"),
    ("IN", "^NSEI", "Nifty 50"),
    ("PK", "^KSE100", "KSE-100"),
    ("ID", "^JKSE", "Jakarta Composite"),
    ("TH", "^SET.BK", "SET Index"),
    ("VN", "^VNINDEX", "VN Index"),
    ("SA", "^TASI.SR", "Tadawul"),
    ("AE", "^DFMGI", "DFM General"),
    ("ZA", "^JALSH", "JSE All Share"),
    ("EG", "^EGX30", "EGX 30"),
    ("NG", "^NGXALLSH", "NGX All Share"),
    ("RU", "^IMOEX.ME", "MOEX Russia"),
    ("TR", "^XU100", "BIST 100"),
];

fn market_display_name(market_id: &str) -> &str {
    match market_id {
        "US" => "United States",
        "CRYPTO" => "Global Crypto",
        "PK" => "Pakistan",
        "IN" => "India",
        "CN" => "China",
        "TW" => "Taiwan",
        "HK" => "Hong Kong",
        "JP" => "Japan",
        "KR" => "South Korea",
        "SG" => "Singapore",
        "MY" => "Malaysia",
        "AU" => "Australia",
        "UK" => "United Kingdom",
        "DE" => "Germany",
        "FR" => "France",
        "NL" => "Netherlands",
        "CA" => "Canada",
        "BR" => "Brazil",
        "MX" => "Mexico",
        "SA" => "Saudi Arabia",
        "AE" => "United Arab Emirates",
        "ZA" => "South Africa",
        "EG" => "Egypt",
        "NG" => "Nigeria",
        "RU" => "Russia",
        "TR" => "Turkey",
        "ID" => "Indonesia",
        "TH" => "Thailand",
        "VN" => "Vietnam",
        other => other,
    }
}

fn currency_for(market_id: &str) -> &str {
    match market_id {
        "PK" => "PKR",
        "IN" => "INR",
        "CN" => "CNY",
        "TW" => "TWD",
        "HK" => "HKD",
        "JP" => "JPY",
        "KR" => "KRW",
        "SG" => "SGD",
        "MY" => "MYR",
        "AU" => "AUD",
        "UK" => "GBP",
        "DE" | "FR" | "NL" => "EUR",
        "CA" => "CAD",
        "BR" => "BRL",
        "MX" => "MXN",
        "SA" => "SAR",
        "AE" => "AED",
        "ZA" => "ZAR",
        "EG" => "EGP",
        "NG" => "NGN",
        "RU" => "RUB",
        "TR" => "TRY",
        "ID" => "IDR",
        "TH" => "THB",
        "VN" => "VND",
        _ => "$",
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn iso_from_ms(ms: i64) -> String {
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

#[derive(Clone)]
struct CachedQuote {
    price: f64,
    change_pct: f64,
    updated_at: String,
}

fn assemble_observations(
    live: &HashMap<String, (f64, f64)>,
    cache: &HashMap<String, CachedQuote>,
    now_iso: &str,
) -> (Vec<Value>, &'static str) {
    let mut provenance = if live.is_empty() { "UNAVAILABLE" } else { "LIVE" };
    let mut markets: Vec<Value> = Vec::new();
    for (iso2, yahoo_symbol, label) in MARKET_INDEX {
        let market_id = *iso2;
        let live_hit = live.get(*yahoo_symbol);
        let cached = cache
            .get(&format!("{market_id}:{yahoo_symbol}"))
            .or_else(|| cache.get(&format!("US:{yahoo_symbol}")));
        let price = live_hit
            .map(|(p, _)| *p)
            .or_else(|| cached.map(|c| c.price))
            .unwrap_or(0.0);
        let change_pct = live_hit
            .map(|(_, c)| *c)
            .or_else(|| cached.map(|c| c.change_pct))
            .unwrap_or(0.0);
        if price <= 0.0 {
            continue;
        }
        let obs_provenance = if live_hit.is_some() { "LIVE" } else { "CACHED" };
        if provenance == "UNAVAILABLE" && obs_provenance == "CACHED" {
            provenance = "CACHED";
        }
        let updated_at = if live_hit.is_some() {
            now_iso.to_string()
        } else {
            cached.map(|c| c.updated_at.clone()).unwrap_or_default()
        };
        markets.push(json!({
            "marketId": market_id,
            "iso2": iso2,
            "name": market_display_name(market_id),
            "symbol": label,
            "price": price,
            "changePct": change_pct,
            "currency": currency_for(market_id),
            "provenance": obs_provenance,
            "updatedAt": updated_at,
        }));
    }
    (markets, provenance)
}

/// Build the market observations from live Yahoo quotes falling back to cached
/// `IndexQuote` rows. Returns `(markets, provenance)` where provenance is
/// `LIVE`, `CACHED`, or `UNAVAILABLE`.
pub(crate) async fn build_market_observations(
    db: &JddsDb,
) -> Result<(Vec<Value>, &'static str), sqlx::Error> {
    let symbols: Vec<String> = MARKET_INDEX.iter().map(|(_, sym, _)| (*sym).to_string()).collect();
    let payload = fetch_quotes(&symbols, "US").await.unwrap_or(Value::Null);
    let mut live: HashMap<String, (f64, f64)> = HashMap::new();
    for (_, symbol, _) in MARKET_INDEX {
        if let Some(q) = quote_from_payload(&payload, symbol, "US") {
            live.insert((*symbol).to_string(), (q.price, q.change_pct));
        }
    }

    let rows = sqlx::query("SELECT marketId, symbol, price, changePct, updatedAt FROM IndexQuote")
        .fetch_all(db.pool())
        .await?;
    let mut cache: HashMap<String, CachedQuote> = HashMap::new();
    for row in rows {
        let market_id: String = row.get("marketId");
        let symbol: String = row.get("symbol");
        let price: f64 = row.get("price");
        let change_pct: f64 = row.get("changePct");
        let updated_raw: Option<String> = row.get("updatedAt");
        cache.insert(
            format!("{market_id}:{symbol}"),
            CachedQuote {
                price,
                change_pct,
                updated_at: updated_raw.unwrap_or_default(),
            },
        );
    }

    let now_iso = iso_from_ms(now_ms());
    Ok(assemble_observations(&live, &cache, &now_iso))
}

#[derive(Clone)]
struct InvestorMarketsState {
    db: JddsDb,
}

pub fn build_investor_markets_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/markets", get(get_markets))
        .with_state(InvestorMarketsState { db })
}

async fn get_markets(State(state): State<InvestorMarketsState>) -> Response {
    match build_market_observations(&state.db).await {
        Ok((markets, provenance)) => {
            let total = markets.len();
            let updated_at = if provenance == "UNAVAILABLE" {
                Value::Null
            } else {
                json!(iso_from_ms(now_ms()))
            };
            Json(json!({
                "markets": markets,
                "total": total,
                "provenance": provenance,
                "updatedAt": updated_at,
            }))
            .into_response()
        }
        Err(_) => Json(json!({
            "markets": [],
            "total": 0,
            "provenance": "UNAVAILABLE",
            "updatedAt": Value::Null,
        }))
        .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn market_tables_cover_the_index_universe() {
        assert_eq!(MARKET_INDEX.len(), 28);
        assert_eq!(currency_for("PK"), "PKR");
        assert_eq!(currency_for("US"), "$");
        assert_eq!(market_display_name("UK"), "United Kingdom");
        assert_eq!(market_display_name("ZZ"), "ZZ");
    }

    #[test]
    fn observations_prefer_live_then_cached_and_skip_zero_prices() {
        let mut live = HashMap::new();
        live.insert("^GSPC".to_string(), (5200.0, 0.5));
        let mut cache = HashMap::new();
        cache.insert(
            "US:^GSPC".to_string(),
            CachedQuote { price: 5000.0, change_pct: 0.1, updated_at: "old".into() },
        );
        cache.insert(
            "PK:^KSE100".to_string(),
            CachedQuote { price: 78000.0, change_pct: -0.13, updated_at: "2026-01-02T00:00:00.000Z".into() },
        );
        cache.insert(
            "JP:^N225".to_string(),
            CachedQuote { price: 0.0, change_pct: 0.0, updated_at: "old".into() },
        );
        let (markets, provenance) = assemble_observations(&live, &cache, "2026-01-03T00:00:00.000Z");
        assert_eq!(provenance, "LIVE");
        assert_eq!(markets.len(), 2);
        let us = markets.iter().find(|m| m["marketId"] == "US").unwrap();
        assert_eq!(us["symbol"], "S&P 500");
        assert_eq!(us["name"], "United States");
        assert_eq!(us["price"], 5200.0);
        assert_eq!(us["provenance"], "LIVE");
        assert_eq!(us["updatedAt"], "2026-01-03T00:00:00.000Z");
        let pk = markets.iter().find(|m| m["marketId"] == "PK").unwrap();
        assert_eq!(pk["currency"], "PKR");
        assert_eq!(pk["price"], 78000.0);
        assert_eq!(pk["provenance"], "CACHED");

        let (cached_only, prov) = assemble_observations(&HashMap::new(), &cache, "now");
        assert_eq!(prov, "CACHED");
        assert_eq!(cached_only.len(), 2);

        let (none, prov) = assemble_observations(&HashMap::new(), &HashMap::new(), "now");
        assert_eq!(prov, "UNAVAILABLE");
        assert!(none.is_empty());
    }
}
