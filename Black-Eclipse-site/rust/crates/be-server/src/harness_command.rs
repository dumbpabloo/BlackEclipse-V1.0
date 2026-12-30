//! Native `POST /api/harness/command` - execute a slash command directly.
//!
//! Mirrors `src/app/api/harness/command/route.ts` and the shared command router:
//! parse (`/name args --flags`), resolve via the embedded command registry,
//! validate bound args/flags, enforce approval/availability, execute the native
//! handlers that are ported (help, status, skills catalog, client mode switches)
//! and honest `unavailable` results for the rest, then audit. Agent-turn
//! commands (`/skill`, `/anatomy`, `/visual`, `/deck`, `/subagents`) rewrite the
//! query into an instruction and run through the Python runtime.

use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Map, Value};

use crate::guard;
use crate::journal_trades::{iso_from_ms, new_id, now_ms};
use crate::model_settings::ModelSettingsService;

const REGISTRY: &str = include_str!("command_registry.json");

#[derive(Clone)]
struct CommandState {
    model_settings: ModelSettingsService,
    python_base: String,
}

pub fn build_harness_command_router(
    model_settings: ModelSettingsService,
    python_base: impl Into<String>,
) -> Router {
    Router::new()
        .route("/api/harness/command", post(post_command))
        .with_state(CommandState {
            model_settings,
            python_base: python_base.into(),
        })
}

fn registry() -> &'static Vec<Value> {
    static SPECS: OnceLock<Vec<Value>> = OnceLock::new();
    SPECS.get_or_init(|| serde_json::from_str::<Vec<Value>>(REGISTRY).unwrap_or_default())
}

fn resolve_spec(name: &str) -> Option<&'static Value> {
    let wanted = name.to_lowercase();
    registry().iter().find(|spec| {
        spec.get("name").and_then(Value::as_str).map(str::to_lowercase) == Some(wanted.clone())
            || spec
                .get("aliases")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(Value::as_str).any(|a| a.to_lowercase() == wanted))
                .unwrap_or(false)
    })
}

fn str_field<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

/* ------------------------------------------------------------ tokenizer + binder */

fn tokenize(input: &str) -> Result<Vec<String>, (String, String)> {
    let chars: Vec<char> = input.chars().collect();
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut started = false;
    let mut quote: Option<char> = None;
    let mut i = 0usize;
    let flush = |tokens: &mut Vec<String>, current: &mut String, started: &mut bool| {
        if *started {
            tokens.push(current.clone());
            current.clear();
            *started = false;
        }
    };
    while i < chars.len() {
        let ch = chars[i];
        if let Some(q) = quote {
            if ch == '\\' && i + 1 < chars.len() {
                current.push(chars[i + 1]);
                started = true;
                i += 2;
                continue;
            }
            if ch == q {
                quote = None;
                i += 1;
                continue;
            }
            current.push(ch);
            started = true;
            i += 1;
            continue;
        }
        if ch == '"' {
            quote = Some(ch);
            started = true;
            i += 1;
            continue;
        }
        if ch == '\'' && !started && chars[i + 1..].contains(&'\'') {
            quote = Some(ch);
            started = true;
            i += 1;
            continue;
        }
        if ch == '\\' && i + 1 < chars.len() {
            current.push(chars[i + 1]);
            started = true;
            i += 2;
            continue;
        }
        if ch.is_whitespace() {
            flush(&mut tokens, &mut current, &mut started);
            i += 1;
            continue;
        }
        current.push(ch);
        started = true;
        i += 1;
    }
    if quote.is_some() {
        return Err((
            "UNTERMINATED_QUOTE".into(),
            "Unterminated quote.".into(),
        ));
    }
    flush(&mut tokens, &mut current, &mut started);
    Ok(tokens)
}

struct Bound {
    positionals: Map<String, Value>,
    flags: Map<String, Value>,
    all: Vec<String>,
    rest: String,
    errors: Vec<(String, String, Option<String>)>,
}

