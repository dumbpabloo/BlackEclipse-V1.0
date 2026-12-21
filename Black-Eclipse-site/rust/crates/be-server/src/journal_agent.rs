//! Native `POST /api/journal/agent` — the Agentic Journal orchestrator.
//!
//! Ports `src/lib/agent/journal.ts`, `journal-tools.ts`, `loop.ts`,
//! `openai-provider.ts` and the former Next route: intent detection → LLM
//! tool-calling loop over the 8 deterministic journal tools → best-effort AI
//! review persistence. Every number comes from the deterministic analytics
//! engine; the model never invents statistics.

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
use sqlx::Row;

use crate::guard;
use crate::journal_analytics::compute_journal_analytics;
use crate::journal_reviews::{
    build_monthly_wrapped, build_weekly_review, classify_outcome, fmt_money, fmt_r,
    load_trade_records, Outcome, TradeRec,
};
use crate::journal_trades::{guest_profile, iso_from_ms, list_trade_rows, new_id, now_ms};
use crate::model_settings::{is_local_url, ModelSettingsService};

#[derive(Clone)]
struct JournalAgentState {
    db: JddsDb,
    service: ModelSettingsService,
}

pub fn build_journal_agent_router(db: JddsDb, service: ModelSettingsService) -> Router {
    Router::new()
        .route("/api/journal/agent", post(post_agent))
        .with_state(JournalAgentState { db, service })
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
        let retry = ((remaining + 999) / 1000).max(1);
        return Err(retry);
    }
    entries.push(now);
    Ok(())
}

fn client_key(headers: &HeaderMap) -> String {
    if let Some(forwarded) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = forwarded.split(',').next() {
            let trimmed = first.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    if let Some(real_ip) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let trimmed = real_ip.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("unknown")
        .to_string();
    if let Some(tab) = headers.get("x-be-client").and_then(|v| v.to_str().ok()) {
        let valid = (8..=64).contains(&tab.len())
            && tab
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        if valid {
            return format!("{host}:{tab}");
        }
    }
    if host.is_empty() {
        "unknown".to_string()
    } else {
        host
    }
}

/* ------------------------------------------------------------ intents */

type Intent = &'static str;

fn detect_intent(query: &str, trade_id: Option<&str>) -> Intent {
    let q = query.to_lowercase();
    if trade_id.map(|s| !s.is_empty()).unwrap_or(false)
        || q.contains("review this trade")
        || q.contains("trade review")
        || q.contains("this trade")
        || q.contains("review trade")
    {
        return "trade_review";
    }
    if q.contains("weekly") || q.contains("this week") || q.contains("last week") {
        return "weekly";
    }
    if q.contains("monthly") || q.contains("wrapped") || q.contains("this month") || q.contains("last month") {
        return "monthly";
    }
    if q.contains("strategy") || q.contains("setup") || q.contains("playbook") {
        return "strategy";
    }
    if q.contains("psychology")
        || q.contains("emotion")
        || q.contains("behavior")
        || q.contains("confidence")
        || q.contains("discipline")
    {
        return "psychology";
    }
    if q.contains("performance")
        || q.contains("summary")
        || q.contains("how am i")
        || q.contains("overall")
        || q.contains("stats")
        || q.contains("win rate")
        || q.contains("profit")
    {
        return "performance";
    }
    "general"
}

fn system_prompt(intent: Intent) -> &'static str {
    match intent {
        "trade_review" => "You are the TRADE REVIEW agent for BlackEclipse. Review a specific trade using the get_trade_review tool. Give a verdict (good trade / bad trade / neutral), what went well, any concerns, and how it compares to similar historical trades. Reference the real numbers from the tool output. Be honest and specific. Do not fabricate statistics.",
        "performance" => "You are the PERFORMANCE ANALYST for BlackEclipse. Use get_journal_summary to pull the trader's real performance; when the user asks specifically about broker results, use get_broker_performance and get_broker_status. Never mix broker-sourced and manual/demo trades without saying which is which. Interpret the numbers: what's working, what's leaking money, and what to improve. Reference actual figures. Do not fabricate statistics.",
        "strategy" => "You are the STRATEGY ANALYST for BlackEclipse. Use get_strategy_analysis to pull real performance by setup. Identify which setups work best, which are weak, and recommend where to focus. Reference actual figures. Do not fabricate statistics.",
        "psychology" => "You are the PSYCHOLOGY ANALYST for BlackEclipse. Use get_psychology to pull real behavioral data. Interpret emotional patterns, confidence correlation, and the biggest behavioral leaks. Reference actual figures. Do not fabricate statistics.",
        "weekly" => "You are the WEEKLY REVIEW agent for BlackEclipse. Use get_weekly_review to pull the deterministic weekly review. Interpret what worked, what hurt, and the biggest leak. Give actionable advice for next week. Reference actual figures. Do not fabricate statistics.",
        "monthly" => "You are the MONTHLY WRAPPED agent for BlackEclipse. Use get_monthly_wrapped to pull the real monthly report. Summarize the month's performance and highlight the best setup, best market, and biggest leak. Reference actual figures. Do not fabricate statistics.",
        _ => "You are the JOURNAL AGENT for BlackEclipse. Answer the user's question about their trading history using the journal tools (get_journal_summary, get_trade_review, get_weekly_review, get_strategy_analysis, get_psychology, get_monthly_wrapped, get_broker_status, get_broker_performance). Always ground your answer in the real data the tools return. If a tool isn't relevant, say so. Do not fabricate statistics.",
    }
}

/* ------------------------------------------------------------ tool schemas */

fn obj() -> Value {
    json!({"type": "object", "properties": {}})
}

