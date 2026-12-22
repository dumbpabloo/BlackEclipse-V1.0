//! Native Investor Eye AI analyst routes:
//! - `POST /api/investor-eye/explain` - explain one stored event.
//! - `POST /api/investor-eye/ask` - grounded Q&A over observed events.
//!
//! Mirrors `src/app/api/investor-eye/{explain,ask}/route.ts`,
//! `event-record.ts` and `ask-ai.ts`. The LLM loop is OpenAI-compatible via the
//! saved model settings; tools are read-only Investor Eye retrieval against
//! JDDS (`get_world_events`, `get_world_markets`). Missing provider config is
//! answered honestly with 503.

use std::collections::HashMap;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::{HeaderValue, RETRY_AFTER};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};

use crate::agent_api::{
    chat_completion_with_tools, chat_is_configured, resolve_chat_config, ResolvedChat,
};
use crate::guard;
use crate::investor_countries::COUNTRIES;
use crate::investor_events::{query_events, row_to_event};
use crate::investor_markets::build_market_observations;
use crate::journal_broker_preview::{check_rate, client_key};
use crate::journal_trades::{iso_from_ms, now_ms};
use crate::model_settings::ModelSettingsService;

const EVENT_COLS: &str = "id, dedupKey, title, summary, headline, description, actors, providerCodes, \
    placeName, geoMethod, eventType, category, severity, channels, commodities, sectors, securities, \
    countries, lon, lat, confidence, relevance, relevanceReasons, sourceCount, sources, \
    primarySource, publishedAt, firstSeen, lastUpdated, status";

const EXPLAIN_SYSTEM_PROMPT: &str = r#"You are the Investor Eye analyst. You explain ONE specific world event and
how it could transmit to markets, using the structured record supplied plus the tools available.

Rules, without exception:
- Use the tools to gather context (get_world_events for related/nearby events,
  get_country_intelligence for the affected country, get_world_markets for index observations,
  get_risk_state for decomposable risk, get_event_detail for entity links). Prefer calling a
  tool over asserting something.
- Separate OBSERVED facts from INFERRED exposure. Any link you infer must be labelled "potential"
  or "could affect" - never stated as causal.
- Quote the provenance the tools return (LIVE / CACHED / HISTORICAL / UNAVAILABLE).
- If the record or a tool has no data, say it is unavailable. NEVER invent an event, a number,
  a headline, or a source.
- Confidence is internal data quality, not the probability an event is true. Say so if you cite it.

Answer in this shape, concisely:
1. What happened - one or two sentences, only what the record supports.
2. Who is involved - from the actors, if present.
3. Why it could matter - the economic channels, each marked potential.
4. Market context - only observations the tools actually return, with provenance.
5. What is uncertain - explicitly name the gaps."#;

const ASK_AI_SYSTEM_PROMPT: &str = "You are the Investor Eye analyst answering a conflict / world-state question for an investor.\n\nYou receive OBSERVED event records built by the application, each with a reference like [E1], plus read-only tools (world events, country intelligence, markets, risk, relationships, portfolio exposure, web search).\n\nRules, without exception:\n- Ground claims about what happened in the supplied records or a tool result. Cite with the exact reference, e.g. [E3]. Never cite a reference that is not in the context.\n- Clearly separate OBSERVED (from the records/tools) from BACKGROUND (general knowledge) and INFERRED (potential transmission). Label inference with \"potential\" or \"could\".\n- Never invent an event, headline, number, source, date or actor.\n- If the records/tools do not support an answer, say what is missing. An absence of observation is not an all-clear.\n- No forecasts, price targets, trade recommendations or advice. Say \"not a forecast / not advice\" only where relevant.\n- Be concise and investor-useful: what is happening, who is involved, which channels could transmit it, what the book exposure is, and what is uncertain.\n- Work efficiently: use at most 4 tool calls, then answer. If the records are thin, say so and answer from what you have; do not keep searching for a perfect source.\n\nAnswer in this shape:\n1. Bottom line - 1-2 sentences.\n2. Observed - bullets with [E#] citations.\n3. Why it could matter - potential channels, explicitly marked.\n4. What is uncertain - named gaps.\n5. Sources - the citations used.";

