//! Native `market_data` provider-adapter bridge capability.
//!
//! Python's Market Data Gateway routes a (capability, instrument) to a provider
//! id and asks the desktop bridge to run that provider's adapter. The former
//! Next.js implementation lived in `src/lib/harness/market/providers/*`; this
//! module is the native Rust equivalent for the data plane the backtest, chart
//! and research tools depend on.
//!
//! Implemented here:
//!   * `yahoo` — keyless historical/ohlcv series (including 15m intraday) via
//!     the shared Yahoo v8 chart transport, plus quote.
//!   * `lse` — the operator-installed London Strategic Edge (or any configured
//!     OHLCV) connector, sourced ONLY from the real connector row + key. The
//!     connector's preview feed returns the newest rows it has; it is never
//!     padded or synthesized.
//!
//! Every other provider returns an honest UNAVAILABLE so the Python router can
//! fall through or report the full provider trail instead of inventing bars.

use std::collections::HashMap;

use serde_json::{json, Map, Value};
use sqlx::SqlitePool;

use crate::connector_runtime::fetch_ohlcv_via_connector;
use crate::journal_trades::{iso_from_ms, now_ms};
use crate::yahoo_chart::{fetch_yahoo_chart_series, window_bounds};

fn str_param(params: &Map<String, Value>, key: &str) -> String {
    params
        .get(key)
        .map(|v| match v {
            Value::String(s) => s.trim().to_string(),
            Value::Null => String::new(),
            other => other.to_string(),
        })
        .unwrap_or_default()
}

fn unavailable(provider: &str, failure_class: &str, message: impl Into<String>) -> Value {
    json!({
        "status": "UNAVAILABLE",
        "provider": provider,
        "failureClass": failure_class,
        "error": message.into(),
    })
}

fn provider_ticker(params: &Map<String, Value>, provider: &str) -> String {
    let mapped = params
        .get("providerSymbols")
        .and_then(Value::as_object)
        .and_then(|map| map.get(provider))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    mapped
        .map(str::to_string)
        .unwrap_or_else(|| str_param(params, "symbol").to_uppercase())
}

fn yahoo_interval(interval: &str) -> &str {
    match interval {
        "1h" => "60m",
        other => other,
    }
}

fn yahoo_range(interval: &str) -> &'static str {
    match interval {
        "1m" => "1d",
        "5m" => "5d",
        "15m" => "1mo",
        "30m" => "1mo",
        "1h" | "60m" => "3mo",
        "4h" => "6mo",
        "1d" => "1y",
        "1w" | "1wk" => "5y",
        "1mo" => "max",
        _ => "1y",
    }
}

fn timestamp_in_window(ms: i64, start_ms: Option<i64>, end_ms: Option<i64>) -> bool {
    if let Some(start) = start_ms {
        if ms < start {
            return false;
        }
    }
    if let Some(end) = end_ms {
        if ms > end {
            return false;
        }
    }
    true
}

fn parse_iso_ms(text: &str) -> Option<i64> {
    crate::journal_trades::parse_ms(text)
}