fn tool_schemas() -> Vec<Value> {
    let function = |name: &str, description: &str, parameters: Value| {
        json!({
            "type": "function",
            "function": {
                "name": name,
                "description": description,
                "parameters": parameters,
            }
        })
    };
    vec![
        function(
            "get_journal_summary",
            "Get an overall summary of the trader's performance: win rate, net R, expectancy, profit factor, drawdown, discipline, best market/setup/session, biggest leak.",
            obj(),
        ),
        function(
            "get_trade_review",
            "Get details of a specific trade by id, including its market context and similar historical trades.",
            json!({
                "type": "object",
                "properties": {
                    "tradeId": {"type": "string", "description": "The trade id to review"}
                },
                "required": ["tradeId"]
            }),
        ),
        function(
            "get_weekly_review",
            "Get the deterministic weekly review for a date range (YYYY-MM-DD).",
            json!({
                "type": "object",
                "properties": {
                    "start": {"type": "string", "description": "Start date YYYY-MM-DD"},
                    "end": {"type": "string", "description": "End date YYYY-MM-DD"}
                },
                "required": ["start", "end"]
            }),
        ),
        function(
            "get_strategy_analysis",
            "Get performance breakdown by strategy/setup.",
            obj(),
        ),
        function(
            "get_psychology",
            "Get behavioral/psychology analysis: performance by emotion and confidence correlation.",
            obj(),
        ),
        function(
            "get_broker_status",
            "List the journal's linked broker connections, whether sync is enabled, and the last sync status. Use this before claiming broker data is available.",
            obj(),
        ),
        function(
            "get_broker_performance",
            "Performance computed ONLY from broker-sourced trades, including per-account and per-magic splits. Never mixes in manual/demo trades.",
            obj(),
        ),
        function(
            "get_monthly_wrapped",
            "Get the monthly wrapped report for a year and month (0-indexed month).",
            json!({
                "type": "object",
                "properties": {
                    "year": {"type": "number", "description": "Year, e.g. 2026"},
                    "month": {"type": "number", "description": "Month 0-11"}
                }
            }),
        ),
    ]
}

fn tool_names() -> Vec<String> {
    tool_schemas()
        .iter()
        .filter_map(|t| t["function"]["name"].as_str().map(str::to_string))
        .collect()
}

/* ------------------------------------------------------------ formatting */

fn js_num_str(v: f64) -> String {
    if !v.is_finite() {
        return "null".to_string();
    }
    if v == 0.0 {
        return "0".to_string();
    }
    format!("{v}")
}

fn fmt_price(v: Option<f64>) -> String {
    let Some(v) = v.filter(|n| n.is_finite()) else {
        return "—".to_string();
    };
    if v == 0.0 {
        return "0".to_string();
    }
    let exp = v.abs().log10().floor() as i32;
    let decimals = (9 - exp).max(0) as usize;
    let mut text = format!("{:.*}", decimals, v);
    if text.contains('.') {
        while text.ends_with('0') {
            text.pop();
        }
        if text.ends_with('.') {
            text.pop();
        }
    }
    text
}

fn profit_factor_str(value: &Value) -> String {
    match value.as_f64() {
        Some(v) => format!("{v:.2}"),
        None => "∞".to_string(),
    }
}

fn opt_num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn js_value_to_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".to_string(),
        other => other.to_string(),
    }
}

fn js_number_arg(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                Some(0.0)
            } else {
                t.parse::<f64>().ok()
            }
        }
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Value::Null => Some(0.0),
        _ => None,
    }
}

fn utc_year_month() -> (i64, i64) {
    let iso = iso_from_ms(now_ms());
    let year = iso
        .get(0..4)
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(1970);
    let month = iso
        .get(5..7)
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(1)
        - 1;
    (year, month)
}

/* ------------------------------------------------------------ similarity */

struct SimilarSummary {
    count: usize,
    win_rate: f64,
    average_r: f64,
}

fn eq_feature(a: Option<&str>, b: Option<&str>) -> f64 {
    match (a.filter(|s| !s.is_empty()), b.filter(|s| !s.is_empty())) {
        (Some(x), Some(y)) if x.to_lowercase() == y.to_lowercase() => 1.0,
        _ => 0.0,
    }
}

fn similarity_score(target: &TradeRec, candidate: &TradeRec) -> f64 {
    let mut score = 0.0;
    score += eq_feature(Some(&target.symbol), Some(&candidate.symbol)) * 0.25;
    score += eq_feature(Some(&target.direction), Some(&candidate.direction)) * 0.1;
    score += eq_feature(
        target.strategy_name.as_deref().or(target.strategy_id.as_deref()),
        candidate.strategy_name.as_deref().or(candidate.strategy_id.as_deref()),
    ) * 0.15;
    score += eq_feature(
        target.setup_name.as_deref().or(target.setup_id.as_deref()),
        candidate.setup_name.as_deref().or(candidate.setup_id.as_deref()),
    ) * 0.15;
    score += eq_feature(target.session.as_deref(), candidate.session.as_deref()) * 0.1;
    score += eq_feature(target.timeframe.as_deref(), candidate.timeframe.as_deref()) * 0.1;
    score += eq_feature(target.market_regime.as_deref(), candidate.market_regime.as_deref()) * 0.05;
    score += eq_feature(target.trend.as_deref(), candidate.trend.as_deref()) * 0.05;
    if let (Some(t_risk), Some(c_risk)) = (target.risk_amount, candidate.risk_amount) {
        if t_risk != 0.0 && c_risk != 0.0 {
            let diff = (t_risk - c_risk).abs() / t_risk.max(c_risk).max(1.0);
            score += (1.0 - diff.min(1.0)) * 0.03;
        }
    }
    if let (Some(t_rr), Some(c_rr)) = (target.actual_rr, candidate.actual_rr) {
        let diff = (t_rr - c_rr).abs() / t_rr.max(c_rr).max(0.1);
        score += (1.0 - diff.min(1.0)) * 0.02;
    }
    score.clamp(0.0, 1.0)
}

fn find_similar_trades(target: &TradeRec, trades: &[TradeRec], limit: usize, min_score: f64) -> SimilarSummary {
    let mut scored: Vec<(f64, &TradeRec)> = trades
        .iter()
        .filter(|t| t.id != target.id && t.status == "closed")
        .map(|t| (similarity_score(target, t), t))
        .filter(|(score, _)| *score >= min_score)
        .collect();
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    scored.truncate(limit);
    let count = scored.len();
    let wins = scored
        .iter()
        .filter(|(_, t)| classify_outcome(t) == Outcome::Win)
        .count();
    let average_r = if count > 0 {
        scored.iter().map(|(_, t)| t.r_multiple).sum::<f64>() / count as f64
    } else {
        0.0
    };
    SimilarSummary {
        count,
        win_rate: if count > 0 { wins as f64 / count as f64 } else { 0.0 },
        average_r,
    }
}