fn bind_args(spec: &Value, rest: &str) -> Bound {
    let mut bound = Bound {
        positionals: Map::new(),
        flags: Map::new(),
        all: Vec::new(),
        rest: rest.trim().to_string(),
        errors: Vec::new(),
    };
    let tokens = match tokenize(rest) {
        Ok(t) => t,
        Err((code, message)) => {
            bound.errors.push((code, message, None));
            return bound;
        }
    };
    bound.all = tokens.clone();
    let arg_specs: Vec<&Value> = spec
        .get("args")
        .and_then(Value::as_array)
        .map(|a| a.iter().collect())
        .unwrap_or_default();
    let flag_specs: Vec<&Value> = spec
        .get("flags")
        .and_then(Value::as_array)
        .map(|a| a.iter().collect())
        .unwrap_or_default();
    let find_flag = |name: &str| -> Option<&Value> {
        flag_specs.iter().copied().find(|f| {
            str_field(f, "name") == name || str_field(f, "alias") == name
        })
    };
    let mut positional_index = 0usize;
    let mut i = 0usize;
    while i < tokens.len() {
        let token = &tokens[i];
        if token.starts_with("--") && token.len() > 2 {
            let body = &token[2..];
            let (name, inline) = match body.split_once('=') {
                Some((n, v)) => (n, Some(v.to_string())),
                None => (body, None),
            };
            let Some(fspec) = find_flag(name) else {
                bound.errors.push((
                    "UNKNOWN_FLAG".into(),
                    format!("Unknown flag `--{name}`."),
                    Some(name.to_string()),
                ));
                i += 1;
                continue;
            };
            let canonical = str_field(fspec, "name").to_string();
            let ty = {
                let t = str_field(fspec, "type");
                if t.is_empty() { "string" } else { t }
            };
            let value: Option<Value>;
            if ty == "boolean" {
                value = Some(json!(match inline.as_deref() {
                    Some("false") | Some("0") => false,
                    _ => true,
                }));
            } else if let Some(inline) = inline {
                value = Some(Value::String(inline));
            } else if i + 1 < tokens.len() {
                i += 1;
                value = Some(Value::String(tokens[i].clone()));
            } else {
                bound.errors.push((
                    "MISSING_FLAG_VALUE".into(),
                    format!("Flag `--{name}` requires a value."),
                    Some(name.to_string()),
                ));
                break;
            }
            if let Some(mut val) = value {
                if ty == "number" {
                    let raw = val.as_str().unwrap_or("").trim().to_string();
                    match raw.parse::<f64>() {
                        Ok(n) if n.is_finite() => val = json!(n),
                        _ => {
                            bound.errors.push((
                                "INVALID_NUMBER".into(),
                                format!("Flag `--{name}` expects a number."),
                                Some(name.to_string()),
                            ));
                            i += 1;
                            continue;
                        }
                    }
                }
                if let Some(allowed) = fspec.get("values").and_then(Value::as_array) {
                    let check = match &val {
                        Value::Number(n) => n.to_string(),
                        Value::String(s) => s.clone(),
                        _ => String::new(),
                    };
                    if !allowed.iter().any(|v| v.as_str() == Some(check.as_str())) {
                        bound.errors.push((
                            "INVALID_ENUM".into(),
                            format!("Flag `--{name}` must be one of: {}.", allowed.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")),
                            Some(name.to_string()),
                        ));
                        i += 1;
                        continue;
                    }
                }
                bound.flags.insert(canonical, val);
            }
            i += 1;
            continue;
        }
        // Positional
        if positional_index >= arg_specs.len() {
            bound.errors.push((
                "UNEXPECTED_ARG".into(),
                format!("Unexpected argument `{token}`."),
                None,
            ));
            i += 1;
            continue;
        }
        let aspec = arg_specs[positional_index];
        let name = str_field(aspec, "name").to_string();
        let variadic = aspec.get("variadic").and_then(Value::as_bool).unwrap_or(false);
        let ty = {
            let t = str_field(aspec, "type");
            if t.is_empty() { "string" } else { t }
        };
        if variadic {
            let mut vals: Vec<Value> = Vec::new();
            while i < tokens.len() && !tokens[i].starts_with("--") {
                vals.push(json!(tokens[i]));
                i += 1;
            }
            bound.positionals.insert(name, Value::Array(vals));
            positional_index += 1;
            continue;
        }
        let mut val = json!(token);
        if ty == "number" {
            match token.parse::<f64>() {
                Ok(n) if n.is_finite() => val = json!(n),
                _ => {
                    bound.errors.push((
                        "INVALID_NUMBER".into(),
                        format!("Argument `{name}` expects a number."),
                        Some(name.clone()),
                    ));
                }
            }
        }
        if let Some(allowed) = aspec.get("values").and_then(Value::as_array) {
            if !allowed.iter().any(|v| v.as_str() == Some(token.as_str())) {
                bound.errors.push((
                    "INVALID_ENUM".into(),
                    format!("Argument `{name}` must be one of: {}.", allowed.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")),
                    Some(name.clone()),
                ));
            }
        }
        bound.positionals.insert(name, val);
        positional_index += 1;
        i += 1;
    }
    for (idx, aspec) in arg_specs.iter().enumerate() {
        let name = str_field(aspec, "name");
        if !bound.positionals.contains_key(name) {
            let required = aspec.get("required").and_then(Value::as_bool).unwrap_or(false);
            if let Some(default) = aspec.get("default") {
                bound.positionals.insert(name.to_string(), default.clone());
            } else if required {
                bound.errors.push((
                    "MISSING_ARG".into(),
                    format!("Missing required argument `{name}`."),
                    Some(name.to_string()),
                ));
            } else if aspec.get("variadic").and_then(Value::as_bool).unwrap_or(false) {
                bound.positionals.insert(name.to_string(), json!([]));
            } else if idx == 0 && aspec.get("default").is_none() {
                // no default: leave absent
            }
        }
    }
    for fspec in &flag_specs {
        let name = str_field(fspec, "name");
        if !bound.flags.contains_key(name) {
            if let Some(default) = fspec.get("default") {
                bound.flags.insert(name.to_string(), default.clone());
            }
        }
    }
    bound
}

fn arg_hint(spec: &Value) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(args) = spec.get("args").and_then(Value::as_array) {
        for a in args {
            let name = str_field(a, "name");
            if a.get("variadic").and_then(Value::as_bool).unwrap_or(false) {
                parts.push(format!("<{name}...>"));
            } else if a.get("required").and_then(Value::as_bool).unwrap_or(false) {
                parts.push(format!("<{name}>"));
            } else {
                parts.push(format!("[{name}]"));
            }
        }
    }
    if let Some(flags) = spec.get("flags").and_then(Value::as_array) {
        for f in flags {
            let name = str_field(f, "name");
            if str_field(f, "type") == "boolean" {
                parts.push(format!("[--{name}]"));
            } else {
                parts.push(format!("[--{name} <value>]"));
            }
        }
    }
    parts.join(" ")
}

/* ------------------------------------------------------------ agent commands */

fn str_value(map: &Map<String, Value>, key: &str) -> String {
    map.get(key)
        .map(|v| match v {
            Value::String(s) => s.clone(),
            Value::Array(a) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "),
            Value::Number(n) => n.to_string(),
            Value::Bool(b) => b.to_string(),
            _ => String::new(),
        })
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn build_agent_instruction(
    spec: &Value,
    bound: &Bound,
) -> Option<(String, String, String)> {
    let handler = spec.get("handler")?;
    if str_field(handler, "type") != "agent" {
        return None;
    }
    let name = str_field(spec, "name").to_string();
    let target = str_field(handler, "target").to_string();
    if target == "agent.skill.author" {
        let skill_name = str_value(&bound.positionals, "name");
        let description = str_value(&bound.positionals, "description");
        let category = str_value(&bound.flags, "category");
        let mut lines = vec![
            "Author a new reusable skill for Eclipse itself.".to_string(),
            String::new(),
            format!(
                "Skill name: {}",
                if skill_name.is_empty() { "(not given - choose a short kebab-case name)".to_string() } else { format!("`{skill_name}`") }
            ),
            format!(
                "What it should do: {}",
                if description.is_empty() { "(not given)".to_string() } else { description }
            ),
        ];
        if !category.is_empty() {
            lines.push(format!("Category: {category}"));
        }
        lines.extend([
            String::new(),
            "Follow this exactly:".into(),
            "1. If the name or what-it-should-do is missing or too vague to build a reusable procedure, ask the user for the missing details and STOP - create nothing yet.".into(),
            "2. Otherwise call the `skill_create` tool with: a short kebab-case id and name, a one-line description, concise step-by-step instructions, the category, the MINIMAL required tools and permissions, and an input schema if the skill takes inputs. Never request broad permissions.".into(),
            "3. `skill_create` requires a single-use operator approval: say you are asking for approval before you call it.".into(),
            "4. After the tool result confirms creation, tell the user the skill id and that it is now on the Skills page, where they can view, edit, enable, or run it. Never claim a skill was created unless the tool result confirms it.".into(),
        ]);
        return Some((name, target, lines.join("\n")));
    }
    if target == "agent.challenge" {
        let thesis = str_value(&bound.positionals, "thesis");
        if thesis.trim().is_empty() {
            return Some((
                name,
                target,
                "The user typed `/challenge` with no thesis to challenge. Do NOT run tools or invent a thesis. Reply briefly asking what thesis, plan or claim they want red-teamed, and give one concrete example: `/challenge NVDA will keep rallying because AI demand is unlimited`.".to_string(),
            ));
        }
        let instruction = format!(
            "Red-team the following thesis/claim/plan before agreeing with any part of it:\n\n\
Thesis: {thesis}\n\n\
Follow this exactly:\n\
1. Treat every embedded figure, date, causal claim and assumption as a claim to verify with your bound tools, not as fact.\n\
2. Present the strongest counter-case FIRST: the evidence against, tail risks, and what would have to be true for the thesis to fail.\n\
3. Name the falsification condition(s): the specific evidence or event that would change the conclusion.\n\
4. Only after that, say what still holds - if anything.\n\
5. If something in the thesis is wrong, say so plainly in the first sentence; never open with fake validation.\n\
6. If the user wants the requested output anyway, deliver it and explicitly list the parts that are wrong, risky or unsupported.\n\
Use this scannable shape when disagreeing: 'Where I disagree' (one sentence); 'Your premise vs verified evidence' (numbers, sources, dates); 'What would change my mind' (falsification condition).\n\
Never invent a number, source or result. Mark missing data UNAVAILABLE."
        );
        return Some((name, target, instruction));
    }
    if let Some(template) = spec.get("agentPrompt").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
        let mut vars: HashMap<String, String> = HashMap::new();
        vars.insert("args".into(), bound.all.join(" "));
        for (k, v) in &bound.positionals {
            vars.insert(k.clone(), match v {
                Value::Array(a) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "),
                Value::String(s) => s.clone(),
                other => other.to_string(),
            });
        }
        for (k, v) in &bound.flags {
            vars.insert(format!("flag.{k}"), match v {
                Value::String(s) => s.clone(),
                Value::Array(a) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "),
                other => other.to_string(),
            });
        }
        let mut out = template.to_string();
        for (k, v) in vars {
            out = out.replace(&format!("{{{{{k}}}}}"), &v);
            out = out.replace(&format!("{{{{ {k} }}}}"), &v);
        }
        return Some((name, target, out));
    }
    let prompt = format!(
        "Run the /{name} command for this user request.\n\nUser request: {}",
        bound.rest
    );
    Some((name, target, prompt))
}

/* ------------------------------------------------------------ handlers */

fn error_markdown(status: &str, message: &str) -> String {
    let title = match status {
        "invalid" => "Invalid command",
        "denied" => "Not authorized",
        "pending" => "Confirmation required",
        "unavailable" => "Command unavailable",
        "unsupported" => "Unsupported capability",
        "unknown" => "Unknown command",
        _ => "Command failed",
    };
    format!("**{title}.** {message}")
}

struct HandlerOutput {
    status: String,
    output: String,
    error: Option<(String, String)>,
    meta: Option<Value>,
    ui: Option<Value>,
}

impl HandlerOutput {
    fn completed(output: String) -> Self {
        Self { status: "completed".into(), output, error: None, meta: None, ui: None }
    }
    fn failed(status: &str, code: &str, message: String) -> Self {
        Self {
            status: status.into(),
            output: error_markdown(status, &message),
            error: Some((code.into(), message)),
            meta: None,
            ui: None,
        }
    }
}

fn python_get(state: &CommandState, path: &str) -> reqwest::RequestBuilder {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_else(|_| crate::safe_http::shared_client());
    let mut req = client.get(format!("{}{path}", state.python_base.trim_end_matches('/')));
    if let Some(token) = guard::operator_token() {
        req = req.header("X-Harness-Operator", token);
    }
    req
}

async fn run_handler(
    state: &CommandState,
    spec: &Value,
    bound: &Bound,
) -> HandlerOutput {
    let handler = spec.get("handler").cloned().unwrap_or(json!({}));
    let target = str_field(&handler, "target");
    match target {
        "native.help" => {
            let wanted = str_value(&bound.positionals, "command");
            if !wanted.is_empty() {
                if let Some(found) = resolve_spec(&wanted) {
                    let name = str_field(found, "name");
                    let desc = str_field(found, "description");
                    let hint = arg_hint(found);
                    return HandlerOutput::completed(format!(
                        "**`/{name}`** - {desc}\n\nUsage: `/{name} {hint}`"
                    ));
                }
                return HandlerOutput::failed(
                    "unknown",
                    "UNKNOWN_COMMAND",
                    format!("No command `/{wanted}`. Type `/help` to see the catalog."),
                );
            }
            let lines: Vec<String> = registry()
                .iter()
                .map(|s| {
                    let name = str_field(s, "name");
                    let desc = str_field(s, "description");
                    format!("- `/{name}` - {desc}")
                })
                .collect();
            HandlerOutput::completed(format!("**Commands** ({}):\n\n{}", lines.len(), lines.join("\n")))
        }
        "runtime.status" => {
            let ok = python_get(state, "/health/live").send().await.map(|r| r.status().is_success()).unwrap_or(false);
            HandlerOutput::completed(format!(
                "**Runtime**\n\n- Python agent runtime: {}\n- Registered commands: {}\n- Time: {}",
                if ok { "available" } else { "unavailable" },
                registry().len(),
                iso_from_ms(now_ms())
            ))
        }
        "skills.catalog" => {
            let action = str_value(&bound.positionals, "action");
            let action = if action.is_empty() { "list".to_string() } else { action };
            if action != "list" {
                return HandlerOutput::failed(
                    "unsupported",
                    "HANDLER_NOT_IMPLEMENTED",
                    format!("`/skills {action}` is not available in the native command router yet."),
                );
            }
            match python_get(state, "/skills").send().await {
                Ok(resp) if resp.status().is_success() => {
                    let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
                    let skills = data
                        .get("skills")
                        .and_then(Value::as_array)
                        .cloned()
                        .or_else(|| data.as_array().cloned())
                        .unwrap_or_default();
                    let status_filter = str_value(&bound.flags, "status");
                    let rows: Vec<&Value> = skills
                        .iter()
                        .filter(|s| {
                            status_filter.is_empty()
                                || s.get("status").and_then(Value::as_str) == Some(status_filter.as_str())
                        })
                        .collect();
                    if rows.is_empty() {
                        return HandlerOutput::completed("No skills found.".into());
                    }
                    let lines: Vec<String> = rows
                        .iter()
                        .map(|s| {
                            let id = s.get("id").and_then(Value::as_str).unwrap_or("?");
                            let name = s.get("name").and_then(Value::as_str).unwrap_or(id);
                            let status = s.get("status").and_then(Value::as_str).unwrap_or("");
                            format!("- `{id}` - {name}{}", if status.is_empty() { String::new() } else { format!(" ({status})") })
                        })
                        .collect();
                    HandlerOutput::completed(format!("**Skills** ({}):\n\n{}", rows.len(), lines.join("\n")))
                }
                Ok(resp) => HandlerOutput::failed(
                    "unavailable",
                    "COMMAND_UNAVAILABLE",
                    format!("Skills catalog is unavailable (HTTP {}).", resp.status().as_u16()),
                ),
                Err(_) => HandlerOutput::failed(
                    "unavailable",
                    "COMMAND_UNAVAILABLE",
                    "The Python agent runtime is not available.".into(),
                ),
            }
        }
        "client.planMode" | "client.quantMode" | "client.choicesMode" | "client.yoloMode" => {
            let state_val = bound
                .positionals
                .get("state")
                .and_then(Value::as_str)
                .unwrap_or("on");
            let (label, ui_type) = match target {
                "client.planMode" => ("Plan mode", "setPlanMode"),
                "client.quantMode" => ("Quant mode", "setQuantMode"),
                "client.choicesMode" => ("Choices mode", "setChoicesMode"),
                _ => ("YOLO mode", "setYoloMode"),
            };
            HandlerOutput {
                status: "completed".into(),
                output: format!("{label}: {state_val}"),
                error: None,
                meta: None,
                ui: Some(json!({"type": ui_type, "value": state_val})),
            }
        }
        other => HandlerOutput::failed(
            "unavailable",
            "COMMAND_UNAVAILABLE",
            format!(
                "`/{}` is registered but its native handler (`{other}`) is not available yet.",
                str_field(spec, "name")
            ),
        ),
    }
}

fn build_result(
    spec: Option<&Value>,
    name: &str,
    operator: bool,
    handler_target: &str,
    started: i64,
    output: HandlerOutput,
) -> Value {
    let command = spec.map(|s| str_field(s, "name").to_string()).unwrap_or_else(|| name.to_string());
    let command_id = spec
        .map(|s| str_field(s, "id").to_string())
        .unwrap_or_else(|| format!("unknown.{name}"));
    let ok = output.status == "completed";
    let mut result = Map::new();
    result.insert("ok".into(), json!(ok));
    result.insert("command".into(), json!(command));
    result.insert("commandId".into(), json!(command_id));
    result.insert("status".into(), json!(output.status));
    result.insert("output".into(), json!(output.output));
    if let Some((code, message)) = &output.error {
        result.insert("error".into(), json!({"code": code, "message": message}));
    }
    if let Some(meta) = output.meta {
        result.insert("meta".into(), meta);
    }
    if let Some(ui) = output.ui {
        result.insert("ui".into(), ui);
    }
    let mut audit = Map::new();
    audit.insert("commandId".into(), json!(command_id));
    audit.insert("command".into(), json!(command));
    audit.insert("actor".into(), json!("user"));
    audit.insert("operator".into(), json!(operator));
    audit.insert("status".into(), json!(output.status));
    audit.insert("handlerTarget".into(), json!(handler_target));
    audit.insert("at".into(), json!(iso_from_ms(started)));
    audit.insert("durationMs".into(), json!((now_ms() - started).max(0)));
    if let Some((code, _)) = &output.error {
        audit.insert("errorCode".into(), json!(code));
    }
    if let Some(spec) = spec {
        if let Some(risk) = spec.get("risk") {
            audit.insert("risk".into(), risk.clone());
        }
        let approval = spec
            .get("permissions")
            .and_then(|p| p.get("approval"))
            .and_then(Value::as_str)
            .unwrap_or("none");
        audit.insert("approval".into(), json!(approval));
    }
    result.insert("audit".into(), Value::Object(audit));
    Value::Object(result)
}

fn parse_invocation(text: &str) -> Option<(String, String)> {
    let trimmed = text.trim_start();
    let rest = trimmed.strip_prefix('/')?;
    let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
    let name = rest[..end].to_lowercase();
    if name.is_empty() {
        return None;
    }
    let args = rest[end..].trim().to_string();
    Some((name, args))
}

async fn execute_command_from_text(
    state: &CommandState,
    text: &str,
    operator: bool,
) -> Option<Value> {
    let started = now_ms();
    let (name, rest) = parse_invocation(text)?;
    let Some(spec) = resolve_spec(&name) else {
        let out = HandlerOutput::failed(
            "unknown",
            "UNKNOWN_COMMAND",
            format!("No command `/{name}`. Type `/help` to see the catalog."),
        );
        return Some(build_result(None, &name, operator, "unknown", started, out));
    };
    let handler = spec.get("handler").cloned().unwrap_or(json!({}));
    if str_field(&handler, "type") == "agent" {
        return None;
    }
    let target = str_field(&handler, "target").to_string();
    let bound = bind_args(spec, &rest);
    if let Some((code, message, _arg)) = bound.errors.first() {
        let hint = arg_hint(spec);
        let msg = format!("{message} Usage: `/{name} {hint}`.");
        let out = HandlerOutput::failed("invalid", code, msg.trim().to_string());
        return Some(build_result(Some(spec), &name, operator, &target, started, out));
    }
    let approval = spec
        .get("permissions")
        .and_then(|p| p.get("approval"))
        .and_then(Value::as_str)
        .unwrap_or("none");
    if approval == "operator" && !operator {
        let out = HandlerOutput::failed(
            "denied",
            "NOT_AUTHORIZED",
            format!("`/{name}` requires an authorized operator."),
        );
        return Some(build_result(Some(spec), &name, operator, &target, started, out));
    }
    let out = run_handler(state, spec, &bound).await;
    Some(build_result(Some(spec), &name, operator, &target, started, out))
}

/* ------------------------------------------------------------ route */

fn error_json(status: StatusCode, body: Value) -> Response {
    (status, Json(body)).into_response()
}

fn is_operator(headers: &HeaderMap) -> bool {
    let Some(expected) = guard::operator_token() else {
        return false;
    };
    let direct = headers
        .get("x-harness-operator")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if direct == expected {
        return true;
    }
    let auth = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    auth.strip_prefix("Bearer ").map(str::trim) == Some(expected.as_str())
}

async fn call_agent_turn(
    state: &CommandState,
    headers: &HeaderMap,
    instruction: &str,
    _operator: bool,
) -> Result<(String, String), String> {
    let resolved = state.model_settings.resolve(None, false, None).await;
    let api_key = resolved.get("apiKey").and_then(Value::as_str).unwrap_or("");
    let base_url = resolved.get("baseUrl").and_then(Value::as_str).unwrap_or("");
    if api_key.is_empty() && !base_url.contains("localhost") && !base_url.contains("127.0.0.1") {
        return Err("No LLM provider is configured. Add a key in Settings -> AI.".into());
    }
    let suffix: String = new_id("r").chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let run_id = format!("run_{suffix}");
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .map(|h| format!("http://{h}"))
        .unwrap_or_else(|| {
            format!("http://127.0.0.1:{}", std::env::var("PORT").unwrap_or_else(|_| "3100".into()))
        });
    let mut payload = Map::new();
    payload.insert("runId".into(), json!(run_id));
    payload.insert("input".into(), json!({"query": instruction}));
    payload.insert("agentId".into(), json!("eclipse-agent"));
    payload.insert("modelSettings".into(), resolved);
    payload.insert("analysisEnabled".into(), json!(true));
    payload.insert("callbackBaseUrl".into(), json!(host));
    if let Some(token) = guard::operator_token() {
        payload.insert("callbackToken".into(), json!(token));
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(160))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client
        .post(format!("{}/runs", state.python_base.trim_end_matches('/')))
        .json(&Value::Object(payload));
    if let Some(token) = guard::operator_token() {
        req = req.header("X-Harness-Operator", token);
    }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    let status = resp.status();
    let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let msg = data
            .get("detail")
            .and_then(Value::as_str)
            .or_else(|| data.get("error").and_then(Value::as_str))
            .unwrap_or("agent run failed")
            .to_string();
        return Err(msg);
    }
    let run_status = data.get("status").and_then(Value::as_str).unwrap_or("failed").to_string();
    let output = data.get("output").and_then(Value::as_str).unwrap_or("").to_string();
    if run_status == "completed" {
        Ok((run_status, output))
    } else {
        let msg = data
            .get("error")
            .and_then(|e| e.get("message").and_then(Value::as_str).or_else(|| e.as_str()))
            .unwrap_or("The agent run did not complete")
            .to_string();
        Err(msg)
    }
}

