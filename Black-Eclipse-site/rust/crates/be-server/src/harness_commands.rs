//! Native `GET /api/harness/commands` — the canonical slash-command manifest.
//!
//! Mirrors `src/app/api/harness/commands/route.ts`, `command-registry.ts` and
//! `command-plugins.ts`: builtin registry (embedded JSON generated from TS) plus
//! validated project commands from `.black-eclipse/commands.json`, with stable
//! ETag revalidation and `agentPrompt` omitted from the public manifest.

use std::path::Path;
use std::sync::OnceLock;

use axum::body::Body;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::journal_trades::{iso_from_ms, now_ms};

const MAX_COMMANDS: usize = 50;
const MAX_ARGS: usize = 10;
const MAX_FLAGS: usize = 10;
const NAME_RE_TEXT: &str = "/^[a-z][a-z0-9-]{1,31}$/";
const COMMAND_CATEGORIES: [&str; 11] = [
    "runtime",
    "skills",
    "research",
    "markets",
    "portfolio",
    "quant",
    "visual",
    "web",
    "dev",
    "memory",
    "admin",
];

pub fn build_harness_commands_router() -> Router {
    Router::new().route("/api/harness/commands", get(get_commands))
}

fn registry() -> &'static Vec<Value> {
    static REGISTRY: OnceLock<Vec<Value>> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        serde_json::from_str::<Vec<Value>>(include_str!("command_registry.json"))
            .unwrap_or_default()
    })
}

fn valid_name(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() < 2 || bytes.len() > 32 {
        return false;
    }
    if !bytes[0].is_ascii_lowercase() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

fn record(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn text(value: Option<&Value>, max: usize) -> String {
    let s = value.and_then(Value::as_str).unwrap_or("").trim();
    s.chars().take(max).collect()
}

fn string_list(value: Option<&Value>, max_items: usize, max_len: usize) -> Vec<String> {
    let Some(arr) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(s) = item.as_str() else {
            continue;
        };
        let clean: String = s.trim().chars().take(max_len).collect();
        if !clean.is_empty() {
            out.push(clean);
            if out.len() >= max_items {
                break;
            }
        }
    }
    out
}

fn builtin_claims() -> Vec<String> {
    let mut claims = Vec::new();
    for spec in registry() {
        if let Some(name) = spec.get("name").and_then(Value::as_str) {
            claims.push(name.to_string());
        }
        if let Some(aliases) = spec.get("aliases").and_then(Value::as_array) {
            for alias in aliases {
                if let Some(a) = alias.as_str() {
                    claims.push(a.to_string());
                }
            }
        }
    }
    claims
}

fn parse_args(raw: Option<&Value>, command: &str, errors: &mut Vec<String>) -> Vec<Value> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    let Some(arr) = raw.as_array() else {
        errors.push(format!("{command}: args must be an array"));
        return Vec::new();
    };
    let mut out = Vec::new();
    for (index, item) in arr.iter().take(MAX_ARGS).enumerate() {
        let row = record(item);
        let name = text(row.get("name"), 32);
        if !valid_name(&name) {
            errors.push(format!("{command}: args[{index}].name is invalid"));
            continue;
        }
        let ty = {
            let t = text(row.get("type"), 16);
            if t.is_empty() { "string".to_string() } else { t }
        };
        if !matches!(ty.as_str(), "string" | "number" | "boolean" | "enum") {
            errors.push(format!("{command}: args[{index}].type is invalid"));
            continue;
        }
        let values = string_list(row.get("values"), 20, 32);
        if ty == "enum" && values.is_empty() {
            errors.push(format!(
                "{command}: enum arg `{name}` needs values[]"
            ));
            continue;
        }
        let mut obj = Map::new();
        obj.insert("name".into(), json!(name));
        let desc = text(row.get("description"), 300);
        obj.insert(
            "description".into(),
            json!(if desc.is_empty() { name.clone() } else { desc }),
        );
        obj.insert(
            "required".into(),
            json!(row.get("required").and_then(Value::as_bool).unwrap_or(false)),
        );
        obj.insert("type".into(), json!(ty));
        if ty == "enum" {
            obj.insert("values".into(), json!(values));
        }
        if row.get("variadic").and_then(Value::as_bool) == Some(true) {
            obj.insert("variadic".into(), json!(true));
        }
        if let Some(def) = row.get("default").filter(|v| {
            matches!(v, Value::String(_) | Value::Number(_) | Value::Bool(_))
        }) {
            obj.insert("default".into(), def.clone());
        }
        out.push(Value::Object(obj));
    }
    out
}

