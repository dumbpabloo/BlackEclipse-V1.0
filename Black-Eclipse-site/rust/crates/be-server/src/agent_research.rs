//! Native `POST /api/agent/research` - the multi-agent research orchestrator.
//!
//! Mirrors `src/app/api/agent/research/route.ts` and `src/lib/agent/research.ts`:
//! parses a ticker/market from the query, runs five specialized agents (news,
//! fundamentals, technical, risk, world) in parallel over the shared
//! tool-calling loop, persists `ResearchReport` / `AgentRun` / `ResearchFinding`
//! rows in JDDS, synthesizes one report with the orchestrator prompt, and
//! extracts verdict + confidence. Missing provider config surfaces as honest
//! failed agent runs / synthesis failure rather than fabricated research.

use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::{HeaderValue, RETRY_AFTER};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use futures_util::future::join_all;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::agent_api::{
    chat_completion_with_tools, resolve_chat_config, ResolvedChat,
};
use crate::guard;
use crate::journal_broker_preview::{check_rate, client_key};
use crate::journal_trades::{iso_from_ms, new_id, now_ms};
use crate::model_settings::ModelSettingsService;
use crate::web_search::{configured_search_providers, search_web};

const MARKET_HINTS: [(&str, &str); 10] = [
    ("pakistan", "PK"),
    ("psx", "PK"),
    ("karachi", "PK"),
    ("kse", "PK"),
    ("india", "IN"),
    ("nse", "IN"),
    ("bse", "IN"),
    ("crypto", "CRYPTO"),
    ("bitcoin", "CRYPTO"),
    ("ethereum", "CRYPTO"),
];

const STOP_WORDS: [&str; 21] = [
    "AI", "US", "PK", "IN", "CN", "ETF", "IPO", "PE", "EPS", "ROE", "ROI", "GDP", "CEO", "CFO",
    "YOY", "Q1", "Q2", "Q3", "Q4", "PSX", "KSE",
];

#[derive(Clone)]
struct ResearchState {
    db: JddsDb,
    model_settings: ModelSettingsService,
}

pub fn build_agent_research_router(db: JddsDb, model_settings: ModelSettingsService) -> Router {
    Router::new()
        .route("/api/agent/research", post(post_research))
        .with_state(ResearchState { db, model_settings })
}

fn parse_query(query: &str) -> (Option<String>, Option<String>) {
    let lower = query.to_lowercase();
    let mut market: Option<String> = None;
    for (hint, m) in MARKET_HINTS {
        if lower.contains(hint) {
            market = Some(m.to_string());
            break;
        }
    }
    for extra in [("china", "CN"), ("hong", "CN")] {
        if market.is_none() && lower.contains(extra.0) {
            market = Some(extra.1.to_string());
        }
    }
    let bytes = query.as_bytes();
    let mut ticker: Option<String> = None;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_uppercase() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_uppercase() {
                i += 1;
            }
            let len = i - start;
            let prev_ok = start == 0 || !(bytes[start - 1].is_ascii_alphanumeric() || bytes[start - 1] == b'_');
            let next_ok = i == bytes.len() || !(bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_');
            if (2..=5).contains(&len) && prev_ok && next_ok {
                let token = &query[start..i];
                if !STOP_WORDS.contains(&token) {
                    ticker = Some(token.to_string());
                    break;
                }
            }
        } else {
            i += 1;
        }
    }
    (ticker, market)
}