#[derive(Clone)]
struct InvestorAiState {
    db: JddsDb,
    model_settings: ModelSettingsService,
}

pub fn build_investor_ai_router(db: JddsDb, model_settings: ModelSettingsService) -> Router {
    Router::new()
        .route("/api/investor-eye/explain", post(explain_route))
        .route("/api/investor-eye/ask", post(ask_route))
        .with_state(InvestorAiState { db, model_settings })
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn err_json(status: StatusCode, body: Value) -> Response {
    (status, Json(body)).into_response()
}

fn geo_method_label(method: &str) -> &str {
    match method {
        "provider" => "exact coordinates from source",
        "place" => "resolved from a named place",
        "capital" => "country capital (policy event)",
        "centroid" => "country centre only",
        _ => "unknown",
    }
}

fn str_array(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn format_event_record(event: &Value) -> String {
    let headline = event.get("headline").and_then(Value::as_str);
    let title = event.get("title").and_then(Value::as_str).unwrap_or("");
    let mut lines: Vec<String> = vec![
        format!("Title: {}", headline.unwrap_or(title)),
        format!(
            "Type: {} | Severity: {}",
            event.get("eventType").and_then(Value::as_str).unwrap_or(""),
            event.get("severity").and_then(Value::as_str).unwrap_or("")
        ),
        format!(
            "First detected: {}",
            event.get("publishedAt").and_then(Value::as_str).unwrap_or("")
        ),
    ];
    if let Some(place) = event.get("placeName").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        lines.push(format!("Location: {place}"));
    }
    if let Some(method) = event.get("geoMethod").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        lines.push(format!("Location precision: {}", geo_method_label(method)));
    }
    if let (Some(lat), Some(lon)) = (
        event.get("lat").and_then(Value::as_f64),
        event.get("lon").and_then(Value::as_f64),
    ) {
        lines.push(format!("Coordinates: {:.3}, {:.3}", lat, lon));
    }
    let countries = str_array(event, "countries");
    if !countries.is_empty() {
        lines.push(format!("Countries (ISO2): {}", countries.join(", ")));
    }
    if let Some(actors) = event.get("actors").and_then(Value::as_array) {
        if !actors.is_empty() {
            let parts: Vec<String> = actors
                .iter()
                .filter_map(|a| {
                    let obj = a.as_object()?;
                    let name = obj.get("name")?.as_str()?;
                    let type_code = obj.get("typeCode").and_then(Value::as_str).unwrap_or("");
                    let type_label = if type_code.is_empty() { String::new() } else { format!(" [{}]", type_code.to_uppercase()) };
                    let cc = obj.get("countryCode").and_then(Value::as_str).map(|c| format!(" ({c})")).unwrap_or_default();
                    Some(format!("{name}{type_label}{cc}"))
                })
                .collect();
            if !parts.is_empty() {
                lines.push(format!("Actors: {}", parts.join("; ")));
            }
        }
    }
    if let Some(codes) = event.get("providerCodes").and_then(Value::as_object) {
        if let Some(root) = codes.get("cameoRoot").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            lines.push(format!("CAMEO root: {root}"));
        }
        if let Some(g) = codes.get("goldstein").and_then(Value::as_f64) {
            lines.push(format!("Goldstein: {}", crate::investor_ai::js_num(g)));
        }
    }
    let channels = str_array(event, "channels");
    if !channels.is_empty() {
        lines.push(format!("Economic channels (derived from text): {}", channels.join(", ")));
    }
    let commodities = str_array(event, "commodities");
    if !commodities.is_empty() {
        lines.push(format!("Commodities (derived): {}", commodities.join(", ")));
    }
    let sectors = str_array(event, "sectors");
    if !sectors.is_empty() {
        lines.push(format!("Sectors (derived): {}", sectors.join(", ")));
    }
    if let Some(rel) = event.get("relevance").and_then(Value::as_f64) {
        lines.push(format!("Investor relevance: {}%", (rel * 100.0).round() as i64));
    }
    let reasons = str_array(event, "relevanceReasons");
    if !reasons.is_empty() {
        lines.push(format!("Relevance reasons: {}", reasons.join(", ")));
    }
    lines.push(format!(
        "Confidence (data quality, NOT certainty): {}",
        event.get("confidence").and_then(Value::as_f64).unwrap_or(0.5)
    ));
    let source_names: Vec<String> = event
        .get("sources")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|s| s.get("name").and_then(Value::as_str).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    lines.push(format!(
        "Sources: {}",
        if source_names.is_empty() { "none captured".to_string() } else { source_names.join(", ") }
    ));
    if let Some(desc) = event.get("description").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        lines.push(format!("Description: {desc}"));
    }
    lines.join("\n")
}