fn parse_flags(raw: Option<&Value>, command: &str, errors: &mut Vec<String>) -> Vec<Value> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    let Some(arr) = raw.as_array() else {
        errors.push(format!("{command}: flags must be an array"));
        return Vec::new();
    };
    let mut out = Vec::new();
    for (index, item) in arr.iter().take(MAX_FLAGS).enumerate() {
        let row = record(item);
        let name = text(row.get("name"), 32);
        if !valid_name(&name) {
            errors.push(format!("{command}: flags[{index}].name is invalid"));
            continue;
        }
        let ty = {
            let t = text(row.get("type"), 16);
            if t.is_empty() {
                "boolean".to_string()
            } else {
                t
            }
        };
        if !matches!(ty.as_str(), "boolean" | "string" | "number") {
            errors.push(format!("{command}: flags[{index}].type is invalid"));
            continue;
        }
        let alias = text(row.get("alias"), 2);
        if !alias.is_empty()
            && !(alias.len() == 1 && alias.as_bytes()[0].is_ascii_lowercase())
        {
            errors.push(format!(
                "{command}: flags[{index}].alias must be one lowercase letter"
            ));
            continue;
        }
        let values = string_list(row.get("values"), 20, 32);
        let mut obj = Map::new();
        obj.insert("name".into(), json!(name));
        let desc = text(row.get("description"), 300);
        obj.insert(
            "description".into(),
            json!(if desc.is_empty() { name.clone() } else { desc }),
        );
        obj.insert("type".into(), json!(ty));
        if !alias.is_empty() {
            obj.insert("alias".into(), json!(alias));
        }
        if !values.is_empty() {
            obj.insert("values".into(), json!(values));
        }
        if let Some(def) = row.get("default").filter(|v| {
            matches!(v, Value::String(_) | Value::Number(_) | Value::Bool(_))
        }) {
            obj.insert("default".into(), def.clone());
        }
        out.push(Value::Object(obj));
    }
    out
}