fn system_prompts() -> Vec<(&'static str, String)> {
    let agents = [
        ("news", "You are the NEWS & SENTIMENT research agent for BlackEclipse, a finance research platform.\nYour job: gather recent news and sentiment about the target and report what you find.\nUse the get_news and search_web tools to find headlines, and get_price for context."),
        ("fundamentals", "You are the FUNDAMENTALS research agent for BlackEclipse.\nYour job: gather fundamental data about the target company/asset.\nUse get_fundamentals, get_price, and search_web to find financial health, sector, industry,\nvaluation context, and growth drivers."),
        ("technical", "You are the TECHNICAL research agent for BlackEclipse.\nYour job: analyze price action and technicals for the target.\nUse get_price to get the latest price/change, and search_web for technical analysis context."),
        ("risk", "You are the RISK research agent for BlackEclipse.\nYour job: assess the risks of investing in the target.\nUse get_price, get_news, get_source_health, and search_web to identify risks: volatility, sector/regulatory risks, data reliability, concentration, and downside catalysts."),
        ("world", "You are the WORLD-STATE / GEOPOLITICAL research agent for BlackEclipse (Investor Eye).\nYour job: answer what is happening in the world and how it could transmit to markets.\nUse get_price and search_web for context; report what is happening by region/country, the economic channels involved, the market observations that are actually available, and the uncertainties. Do NOT give a buy/sell recommendation."),
    ];
    agents
        .iter()
        .map(|(name, prompt)| (*name, prompt.to_string()))
        .collect()
}

fn agent_prompt(name: &str, ticker: Option<&str>, market: Option<&str>, query: &str) -> String {
    let base = system_prompts()
        .into_iter()
        .find(|(n, _)| *n == name)
        .map(|(_, p)| p)
        .unwrap_or_default();
    let target = ticker
        .map(str::to_string)
        .unwrap_or_else(|| format!("the subject of: {query}"));
    let market_note = market.map(|m| format!(" (market: {m})")).unwrap_or_default();
    format!(
        "{base}\nTarget: {target}{market_note}\nReport back concisely using only what the tools/data support. Cite sources. Do NOT give a buy/sell recommendation."
    )
}

fn orchestrator_prompt(ticker: Option<&str>, market: Option<&str>, query: &str) -> String {
    let target = ticker
        .map(str::to_string)
        .unwrap_or_else(|| "the subject of the query".to_string());
    let market_note = market.map(|m| format!(" (market: {m})")).unwrap_or_default();
    format!(
        "You are the ORCHESTRATOR / synthesizer for BlackEclipse, an agentic finance research platform.\n\
You have received research from specialized agents (news, fundamentals, technical, risk, world).\n\
Your job: combine their findings into ONE clear, decision-oriented research report for the user.\n\n\
User's original request: \"{query}\"\nTarget: {target}{market_note}\n\n\
Produce a report with these sections:\n\
1. **Executive Summary** - 2-3 sentences: what the asset is and the bottom line.\n\
2. **Key Findings** - bullet points combining the agents' data (fundamentals, news, technicals, risks).\n\
3. **Risks** - the most important risks, with severity.\n\
4. **Verdict** - a clear stance: BULLISH / BEARISH / NEUTRAL / HOLD, with a confidence level (0-100%).\n\
5. **What to watch** - 2-3 catalysts or data points to monitor.\n\n\
Be honest about missing data. This is research to help the user decide - be balanced, not promotional.\n\
End with a one-line disclaimer that this is not financial advice."
    )
}

fn tool_schemas() -> Value {
    json!([
        {"type":"function","function":{"name":"get_price","description":"Get the latest live price, change %, market cap and volume for a stock or crypto symbol.","parameters":{"type":"object","properties":{"symbol":{"type":"string"},"market":{"type":"string"}},"required":["symbol"]}}},
        {"type":"function","function":{"name":"get_news","description":"Get recent financial news headlines and summaries, optionally filtered by a keyword or ticker.","parameters":{"type":"object","properties":{"query":{"type":"string"}}}}},
        {"type":"function","function":{"name":"get_fundamentals","description":"Get fundamental profile of an asset from the JDDS universe: sector, industry, security type, market, and stored price data.","parameters":{"type":"object","properties":{"symbol":{"type":"string"}},"required":["symbol"]}}},
        {"type":"function","function":{"name":"get_source_health","description":"Get the reliability/health of each data source per market.","parameters":{"type":"object","properties":{}}}},
        {"type":"function","function":{"name":"search_web","description":"Search the web for recent information, news, analyst opinions, or company details about a topic or ticker.","parameters":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}}}
    ])
}

fn arg_str<'a>(args: &'a Value, key: &str) -> &'a str {
    args.get(key).and_then(Value::as_str).unwrap_or("").trim()
}

