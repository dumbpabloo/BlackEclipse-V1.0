//! Native `GET /api/journal/reviews` — deterministic weekly reviews (last 4
//! weeks) and monthly trading wrapped reports from the trader's closed trades.
//! Mirrors `weekly.ts`, `wrapped.ts`, `performance.ts`, `dimensions.ts`,
//! `discipline.ts`, `psychology.ts`, `format.ts` and the former Next route.

use std::collections::HashMap;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};

use crate::journal_trades::{guest_profile, iso_from_ms, list_trade_rows, now_ms, parse_ms};

#[derive(Clone)]
struct JournalReviewsState {
    db: JddsDb,
}

pub fn build_journal_reviews_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/journal/reviews", get(get_reviews))
        .with_state(JournalReviewsState { db })
}

/* --------------------------------------------------------------- records */

#[derive(Clone)]
pub(crate) struct TradeRec {
    #[allow(dead_code)]
    pub id: String,
    pub symbol: String,
    pub direction: String,
    pub entry: f64,
    pub quantity: f64,
    pub stop_loss: Option<f64>,
    pub take_profit: Option<f64>,
    pub exit_time: String,
    pub timeframe: Option<String>,
    pub session: Option<String>,
    pub market_regime: Option<String>,
    pub trend: Option<String>,
    pub emotion: Option<String>,
    pub confidence: Option<f64>,
    pub mistakes: Option<String>,
    pub status: String,
    pub strategy_id: Option<String>,
    pub strategy_name: Option<String>,
    pub setup_id: Option<String>,
    pub setup_name: Option<String>,
    #[allow(dead_code)]
    pub account_id: Option<String>,
    pub account_name: Option<String>,
    pub magic: Option<i64>,
    pub commission: f64,
    pub fee: f64,
    pub pnl: f64,
    pub risk_amount: Option<f64>,
    pub r_multiple: f64,
    pub actual_rr: Option<f64>,
    pub duration_sec: Option<i64>,
    pub mfe: Option<f64>,
    pub mae: Option<f64>,
}

