//! Native `GET /api/journal/analytics` — the full deterministic journal
//! analytics bundle. Mirrors `analytics/index.ts`, `performance.ts`,
//! `dimensions.ts`, `calendar.ts`, `advanced.ts`, `psychology.ts` and the
//! former Next route.

use std::collections::HashMap;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::Row;

use crate::journal_reviews::{
    breakdown, by_confidence, classify_outcome, compute_discipline, confidence_correlation,
    has_r_basis, is_closed, parse_mistakes, DimRow, Outcome, TradeRec,
};
use crate::journal_trades::{guest_profile, list_trade_rows, parse_ms};
use crate::journal_reviews::load_trade_records;

#[derive(Clone)]
struct JournalAnalyticsState {
    db: JddsDb,
}

pub fn build_journal_analytics_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/journal/analytics", get(get_analytics))
        .with_state(JournalAnalyticsState { db })
}

fn finite_or_null(v: f64) -> Value {
    if v.is_finite() {
        json!(v)
    } else {
        Value::Null
    }
}

fn sort_trades(trades: &[TradeRec]) -> Vec<TradeRec> {
    let mut sorted = trades.to_vec();
    sorted.sort_by(|a, b| {
        parse_ms(&a.exit_time)
            .unwrap_or(0)
            .cmp(&parse_ms(&b.exit_time).unwrap_or(0))
    });
    sorted
}

fn has_mistake(t: &TradeRec, keyword: &str) -> bool {
    parse_mistakes(t)
        .iter()
        .any(|m| m.to_lowercase().contains(keyword))
}

fn daily_returns(sorted: &[TradeRec]) -> Vec<f64> {
    let mut order: Vec<String> = Vec::new();
    let mut map: HashMap<String, f64> = HashMap::new();
    for t in sorted {
        let day: String = t.exit_time.chars().take(10).collect();
        if !map.contains_key(&day) {
            order.push(day.clone());
        }
        *map.entry(day).or_insert(0.0) += t.r_multiple;
    }
    order.into_iter().filter_map(|d| map.get(&d).copied()).collect()
}

fn compute_ratios(returns: &[f64]) -> (Option<f64>, Option<f64>) {
    if returns.len() < 2 {
        return (None, None);
    }
    let n = returns.len() as f64;
    let mean = returns.iter().sum::<f64>() / n;
    let variance = returns
        .iter()
        .map(|v| (v - mean).powi(2))
        .sum::<f64>()
        / (returns.len() as f64 - 1.0);
    let std = variance.sqrt();
    let sharpe = if std > 0.0 { Some(mean / std) } else { None };
    let downside: Vec<f64> = returns.iter().copied().filter(|v| *v < 0.0).collect();
    let downside_dev = if !downside.is_empty() {
        (downside.iter().map(|v| v * v).sum::<f64>() / downside.len() as f64).sqrt()
    } else {
        0.0
    };
    let sortino = if downside_dev > 0.0 {
        Some(mean / downside_dev)
    } else {
        None
    };
    (sharpe, sortino)
}

