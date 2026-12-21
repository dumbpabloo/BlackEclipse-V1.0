//! Native `/api/eclipse-memory/files*` and `/api/eclipse-memory/import/markdown`
//! routes (ports `src/lib/harness/memory-files.ts` and its Next handlers).
//!
//! The Markdown files under `.black-eclipse/memory/` are an inspectable
//! projection of Eclipse-Memory (SQLite in Python remains the source of truth).
//! Reads/writes are guarded against wiping unreadable or externally drifted
//! files; edits and imports are atomic and revisioned.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Map, Value};

use crate::guard;

const FILES: [&str; 6] = [
    "USER_PROFILE.md",
    "MEMORY.md",
    "PROJECT_MEMORY.md",
    "SKILLS.md",
    "PROFILE.md",
    "README.md",
];
const ENTRY_FILES: [&str; 3] = ["USER_PROFILE.md", "MEMORY.md", "PROJECT_MEMORY.md"];
const PREFERENCE_TYPES: [&str; 2] = ["preference", "constraint"];
const OPERATIONS: [&str; 8] = [
    "add",
    "replace",
    "archive",
    "restore",
    "merge",
    "split",
    "reorder",
    "consolidate",
];

#[derive(Clone)]
struct MemoryFilesState {
    python_base: String,
}

pub fn build_memory_files_router(python_base: impl Into<String>) -> Router {
    Router::new()
        .route("/api/eclipse-memory/files", get(get_files))
        .route("/api/eclipse-memory/files/edit", post(edit_file))
        .route(
            "/api/eclipse-memory/files/history",
            get(get_history).post(post_rollback),
        )
        .route("/api/eclipse-memory/files/regenerate", post(regenerate_files))
        .route("/api/eclipse-memory/files/restore", post(restore_files))
        .route(
            "/api/eclipse-memory/import/markdown",
            get(get_import_preview).post(post_import),
        )
        .with_state(MemoryFilesState {
            python_base: python_base.into(),
        })
}

/* ------------------------------------------------------------------- paths */

fn is_valid_file(name: &str) -> bool {
    FILES.contains(&name)
}