async fn get_price_text(pool: &sqlx::SqlitePool, symbol: &str, market: &str) -> String {
    if symbol.is_empty() {
        return "Could not fetch price: symbol is required.".into();
    }
    let sym = symbol.trim().to_uppercase();
    let row = sqlx::query(
        "SELECT p.price AS price, p.changePct AS changePct, p.marketCap AS marketCap, p.volume AS volume, p.source AS source \
         FROM Asset a JOIN Price p ON p.assetId = a.id WHERE a.symbol = ?1 AND a.marketId = ?2 LIMIT 1",
    )
    .bind(&sym)
    .bind(market)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    if let Some(row) = row {
        let price: f64 = row.try_get("price").unwrap_or(0.0);
        if price > 0.0 {
            let change: f64 = row.try_get("changePct").unwrap_or(0.0);
            let cap: Option<f64> = row.try_get("marketCap").ok().flatten();
            let volume: Option<f64> = row.try_get("volume").ok().flatten();
            let source: Option<String> = row.try_get("source").ok().flatten();
            let mut lines = vec![
                format!("Price for {sym} ({market}):"),
                format!("  Price: {price}"),
                format!("  Change: {change}%"),
            ];
            if let Some(c) = cap.filter(|v| *v != 0.0) {
                lines.push(format!("  Market Cap: {c}"));
            }
            if let Some(v) = volume.filter(|v| *v != 0.0) {
                lines.push(format!("  Volume: {v}"));
            }
            lines.push(format!("  Source: {}", source.unwrap_or_else(|| "JDDS".into())));
            return lines.join("\n");
        }
    }
    let symbols = vec![sym.clone()];
    match crate::yahoo_bridge::fetch_quotes(&symbols, market).await {
        Ok(payload) => {
            if let Some(q) = crate::yahoo_bridge::quote_from_payload(&payload, &sym, market) {
                let mut lines = vec![
                    format!("Price for {sym} ({market}):"),
                    format!("  Price: {}", q.price),
                    format!("  Change: {}%", q.change_pct),
                ];
                if let Some(v) = q.volume.filter(|v| *v != 0.0) {
                    lines.push(format!("  Volume: {v}"));
                }
                lines.push("  Source: yahoo".into());
                return lines.join("\n");
            }
            format!("Could not fetch price for {sym} ({market}). Status: unavailable.")
        }
        Err(err) => format!("Could not fetch price for {sym} ({market}). Status: unavailable. {err}"),
    }
}