pub(crate) fn compute_performance(trades: &[TradeRec]) -> Value {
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
    let breakevens = closed
        .iter()
        .filter(|t| classify_outcome(t) == Outcome::Breakeven)
        .count();
    let r_available = closed.iter().any(|t| has_r_basis(t));
    let win_rate = if n > 0 { wins.len() as f64 / n as f64 } else { 0.0 };
    let average_win = if !wins.is_empty() {
        wins.iter().map(|t| t.pnl).sum::<f64>() / wins.len() as f64
    } else {
        0.0
    };
    let average_loss = if !losses.is_empty() {
        losses.iter().map(|t| t.pnl).sum::<f64>() / losses.len() as f64
    } else {
        0.0
    };
    let net_pnl: f64 = closed.iter().map(|t| t.pnl).sum();
    let net_r: f64 = closed.iter().map(|t| t.r_multiple).sum();
    let expectancy = if n > 0 { net_r / n as f64 } else { 0.0 };
    let average_r = average_r_same(n, net_r);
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

    let sorted = sort_trades(&closed.iter().map(|t| (*t).clone()).collect::<Vec<_>>());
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
    let recovery_factor = if max_drawdown > 0.0 {
        net_r / max_drawdown
    } else if net_r > 0.0 {
        f64::INFINITY
    } else {
        0.0
    };

    let mut winning_streak = 0i64;
    let mut losing_streak = 0i64;
    let mut cur = 0i64;
    for t in &sorted {
        match classify_outcome(t) {
            Outcome::Win => {
                cur = if cur > 0 { cur + 1 } else { 1 };
                if cur > winning_streak {
                    winning_streak = cur;
                }
            }
            Outcome::Loss => {
                cur = if cur < 0 { cur - 1 } else { -1 };
                if -cur > losing_streak {
                    losing_streak = -cur;
                }
            }
            Outcome::Breakeven => cur = 0,
        }
    }
    let current_streak = cur;

    let risks: Vec<f64> = closed
        .iter()
        .filter_map(|t| t.risk_amount.filter(|v| *v > 0.0))
        .collect();
    let average_risk = if !risks.is_empty() {
        risks.iter().sum::<f64>() / risks.len() as f64
    } else {
        0.0
    };
    let risk_std = if risks.len() > 1 {
        (risks
            .iter()
            .map(|v| (v - average_risk).powi(2))
            .sum::<f64>()
            / (risks.len() as f64 - 1.0))
            .sqrt()
    } else {
        0.0
    };
    let risk_consistency = if average_risk > 0.0 {
        1.0 - (risk_std / average_risk).min(1.0)
    } else {
        0.0
    };
    let largest_risk = risks.iter().cloned().fold(0.0_f64, f64::max);
    let risk_violations = closed
        .iter()
        .filter(|t| {
            let Some(risk) = t.risk_amount else { return false };
            let notional = t.entry * t.quantity;
            notional > 0.0 && risk / notional > 0.01
        })
        .count();

    let stop_dists: Vec<f64> = closed
        .iter()
        .filter_map(|t| {
            t.stop_loss
                .filter(|_| t.entry != 0.0)
                .map(|sl| ((t.entry - sl) / t.entry).abs())
        })
        .collect();
    let target_dists: Vec<f64> = closed
        .iter()
        .filter_map(|t| {
            t.take_profit
                .filter(|_| t.entry != 0.0)
                .map(|tp| ((tp - t.entry) / t.entry).abs())
        })
        .collect();
    let average_stop_distance = if !stop_dists.is_empty() {
        stop_dists.iter().sum::<f64>() / stop_dists.len() as f64
    } else {
        0.0
    };
    let average_target_distance = if !target_dists.is_empty() {
        target_dists.iter().sum::<f64>() / target_dists.len() as f64
    } else {
        0.0
    };

    let planned_rrs: Vec<f64> = closed
        .iter()
        .filter_map(|t| {
            let sl = t.stop_loss?;
            let tp = t.take_profit?;
            if t.entry == 0.0 {
                return None;
            }
            let risk = ((t.entry - sl) / t.entry).abs();
            let reward = ((tp - t.entry) / t.entry).abs();
            if risk > 0.0 {
                Some(reward / risk)
            } else {
                None
            }
        })
        .collect();
    let average_planned_rr = if !planned_rrs.is_empty() {
        planned_rrs.iter().sum::<f64>() / planned_rrs.len() as f64
    } else {
        0.0
    };
    let realized_rrs: Vec<f64> = closed.iter().filter_map(|t| t.actual_rr).collect();
    let average_realized_rr = if !realized_rrs.is_empty() {
        realized_rrs.iter().sum::<f64>() / realized_rrs.len() as f64
    } else {
        0.0
    };
    let durations: Vec<f64> = closed
        .iter()
        .filter_map(|t| t.duration_sec.map(|v| v as f64))
        .collect();
    let average_duration_sec = if !durations.is_empty() {
        durations.iter().sum::<f64>() / durations.len() as f64
    } else {
        0.0
    };
    let mfes: Vec<f64> = closed.iter().filter_map(|t| t.mfe).collect();
    let maes: Vec<f64> = closed.iter().filter_map(|t| t.mae).collect();
    let average_mfe = if !mfes.is_empty() {
        mfes.iter().sum::<f64>() / mfes.len() as f64
    } else {
        0.0
    };
    let average_mae = if !maes.is_empty() {
        maes.iter().sum::<f64>() / maes.len() as f64
    } else {
        0.0
    };

    let early_exits = closed.iter().filter(|t| has_mistake(t, "early")).count();
    let stop_modifications = closed.iter().filter(|t| has_mistake(t, "stop")).count();
    let target_modifications = closed.iter().filter(|t| has_mistake(t, "target")).count();
    let partial_exits = closed.iter().filter(|t| has_mistake(t, "partial")).count();

    let returns = daily_returns(&sorted);
    let (sharpe, sortino) = compute_ratios(&returns);

    json!({
        "totalTrades": n,
        "wins": wins.len(),
        "losses": losses.len(),
        "breakevens": breakevens,
        "winRate": win_rate,
        "averageWin": average_win,
        "averageLoss": average_loss,
        "netPnl": net_pnl,
        "rAvailable": r_available,
        "netR": net_r,
        "expectancy": expectancy,
        "profitFactor": finite_or_null(profit_factor),
        "averageR": average_r,
        "maxDrawdown": max_drawdown,
        "recoveryFactor": finite_or_null(recovery_factor),
        "sharpe": sharpe,
        "sortino": sortino,
        "winningStreak": winning_streak,
        "losingStreak": losing_streak,
        "currentStreak": current_streak,
        "averageRisk": average_risk,
        "riskConsistency": risk_consistency,
        "largestRisk": largest_risk,
        "riskViolations": risk_violations,
        "averageStopDistance": average_stop_distance,
        "averageTargetDistance": average_target_distance,
        "averagePlannedRR": average_planned_rr,
        "averageRealizedRR": average_realized_rr,
        "averageDurationSec": average_duration_sec,
        "averageMfe": average_mfe,
        "averageMae": average_mae,
        "earlyExits": early_exits,
        "stopModifications": stop_modifications,
        "targetModifications": target_modifications,
        "partialExits": partial_exits,
    })
}