fn v_str(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn v_f64(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn v_opt_f64(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}

impl TradeRec {
    pub(crate) fn from_json(v: &Value) -> Self {
        TradeRec {
            id: v_str(v, "id").unwrap_or_default(),
            symbol: v_str(v, "symbol").unwrap_or_default(),
            direction: v_str(v, "direction").unwrap_or_default(),
            entry: v_f64(v, "entry"),
            quantity: v_f64(v, "quantity"),
            stop_loss: v_opt_f64(v, "stopLoss"),
            take_profit: v_opt_f64(v, "takeProfit"),
            exit_time: v_str(v, "exitTime")
                .or_else(|| v_str(v, "entryTime"))
                .unwrap_or_default(),
            timeframe: v_str(v, "timeframe"),
            session: v_str(v, "session"),
            market_regime: v_str(v, "marketRegime"),
            trend: v_str(v, "trend"),
            emotion: v_str(v, "emotion"),
            confidence: v_opt_f64(v, "confidence"),
            mistakes: v_str(v, "mistakes"),
            status: v_str(v, "status").unwrap_or_default(),
            strategy_id: v_str(v, "strategyId"),
            strategy_name: v_str(v, "strategyName"),
            setup_id: v_str(v, "setupId"),
            setup_name: v_str(v, "setupName"),
            account_id: v_str(v, "accountId"),
            account_name: v_str(v, "accountName"),
            magic: v.get("magic").and_then(Value::as_i64),
            commission: v_f64(v, "commission"),
            fee: v_f64(v, "fee"),
            pnl: v_f64(v, "pnl"),
            risk_amount: v_opt_f64(v, "riskAmount"),
            r_multiple: v_f64(v, "rMultiple"),
            actual_rr: v_opt_f64(v, "actualRR"),
            duration_sec: v.get("durationSec").and_then(Value::as_i64),
            mfe: v_opt_f64(v, "mfe"),
            mae: v_opt_f64(v, "mae"),
        }
    }
}

pub(crate) fn load_trade_records(rows: &[Value]) -> Vec<TradeRec> {
    rows.iter().map(TradeRec::from_json).collect()
}

/* -------------------------------------------------------------- trade math */

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Outcome {
    Win,
    Loss,
    Breakeven,
}

pub(crate) fn has_r_basis(t: &TradeRec) -> bool {
    t.risk_amount.map(|r| r > 0.0).unwrap_or(false)
}

pub(crate) fn classify_outcome(t: &TradeRec) -> Outcome {
    if has_r_basis(t) {
        if t.r_multiple > 0.0 {
            Outcome::Win
        } else if t.r_multiple < 0.0 {
            Outcome::Loss
        } else {
            Outcome::Breakeven
        }
    } else if t.pnl > 0.0 {
        Outcome::Win
    } else if t.pnl < 0.0 {
        Outcome::Loss
    } else {
        Outcome::Breakeven
    }
}

pub(crate) fn is_closed(t: &TradeRec) -> bool {
    t.status == "closed"
}

pub(crate) fn parse_mistakes(t: &TradeRec) -> Vec<String> {
    let Some(raw) = t.mistakes.as_deref().filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v.as_array().cloned())
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/* ------------------------------------------------------------- performance */

#[derive(Clone)]
pub(crate) struct PerfStats {
    pub total_trades: usize,
    pub win_rate: f64,
    pub net_pnl: f64,
    pub r_available: bool,
    pub net_r: f64,
    pub expectancy: f64,
    pub profit_factor: f64,
    pub max_drawdown: f64,
}

pub(crate) fn compute_perf(trades: &[TradeRec]) -> PerfStats {
    let closed: Vec<&TradeRec> = trades.iter().filter(|t| is_closed(t)).collect();
    let n = closed.len();
    let wins: Vec<&TradeRec> = closed
        .iter()
        .copied()
        .filter(|t| classify_outcome(t) == Outcome::Win)
        .collect();
    let losses: Vec<&TradeRec> = closed
        .iter()
        .copied()
        .filter(|t| classify_outcome(t) == Outcome::Loss)
        .collect();
    let r_available = closed.iter().any(|t| has_r_basis(t));
    let win_rate = if n > 0 { wins.len() as f64 / n as f64 } else { 0.0 };
    let net_pnl: f64 = closed.iter().map(|t| t.pnl).sum();
    let net_r: f64 = closed.iter().map(|t| t.r_multiple).sum();
    let expectancy = if n > 0 { net_r / n as f64 } else { 0.0 };
    let gross_win: f64 = wins.iter().map(|t| t.pnl.max(0.0)).sum();
    let gross_loss: f64 = losses.iter().map(|t| t.pnl.min(0.0)).sum::<f64>().abs();
    let profit_factor = if gross_loss > 0.0 {
        gross_win / gross_loss
    } else if gross_win > 0.0 {
        f64::INFINITY
    } else {
        0.0
    };
    let mut sorted = closed.clone();
    sorted.sort_by(|a, b| {
        parse_ms(&a.exit_time)
            .unwrap_or(0)
            .cmp(&parse_ms(&b.exit_time).unwrap_or(0))
    });
    let mut equity = 0.0;
    let mut peak = 0.0;
    let mut max_drawdown = 0.0;
    for t in &sorted {
        equity += t.r_multiple;
        if equity > peak {
            peak = equity;
        }
        let dd = peak - equity;
        if dd > max_drawdown {
            max_drawdown = dd;
        }
    }
    PerfStats {
        total_trades: n,
        win_rate,
        net_pnl,
        r_available,
        net_r,
        expectancy,
        profit_factor,
        max_drawdown,
    }
}

/* -------------------------------------------------------------- dimensions */

#[derive(Clone)]
pub(crate) struct DimRow {
    pub key: String,
    pub trades: usize,
    pub wins: usize,
    pub losses: usize,
    pub win_rate: f64,
    pub net_r: f64,
    pub net_pnl: f64,
    pub expectancy: f64,
    pub profit_factor: f64,
}

fn finite_or_null(v: f64) -> Value {
    if v.is_finite() {
        json!(v)
    } else {
        Value::Null
    }
}

impl DimRow {
    pub(crate) fn to_json(&self) -> Value {
        json!({
            "key": self.key,
            "trades": self.trades,
            "wins": self.wins,
            "losses": self.losses,
            "winRate": self.win_rate,
            "netR": self.net_r,
            "netPnl": self.net_pnl,
            "expectancy": self.expectancy,
            "profitFactor": finite_or_null(self.profit_factor),
        })
    }
}

pub(crate) fn breakdown<F>(trades: &[TradeRec], extract: F) -> Vec<DimRow>
where
    F: Fn(&TradeRec) -> Option<String>,
{
    let mut order: Vec<String> = Vec::new();
    let mut groups: HashMap<String, Vec<&TradeRec>> = HashMap::new();
    for t in trades {
        if !is_closed(t) {
            continue;
        }
        let Some(key) = extract(t).filter(|k| !k.is_empty()) else {
            continue;
        };
        if !groups.contains_key(&key) {
            order.push(key.clone());
        }
        groups.entry(key).or_default().push(t);
    }
    let mut rows: Vec<DimRow> = Vec::new();
    for key in order {
        let group = &groups[&key];
        let wins: Vec<&&TradeRec> = group
            .iter()
            .filter(|t| classify_outcome(t) == Outcome::Win)
            .collect();
        let losses: Vec<&&TradeRec> = group
            .iter()
            .filter(|t| classify_outcome(t) == Outcome::Loss)
            .collect();
        let net_r: f64 = group.iter().map(|t| t.r_multiple).sum();
        let net_pnl: f64 = group.iter().map(|t| t.pnl).sum();
        let gross_win: f64 = wins.iter().map(|t| t.pnl.max(0.0)).sum();
        let gross_loss: f64 = losses
            .iter()
            .map(|t| t.pnl.min(0.0))
            .sum::<f64>()
            .abs();
        let profit_factor = if gross_loss > 0.0 {
            gross_win / gross_loss
        } else if gross_win > 0.0 {
            f64::INFINITY
        } else {
            0.0
        };
        let n = group.len();
        rows.push(DimRow {
            key,
            trades: n,
            wins: wins.len(),
            losses: losses.len(),
            win_rate: if n > 0 { wins.len() as f64 / n as f64 } else { 0.0 },
            net_r,
            net_pnl,
            expectancy: if n > 0 { net_r / n as f64 } else { 0.0 },
            profit_factor,
        });
    }
    let any_r = rows.iter().any(|r| r.net_r != 0.0);
    rows.sort_by(|a, b| {
        let (x, y) = if any_r {
            (a.net_r, b.net_r)
        } else {
            (a.net_pnl, b.net_pnl)
        };
        y.partial_cmp(&x).unwrap_or(std::cmp::Ordering::Equal)
    });
    rows
}

fn by_symbol(trades: &[TradeRec]) -> Vec<DimRow> {
    breakdown(trades, |t| Some(t.symbol.clone()))
}

fn by_setup(trades: &[TradeRec]) -> Vec<DimRow> {
    breakdown(trades, |t| {
        t.setup_name
            .clone()
            .or_else(|| t.setup_id.clone())
    })
}

fn by_session(trades: &[TradeRec]) -> Vec<DimRow> {
    breakdown(trades, |t| t.session.clone())
}

fn by_emotion(trades: &[TradeRec]) -> Vec<DimRow> {
    breakdown(trades, |t| t.emotion.clone())
}

const WEEKDAYS: &[&str] = &[
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

fn utc_weekday(ms: i64) -> usize {
    let days = ms.div_euclid(86_400_000);
    (((days + 4) % 7 + 7) % 7) as usize
}

fn by_day_of_week(trades: &[TradeRec]) -> Vec<DimRow> {
    breakdown(trades, |t| {
        parse_ms(&t.exit_time).map(|ms| WEEKDAYS[utc_weekday(ms)].to_string())
    })
}

fn by_hour(trades: &[TradeRec]) -> Vec<DimRow> {
    breakdown(trades, |t| {
        parse_ms(&t.exit_time).map(|ms| format!("{:02}:00", ms.rem_euclid(86_400_000) / 3_600_000))
    })
}

pub(crate) fn by_confidence(trades: &[TradeRec]) -> Vec<DimRow> {
    let mapped: Vec<TradeRec> = trades
        .iter()
        .filter(|t| is_closed(t) && t.confidence.is_some())
        .map(|t| {
            let mut copy = t.clone();
            let c = t.confidence.unwrap_or(0.0);
            let text = if c.fract() == 0.0 {
                format!("{}", c as i64)
            } else {
                format!("{c}")
            };
            copy.emotion = Some(format!("Confidence {text}"));
            copy
        })
        .collect();
    by_emotion(&mapped)
}

fn biggest_leak(trades: &[TradeRec]) -> Option<DimRow> {
    let rows = by_emotion(trades);
    let mut negative: Vec<DimRow> = rows.into_iter().filter(|r| r.net_r < 0.0).collect();
    negative.pop()
}

pub(crate) fn confidence_correlation(trades: &[TradeRec]) -> Option<f64> {
    let pts: Vec<(f64, f64)> = trades
        .iter()
        .filter(|t| is_closed(t) && t.confidence.is_some())
        .map(|t| (t.confidence.unwrap_or(0.0), t.r_multiple))
        .collect();
    if pts.len() < 3 {
        return None;
    }
    let n = pts.len() as f64;
    let sum_x: f64 = pts.iter().map(|p| p.0).sum();
    let sum_y: f64 = pts.iter().map(|p| p.1).sum();
    let sum_xy: f64 = pts.iter().map(|p| p.0 * p.1).sum();
    let sum_x2: f64 = pts.iter().map(|p| p.0 * p.0).sum();
    let sum_y2: f64 = pts.iter().map(|p| p.1 * p.1).sum();
    let denom = ((n * sum_x2 - sum_x * sum_x) * (n * sum_y2 - sum_y * sum_y)).sqrt();
    if denom == 0.0 {
        None
    } else {
        Some((n * sum_xy - sum_x * sum_y) / denom)
    }
}

/* --------------------------------------------------------------- discipline */

const WEIGHTS_RISK: f64 = 25.0;
const WEIGHTS_STRATEGY: f64 = 25.0;
const WEIGHTS_STOP: f64 = 20.0;
const WEIGHTS_OVERTRADING: f64 = 15.0;
const WEIGHTS_EXECUTION: f64 = 15.0;

pub(crate) fn compute_discipline(
    trades: &[TradeRec],
    account_size: Option<f64>,
    risk_per_trade: Option<f64>,
) -> Value {
    let closed: Vec<&TradeRec> = trades.iter().filter(|t| is_closed(t)).collect();
    let n = closed.len();
    if n == 0 {
        return json!({"risk": 0, "strategy": 0, "stop": 0, "overtrading": 0, "execution": 0, "total": 0});
    }
    let max_risk = account_size
        .filter(|v| *v > 0.0)
        .map(|size| size * risk_per_trade.filter(|v| *v > 0.0).unwrap_or(0.01));
    let risk_ok = closed
        .iter()
        .filter(|t| {
            let Some(risk) = t.risk_amount else {
                return false;
            };
            if let Some(max) = max_risk {
                return risk <= max;
            }
            let notional = t.entry * t.quantity;
            notional > 0.0 && risk / notional <= 0.01
        })
        .count();
    let risk = (risk_ok as f64 / n as f64) * WEIGHTS_RISK;

    let with_plan = closed
        .iter()
        .filter(|t| {
            t.strategy_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
                || t.setup_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
        })
        .count();
    let strategy = (with_plan as f64 / n as f64) * WEIGHTS_STRATEGY;

    let with_stop = closed.iter().filter(|t| t.stop_loss.is_some()).count();
    let stop = (with_stop as f64 / n as f64) * WEIGHTS_STOP;

    let mut by_day: Vec<(String, i64)> = Vec::new();
    for t in &closed {
        let day: String = t.exit_time.chars().take(10).collect();
        if let Some((_, count)) = by_day.iter_mut().find(|(d, _)| *d == day) {
            *count += 1;
        } else {
            by_day.push((day, 1));
        }
    }
    let mut overtrading_score = WEIGHTS_OVERTRADING;
    for (_, count) in &by_day {
        if *count > 3 {
            overtrading_score -= (*count - 3) as f64 * 2.0;
        }
    }
    let overtrading = overtrading_score
        .max(0.0)
        .min(WEIGHTS_OVERTRADING);

    let mut execution = WEIGHTS_EXECUTION;
    for t in &closed {
        let mistakes = parse_mistakes(t);
        if !mistakes.is_empty() {
            execution -= (mistakes.len() as f64 * 3.0).min(WEIGHTS_EXECUTION);
        }
        if matches!(t.emotion.as_deref(), Some("Revenge") | Some("FOMO")) {
            execution -= 2.0;
        }
    }
    let execution_score = execution.max(0.0).min(WEIGHTS_EXECUTION);

    let total = (risk + strategy + stop + overtrading + execution_score).round();
    json!({
        "risk": risk.round(),
        "strategy": strategy.round(),
        "stop": stop.round(),
        "overtrading": overtrading.round(),
        "execution": execution_score.round(),
        "total": total,
    })
}

/* ---------------------------------------------------------------- format */

pub(crate) fn fmt_r(v: f64) -> String {
    format!("{}{:.2}R", if v >= 0.0 { "+" } else { "" }, v)
}

pub(crate) fn fmt_money(v: f64) -> String {
    let abs = v.abs();
    let sign = if v < 0.0 {
        "-"
    } else if v > 0.0 {
        "+"
    } else {
        ""
    };
    if abs >= 1e6 {
        format!("{sign}${:.2}M", abs / 1e6)
    } else if abs >= 1e3 {
        format!("{sign}${:.1}K", abs / 1e3)
    } else {
        format!("{sign}${abs:.2}")
    }
}

/* --------------------------------------------------------------- reviews */

pub(crate) fn filter_by_range<'a>(trades: &'a [TradeRec], start: &str, end: &str) -> Vec<&'a TradeRec> {
    let s = parse_ms(&format!("{start}T00:00:00Z")).unwrap_or(0);
    let e = parse_ms(&format!("{end}T23:59:59.999Z")).unwrap_or(0);
    trades
        .iter()
        .filter(|t| {
            let Some(ts) = parse_ms(&t.exit_time) else {
                return false;
            };
            ts >= s && ts <= e
        })
        .collect()
}

fn row_value(row: &DimRow, r_available: bool) -> f64 {
    if r_available {
        row.net_r
    } else {
        row.net_pnl
    }
}

fn label_for(v: f64, r_available: bool) -> String {
    if r_available {
        fmt_r(v)
    } else {
        fmt_money(v)
    }
}

fn dedupe_dim(rows: Vec<DimRow>, r_available: bool) -> Vec<DimRow> {
    let mut kept: Vec<DimRow> = Vec::new();
    for row in rows {
        if let Some(idx) = kept.iter().position(|r| r.key == row.key) {
            if row_value(&row, r_available).abs() > row_value(&kept[idx], r_available).abs() {
                kept[idx] = row;
            }
        } else {
            kept.push(row);
        }
    }
    kept.sort_by(|a, b| {
        row_value(b, r_available)
            .partial_cmp(&row_value(a, r_available))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    kept.truncate(4);
    kept
}

pub(crate) fn build_weekly_review(trades: &[TradeRec], start: &str, end: &str) -> Value {
    let range = filter_by_range(trades, start, end);
    let range_owned: Vec<TradeRec> = range.into_iter().cloned().collect();
    let perf = compute_perf(&range_owned);
    let symbols = by_symbol(&range_owned);
    let setups = by_setup(&range_owned);
    let sessions = by_session(&range_owned);
    let days = by_day_of_week(&range_owned);
    let hours = by_hour(&range_owned);
    let leak = biggest_leak(&range_owned);
    let r_available = perf.r_available;
    let mut worked: Vec<DimRow> = Vec::new();
    let mut hurt: Vec<DimRow> = Vec::new();
    for row in symbols
        .into_iter()
        .chain(setups.into_iter())
        .chain(sessions.iter().cloned())
    {
        let v = row_value(&row, r_available);
        if v > 0.0 {
            worked.push(row);
        } else if v < 0.0 {
            hurt.push(row);
        }
    }
    let worked = dedupe_dim(worked, r_available);
    let hurt = dedupe_dim(hurt, r_available);
    let best_day = hours.first().map(|r| r.key.clone()).unwrap_or_default();

    let mut sections: Vec<Value> = Vec::new();
    sections.push(json!({
        "title": "What Worked",
        "items": worked.iter().map(|r| {
            let v = row_value(r, r_available);
            json!({"label": r.key, "value": label_for(v, r_available), "tone": if v >= 0.0 { "pos" } else { "neg" }})
        }).collect::<Vec<_>>(),
    }));
    sections.push(json!({
        "title": "What Hurt",
        "items": hurt.iter().map(|r| {
            let v = row_value(r, r_available);
            json!({"label": r.key, "value": label_for(v, r_available), "tone": if v < 0.0 { "neg" } else { "pos" }})
        }).collect::<Vec<_>>(),
    }));
    sections.push(json!({
        "title": "Sessions",
        "items": sessions.iter().take(3).map(|r| {
            let v = row_value(r, r_available);
            json!({"label": r.key, "value": label_for(v, r_available), "tone": if v >= 0.0 { "pos" } else { "neg" }})
        }).collect::<Vec<_>>(),
    }));
    sections.push(json!({
        "title": "Days of Week",
        "items": days.iter().take(3).map(|r| {
            let v = row_value(r, r_available);
            json!({"label": r.key, "value": label_for(v, r_available), "tone": if v >= 0.0 { "pos" } else { "neg" }})
        }).collect::<Vec<_>>(),
    }));

    json!({
        "periodStart": start,
        "periodEnd": end,
        "performance": {
            "trades": perf.total_trades,
            "winRate": perf.win_rate,
            "netR": perf.net_r,
            "netPnl": perf.net_pnl,
            "profitFactor": finite_or_null(perf.profit_factor),
            "rAvailable": r_available,
        },
        "whatWorked": worked.iter().map(DimRow::to_json).collect::<Vec<_>>(),
        "whatHurt": hurt.iter().map(DimRow::to_json).collect::<Vec<_>>(),
        "biggestLeak": leak.map(|r| r.to_json()),
        "bestDay": best_day,
        "discipline": if perf.total_trades > 0 {
            compute_discipline(&range_owned, None, None)["total"].as_f64().unwrap_or(0.0)
        } else {
            0.0
        },
        "sections": sections,
    })
}

pub(crate) fn build_recent_weekly_reviews(trades: &[TradeRec], weeks: usize) -> Vec<Value> {
    let today_ms = now_ms();
    let today_days = today_ms.div_euclid(86_400_000);
    let end_dow = (((today_days + 4) % 7 + 7) % 7) as i64;
    let end_days = today_days + ((7 - end_dow) % 7);
    let end_ms = end_days * 86_400_000;
    let mut out = Vec::new();
    for i in 0..weeks {
        let week_end = end_ms - i as i64 * 7 * 86_400_000;
        let week_start = week_end - 6 * 86_400_000;
        let s = iso_from_ms(week_start)[..10].to_string();
        let e = iso_from_ms(week_end)[..10].to_string();
        out.push(build_weekly_review(trades, &s, &e));
    }
    out
}

pub(crate) fn build_monthly_wrapped(trades: &[TradeRec], year: i64, month: i64) -> Value {
    let prefix = format!("{year}-{:02}", month + 1);
    let range: Vec<TradeRec> = trades
        .iter()
        .filter(|t| is_closed(t) && t.exit_time.starts_with(&prefix))
        .cloned()
        .collect();
    let perf = compute_perf(&range);
    let symbols = by_symbol(&range);
    let setups = by_setup(&range);
    let sessions = by_session(&range);
    let hours = by_hour(&range);
    let confidence = by_confidence(&range);
    let month_names = [
        "January", "February", "March", "April", "May", "June", "July", "August", "September",
        "October", "November", "December",
    ];
    let month_name = if (0..12).contains(&month) {
        month_names[month as usize]
    } else {
        ""
    };
    json!({
        "year": year,
        "month": month,
        "label": format!("{month_name} {year}").trim().to_string(),
        "performance": {
            "trades": perf.total_trades,
            "winRate": perf.win_rate,
            "netR": perf.net_r,
            "netPnl": perf.net_pnl,
            "profitFactor": finite_or_null(perf.profit_factor),
            "expectancy": perf.expectancy,
            "maxDrawdown": perf.max_drawdown,
            "rAvailable": perf.r_available,
        },
        "bestSetup": setups.first().map(DimRow::to_json),
        "bestMarket": symbols.first().map(DimRow::to_json),
        "bestSession": sessions.first().map(DimRow::to_json),
        "bestHour": hours.first().map(DimRow::to_json),
        "biggestLeak": biggest_leak(&range).map(|r| r.to_json()),
        "bestConfidence": confidence.first().map(DimRow::to_json),
        "confidenceCorrelation": confidence_correlation(&range),
        "discipline": if perf.total_trades > 0 {
            compute_discipline(&range, None, None)["total"].as_f64().unwrap_or(0.0)
        } else {
            0.0
        },
    })
}

/* ------------------------------------------------------------------ route */

fn utc_year_month() -> (i64, i64) {
    let iso = iso_from_ms(now_ms());
    let year = iso.get(0..4).and_then(|s| s.parse::<i64>().ok()).unwrap_or(1970);
    let month = iso.get(5..7).and_then(|s| s.parse::<i64>().ok()).unwrap_or(1) - 1;
    (year, month)
}

async fn get_reviews(
    State(state): State<JournalReviewsState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let kind = params.get("type").cloned().unwrap_or_else(|| "weekly".into());
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to load reviews"})),
            )
                .into_response()
        }
    };
    let rows = match list_trade_rows(pool, &profile_id).await {
        Ok(rows) => rows,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to load reviews"})),
            )
                .into_response()
        }
    };
    let trades = load_trade_records(&rows);
    if kind == "monthly" {
        let (now_year, now_month) = utc_year_month();
        let year = params
            .get("year")
            .and_then(|s| s.trim().parse::<i64>().ok())
            .filter(|n| *n != 0)
            .unwrap_or(now_year);
        let month = params
            .get("month")
            .and_then(|s| s.trim().parse::<i64>().ok())
            .filter(|n| *n != 0)
            .unwrap_or(now_month);
        let wrapped = build_monthly_wrapped(&trades, year, month);
        return Json(json!({"wrapped": wrapped})).into_response();
    }
    let weeks = build_recent_weekly_reviews(&trades, 4);
    Json(json!({"weeks": weeks})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    fn trade(
        symbol: &str,
        exit_time: &str,
        pnl: f64,
        r_multiple: f64,
        risk_amount: Option<f64>,
        emotion: Option<&str>,
        session: Option<&str>,
    ) -> TradeRec {
        TradeRec {
            id: "t".into(),
            symbol: symbol.into(),
            direction: "LONG".into(),
            entry: 100.0,
            quantity: 1.0,
            stop_loss: Some(99.0),
            take_profit: None,
            exit_time: exit_time.into(),
            timeframe: None,
            session: session.map(str::to_string),
            market_regime: None,
            trend: None,
            emotion: emotion.map(str::to_string),
            confidence: Some(4.0),
            mistakes: Some("[]".into()),
            status: "closed".into(),
            strategy_id: Some("s1".into()),
            strategy_name: None,
            setup_id: None,
            setup_name: Some("FVG".into()),
            account_id: None,
            account_name: None,
            magic: None,
            commission: 0.0,
            fee: 0.0,
            pnl,
            risk_amount,
            r_multiple,
            actual_rr: None,
            duration_sec: None,
            mfe: None,
            mae: None,
        }
    }

    #[test]
    fn weekly_review_computes_worked_hurt_leak_and_discipline() {
        // Week Mon 2026-01-05 .. Sun 2026-01-11 (exit times within range).
        let trades = vec![
            trade("AAPL", "2026-01-05T14:30:00.000Z", 200.0, 2.0, Some(1.0), Some("Calm"), Some("NY")),
            trade("AAPL", "2026-01-06T14:30:00.000Z", -100.0, -1.0, Some(1.0), Some("FOMO"), Some("NY")),
            trade("MSFT", "2026-01-07T15:30:00.000Z", -150.0, -1.5, Some(1.0), Some("Revenge"), Some("NY")),
            trade("MSFT", "2026-01-08T15:30:00.000Z", -50.0, -0.5, None, Some("Revenge"), Some("Asia")),
            // Outside the range.
            trade("TSLA", "2026-02-01T15:30:00.000Z", 990.0, 9.9, Some(1.0), Some("Calm"), Some("NY")),
        ];
        let review = build_weekly_review(&trades, "2026-01-05", "2026-01-11");
        assert_eq!(review["periodStart"], "2026-01-05");
        assert_eq!(review["periodEnd"], "2026-01-11");
        let perf = &review["performance"];
        assert_eq!(perf["trades"], 4);
        assert_eq!(perf["winRate"], 0.25);
        assert_eq!(perf["netR"], -1.0);
        assert_eq!(perf["netPnl"], -100.0);
        assert!((perf["profitFactor"].as_f64().unwrap() - 200.0 / 300.0).abs() < 1e-12);
        assert_eq!(perf["rAvailable"], true);

        // MSFT: netR -2.0, AAPL: netR +1.0.
        let worked = review["whatWorked"].as_array().unwrap();
        assert_eq!(worked.len(), 1);
        assert_eq!(worked[0]["key"], "AAPL");
        let hurt = review["whatHurt"].as_array().unwrap();
        let msft = hurt.iter().find(|r| r["key"] == "MSFT").unwrap();
        assert_eq!(msft["netR"], -2.0);
        assert_eq!(msft["trades"], 2);
        assert_eq!(msft["profitFactor"], 0.0);

        // Emotion: Revenge -2.0, FOMO -1.0, Calm +2.0; biggest leak is the most negative.
        let leak = &review["biggestLeak"];
        assert_eq!(leak["key"], "Revenge");
        assert_eq!(leak["netR"], -2.0);

        // Discipline: risk 3/4*25=18.75→19; strategy 4/4*25=25; stop 4/4*20=20;
        // overtrading 15; execution 15 - 0 (Calm) - 2(FOMO) - 2(Revenge) - 2(Revenge) = 9;
        // total round(19+25+20+15+9? risk raw 18.75, total 87.75? Let's compute raw:
        // risk 18.75 + strategy 25 + stop 20 + overtrading 15 + execution 9 = 87.75 → 88.
        assert_eq!(review["discipline"], 88.0);

        let sections = review["sections"].as_array().unwrap();
        assert_eq!(sections.len(), 4);
        assert_eq!(sections[0]["title"], "What Worked");
        assert_eq!(sections[0]["items"][0]["label"], "AAPL");
        assert_eq!(sections[0]["items"][0]["value"], "+1.00R");
        assert_eq!(sections[0]["items"][0]["tone"], "pos");
        assert_eq!(sections[1]["title"], "What Hurt");
        // Rows are sorted best-to-worst (descending netR), so the most negative
        // row is last and the least-negative row leads the hurt list.
        assert_eq!(sections[1]["items"][0]["label"], "NY");
        assert_eq!(sections[1]["items"][0]["value"], "-0.50R");
        let last_hurt = sections[1]["items"].as_array().unwrap().last().unwrap();
        assert_eq!(last_hurt["label"], "MSFT");
        assert_eq!(last_hurt["value"], "-2.00R");
        assert_eq!(last_hurt["tone"], "neg");
        assert_eq!(sections[2]["items"][0]["label"], "NY");
        assert_eq!(sections[3]["items"].as_array().unwrap().len(), 3);
        assert_eq!(review["bestDay"], "14:00");
    }

    #[test]
    fn weekly_review_falls_back_to_pnl_when_no_r_basis() {
        let mut t1 = trade("AAPL", "2026-01-05T14:30:00.000Z", 200.0, 0.0, None, None, None);
        t1.setup_name = None;
        t1.strategy_id = None;
        t1.stop_loss = None;
        let review = build_weekly_review(&[t1], "2026-01-05", "2026-01-11");
        assert_eq!(review["performance"]["rAvailable"], false);
        assert_eq!(review["whatWorked"][0]["key"], "AAPL");
        let sections = review["sections"].as_array().unwrap();
        assert_eq!(sections[0]["items"][0]["value"], "+$200.00");
    }

    #[test]
    fn monthly_wrapped_reports_best_dimensions_and_correlation() {
        let mut trades = Vec::new();
        for (i, (day, pnl, r, conf)) in [
            ("2026-03-02", 100.0, 1.0, 3.0),
            ("2026-03-03", -50.0, -0.5, 5.0),
            ("2026-03-04", 150.0, 1.5, 4.0),
        ]
        .iter()
        .enumerate()
        {
            let mut t = trade(
                if i == 0 { "AAPL" } else { "MSFT" },
                &format!("{day}T15:00:00.000Z"),
                *pnl,
                *r,
                Some(100.0),
                Some(if i == 0 { "Calm" } else { "FOMO" }),
                Some(if i < 2 { "NY" } else { "Asia" }),
            );
            t.confidence = Some(*conf);
            trades.push(t);
        }
        let wrapped = build_monthly_wrapped(&trades, 2026, 2);
        assert_eq!(wrapped["label"], "March 2026");
        assert_eq!(wrapped["performance"]["trades"], 3);
        assert_eq!(wrapped["performance"]["netR"], 2.0);
        assert_eq!(wrapped["performance"]["netPnl"], 200.0);
        assert_eq!(wrapped["performance"]["rAvailable"], true);
        assert_eq!(wrapped["bestSetup"]["key"], "FVG");
        assert_eq!(wrapped["bestMarket"]["key"], "AAPL");
        assert_eq!(wrapped["bestSession"]["key"], "Asia");
        assert!(wrapped["bestHour"].is_object());
        assert!(wrapped["bestConfidence"].is_object());
        assert!(wrapped["confidenceCorrelation"].is_number());
        assert!(wrapped["discipline"].is_number());
    }

    #[tokio::test]
    async fn reviews_route_returns_weekly_and_monthly_shapes() {
        let path = std::env::temp_dir().join(format!(
            "be-journal-reviews-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE JournalProfile (id TEXT PRIMARY KEY, userId TEXT, name TEXT, currency TEXT, riskPerTrade REAL, accountSize REAL, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE Strategy (id TEXT PRIMARY KEY, profileId TEXT, name TEXT)",
            "CREATE TABLE Setup (id TEXT PRIMARY KEY, profileId TEXT, name TEXT)",
            "CREATE TABLE TradingAccount (id TEXT PRIMARY KEY, profileId TEXT, name TEXT)",
            "CREATE TABLE Trade (id TEXT PRIMARY KEY, profileId TEXT, accountId TEXT, dayId TEXT, strategyId TEXT, setupId TEXT, symbol TEXT, direction TEXT, entry REAL, exit REAL, stopLoss REAL, takeProfit REAL, quantity REAL, entryTime TEXT, exitTime TEXT, timeframe TEXT, session TEXT, marketRegime TEXT, trend TEXT, confluences INTEGER, emotion TEXT, confidence INTEGER, mistakes TEXT, notes TEXT, grade TEXT, checklist TEXT, status TEXT, source TEXT, externalId TEXT, brokerConnectionId TEXT, brokerPositionTicket INTEGER, magic INTEGER, pnlBasis TEXT, ignoredAt TEXT, grossPnl REAL, commission REAL, fee REAL, pnl REAL, pnlPct REAL, rMultiple REAL, riskAmount REAL, rewardAmount REAL, actualRR REAL, durationSec INTEGER, mfe REAL, mae REAL, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE Tag (id TEXT PRIMARY KEY, profileId TEXT, name TEXT)",
            "CREATE TABLE TradeTag (tradeId TEXT, tagId TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let today_days = now_ms.div_euclid(86_400_000);
        let exit = iso_from_ms(today_days * 86_400_000 + 12 * 3_600_000);
        sqlx::query("INSERT INTO JournalProfile VALUES ('p', NULL, 'Trader', 'USD', 0.01, 10000, 't', 't')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query(
            r#"INSERT INTO Trade (id, profileId, accountId, dayId, strategyId, setupId, symbol, direction, entry, exit, stopLoss, takeProfit, quantity, entryTime, exitTime, timeframe, session, marketRegime, trend, confluences, emotion, confidence, mistakes, notes, grade, checklist, status, source, externalId, brokerConnectionId, brokerPositionTicket, magic, pnlBasis, ignoredAt, grossPnl, commission, fee, pnl, pnlPct, rMultiple, riskAmount, rewardAmount, actualRR, durationSec, mfe, mae, createdAt, updatedAt)
               VALUES ('t1','p','a','d','s','st','AAPL','LONG',100,102,99,105,1,?1,?1,'1h','NY','trend','up',3,'Calm',4,'[]','','A','{}','closed','manual',NULL,NULL,NULL,NULL,'computed',NULL,200,0,0,200,0.02,2.0,100,200,5.0,3600,NULL,NULL,?1,?1)"#,
        )
        .bind(&exit)
        .execute(db.pool())
        .await
        .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_journal_reviews_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let weekly: Value = client
            .get(format!("{base}/api/journal/reviews?type=weekly"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let weeks = weekly["weeks"].as_array().unwrap();
        assert_eq!(weeks.len(), 4);
        assert!(weeks[0]["performance"].is_object());
        assert!(weeks.iter().any(|w| w["performance"]["trades"] == 1));

        // Month is 0-indexed in the contract, but `Number("0") || currentMonth`
        // in the TS route means 0 falls back to the current month; test a
        // non-zero month deterministically.
        let monthly: Value = client
            .get(format!("{base}/api/journal/reviews?type=monthly&year=2026&month=2"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(monthly["wrapped"]["year"], 2026);
        assert_eq!(monthly["wrapped"]["month"], 2);
        assert_eq!(monthly["wrapped"]["label"], "March 2026");
        assert_eq!(monthly["wrapped"]["performance"]["trades"], 0);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