fn js_num(v: f64) -> String {
    if v == 0.0 {
        "0".to_string()
    } else if v.fract() == 0.0 && v.abs() < 1e21 {
        format!("{v:.0}")
    } else {
        format!("{v}")
    }
}

async fn lookup_event(pool: &sqlx::SqlitePool, id: &str) -> Result<Option<Value>, sqlx::Error> {
    let sql = format!("SELECT {EVENT_COLS} FROM GeopoliticalEvent WHERE id = ?1 OR dedupKey = ?1 LIMIT 1");
    let row = sqlx::query(&sql).bind(id).fetch_optional(pool).await?;
    Ok(row.as_ref().map(row_to_event))
}

async fn recent_events(pool: &sqlx::SqlitePool, since_iso: &str) -> Result<Vec<Value>, sqlx::Error> {
    let sql = format!(
        "SELECT {EVENT_COLS} FROM GeopoliticalEvent WHERE julianday(publishedAt) >= julianday(?1) ORDER BY publishedAt DESC LIMIT 400"
    );
    let rows = sqlx::query(&sql).bind(since_iso).fetch_all(pool).await?;
    Ok(rows.iter().map(row_to_event).collect())
}

fn tool_schemas() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "get_world_events",
                "description": "Read normalized world-state events from JDDS. Filter by window, country, type, severity and limit.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "hours": {"type": "number", "description": "Look-back window in hours (default 168, max 720)"},
                        "country": {"type": "string", "description": "ISO2 code or country name"},
                        "type": {"type": "string", "description": "Event type, e.g. conflict, shipping, energy"},
                        "severity": {"type": "string", "description": "low, medium, high or critical"},
                        "limit": {"type": "number", "description": "Max events (default 20, max 60)"}
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "get_world_markets",
                "description": "Read current market index observations with provenance (LIVE/CACHED/UNAVAILABLE).",
                "parameters": {"type": "object", "properties": {}}
            }
        }
    ])
}

fn resolve_country_code(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.len() == 2 && trimmed.chars().all(|c| c.is_ascii_alphabetic()) {
        return Some(trimmed.to_uppercase());
    }
    let lower = trimmed.to_lowercase();
    for def in COUNTRIES {
        if def.name.to_lowercase() == lower
            || def.iso2.to_lowercase() == lower
            || def.iso3.to_lowercase() == lower
            || def.aliases.iter().any(|a| *a == lower)
        {
            return Some(def.iso2.to_string());
        }
    }
    None
}