fn average_r_same(n: usize, net_r: f64) -> f64 {
    if n > 0 {
        net_r / n as f64
    } else {
        0.0
    }
}

/* ------------------------------------------------------------- dimensions */

fn nullish_name(primary: &Option<String>, fallback: &Option<String>) -> Option<String> {
    match primary {
        Some(v) => Some(v.clone()),
        None => fallback.clone(),
    }
}

fn weekday_name(ms: i64) -> &'static str {
    const WEEKDAYS: &[&str] = &[
        "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
    ];
    let days = ms.div_euclid(86_400_000);
    let idx = (((days + 4) % 7 + 7) % 7) as usize;
    WEEKDAYS[idx]
}

fn breakdown_json<F>(trades: &[TradeRec], extract: F) -> Value
where
    F: Fn(&TradeRec) -> Option<String>,
{
    Value::Array(
        breakdown(trades, extract)
            .iter()
            .map(DimRow::to_json)
            .collect(),
    )
}

/* ---------------------------------------------------------------- advanced */

fn aggregate_days(trades: &[TradeRec]) -> Vec<Value> {
    let mut order: Vec<String> = Vec::new();
    let mut groups: HashMap<String, Vec<&TradeRec>> = HashMap::new();
    for t in trades {
        if !is_closed(t) {
            continue;
        }
        let day: String = t.exit_time.chars().take(10).collect();
        if !groups.contains_key(&day) {
            order.push(day.clone());
        }
        groups.entry(day).or_default().push(t);
    }
    let mut days: Vec<Value> = order
        .into_iter()
        .map(|date| {
            let group = &groups[&date];
            let wins = group
                .iter()
                .filter(|t| classify_outcome(t) == Outcome::Win)
                .count();
            let losses = group
                .iter()
                .filter(|t| classify_outcome(t) == Outcome::Loss)
                .count();
            let breakevens = group
                .iter()
                .filter(|t| classify_outcome(t) == Outcome::Breakeven)
                .count();
            let r_available = group.iter().any(|t| has_r_basis(t));
            let net_r: f64 = group.iter().map(|t| t.r_multiple).sum();
            let net_pnl: f64 = group.iter().map(|t| t.pnl).sum();
            let r_values: Vec<f64> = group
                .iter()
                .filter(|t| has_r_basis(t))
                .map(|t| t.r_multiple)
                .collect();
            let best_r = r_values
                .iter()
                .cloned()
                .fold(None::<f64>, |acc, v| Some(acc.map(|a| a.max(v)).unwrap_or(v)))
                .unwrap_or(0.0);
            let worst_r = r_values
                .iter()
                .cloned()
                .fold(None::<f64>, |acc, v| Some(acc.map(|a| a.min(v)).unwrap_or(v)))
                .unwrap_or(0.0);
            json!({
                "date": date,
                "trades": group.len(),
                "wins": wins,
                "losses": losses,
                "breakevens": breakevens,
                "netPnl": net_pnl,
                "netR": net_r,
                "bestR": best_r,
                "worstR": worst_r,
                "rAvailable": r_available,
                "discipline": Value::Null,
            })
        })
        .collect();
    days.sort_by(|a, b| {
        a["date"]
            .as_str()
            .unwrap_or("")
            .cmp(b["date"].as_str().unwrap_or(""))
    });
    days
}

fn monthly_returns(trades: &[TradeRec]) -> Vec<Value> {
    let mut groups: HashMap<String, Vec<&TradeRec>> = HashMap::new();
    let mut keys: Vec<String> = Vec::new();
    for t in trades {
        if !is_closed(t) {
            continue;
        }
        let month: String = t.exit_time.chars().take(7).collect();
        if !groups.contains_key(&month) {
            keys.push(month.clone());
        }
        groups.entry(month).or_default().push(t);
    }
    keys.sort();
    keys.into_iter()
        .map(|month| {
            let group = &groups[&month];
            let wins = group
                .iter()
                .filter(|t| classify_outcome(t) == Outcome::Win)
                .count();
            json!({
                "month": month,
                "trades": group.len(),
                "netR": group.iter().map(|t| t.r_multiple).sum::<f64>(),
                "netPnl": group.iter().map(|t| t.pnl).sum::<f64>(),
                "winRate": if group.is_empty() { 0.0 } else { wins as f64 / group.len() as f64 },
            })
        })
        .collect()
}

