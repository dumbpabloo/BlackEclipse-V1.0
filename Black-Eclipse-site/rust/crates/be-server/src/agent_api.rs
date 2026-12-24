//! Native legacy agent routes:
//! - `POST /api/agent/chat` — OpenAI-compatible chat completion via saved settings.
//! - `POST /api/agent/strategy-draft` — JSON strategy spec drafting with repair.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Map, Value};

use crate::guard;
use crate::model_settings::{is_local_url, ModelSettingsService};

const STRATEGY_DRAFT_SYSTEM_PROMPT: &str = r#"You are the Eclipse strategy author. Convert one trading thesis into ONE valid Eclipse quant strategy spec.

Return ONLY a JSON object. No markdown, no prose, no explanation.

The spec must use this exact shape:
{
  "strategy": { "id": "lower_snake_id", "name": "Human name", "version": "1.0.0", "description": "one sentence" },
  "universe": { "symbols": ["BTC-USD"], "asset_classes": ["crypto"] },
  "timeframes": { "primary": "1d", "confirmation": [] },
  "indicators": [
    { "id": "ema_fast", "type": "ema", "params": { "period": 12 } },
    { "id": "ema_slow", "type": "ema", "params": { "period": 50 } },
    { "id": "atr", "type": "atr", "params": { "period": 14 } }
  ],
  "rules": {
    "entry": { "long": { "type": "group", "combine": "all", "conditions": [
      { "type": "condition", "left": { "ref": "ema_fast" }, "op": "cross_above", "right": { "ref": "ema_slow" } }
    ] } },
    "exit": {
      "long": { "type": "group", "combine": "all", "conditions": [
        { "type": "condition", "left": { "ref": "ema_fast" }, "op": "cross_below", "right": { "ref": "ema_slow" } }
      ] },
      "stop_loss": { "type": "atr", "value": 2.0 },
      "take_profit": { "type": "risk_reward", "value": 2.0 },
      "trailing_stop": { "type": "atr", "value": 3.0 }
    }
  },
  "position_sizing": { "type": "percent_equity", "value": 50 },
  "risk": { "max_position_pct": 100, "max_open_positions": 1, "allow_long": true, "allow_short": false },
  "execution": {
    "commission": { "type": "percentage", "value": 0.1 },
    "slippage": { "type": "percentage", "value": 0.05 },
    "spread": { "type": "bps", "value": 5 },
    "fill_at": "next_open"
  },
  "metadata": {}
}

Hard rules:
- Output valid JSON that a strict parser accepts.
- ids in indicators must be referenced by rules via {"ref":"<id>"}; price fields are refs: open, high, low, close, volume, hl2, hlc3, ohlc4.
- Operators are only: >, >=, <, <=, ==, !=, cross_above, cross_below.
- Operands are exactly one of: {"ref":"..."}, {"value": 0}, {"expr": {"op":"+|-|*|/|min|max", "left": operand, "right": operand}}.
- Indicators are registered types: sma, ema, wma, rma, rsi, atr, stddev, roc, highest, lowest, bollinger, macd, vwap, stochastic, adx, donchian, keltner, obv, mfi, williams_r, cci.
- position_sizing.type is one of: fixed_quantity, fixed_dollar, percent_equity, percent_risk, atr, volatility, kelly, fractional_kelly, risk_parity, equal_weight. percent_equity uses 0-100 (50 means 50% equity).
- risk may include max_position_pct, max_gross_exposure, max_leverage, max_open_positions, max_daily_loss_pct, max_risk_per_trade_pct, allow_long, allow_short. Keep leverage at or below 1 unless the user explicitly asks otherwise.
- execution.commission.type is none|fixed|percentage|per_share|per_contract|tiered; slippage.type is none|fixed|percentage|volatility|volume|randomized; spread.type is none|fixed|percentage|bps|historical; fill_at is next_open or close. Use next_open unless asked otherwise.
- Every long entry needs a stop_loss unless the sizing is fixed_quantity with a documented reason.
- Never invent market data, never claim performance, never add fields outside this schema, never use future information.
- Build the simplest strategy that expresses the thesis. If the user is vague, choose conservative defaults and state the assumption in strategy.description.
- Use the user's symbol and timeframe when given. Crypto symbols use BTC-USD, ETH-USD."#;