async fn execute_tool(state: &InvestorAiState, name: &str, args: &Value) -> Result<String, String> {
    let pool = state.db.pool();
    match name {
        "get_world_events" => {
            let obj = args.as_object();
            let get_f = |k: &str| obj.and_then(|o| o.get(k)).and_then(Value::as_f64);
            let get_s = |k: &str| obj.and_then(|o| o.get(k)).and_then(Value::as_str).unwrap_or("").trim().to_string();
            let hours = get_f("hours").filter(|h| h.is_finite() && *h > 0.0).unwrap_or(168.0).clamp(1.0, 720.0);
            let limit = get_f("limit").filter(|l| l.is_finite() && *l > 0.0).unwrap_or(20.0).min(60.0) as i64;
            let raw_country = get_s("country");
            let iso2 = if raw_country.is_empty() { String::new() } else { resolve_country_code(&raw_country).unwrap_or_else(|| raw_country.to_uppercase()) };
            let event_type = get_s("type");
            let severity = get_s("severity");
            let events = query_events(pool, hours, &event_type, &severity, &iso2, limit)
                .await
                .map_err(|e| format!("Tool error: {e}"))?;
            if events.is_empty() {
                let filters: Vec<String> = [
                    if iso2.is_empty() { None } else { Some(format!("country={iso2}")) },
                    if event_type.is_empty() { None } else { Some(format!("type={event_type}")) },
                    if severity.is_empty() { None } else { Some(format!("severity={severity}")) },
                ].into_iter().flatten().collect();
                let suffix = if filters.is_empty() { String::new() } else { format!(" matching {}", filters.join(", ")) };
                return Ok(format!(
                    "No Investor Eye events in the last {hours:.0}h{suffix}. This is an observed empty result from stored events, not a data outage."
                ));
            }
            let lines: Vec<String> = events
                .iter()
                .map(|e| {
                    let countries = str_array(e, "countries").join(", ");
                    let channels = str_array(e, "channels").join(", ");
                    let commodities = str_array(e, "commodities").join(", ");
                    let sectors = str_array(e, "sectors").join(", ");
                    format!(
                        "- [{}] ({}/{}) {}{}{}{}{} | confidence: {:.2} | sources: {} | primary: {}",
                        e.get("publishedAt").and_then(Value::as_str).unwrap_or(""),
                        e.get("eventType").and_then(Value::as_str).unwrap_or(""),
                        e.get("severity").and_then(Value::as_str).unwrap_or(""),
                        e.get("title").and_then(Value::as_str).unwrap_or(""),
                        if countries.is_empty() { String::new() } else { format!(" | countries: {countries}") },
                        if channels.is_empty() { String::new() } else { format!(" | channels: {channels}") },
                        if commodities.is_empty() { String::new() } else { format!(" | commodities: {commodities}") },
                        if sectors.is_empty() { String::new() } else { format!(" | sectors: {sectors}") },
                        e.get("confidence").and_then(Value::as_f64).unwrap_or(0.5),
                        e.get("sourceCount").and_then(Value::as_i64).unwrap_or(1),
                        e.get("primarySource").and_then(Value::as_str).unwrap_or("")
                    )
                })
                .collect();
            Ok(format!(
                "Investor Eye events - last {hours:.0}h{}: {} event(s).\nProvenance: LIVE (normalized + deduplicated; confidence is data quality, NOT certainty).\n\n{}",
                if iso2.is_empty() { String::new() } else { format!(" in {iso2}") },
                events.len(),
                lines.join("\n")
            ))
        }
        "get_world_markets" => {
            let (markets, provenance) = build_market_observations(&state.db)
                .await
                .map_err(|e| format!("Tool error: {e}"))?;
            if markets.is_empty() {
                return Ok(format!(
                    "No market observations available (provenance: {provenance}). The market layer reuses the JDDS index path; an empty result means no cached or live quotes."
                ));
            }
            let lines: Vec<String> = markets
                .iter()
                .map(|m| {
                    format!(
                        "- {} ({}): {:.2} {} {} [{:.2}%] [{}]",
                        m.get("name").and_then(Value::as_str).unwrap_or(""),
                        m.get("symbol").and_then(Value::as_str).unwrap_or(""),
                        m.get("price").and_then(Value::as_f64).unwrap_or(0.0),
                        m.get("currency").and_then(Value::as_str).unwrap_or(""),
                        if m.get("changePct").and_then(Value::as_f64).unwrap_or(0.0) >= 0.0 { "+" } else { "" },
                        m.get("changePct").and_then(Value::as_f64).unwrap_or(0.0),
                        m.get("provenance").and_then(Value::as_str).unwrap_or("UNAVAILABLE")
                    )
                })
                .collect();
            Ok(format!("Market observations (provenance: {provenance}):\n{}", lines.join("\n")))
        }
        other => Err(format!("Unknown tool \"{other}\"")),
    }
}

struct AgentRunResult {
    answer: String,
    tool_calls: usize,
    tool_errors: usize,
}