/* ------------------------------------------------------------ tool runners */

async fn load_profile_trades(db: &JddsDb) -> Result<(String, Vec<Value>, Vec<TradeRec>), String> {
    let pool = db.pool();
    let profile_id = guest_profile(pool).await.map_err(|e| e.to_string())?;
    let rows = list_trade_rows(pool, &profile_id)
        .await
        .map_err(|e| e.to_string())?;
    let trades = load_trade_records(&rows);
    Ok((profile_id, rows, trades))
}

fn dim_value(row: &Value, r_available: bool) -> f64 {
    if r_available {
        opt_num(row, "netR").unwrap_or(0.0)
    } else {
        opt_num(row, "netPnl").unwrap_or(0.0)
    }
}

fn dim_label(row: &Value, r_available: bool) -> String {
    let v = dim_value(row, r_available);
    if r_available {
        fmt_r(v)
    } else {
        fmt_money(v)
    }
}

fn dim_key(row: &Value) -> String {
    row.get("key").and_then(Value::as_str).unwrap_or("").to_string()
}

fn tool_journal_summary(trades: &[TradeRec]) -> String {
    let analytics = compute_journal_analytics(trades, None, None);
    let p = &analytics["performance"];
    let total = p.get("totalTrades").and_then(Value::as_i64).unwrap_or(0);
    let win_rate = p.get("winRate").and_then(Value::as_f64).unwrap_or(0.0);
    let wins = p.get("wins").and_then(Value::as_i64).unwrap_or(0);
    let losses = p.get("losses").and_then(Value::as_i64).unwrap_or(0);
    let breakevens = p.get("breakevens").and_then(Value::as_i64).unwrap_or(0);
    let net_pnl = p.get("netPnl").and_then(Value::as_f64).unwrap_or(0.0);
    let net_r = p.get("netR").and_then(Value::as_f64).unwrap_or(0.0);
    let expectancy = p.get("expectancy").and_then(Value::as_f64).unwrap_or(0.0);
    let r_available = p.get("rAvailable").and_then(Value::as_bool).unwrap_or(false);
    let pf = profit_factor_str(&p["profitFactor"]);
    let max_dd = p.get("maxDrawdown").and_then(Value::as_f64).unwrap_or(0.0);
    let avg_win = p.get("averageWin").and_then(Value::as_f64).unwrap_or(0.0);
    let avg_loss = p.get("averageLoss").and_then(Value::as_f64).unwrap_or(0.0);
    let streak = p.get("currentStreak").and_then(Value::as_i64).unwrap_or(0);
    let discipline = analytics["discipline"]["total"].as_f64().unwrap_or(0.0);

    let mut lines = vec![
        format!("Journal Summary ({total} closed trades):"),
        format!(
            "  Win rate: {:.1}% ({wins}W / {losses}L / {breakevens}B)",
            win_rate * 100.0
        ),
        if r_available {
            format!("  Net P&L: {} | Net R: {}", fmt_money(net_pnl), fmt_r(net_r))
        } else {
            format!(
                "  Net P&L: {} | Net R: UNAVAILABLE (no stops captured)",
                fmt_money(net_pnl)
            )
        },
        if r_available {
            format!(
                "  Expectancy: {}/trade | Profit factor: {pf}",
                fmt_r(expectancy)
            )
        } else {
            format!(
                "  Expectancy: UNAVAILABLE (no stops captured) | Profit factor: {pf} (currency)"
            )
        },
        if r_available {
            format!(
                "  Max drawdown: {} | Avg win: {} | Avg loss: {}",
                fmt_r(-max_dd),
                fmt_money(avg_win),
                fmt_money(avg_loss)
            )
        } else {
            format!(
                "  Avg win: {} | Avg loss: {}",
                fmt_money(avg_win),
                fmt_money(avg_loss)
            )
        },
        format!(
            "  Current streak: {}",
            if streak > 0 {
                format!("{streak}W")
            } else if streak < 0 {
                format!("{}L", -streak)
            } else {
                "flat".to_string()
            }
        ),
        format!("  Discipline: {}/100", js_num_str(discipline)),
    ];
    if let Some(row) = analytics["bySymbol"].as_array().and_then(|a| a.first()) {
        lines.push(format!(
            "  Best market: {} ({})",
            dim_key(row),
            dim_label(row, r_available)
        ));
    }
    if let Some(row) = analytics["bySetup"].as_array().and_then(|a| a.first()) {
        lines.push(format!(
            "  Best setup: {} ({})",
            dim_key(row),
            dim_label(row, r_available)
        ));
    }
    if let Some(row) = analytics["bySession"].as_array().and_then(|a| a.first()) {
        lines.push(format!(
            "  Best session: {} ({})",
            dim_key(row),
            dim_label(row, r_available)
        ));
    }
    if let Some(arr) = analytics["byEmotion"].as_array() {
        let leak = arr
            .iter()
            .rev()
            .find(|row| dim_value(row, r_available) < 0.0);
        if let Some(row) = leak {
            lines.push(format!(
                "  Biggest emotional leak: {} ({})",
                dim_key(row),
                dim_label(row, r_available)
            ));
        }
    }
    lines.join("\n")
}