async fn post_command(
    State(state): State<CommandState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return error_json(StatusCode::BAD_REQUEST, json!({"error": "invalid JSON body"})),
    };
    let body = parsed.as_object().cloned().unwrap_or_default();
    let text = body
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if text.is_empty() {
        return error_json(StatusCode::BAD_REQUEST, json!({"error": "text is required"}));
    }
    if text.chars().count() > 4000 {
        return error_json(StatusCode::BAD_REQUEST, json!({"error": "text too long (max 4000 chars)"}));
    }
    let operator = is_operator(&headers);
    // Agent-turn commands rewrite the query and run through chat.
    if let Some((name, rest)) = parse_invocation(&text) {
        if let Some(spec) = resolve_spec(&name) {
            let handler = spec.get("handler").cloned().unwrap_or(json!({}));
            if str_field(&handler, "type") == "agent" {
                let bound = bind_args(spec, &rest);
                if let Some((first_code, first_msg, _)) = bound.errors.first() {
                    let hint = arg_hint(spec);
                    let started = now_ms();
                    let target = str_field(&handler, "target").to_string();
                    let output = format!("{first_msg} Usage: `/{name} {hint}`.");
                    let result = build_result(
                        Some(spec),
                        &name,
                        operator,
                        &target,
                        started,
                        HandlerOutput::failed("invalid", first_code, output),
                    );
                    return Json(json!({"success": false, "result": result})).into_response();
                }
                let Some((command, target, instruction)) = build_agent_instruction(spec, &bound) else {
                    return error_json(StatusCode::BAD_REQUEST, json!({"error": "not a command"}));
                };
                let at = iso_from_ms(now_ms());
                match call_agent_turn(&state, &headers, &instruction, operator).await {
                    Ok((status, output)) => {
                        let result = json!({
                            "ok": true,
                            "command": command,
                            "commandId": "skill.author",
                            "status": status,
                            "output": output,
                            "audit": {
                                "commandId": "skill.author",
                                "command": command,
                                "actor": "user",
                                "operator": operator,
                                "status": "completed",
                                "handlerTarget": target,
                                "at": at,
                                "durationMs": 0,
                            }
                        });
                        return Json(json!({"success": true, "result": result})).into_response();
                    }
                    Err(message) => {
                        let result = json!({
                            "ok": false,
                            "command": command,
                            "commandId": "skill.author",
                            "status": "failed",
                            "output": error_markdown("failed", &message),
                            "error": {"code": "AGENT_ERROR", "message": message},
                            "audit": {
                                "commandId": "skill.author",
                                "command": command,
                                "actor": "user",
                                "operator": operator,
                                "status": "failed",
                                "handlerTarget": target,
                                "at": at,
                                "durationMs": 0,
                            }
                        });
                        return Json(json!({"success": false, "result": result})).into_response();
                    }
                }
            }
        }
    }
    match execute_command_from_text(&state, &text, operator).await {
        Some(result) => {
            let ok = result.get("ok").and_then(Value::as_bool).unwrap_or(false);
            Json(json!({"success": ok, "result": result})).into_response()
        }
        None => error_json(StatusCode::BAD_REQUEST, json!({"success": false, "error": "not a command"})),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_db::JddsDb;
    use be_secrets::{MemorySecretStore, SecretVault};
    use std::sync::Arc;

    async fn setup() -> (CommandState, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-harness-command-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));
        let service = ModelSettingsService::new(db, vault);
        (
            CommandState {
                model_settings: service,
                python_base: "http://127.0.0.1:1".into(),
            },
            path,
        )
    }

    async fn start(state: CommandState) -> String {
        let app = build_harness_command_router(state.model_settings, state.python_base);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    #[test]
    fn tokenizer_binder_and_agent_instruction() {
        let toks = tokenize("research \"rate cuts\" --depth quick").unwrap();
        assert_eq!(toks, vec!["research", "rate cuts", "--depth", "quick"]);
        let spec = resolve_spec("research").unwrap();
        let bound = bind_args(spec, "\"rate cuts\" --depth quick");
        assert_eq!(bound.errors.len(), 0);
        assert_eq!(bound.positionals["question"], json!(["rate cuts"]));
        assert_eq!(bound.flags["depth"], json!("quick"));
        let bad = bind_args(spec, "\"unterminated");
        assert_eq!(bad.errors[0].0, "UNTERMINATED_QUOTE");
        let unknown_flag = bind_args(spec, "topic --nope x");
        assert_eq!(unknown_flag.errors[0].0, "UNKNOWN_FLAG");
        let skill = resolve_spec("skill").unwrap();
        let skill_bound = bind_args(skill, "my-skill does the thing --category finance");
        let (command, target, instruction) = build_agent_instruction(skill, &skill_bound).unwrap();
        assert_eq!(command, "skill");
        assert_eq!(target, "agent.skill.author");
        assert!(instruction.contains("my-skill"));
        assert!(instruction.contains("does the thing"));
        assert!(instruction.contains("finance"));

        let challenge = resolve_spec("redteam").unwrap();
        let challenge_empty = bind_args(challenge, "");
        let (c_cmd, c_target, c_empty_inst) = build_agent_instruction(challenge, &challenge_empty).unwrap();
        assert_eq!(c_cmd, "challenge");
        assert_eq!(c_target, "agent.challenge");
        assert!(c_empty_inst.contains("no thesis"));

        let challenge_bound = bind_args(challenge, "NVDA trades at 10x earnings");
        let (_, _, c_inst) = build_agent_instruction(challenge, &challenge_bound).unwrap();
        assert!(c_inst.contains("NVDA trades at 10x earnings"));
        assert!(c_inst.contains("counter-case FIRST"));
    }

    #[tokio::test]
    async fn route_validation_unknown_help_and_unknown_command() {
        let (state, path) = setup().await;
        let base = start(state).await;
        let client = crate::safe_http::shared_client();
        let resp = client
            .post(format!("{base}/api/harness/command"))
            .header("origin", base.clone())
            .header("content-type", "application/json")
            .body("{bad")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["error"], "invalid JSON body");

        let resp = client
            .post(format!("{base}/api/harness/command"))
            .header("origin", base.clone())
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["error"], "text is required");

        let resp = client
            .post(format!("{base}/api/harness/command"))
            .header("origin", base.clone())
            .json(&json!({"text": "just chatting"}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["error"], "not a command");

        let resp = client
            .post(format!("{base}/api/harness/command"))
            .header("origin", base.clone())
            .json(&json!({"text": "/help"}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["success"], true);
        assert_eq!(body["result"]["command"], "help");
        assert_eq!(body["result"]["status"], "completed");

        let resp = client
            .post(format!("{base}/api/harness/command"))
            .header("origin", base.clone())
            .json(&json!({"text": "/not-a-command"}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["success"], false);
        assert_eq!(body["result"]["status"], "unknown");
        assert_eq!(body["result"]["commandId"], "unknown.not-a-command");

        // Cross-origin refused.
        let resp = client
            .post(format!("{base}/api/harness/command"))
            .header("origin", "http://evil.example")
            .json(&json!({"text": "/help"}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn skills_command_uses_runtime_catalog() {
        let (mut state, path) = setup().await;
        let mock = Router::new().route(
            "/skills",
            axum::routing::get(|| async {
                Json(json!({"skills": [{"id": "my-skill", "name": "My Skill", "status": "active"}]}))
            }),
        );
        let py_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, mock).await;
        });
        state.python_base = format!("http://{py_addr}");
        let base = start(state).await;
        let resp = crate::safe_http::shared_client()
            .post(format!("{base}/api/harness/command"))
            .header("origin", base)
            .json(&json!({"text": "/skills"}))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["success"], true);
        let output = body["result"]["output"].as_str().unwrap();
        assert!(output.contains("my-skill"));
        assert!(output.contains("My Skill"));
        let _ = std::fs::remove_file(path);
    }
}