async fn yahoo_series(params: &Map<String, Value>) -> Value {
    let symbol = str_param(params, "symbol").to_uppercase();
    let ticker = provider_ticker(params, "yahoo");
    if symbol.is_empty() || ticker.is_empty() {
        return unavailable("yahoo", "invalid_request", "symbol is required");
    }
    let interval = {
        let raw = str_param(params, "interval");
        if raw.is_empty() { "1d".to_string() } else { raw }
    };
    let start = {
        let raw = str_param(params, "start");
        (!raw.is_empty()).then_some(raw)
    };
    let end = {
        let raw = str_param(params, "end");
        (!raw.is_empty()).then_some(raw)
    };
    let (start_ms, end_ms) = window_bounds(start.as_deref(), end.as_deref());
    let window = if start.is_some() || end.is_some() {
        Some((start.as_deref().unwrap_or(""), end.as_deref().unwrap_or("")))
    } else {
        None
    };
    let range = yahoo_range(&interval);
    let asked = yahoo_interval(&interval);
    let Some(chart) = fetch_yahoo_chart_series(&ticker, range, asked, window).await else {
        return unavailable(
            "yahoo",
            "no_data",
            format!("no history for {ticker} ({interval})"),
        );
    };
    let mut series: Vec<Value> = Vec::new();
    for bar in &chart.bars {
        let ms = bar.get("time").and_then(Value::as_i64).or_else(|| {
            bar.get("time")
                .and_then(Value::as_f64)
                .map(|v| v as i64)
        });
        let date = bar
            .get("date")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let Some(ms) = ms else { continue };
        if !timestamp_in_window(ms, start_ms, end_ms) {
            continue;
        }
        let timestamp = iso_from_ms(ms);
        series.push(json!({
            "timestamp": timestamp,
            "date": date,
            "open": bar.get("open").cloned().unwrap_or(Value::Null),
            "high": bar.get("high").cloned().unwrap_or(Value::Null),
            "low": bar.get("low").cloned().unwrap_or(Value::Null),
            "close": bar.get("close").cloned().unwrap_or(Value::Null),
            "volume": bar.get("volume").cloned().unwrap_or(Value::Null),
            "vwap": Value::Null,
        }));
    }
    if series.is_empty() {
        return unavailable(
            "yahoo",
            "no_data",
            format!("no history for {ticker} in the requested window"),
        );
    }
    let last = series
        .last()
        .and_then(|b| b.get("timestamp"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    json!({
        "status": "OK",
        "provider": "yahoo",
        "symbol": symbol,
        "interval": interval,
        "adjusted": interval == "1d",
        "series": series,
        "asOf": last,
        "observationTime": Value::Null,
        "observationSource": "unknown",
    })
}

async fn yahoo_quote(params: &Map<String, Value>) -> Value {
    let symbol = str_param(params, "symbol").to_uppercase();
    let ticker = provider_ticker(params, "yahoo");
    if symbol.is_empty() || ticker.is_empty() {
        return unavailable("yahoo", "invalid_request", "symbol is required");
    }
    let Some(chart) = fetch_yahoo_chart_series(&ticker, "5d", "1d", None).await else {
        return unavailable("yahoo", "no_data", format!("no quote for {ticker}"));
    };
    let Some(price) = chart.meta.price.filter(|v| *v > 0.0) else {
        return unavailable("yahoo", "no_data", format!("no quote for {ticker}"));
    };
    json!({
        "status": "OK",
        "provider": "yahoo",
        "symbol": symbol,
        "price": {
            "price": price,
            "changePct": chart.meta.change_pct,
            "previousClose": chart.meta.previous_close,
            "volume": Value::Null,
            "marketCap": Value::Null,
        },
        "asOf": iso_from_ms(now_ms()),
        "observationTime": Value::Null,
        "observationSource": "unknown",
    })
}

fn lse_market(raw_market: &str) -> String {
    match raw_market.trim().to_uppercase().as_str() {
        "" | "US" => "us_stocks".to_string(),
        "FX" => "forex".to_string(),
        "CRYPTO" => "crypto".to_string(),
        "UK" => "uk_stocks".to_string(),
        "CA" | "TO" | "TSX" => "ca_stocks".to_string(),
        "EU" | "DE" | "FR" | "NL" | "IT" | "ES" | "BE" | "AT" | "FI" | "IE" | "PT" => {
            "eu_stocks".to_string()
        }
        "INDEX" | "INDICES" => "indices".to_string(),
        "FUTURE" | "FUTURES" => "futures".to_string(),
        "COMMODITY" | "COMMODITIES" => "commodities".to_string(),
        "US_OPTIONS" | "OPTIONS" | "OPTION" => "us_options".to_string(),
        other => other.to_lowercase(),
    }
}

const LSE_LETTER_INDICES: [(&str, &str); 6] = [
    ("^GSPC", "SPX"),
    ("^IXIC", "COMP"),
    ("^NDX", "NDX"),
    ("^DJI", "DJI"),
    ("^VIX", "VIX"),
    ("^RUT", "RUT"),
];

const LSE_FUTURES: [&str; 26] = [
    "SP500", "NASDAQ100", "DOW", "RUSSELL2000", "MICROSP500", "MICRONASDAQ100",
    "CRUDEOIL", "GOLD", "SILVER", "NATGAS", "US10Y", "US30Y", "EURUSD", "CORN",
    "WHEAT", "SOYBEANS", "US5Y", "JPYUSD", "COPPER", "GBPUSD", "AUDUSD",
    "HEATINGOIL", "GASOLINE", "CADUSD", "US2Y", "US10Y",
];

const LSE_COMMODITY_BASES: [&str; 18] = [
    "XAU", "XAG", "WTICO", "BCO", "NATGAS", "XCU", "CORN", "WHEAT", "SOYBN",
    "XPT", "XPD", "COCOA", "COFFEE", "COTTON", "GASOIL", "OJ", "SUGAR5", "SUGAR",
];

fn lse_strip_exchange_suffix(ticker: &str) -> String {
    const SUFFIXES: [&str; 24] = [
        ".L", ".LSE", ".TO", ".V", ".PA", ".AS", ".DE", ".F", ".ETR", ".SW", ".MC",
        ".MI", ".AX", ".HK", ".T", ".KS", ".KQ", ".TW", ".TWO", ".SI", ".ST", ".CO",
        ".OL", ".HE",
    ];
    for suffix in SUFFIXES {
        if let Some(stem) = ticker.strip_suffix(suffix) {
            if !stem.is_empty() {
                return stem.to_string();
            }
        }
    }
    ticker.to_string()
}

async fn lse_series(pool: &SqlitePool, params: &Map<String, Value>) -> Value {
    let symbol = str_param(params, "symbol").to_uppercase();
    if symbol.is_empty() {
        return unavailable("lse", "invalid_request", "symbol is required");
    }
    let interval = {
        let raw = str_param(params, "interval");
        if raw.is_empty() { "1d".to_string() } else { raw }
    };
    let asset_type = str_param(params, "assetType").to_lowercase();
    let mut ticker = provider_ticker(params, "lse").to_uppercase();
    if ticker.is_empty() {
        ticker = symbol.clone();
    }
    let mut market = lse_market(&str_param(params, "market"));
    if symbol.starts_with('^') || asset_type == "index" {
        market = "indices".to_string();
        let mapped = LSE_LETTER_INDICES
            .iter()
            .find(|(src, _)| *src == symbol || *src == ticker)
            .map(|(_, dst)| *dst)
            .unwrap_or_else(|| ticker.trim_start_matches('^'));
        ticker = mapped.to_uppercase();
    } else if ticker.ends_with("=F") || symbol.ends_with("=F") {
        market = "futures".to_string();
    } else if ticker.contains('.') {
        ticker = lse_strip_exchange_suffix(&ticker);
    }
    if ticker.contains('/') {
        let base = ticker.split('/').next().unwrap_or("");
        if LSE_COMMODITY_BASES.contains(&base) {
            market = "commodities".to_string();
        }
    } else if LSE_FUTURES.contains(&ticker.as_str()) && asset_type == "commodity" && symbol.ends_with("=F") {
        market = "futures".to_string();
    } else if LSE_COMMODITY_BASES.contains(&ticker.as_str())
        && !matches!(asset_type.as_str(), "index" | "fx" | "crypto")
    {
        market = "commodities".to_string();
    }
    let ticker_base = ticker
        .split(|c| c == '/' || c == '_' || c == '-')
        .next()
        .unwrap_or("");
    if LSE_COMMODITY_BASES.contains(&ticker_base) && !ticker.contains('/') && ticker.len() >= 6 {
        let quote = &ticker[ticker_base.len()..];
        let quote = quote.trim_start_matches(|c| c == '_' || c == '-');
        if !quote.is_empty() {
            ticker = format!("{ticker_base}/{quote}");
        }
        market = "commodities".to_string();
    }
    let mut query: HashMap<String, String> = HashMap::new();
    query.insert("symbol".to_string(), ticker);
    query.insert("market".to_string(), market);
    query.insert("timeframe".to_string(), interval.clone());
    query.insert("interval".to_string(), interval.clone());
    let start = str_param(params, "start");
    let end = str_param(params, "end");
    if !start.is_empty() {
        query.insert("from".to_string(), start.clone());
        query.insert("start".to_string(), start.clone());
    }
    if !end.is_empty() {
        query.insert("to".to_string(), end.clone());
        query.insert("end".to_string(), end.clone());
    }
    let outcome = match fetch_ohlcv_via_connector(pool, Some("lse"), query, "OHLCV").await {
        Ok(outcome) => outcome,
        Err(err) => return unavailable("lse", "source_failure", err),
    };
    if !outcome.ok {
        let message = outcome
            .error_message
            .unwrap_or_else(|| "London Strategic Edge connector returned no data".to_string());
        let auth_failure = outcome.http_status == Some(401)
            || outcome
                .error_code
                .as_deref()
                .map(|c| c == "auth_failed")
                .unwrap_or(false);
        let failure_class = if auth_failure {
            "source_failure"
        } else if message.to_lowercase().contains("no installed") {
            "not_covered"
        } else if matches!(
            outcome.error_code.as_deref(),
            Some("invalid_config")
        ) {
            "invalid_request"
        } else {
            "no_data"
        };
        let error = if auth_failure {
            format!("London Strategic Edge authentication failed: {message}")
        } else {
            message
        };
        let mut out = unavailable("lse", failure_class, error);
        if let Some(obj) = out.as_object_mut() {
            obj.insert("httpStatus".into(), outcome.http_status.map(|v| json!(v)).unwrap_or(Value::Null));
        }
        return out;
    }
    let (start_ms, end_ms) = window_bounds(
        (!start.is_empty()).then_some(start.as_str()),
        (!end.is_empty()).then_some(end.as_str()),
    );
    let series: Vec<Value> = outcome
        .bars
        .into_iter()
        .filter(|bar| {
            let Some(ts) = bar.get("timestamp").and_then(Value::as_str) else {
                return false;
            };
            let Some(ms) = parse_iso_ms(ts) else { return true };
            timestamp_in_window(ms, start_ms, end_ms)
        })
        .map(|mut bar| {
            if let Some(obj) = bar.as_object_mut() {
                obj.entry("vwap").or_insert(Value::Null);
            }
            bar
        })
        .collect();
    if series.is_empty() {
        return unavailable(
            "lse",
            "no_data",
            format!("London Strategic Edge returned no {interval} bars for {symbol} in the requested window"),
        );
    }
    let last = series
        .last()
        .and_then(|b| b.get("timestamp"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    json!({
        "status": "OK",
        "provider": "lse",
        "symbol": symbol,
        "interval": interval,
        "adjusted": false,
        "series": series,
        "asOf": last,
        "observationTime": Value::Null,
        "observationSource": "unknown",
        "source": outcome.source,
        "provenance": outcome.provenance,
        "retrievedAt": outcome.retrieved_at,
    })
}

pub(crate) async fn fetch_market_data(pool: &SqlitePool, params: &Map<String, Value>) -> Value {
    let capability = {
        let raw = str_param(params, "capability");
        if raw.is_empty() { "quote".to_string() } else { raw }
    };
    let provider = str_param(params, "provider").to_lowercase();
    if provider == "yahoo" {
        return match capability.as_str() {
            "historical" | "ohlcv" => yahoo_series(params).await,
            "quote" | "fx" => yahoo_quote(params).await,
            other => unavailable(
                "yahoo",
                "not_covered",
                format!("yahoo adapter does not serve '{other}' in the native bridge"),
            ),
        };
    }
    if provider == "lse" {
        return match capability.as_str() {
            "historical" | "ohlcv" => lse_series(pool, params).await,
            other => unavailable(
                "lse",
                "not_covered",
                format!("London Strategic Edge connector serves OHLCV, not '{other}'"),
            ),
        };
    }
    let label = if provider.is_empty() { "none" } else { provider.as_str() };
    unavailable(
        label,
        "not_covered",
        format!(
            "provider '{label}' is not implemented in the native market_data bridge (capability '{capability}')"
        ),
    )
}
