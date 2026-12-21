//! Native `GET /api/journal/market-intel/{id}` — fetches a trade's symbol
//! price series, computes MFE/MAE + market context, persists both, and returns
//! the replay payload. Mirrors `mfe-mae.ts`, `market-context.ts`, the former
//! Next route and `journal/data.ts` helpers.

use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::Row;

use crate::journal_trades::{guest_profile, iso_from_ms, iso_now, new_id, parse_ms};
use crate::yahoo_bridge::run_bridge_timeout;

#[derive(Clone)]
struct MarketIntelState {
    db: JddsDb,
}

pub fn build_journal_market_intel_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/journal/market-intel/{id}", get(get_market_intel))
        .with_state(MarketIntelState { db })
}

/* ------------------------------------------------------------- price bars */

#[derive(Clone, Debug, Default)]
struct PriceBar {
    date: String,
    open: Option<f64>,
    high: Option<f64>,
    low: Option<f64>,
    close: f64,
    volume: Option<f64>,
}

fn num_or_none(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn parse_history(payload: &Value, ticker: &str) -> Vec<PriceBar> {
    let Some(history) = payload.get("history").and_then(Value::as_object) else {
        return Vec::new();
    };
    let rows = history
        .get(ticker)
        .or_else(|| history.get(&ticker.to_uppercase()))
        .and_then(Value::as_array);
    let Some(rows) = rows else {
        return Vec::new();
    };
    rows.iter()
        .filter_map(|bar| {
            let close = bar.get("close").and_then(Value::as_f64)?;
            if !close.is_finite() {
                return None;
            }
            let date = match bar.get("date") {
                Some(Value::String(s)) => s.trim().to_string(),
                Some(Value::Number(n)) => {
                    let ms = if n.as_f64().unwrap_or(0.0) > 1e11 {
                        n.as_i64().unwrap_or(0)
                    } else {
                        (n.as_f64().unwrap_or(0.0) * 1000.0) as i64
                    };
                    iso_from_ms(ms)
                }
                _ => return None,
            };
            if date.is_empty() {
                return None;
            }
            Some(PriceBar {
                date,
                open: num_or_none(bar.get("open")),
                high: num_or_none(bar.get("high")),
                low: num_or_none(bar.get("low")),
                close,
                volume: num_or_none(bar.get("volume")),
            })
        })
        .collect()
}

fn bar_to_json(bar: &PriceBar) -> Value {
    json!({
        "date": bar.date,
        "open": bar.open,
        "high": bar.high,
        "low": bar.low,
        "close": bar.close,
        "volume": bar.volume,
    })
}

async fn fetch_series(symbol: &str, market: &str) -> Result<Vec<PriceBar>, String> {
    if symbol.is_empty() {
        return Err("missing symbol".into());
    }
    let args = vec![
        market.to_string(),
        symbol.to_string(),
        "1d".to_string(),
        "3mo".to_string(),
    ];
    let payload = run_bridge_timeout(&args, Duration::from_secs(45)).await?;
    Ok(parse_history(&payload, symbol))
}

/* ----------------------------------------------------------------- MFE/MAE */

fn compute_mfe_mae(
    series: &[PriceBar],
    entry: f64,
    stop_loss: Option<f64>,
    direction: &str,
    entry_time: &str,
    exit_time: &str,
) -> (Option<f64>, Option<f64>) {
    let Some(stop) = stop_loss.filter(|s| *s > 0.0) else {
        return (None, None);
    };
    if entry <= 0.0 {
        return (None, None);
    }
    let risk_per_unit = (entry - stop).abs();
    if risk_per_unit <= 0.0 {
        return (None, None);
    }
    let entry_day: String = entry_time.chars().take(10).collect();
    let exit_day: String = exit_time.chars().take(10).collect();
    let sign = if direction == "LONG" { 1.0 } else { -1.0 };
    let mut mfe = 0.0_f64;
    let mut mae = 0.0_f64;
    let mut saw_bar = false;
    for bar in series {
        let day: String = bar.date.chars().take(10).collect();
        if day < entry_day || day > exit_day {
            continue;
        }
        let high = bar.high.unwrap_or(bar.close);
        let low = bar.low.unwrap_or(bar.close);
        let favorable = if direction == "LONG" { high } else { low };
        let adverse = if direction == "LONG" { low } else { high };
        let fav_r = ((favorable - entry) * sign) / risk_per_unit;
        let adv_r = ((adverse - entry) * sign) / risk_per_unit;
        saw_bar = true;
        if fav_r > mfe {
            mfe = fav_r;
        }
        if adv_r < mae {
            mae = adv_r;
        }
    }
    if saw_bar {
        (Some(mfe), Some(mae))
    } else {
        (Some(0.0), Some(0.0))
    }
}

/* ---------------------------------------------------------- market context */

#[derive(Clone, Debug)]
struct MarketContext {
    trend: &'static str,
    vwap: Option<&'static str>,
    ema50_above_ema200: Option<bool>,
    adx: Option<f64>,
    atr: Option<f64>,
    regime: &'static str,
    volatility: &'static str,
    session: Option<&'static str>,
}

fn default_context() -> MarketContext {
    MarketContext {
        trend: "Neutral",
        vwap: None,
        ema50_above_ema200: None,
        adx: None,
        atr: None,
        regime: "Ranging",
        volatility: "medium",
        session: None,
    }
}

fn sma(values: &[f64], period: usize) -> Option<f64> {
    if values.len() < period {
        return None;
    }
    let slice = &values[values.len() - period..];
    Some(slice.iter().sum::<f64>() / period as f64)
}

fn ema(values: &[f64], period: usize) -> Option<f64> {
    if values.len() < period {
        return None;
    }
    let k = 2.0 / (period as f64 + 1.0);
    let mut e = values[..period].iter().sum::<f64>() / period as f64;
    for v in &values[period..] {
        e = v * k + e * (1.0 - k);
    }
    Some(e)
}

fn atr(bars: &[PriceBar], period: usize) -> Option<f64> {
    if bars.len() < period + 1 {
        return None;
    }
    let mut trs: Vec<f64> = Vec::new();
    for i in 1..bars.len() {
        let prev_close = bars[i - 1].close;
        let high = bars[i].high.unwrap_or(bars[i].close);
        let low = bars[i].low.unwrap_or(bars[i].close);
        let tr = (high - low)
            .max((high - prev_close).abs())
            .max((low - prev_close).abs());
        trs.push(tr);
    }
    if trs.len() < period {
        return None;
    }
    let slice = &trs[trs.len() - period..];
    Some(slice.iter().sum::<f64>() / period as f64)
}

fn adx(bars: &[PriceBar], period: usize) -> Option<f64> {
    if bars.len() < period * 2 {
        return None;
    }
    let mut plus_dm = 0.0_f64;
    let mut minus_dm = 0.0_f64;
    let mut tr_sum = 0.0_f64;
    for i in 1..bars.len() {
        let high = bars[i].high.unwrap_or(bars[i].close);
        let low = bars[i].low.unwrap_or(bars[i].close);
        let prev_high = bars[i - 1].high.unwrap_or(bars[i - 1].close);
        let prev_low = bars[i - 1].low.unwrap_or(bars[i - 1].close);
        let up_move = high - prev_high;
        let down_move = prev_low - low;
        if up_move > down_move && up_move > 0.0 {
            plus_dm += up_move;
        }
        if down_move > up_move && down_move > 0.0 {
            minus_dm += down_move;
        }
        tr_sum += (high - low)
            .max((high - prev_high).abs())
            .max((low - prev_low).abs());
    }
    if tr_sum <= 0.0 {
        return None;
    }
    let plus_di = (plus_dm / tr_sum) * 100.0;
    let minus_di = (minus_dm / tr_sum) * 100.0;
    let dx = if plus_di + minus_di > 0.0 {
        ((plus_di - minus_di).abs() / (plus_di + minus_di)) * 100.0
    } else {
        0.0
    };
    Some(dx)
}

fn vwap(bars: &[PriceBar], period: usize) -> Option<f64> {
    let start = bars.len().saturating_sub(period);
    let slice = &bars[start..];
    let mut pv = 0.0_f64;
    let mut v = 0.0_f64;
    for b in slice {
        let vol = b.volume.unwrap_or(0.0);
        let typical = b.high.unwrap_or(b.close) + b.low.unwrap_or(b.close) + b.close;
        pv += (typical / 3.0) * vol;
        v += vol;
    }
    if v > 0.0 {
        Some(pv / v)
    } else {
        None
    }
}

fn compute_market_context(series: &[PriceBar], _entry: f64, entry_time: &str) -> MarketContext {
    let entry_ts = parse_ms(entry_time);
    let up_to_entry: Vec<&PriceBar> = series
        .iter()
        .filter(|b| {
            let Some(ts) = parse_ms(&b.date) else {
                return false;
            };
            match entry_ts {
                Some(e) if e != 0 => ts <= e,
                _ => true,
            }
        })
        .collect();
    if up_to_entry.len() < 20 {
        return default_context();
    }
    let closes: Vec<f64> = up_to_entry.iter().map(|b| b.close).collect();
    let last = *closes.last().unwrap_or(&0.0);
    let e50 = ema(&closes, 50);
    let e200 = ema(&closes, 200);
    let s50 = sma(&closes, 50);
    let ema50_above = match (e50, e200) {
        (Some(a), Some(b)) => Some(a > b),
        _ => None,
    };
    let trend = match (e50, e200) {
        (Some(a), Some(b)) => {
            if a > b {
                "Bullish"
            } else if a < b {
                "Bearish"
            } else {
                "Neutral"
            }
        }
        _ => match s50 {
            Some(s) => {
                if last > s {
                    "Bullish"
                } else if last < s {
                    "Bearish"
                } else {
                    "Neutral"
                }
            }
            None => "Neutral",
        },
    };
    let vw = vwap(
        &up_to_entry.iter().map(|b| (*b).clone()).collect::<Vec<_>>(),
        20,
    );
    let vwap_pos = vw.map(|v| if last >= v { "above" } else { "below" });
    let adx_val = adx(
        &up_to_entry.iter().map(|b| (*b).clone()).collect::<Vec<_>>(),
        14,
    );
    let atr_val = atr(
        &up_to_entry.iter().map(|b| (*b).clone()).collect::<Vec<_>>(),
        14,
    );
    let regime = if adx_val.map(|v| v >= 25.0).unwrap_or(false) {
        "Trending"
    } else {
        "Ranging"
    };
    let mut volatility = "medium";
    if let Some(atr_v) = atr_val {
        if last > 0.0 {
            let atr_pct = (atr_v / last) * 100.0;
            volatility = if atr_pct > 2.0 {
                "high"
            } else if atr_pct < 0.8 {
                "low"
            } else {
                "medium"
            };
        }
    }
    let session = match entry_ts {
        None => "Sydney",
        Some(ts) => {
            let hour = ts.rem_euclid(86_400_000) / 3_600_000;
            if hour < 7 {
                "Asia"
            } else if hour < 13 {
                "London"
            } else if hour < 21 {
                "New York"
            } else {
                "Sydney"
            }
        }
    };
    MarketContext {
        trend,
        vwap: vwap_pos,
        ema50_above_ema200: ema50_above,
        adx: adx_val,
        atr: atr_val,
        regime,
        volatility,
        session: Some(session),
    }
}

/* ------------------------------------------------------------- route glue */

fn yahoo_ticker_for(symbol: &str) -> String {
    let s = symbol.to_uppercase();
    match s.as_str() {
        "XAUUSD" => "GC=F",
        "XAGUSD" => "SI=F",
        "NQ" => "NQ=F",
        "ES" => "ES=F",
        "YM" => "YM=F",
        "CL" | "WTI" => "CL=F",
        "BRENT" => "BZ=F",
        "BTCUSD" => "BTC-USD",
        "ETHUSD" => "ETH-USD",
        "EURUSD" => "EURUSD=X",
        "GBPUSD" => "GBPUSD=X",
        "USDJPY" => "JPY=X",
        "AUDUSD" => "AUDUSD=X",
        "USDCAD" => "CAD=X",
        "USDCHF" => "CHF=X",
        "NZDUSD" => "NZDUSD=X",
        _ => return s,
    }
    .to_string()
}

fn infer_market(symbol: &str) -> &'static str {
    let s = symbol.to_uppercase();
    if s.ends_with("USD") || s.ends_with("USDT") || s.contains('-') {
        "CRYPTO"
    } else {
        "US"
    }
}

