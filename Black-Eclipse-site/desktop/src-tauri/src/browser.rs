//! Native in-app browser views.
//!
//! Each browser tab is a Tauri child webview (multiwebview) owned by the Rust
//! shell. The React toolbar measures its placeholder and sends `be-browser`
//! events with bounds; this module creates/positions the native page and emits
//! `be-browser-state` back to the main webview.
//!
//! Security boundary: browser webviews are labelled `be-browser-<id>` and are
//! NOT listed in `capabilities/default.json`, so remote pages receive no Tauri
//! IPC permissions and no init script. Navigation is restricted to http(s)
//! without embedded credentials; permissions are denied by default; popups are
//! denied and reported to the app as new-tab requests.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::webview::{
    DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewBuilder,
};
use tauri::{
    AppHandle, Emitter, Listener, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl,
    Wry,
};

const EVENT_IN: &str = "be-browser";
const EVENT_STATE: &str = "be-browser-state";
const EVENT_NEW_TAB: &str = "be-browser-new-tab";
const EVENT_DOWNLOAD: &str = "be-browser-download";
const MAIN_WINDOW: &str = "main";

struct Entry {
    webview: Webview<Wry>,
    url: String,
    title: String,
    loading: bool,
}

#[derive(Default)]
pub struct BrowserState {
    entries: Mutex<HashMap<String, Entry>>,
    tx: Mutex<Option<Sender<Value>>>,
}

#[derive(Clone, Copy)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
}

impl Bounds {
    fn from_value(value: &Value) -> Self {
        let num = |key: &str, fallback: f64| -> f64 {
            value
                .get(key)
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite())
                .unwrap_or(fallback)
        };
        Self {
            x: num("x", 0.0).clamp(-20_000.0, 20_000.0),
            y: num("y", 0.0).clamp(-20_000.0, 20_000.0),
            width: num("width", 1.0).clamp(1.0, 16_000.0),
            height: num("height", 1.0).clamp(1.0, 16_000.0),
            visible: value
                .get("visible")
                .and_then(Value::as_bool)
                .unwrap_or(true),
        }
    }
}

/// Register the `be-browser` listener and the worker thread that owns native
/// view creation. Commands run off the main thread because WebView2 child
/// creation deadlocks when called synchronously from an event handler.
pub fn install(app: &AppHandle) {
    let (tx, rx) = mpsc::channel::<Value>();
    if let Ok(mut slot) = app.state::<BrowserState>().tx.lock() {
        *slot = Some(tx);
    }
    let worker_app = app.clone();
    std::thread::spawn(move || {
        while let Ok(value) = rx.recv() {
            handle_command(&worker_app, value);
        }
    });
    let event_app = app.clone();
    app.listen(EVENT_IN, move |event| {
        let Ok(value) = serde_json::from_str::<Value>(event.payload()) else {
            return;
        };
        let sent = {
            let state = event_app.state::<BrowserState>();
            state
                .tx
                .lock()
                .ok()
                .and_then(|slot| slot.as_ref().map(|tx| tx.send(value).is_ok()))
                .unwrap_or(false)
        };
        let _ = sent;
    });
}

fn view_label(id: &str) -> String {
    format!("be-browser-{id}")
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Only plain http(s) pages with a host and no embedded credentials may load.
fn parse_web_url(raw: &str) -> Option<Url> {
    let url = Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    if url.host_str().is_none() {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    Some(url)
}

fn is_web_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
}

fn download_name(raw_url: &str) -> String {
    let from_path = Url::parse(raw_url)
        .ok()
        .and_then(|url| {
            url.path_segments()
                .and_then(|segments| segments.last().map(str::to_string))
        })
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "download".to_string());
    crate::sanitise_file_name(&from_path)
}

fn update_entry<F: FnOnce(&mut Entry)>(app: &AppHandle, id: &str, change: F) {
    let state = app.state::<BrowserState>();
    if let Ok(mut entries) = state.entries.lock() {
        if let Some(entry) = entries.get_mut(id) {
            change(entry);
        }
    };
}

fn emit_state(app: &AppHandle, id: &str) {
    let state = app.state::<BrowserState>();
    let payload = match state.entries.lock() {
        Ok(entries) => entries.get(id).map(|entry| {
            json!({
                "id": id,
                "url": entry.url,
                "title": entry.title,
                "loading": entry.loading,
                "ready": entry.url != "about:blank",
            })
        }),
        Err(_) => None,
    };
    if let Some(payload) = payload {
        let _ = app.emit_to(MAIN_WINDOW, EVENT_STATE, payload);
    }
}

fn get_webview(app: &AppHandle, id: &str) -> Option<Webview<Wry>> {
    let state = app.state::<BrowserState>();
    let guard = state.entries.lock().ok();
    guard.and_then(|entries| entries.get(id).map(|entry| entry.webview.clone()))
}