fn rolling_performance(trades: &[TradeRec]) -> Vec<Value> {
    let window = 20usize;
    let closed: Vec<TradeRec> = sort_trades(
        &trades
            .iter()
            .filter(|t| is_closed(t))
            .cloned()
            .collect::<Vec<_>>(),
    );
    if closed.len() < window {
        return Vec::new();
    }
    let mut points = Vec::new();
    for i in (window - 1)..closed.len() {
        let slice = &closed[i + 1 - window..=i];
        let wins = slice
            .iter()
            .filter(|t| classify_outcome(t) == Outcome::Win)
            .count();
        let net_r: f64 = slice.iter().map(|t| t.r_multiple).sum();
        points.push(json!({
            "date": closed[i].exit_time,
            "winRate": wins as f64 / window as f64,
            "expectancyR": net_r / window as f64,
            "netR": net_r,
        }));
    }
    points
}

fn mfe_mae_scatter(trades: &[TradeRec]) -> Vec<Value> {
    trades
        .iter()
        .filter(|t| is_closed(t) && t.mfe.is_some() && t.mae.is_some())
        .map(|t| {
            json!({
                "mfe": t.mfe.unwrap_or(0.0),
                "mae": t.mae.unwrap_or(0.0),
                "rMultiple": t.r_multiple,
                "label": t.symbol,
            })
        })
        .collect()
}

fn confidence_scatter(trades: &[TradeRec]) -> Vec<Value> {
    trades
        .iter()
        .filter(|t| is_closed(t) && t.confidence.is_some())
        .map(|t| {
            json!({
                "confidence": t.confidence.unwrap_or(0.0),
                "rMultiple": t.r_multiple,
                "pnl": t.pnl,
            })
        })
        .collect()
}

fn duration_buckets(trades: &[TradeRec]) -> Vec<Value> {
    const LABELS: &[&str] = &["< 15m", "15m–1h", "1–4h", "4–12h", "12–24h", "> 24h"];
    const MAXES: &[f64] = &[
        15.0 * 60.0,
        60.0 * 60.0,
        4.0 * 60.0 * 60.0,
        12.0 * 60.0 * 60.0,
        24.0 * 60.0 * 60.0,
        f64::INFINITY,
    ];
    let closed: Vec<&TradeRec> = trades
        .iter()
        .filter(|t| is_closed(t) && t.duration_sec.is_some())
        .collect();
    let mut rows: Vec<DimRow> = Vec::new();
    for (i, label) in LABELS.iter().enumerate() {
        let min = if i == 0 { 0.0 } else { MAXES[i - 1] };
        let max = MAXES[i];
        let group: Vec<&TradeRec> = closed
            .iter()
            .copied()
            .filter(|t| {
                let d = t.duration_sec.unwrap_or(0) as f64;
                d > min && d <= max
            })
            .collect();
        let wins: Vec<&&TradeRec> = group
            .iter()
            .filter(|t| classify_outcome(t) == Outcome::Win)
            .collect();
        let losses: Vec<&&TradeRec> = group
            .iter()
            .filter(|t| classify_outcome(t) == Outcome::Loss)
            .collect();
        let gross_win_r: f64 = wins.iter().map(|t| t.r_multiple).sum();
        let gross_loss_r: f64 = losses.iter().map(|t| t.r_multiple).sum::<f64>().abs();
        let net_r: f64 = group.iter().map(|t| t.r_multiple).sum();
        let n = group.len();
        rows.push(DimRow {
            key: (*label).to_string(),
            trades: n,
            wins: wins.len(),
            losses: losses.len(),
            win_rate: if n > 0 { wins.len() as f64 / n as f64 } else { 0.0 },
            net_r,
            net_pnl: group.iter().map(|t| t.pnl).sum(),
            expectancy: if n > 0 { net_r / n as f64 } else { 0.0 },
            profit_factor: if gross_loss_r > 0.0 {
                gross_win_r / gross_loss_r
            } else if gross_win_r > 0.0 {
                f64::INFINITY
            } else {
                0.0
            },
        });
    }
    rows.iter()
        .filter(|r| r.trades > 0)
        .map(DimRow::to_json)
        .collect()
}