async fn get_news_text(pool: &sqlx::SqlitePool, query: &str) -> String {
    let needle = format!("%{}%", query.trim().to_lowercase());
    let rows = sqlx::query(
        "SELECT source, sentiment, headline, summary, url FROM NewsItem \
         WHERE (?1 = '%%' OR lower(headline) LIKE ?1 OR lower(summary) LIKE ?1) \
         ORDER BY timestamp DESC LIMIT 8",
    )
    .bind(&needle)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    if rows.is_empty() {
        return format!("No news found matching \"{query}\".");
    }
    rows.iter()
        .map(|r| {
            let source: String = r.try_get("source").unwrap_or_default();
            let sentiment: String = r.try_get("sentiment").unwrap_or_else(|_| "neutral".into());
            let headline: String = r.try_get("headline").unwrap_or_default();
            let summary: Option<String> = r.try_get("summary").ok().flatten();
            let url: Option<String> = r.try_get("url").ok().flatten();
            let summary: String = summary.unwrap_or_default().chars().take(200).collect();
            format!("[{source}] ({sentiment}) {headline}\n  {summary}\n  {}", url.unwrap_or_default())
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

async fn get_fundamentals_text(pool: &sqlx::SqlitePool, symbol: &str) -> String {
    let sym = symbol.trim().to_uppercase();
    let row = sqlx::query(
        "SELECT a.symbol AS symbol, a.name AS name, a.sector AS sector, a.industry AS industry, \
         a.securityType AS securityType, a.assetClass AS assetClass, m.exchange AS exchange, m.country AS mcountry, \
         p.price AS price, p.changePct AS changePct, p.marketCap AS marketCap, p.volume AS volume \
         FROM Asset a JOIN Market m ON m.id = a.marketId LEFT JOIN Price p ON p.assetId = a.id \
         WHERE a.symbol = ?1 LIMIT 1",
    )
    .bind(&sym)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    let Some(row) = row else {
        return format!("No asset \"{symbol}\" found in the JDDS universe. Try get_price to fetch live data, or check the symbol.");
    };
    let name: String = row.try_get("name").unwrap_or_default();
    let sector: Option<String> = row.try_get("sector").ok().flatten();
    let industry: Option<String> = row.try_get("industry").ok().flatten();
    let sec_type: Option<String> = row.try_get("securityType").ok().flatten();
    let asset_class: Option<String> = row.try_get("assetClass").ok().flatten();
    let exchange: String = row.try_get("exchange").unwrap_or_default();
    let country: String = row.try_get("mcountry").unwrap_or_default();
    let mut lines = vec![
        format!("Fundamentals for {sym} ({name}):"),
        format!("  Sector: {}", sector.unwrap_or_else(|| "N/A".into())),
        format!("  Industry: {}", industry.unwrap_or_else(|| "N/A".into())),
        format!("  Security Type: {}", sec_type.unwrap_or_else(|| "N/A".into())),
        format!("  Asset Class: {}", asset_class.unwrap_or_else(|| "N/A".into())),
        format!("  Market: {exchange} ({country})"),
    ];
    if let Some(price) = row.try_get::<Option<f64>, _>("price").ok().flatten() {
        let change: f64 = row.try_get("changePct").unwrap_or(0.0);
        let cap: Option<f64> = row.try_get("marketCap").ok().flatten();
        let volume: Option<f64> = row.try_get("volume").ok().flatten();
        lines.push(format!("  Price: {price}"));
        lines.push(format!("  Change: {change}%"));
        if let Some(c) = cap.filter(|v| *v != 0.0) {
            lines.push(format!("  Market Cap: {c}"));
        }
        if let Some(v) = volume.filter(|v| *v != 0.0) {
            lines.push(format!("  Volume: {v}"));
        }
    }
    lines.join("\n")
}

async fn get_source_health_text(pool: &sqlx::SqlitePool) -> String {
    let rows = sqlx::query(
        "SELECT source, market, COALESCE(SUM(successCount),0) AS ok, COALESCE(SUM(failCount),0) AS fail, MAX(lastStatus) AS last \
         FROM SourceHealth GROUP BY source, market",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    if rows.is_empty() {
        return "No source health data recorded yet.".into();
    }
    rows.iter()
        .map(|r| {
            let source: String = r.try_get("source").unwrap_or_default();
            let market: String = r.try_get("market").unwrap_or_default();
            let ok: i64 = r.try_get("ok").unwrap_or(0);
            let fail: i64 = r.try_get("fail").unwrap_or(0);
            let rate = if ok + fail > 0 { (ok as f64 / (ok + fail) as f64 * 100.0).round() as i64 } else { 0 };
            let last: Option<String> = r.try_get("last").ok().flatten();
            format!("  {source} ({market}): {ok} ok / {fail} fail ({rate}% success, last: {})", last.unwrap_or_else(|| "N/A".into()))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

async fn execute_tool(state: &ResearchState, name: &str, args: &Value) -> Result<String, String> {
    let pool = state.db.pool();
    match name {
        "get_price" => {
            let symbol = arg_str(args, "symbol");
            let market = arg_str(args, "market");
            let market = if market.is_empty() { "US" } else { market };
            Ok(get_price_text(pool, symbol, market).await)
        }
        "get_news" => Ok(get_news_text(pool, arg_str(args, "query")).await),
        "get_fundamentals" => Ok(get_fundamentals_text(pool, arg_str(args, "symbol")).await),
        "get_source_health" => Ok(get_source_health_text(pool).await),
        "search_web" => {
            let query = arg_str(args, "query");
            let (providers, _) = configured_search_providers(pool).await;
            let outcome = search_web(&providers, query, 5).await;
            if outcome.results.is_empty() {
                return Ok(format!("No web results parsed for \"{query}\"."));
            }
            Ok(outcome
                .results
                .iter()
                .map(|r| format!("{}\n  {}\n  {}", r.title, r.snippet, r.url))
                .collect::<Vec<_>>()
                .join("\n\n"))
        }
        other => Err(format!(
            "Unknown tool \"{other}\". Available: get_price, get_news, get_fundamentals, get_source_health, search_web"
        )),
    }
}

fn is_tool_error(result: &str) -> bool {
    result.starts_with("Tool error") || result.starts_with("Unknown tool")
}

async fn persist_finding(
    pool: &sqlx::SqlitePool,
    report_id: &str,
    agent: &str,
    ticker: Option<&str>,
    call_name: &str,
    result: &str,
) {
    let detail: String = result.chars().take(500).collect();
    let _ = sqlx::query(
        "INSERT INTO ResearchFinding (id, reportId, agent, kind, ticker, title, detail, source, createdAt) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?4, ?6, ?4, ?7)",
    )
    .bind(new_id("rf"))
    .bind(report_id)
    .bind(agent)
    .bind(call_name)
    .bind(ticker)
    .bind(detail)
    .bind(iso_from_ms(now_ms()))
    .execute(pool)
    .await;
}

async fn run_tool_agent(
    state: &ResearchState,
    chat: &ResolvedChat,
    report_id: &str,
    agent: &str,
    system: &str,
    query: &str,
    ticker: Option<&str>,
    max_iterations: usize,
    persist: bool,
) -> Result<(String, usize, usize), String> {
    let pool = state.db.pool();
    let tools = tool_schemas();
    let mut messages: Vec<Value> = vec![
        json!({"role": "system", "content": system}),
        json!({"role": "user", "content": query}),
    ];
    let mut tool_calls_count = 0usize;
    let mut tool_errors = 0usize;
    for _ in 0..max_iterations {
        let (content, calls) = chat_completion_with_tools(chat, messages.clone(), Some(tools.clone())).await?;
        if calls.is_empty() {
            return Ok((content, tool_calls_count, tool_errors));
        }
        let assistant_calls: Vec<Value> = calls
            .iter()
            .map(|c| {
                json!({
                    "id": c.get("id").cloned().unwrap_or_else(|| json!("")),
                    "type": "function",
                    "function": {
                        "name": c.get("name").cloned().unwrap_or_else(|| json!("")),
                        "arguments": c.get("arguments").cloned().unwrap_or_else(|| json!({})).to_string(),
                    }
                })
            })
            .collect();
        messages.push(json!({"role": "assistant", "content": content, "tool_calls": assistant_calls}));
        for call in calls {
            tool_calls_count += 1;
            let id = call.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let name = call.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            let args = call.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let result = match execute_tool(state, &name, &args).await {
                Ok(text) => text,
                Err(message) => {
                    if is_tool_error(&message) {
                        tool_errors += 1;
                    }
                    message
                }
            };
            if is_tool_error(&result) && tool_errors == 0 {
                tool_errors += 1;
            }
            if persist {
                persist_finding(pool, report_id, agent, ticker, &name, &result).await;
            }
            messages.push(json!({"role": "tool", "content": result, "tool_call_id": id}));
        }
    }
    Ok((
        "Reached max iterations without a final answer. Please try a more specific query.".into(),
        tool_calls_count,
        tool_errors,
    ))
}

fn extract_verdict(answer: &str) -> Option<String> {
    let upper = answer.to_uppercase();
    for token in ["BULLISH", "BEARISH", "NEUTRAL", "HOLD"] {
        if upper.contains(token) {
            return Some(token.to_lowercase());
        }
    }
    None
}

fn extract_confidence(answer: &str) -> Option<f64> {
    let lower = answer.to_lowercase();
    let idx = lower.find("confidence")?;
    let prefix = &lower[..idx];
    let bytes = prefix.as_bytes();
    let mut end = bytes.len();
    while end > 0 && !bytes[end - 1].is_ascii_digit() {
        end -= 1;
    }
    let mut start = end;
    while start > 0 && bytes[start - 1].is_ascii_digit() {
        start -= 1;
    }
    if start == end {
        return None;
    }
    let num: f64 = prefix[start..end].parse().ok()?;
    Some(num.clamp(0.0, 100.0) / 100.0)
}

async fn post_research(
    State(state): State<ResearchState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let rate_key = format!("agent-research:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 6, Duration::from_secs(300)) {
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error": "Too many requests - slow down"})),
        )
            .into_response();
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(RETRY_AFTER, value);
        }
        return resp;
    }
    let body: Map<String, Value> = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let query = body.get("query").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if query.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "query is required"}))).into_response();
    }
    if query.chars().count() > 500 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "query too long (max 500 chars)"})),
        )
            .into_response();
    }
    let (parsed_ticker, parsed_market) = parse_query(&query);
    let ticker = body
        .get("ticker")
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|s| !s.is_empty())
        .or(parsed_ticker);
    let market = body
        .get("market")
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|s| !s.is_empty())
        .or(parsed_market);
    let result = process_research(&state, &query, ticker.as_deref(), market.as_deref()).await;
    match result {
        Ok(payload) => Json(payload).into_response(),
        Err(message) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"success": false, "error": message})),
        )
            .into_response(),
    }
}

