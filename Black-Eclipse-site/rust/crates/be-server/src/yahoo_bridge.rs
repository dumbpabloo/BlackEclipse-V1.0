//! Shared Python `scripts/yfinance_bridge.py` runner for native market routes.
//!
//! Mirrors `src/lib/scraper/fetchers/python.ts` + `yfinance.ts`: resolve the
//! project root and Python interpreter (vendored embedded Python first, then a
//! system interpreter), invoke the script with a bounded timeout, and parse the
//! pure-JSON stdout. Never fabricates quotes: absent/invalid values are `None`.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::Value;

pub fn app_root() -> PathBuf {
    if let Ok(root) = std::env::var("BE_APP_ROOT") {
        let trimmed = root.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_absolute() {
                return p;
            }
            return std::env::current_dir().unwrap_or_default().join(p);
        }
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    let mut current = cwd.clone();
    for _ in 0..12 {
        if current.join("python").join("harness").join("main.py").exists()
            || current.join("scripts").join("vendor").join("python").exists()
        {
            return current;
        }
        let Some(parent) = current.parent().map(PathBuf::from) else {
            break;
        };
        if parent == current {
            break;
        }
        current = parent;
    }
    cwd
}

pub(crate) fn python_candidates(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(explicit) = std::env::var("BE_PYTHON") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            out.push(PathBuf::from(trimmed));
        }
    }
    if cfg!(windows) {
        out.push(root.join("scripts").join("vendor").join("python").join("python.exe"));
        out.push(PathBuf::from("python"));
        out.push(PathBuf::from("python3"));
        out.push(PathBuf::from("py"));
    } else {
        out.push(
            root.join("scripts")
                .join("vendor")
                .join("python")
                .join("bin")
                .join("python3"),
        );
        out.push(PathBuf::from("python3"));
        out.push(PathBuf::from("python"));
    }
    out
}

/// Run the yfinance bridge with the given positional arguments and return the
/// parsed JSON payload. An `{ "error": ... }` payload is surfaced as `Err`.
pub async fn run_bridge(args: &[String]) -> Result<Value, String> {
    run_bridge_timeout(args, Duration::from_secs(70)).await
}

/// Run the yfinance bridge with an explicit timeout.
pub async fn run_bridge_timeout(args: &[String], timeout: Duration) -> Result<Value, String> {
    let root = app_root();
    let script = root.join("scripts").join("yfinance_bridge.py");
    if !script.exists() {
        return Err("yfinance bridge missing".into());
    }
    let mut last_err = "Python not found".to_string();
    for candidate in python_candidates(&root) {
        let mut cmd = tokio::process::Command::new(&candidate);
        cmd.arg(&script)
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let output = match tokio::time::timeout(timeout, cmd.output()).await {
            Ok(Ok(output)) => output,
            Ok(Err(err)) => {
                last_err = err.to_string();
                continue;
            }
            Err(_) => {
                last_err = "yfinance bridge timed out".into();
                continue;
            }
        };
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            last_err = if stderr.trim().is_empty() {
                "yfinance bridge failed".into()
            } else {
                stderr.trim().chars().take(200).collect()
            };
            continue;
        }
        let value: Value = serde_json::from_slice(&output.stdout)
            .map_err(|_| "yfinance bridge returned invalid JSON".to_string())?;
        if let Some(err) = value.get("error").and_then(Value::as_str) {
            return Err(err.to_string());
        }
        return Ok(value);
    }
    Err(last_err)
}

/// Market id -> Yahoo ticker suffix (single source of truth mirrored from
/// `MARKET_SUFFIX` in `yfinance.ts` / `py`).
fn market_suffix(market: &str) -> &'static str {
    match market {
        "PK" => ".PSX",
        "IN" => ".NS",
        "CN" => ".SS",
        "TW" => ".TW",
        "JP" => ".T",
        "HK" => ".HK",
        "KR" => ".KS",
        "SG" => ".SI",
        "MY" => ".KL",
        "AU" => ".AX",
        "UK" => ".L",
        "DE" => ".DE",
        "FR" => ".PA",
        "NL" => ".AS",
        "CA" => ".TO",
        "BR" => ".SA",
        "MX" => ".MX",
        "SA" => ".SR",
        "AE" => ".AE",
        "ZA" => ".JO",
        "EG" => ".CA",
        "NG" => ".NG",
        "RU" => ".ME",
        "TR" => ".IS",
        "ID" => ".JK",
        "TH" => ".BK",
        "VN" => ".VN",
        "CRYPTO" => "-USD",
        _ => "",
    }
}