fn currency_equity(trades: &[TradeRec], account_size: Option<f64>) -> Vec<Value> {
    let start = account_size.filter(|v| *v > 0.0).unwrap_or(0.0);
    let closed: Vec<TradeRec> = sort_trades(
        &trades
            .iter()
            .filter(|t| is_closed(t))
            .cloned()
            .collect::<Vec<_>>(),
    );
    let mut equity = start;
    let mut peak = start;
    let mut points = Vec::new();
    for t in closed {
        equity += t.pnl;
        if equity > peak {
            peak = equity;
        }
        points.push(json!({
            "date": t.exit_time,
            "equity": equity,
            "drawdown": peak - equity,
        }));
    }
    points
}

fn format_locale_number(v: f64) -> String {
    let raw = if v.fract() == 0.0 {
        format!("{}", v as i64)
    } else {
        format!("{v}")
    };
    let (sign, digits) = match raw.strip_prefix('-') {
        Some(rest) => ("-", rest),
        None => ("", raw.as_str()),
    };
    let (int_part, frac_part) = match digits.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (digits, None),
    };
    let mut grouped = String::new();
    let chars: Vec<char> = int_part.chars().collect();
    for (idx, ch) in chars.iter().enumerate() {
        if idx > 0 && (chars.len() - idx) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(*ch);
    }
    match frac_part {
        Some(frac) => format!("{sign}{grouped}.{frac}"),
        None => format!("{sign}{grouped}"),
    }
}

fn risk_alerts(trades: &[TradeRec], account_size: Option<f64>, risk_per_trade: Option<f64>) -> Vec<Value> {
    let mut alerts: Vec<Value> = Vec::new();
    let closed: Vec<TradeRec> = sort_trades(
        &trades
            .iter()
            .filter(|t| is_closed(t))
            .cloned()
            .collect::<Vec<_>>(),
    );
    let open = trades.iter().filter(|t| t.status == "open").count();

    let mut streak = 0usize;
    for t in &closed {
        if classify_outcome(t) == Outcome::Loss {
            streak += 1;
        } else {
            streak = 0;
        }
    }
    if streak >= 3 {
        alerts.push(json!({
            "level": if streak >= 5 { "danger" } else { "warn" },
            "title": format!("{streak} consecutive losses"),
            "detail": "Consider halving size or stepping away until the streak breaks.",
        }));
    }

    let mut by_day: Vec<(String, f64)> = Vec::new();
    for t in &closed {
        let day: String = t.exit_time.chars().take(10).collect();
        if let Some((_, sum)) = by_day.iter_mut().find(|(d, _)| *d == day) {
            *sum += t.r_multiple;
        } else {
            by_day.push((day, t.r_multiple));
        }
    }
    let mut worst_day: Option<(&String, f64)> = None;
    for (day, val) in &by_day {
        if worst_day.map(|(_, best)| *val < best).unwrap_or(true) {
            worst_day = Some((day, *val));
        }
    }
    if let Some((day, val)) = worst_day {
        if val <= -3.0 {
            alerts.push(json!({
                "level": if val <= -5.0 { "danger" } else { "warn" },
                "title": format!("Worst day {val:.1}R ({day})"),
                "detail": "A daily stop-loss would have capped this drawdown.",
            }));
        }
    }

    let max_per_day = 5usize;
    let mut busiest = (String::new(), 0usize);
    for (day, _) in &by_day {
        let count = closed
            .iter()
            .filter(|t| t.exit_time.chars().take(10).collect::<String>() == *day)
            .count();
        if count > busiest.1 {
            busiest = (day.clone(), count);
        }
    }
    if busiest.1 > max_per_day {
        alerts.push(json!({
            "level": "info",
            "title": format!("{} trades on {}", busiest.1, busiest.0),
            "detail": format!("Above your {max_per_day}/day baseline — check for overtrading."),
        }));
    }

    if let Some(size) = account_size.filter(|v| *v > 0.0) {
        let max_risk = size * risk_per_trade.filter(|v| *v > 0.0).unwrap_or(0.01);
        let violations = closed
            .iter()
            .filter(|t| t.risk_amount.map(|r| r > max_risk).unwrap_or(false))
            .count();
        if violations > 0 {
            alerts.push(json!({
                "level": if violations >= 5 { "warn" } else { "info" },
                "title": format!("{violations} risk-rule violation{}", if violations > 1 { "s" } else { "" }),
                "detail": format!("Trades risking more than {} (account size × risk %).", format_locale_number(max_risk)),
            }));
        }
    }

    if open > 0 {
        alerts.push(json!({
            "level": "info",
            "title": format!("{open} open position{}", if open > 1 { "s" } else { "" }),
            "detail": "Unrealized P&L is not tracked — close them to include in analytics.",
        }));
    }
    alerts
}