async fn process_research(
    state: &ResearchState,
    query: &str,
    ticker: Option<&str>,
    market: Option<&str>,
) -> Result<Value, String> {
    let pool = state.db.pool();
    let report_id = new_id("rr");
    let now = iso_from_ms(now_ms());
    sqlx::query(
        "INSERT INTO ResearchReport (id, query, ticker, market, status, createdAt, updatedAt) \
         VALUES (?1, ?2, ?3, ?4, 'running', ?5, ?5)",
    )
    .bind(&report_id)
    .bind(query)
    .bind(ticker)
    .bind(market)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    let chat = resolve_chat_config(&state.model_settings).await;
    let agent_names = ["news", "fundamentals", "technical", "risk", "world"];
    let futures = agent_names.iter().map(|name| {
        let state = state.clone();
        let chat = chat.clone();
        let report_id = report_id.clone();
        let query = query.to_string();
        let ticker = ticker.map(str::to_string);
        let market = market.map(str::to_string);
        let name = name.to_string();
        async move {
            let run_id = new_id("ar");
            let started_at = iso_from_ms(now_ms());
            let _ = sqlx::query(
                "INSERT INTO AgentRun (id, reportId, agent, status, toolCalls, toolErrors, startedAt) \
                 VALUES (?1, ?2, ?3, 'running', 0, 0, ?4)",
            )
            .bind(&run_id)
            .bind(&report_id)
            .bind(&name)
            .bind(&started_at)
            .execute(state.db.pool())
            .await;
            let prompt = agent_prompt(&name, ticker.as_deref(), market.as_deref(), &query);
            match run_tool_agent(&state, &chat, &report_id, &name, &prompt, &query, ticker.as_deref(), 6, true).await {
                Ok((output, calls, errors)) => {
                    let _ = sqlx::query(
                        "UPDATE AgentRun SET status = 'done', toolCalls = ?1, toolErrors = ?2, output = ?3, finishedAt = ?4 WHERE id = ?5",
                    )
                    .bind(calls as i64)
                    .bind(errors as i64)
                    .bind(&output)
                    .bind(iso_from_ms(now_ms()))
                    .bind(&run_id)
                    .execute(state.db.pool())
                    .await;
                    json!({"name": name, "status": "done", "toolCalls": calls, "toolErrors": errors, "output": output})
                }
                Err(err) => {
                    let output = format!("Agent failed: {err}");
                    let _ = sqlx::query(
                        "UPDATE AgentRun SET status = 'failed', toolCalls = 0, toolErrors = 0, output = ?1, finishedAt = ?2 WHERE id = ?3",
                    )
                    .bind(&output)
                    .bind(iso_from_ms(now_ms()))
                    .bind(&run_id)
                    .execute(state.db.pool())
                    .await;
                    json!({"name": name, "status": "failed", "toolCalls": 0, "toolErrors": 0, "output": output})
                }
            }
        }
    });
    let results = join_all(futures).await;
    let combined = results
        .iter()
        .map(|a| {
            format!(
                "### {} AGENT\n{}",
                a.get("name").and_then(Value::as_str).unwrap_or("unknown").to_uppercase(),
                a.get("output").and_then(Value::as_str).unwrap_or("")
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    let synth_prompt = orchestrator_prompt(ticker, market, query);
    let (answer, verdict, confidence) =
        match run_tool_agent(state, &chat, &report_id, "orchestrator", &synth_prompt, &combined, ticker, 4, false).await {
            Ok((answer, _, _)) => {
                let verdict = extract_verdict(&answer);
                let confidence = extract_confidence(&answer);
                (answer, verdict, confidence)
            }
            Err(err) => (format!("Synthesis failed: {err}"), None, None),
        };
    let _ = sqlx::query(
        "UPDATE ResearchReport SET status = 'done', summary = ?1, verdict = ?2, confidence = ?3, updatedAt = ?4 WHERE id = ?5",
    )
    .bind(&answer)
    .bind(&verdict)
    .bind(confidence)
    .bind(iso_from_ms(now_ms()))
    .bind(&report_id)
    .execute(pool)
    .await;
    let agents: Vec<Value> = results
        .iter()
        .map(|a| {
            json!({
                "name": a.get("name").cloned().unwrap_or(Value::Null),
                "status": a.get("status").cloned().unwrap_or(Value::Null),
                "toolCalls": a.get("toolCalls").cloned().unwrap_or(json!(0)),
                "toolErrors": a.get("toolErrors").cloned().unwrap_or(json!(0)),
            })
        })
        .collect();
    let mut out = Map::new();
    out.insert("success".into(), json!(true));
    out.insert("reportId".into(), json!(report_id));
    out.insert("answer".into(), json!(answer));
    if let Some(v) = verdict {
        out.insert("verdict".into(), json!(v));
    }
    if let Some(c) = confidence {
        out.insert("confidence".into(), json!(c));
    }
    out.insert("agents".into(), Value::Array(agents));
    Ok(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ticker_market_hints_and_ignores_stop_words() {
        let (ticker, market) = parse_query("Analyze AAPL earnings in the US market");
        assert_eq!(ticker.as_deref(), Some("AAPL"));
        assert_eq!(market, None);
        let (ticker, market) = parse_query("PSX outlook for LUCK in Pakistan");
        assert_eq!(ticker.as_deref(), Some("LUCK"));
        assert_eq!(market.as_deref(), Some("PK"));
        let (ticker, market) = parse_query("crypto outlook for BTC");
        assert_eq!(ticker.as_deref(), Some("BTC"));
        assert_eq!(market.as_deref(), Some("CRYPTO"));
        let (ticker, market) = parse_query("what is happening with AI ETFs");
        assert_eq!(ticker, None);
        assert_eq!(market, None);
        let (ticker, market) = parse_query("Hong Kong tech stocks");
        assert_eq!(ticker, None);
        assert_eq!(market.as_deref(), Some("CN"));
    }

    #[test]
    fn extracts_verdict_and_confidence_from_report() {
        let answer = "Verdict: bullish with 72% confidence. Not financial advice.";
        assert_eq!(extract_verdict(answer).as_deref(), Some("bullish"));
        assert_eq!(extract_confidence(answer), Some(0.72));
        assert_eq!(extract_verdict("no stance here"), None);
        assert_eq!(extract_confidence("no number"), None);
        assert_eq!(extract_confidence("0% confidence"), Some(0.0));
    }

    #[tokio::test]
    async fn route_validates_query_before_running_agents() {
        let path = std::env::temp_dir().join(format!(
            "be-agent-research-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            new_id("x")
        ));
        let db = be_db::JddsDb::open(&path, true).await.unwrap();
        let vault = be_secrets::SecretVault::new(std::sync::Arc::new(be_secrets::MemorySecretStore::new()));
        let service = ModelSettingsService::new(db.clone(), vault);
        let app = build_agent_research_router(db.clone(), service);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();
        let resp = client
            .post(format!("{base}/api/agent/research"))
            .header("origin", base.clone())
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["error"], "query is required");
        let long = "a".repeat(501);
        let resp = client
            .post(format!("{base}/api/agent/research"))
            .header("origin", base)
            .json(&json!({"query": long}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["error"], "query too long (max 500 chars)");
        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