fn tool_trade_review(trade_id: &str, rows: &[Value], trades: &[TradeRec]) -> String {
    let Some(raw) = rows
        .iter()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(trade_id))
    else {
        return format!("No trade found with id {trade_id}.");
    };
    let trade = TradeRec::from_json(raw);
    let similar = find_similar_trades(&trade, trades, 5, 0.2);
    let entry = raw.get("entry").and_then(Value::as_f64);
    let exit = raw.get("exit").and_then(Value::as_f64);
    let risk_available = raw
        .get("riskAmount")
        .and_then(Value::as_f64)
        .map(|v| v > 0.0)
        .unwrap_or(false);
    let stop = raw
        .get("stopLoss")
        .and_then(Value::as_f64)
        .map(js_num_str)
        .unwrap_or_else(|| "none".to_string());
    let target = raw
        .get("takeProfit")
        .and_then(Value::as_f64)
        .map(js_num_str)
        .unwrap_or_else(|| "none".to_string());
    let session = raw
        .get("session")
        .and_then(Value::as_str)
        .unwrap_or("—");
    let timeframe = raw
        .get("timeframe")
        .and_then(Value::as_str)
        .unwrap_or("—");
    let setup = raw
        .get("setupName")
        .and_then(Value::as_str)
        .unwrap_or("—");
    let emotion = raw
        .get("emotion")
        .and_then(Value::as_str)
        .unwrap_or("—");
    let confidence = raw
        .get("confidence")
        .and_then(Value::as_f64)
        .map(js_num_str)
        .unwrap_or_else(|| "—".to_string());

    let mut lines: Vec<String> = vec![
        format!("Trade {} {}:", trade.symbol, trade.direction),
        format!(
            "  Entry {} → Exit {} ({}, {})",
            fmt_price(entry),
            fmt_price(exit),
            if risk_available {
                fmt_r(trade.r_multiple)
            } else {
                "R unavailable — no stop captured".to_string()
            },
            fmt_money(trade.pnl)
        ),
        format!("  Stop: {stop} | Target: {target}"),
        format!("  Session: {session} | Timeframe: {timeframe} | Setup: {setup}"),
        format!("  Emotion: {emotion} | Confidence: {confidence}"),
    ];
    if let Some(mfe) = trade.mfe.filter(|n| n.is_finite()) {
        lines.push(format!(
            "  MFE: {} | MAE: {}",
            fmt_r(mfe),
            fmt_r(trade.mae.unwrap_or(0.0))
        ));
    }
    if similar.count > 0 {
        lines.push(format!(
            "  {} similar trades: {:.0}% win{}",
            similar.count,
            similar.win_rate * 100.0,
            if similar.average_r != 0.0 {
                format!(", avg {}", fmt_r(similar.average_r))
            } else {
                String::new()
            }
        ));
    } else {
        lines.push("  No similar historical trades.".to_string());
    }
    lines.join("\n")
}

fn tool_weekly_review(trades: &[TradeRec], start: &str, end: &str) -> String {
    let w = build_weekly_review(trades, start, end);
    let p = &w["performance"];
    let count = p.get("trades").and_then(Value::as_i64).unwrap_or(0);
    let win_rate = p.get("winRate").and_then(Value::as_f64).unwrap_or(0.0);
    let net_r = p.get("netR").and_then(Value::as_f64).unwrap_or(0.0);
    let net_pnl = p.get("netPnl").and_then(Value::as_f64).unwrap_or(0.0);
    let discipline = w.get("discipline").and_then(Value::as_f64).unwrap_or(0.0);
    let mut lines = vec![
        format!(
            "Weekly Review {} to {}:",
            w.get("periodStart").and_then(Value::as_str).unwrap_or(start),
            w.get("periodEnd").and_then(Value::as_str).unwrap_or(end)
        ),
        format!(
            "  {count} trades, {:.0}% win, Net R {}, Net P&L {}",
            win_rate * 100.0,
            fmt_r(net_r),
            fmt_money(net_pnl)
        ),
        format!(
            "  Profit factor: {} | Discipline: {}",
            profit_factor_str(&p["profitFactor"]),
            js_num_str(discipline)
        ),
    ];
    if let Some(arr) = w["whatWorked"].as_array().filter(|a| !a.is_empty()) {
        let parts: Vec<String> = arr
            .iter()
            .map(|x| format!("{} ({})", dim_key(x), fmt_r(opt_num(x, "netR").unwrap_or(0.0))))
            .collect();
        lines.push(format!("  What worked: {}", parts.join(", ")));
    }
    if let Some(arr) = w["whatHurt"].as_array().filter(|a| !a.is_empty()) {
        let parts: Vec<String> = arr
            .iter()
            .map(|x| format!("{} ({})", dim_key(x), fmt_r(opt_num(x, "netR").unwrap_or(0.0))))
            .collect();
        lines.push(format!("  What hurt: {}", parts.join(", ")));
    }
    if let Some(leak) = w.get("biggestLeak").filter(|v| v.is_object()) {
        lines.push(format!(
            "  Biggest leak: {} ({})",
            dim_key(leak),
            fmt_r(opt_num(leak, "netR").unwrap_or(0.0))
        ));
    }
    lines.join("\n")
}

fn tool_strategy_analysis(trades: &[TradeRec]) -> String {
    let analytics = compute_journal_analytics(trades, None, None);
    let mut lines = vec!["Strategy / Setup analysis:".to_string()];
    let setups = analytics["bySetup"].as_array().cloned().unwrap_or_default();
    if setups.is_empty() {
        lines.push("  No setups recorded.".to_string());
    } else {
        lines.push("  By setup:".to_string());
        for s in setups.iter().take(6) {
            let key = dim_key(s);
            let count = s.get("trades").and_then(Value::as_i64).unwrap_or(0);
            let win_rate = s.get("winRate").and_then(Value::as_f64).unwrap_or(0.0);
            let net_r = s.get("netR").and_then(Value::as_f64).unwrap_or(0.0);
            lines.push(format!(
                "    {key}: {count} trades, {:.0}% win, {}",
                win_rate * 100.0,
                fmt_r(net_r)
            ));
        }
    }
    lines.join("\n")
}

fn tool_psychology(trades: &[TradeRec]) -> String {
    let analytics = compute_journal_analytics(trades, None, None);
    let mut lines = vec!["Psychology analysis:".to_string()];
    let emotions = analytics["byEmotion"].as_array().cloned().unwrap_or_default();
    if emotions.is_empty() {
        lines.push("  No emotions recorded.".to_string());
    } else {
        lines.push("  By emotion:".to_string());
        for e in emotions.iter().take(6) {
            let key = dim_key(e);
            let count = e.get("trades").and_then(Value::as_i64).unwrap_or(0);
            let win_rate = e.get("winRate").and_then(Value::as_f64).unwrap_or(0.0);
            let net_r = e.get("netR").and_then(Value::as_f64).unwrap_or(0.0);
            lines.push(format!(
                "    {key}: {count} trades, {:.0}% win, {}",
                win_rate * 100.0,
                fmt_r(net_r)
            ));
        }
    }
    if let Some(corr) = analytics
        .get("confidenceCorrelation")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
    {
        lines.push(format!("  Confidence-outcome correlation: {corr:.2}"));
    }
    lines.join("\n")
}