fn year_reports(trades: &[TradeRec]) -> Vec<Value> {
    let mut groups: HashMap<String, Vec<&TradeRec>> = HashMap::new();
    let mut keys: Vec<String> = Vec::new();
    for t in trades {
        if !is_closed(t) {
            continue;
        }
        let year: String = t.exit_time.chars().take(4).collect();
        if !groups.contains_key(&year) {
            keys.push(year.clone());
        }
        groups.entry(year).or_default().push(t);
    }
    keys.sort();
    keys.reverse();
    keys.into_iter()
        .map(|year| {
            let group = &groups[&year];
            let wins = group
                .iter()
                .filter(|t| classify_outcome(t) == Outcome::Win)
                .count();
            let losses = group
                .iter()
                .filter(|t| classify_outcome(t) == Outcome::Loss)
                .count();
            json!({
                "year": year,
                "trades": group.len(),
                "wins": wins,
                "losses": losses,
                "netPnl": group.iter().map(|t| t.pnl).sum::<f64>(),
                "netR": group.iter().map(|t| t.r_multiple).sum::<f64>(),
                "fees": group.iter().map(|t| t.commission + t.fee).sum::<f64>(),
            })
        })
        .collect()
}

/* ------------------------------------------------------------------ route */

pub(crate) fn compute_journal_analytics(
    trades: &[TradeRec],
    account_size: Option<f64>,
    risk_per_trade: Option<f64>,
) -> Value {
    let performance = compute_performance(trades);
    let days = aggregate_days(trades);
    let closed: Vec<TradeRec> = sort_trades(
        &trades
            .iter()
            .filter(|t| is_closed(t))
            .cloned()
            .collect::<Vec<_>>(),
    );
    let mut equity = 0.0;
    let mut peak = 0.0;
    let equity_curve: Vec<Value> = closed
        .iter()
        .map(|t| {
            equity += t.r_multiple;
            if equity > peak {
                peak = equity;
            }
            json!({"date": t.exit_time, "equity": equity, "drawdown": peak - equity})
        })
        .collect();

    json!({
        "performance": performance,
        "equity": equity_curve,
        "bySymbol": breakdown_json(trades, |t| Some(t.symbol.clone())),
        "byStrategy": breakdown_json(trades, |t| nullish_name(&t.strategy_name, &t.strategy_id)),
        "bySetup": breakdown_json(trades, |t| nullish_name(&t.setup_name, &t.setup_id)),
        "bySession": breakdown_json(trades, |t| t.session.clone()),
        "byDirection": breakdown_json(trades, |t| Some(t.direction.clone())),
        "byDayOfWeek": breakdown_json(trades, |t| parse_ms(&t.exit_time).map(|ms| weekday_name(ms).to_string())),
        "byHour": breakdown_json(trades, |t| parse_ms(&t.exit_time).map(|ms| format!("{:02}:00", ms.rem_euclid(86_400_000) / 3_600_000))),
        "byTimeframe": breakdown_json(trades, |t| t.timeframe.clone()),
        "byRegime": breakdown_json(trades, |t| t.market_regime.clone()),
        "byTrend": breakdown_json(trades, |t| t.trend.clone()),
        "byAccount": breakdown_json(trades, |t| Some(t.account_name.clone().unwrap_or_else(|| "Unassigned".to_string()))),
        "byMagic": breakdown_json(trades, |t| t.magic.filter(|m| *m != 0).map(|m| m.to_string())),
        "byEmotion": breakdown_json(trades, |t| t.emotion.clone()),
        "byConfidence": Value::Array(by_confidence(trades).iter().map(DimRow::to_json).collect()),
        "confidenceCorrelation": confidence_correlation(trades),
        "discipline": compute_discipline(trades, account_size, risk_per_trade),
        "days": days,
        "monthlyReturns": monthly_returns(trades),
        "rolling": rolling_performance(trades),
        "mfeMae": mfe_mae_scatter(trades),
        "confidenceScatter": confidence_scatter(trades),
        "durationBuckets": duration_buckets(trades),
        "equityCurrency": currency_equity(trades, account_size),
        "accounts": [],
        "riskAlerts": risk_alerts(trades, account_size, risk_per_trade),
        "yearReports": year_reports(trades),
    })
}