/// Resolve a bare symbol to the Yahoo ticker for a market, matching
/// `yahooSymbol` in `yfinance.ts`.
pub fn yahoo_symbol(symbol: &str, market: &str) -> String {
    let sym = symbol.trim();
    let upper_market = market.trim().to_uppercase();
    if sym.contains('^') || sym.contains('=') || sym.contains('.') {
        return sym.to_string();
    }
    let mut suffix = market_suffix(&upper_market);
    if upper_market == "CN" && sym.len() == 6 && sym.chars().all(|c| c.is_ascii_digit()) {
        suffix = if sym.starts_with('0') || sym.starts_with('3') {
            ".SZ"
        } else if sym.starts_with('4') || sym.starts_with('8') {
            ".BJ"
        } else {
            ".SS"
        };
    }
    format!("{sym}{suffix}")
}

#[derive(Debug, Clone)]
pub struct YahooQuote {
    pub price: f64,
    pub change_pct: f64,
    pub volume: Option<f64>,
}

/// Extract a valid quote for `symbol` from a bridge `quotes` payload.
pub fn quote_from_payload(payload: &Value, symbol: &str, market: &str) -> Option<YahooQuote> {
    let quotes = payload.get("quotes")?.as_object()?;
    let ticker = yahoo_symbol(symbol, market);
    let row = quotes.get(&ticker).or_else(|| quotes.get(symbol))?;
    let price = row.get("price")?.as_f64()?;
    if !price.is_finite() || price <= 0.0 {
        return None;
    }
    let change_pct = row
        .get("changePct")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .unwrap_or(0.0);
    let volume = row
        .get("volume")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite());
    Some(YahooQuote {
        price,
        change_pct,
        volume,
    })
}

/// Fetch quotes for one market batch through the bridge.
pub async fn fetch_quotes(symbols: &[String], market: &str) -> Result<Value, String> {
    fetch_quotes_timeout(symbols, market, Duration::from_secs(70)).await
}

/// Fetch quotes for one market batch with an explicit timeout.
pub async fn fetch_quotes_timeout(
    symbols: &[String],
    market: &str,
    timeout: Duration,
) -> Result<Value, String> {
    let clean: Vec<String> = symbols
        .iter()
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty())
        .collect();
    if clean.is_empty() {
        return Ok(serde_json::json!({"quotes": {}}));
    }
    let args = vec![market.trim().to_uppercase(), clean.join(",")];
    run_bridge_timeout(&args, timeout).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resolves_yahoo_tickers_like_typescript() {
        assert_eq!(yahoo_symbol("AAPL", "US"), "AAPL");
        assert_eq!(yahoo_symbol("OGDC", "PK"), "OGDC.PSX");
        assert_eq!(yahoo_symbol("^GSPC", "US"), "^GSPC");
        assert_eq!(yahoo_symbol("EURUSD=X", "US"), "EURUSD=X");
        assert_eq!(yahoo_symbol("000001", "CN"), "000001.SZ");
        assert_eq!(yahoo_symbol("600000", "CN"), "600000.SS");
        assert_eq!(yahoo_symbol("830799", "CN"), "830799.BJ");
    }

    #[test]
    fn extracts_only_positive_valid_quotes() {
        let payload = json!({"quotes": {
            "AAPL": {"price": 190.5, "changePct": 1.2, "volume": 1000.0},
            "BAD": {"price": 0, "changePct": 5}
        }});
        let quote = quote_from_payload(&payload, "AAPL", "US").unwrap();
        assert_eq!(quote.price, 190.5);
        assert_eq!(quote.change_pct, 1.2);
        assert_eq!(quote.volume, Some(1000.0));
        assert!(quote_from_payload(&payload, "BAD", "US").is_none());
        assert!(quote_from_payload(&payload, "MISSING", "US").is_none());
    }
}