async fn run_agent(
    state: &InvestorAiState,
    chat: &ResolvedChat,
    system: &str,
    user: &str,
    max_iterations: usize,
) -> Result<AgentRunResult, String> {
    let mut messages: Vec<Value> = vec![
        json!({"role": "system", "content": system}),
        json!({"role": "user", "content": user}),
    ];
    let tools = tool_schemas();
    let mut tool_calls_count = 0usize;
    let mut tool_errors = 0usize;
    for _ in 0..max_iterations {
        let (content, calls) = chat_completion_with_tools(chat, messages.clone(), Some(tools.clone())).await?;
        if calls.is_empty() {
            return Ok(AgentRunResult {
                answer: content,
                tool_calls: tool_calls_count,
                tool_errors,
            });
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
        messages.push(json!({
            "role": "assistant",
            "content": content,
            "tool_calls": assistant_calls,
        }));
        for call in calls {
            tool_calls_count += 1;
            let id = call.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let name = call.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            let args = call.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let result = match execute_tool(state, &name, &args).await {
                Ok(text) => text,
                Err(message) => {
                    tool_errors += 1;
                    if message.starts_with("Unknown tool") {
                        message
                    } else {
                        format!("Tool error: {message}")
                    }
                }
            };
            messages.push(json!({
                "role": "tool",
                "content": result,
                "tool_call_id": id,
            }));
        }
    }
    Ok(AgentRunResult {
        answer: "Reached max iterations without a final answer. Please try a more specific query.".into(),
        tool_calls: tool_calls_count,
        tool_errors,
    })
}

/* ------------------------------------------------------------ explain route */

async fn explain_route(
    State(state): State<InvestorAiState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let rate_key = format!("investor-eye-explain:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 12, Duration::from_secs(300)) {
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
    let body = parse_body(&body);
    let id = body.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    if id.is_empty() {
        return err_json(StatusCode::BAD_REQUEST, json!({"error": "id is required"}));
    }
    let chat = resolve_chat_config(&state.model_settings).await;
    if !chat_is_configured(&chat) {
        return err_json(
            StatusCode::SERVICE_UNAVAILABLE,
            json!({
                "error": "no LLM provider configured",
                "hint": "Configure a provider in Settings → AI Agent.",
            }),
        );
    }
    let event = match lookup_event(state.db.pool(), &id).await {
        Ok(Some(event)) => event,
        Ok(None) => return err_json(StatusCode::NOT_FOUND, json!({"error": "Event not found."})),
        Err(err) => return err_json(StatusCode::INTERNAL_SERVER_ERROR, json!({"error": err.to_string()})),
    };
    let prompt = format!(
        "Explain this event and its potential market relevance.\n\nEVENT RECORD\n{}",
        format_event_record(&event)
    );
    match run_agent(&state, &chat, EXPLAIN_SYSTEM_PROMPT, &prompt, 5).await {
        Ok(result) => {
            let event_id = event
                .get("id")
                .and_then(Value::as_str)
                .or_else(|| event.get("dedupKey").and_then(Value::as_str))
                .unwrap_or("");
            Json(json!({
                "success": true,
                "answer": result.answer,
                "toolCalls": result.tool_calls,
                "eventId": event_id,
            }))
            .into_response()
        }
        Err(message) => err_json(StatusCode::INTERNAL_SERVER_ERROR, json!({"error": message})),
    }
}

/* ------------------------------------------------------------ ask route */

fn severity_rank(severity: &str) -> i64 {
    match severity {
        "critical" => 4,
        "high" => 3,
        "medium" => 2,
        "low" => 1,
        _ => 0,
    }
}

fn ask_context_events(events: &[Value], iso2: Option<&str>, limit: usize) -> Vec<Value> {
    let mut scoped: Vec<Value> = events
        .iter()
        .filter(|e| match iso2 {
            None => true,
            Some(code) => str_array(e, "countries").iter().any(|c| c == code),
        })
        .cloned()
        .collect();
    scoped.sort_by(|a, b| {
        let sev_b = severity_rank(b.get("severity").and_then(Value::as_str).unwrap_or(""));
        let sev_a = severity_rank(a.get("severity").and_then(Value::as_str).unwrap_or(""));
        sev_b.cmp(&sev_a)
            .then_with(|| {
                let sb = b.get("sourceCount").and_then(Value::as_i64).unwrap_or(0);
                let sa = a.get("sourceCount").and_then(Value::as_i64).unwrap_or(0);
                sb.cmp(&sa)
            })
            .then_with(|| {
                let tb = b.get("publishedAt").and_then(Value::as_str).and_then(crate::journal_trades::parse_ms).unwrap_or(0);
                let ta = a.get("publishedAt").and_then(Value::as_str).and_then(crate::journal_trades::parse_ms).unwrap_or(0);
                tb.cmp(&ta)
            })
    });
    scoped.truncate(limit.max(1));
    scoped
}

fn build_ask_context(events: &[Value]) -> Vec<Value> {
    events
        .iter()
        .enumerate()
        .map(|(i, e)| {
            let title = e
                .get("headline")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| e.get("title").and_then(Value::as_str))
                .unwrap_or("");
            let id = e
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| e.get("dedupKey").and_then(Value::as_str))
                .unwrap_or("");
            let sources: Vec<Value> = e
                .get("sources")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .take(3)
                        .map(|s| {
                            let mut obj = Map::new();
                            obj.insert("name".into(), s.get("name").cloned().unwrap_or(json!("")));
                            if let Some(url) = s.get("url").and_then(Value::as_str).filter(|u| !u.is_empty()) {
                                obj.insert("url".into(), json!(url));
                            }
                            Value::Object(obj)
                        })
                        .collect()
                })
                .unwrap_or_default();
            json!({
                "ref": format!("E{}", i + 1),
                "id": id,
                "title": title,
                "severity": e.get("severity").and_then(Value::as_str).unwrap_or(""),
                "eventType": e.get("eventType").and_then(Value::as_str).unwrap_or(""),
                "countries": str_array(e, "countries"),
                "publishedAt": e.get("publishedAt").and_then(Value::as_str).unwrap_or(""),
                "sourceCount": e.get("sourceCount").and_then(Value::as_i64).unwrap_or(0),
                "sources": sources,
            })
        })
        .collect()
}