#[derive(Clone)]
struct AgentApiState {
    model_settings: ModelSettingsService,
}

pub fn build_agent_api_router(model_settings: ModelSettingsService) -> Router {
    Router::new()
        .route("/api/agent/chat", post(agent_chat))
        .route("/api/agent/strategy-draft", post(strategy_draft))
        .with_state(AgentApiState { model_settings })
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn error_json(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

#[derive(Clone)]
pub(crate) struct ResolvedChat {
    provider: String,
    base_url: String,
    api_key: String,
    model: String,
    privacy_mode: String,
}

async fn resolve_chat(state: &AgentApiState) -> ResolvedChat {
    let cfg = state.model_settings.resolve(None, false, None).await;
    let get = |key: &str| {
        cfg.get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    ResolvedChat {
        provider: get("provider"),
        base_url: get("baseUrl"),
        api_key: get("apiKey"),
        model: get("model"),
        privacy_mode: get("privacyMode"),
    }
}

fn is_configured(chat: &ResolvedChat) -> bool {
    if chat.provider == "mock" {
        return false;
    }
    !chat.api_key.is_empty() || is_local_url(&chat.base_url)
}

async fn chat_completion(chat: &ResolvedChat, messages: Vec<Value>) -> Result<String, String> {
    if chat.provider == "mock" {
        return Err("no LLM provider configured".into());
    }
    if chat.privacy_mode == "local-models" && !is_local_url(&chat.base_url) {
        return Err("This provider is blocked by the current privacy mode (local models only).".into());
    }
    let base_url = chat.base_url.trim_end_matches('/');
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client
        .post(format!("{base_url}/chat/completions"))
        .header("Content-Type", "application/json")
        .header("Authorization", format!("Bearer {}", chat.api_key))
        .json(&json!({"model": chat.model, "messages": messages}));
    if chat.provider.starts_with("opencode") {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        req = req.header("x-opencode-session", format!("be-{nanos:x}"));
    }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        let tail: String = text.chars().take(300).collect();
        return Err(format!("LLM request failed ({status}): {tail}"));
    }
    let data: Value = resp.json().await.map_err(|e| e.to_string())?;
    let content = data
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok(content)
}

pub(crate) async fn resolve_chat_config(model_settings: &ModelSettingsService) -> ResolvedChat {
    let state = AgentApiState {
        model_settings: model_settings.clone(),
    };
    resolve_chat(&state).await
}

pub(crate) fn chat_is_configured(chat: &ResolvedChat) -> bool {
    is_configured(chat)
}

/// OpenAI-compatible chat completion returning `(content, normalized_tool_calls)`.
pub(crate) async fn chat_completion_with_tools(
    chat: &ResolvedChat,
    messages: Vec<Value>,
    tools: Option<Value>,
) -> Result<(String, Vec<Value>), String> {
    if chat.provider == "mock" {
        return Err("no LLM provider configured".into());
    }
    if chat.privacy_mode == "local-models" && !is_local_url(&chat.base_url) {
        return Err("This provider is blocked by the current privacy mode (local models only).".into());
    }
    let base_url = chat.base_url.trim_end_matches('/');
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let mut body = json!({"model": chat.model, "messages": messages});
    if let Some(tools) = tools {
        if !tools.is_null() {
            body["tools"] = tools;
        }
    }
    let mut req = client
        .post(format!("{base_url}/chat/completions"))
        .header("Content-Type", "application/json")
        .header("Authorization", format!("Bearer {}", chat.api_key))
        .json(&body);
    if chat.provider.starts_with("opencode") {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        req = req.header("x-opencode-session", format!("be-{nanos:x}"));
    }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        let tail: String = text.chars().take(300).collect();
        return Err(format!("LLM request failed ({status}): {tail}"));
    }
    let data: Value = resp.json().await.map_err(|e| e.to_string())?;
    let message = data
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"));
    let content = message
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut calls: Vec<Value> = Vec::new();
    if let Some(arr) = message.and_then(|m| m.get("tool_calls")).and_then(Value::as_array) {
        for tc in arr {
            let id = tc.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let name = tc
                .get("function")
                .and_then(|f| f.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let raw_args = tc
                .get("function")
                .and_then(|f| f.get("arguments"))
                .and_then(Value::as_str)
                .unwrap_or("{}");
            let args = serde_json::from_str::<Value>(raw_args).unwrap_or_else(|_| json!({}));
            calls.push(json!({"id": id, "name": name, "arguments": args}));
        }
    }
    Ok((content, calls))
}

fn sanitize_messages(raw: &[Value]) -> Vec<Value> {
    raw.iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let role = obj.get("role").and_then(Value::as_str)?;
            let mut msg = Map::new();
            msg.insert("role".into(), json!(role));
            msg.insert(
                "content".into(),
                obj.get("content").cloned().unwrap_or_else(|| json!("")),
            );
            if let Some(tool_call_id) = obj.get("tool_call_id") {
                msg.insert("tool_call_id".into(), tool_call_id.clone());
            }
            if let Some(tool_calls) = obj.get("tool_calls").filter(|v| v.is_array()) {
                msg.insert("tool_calls".into(), tool_calls.clone());
            }
            Some(Value::Object(msg))
        })
        .collect()
}