fn tool_monthly_wrapped(trades: &[TradeRec], year: i64, month: i64) -> String {
    let w = build_monthly_wrapped(trades, year, month);
    let p = &w["performance"];
    let count = p.get("trades").and_then(Value::as_i64).unwrap_or(0);
    let win_rate = p.get("winRate").and_then(Value::as_f64).unwrap_or(0.0);
    let net_r = p.get("netR").and_then(Value::as_f64).unwrap_or(0.0);
    let net_pnl = p.get("netPnl").and_then(Value::as_f64).unwrap_or(0.0);
    let discipline = w.get("discipline").and_then(Value::as_f64).unwrap_or(0.0);
    let mut lines = vec![
        format!(
            "Monthly Wrapped {}:",
            w.get("label").and_then(Value::as_str).unwrap_or("")
        ),
        format!(
            "  {count} trades, {:.0}% win, Net R {}, Net P&L {}",
            win_rate * 100.0,
            fmt_r(net_r),
            fmt_money(net_pnl)
        ),
        format!(
            "  Profit factor: {} | Discipline: {}",
            profit_factor_str(&p["profitFactor"]),
            js_num_str(discipline)
        ),
    ];
    if let Some(obj) = w.get("bestSetup").filter(|v| v.is_object()) {
        lines.push(format!(
            "  Best setup: {} ({})",
            dim_key(obj),
            fmt_r(opt_num(obj, "netR").unwrap_or(0.0))
        ));
    }
    if let Some(obj) = w.get("bestMarket").filter(|v| v.is_object()) {
        lines.push(format!(
            "  Best market: {} ({})",
            dim_key(obj),
            fmt_r(opt_num(obj, "netR").unwrap_or(0.0))
        ));
    }
    if let Some(leak) = w.get("biggestLeak").filter(|v| v.is_object()) {
        lines.push(format!(
            "  Biggest leak: {} ({})",
            dim_key(leak),
            fmt_r(opt_num(leak, "netR").unwrap_or(0.0))
        ));
    }
    lines.join("\n")
}

async fn tool_broker_status(db: &JddsDb, profile_id: &str) -> Result<String, String> {
    let rows = sqlx::query(
        "SELECT connectionId, enabled, autoSync, lastSyncStatus, lastSyncedAt, lastError \
         FROM JournalBrokerLink WHERE profileId = ?1 ORDER BY createdAt ASC LIMIT 200",
    )
    .bind(profile_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| e.to_string())?;
    if rows.is_empty() {
        return Ok("No broker connection is linked to the journal.".to_string());
    }
    let mut lines = vec![format!("Broker links ({}):", rows.len())];
    for row in rows {
        let connection_id: String = row.get("connectionId");
        let enabled = row.get::<i64, _>("enabled") != 0;
        let auto_sync = row.get::<i64, _>("autoSync") != 0;
        let status: String = row.get("lastSyncStatus");
        let last_synced: Option<String> = row.get("lastSyncedAt");
        let last_error: Option<String> = row.get("lastError");
        let mut line = format!(
            "  {connection_id}: {}, auto-sync {}, status {status}, last synced {}",
            if enabled { "enabled" } else { "disabled" },
            if auto_sync { "on" } else { "off" },
            last_synced.as_deref().unwrap_or("never")
        );
        if let Some(err) = last_error.filter(|s| !s.is_empty()) {
            line.push_str(&format!(", error: {err}"));
        }
        lines.push(line);
    }
    Ok(lines.join("\n"))
}

fn tool_broker_performance(rows: &[Value]) -> String {
    let broker_rows: Vec<&Value> = rows
        .iter()
        .filter(|r| r.get("source").and_then(Value::as_str) == Some("broker"))
        .collect();
    if broker_rows.is_empty() {
        return "No broker-sourced trades in the journal yet. Link a broker in Journal → Settings → Broker Connection and sync.".to_string();
    }
    let open_count = broker_rows
        .iter()
        .filter(|r| r.get("status").and_then(Value::as_str) == Some("open"))
        .count();
    let broker_trades: Vec<TradeRec> = broker_rows.iter().map(|r| TradeRec::from_json(r)).collect();
    let analytics = compute_journal_analytics(&broker_trades, None, None);
    let p = &analytics["performance"];
    let total = p.get("totalTrades").and_then(Value::as_i64).unwrap_or(0);
    let win_rate = p.get("winRate").and_then(Value::as_f64).unwrap_or(0.0);
    let wins = p.get("wins").and_then(Value::as_i64).unwrap_or(0);
    let losses = p.get("losses").and_then(Value::as_i64).unwrap_or(0);
    let breakevens = p.get("breakevens").and_then(Value::as_i64).unwrap_or(0);
    let net_pnl = p.get("netPnl").and_then(Value::as_f64).unwrap_or(0.0);
    let net_r = p.get("netR").and_then(Value::as_f64).unwrap_or(0.0);
    let expectancy = p.get("expectancy").and_then(Value::as_f64).unwrap_or(0.0);
    let mut lines = vec![
        format!(
            "Broker performance ({} trades, {open_count} open):",
            broker_rows.len()
        ),
        format!(
            "  Closed: {total} | Win rate: {:.1}% ({wins}W / {losses}L / {breakevens}B)",
            win_rate * 100.0
        ),
        format!("  Net P&L: {} | Net R: {}", fmt_money(net_pnl), fmt_r(net_r)),
        format!(
            "  Expectancy: {}/trade | Profit factor: {}",
            fmt_r(expectancy),
            profit_factor_str(&p["profitFactor"])
        ),
    ];
    if let Some(arr) = analytics["byAccount"].as_array().filter(|a| !a.is_empty()) {
        lines.push("  By account:".to_string());
        for row in arr.iter().take(6) {
            let count = row.get("trades").and_then(Value::as_i64).unwrap_or(0);
            let wr = row.get("winRate").and_then(Value::as_f64).unwrap_or(0.0);
            let nr = row.get("netR").and_then(Value::as_f64).unwrap_or(0.0);
            let np = row.get("netPnl").and_then(Value::as_f64).unwrap_or(0.0);
            lines.push(format!(
                "    {}: {count} trades, {:.0}% win, {}, {}",
                dim_key(row),
                wr * 100.0,
                fmt_r(nr),
                fmt_money(np)
            ));
        }
    }
    if let Some(arr) = analytics["byMagic"].as_array().filter(|a| !a.is_empty()) {
        lines.push("  By magic:".to_string());
        for row in arr.iter().take(6) {
            let count = row.get("trades").and_then(Value::as_i64).unwrap_or(0);
            let wr = row.get("winRate").and_then(Value::as_f64).unwrap_or(0.0);
            let nr = row.get("netR").and_then(Value::as_f64).unwrap_or(0.0);
            lines.push(format!(
                "    {}: {count} trades, {:.0}% win, {}",
                dim_key(row),
                wr * 100.0,
                fmt_r(nr)
            ));
        }
    }
    lines.join("\n")
}