fn build_ask_prompt(question: &str, window_hours: f64, iso2: Option<&str>, weights: &[Value], events: &[Value]) -> String {
    let window_label = if window_hours >= 24.0 {
        format!("the last {} day(s)", (window_hours / 24.0).round() as i64)
    } else {
        format!("the last {window_hours:.0} hours")
    };
    let weight_text = weights
        .iter()
        .take(8)
        .filter_map(|w| {
            let iso = w.get("iso2")?.as_str()?;
            let name = w.get("name")?.as_str()?;
            let weight = w.get("weight")?.as_f64()?;
            Some(format!("{name} ({iso}) {:.1}%", weight * 100.0))
        })
        .collect::<Vec<_>>()
        .join(", ");
    let lines: Vec<String> = events
        .iter()
        .map(|e| {
            let countries = str_array(e, "countries").join(",");
            let sources = e
                .get("sources")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(|s| s.get("name").and_then(Value::as_str)).collect::<Vec<_>>().join(", "))
                .unwrap_or_default();
            format!(
                "[{}] {} | {} | {} | {} | {} | sources: {}",
                e.get("ref").and_then(Value::as_str).unwrap_or(""),
                e.get("publishedAt").and_then(Value::as_str).unwrap_or("").chars().take(10).collect::<String>(),
                e.get("severity").and_then(Value::as_str).unwrap_or("").to_uppercase(),
                e.get("eventType").and_then(Value::as_str).unwrap_or(""),
                if countries.is_empty() { "—".to_string() } else { countries },
                e.get("title").and_then(Value::as_str).unwrap_or(""),
                if sources.is_empty() { "—".to_string() } else { sources },
            )
        })
        .collect();
    [
        format!("QUESTION: {question}"),
        format!("SCOPE: {window_label}{}.", iso2.map(|c| format!(", country {c}")).unwrap_or_default()),
        if weight_text.is_empty() { "BOOK WEIGHTS: none loaded.".to_string() } else { format!("BOOK WEIGHTS (user-supplied): {weight_text}.") },
        String::new(),
        "OBSERVED EVENT RECORDS (the only events you may cite):".to_string(),
        if lines.is_empty() { "(none in scope)".to_string() } else { lines.join("\n") },
        String::new(),
        "Answer the question using only these records and the tools. Use [E#] citations.".to_string(),
    ]
    .join("\n")
}