fn apply_bounds(webview: &Webview<Wry>, bounds: Bounds) {
    let _ = webview.set_position(LogicalPosition::new(bounds.x, bounds.y));
    let _ = webview.set_size(LogicalSize::new(bounds.width, bounds.height));
    if bounds.visible {
        let _ = webview.show();
    } else {
        let _ = webview.hide();
    }
}

fn handle_command(app: &AppHandle, value: Value) {
    let Some(action) = value.get("action").and_then(Value::as_str) else {
        return;
    };
    if action == "hide-all" {
        // The main app page reloaded: destroy every native view so no stale
        // browser surface stays resident (each hidden child webview keeps its
        // own renderer process alive). Tabs reopen their own view by id when
        // visited, so this releases the memory without losing tab state.
        let state = app.state::<BrowserState>();
        let entries: Vec<Entry> = match state.entries.lock() {
            Ok(mut map) => map.drain().map(|(_, entry)| entry).collect(),
            Err(_) => Vec::new(),
        };
        for entry in entries {
            let _ = entry.webview.close();
        }
        return;
    }
    let Some(id) = value.get("id").and_then(Value::as_str) else {
        return;
    };
    if !valid_id(id) {
        crate::log_line("[browser] refused invalid view id");
        return;
    }
    match action {
        "open" => {
            let Some(raw_url) = value.get("url").and_then(Value::as_str) else {
                return;
            };
            let Some(url) = parse_web_url(raw_url) else {
                crate::log_line("[browser] refused non-web URL");
                let _ = app.emit_to(
                    MAIN_WINDOW,
                    EVENT_STATE,
                    json!({ "id": id, "error": "Only http(s) addresses can open here." }),
                );
                return;
            };
            let bounds = Bounds::from_value(&value);
            let focus = value.get("focus").and_then(Value::as_bool).unwrap_or(false);
            if let Some(webview) = get_webview(app, id) {
                // Existing view: only coordinate its rectangle/visibility. A
                // re-shown tab must keep its live page and history; navigation
                // is an explicit `navigate` command from the address bar.
                apply_bounds(&webview, bounds);
                if focus && bounds.visible {
                    let _ = webview.set_focus();
                }
                return;
            }
            create_view(app, id, url, bounds, focus);
        }
        "bounds" => {
            let bounds = Bounds::from_value(&value);
            if let Some(webview) = get_webview(app, id) {
                apply_bounds(&webview, bounds);
            }
        }
        "navigate" => {
            let Some(url) = value
                .get("url")
                .and_then(Value::as_str)
                .and_then(parse_web_url)
            else {
                return;
            };
            if let Some(webview) = get_webview(app, id) {
                let url_string = url.as_str().to_string();
                update_entry(app, id, |entry| {
                    entry.url = url_string.clone();
                    entry.loading = true;
                });
                let _ = webview.navigate(url);
                emit_state(app, id);
            }
        }
        "back" => {
            if let Some(webview) = get_webview(app, id) {
                let _ = webview.eval("history.back()");
            }
        }
        "forward" => {
            if let Some(webview) = get_webview(app, id) {
                let _ = webview.eval("history.forward()");
            }
        }
        "reload" => {
            if let Some(webview) = get_webview(app, id) {
                update_entry(app, id, |entry| entry.loading = true);
                let _ = webview.reload();
                emit_state(app, id);
            }
        }
        "stop" => {
            if let Some(webview) = get_webview(app, id) {
                let _ = webview.eval("window.stop()");
            }
        }
        "focus" => {
            if let Some(webview) = get_webview(app, id) {
                let _ = webview.set_focus();
            }
        }
        "close" => {
            let removed = app
                .state::<BrowserState>()
                .entries
                .lock()
                .ok()
                .and_then(|mut entries| entries.remove(id));
            if let Some(entry) = removed {
                let _ = entry.webview.close();
            }
        }
        _ => {}
    }
}