async fn execute_tool(db: &JddsDb, name: &str, args: &Map<String, Value>) -> Result<String, String> {
    match name {
        "get_journal_summary" => {
            let (_, _, trades) = load_profile_trades(db).await?;
            Ok(tool_journal_summary(&trades))
        }
        "get_trade_review" => {
            let trade_id = args
                .get("tradeId")
                .map(js_value_to_string)
                .unwrap_or_default();
            let (_, rows, trades) = load_profile_trades(db).await?;
            Ok(tool_trade_review(&trade_id, &rows, &trades))
        }
        "get_weekly_review" => {
            let start = args
                .get("start")
                .map(js_value_to_string)
                .unwrap_or_default();
            let end = args.get("end").map(js_value_to_string).unwrap_or_default();
            let (_, _, trades) = load_profile_trades(db).await?;
            Ok(tool_weekly_review(&trades, &start, &end))
        }
        "get_strategy_analysis" => {
            let (_, _, trades) = load_profile_trades(db).await?;
            Ok(tool_strategy_analysis(&trades))
        }
        "get_psychology" => {
            let (_, _, trades) = load_profile_trades(db).await?;
            Ok(tool_psychology(&trades))
        }
        "get_broker_status" => {
            let (profile_id, _, _) = load_profile_trades(db).await?;
            tool_broker_status(db, &profile_id).await
        }
        "get_broker_performance" => {
            let (_, rows, _) = load_profile_trades(db).await?;
            Ok(tool_broker_performance(&rows))
        }
        "get_monthly_wrapped" => {
            let (_, _, trades) = load_profile_trades(db).await?;
            let (now_year, now_month) = utc_year_month();
            let year_val = args.get("year").and_then(js_number_arg).unwrap_or(0.0);
            let month_val = args.get("month").and_then(js_number_arg).unwrap_or(0.0);
            let year = if year_val != 0.0 && year_val.is_finite() {
                year_val as i64
            } else {
                now_year
            };
            let month = if month_val != 0.0 && month_val.is_finite() {
                month_val as i64
            } else {
                now_month
            };
            Ok(tool_monthly_wrapped(&trades, year, month))
        }
        other => Err(format!("Unknown journal tool: {other}")),
    }
}

/* ------------------------------------------------------------ LLM loop */

struct ToolCall {
    id: String,
    name: String,
    arguments: Map<String, Value>,
}

struct AssistantReply {
    content: String,
    tool_calls: Vec<ToolCall>,
}

fn parse_reply(data: &Value) -> AssistantReply {
    let message = data
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(|c| c.get("message"));
    let content = message
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut tool_calls = Vec::new();
    if let Some(arr) = message
        .and_then(|m| m.get("tool_calls"))
        .and_then(Value::as_array)
    {
        for tc in arr {
            let id = tc.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let function = tc.get("function");
            let name = function
                .and_then(|f| f.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let raw_args = function
                .and_then(|f| f.get("arguments"))
                .and_then(Value::as_str)
                .unwrap_or("{}");
            let arguments = match serde_json::from_str::<Value>(raw_args) {
                Ok(Value::Object(map)) => map,
                _ => Map::new(),
            };
            tool_calls.push(ToolCall { id, name, arguments });
        }
    }
    AssistantReply {
        content,
        tool_calls,
    }
}

async fn chat_completion(
    client: &reqwest::Client,
    provider: &str,
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: &[Value],
    tools: &[Value],
) -> Result<AssistantReply, String> {
    let mut body = json!({
        "model": model,
        "messages": messages,
    });
    if !tools.is_empty() {
        body["tools"] = json!(tools);
    }
    let mut req = client
        .post(format!("{base_url}/chat/completions"))
        .header("Content-Type", "application/json")
        .header("Authorization", format!("Bearer {api_key}"))
        .json(&body);
    if provider.to_ascii_lowercase().contains("opencode") {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        req = req.header(
            "x-opencode-session",
            format!("{:032x}", (nanos as u128) & 0xffff_ffff_ffff_ffff_ffff_ffff_ffff_ffff),
        );
    }
    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    let text = res.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        let snippet: String = text.chars().take(300).collect();
        return Err(format!("LLM request failed ({}): {snippet}", status.as_u16()));
    }
    let data: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(parse_reply(&data))
}

struct AgentResult {
    answer: String,
    tool_calls: usize,
    tool_errors: usize,
}