fn iso_out(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(stem) = trimmed.strip_suffix("+00:00") {
        format!("{stem}Z")
    } else if trimmed.ends_with('Z') {
        trimmed.to_string()
    } else if let Some(ms) = parse_ms(trimmed) {
        iso_from_ms(ms)
    } else {
        trimmed.to_string()
    }
}

async fn get_market_intel(State(state): State<MarketIntelState>, Path(id): Path<String>) -> Response {
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to load market intel"})),
            )
                .into_response()
        }
    };
    let row = match sqlx::query(
        r#"SELECT id, symbol, direction, entry, exit, stopLoss, takeProfit,
                  entryTime, exitTime, rMultiple, mfe, mae
           FROM Trade WHERE id = ?1 AND profileId = ?2 LIMIT 1"#,
    )
    .bind(&id)
    .bind(&profile_id)
    .fetch_optional(pool)
    .await
    {
        Ok(Some(row)) => row,
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"error": "Trade not found"})),
            )
                .into_response()
        }
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response()
        }
    };
    let symbol: String = row.get("symbol");
    let direction: String = row.get("direction");
    let entry: f64 = row.get("entry");
    let exit: Option<f64> = row.get("exit");
    let stop_loss: Option<f64> = row.get("stopLoss");
    let take_profit: Option<f64> = row.get("takeProfit");
    let entry_time_raw: String = row.get("entryTime");
    let exit_time_raw: Option<String> = row.get("exitTime");
    let r_multiple: Option<f64> = row.get("rMultiple");
    let entry_time = iso_out(&entry_time_raw);
    let exit_time = exit_time_raw.as_deref().map(iso_out);

    let ticker = yahoo_ticker_for(&symbol);
    let market = infer_market(&ticker);
    let series = fetch_series(&ticker, market).await.unwrap_or_default();
    let source = if series.is_empty() { "none" } else { "yfinance" };

    let mut computed_mfe: Option<f64> = None;
    let mut computed_mae: Option<f64> = None;
    if let Some(exit_iso) = &exit_time {
        let (mfe, mae) = compute_mfe_mae(
            &series,
            entry,
            stop_loss,
            &direction,
            &entry_time,
            exit_iso,
        );
        computed_mfe = mfe;
        computed_mae = mae;
        if mfe.is_some() || mae.is_some() {
            let _ = sqlx::query("UPDATE Trade SET mfe = ?1, mae = ?2 WHERE id = ?3 AND profileId = ?4")
                .bind(mfe)
                .bind(mae)
                .bind(&id)
                .bind(&profile_id)
                .execute(pool)
                .await;
        }
    }

    let ctx = compute_market_context(&series, entry, &entry_time);
    // Save market context (upsert on tradeId).
    let existing_ctx = sqlx::query("SELECT id, createdAt FROM MarketContext WHERE tradeId = ?1 LIMIT 1")
        .bind(&id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    let ctx_id = existing_ctx
        .as_ref()
        .map(|r| r.get::<String, _>("id"))
        .unwrap_or_else(|| new_id("mc"));
    let created_at = existing_ctx
        .as_ref()
        .map(|r| r.get::<String, _>("createdAt"))
        .unwrap_or_else(iso_now);
    let save_result = sqlx::query(
        r#"INSERT INTO MarketContext
             (id, tradeId, trend, vwap, ema50AboveEma200, adx, atr, regime, volatility, session, raw, createdAt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, ?11)
           ON CONFLICT(tradeId) DO UPDATE SET
             trend = excluded.trend, vwap = excluded.vwap,
             ema50AboveEma200 = excluded.ema50AboveEma200,
             adx = excluded.adx, atr = excluded.atr, regime = excluded.regime,
             volatility = excluded.volatility, session = excluded.session"#,
    )
    .bind(&ctx_id)
    .bind(&id)
    .bind(ctx.trend)
    .bind(ctx.vwap)
    .bind(ctx.ema50_above_ema200.map(|b| if b { 1_i64 } else { 0_i64 }))
    .bind(ctx.adx)
    .bind(ctx.atr)
    .bind(ctx.regime)
    .bind(ctx.volatility)
    .bind(ctx.session)
    .bind(&created_at)
    .execute(pool)
    .await;
    let market_context = if save_result.is_ok() {
        json!({
            "id": ctx_id,
            "tradeId": id,
            "trend": ctx.trend,
            "vwap": ctx.vwap,
            "ema50AboveEma200": ctx.ema50_above_ema200,
            "adx": ctx.adx,
            "atr": ctx.atr,
            "regime": ctx.regime,
            "volatility": ctx.volatility,
            "session": ctx.session,
            "raw": Value::Null,
            "createdAt": created_at,
        })
    } else {
        // Fall back to the stored row if the write failed (mirrors savedCtx ?? existing).
        sqlx::query("SELECT * FROM MarketContext WHERE tradeId = ?1 LIMIT 1")
            .bind(&id)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten()
            .map(|r| {
                let ema: Option<i64> = r.get("ema50AboveEma200");
                json!({
                    "id": r.get::<String, _>("id"),
                    "tradeId": r.get::<String, _>("tradeId"),
                    "trend": r.get::<Option<String>, _>("trend"),
                    "vwap": r.get::<Option<String>, _>("vwap"),
                    "ema50AboveEma200": ema.map(|v| v != 0),
                    "adx": r.get::<Option<f64>, _>("adx"),
                    "atr": r.get::<Option<f64>, _>("atr"),
                    "regime": r.get::<Option<String>, _>("regime"),
                    "volatility": r.get::<Option<String>, _>("volatility"),
                    "session": r.get::<Option<String>, _>("session"),
                    "raw": r.get::<Option<String>, _>("raw"),
                    "createdAt": r.get::<String, _>("createdAt"),
                })
            })
            .unwrap_or(Value::Null)
    };

    let trade_json = json!({
        "id": id,
        "symbol": symbol,
        "direction": direction,
        "entry": entry,
        "exit": exit,
        "stopLoss": stop_loss,
        "takeProfit": take_profit,
        "entryTime": entry_time,
        "exitTime": exit_time,
        "rMultiple": r_multiple,
        "mfe": computed_mfe,
        "mae": computed_mae,
    });
    let series_json: Vec<Value> = series.iter().map(bar_to_json).collect();
    Json(json!({
        "trade": trade_json,
        "series": series_json,
        "marketContext": market_context,
        "source": source,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bars(count: usize, start: f64, step: f64) -> Vec<PriceBar> {
        let mut out = Vec::new();
        let base_day = 20_000i64; // arbitrary day count
        for i in 0..count {
            let close = start + step * i as f64;
            let day = iso_from_ms((base_day + i as i64) * 86_400_000);
            let date = day[..10].to_string();
            out.push(PriceBar {
                date,
                open: Some(close - 0.5),
                high: Some(close + 1.0),
                low: Some(close - 1.0),
                close,
                volume: Some(1000.0),
            });
        }
        out
    }

    #[test]
    fn mfe_mae_measures_window_in_r() {
        let series = vec![
            PriceBar { date: "2026-01-01".into(), open: Some(100.0), high: Some(104.0), low: Some(99.0), close: 102.0, volume: None },
            PriceBar { date: "2026-01-02".into(), open: Some(102.0), high: Some(106.0), low: Some(97.0), close: 105.0, volume: None },
            PriceBar { date: "2026-01-03".into(), open: None, high: Some(200.0), low: Some(50.0), close: 120.0, volume: None },
        ];
        let (mfe, mae) = compute_mfe_mae(
            &series,
            100.0,
            Some(98.0),
            "LONG",
            "2026-01-01T10:00:00.000Z",
            "2026-01-02T16:00:00.000Z",
        );
        // risk per unit 2; high 106 => +3R; low 97 => -1.5R
        assert_eq!(mfe, Some(3.0));
        assert_eq!(mae, Some(-1.5));
        // Open trade / missing stop -> nulls.
        assert_eq!(compute_mfe_mae(&series, 100.0, None, "LONG", "2026-01-01", "2026-01-02"), (None, None));
        // SHORT flips favorable/adverse: low 97 => +1.5R, high 106 => -3R.
        let (smfe, smae) = compute_mfe_mae(
            &series,
            100.0,
            Some(102.0),
            "SHORT",
            "2026-01-01T10:00:00.000Z",
            "2026-01-02T16:00:00.000Z",
        );
        assert_eq!(smfe, Some(1.5));
        assert_eq!(smae, Some(-3.0));
    }

    #[test]
    fn market_context_defaults_and_trend_computation() {
        let short = bars(10, 100.0, 1.0);
        let ctx = compute_market_context(&short, 110.0, "1999-01-01T10:00:00.000Z");
        assert_eq!(ctx.trend, "Neutral");
        assert_eq!(ctx.regime, "Ranging");
        assert_eq!(ctx.volatility, "medium");
        assert_eq!(ctx.session, None);
        assert!(ctx.vwap.is_none());

        let uptrend = bars(210, 100.0, 0.5);
        let last_day = uptrend.last().unwrap().date.clone();
        let ctx = compute_market_context(&uptrend, 205.0, &format!("{last_day}T14:00:00.000Z"));
        assert_eq!(ctx.trend, "Bullish");
        assert_eq!(ctx.ema50_above_ema200, Some(true));
        assert_eq!(ctx.vwap, Some("above"));
        assert_eq!(ctx.session, Some("New York"));
        assert!(ctx.adx.is_some());
        assert!(ctx.atr.is_some());
    }

    #[test]
    fn parses_bridge_history_and_ticker_mapping() {
        assert_eq!(yahoo_ticker_for("xauusd"), "GC=F");
        assert_eq!(yahoo_ticker_for("aapl"), "AAPL");
        assert_eq!(infer_market("BTC-USD"), "CRYPTO");
        assert_eq!(infer_market("EURUSD=X"), "US");
        let payload = json!({"history": {"AAPL": [
            {"date": "2026-01-02", "open": 100.0, "high": 102.0, "low": 99.0, "close": 101.0, "volume": 500.0},
            {"date": "2026-01-03", "open": 101.0, "high": 103.0, "low": 100.0, "close": 102.5}
        ]}});
        let parsed = parse_history(&payload, "AAPL");
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].date, "2026-01-02");
        assert_eq!(parsed[1].close, 102.5);
        assert!(parsed[1].volume.is_none());
    }
}