async fn agent_chat(
    State(state): State<AgentApiState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body = parse_body(&body);
    let messages = match body.get("messages").and_then(Value::as_array) {
        Some(arr) if !arr.is_empty() => sanitize_messages(arr),
        _ => return error_json(StatusCode::BAD_REQUEST, "messages are required"),
    };
    let chat = resolve_chat(&state).await;
    if !is_configured(&chat) {
        return error_json(StatusCode::SERVICE_UNAVAILABLE, "no LLM provider configured");
    }
    match chat_completion(&chat, messages).await {
        Ok(content) => Json(json!({"success": true, "content": content})).into_response(),
        Err(message) => error_json(StatusCode::INTERNAL_SERVER_ERROR, &message),
    }
}

fn extract_spec_json(text: &str) -> Option<Value> {
    if text.trim().is_empty() {
        return None;
    }
    // Fenced ```json ... ``` block support.
    let body = if let Some(start_fence) = text.find("```") {
        let after = &text[start_fence + 3..];
        let after_lang = if after.to_lowercase().starts_with("json") {
            &after[4..]
        } else {
            after
        };
        match after_lang.find("```") {
            Some(end) => &after_lang[..end],
            None => text,
        }
    } else {
        text
    };
    let start = body.find('{')?;
    let end = body.rfind('}')?;
    if end <= start {
        return None;
    }
    let parsed: Value = serde_json::from_str(&body[start..=end]).ok()?;
    if parsed.is_object() {
        Some(parsed)
    } else {
        None
    }
}