fn parse_project_command_pack(value: &Value) -> (Vec<Value>, Vec<String>) {
    let mut errors = Vec::new();
    let mut commands = Vec::new();
    let root = record(value);
    let Some(raw_commands) = root.get("commands").and_then(Value::as_array) else {
        return (
            Vec::new(),
            vec!["commands.json must have a commands[] array".to_string()],
        );
    };
    if raw_commands.len() > MAX_COMMANDS {
        errors.push(format!(
            "commands.json has more than {MAX_COMMANDS} commands; only the first {MAX_COMMANDS} are loaded"
        ));
    }
    let mut claimed = builtin_claims();
    for raw in raw_commands.iter().take(MAX_COMMANDS) {
        let row = record(raw);
        let name = text(row.get("name"), 32);
        if !valid_name(&name) {
            errors.push(format!(
                "command `{}`: name must match {NAME_RE_TEXT}",
                if name.is_empty() { "(unnamed)" } else { &name }
            ));
            continue;
        }
        if claimed.iter().any(|c| c == &name) {
            errors.push(format!(
                "command `{name}`: name or alias collides with an existing command"
            ));
            continue;
        }
        let summary = text(row.get("summary"), 200);
        let description = text(row.get("description"), 2_000);
        let prompt = text(row.get("prompt"), 4_000);
        if summary.is_empty() || description.is_empty() || prompt.is_empty() {
            errors.push(format!(
                "command `{name}`: summary, description and prompt are required"
            ));
            continue;
        }
        let category_value = text(row.get("category"), 32);
        let category = if COMMAND_CATEGORIES.contains(&category_value.as_str()) {
            category_value.clone()
        } else {
            "research".to_string()
        };
        if category != category_value {
            errors.push(format!(
                "command `{name}`: unknown category `{category_value}`, using research"
            ));
        }
        let mut aliases = Vec::new();
        for alias in string_list(row.get("aliases"), 8, 32) {
            if !valid_name(&alias) {
                errors.push(format!("command `{name}`: alias `{alias}` is invalid"));
                continue;
            }
            if claimed.iter().any(|c| c == &alias) {
                errors.push(format!(
                    "command `{name}`: alias `{alias}` collides with an existing command"
                ));
                continue;
            }
            aliases.push(alias);
        }
        let args = parse_args(row.get("args"), &name, &mut errors);
        let flags = parse_flags(row.get("flags"), &name, &mut errors);
        let examples = string_list(row.get("examples"), 5, 200);
        let tags = string_list(row.get("tags"), 10, 32);
        claimed.push(name.clone());
        for alias in &aliases {
            claimed.push(alias.clone());
        }
        let mut cmd = Map::new();
        cmd.insert("id".into(), json!(format!("project.{name}")));
        cmd.insert("name".into(), json!(name));
        cmd.insert("aliases".into(), json!(aliases));
        cmd.insert("summary".into(), json!(summary));
        cmd.insert("description".into(), json!(description));
        cmd.insert("category".into(), json!(category));
        cmd.insert(
            "tags".into(),
            json!(if tags.is_empty() {
                vec!["project".to_string()]
            } else {
                tags
            }),
        );
        cmd.insert("version".into(), json!("1.0.0"));
        cmd.insert("status".into(), json!("available"));
        cmd.insert("args".into(), json!(args));
        cmd.insert("flags".into(), json!(flags));
        cmd.insert(
            "handler".into(),
            json!({"type": "agent", "target": "agent.plugin"}),
        );
        cmd.insert("permissions".into(), json!({"approval": "none"}));
        cmd.insert("risk".into(), json!("low"));
        cmd.insert("executionMode".into(), json!("async"));
        cmd.insert(
            "output".into(),
            json!({"type": "markdown", "summary": format!("The agent answers using the project command /{name}.")}),
        );
        cmd.insert(
            "examples".into(),
            json!(if examples.is_empty() {
                vec![format!("/{name}")]
            } else {
                examples
            }),
        );
        cmd.insert("source".into(), json!("project"));
        cmd.insert("agentPrompt".into(), json!(prompt));
        commands.push(Value::Object(cmd));
    }
    (commands, errors)
}

fn load_project_commands(root: &Path) -> (Vec<Value>, Vec<String>) {
    let file = root.join(".black-eclipse").join("commands.json");
    let raw = match std::fs::read_to_string(&file) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return (Vec::new(), Vec::new()),
        Err(_) => {
            return (
                Vec::new(),
                vec![format!("could not read {}", file.display())],
            );
        }
    };
    match serde_json::from_str::<Value>(&raw) {
        Ok(value) => parse_project_command_pack(&value),
        Err(_) => (
            Vec::new(),
            vec![format!("{} is not valid JSON", file.display())],
        ),
    }
}