fn cited_refs(answer: &str) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    let chars: Vec<char> = answer.chars().collect();
    let mut i = 0usize;
    while i + 3 < chars.len() {
        if chars[i] == '[' && chars[i + 1] == 'E' {
            let mut j = i + 2;
            while j < chars.len() && chars[j].is_ascii_digit() {
                j += 1;
            }
            if j > i + 2 && j < chars.len() && chars[j] == ']' {
                let num: String = chars[i + 2..j].iter().collect();
                let ref_ = format!("E{num}");
                if !seen.contains(&ref_) {
                    seen.push(ref_);
                }
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    seen
}

fn citations_for(answer: &str, context_events: &[Value]) -> Vec<Value> {
    let by_ref: HashMap<String, &Value> = context_events
        .iter()
        .filter_map(|e| e.get("ref").and_then(Value::as_str).map(|r| (r.to_string(), e)))
        .collect();
    cited_refs(answer)
        .into_iter()
        .filter_map(|r| by_ref.get(&r).copied())
        .map(|e| {
            let first_source = e.get("sources").and_then(Value::as_array).and_then(|a| a.first());
            let source_name = first_source
                .and_then(|s| s.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("Investor Eye feed");
            let mut obj = Map::new();
            obj.insert("id".into(), e.get("id").cloned().unwrap_or(Value::Null));
            obj.insert("title".into(), e.get("title").cloned().unwrap_or(Value::Null));
            obj.insert("source".into(), json!(source_name));
            if let Some(url) = first_source.and_then(|s| s.get("url")).and_then(Value::as_str) {
                obj.insert("url".into(), json!(url));
            }
            Value::Object(obj)
        })
        .collect()
}

async fn ask_route(
    State(state): State<InvestorAiState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let rate_key = format!("investor-eye-ask:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 12, Duration::from_secs(300)) {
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
    let body = parse_body(&body);
    let question_raw = body.get("question").and_then(Value::as_str).unwrap_or("").trim();
    let question: String = question_raw.chars().take(800).collect();
    if question.is_empty() {
        return err_json(StatusCode::BAD_REQUEST, json!({"error": "question is required"}));
    }
    let window_raw = body
        .get("windowHours")
        .and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok())))
        .filter(|v| v.is_finite() && *v != 0.0)
        .unwrap_or(24.0);
    let window_hours = window_raw.clamp(1.0, 24.0 * 30.0);
    let iso2 = body
        .get("iso2")
        .and_then(Value::as_str)
        .filter(|s| s.len() == 2 && s.chars().all(|c| c.is_ascii_alphabetic()))
        .map(|s| s.to_uppercase());
    let weights: Vec<Value> = body
        .get("portfolioWeights")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|w| {
                    let obj = w.as_object()?;
                    let iso = obj.get("iso2")?.as_str()?;
                    let weight = match obj.get("weight")? {
                        Value::Number(n) => n.as_f64()?,
                        Value::String(s) => s.parse::<f64>().ok()?,
                        _ => return None,
                    };
                    let name = obj
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .unwrap_or_else(|| iso.to_string());
                    Some(json!({
                        "iso2": iso.to_uppercase().chars().take(2).collect::<String>(),
                        "name": name.chars().take(60).collect::<String>(),
                        "weight": weight.clamp(0.0, 1.0),
                    }))
                })
                .take(12)
                .collect()
        })
        .unwrap_or_default();
    let chat = resolve_chat_config(&state.model_settings).await;
    if !chat_is_configured(&chat) {
        return err_json(
            StatusCode::SERVICE_UNAVAILABLE,
            json!({
                "error": "no LLM provider configured",
                "hint": "Configure a provider in Settings → AI / LLM.",
            }),
        );
    }
    let since = iso_from_ms(now_ms() - (window_hours * 3_600_000.0) as i64);
    let rows = match recent_events(state.db.pool(), &since).await {
        Ok(rows) => rows,
        Err(err) => return err_json(StatusCode::INTERNAL_SERVER_ERROR, json!({"error": err.to_string()})),
    };
    let selected = ask_context_events(&rows, iso2.as_deref(), 30);
    let context_events = build_ask_context(&selected);
    let prompt = build_ask_prompt(&question, window_hours, iso2.as_deref(), &weights, &context_events);
    match run_agent(&state, &chat, ASK_AI_SYSTEM_PROMPT, &prompt, 8).await {
        Ok(result) => {
            let citations = citations_for(&result.answer, &context_events);
            Json(json!({
                "success": true,
                "mode": "ai",
                "answer": result.answer,
                "citations": citations,
                "toolCalls": result.tool_calls,
                "toolErrors": result.tool_errors,
                "observedEvents": context_events.len(),
                "generatedAt": iso_from_ms(now_ms()),
                "disclaimer": "AI-generated from the supplied records and read-only tools. Not verified, not a forecast, not advice.",
            }))
            .into_response()
        }
        Err(message) => err_json(StatusCode::INTERNAL_SERVER_ERROR, json!({"error": message})),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_record_omits_absent_fields_and_marks_derived() {
        let event = json!({
            "title": "Tanker struck",
            "eventType": "shipping",
            "severity": "high",
            "publishedAt": "2026-12-21T10:00:00.000Z",
            "placeName": "Red Sea",
            "geoMethod": "provider",
            "lat": 20.1234,
            "lon": 38.5678,
            "countries": ["YE", "SA"],
            "actors": [{"name": "Houthi", "typeCode": "reb", "countryCode": "YE"}],
            "channels": ["Shipping & Logistics"],
            "commodities": ["Crude Oil"],
            "confidence": 0.8,
            "sources": [{"name": "GDELT"}],
        });
        let text = format_event_record(&event);
        assert!(text.contains("Title: Tanker struck"));
        assert!(text.contains("Location: Red Sea"));
        assert!(text.contains("Location precision: exact coordinates from source"));
        assert!(text.contains("Coordinates: 20.123, 38.568"));
        assert!(text.contains("Countries (ISO2): YE, SA"));
        assert!(text.contains("Actors: Houthi [REB] (YE)"));
        assert!(text.contains("Economic channels (derived from text): Shipping & Logistics"));
        assert!(text.contains("Confidence (data quality, NOT certainty): 0.8"));
        assert!(text.contains("Sources: GDELT"));
        assert!(!text.contains("Description:"));
    }

    #[test]
    fn ask_context_selection_and_citations_resolve_only_real_refs() {
        let events = vec![
            json!({"id": "a", "dedupKey": "a", "title": "Low", "severity": "low", "sourceCount": 3, "publishedAt": "2026-12-21T10:00:00Z", "countries": ["US"], "sources": [{"name": "GDELT"}]}),
            json!({"id": "b", "dedupKey": "b", "title": "High", "severity": "high", "sourceCount": 1, "publishedAt": "2026-12-21T09:00:00Z", "countries": ["IR"], "sources": [{"name": "GDELT", "url": "https://example.com/a"}]}),
        ];
        let selected = ask_context_events(&events, None, 30);
        assert_eq!(selected[0]["id"], "b");
        let context = build_ask_context(&selected);
        assert_eq!(context[0]["ref"], "E1");
        assert_eq!(context[0]["title"], "High");
        let citations = citations_for("Observed [E1], invented [E99], again [E1].", &context);
        assert_eq!(citations.len(), 1);
        assert_eq!(citations[0]["id"], "b");
        assert_eq!(citations[0]["source"], "GDELT");
        assert_eq!(citations[0]["url"], "https://example.com/a");
        let scoped = ask_context_events(&events, Some("US"), 30);
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0]["id"], "a");
    }

    #[test]
    fn ask_prompt_includes_scope_weights_and_refs() {
        let context = build_ask_context(&[json!({
            "id": "b", "dedupKey": "b", "title": "High", "severity": "high",
            "publishedAt": "2026-12-21T09:00:00Z", "countries": ["IR"],
            "sources": [{"name": "GDELT"}]
        })]);
        let prompt = build_ask_prompt(
            "What happened?",
            48.0,
            Some("IR"),
            &[json!({"iso2": "IR", "name": "Iran", "weight": 0.25})],
            &context,
        );
        assert!(prompt.contains("QUESTION: What happened?"));
        assert!(prompt.contains("SCOPE: the last 2 day(s), country IR."));
        assert!(prompt.contains("BOOK WEIGHTS (user-supplied): Iran (IR) 25.0%."));
        assert!(prompt.contains("[E1] 2026-12-21 | HIGH |  | IR | High | sources: GDELT"));
    }
}