async fn strategy_draft(
    State(state): State<AgentApiState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body = parse_body(&body);
    let prompt = body
        .get("prompt")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if prompt.is_empty() {
        return error_json(StatusCode::BAD_REQUEST, "prompt is required");
    }
    let chat = resolve_chat(&state).await;
    if !is_configured(&chat) {
        return error_json(
            StatusCode::SERVICE_UNAVAILABLE,
            "No LLM provider configured. Configure a model in Settings first.",
        );
    }
    let mut context = Vec::new();
    if let Some(symbol) = body.get("symbol").and_then(Value::as_str) {
        if !symbol.is_empty() {
            context.push(format!("Symbol: {symbol}"));
        }
    }
    if let Some(timeframe) = body.get("timeframe").and_then(Value::as_str) {
        if !timeframe.is_empty() {
            context.push(format!("Primary timeframe: {timeframe}"));
        }
    }
    let user_content = if context.is_empty() {
        prompt.clone()
    } else {
        format!("{prompt}\n{}", context.join("\n"))
    };
    let messages = vec![
        json!({"role": "system", "content": STRATEGY_DRAFT_SYSTEM_PROMPT}),
        json!({"role": "user", "content": user_content}),
    ];
    let first = match chat_completion(&chat, messages.clone()).await {
        Ok(content) => content,
        Err(message) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, &message),
    };
    let mut spec = extract_spec_json(&first);
    let mut raw = first.clone();
    if spec.is_none() {
        let mut repair_messages = messages;
        repair_messages.push(json!({"role": "assistant", "content": first}));
        repair_messages.push(json!({
            "role": "user",
            "content": "Your previous reply was not valid JSON. Return one JSON object only, no markdown or prose."
        }));
        match chat_completion(&chat, repair_messages).await {
            Ok(content) => {
                spec = extract_spec_json(&content);
                raw = content;
            }
            Err(message) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, &message),
        }
    }
    let Some(spec) = spec else {
        let snippet: String = raw.chars().take(4000).collect();
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "error": "The model did not return a parseable strategy spec.",
                "raw": snippet,
            })),
        )
            .into_response();
    };
    let raw_out: String = raw.chars().take(20_000).collect();
    Json(json!({"spec": spec, "raw": raw_out})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_db::JddsDb;
    use be_secrets::{MemorySecretStore, SecretVault};
    use std::sync::Arc;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn chat_and_strategy_draft_round_trip_with_mock_llm() {
        let calls = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));
        let calls_clone = calls.clone();
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let llm_app = Router::new().route(
            "/chat/completions",
            post(move |Json(body): Json<Value>| {
                let calls = calls_clone.clone();
                async move {
                    calls.lock().await.push(body);
                    Json(json!({
                        "choices": [{"message": {"content": "{\"strategy\":{\"id\":\"x\"}}"}}]
                    }))
                }
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, llm_app).await;
        });

        let path = std::env::temp_dir().join(format!(
            "be-agent-api-test-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        db.set_config(
            "llm_config",
            &json!({
                "provider": "custom",
                "baseUrl": format!("http://{py_addr}"),
                "model": "test-model",
                "apiKey": "test-key-12345"
            })
            .to_string(),
        )
        .await
        .unwrap();
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));
        let model_settings = ModelSettingsService::new(db.clone(), vault);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_agent_api_router(model_settings);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let chat: Value = client
            .post(format!("{base}/api/agent/chat"))
            .json(&json!({"messages": [{"role": "user", "content": "hi"}]}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(chat["success"], true);
        assert!(chat["content"].as_str().unwrap().contains("strategy"));

        let draft = client
            .post(format!("{base}/api/agent/strategy-draft"))
            .json(&json!({"prompt": "EMA crossover", "symbol": "BTC-USD", "timeframe": "1d"}))
            .send()
            .await
            .unwrap();
        assert_eq!(draft.status(), StatusCode::OK);
        let draft: Value = draft.json().await.unwrap();
        assert_eq!(draft["spec"]["strategy"]["id"], "x");

        let missing = client
            .post(format!("{base}/api/agent/chat"))
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::BAD_REQUEST);

        let sent = calls.lock().await.clone();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0]["model"], "test-model");
        assert_eq!(sent[0]["messages"][0]["content"], "hi");
        assert!(sent[1]["messages"][0]["content"]
            .as_str()
            .unwrap()
            .contains("Eclipse strategy author"));
        assert!(sent[1]["messages"][1]["content"]
            .as_str()
            .unwrap()
            .contains("Symbol: BTC-USD"));

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