async fn get_analytics(State(state): State<JournalAnalyticsState>) -> Response {
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to compute analytics"})),
            )
                .into_response()
        }
    };
    let rows = match list_trade_rows(pool, &profile_id).await {
        Ok(rows) => rows,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Failed to compute analytics"})),
            )
                .into_response()
        }
    };
    let trades = load_trade_records(&rows);
    let profile = sqlx::query("SELECT accountSize, riskPerTrade FROM JournalProfile WHERE id = ?1")
        .bind(&profile_id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    let account_size = profile
        .as_ref()
        .and_then(|r| r.get::<Option<f64>, _>("accountSize"));
    let risk_per_trade = profile
        .as_ref()
        .and_then(|r| r.get::<Option<f64>, _>("riskPerTrade"));
    let analytics = compute_journal_analytics(&trades, account_size, risk_per_trade);
    Json(json!({"analytics": analytics})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    fn trade(id: &str, exit_time: &str, pnl: f64, r: f64, risk: Option<f64>) -> TradeRec {
        TradeRec {
            id: id.into(),
            symbol: "AAPL".into(),
            direction: "LONG".into(),
            entry: 100.0,
            quantity: 1.0,
            stop_loss: Some(99.0),
            take_profit: Some(103.0),
            exit_time: exit_time.into(),
            timeframe: Some("1h".into()),
            session: Some("NY".into()),
            market_regime: Some("trend".into()),
            trend: Some("up".into()),
            emotion: Some("Calm".into()),
            confidence: Some(4.0),
            mistakes: Some("[]".into()),
            status: "closed".into(),
            strategy_id: Some("s1".into()),
            strategy_name: Some("Breakout".into()),
            setup_id: Some("st1".into()),
            setup_name: Some("FVG".into()),
            account_id: Some("a1".into()),
            account_name: Some("Main".into()),
            magic: Some(7),
            commission: 1.0,
            fee: 0.5,
            pnl,
            risk_amount: risk,
            r_multiple: r,
            actual_rr: Some(3.0),
            duration_sec: Some(1800),
            mfe: Some(1.2),
            mae: Some(-0.4),
        }
    }

    #[test]
    fn full_analytics_bundle_contains_expected_sections() {
        let mut t1 = trade("t1", "2026-01-02T10:00:00.000Z", 200.0, 2.0, Some(1.0));
        t1.confidence = Some(3.0);
        let mut t2 = trade("t2", "2026-01-03T10:00:00.000Z", -100.0, -1.0, Some(1.0));
        t2.emotion = Some("FOMO".into());
        t2.exit_time = "2026-01-03T10:00:00.000Z".into();
        t2.mistakes = Some("[\"early exit\"]".into());
        t2.duration_sec = Some(90_000);
        t2.mfe = Some(0.2);
        t2.mae = Some(-0.8);
        t2.confidence = Some(5.0);
        let mut t3 = trade("t3", "2026-02-02T10:00:00.000Z", 150.0, 1.5, Some(1.0));
        t3.status = "open".into();
        t3.exit_time = "2026-02-02T10:00:00.000Z".into();
        let trades = vec![t1, t2];
        let analytics = compute_journal_analytics(&trades, Some(10000.0), Some(0.01));
        let perf = &analytics["performance"];
        assert_eq!(perf["totalTrades"], 2);
        assert_eq!(perf["wins"], 1);
        assert_eq!(perf["losses"], 1);
        assert_eq!(perf["winRate"], 0.5);
        assert_eq!(perf["netPnl"], 100.0);
        assert_eq!(perf["netR"], 1.0);
        assert_eq!(perf["expectancy"], 0.5);
        assert_eq!(perf["profitFactor"], 2.0);
        assert_eq!(perf["maxDrawdown"], 1.0);
        assert_eq!(perf["winningStreak"], 1);
        assert_eq!(perf["losingStreak"], 1);
        assert_eq!(perf["currentStreak"], -1);
        assert_eq!(perf["riskViolations"], 0);
        assert_eq!(perf["earlyExits"], 1);
        assert!(perf["averageStopDistance"].is_number());
        assert!(perf["averagePlannedRR"].is_number());

        assert_eq!(analytics["equity"].as_array().unwrap().len(), 2);
        assert_eq!(analytics["equity"][1]["equity"], 1.0);
        assert_eq!(analytics["equity"][1]["drawdown"], 1.0);
        assert_eq!(analytics["bySymbol"][0]["key"], "AAPL");
        assert_eq!(analytics["byStrategy"][0]["key"], "Breakout");
        assert_eq!(analytics["byDayOfWeek"][0]["key"], "Friday");
        assert_eq!(analytics["byDayOfWeek"][1]["key"], "Saturday");
        assert_eq!(analytics["byHour"][0]["key"], "10:00");
        assert_eq!(analytics["byAccount"][0]["key"], "Main");
        assert_eq!(analytics["byMagic"][0]["key"], "7");
        assert_eq!(analytics["byConfidence"].as_array().unwrap().len(), 2);
        assert!(analytics["confidenceCorrelation"].is_null());
        assert_eq!(analytics["discipline"]["total"], 95.0);
        assert_eq!(analytics["days"].as_array().unwrap().len(), 2);
        assert_eq!(analytics["days"][0]["date"], "2026-01-02");
        assert_eq!(analytics["days"][0]["bestR"], 2.0);
        assert_eq!(analytics["days"][1]["worstR"], -1.0);
        assert_eq!(analytics["monthlyReturns"].as_array().unwrap().len(), 1);
        assert_eq!(analytics["monthlyReturns"][0]["month"], "2026-01");
        assert_eq!(analytics["monthlyReturns"][0]["netR"], 1.0);
        assert_eq!(analytics["rolling"], json!([]));
        assert_eq!(analytics["mfeMae"].as_array().unwrap().len(), 2);
        assert_eq!(analytics["confidenceScatter"].as_array().unwrap().len(), 2);
        assert_eq!(analytics["durationBuckets"].as_array().unwrap().len(), 2);
        assert_eq!(analytics["durationBuckets"][0]["key"], "15m–1h");
        assert_eq!(analytics["durationBuckets"][0]["trades"], 1);
        assert_eq!(analytics["durationBuckets"][1]["key"], "> 24h");
        assert_eq!(analytics["equityCurrency"].as_array().unwrap().len(), 2);
        assert_eq!(analytics["equityCurrency"][0]["equity"], 10200.0);
        assert_eq!(analytics["accounts"], json!([]));
        assert_eq!(analytics["yearReports"][0]["year"], "2026");
        assert_eq!(analytics["yearReports"][0]["fees"], 3.0);

        assert_eq!(analytics["riskAlerts"], json!([]));
        let empty = compute_journal_analytics(&[], None, None);
        assert_eq!(empty["performance"]["totalTrades"], 0);
        assert_eq!(empty["discipline"]["total"], 0);
        assert_eq!(empty["riskAlerts"], json!([]));
    }

    #[test]
    fn risk_alerts_cover_streaks_daily_loss_overtrading_and_open_positions() {
        let mut trades: Vec<TradeRec> = Vec::new();
        // 5 same-day losses (-1R each) -> worst day -5R danger, losing streak 5 danger,
        // and 5 trades/day does not exceed the 5/day baseline.
        for i in 0..5 {
            let t = trade(
                &format!("t{i}"),
                &format!("2026-01-05T1{i}:00:00.000Z"),
                -100.0,
                -1.0,
                Some(1.0),
            );
            trades.push(t);
        }
        let mut open = trade("o1", "2026-01-06T10:00:00.000Z", 0.0, 0.0, None);
        open.status = "open".into();
        trades.push(open);
        let alerts = risk_alerts(&trades, Some(10000.0), Some(0.01));
        let titles: Vec<&str> = alerts
            .iter()
            .filter_map(|a| a["title"].as_str())
            .collect();
        assert!(titles.contains(&"5 consecutive losses"));
        assert!(titles.contains(&"Worst day -5.0R (2026-01-05)"));
        assert!(titles.contains(&"1 open position"));
        assert!(alerts.iter().any(|a| a["level"] == "danger"));
    }

    #[tokio::test]
    async fn analytics_route_returns_bundle_for_profile() {
        let path = std::env::temp_dir().join(format!(
            "be-journal-analytics-test-{}-{}.db",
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
        sqlx::query("INSERT INTO JournalProfile VALUES ('p', NULL, 'Trader', 'USD', 0.01, 10000, 't', 't')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query(
            r#"INSERT INTO Trade (id, profileId, accountId, dayId, strategyId, setupId, symbol, direction, entry, exit, stopLoss, takeProfit, quantity, entryTime, exitTime, timeframe, session, marketRegime, trend, confluences, emotion, confidence, mistakes, notes, grade, checklist, status, source, externalId, brokerConnectionId, brokerPositionTicket, magic, pnlBasis, ignoredAt, grossPnl, commission, fee, pnl, pnlPct, rMultiple, riskAmount, rewardAmount, actualRR, durationSec, mfe, mae, createdAt, updatedAt)
               VALUES ('t1','p','a','d','s','st','AAPL','LONG',100,102,99,105,1,'2026-01-02T09:00:00.000Z','2026-01-02T10:00:00.000Z','1h','NY','trend','up',3,'Calm',4,'[]','','A','{}','closed','manual',NULL,NULL,NULL,NULL,'computed',NULL,200,0,0,200,0.02,2.0,100,200,5.0,3600,NULL,NULL,'2026-01-02T10:00:00.000Z','2026-01-02T10:00:00.000Z')"#,
        )
        .execute(db.pool())
        .await
        .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_journal_analytics_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let body: Value = crate::safe_http::shared_client()
            .get(format!("http://{addr}/api/journal/analytics"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let analytics = &body["analytics"];
        assert_eq!(analytics["performance"]["totalTrades"], 1);
        assert_eq!(analytics["performance"]["netPnl"], 200.0);
        assert_eq!(analytics["bySymbol"][0]["key"], "AAPL");
        assert_eq!(analytics["discipline"]["total"], 100.0);
        assert_eq!(analytics["yearReports"][0]["year"], "2026");
        assert!(analytics["equity"].is_array());
        assert!(analytics["riskAlerts"].is_array());

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