fn create_view(app: &AppHandle, id: &str, url: Url, bounds: Bounds, focus: bool) {
    let Some(window) = app.get_window(MAIN_WINDOW) else {
        return;
    };
    let label = view_label(id);
    if app.get_webview(&label).is_some() {
        if let Some(webview) = get_webview(app, id) {
            apply_bounds(&webview, bounds);
        }
        return;
    }

    let app_title = app.clone();
    let id_title = id.to_string();
    let app_load = app.clone();
    let id_load = id.to_string();
    let app_new = app.clone();
    let id_new = id.to_string();
    let app_download = app.clone();
    let id_download = id.to_string();

    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url.clone()))
        .devtools(cfg!(debug_assertions))
        .focused(false)
        .zoom_hotkeys_enabled(true)
        .on_navigation(is_web_url)
        .on_new_window(move |target, _features| {
            if is_web_url(&target) {
                let _ = app_new.emit_to(
                    MAIN_WINDOW,
                    EVENT_NEW_TAB,
                    json!({ "id": id_new, "url": target.as_str() }),
                );
            }
            NewWindowResponse::Deny
        })
        .on_document_title_changed(move |_webview, title| {
            let next = title.trim().to_string();
            update_entry(&app_title, &id_title, |entry| entry.title = next);
            emit_state(&app_title, &id_title);
        })
        .on_page_load(move |_webview, payload| {
            let target = payload.url().as_str().to_string();
            let finished = matches!(payload.event(), PageLoadEvent::Finished);
            update_entry(&app_load, &id_load, |entry| {
                entry.url = target;
                entry.loading = !finished;
            });
            emit_state(&app_load, &id_load);
        })
        .on_permission_request(|_webview, _kind| PermissionResponse::Deny)
        .on_download(move |_webview, event| match event {
            DownloadEvent::Requested { url, destination } => {
                let name = download_name(url.as_str());
                if let Ok(dir) = app_download.path().download_dir() {
                    let _ = std::fs::create_dir_all(&dir);
                    *destination = unique_download_path(&dir, &name);
                }
                let _ = app_download.emit_to(
                    MAIN_WINDOW,
                    EVENT_DOWNLOAD,
                    json!({ "id": id_download, "url": url.as_str(), "name": name, "state": "started" }),
                );
                true
            }
            DownloadEvent::Finished { url, path, success } => {
                let _ = app_download.emit_to(
                    MAIN_WINDOW,
                    EVENT_DOWNLOAD,
                    json!({
                        "id": id_download,
                        "url": url.as_str(),
                        "path": path.as_ref().map(|p| p.to_string_lossy().to_string()),
                        "success": success,
                        "state": "finished"
                    }),
                );
                true
            }
            _ => true,
        });

    let webview = match window.add_child(
        builder,
        LogicalPosition::new(bounds.x, bounds.y),
        LogicalSize::new(bounds.width, bounds.height),
    ) {
        Ok(webview) => webview,
        Err(err) => {
            crate::log_line(&format!("[browser] could not create view: {err}"));
            let _ = app.emit_to(
                MAIN_WINDOW,
                EVENT_STATE,
                json!({ "id": id, "error": "The page view could not be created." }),
            );
            return;
        }
    };
    apply_bounds(&webview, bounds);
    if focus && bounds.visible {
        let _ = webview.set_focus();
    }

    let state = app.state::<BrowserState>();
    let inserted = match state.entries.lock() {
        Ok(mut entries) => {
            entries.insert(
                id.to_string(),
                Entry {
                    webview,
                    url: url.as_str().to_string(),
                    title: String::new(),
                    loading: true,
                },
            );
            true
        }
        Err(_) => false,
    };
    let _ = inserted;
    emit_state(app, id);
}

fn unique_download_path(dir: &Path, name: &str) -> PathBuf {
    let mut target = dir.join(name);
    if !target.exists() {
        return target;
    }
    let base = Path::new(name);
    let stem = base
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("download");
    let suffix = base
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| format!(".{s}"))
        .unwrap_or_default();
    for index in 2..1000 {
        target = dir.join(format!("{stem} ({index}){suffix}"));
        if !target.exists() {
            break;
        }
    }
    target
}

#[cfg(test)]
mod tests {
    use super::{download_name, is_web_url, parse_web_url, unique_download_path, valid_id};

    #[test]
    fn only_plain_http_urls_are_allowed() {
        assert!(parse_web_url("https://example.com/path").is_some());
        assert!(parse_web_url("http://127.0.0.1:3000/").is_some());
        assert!(parse_web_url("file:///C:/Windows/win.ini").is_none());
        assert!(parse_web_url("javascript:alert(1)").is_none());
        assert!(parse_web_url("data:text/html,hi").is_none());
        assert!(parse_web_url("tauri://localhost/").is_none());
        assert!(parse_web_url("https://user:pass@example.com/").is_none());
        assert!(is_web_url(&parse_web_url("https://example.com/").unwrap()));
    }

    #[test]
    fn view_ids_cannot_break_the_label_or_capability_boundary() {
        assert!(valid_id("dt_abc-123"));
        assert!(!valid_id(""));
        assert!(!valid_id("../main"));
        assert!(!valid_id("a b"));
        assert!(!valid_id(&"x".repeat(81)));
    }

    #[test]
    fn download_names_are_sanitised_and_never_escape() {
        let name = download_name("https://example.com/files/report.pdf");
        assert_eq!(name, "report.pdf");
        let evil = download_name("https://example.com/%2e%2e%2f%2e%2e%2fevil.exe");
        assert!(!evil.contains(".."));
        assert!(!evil.contains('/') && !evil.contains('\\'));
    }

    #[test]
    fn duplicate_downloads_get_a_numbered_path() {
        let dir = std::env::temp_dir().join(format!("be-browser-dl-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let first = unique_download_path(&dir, "report.pdf");
        std::fs::write(&first, b"x").unwrap();
        let second = unique_download_path(&dir, "report.pdf");
        assert_eq!(second.file_name().unwrap(), "report (2).pdf");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