async fn run_journal_agent(
    state: &JournalAgentState,
    query: String,
    trade_id: Option<String>,
    start: Option<String>,
    end: Option<String>,
) -> Result<AgentResult, String> {
    let cfg = state.service.resolve(None, false, None).await;
    let provider = cfg.get("provider").and_then(Value::as_str).unwrap_or("openai").to_string();
    let base_url = cfg
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim_end_matches('/')
        .to_string();
    let api_key = cfg.get("apiKey").and_then(Value::as_str).unwrap_or("").to_string();
    let model = cfg.get("model").and_then(Value::as_str).unwrap_or("").to_string();

    if cfg.get("privacyMode").and_then(Value::as_str) == Some("local-models")
        && provider.to_ascii_lowercase() != "mock"
        && !is_local_url(&base_url)
    {
        return Err("Local-only privacy mode is on: the configured model provider is remote, so the request was blocked before any data left this machine.".to_string());
    }

    let intent = detect_intent(&query, trade_id.as_deref());
    let mut user_query = query.clone();
    if let Some(id) = trade_id.as_deref().filter(|s| !s.is_empty()) {
        user_query.push_str(&format!("\n\nTrade id to review: {id}"));
    }
    if let (Some(s), Some(e)) = (start.as_deref(), end.as_deref()) {
        user_query.push_str(&format!("\n\nDate range: {s} to {e}"));
    }

    let mut messages: Vec<Value> = vec![
        json!({"role": "system", "content": system_prompt(intent)}),
        json!({"role": "user", "content": user_query}),
    ];
    let schemas = tool_schemas();
    let names = tool_names();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    let mut tool_calls = 0usize;
    let mut tool_errors = 0usize;

    for _ in 0..8 {
        let reply = chat_completion(
            &client,
            &provider,
            &base_url,
            &api_key,
            &model,
            &messages,
            &schemas,
        )
        .await?;
        if reply.tool_calls.is_empty() {
            return Ok(AgentResult {
                answer: reply.content,
                tool_calls,
                tool_errors,
            });
        }
        let assistant_tool_calls: Vec<Value> = reply
            .tool_calls
            .iter()
            .map(|tc| {
                json!({
                    "id": tc.id,
                    "type": "function",
                    "function": {
                        "name": tc.name,
                        "arguments": serde_json::to_string(&Value::Object(tc.arguments.clone())).unwrap_or_else(|_| "{}".to_string()),
                    }
                })
            })
            .collect();
        messages.push(json!({
            "role": "assistant",
            "content": reply.content,
            "tool_calls": assistant_tool_calls,
        }));
        for call in reply.tool_calls {
            tool_calls += 1;
            let result = if names.iter().any(|n| n == &call.name) {
                match execute_tool(&state.db, &call.name, &call.arguments).await {
                    Ok(text) => text,
                    Err(err) => {
                        tool_errors += 1;
                        format!("Tool error: {err}")
                    }
                }
            } else {
                tool_errors += 1;
                format!(
                    "Unknown tool \"{}\". Available: {}",
                    call.name,
                    names.join(", ")
                )
            };
            messages.push(json!({
                "role": "tool",
                "content": result,
                "tool_call_id": call.id,
            }));
        }
    }

    Ok(AgentResult {
        answer: "Reached max iterations without a final answer. Please try a more specific question.".to_string(),
        tool_calls,
        tool_errors,
    })
}

