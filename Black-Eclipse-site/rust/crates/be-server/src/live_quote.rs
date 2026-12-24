//! On-demand live quote read-through with a short shared cache + per-symbol
//! in-flight dedup. Mirrors `src/lib/scraper/live-quote.ts`. Never fabricates:
//! a failed fetch returns `None` and the caller keeps its stored row.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use futures_util::future::join_all;

use crate::index_registry::resolve_index;
use crate::journal_trades::now_ms;
use crate::yahoo_chart::{
    fetch_yahoo_chart_series, yahoo_chart_candidates,
};

pub(crate) const LIVE_QUOTE_TTL_MS: i64 = 15_000;
pub(crate) const STORED_QUOTE_FRESH_MS: i64 = 60_000;

#[derive(Clone, Debug)]
#[allow(dead_code)]
pub(crate) struct LiveQuote {
    pub symbol: String,
    pub market: String,
    pub price: f64,
    pub previous_close: Option<f64>,
    pub change_pct: Option<f64>,
    pub currency: Option<String>,
    pub at: i64,
}

fn cache() -> &'static Mutex<HashMap<String, (i64, Option<LiveQuote>)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (i64, Option<LiveQuote>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn locks() -> &'static Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn key_for(symbol: &str, market: &str) -> String {
    format!(
        "{}|{}",
        symbol.trim().to_uppercase(),
        market.trim().to_uppercase()
    )
}

async fn fetch_one(symbol: &str, market: &str) -> Option<LiveQuote> {
    if let Some(def) = resolve_index(symbol) {
        if def.get("provider").and_then(|v| v.as_str()) == Some("psx") {
            return None;
        }
    }
    for ticker in yahoo_chart_candidates(symbol, market) {
        let chart = fetch_yahoo_chart_series(&ticker, "5d", "5m", None).await;
        if let Some(chart) = chart {
            if let Some(price) = chart.meta.price.filter(|p| *p > 0.0) {
                return Some(LiveQuote {
                    symbol: symbol.trim().to_uppercase(),
                    market: market.trim().to_uppercase(),
                    price,
                    previous_close: chart.meta.previous_close,
                    change_pct: chart.meta.change_pct,
                    currency: chart.meta.currency,
                    at: now_ms(),
                });
            }
        }
    }
    None
}

/// Live quote for one symbol, using the shared cache + in-flight dedup.
pub(crate) async fn get_live_quote(symbol: &str, market: &str) -> Option<LiveQuote> {
    let key = key_for(symbol, market);
    let now = now_ms();
    {
        let guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, quote)) = guard.get(&key) {
            if now - *at < LIVE_QUOTE_TTL_MS {
                return quote.clone();
            }
        }
    }
    let lock = {
        let mut map = locks().lock().unwrap_or_else(|e| e.into_inner());
        if map.len() >= 512 {
            map.clear();
        }
        map.entry(key.clone())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _guard = lock.lock().await;
    let now = now_ms();
    {
        let guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, quote)) = guard.get(&key) {
            if now - *at < LIVE_QUOTE_TTL_MS {
                return quote.clone();
            }
        }
    }
    let fetched = fetch_one(symbol, market).await;
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() >= 256 && !guard.contains_key(&key) {
        guard.clear();
    }
    guard.insert(key, (now_ms(), fetched.clone()));
    drop(guard);
    fetched
}

/// Fetch many quotes concurrently (bounded chunks). Keyed by uppercase symbol.
pub(crate) async fn get_live_quotes(
    requests: &[(String, String)],
    concurrency: usize,
) -> HashMap<String, LiveQuote> {
    let mut out = HashMap::new();
    let chunk_size = concurrency.max(1);
    for chunk in requests.chunks(chunk_size) {
        let batch = join_all(chunk.iter().map(|(symbol, market)| async move {
            let quote = get_live_quote(symbol, market).await;
            (symbol.trim().to_uppercase(), quote)
        }))
        .await;
        for (symbol, quote) in batch {
            if let Some(quote) = quote {
                out.insert(symbol, quote);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn psx_index_live_quote_is_null_without_network() {
        assert_eq!(key_for("aapl", "us"), "AAPL|US");
        assert!(fetch_one("^KSE100", "PK").await.is_none());
        let quotes = get_live_quotes(&[], 6).await;
        assert!(quotes.is_empty());
    }
}