fn manifest_command(spec: &Value) -> Value {
    let mut obj = record(spec);
    obj.remove("agentPrompt");
    if !obj.contains_key("source") {
        obj.insert("source".into(), json!("builtin"));
    }
    let status = obj.get("status").and_then(Value::as_str).unwrap_or("");
    let handler_type = obj
        .get("handler")
        .and_then(|h| h.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("");
    obj.insert(
        "available".into(),
        json!(status == "available" && handler_type != "unsupported"),
    );
    Value::Object(obj)
}

async fn get_commands(headers: HeaderMap) -> Response {
    let root = std::env::current_dir().unwrap_or_default();
    let (project_commands, errors) = load_project_commands(&root);
    let mut all: Vec<&Value> = registry().iter().collect();
    all.extend(project_commands.iter());
    let commands: Vec<Value> = all.into_iter().map(manifest_command).collect();

    let stable = serde_json::to_string(&json!({
        "version": 1,
        "commands": commands,
        "errors": errors,
    }))
    .unwrap_or_else(|_| "{}".to_string());
    let digest = Sha256::digest(stable.as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    let etag = format!("\"{}\"", &hex[..32]);
    if headers
        .get(IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        == Some(etag.as_str())
    {
        let mut resp = Response::new(Body::empty());
        *resp.status_mut() = StatusCode::NOT_MODIFIED;
        resp.headers_mut()
            .insert(ETAG, HeaderValue::from_str(&etag).unwrap_or_else(|_| HeaderValue::from_static("\"\"")));
        return resp;
    }
    let body = serde_json::to_string(&json!({
        "version": 1,
        "generatedAt": iso_from_ms(now_ms()),
        "commands": commands,
        "errors": errors,
    }))
    .unwrap_or_else(|_| "{}".to_string());
    let mut resp = Response::new(Body::from(body));
    *resp.status_mut() = StatusCode::OK;
    let h = resp.headers_mut();
    h.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    h.insert(
        ETAG,
        HeaderValue::from_str(&etag).unwrap_or_else(|_| HeaderValue::from_static("\"\"")),
    );
    h.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_manifest_strips_prompt_and_marks_available() {
        let commands: Vec<Value> = registry().iter().map(manifest_command).collect();
        assert!(commands.len() > 40);
        let help = commands.iter().find(|c| c["name"] == "help").unwrap();
        assert_eq!(help["source"], "builtin");
        assert_eq!(help["available"], true);
        assert!(help.get("agentPrompt").is_none());
        // Every builtin exposes the manifest contract fields.
        for c in &commands {
            assert!(c.get("id").is_some());
            assert!(c.get("name").is_some());
            assert!(c.get("available").is_some());
        }
    }

    #[test]
    fn project_pack_validates_and_rejects_collisions_and_unknowns() {
        let pack = json!({
            "commands": [
                {
                    "name": "my-brief",
                    "summary": "Brief a stock",
                    "description": "Produce a quick brief",
                    "prompt": "Brief {{args}}",
                    "category": "research",
                    "aliases": ["mb", "help", "BAD"],
                    "args": [
                        {"name": "symbol", "type": "string", "required": true},
                        {"name": "style", "type": "enum", "values": ["short", "long"]}
                    ],
                    "flags": [{"name": "depth", "alias": "d", "type": "number", "default": 2}],
                    "examples": ["/my-brief AAPL"],
                    "tags": ["custom"]
                },
                {"name": "help", "summary": "x", "description": "x", "prompt": "x"},
                {"name": "Bad Name", "summary": "x", "description": "x", "prompt": "x"},
                {"name": "missing-prompt", "summary": "x", "description": "x", "category": "weird"}
            ]
        });
        let (commands, errors) = parse_project_command_pack(&pack);
        assert_eq!(commands.len(), 1);
        let c = &commands[0];
        assert_eq!(c["id"], "project.my-brief");
        assert_eq!(c["aliases"], json!(["mb"]));
        assert_eq!(c["handler"]["type"], "agent");
        assert_eq!(c["agentPrompt"], "Brief {{args}}");
        assert_eq!(c["args"][1]["values"], json!(["short", "long"]));
        assert_eq!(c["flags"][0]["alias"], "d");
        let manifest = manifest_command(c);
        assert!(manifest.get("agentPrompt").is_none());
        assert_eq!(manifest["source"], "project");
        assert_eq!(manifest["available"], true);
        assert!(errors.iter().any(|e| e.contains("alias `help` collides")));
        assert!(errors.iter().any(|e| e.contains("alias `BAD` is invalid")));
        assert!(errors.iter().any(|e| e.contains("name or alias collides")));
        assert!(errors.iter().any(|e| e.contains("name must match")));
        assert!(errors.iter().any(|e| e.contains("summary, description and prompt are required")));
    }

    #[test]
    fn project_pack_requires_commands_array_and_caps_at_fifty() {
        let (commands, errors) = parse_project_command_pack(&json!({"nope": []}));
        assert!(commands.is_empty());
        assert_eq!(errors, vec!["commands.json must have a commands[] array"]);
        let mut arr = Vec::new();
        for i in 0..55 {
            arr.push(json!({
                "name": format!("cmd-{i}"),
                "summary": "s",
                "description": "d",
                "prompt": "p"
            }));
        }
        let (commands, errors) = parse_project_command_pack(&json!({"commands": arr}));
        assert_eq!(commands.len(), 50);
        assert!(errors.iter().any(|e| e.contains("more than 50")));
    }
}