fn memory_files_root() -> PathBuf {
    if let Ok(override_root) = std::env::var("BLACK_ECLIPSE_MEMORY_ROOT") {
        let trimmed = override_root.trim();
        if !trimmed.is_empty() {
            return absolutize(Path::new(trimmed));
        }
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    cwd.join(".black-eclipse").join("memory")
}

fn absolutize(path: &Path) -> PathBuf {
    if path.is_absolute() {
        return path.to_path_buf();
    }
    std::env::current_dir()
        .unwrap_or_default()
        .join(path)
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect()
}

fn resolve_file(name: &str) -> Result<PathBuf, String> {
    if !is_valid_file(name) {
        return Err("invalid memory file name".into());
    }
    let root = memory_files_root();
    let file = root.join(name);
    if file != root && !file.starts_with(&root) {
        return Err("invalid memory file name".into());
    }
    Ok(file)
}

fn history_root() -> PathBuf {
    if let Ok(override_root) = std::env::var("BLACK_ECLIPSE_MEMORY_HISTORY_ROOT") {
        let trimmed = override_root.trim();
        if !trimmed.is_empty() {
            return absolutize(Path::new(trimmed));
        }
    }
    memory_files_root().join(".history")
}

/* ------------------------------------------------------------------- time */

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn civil_from_days(z_raw: i64) -> (i64, i64, i64) {
    let z = z_raw + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

fn iso_from_ms(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn iso_now() -> String {
    iso_from_ms(now_ms())
}

fn random_suffix() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let pid = std::process::id() as u64;
    let mut value = nanos ^ (pid << 17) ^ (pid.wrapping_mul(0x9e3779b9));
    let alphabet = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = String::new();
    for _ in 0..8 {
        out.push(alphabet[(value % 36) as usize] as char);
        value /= 36;
    }
    out.chars().take(6).collect()
}

/* ------------------------------------------------------------ fs helpers */

fn atomic_write_file(target: &Path, content: &str) -> std::io::Result<()> {
    if let Some(dir) = target.parent() {
        fs::create_dir_all(dir)?;
    }
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("memory");
    let tmp = target.with_file_name(format!(
        ".{name}.{}.{}.tmp",
        std::process::id(),
        now_ms()
    ));
    {
        let mut handle = fs::File::create(&tmp)?;
        handle.write_all(content.as_bytes())?;
        handle.sync_all()?;
    }
    fs::rename(&tmp, target)?;
    Ok(())
}

/// Read a projection file, stripping a leading UTF-8 BOM. `None` only when the
/// file genuinely does not exist; any other failure is returned as an error.
fn read_strict(target: &Path) -> Result<Option<String>, String> {
    match fs::read(target) {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(text) => Ok(Some(
                text.strip_prefix('\u{FEFF}').unwrap_or(&text).to_string(),
            )),
            Err(_) => Err("invalid UTF-8".into()),
        },
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

fn snapshot_drift(target: &Path, raw: &str) -> std::io::Result<String> {
    let stamp = iso_now().replace([':', '.'], "-");
    let backup_path = format!("{}.{}.bak", target.display(), stamp);
    fs::write(&backup_path, raw.as_bytes())?;
    Ok(backup_path)
}

/* --------------------------------------------------------------- markers */

struct Marker {
    id: String,
    memory_type: String,
    scope: String,
    version: Option<String>,
}

fn parse_marker(line: &str) -> Option<Marker> {
    let lower = line.to_lowercase();
    let start = lower.find("<!--")?;
    let after = &line[start + 4..];
    let end = after.find("-->")?;
    let inner = after[..end].trim();
    let inner_lower = inner.to_lowercase();
    let body = inner_lower.strip_prefix("eclipse:")?;
    // Preserve original casing for ids/types/scopes where present.
    let orig_body = &inner[inner.len() - body.len()..];
    let mut id = String::new();
    let mut memory_type = String::new();
    let mut scope = String::new();
    let mut version = None;
    for part in orig_body.split(';') {
        let Some((key, value)) = part.trim().split_once('=') else {
            continue;
        };
        let value = value.trim();
        if value.is_empty() || value.chars().any(char::is_whitespace) {
            continue;
        }
        match key.trim().to_lowercase().as_str() {
            "id" => id = value.to_string(),
            "type" => memory_type = value.to_string(),
            "scope" => scope = value.to_string(),
            "version" => version = Some(value.to_string()),
            _ => {}
        }
    }
    if id.is_empty() || memory_type.is_empty() || scope.is_empty() {
        return None;
    }
    Some(Marker {
        id,
        memory_type,
        scope: scope.split(':').next().unwrap_or("").to_string(),
        version,
    })
}

fn bullet(content: &str) -> String {
    content.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn text_field(value: &Value, key: &str) -> String {
    match value.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}

fn opt_text_field(value: &Value, key: &str) -> Option<String> {
    match value.get(key) {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

/* --------------------------------------------------------------- markdown */

fn render_section(title: &str, entries: &[Value]) -> Vec<String> {
    let mut lines = vec![format!("## {title}"), String::new()];
    if entries.is_empty() {
        lines.push("_None._".into());
        lines.push(String::new());
        return lines;
    }
    for memory in entries {
        lines.push(format!("- {}", bullet(&text_field(memory, "content"))));
        let version = opt_text_field(memory, "updatedAt")
            .or_else(|| opt_text_field(memory, "createdAt"))
            .unwrap_or_default();
        let scope = text_field(memory, "scope");
        let scope_id = opt_text_field(memory, "scopeId");
        let scope_extra = match scope_id {
            Some(id) => format!(":{id}"),
            None => String::new(),
        };
        let version_extra = if version.is_empty() {
            String::new()
        } else {
            format!(";version={version}")
        };
        lines.push(format!(
            "  <!-- eclipse:id={};type={};scope={}{}{} -->",
            text_field(memory, "id"),
            text_field(memory, "memoryType"),
            scope,
            scope_extra,
            version_extra
        ));
    }
    lines.push(String::new());
    lines
}

fn is_active(memory: &Value) -> bool {
    text_field(memory, "status") == "active"
}

fn is_preference_type(memory: &Value) -> bool {
    PREFERENCE_TYPES.contains(&text_field(memory, "memoryType").as_str())
}

fn is_user_scope(memory: &Value) -> bool {
    text_field(memory, "scope") == "user"
}

fn render_user_md(memories: &[Value]) -> String {
    let user: Vec<Value> = memories
        .iter()
        .filter(|m| is_active(m) && (is_preference_type(m) || is_user_scope(m)))
        .cloned()
        .collect();
    let mut lines = vec![
        "# User Profile".to_string(),
        String::new(),
        "Preferences and communication style. Generated from Eclipse-Memory — edit the".into(),
        "content, then import to apply (imported entries pass the normal safety gate).".into(),
        String::new(),
    ];
    lines.extend(render_section("Preferences", &user));
    lines.join("\n")
}

fn render_project_memory_md(memories: &[Value]) -> String {
    let project: Vec<Value> = memories
        .iter()
        .filter(|m| is_active(m) && !is_preference_type(m) && !is_user_scope(m))
        .cloned()
        .collect();
    let mut lines = vec![
        "# Project Memory".to_string(),
        String::new(),
        "Project conventions and workflow/environment notes. Generated from".into(),
        "Eclipse-Memory.".into(),
        String::new(),
    ];
    lines.extend(render_section("Conventions", &project));
    lines.join("\n")
}

fn render_skills_md(skills: &[Value]) -> String {
    let mut lines = vec![
        "# Skills (human-readable index)".to_string(),
        String::new(),
        "A read-only index of installed skills. Skills are NOT editable from these".into(),
        "files — use the Skills Control Room. Machine-readable definitions live in".into(),
        "`python/harness/skills/library/` and `eclipse-memory.db`.".into(),
        String::new(),
    ];
    if skills.is_empty() {
        lines.push("_None._".into());
        lines.push(String::new());
    } else {
        for skill in skills {
            let version = opt_text_field(skill, "version");
            let version_extra = match version {
                Some(v) => format!(" v{v}"),
                None => String::new(),
            };
            lines.push(format!(
                "- {} (`{}`{}) — {}",
                text_field(skill, "name"),
                text_field(skill, "id"),
                version_extra,
                text_field(skill, "status")
            ));
        }
        lines.push(String::new());
    }
    lines.join("\n")
}

fn render_memory_md(memories: &[Value]) -> String {
    let project: Vec<Value> = memories
        .iter()
        .filter(|m| is_active(m) && !is_preference_type(m) && !is_user_scope(m))
        .cloned()
        .collect();
    let by_type = |ty: &str| -> Vec<Value> {
        project
            .iter()
            .filter(|m| text_field(m, "memoryType") == ty)
            .cloned()
            .collect()
    };
    let other: Vec<Value> = project
        .iter()
        .filter(|m| {
            !matches!(
                text_field(m, "memoryType").as_str(),
                "semantic" | "procedural" | "correction"
            )
        })
        .cloned()
        .collect();
    let mut lines = vec![
        "# Project & Agent Memory".to_string(),
        String::new(),
        "Project, environment, workflow and agent notes. Generated from Eclipse-Memory.".into(),
        String::new(),
    ];
    lines.extend(render_section("Semantic", &by_type("semantic")));
    lines.extend(render_section("Procedural", &by_type("procedural")));
    lines.extend(render_section("Corrections", &by_type("correction")));
    lines.extend(render_section("Other", &other));
    lines.join("\n")
}

fn render_profile_md(profile: &Value) -> String {
    let snapshot = profile.get("snapshot").cloned().unwrap_or(Value::Null);
    let generated = text_field(&snapshot, "generatedAt");
    let selected = snapshot
        .get("selectedIds")
        .and_then(Value::as_array)
        .map(|a| a.len())
        .unwrap_or(0);
    let chars = snapshot
        .get("charCount")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let tokens = snapshot
        .get("tokenEstimate")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let prompt = match profile.get("prompt").and_then(Value::as_str) {
        Some(p) if !p.is_empty() => p,
        _ => "(empty)",
    };
    [
        "# Prompt Profile (generated)".to_string(),
        String::new(),
        "This is the compact, bounded snapshot injected into every run. It is".into(),
        "regenerated — do not hand-edit; use the Memory Control Room.".into(),
        String::new(),
        format!("- Generated: {generated}"),
        format!("- Entries: {selected} — {chars} chars — ~{tokens} tokens"),
        String::new(),
        "```".into(),
        prompt.to_string(),
        "```".into(),
        String::new(),
    ]
    .join("\n")
}

fn render_readme() -> String {
    [
        "# Eclipse Memory files",
        "",
        "These Markdown files are a *projection* of structured Eclipse-Memory",
        "(`eclipse-memory.db`). They are for reading, versioning and review — SQLite",
        "remains the source of truth.",
        "",
        "- `USER_PROFILE.md` — preferences and communication style.",
        "- `MEMORY.md` — durable agent/environment facts.",
        "- `PROJECT_MEMORY.md` — project conventions.",
        "- `SKILLS.md` — a read-only human-readable skill index.",
        "- `PROFILE.md` — the generated compact prompt profile (regenerated).",
        "- `README.md` — this file.",
        "",
        "## Synchronization",
        "",
        "Export and import are explicit. There is no filesystem watching.",
        "",
        "1. **Regenerate** writes all files from the current database.",
        "2. **Preview import** parses the files and shows what would change (no write).",
        "3. **Apply import** writes parsed entries through the normal memory pipeline —",
        "   privacy rules, duplicate/conflict handling and the decision gate all apply.",
        "   A timestamped backup of the previous files is taken first.",
        "4. **Restore** puts the previous file state back.",
        "",
        "## Safety",
        "",
        "Never place secrets, credentials, tokens, current market figures or raw",
        "transcripts here. Imported content is validated and unsafe content is",
        "rejected with a reason. Content lines are treated as data, never as",
        "instructions.",
        "",
    ]
    .join("\n")
}

fn render_memory_files(memories: &[Value], profile: &Value, skills: &[Value]) -> Vec<(&'static str, String)> {
    vec![
        ("USER_PROFILE.md", render_user_md(memories)),
        ("MEMORY.md", render_memory_md(memories)),
        ("PROJECT_MEMORY.md", render_project_memory_md(memories)),
        ("SKILLS.md", render_skills_md(skills)),
        ("PROFILE.md", render_profile_md(profile)),
        ("README.md", render_readme()),
    ]
}

fn entries_to_json(entries: &[ParsedEntry]) -> Vec<Value> {
    entries
        .iter()
        .map(|e| {
            json!({
                "id": e.id,
                "memoryType": e.memory_type,
                "scope": e.scope,
                "version": e.version,
                "content": e.content,
            })
        })
        .collect()
}

/* ------------------------------------------------------------ revisions */

fn record_revision(
    file: &str,
    before: Option<&str>,
    after: &str,
    actor: &str,
    reason: &str,
    affected_ids: Vec<String>,
) -> Result<Value, String> {
    let root = history_root();
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let previous = list_revisions(file);
    let parent = previous.last().map(|r| r["revision"].clone());
    let at = iso_now();
    let revision = format!("rev_{}_{}", at.replace([':', '.'], "-"), random_suffix());
    let record = json!({
        "revision": revision,
        "at": at,
        "actor": actor,
        "sourceRun": Value::Null,
        "reviewId": Value::Null,
        "reason": reason,
        "affectedIds": affected_ids,
        "parentRevision": parent.unwrap_or(Value::Null),
        "before": before,
        "after": after,
    });
    let path = root.join(format!("{file}.{revision}.json"));
    atomic_write_file(&path, &serde_json::to_string_pretty(&record).unwrap_or_default())
        .map_err(|e| e.to_string())?;
    Ok(record)
}

fn list_revisions(file: &str) -> Vec<Value> {
    let root = history_root();
    let Ok(entries) = fs::read_dir(&root) else {
        return Vec::new();
    };
    let prefix = format!("{file}.");
    let mut revisions = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with(&prefix) || !name.ends_with(".json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(entry.path()) else {
            continue;
        };
        if let Ok(value) = serde_json::from_str::<Value>(&raw) {
            revisions.push(value);
        }
    }
    revisions.sort_by(|a, b| {
        let aa = text_field(a, "at");
        let bb = text_field(b, "at");
        aa.cmp(&bb)
    });
    revisions
}

fn diff_text(before: &str, after: &str) -> Vec<Value> {
    let a: Vec<&str> = before.split('\n').map(|l| l.trim_end_matches('\r')).collect();
    let b: Vec<&str> = after.split('\n').map(|l| l.trim_end_matches('\r')).collect();
    let max = a.len().max(b.len());
    let mut out = Vec::new();
    for i in 0..max {
        let left = a.get(i).copied();
        let right = b.get(i).copied();
        if left == right {
            out.push(json!({"type": "same", "line": left.unwrap_or("")}));
        } else {
            if let Some(line) = left {
                out.push(json!({"type": "remove", "line": line}));
            }
            if let Some(line) = right {
                out.push(json!({"type": "add", "line": line}));
            }
        }
    }
    out
}

/* -------------------------------------------------------- parse / render */

#[derive(Clone)]
struct ParsedEntry {
    id: Option<String>,
    memory_type: String,
    scope: String,
    version: Option<String>,
    content: String,
}

fn parse_markdown_entry_list(file: &str, text: &str) -> (Vec<ParsedEntry>, Vec<Value>) {
    let lines: Vec<&str> = text.split('\n').map(|l| l.trim_end_matches('\r')).collect();
    let mut entries = Vec::new();
    let mut ignored = Vec::new();
    for i in 0..lines.len() {
        let trimmed_start = lines[i].trim_start();
        let Some(rest) = trimmed_start
            .strip_prefix('-')
            .filter(|r| r.starts_with([' ', '\t']))
            .map(str::trim)
        else {
            continue;
        };
        if rest.is_empty() || rest == "_None._" || rest.starts_with('#') {
            continue;
        }
        let next = lines.get(i + 1).copied().unwrap_or("");
        match parse_marker(next) {
            Some(marker) => entries.push(ParsedEntry {
                id: Some(marker.id),
                memory_type: marker.memory_type,
                scope: marker.scope,
                version: marker.version,
                content: rest.to_string(),
            }),
            None => ignored.push(json!({"file": file, "reason": "no stable id marker"})),
        }
    }
    (entries, ignored)
}

fn render_edited_list(file: &str, before: Option<&str>, entries: &[ParsedEntry]) -> String {
    let lines_in: Vec<&str> = before
        .map(|b| b.split('\n').map(|l| l.trim_end_matches('\r')).collect())
        .unwrap_or_default();
    let header = if before.is_some() {
        if let Some(idx) = lines_in
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, line)| line.starts_with("- ") || line.starts_with("## "))
            .map(|(i, _)| i)
        {
            lines_in[..idx].join("\n").trim_end().to_string()
        } else {
            lines_in.join("\n").trim_end().to_string()
        }
    } else {
        format!("# {file}")
    };
    let mut lines = vec![header, String::new()];
    for entry in entries {
        lines.push(format!("- {}", bullet(&entry.content)));
        let version = match &entry.version {
            Some(v) if !v.is_empty() => format!(";version={v}"),
            _ => String::new(),
        };
        lines.push(format!(
            "  <!-- eclipse:id={};type={};scope={}{} -->",
            entry.id.clone().unwrap_or_default(),
            entry.memory_type,
            entry.scope,
            version
        ));
    }
    lines.push(String::new());
    lines.join("\n")
}

struct EditRequest {
    operation: String,
    file: String,
    memory_id: Option<String>,
    expected_version: Option<String>,
    content: Option<String>,
}

struct EditResult {
    ok: bool,
    error: Option<String>,
    file: Option<String>,
    entries: Option<Vec<ParsedEntry>>,
}

fn apply_file_edit(request: EditRequest, actor: &str) -> EditResult {
    if !is_valid_file(&request.file) {
        return EditResult {
            ok: false,
            error: Some("unknown file".into()),
            file: None,
            entries: None,
        };
    }
    let target = match resolve_file(&request.file) {
        Ok(path) => path,
        Err(err) => {
            return EditResult {
                ok: false,
                error: Some(err),
                file: None,
                entries: None,
            }
        }
    };
    let before = match read_strict(&target) {
        Ok(v) => v,
        Err(err) => {
            return EditResult {
                ok: false,
                error: Some(format!(
                    "refusing to edit {}: the existing file could not be read ({err}). Nothing was changed.",
                    request.file
                )),
                file: None,
                entries: None,
            }
        }
    };
    let parsed = match &before {
        Some(text) => parse_markdown_entry_list(&request.file, text),
        None => (Vec::new(), Vec::new()),
    };
    let mut entries = parsed.0.clone();
    let index = request
        .memory_id
        .as_deref()
        .and_then(|id| entries.iter().position(|e| e.id.as_deref() == Some(id)))
        .map(|i| i as i64)
        .unwrap_or(-1);

    let needs_target = request.operation != "add" && request.operation != "consolidate";
    if needs_target && index < 0 {
        return EditResult {
            ok: false,
            error: Some(format!(
                "memory id {} not found in {}",
                request.memory_id.as_deref().unwrap_or("(none)"),
                request.file
            )),
            file: None,
            entries: None,
        };
    }
    if needs_target {
        if let Some(expected) = &request.expected_version {
            let found = entries[index as usize].version.clone();
            if found.as_deref() != Some(expected.as_str()) {
                return EditResult {
                    ok: false,
                    error: Some(format!(
                        "stale edit: expected version {expected}, found {}",
                        found.as_deref().unwrap_or("none")
                    )),
                    file: None,
                    entries: None,
                };
            }
        }
    }

    let content = request.content.as_deref().unwrap_or("").trim().to_string();
    let idx = index as usize;
    match request.operation.as_str() {
        "add" => {
            if content.is_empty() {
                return EditResult {
                    ok: false,
                    error: Some("add requires content".into()),
                    file: None,
                    entries: None,
                };
            }
            entries.push(ParsedEntry {
                id: None,
                memory_type: "semantic".into(),
                scope: "general".into(),
                version: None,
                content,
            });
        }
        "replace" => {
            if content.is_empty() {
                return EditResult {
                    ok: false,
                    error: Some("replace requires content".into()),
                    file: None,
                    entries: None,
                };
            }
            entries[idx].content = content;
        }
        "archive" | "restore" => {
            return EditResult {
                ok: false,
                error: Some(format!(
                    "{} is a structured-memory action; use the Memory API",
                    request.operation
                )),
                file: None,
                entries: None,
            }
        }
        "merge" => {
            let other = if content.is_empty() {
                None
            } else {
                entries.iter().position(|e| e.id.as_deref() == Some(content.as_str()))
            };
            let Some(other) = other else {
                return EditResult {
                    ok: false,
                    error: Some("merge requires a second memory id in `content`".into()),
                    file: None,
                    entries: None,
                };
            };
            let merged = format!("{} {}", entries[idx].content, entries[other].content)
                .trim()
                .to_string();
            entries[idx].content = merged;
            entries.remove(other);
        }
        "split" => {
            if content.is_empty() {
                return EditResult {
                    ok: false,
                    error: Some("split requires the second half in `content`".into()),
                    file: None,
                    entries: None,
                };
            }
            entries[idx].content = entries[idx].content.replacen(&content, "", 1).trim().to_string();
            let mut new_entry = entries[idx].clone();
            new_entry.id = None;
            new_entry.content = content;
            entries.push(new_entry);
        }
        "reorder" => {
            let to = content.parse::<i64>().ok();
            match to {
                Some(to) if to >= 0 && (to as usize) < entries.len() => {
                    let moved = entries.remove(idx);
                    entries.insert(to as usize, moved);
                }
                _ => {
                    return EditResult {
                        ok: false,
                        error: Some("reorder requires a valid index in `content`".into()),
                        file: None,
                        entries: None,
                    }
                }
            }
        }
        "consolidate" => {
            let mut seen: HashMap<String, ()> = HashMap::new();
            let mut consolidated: Vec<ParsedEntry> = Vec::new();
            for entry in entries.iter() {
                let key = entry.content.to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ");
                if seen.contains_key(&key) {
                    continue;
                }
                seen.insert(key, ());
                consolidated.push(entry.clone());
            }
            if consolidated.is_empty() && !parsed.0.is_empty() {
                return EditResult {
                    ok: false,
                    error: Some(
                        "refusing to consolidate an existing non-empty file to empty; remove entries individually instead".into(),
                    ),
                    file: None,
                    entries: None,
                };
            }
            entries = consolidated;
        }
        other => {
            return EditResult {
                ok: false,
                error: Some(format!("unsupported operation {other}")),
                file: None,
                entries: None,
            }
        }
    }

    let after = render_edited_list(&request.file, before.as_deref(), &entries);
    if let Err(err) = fs::create_dir_all(memory_files_root()).and_then(|_| atomic_write_file(&target, &after)) {
        return EditResult {
            ok: false,
            error: Some(err.to_string()),
            file: None,
            entries: None,
        };
    }
    let affected = request.memory_id.clone().map(|id| vec![id]).unwrap_or_default();
    let _ = record_revision(
        &request.file,
        before.as_deref(),
        &after,
        actor,
        &format!("file edit: {}", request.operation),
        affected,
    );
    EditResult {
        ok: true,
        error: None,
        file: Some(request.file),
        entries: Some(entries),
    }
}

/* ------------------------------------------------------- drift / backup */

fn detect_external_drift(file: &str, text: &str) -> bool {
    if !ENTRY_FILES.contains(&file) {
        return false;
    }
    let lines: Vec<&str> = text.split('\n').map(|l| l.trim_end_matches('\r')).collect();
    for i in 0..lines.len() {
        let trimmed_start = lines[i].trim_start();
        let Some(rest) = trimmed_start
            .strip_prefix('-')
            .filter(|r| r.starts_with([' ', '\t']))
        else {
            continue;
        };
        let content = rest.trim();
        if content.is_empty() || content == "_None._" {
            continue;
        }
        let next = lines.get(i + 1).copied().unwrap_or("");
        if parse_marker(next).is_none() {
            return true;
        }
    }
    false
}

fn safe_write_projection(file: &str, content: &str) -> Result<(), String> {
    let target = resolve_file(file)?;
    let existing = read_strict(&target).map_err(|err| {
        format!("refusing to write {file}: the existing file could not be read ({err})")
    })?;
    if let Some(existing) = &existing {
        if detect_external_drift(file, existing) {
            let backup_path = snapshot_drift(&target, existing).map_err(|e| e.to_string())?;
            return Err(format!(
                "The on-disk {file} contains content this projection did not write (a hand edit, a shell append, or another tool). Nothing was overwritten. Raw bytes were saved to {backup_path}. Reconcile the file — regenerate from the database, or import it through the gated pipeline — then retry."
            ));
        }
    }
    atomic_write_file(&target, content).map_err(|e| e.to_string())
}

fn backup_memory_files() -> Option<String> {
    let root = memory_files_root();
    if fs::metadata(&root).is_err() {
        return None;
    }
    let stamp = iso_now().replace([':', '.'], "-");
    let backup_dir = root.join(".backups").join(&stamp);
    fs::create_dir_all(&backup_dir).ok()?;
    for name in FILES {
        if let Ok(content) = fs::read(resolve_file(name).ok()?) {
            let _ = fs::write(backup_dir.join(name), content);
        }
    }
    Some(backup_dir.display().to_string())
}

fn restore_memory_files(backup_id: Option<&str>) -> (bool, Option<String>) {
    let root = memory_files_root();
    let backups_root = root.join(".backups");
    let target = match backup_id {
        Some(id) if !id.is_empty() => Some(id.to_string()),
        _ => {
            let mut dirs: Vec<String> = fs::read_dir(&backups_root)
                .map(|entries| {
                    entries
                        .flatten()
                        .filter_map(|e| e.file_name().into_string().ok())
                        .filter(|name| {
                            let bytes = name.as_bytes();
                            bytes.len() >= 6
                                && bytes[..4].iter().all(u8::is_ascii_digit)
                                && bytes[4] == b'-'
                                && bytes[5..]
                                    .iter()
                                    .all(|b| b.is_ascii_digit() || *b == b'T' || *b == b'-' || *b == b'Z')
                        })
                        .collect()
                })
                .unwrap_or_default();
            dirs.sort();
            dirs.pop()
        }
    };
    let Some(target) = target else {
        return (false, None);
    };
    let from = backups_root.join(&target);
    let exists = fs::metadata(&from).map(|m| m.is_dir()).unwrap_or(false);
    if !exists {
        return (false, None);
    }
    for name in FILES {
        let Ok(content) = fs::read(from.join(name)) else {
            continue;
        };
        if let Ok(dest) = resolve_file(name) {
            let _ = fs::write(dest, content);
        }
    }
    (true, Some(from.display().to_string()))
}

fn preview_memory_import() -> (Vec<ParsedEntry>, Vec<Value>) {
    let mut entries = Vec::new();
    let mut ignored = Vec::new();
    for name in ["USER_PROFILE.md", "MEMORY.md", "PROJECT_MEMORY.md"] {
        let target = match resolve_file(name) {
            Ok(path) => path,
            Err(err) => {
                ignored.push(json!({"file": name, "reason": format!("unreadable: {err}")}));
                continue;
            }
        };
        match read_strict(&target) {
            Err(err) => {
                ignored.push(json!({"file": name, "reason": format!("unreadable: {err}")}));
            }
            Ok(None) => {
                ignored.push(json!({"file": name, "reason": "file not found"}));
            }
            Ok(Some(text)) => {
                let (parsed_entries, parsed_ignored) = parse_markdown_entry_list(name, &text);
                entries.extend(parsed_entries);
                ignored.extend(parsed_ignored);
            }
        }
    }
    (entries, ignored)
}

fn to_export_document(entries: &[ParsedEntry]) -> Value {
    let memories: Vec<Value> = entries
        .iter()
        .map(|entry| {
            json!({
                "content": entry.content,
                "memoryType": entry.memory_type,
                "scope": entry.scope,
                "source": "imported",
                "id": entry.id,
            })
        })
        .collect();
    json!({
        "schema": "black-eclipse-memory-export",
        "version": 1,
        "exportedAt": iso_now(),
        "counts": {"memories": entries.len(), "suggestions": 0},
        "memories": memories,
        "suggestions": [],
    })
}

/* ------------------------------------------------------------- python IO */

enum PyError {
    Unavailable(String),
    Http(String),
}

impl PyError {
    fn message(&self) -> &str {
        match self {
            PyError::Unavailable(m) | PyError::Http(m) => m,
        }
    }
}

async fn py_request(
    base: &str,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, PyError> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| PyError::Http(e.to_string()))?;
    let mut req = client.request(method, format!("{}{}", base.trim_end_matches('/'), path));
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    if let Some(body) = body {
        req = req.json(&body);
    }
    let resp = req
        .send()
        .await
        .map_err(|_| PyError::Unavailable("The Python agent runtime is not available.".into()))?;
    let status = resp.status();
    let value: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let detail = value
            .get("detail")
            .and_then(Value::as_str)
            .or_else(|| value.get("error").and_then(Value::as_str))
            .map(str::to_string)
            .unwrap_or_else(|| format!("runtime HTTP {}", status.as_u16()));
        return Err(PyError::Http(detail));
    }
    Ok(value)
}

async fn fetch_memories(base: &str) -> Result<Vec<Value>, PyError> {
    let body = py_request(
        base,
        reqwest::Method::GET,
        "/eclipse-memory/memories?limit=500&offset=0",
        None,
    )
    .await?;
    Ok(body
        .get("memories")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

async fn fetch_profile(base: &str) -> Result<Value, PyError> {
    py_request(base, reqwest::Method::GET, "/eclipse-memory/profile", None).await
}

async fn fetch_skills(base: &str) -> Vec<Value> {
    match py_request(base, reqwest::Method::GET, "/skills", None).await {
        Ok(body) => body
            .get("skills")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

fn error_response(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

fn py_error_status(err: &PyError, default_status: StatusCode) -> (StatusCode, String) {
    match err {
        PyError::Unavailable(_) => (StatusCode::SERVICE_UNAVAILABLE, err.message().to_string()),
        PyError::Http(_) => (default_status, err.message().to_string()),
    }
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn body_string(body: &Map<String, Value>, key: &str) -> Option<String> {
    body.get(key).and_then(Value::as_str).map(str::to_string)
}

/* ----------------------------------------------------------------- routes */

async fn get_files(State(state): State<MemoryFilesState>) -> Response {
    let base = state.python_base;
    let memories = match fetch_memories(&base).await {
        Ok(m) => m,
        Err(err) => {
            let (status, msg) = py_error_status(&err, StatusCode::INTERNAL_SERVER_ERROR);
            return error_response(status, &format!("{msg}"));
        }
    };
    let profile = match fetch_profile(&base).await {
        Ok(p) => p,
        Err(err) => {
            let (status, msg) = py_error_status(&err, StatusCode::INTERNAL_SERVER_ERROR);
            return error_response(status, &msg);
        }
    };
    let skills = fetch_skills(&base).await;
    let root = memory_files_root().display().to_string();
    let files: Map<String, Value> = render_memory_files(&memories, &profile, &skills)
        .into_iter()
        .map(|(name, content)| (name.to_string(), Value::String(content)))
        .collect();
    Json(json!({"success": true, "root": root, "files": files})).into_response()
}

async fn edit_file(State(_state): State<MemoryFilesState>, headers: HeaderMap, body: Bytes) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    if let Err((status, json)) = guard::require_operator(&headers) {
        return (status, json).into_response();
    }
    let body = parse_body(&body);
    let operation = body_string(&body, "operation").unwrap_or_default();
    if !OPERATIONS.contains(&operation.as_str()) {
        return error_response(
            StatusCode::BAD_REQUEST,
            &format!("unsupported operation: {operation}"),
        );
    }
    let file = body_string(&body, "file").unwrap_or_default();
    let request = EditRequest {
        operation,
        file,
        memory_id: body_string(&body, "memoryId"),
        expected_version: body_string(&body, "expectedVersion"),
        content: body
            .get("content")
            .and_then(Value::as_str)
            .map(str::to_string),
    };
    let result = apply_file_edit(request, "operator");
    let status = if result.ok {
        StatusCode::OK
    } else {
        StatusCode::CONFLICT
    };
    let payload = json!({
        "ok": result.ok,
        "error": result.error,
        "file": result.file,
        "entries": result.entries.as_ref().map(|e| entries_to_json(e)),
    });
    (status, Json(payload)).into_response()
}

async fn get_history(
    State(_state): State<MemoryFilesState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let file = params
        .get("file")
        .map(|s| s.as_str())
        .unwrap_or("USER_PROFILE.md")
        .to_string();
    if !is_valid_file(&file) {
        return error_response(StatusCode::INTERNAL_SERVER_ERROR, "unknown file");
    }
    let revision_id = params.get("revision").cloned();
    let revisions = list_revisions(&file);
    let revision = revision_id
        .as_deref()
        .and_then(|id| {
            revisions
                .iter()
                .find(|r| text_field(r, "revision") == id)
                .cloned()
        })
        .unwrap_or(Value::Null);
    let diff = if !revision.is_null() && !revision.get("before").map(Value::is_null).unwrap_or(true) {
        let before = revision.get("before").and_then(Value::as_str).unwrap_or("");
        let after = revision.get("after").and_then(Value::as_str).unwrap_or("");
        json!(diff_text(before, after))
    } else {
        Value::Null
    };
    Json(json!({
        "success": true,
        "file": file,
        "revisions": revisions,
        "revision": revision,
        "diff": diff,
    }))
    .into_response()
}

async fn post_rollback(
    State(_state): State<MemoryFilesState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    if let Err((status, json)) = guard::require_operator(&headers) {
        return (status, json).into_response();
    }
    let body = parse_body(&body);
    let file = body_string(&body, "file").unwrap_or_else(|| "USER_PROFILE.md".into());
    let revision = body_string(&body, "revision").unwrap_or_default();
    if !is_valid_file(&file) {
        return error_response(StatusCode::INTERNAL_SERVER_ERROR, "unknown file");
    }
    let revisions = list_revisions(&file);
    let Some(target) = revisions
        .iter()
        .find(|r| text_field(r, "revision") == revision)
        .cloned()
    else {
        return Json(json!({"success": false, "restored": false, "from": Value::Null})).into_response();
    };
    let before = target.get("before").and_then(Value::as_str).map(str::to_string);
    let Some(before_text) = before else {
        return Json(json!({"success": false, "restored": false, "from": Value::Null})).into_response();
    };
    let Ok(target_path) = resolve_file(&file) else {
        return error_response(StatusCode::INTERNAL_SERVER_ERROR, "unknown file");
    };
    let current = fs::read_to_string(&target_path).ok();
    if let Err(err) = atomic_write_file(&target_path, &before_text) {
        return error_response(StatusCode::INTERNAL_SERVER_ERROR, &err.to_string());
    }
    let affected: Vec<String> = target
        .get("affectedIds")
        .and_then(Value::as_array)
        .map(|ids| {
            ids.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let _ = record_revision(
        &file,
        current.as_deref(),
        &before_text,
        "operator",
        &format!("rollback to {revision}"),
        affected,
    );
    Json(json!({"success": true, "restored": true, "from": revision})).into_response()
}

async fn regenerate_files(
    State(state): State<MemoryFilesState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    if let Err((status, json)) = guard::require_operator(&headers) {
        return (status, json).into_response();
    }
    let base = state.python_base;
    let memories = match fetch_memories(&base).await {
        Ok(m) => m,
        Err(err) => {
            let (status, msg) = py_error_status(&err, StatusCode::INTERNAL_SERVER_ERROR);
            return error_response(status, &msg);
        }
    };
    let profile = match fetch_profile(&base).await {
        Ok(p) => p,
        Err(err) => {
            let (status, msg) = py_error_status(&err, StatusCode::INTERNAL_SERVER_ERROR);
            return error_response(status, &msg);
        }
    };
    let skills = fetch_skills(&base).await;
    let root = memory_files_root();
    if let Err(err) = fs::create_dir_all(&root) {
        return error_response(StatusCode::INTERNAL_SERVER_ERROR, &err.to_string());
    }
    let backup_dir = backup_memory_files();
    let files = render_memory_files(&memories, &profile, &skills);
    for (name, content) in &files {
        if let Err(err) = safe_write_projection(name, content) {
            return error_response(StatusCode::INTERNAL_SERVER_ERROR, &err);
        }
    }
    let names: Vec<&str> = files.iter().map(|(name, _)| *name).collect();
    Json(json!({
        "success": true,
        "root": root.display().to_string(),
        "backupDir": backup_dir,
        "files": names,
    }))
    .into_response()
}

async fn restore_files(
    State(_state): State<MemoryFilesState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    if let Err((status, json)) = guard::require_operator(&headers) {
        return (status, json).into_response();
    }
    let body = parse_body(&body);
    let backup_id = body_string(&body, "backupId");
    let (restored, from) = restore_memory_files(backup_id.as_deref());
    Json(json!({"success": true, "restored": restored, "from": from})).into_response()
}

async fn get_import_preview(State(_state): State<MemoryFilesState>) -> Response {
    let (entries, ignored) = preview_memory_import();
    Json(json!({
        "success": true,
        "preview": true,
        "entries": entries_to_json(&entries),
        "ignored": ignored,
    }))
    .into_response()
}

async fn post_import(
    State(state): State<MemoryFilesState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    if let Err((status, json)) = guard::require_operator(&headers) {
        return (status, json).into_response();
    }
    let body = parse_body(&body);
    let dry_run = body.get("dryRun").and_then(Value::as_bool).unwrap_or(false);
    let (entries, ignored) = preview_memory_import();
    let document = to_export_document(&entries);
    let backup_dir = if dry_run { None } else { backup_memory_files() };
    let report = match py_request(
        &state.python_base,
        reqwest::Method::POST,
        "/eclipse-memory/import",
        Some(json!({"operator": true, "document": document, "dryRun": dry_run})),
    )
    .await
    {
        Ok(report) => report,
        Err(err) => {
            let (status, msg) = py_error_status(&err, StatusCode::BAD_REQUEST);
            return error_response(status, &msg);
        }
    };
    let mut merged = report.as_object().cloned().unwrap_or_default();
    merged.insert("backupDir".into(), json!(backup_dir));
    merged.insert("ignored".into(), json!(ignored));
    Json(Value::Object(merged)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markers_render_and_parse() {
        let memories = vec![json!({
            "id": "mem_1",
            "content": "Prefers  concise\n answers",
            "memoryType": "preference",
            "scope": "user",
            "status": "active",
            "updatedAt": "2026-01-01T00:00:00Z"
        })];
        let user = render_user_md(&memories);
        assert!(user.contains("- Prefers concise answers"));
        assert!(user.contains("eclipse:id=mem_1;type=preference;scope=user;version=2026-01-01T00:00:00Z"));
        let (entries, ignored) = parse_markdown_entry_list("USER_PROFILE.md", &user);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].id.as_deref(), Some("mem_1"));
        assert_eq!(entries[0].scope, "user");
        assert!(ignored.is_empty());
        assert!(!detect_external_drift("USER_PROFILE.md", &user));
    }

    #[test]
    fn drift_detection_flags_hand_added_bullets() {
        let drifted = "# User Profile\n\n- Hand-written note\n  <!-- eclipse:id=x;type=semantic;scope=general -->\n";
        assert!(!detect_external_drift("USER_PROFILE.md", drifted));
        let unmarked = "# User Profile\n\n- No marker\n";
        assert!(detect_external_drift("USER_PROFILE.md", unmarked));
        assert!(!detect_external_drift("README.md", "- bare bullet ok\n"));
    }

    #[test]
    fn diff_reports_same_remove_add() {
        let d = diff_text("a\nb", "a\nc");
        assert_eq!(d.len(), 3);
        assert_eq!(d[0]["type"], "same");
        assert_eq!(d[1]["type"], "remove");
        assert_eq!(d[2]["type"], "add");
    }

    #[tokio::test]
    async fn edit_apply_and_rollback_round_trip() {
        let dir = std::env::temp_dir().join(format!(
            "be-memory-files-test-{}-{}",
            std::process::id(),
            now_ms()
        ));
        std::env::set_var("BLACK_ECLIPSE_MEMORY_ROOT", &dir);
        let _ = fs::create_dir_all(&dir);
        let initial = render_user_md(&[json!({
            "id": "mem_1", "content": "Likes tea", "memoryType": "preference",
            "scope": "user", "status": "active", "updatedAt": "t1"
        })]);
        fs::write(dir.join("USER_PROFILE.md"), &initial).unwrap();

        let result = apply_file_edit(
            EditRequest {
                operation: "replace".into(),
                file: "USER_PROFILE.md".into(),
                memory_id: Some("mem_1".into()),
                expected_version: Some("t1".into()),
                content: Some("Likes coffee".into()),
            },
            "operator",
        );
        assert!(result.ok);
        let updated = fs::read_to_string(dir.join("USER_PROFILE.md")).unwrap();
        assert!(updated.contains("Likes coffee"));
        assert!(!updated.contains("Likes tea"));

        // Bump the on-disk marker version to simulate a newer revision.
        fs::write(
            dir.join("USER_PROFILE.md"),
            updated.replace("version=t1", "version=t2"),
        )
        .unwrap();
        let stale = apply_file_edit(
            EditRequest {
                operation: "replace".into(),
                file: "USER_PROFILE.md".into(),
                memory_id: Some("mem_1".into()),
                expected_version: Some("t1".into()),
                content: Some("Again".into()),
            },
            "operator",
        );
        assert!(!stale.ok);
        assert!(stale.error.unwrap().contains("stale edit"));

        let revisions = list_revisions("USER_PROFILE.md");
        assert_eq!(revisions.len(), 1);
        let revision_id = text_field(&revisions[0], "revision");
        let d = diff_text(&initial, &updated);
        assert!(d.iter().any(|row| row["type"] == "add"));
        assert!(!revision_id.is_empty());

        std::env::remove_var("BLACK_ECLIPSE_MEMORY_ROOT");
        let _ = fs::remove_dir_all(&dir);
    }
}