async fn save_ai_review(
    db: &JddsDb,
    profile_id: &str,
    kind: &str,
    title: &str,
    body: &str,
    trade_id: Option<&str>,
    period_start: Option<&str>,
    period_end: Option<&str>,
) -> Result<(), String> {
    let now = iso_from_ms(now_ms());
    let start_iso = period_start.map(|s| format!("{s}T00:00:00.000Z"));
    let end_iso = period_end.map(|s| format!("{s}T00:00:00.000Z"));
    sqlx::query(
        "INSERT INTO Review (id, profileId, kind, periodStart, periodEnd, tradeId, title, body, verdict, source, createdAt, updatedAt) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, 'ai', ?9, ?9)",
    )
    .bind(new_id("review"))
    .bind(profile_id)
    .bind(kind)
    .bind(start_iso)
    .bind(end_iso)
    .bind(trade_id)
    .bind(title)
    .bind(body)
    .bind(&now)
    .execute(db.pool())
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/* ------------------------------------------------------------ route */

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

async fn post_agent(
    State(state): State<JournalAgentState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let key = format!("journal-agent:{}", client_key(&headers));
    if let Err(retry) = check_rate(&key, 10, Duration::from_secs(300)) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(RETRY_AFTER, retry.to_string())],
            Json(json!({"error": "Too many requests - slow down"})),
        )
            .into_response();
    }
    let body = parse_body(&bytes);
    let query = body
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if query.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "query is required"}))).into_response();
    }
    if query.encode_utf16().count() > 500 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "query too long (max 500 chars)"})),
        )
            .into_response();
    }
    let trade_id = body
        .get("tradeId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let start = body.get("start").and_then(Value::as_str).map(str::to_string);
    let end = body.get("end").and_then(Value::as_str).map(str::to_string);

    match run_journal_agent(&state, query, trade_id.clone(), start.clone(), end.clone()).await {
        Ok(result) => {
            // Persist the AI review (best-effort).
            if let Ok(profile_id) = guest_profile(state.db.pool()).await {
                let has_trade = trade_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false);
                let has_range = start.is_some() && end.is_some();
                let kind = if has_trade {
                    "trade"
                } else if has_range {
                    "weekly"
                } else {
                    "ai"
                };
                let title = if has_trade {
                    "AI Trade Review".to_string()
                } else if has_range {
                    format!(
                        "AI Weekly Review {}–{}",
                        start.as_deref().unwrap_or(""),
                        end.as_deref().unwrap_or("")
                    )
                } else {
                    "AI Journal Analysis".to_string()
                };
                let _ = save_ai_review(
                    &state.db,
                    &profile_id,
                    kind,
                    &title,
                    &result.answer,
                    trade_id.as_deref(),
                    start.as_deref(),
                    end.as_deref(),
                )
                .await;
            }
            Json(json!({
                "success": true,
                "answer": result.answer,
                "toolCalls": result.tool_calls,
                "toolErrors": result.tool_errors,
            }))
            .into_response()
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"success": false, "error": err})),
        )
            .into_response(),
    }
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;

    fn trade_rec(id: &str, symbol: &str, pnl: f64, r: f64, risk: Option<f64>, setup: &str) -> TradeRec {
        TradeRec {
            id: id.into(),
            symbol: symbol.into(),
            direction: "LONG".into(),
            entry: 100.0,
            quantity: 1.0,
            stop_loss: Some(99.0),
            take_profit: None,
            exit_time: "2026-01-05T14:30:00.000Z".into(),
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
            setup_id: None,
            setup_name: Some(setup.into()),
            account_id: None,
            account_name: Some("Main".into()),
            magic: None,
            commission: 0.0,
            fee: 0.0,
            pnl,
            risk_amount: risk,
            r_multiple: r,
            actual_rr: None,
            duration_sec: None,
            mfe: None,
            mae: None,
        }
    }

    #[test]
    fn detects_intents_like_the_ts_agent() {
        assert_eq!(detect_intent("hello", None), "general");
        assert_eq!(detect_intent("hello", Some("t1")), "trade_review");
        assert_eq!(detect_intent("Review this trade", None), "trade_review");
        assert_eq!(detect_intent("How was this week?", None), "weekly");
        assert_eq!(detect_intent("show monthly wrapped", None), "monthly");
        assert_eq!(detect_intent("best strategy playbook", None), "strategy");
        assert_eq!(detect_intent("my psychology", None), "psychology");
        assert_eq!(detect_intent("overall performance stats", None), "performance");
        assert!(system_prompt("performance").contains("PERFORMANCE ANALYST"));
    }

    #[test]
    fn similarity_prefers_matching_features_and_summarizes() {
        let target = trade_rec("t0", "AAPL", 100.0, 1.0, Some(100.0), "FVG");
        let same = trade_rec("t1", "AAPL", 200.0, 2.0, Some(100.0), "FVG");
        let different = trade_rec("t2", "TSLA", -50.0, -0.5, Some(50.0), "Other");
        let mut same2 = same.clone();
        same2.direction = "SHORT".into();
        let summary = find_similar_trades(&target, &[target.clone(), same.clone(), different, same2], 5, 0.2);
        // Three candidates pass the 0.2 threshold: target itself is excluded;
        // TSLA still scores on direction/strategy/session/timeframe/regime/trend/risk.
        assert_eq!(summary.count, 3);
        assert!((summary.win_rate - 2.0 / 3.0).abs() < 1e-9);
        assert!((summary.average_r - (2.0 + 2.0 - 0.5) / 3.0).abs() < 1e-9);
    }

    #[test]
    fn tool_formatters_ground_numbers_in_analytics() {
        let trades = vec![
            trade_rec("t1", "AAPL", 200.0, 2.0, Some(100.0), "FVG"),
            trade_rec("t2", "MSFT", -100.0, -1.0, Some(100.0), "Breakout"),
        ];
        let summary = tool_journal_summary(&trades);
        assert!(summary.starts_with("Journal Summary (2 closed trades):"));
        assert!(summary.contains("Win rate: 50.0% (1W / 1L / 0B)"));
        assert!(summary.contains("Net P&L: +$100.00 | Net R: +1.00R"));
        assert!(summary.contains("Profit factor: 2.00"));
        assert!(summary.contains("Discipline:"));
        let strategy = tool_strategy_analysis(&trades);
        assert!(strategy.contains("FVG: 1 trades, 100% win, +2.00R"));
        let psych = tool_psychology(&trades);
        assert!(psych.contains("Calm: 2 trades, 50% win, +1.00R"));
        let weekly = tool_weekly_review(&trades, "2026-01-05", "2026-01-11");
        assert!(weekly.contains("2 trades, 50% win, Net R +1.00R, Net P&L +$100.00"));
        let wrapped = tool_monthly_wrapped(&trades, 2026, 0);
        assert!(wrapped.starts_with("Monthly Wrapped January 2026:"));
        assert!(wrapped.contains("Best setup: FVG (+2.00R)") || wrapped.contains("Best market: AAPL (+2.00R)"));
    }

    #[test]
    fn trade_review_reports_missing_and_detail() {
        let trades = vec![trade_rec("t1", "AAPL", 200.0, 2.0, Some(100.0), "FVG")];
        let rows = vec![json!({
            "id": "t1", "symbol": "AAPL", "direction": "LONG", "entry": 100,
            "exit": 102, "stopLoss": 99, "takeProfit": 105, "exitTime": "2026-01-05T14:30:00.000Z",
            "status": "closed", "riskAmount": 100, "rMultiple": 2.0, "pnl": 200,
            "session": "NY", "timeframe": "1h", "setupName": "FVG", "emotion": "Calm",
            "confidence": 4, "mfe": 2.5, "mae": -0.5
        })];
        let missing = tool_trade_review("nope", &rows, &trades);
        assert_eq!(missing, "No trade found with id nope.");
        let detail = tool_trade_review("t1", &rows, &trades);
        assert!(detail.contains("Trade AAPL LONG:"));
        assert!(detail.contains("Entry 100 → Exit 102 (+2.00R, +$200.00)"));
        assert!(detail.contains("Stop: 99 | Target: 105"));
        assert!(detail.contains("MFE: +2.50R | MAE: -0.50R"));
        assert!(detail.contains("No similar historical trades."));
    }

    #[test]
    fn parses_assistant_reply_with_tool_calls() {
        let reply = parse_reply(&json!({
            "choices": [{
                "message": {
                    "content": "Checking…",
                    "tool_calls": [{
                        "id": "call_1",
                        "type": "function",
                        "function": {"name": "get_journal_summary", "arguments": "{}"}
                    }, {
                        "id": "call_2",
                        "type": "function",
                        "function": {"name": "get_monthly_wrapped", "arguments": "{\"year\":2026,\"month\":2}"}
                    }, {
                        "id": "call_3",
                        "type": "function",
                        "function": {"name": "bad_json", "arguments": "{"}
                    }]
                }
            }]
        }));
        assert_eq!(reply.content, "Checking…");
        assert_eq!(reply.tool_calls.len(), 3);
        assert_eq!(reply.tool_calls[0].name, "get_journal_summary");
        assert_eq!(reply.tool_calls[1].arguments["year"], 2026);
        assert!(reply.tool_calls[2].arguments.is_empty());
    }

    #[test]
    fn schemas_expose_eight_journal_tools() {
        let names = tool_names();
        assert_eq!(names.len(), 8);
        assert!(names.contains(&"get_broker_performance".to_string()));
        let schemas = tool_schemas();
        assert_eq!(schemas[0]["type"], "function");
        assert_eq!(schemas[1]["function"]["parameters"]["required"][0], "tradeId");
    }
}
