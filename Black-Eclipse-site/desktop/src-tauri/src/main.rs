#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Black Eclipse — native shell.
//!
//! Scope: a WebView2 window and the lifecycle of ONE child process (the Node
//! server bootstrap in `scripts/desktop-server.js`). The Next server already
//! supervises the Python harness, so this shell deliberately knows nothing
//! about Python.
//!
//! Origin: the window loads `http://127.0.0.1:3100`. Loopback is already a
//! secure context, so notifications, camera and microphone keep working
//! without the TLS reverse proxy the browser path uses.
//!
//! The browser front door (`npm run dev`, `npm start`, `black eclipse`,
//! `start-eclipse.vbs`) is untouched by this crate.

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Listener, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

mod browser;

/// Stable channel port.
const APP_PORT: u16 = 3100;

/// Dev channel port. Both ports are listed in `capabilities/default.json`, so
/// notifications work in either window; other ports do not.
const DEV_PORT: u16 = 3101;

/// `BE_DESKTOP_PORT` lets a test (or an operator) move both the bootstrap and
/// the window together; without it the shell and the bootstrap could disagree.
fn app_port() -> u16 {
    std::env::var("BE_DESKTOP_PORT")
        .ok()
        .and_then(|v| v.trim().parse::<u16>().ok())
        .unwrap_or(APP_PORT)
}

/// Escapes the app's `X-Frame-Options`/CSP concerns: the splash is local
/// bundled HTML served over Tauri's own asset protocol.
const SPLASH: &str = "index.html";

/// The one document the shell owns when the app cannot be shown.
///
/// Captured from the built window in `build_window`, because the Tauri asset
/// origin differs by platform (`tauri://localhost` vs `tauri.localhost`). This
/// fallback is only used if the capture fails.
fn default_splash_url() -> tauri::Url {
    #[cfg(windows)]
    let raw = "http://tauri.localhost/";
    #[cfg(not(windows))]
    let raw = "tauri://localhost/";
    tauri::Url::parse(raw).expect("static splash URL")
}

/// True for the splash served by Tauri's asset protocol. A failure here must be
/// ignored: bouncing off the fallback would only loop.
fn is_bundled_asset(url: &tauri::Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

/// True for the local Next server this shell is allowed to show. Everything
/// else is not a document we can brand, so navigation is handed to the OS.
fn is_app_origin(url: &tauri::Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    let loopback = matches!(url.host_str(), Some("127.0.0.1") | Some("localhost") | Some("::1"));
    loopback && url.port() == Some(app_port())
}

/// Why the window fell back to the offline screen. Kept small and closed so the
/// splash can own one piece of copy per case instead of echoing a WebView2
/// error name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OfflineReason {
    /// The loopback server is down, restarting, or refusing connections.
    LocalService,
    /// The machine has no network and a remote page was attempted.
    Offline,
    Timeout,
    Other,
}

impl OfflineReason {
    fn key(self) -> &'static str {
        match self {
            Self::LocalService => "local",
            Self::Offline => "offline",
            Self::Timeout => "timeout",
            Self::Other => "other",
        }
    }
}

/// Map a WebView2 `COREWEBVIEW2_WEB_ERROR_STATUS` integer to our closed reason
/// set. The numbers are the stable WebView2 enum values (see
/// `webview2-com-sys`); using integers keeps this pure and testable without the
/// COM types.
fn reason_for_failure(failed_url_is_local: bool, status_code: i32) -> OfflineReason {
    if failed_url_is_local {
        // A loopback failure is the local service, never the internet.
        return OfflineReason::LocalService;
    }
    match status_code {
        7 => OfflineReason::Timeout,                            // TIMEOUT
        11 | 12 | 13 => OfflineReason::Offline,                 // DISCONNECTED | CANNOT_CONNECT | HOST_NAME_NOT_RESOLVED
        6 | 9 | 10 => OfflineReason::LocalService,              // SERVER_UNREACHABLE | CONNECTION_ABORTED | CONNECTION_RESET
        _ => OfflineReason::Other,
    }
}

/// Show the branded fallback. Called from WebView2's NavigationCompleted
/// callback, so the actual navigation is deferred: re-entering WebView2 from
/// inside its own COM callback is exactly the reentrancy its threading model
/// warns about.
fn show_offline_screen(app: &AppHandle, reason: OfflineReason, detail: &str) {
    let handle = app.clone();
    let detail = detail.to_string();
    std::thread::spawn(move || {
        // Let the failing callback return first.
        std::thread::sleep(Duration::from_millis(40));
        let state = handle.state::<AppState>();
        let mut target = state
            .splash_url
            .lock()
            .ok()
            .and_then(|url| url.clone())
            .unwrap_or_else(default_splash_url);
        let _ = target.set_fragment(Some(&format!("offline={}", reason.key())));
        log_line(&format!(
            "[shell] navigation failed ({}): {detail} -> branded offline screen",
            reason.key()
        ));
        if let Some(win) = handle.get_webview_window("main") {
            let _ = win.navigate(target);
        }
        // The splash needs a moment to load; after that a later failure can be
        // caught again (a permanently broken environment must still be
        // recoverable, not one-shot).
        std::thread::sleep(Duration::from_secs(3));
        state.recovering.store(false, Ordering::SeqCst);
    });
}

/// Decide whether a completed navigation failed in a way the shell must replace.
/// Pure enough to unit test: the COM layer only extracts the two inputs.
fn recover_from_navigation(app: &AppHandle, source: &str, status_code: i32) {
    // The initial WebView `about:blank` navigation can be cancelled/failed when
    // the shell immediately navigates to the real app URL. It is not a server
    // failure and must never replace the app with the offline splash.
    let trimmed = source.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("about:blank") {
        return;
    }
    let parsed = tauri::Url::parse(source).ok();
    if let Some(url) = parsed.as_ref() {
        if is_bundled_asset(url) {
            // The fallback itself failed (or is still loading): never loop.
            return;
        }
    }
    let local = parsed.as_ref().map(is_app_origin).unwrap_or(false);
    let state = app.state::<AppState>();
    if state.recovering.swap(true, Ordering::SeqCst) {
        return;
    }
    let reason = reason_for_failure(local, status_code);
    show_offline_screen(app, reason, source);
}

/// Intercept WebView2's failed navigations on Windows.
///
/// This is the fix for the Microsoft-branded "can't reach this page" document:
/// the handler fires the moment the failure completes, then sends the window
/// back to the bundled splash with a reason fragment the splash renders in
/// brand. Without it the failed navigation is a page the shell did not author
/// and cannot restyle.
#[cfg(windows)]
fn install_offline_guard(app: &AppHandle, win: &WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_ERROR_STATUS;
    use webview2_com::{take_pwstr, NavigationCompletedEventHandler};
    use windows_core::{BOOL, PWSTR};

    let handle = app.clone();
    let result = win.with_webview(move |platform| {
        let controller = platform.controller();
        let webview = match unsafe { controller.CoreWebView2() } {
            Ok(webview) => webview,
            Err(err) => {
                log_line(&format!("[shell] offline guard: no core webview ({err})"));
                return;
            }
        };
        let app_for_callback = handle.clone();
        let handler = NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else {
                return Ok(());
            };
            let mut success = BOOL(0);
            if unsafe { args.IsSuccess(&mut success) }.is_err() || success.as_bool() {
                return Ok(());
            }
            let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
            let _ = unsafe { args.WebErrorStatus(&mut status) };
            let mut raw = PWSTR::null();
            let source = match unsafe { sender.Source(&mut raw) } {
                Ok(()) => take_pwstr(raw),
                Err(_) => String::new(),
            };
            recover_from_navigation(&app_for_callback, &source, status.0);
            Ok(())
        }));
        let mut token = 0i64;
        if let Err(err) = unsafe { webview.add_NavigationCompleted(&handler, &mut token) } {
            log_line(&format!("[shell] offline guard: could not subscribe ({err})"));
        }
    });
    if let Err(err) = result {
        log_line(&format!("[shell] offline guard unavailable: {err}"));
    }
}

/// Cheap HTTP liveness probe against the local Next server.
///
/// A TCP connect alone is not enough: a hung event loop still accepts the
/// socket. The status line is read with a timeout, and only 2xx/3xx counts.
/// `/api/health` is a local-only, no-network identity route. Do NOT probe
/// `/api/updates` here: that route may fetch the remote signed manifest for up
/// to 20 s on a cold cache, far beyond this 3 s read timeout, so a slow GitHub
/// response used to trip three watchdog misses and replace a healthy app with
/// the offline screen.
fn probe_app_health() -> bool {
    probe_app_health_at(app_port())
}

fn probe_app_health_at(port: u16) -> bool {
    use std::io::Read;
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(2)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let request = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut head = [0u8; 64];
    match stream.read(&mut head) {
        Ok(n) if n > 0 => is_ok_status_line(&String::from_utf8_lossy(&head[..n])),
        _ => false,
    }
}

fn is_ok_status_line(head: &str) -> bool {
    let mut parts = head.split_whitespace();
    let version = parts.next().unwrap_or("");
    let status = parts.next().unwrap_or("");
    version.starts_with("HTTP/1.") && (status.starts_with('2') || status.starts_with('3'))
}

const WATCHDOG_INTERVAL: Duration = Duration::from_secs(15);
const WATCHDOG_MISSES: u32 = 3;

/// Mid-session liveness watchdog.
///
/// The bootstrap reports a child that EXITS, and the NavigationCompleted guard
/// catches a failed navigation, but a Next server whose event loop is wedged
/// keeps the socket open and the last document on screen. Three consecutive
/// unanswered probes (45 s) replace the window with the same branded fallback.
/// It only acts while the window is on the app origin, so booting and the
/// offline screen are never mistaken for a hang.
fn start_watchdog(app: &AppHandle) {
    if app.state::<AppState>().watchdog.swap(true, Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let mut misses = 0u32;
        loop {
            std::thread::sleep(WATCHDOG_INTERVAL);
            let state = handle.state::<AppState>();
            if state.quitting.load(Ordering::SeqCst) {
                break;
            }
            let showing_app = handle
                .get_webview_window("main")
                .and_then(|win| win.url().ok())
                .map(|url| is_app_origin(&url))
                .unwrap_or(false);
            if !showing_app {
                misses = 0;
                continue;
            }
            if probe_app_health() {
                misses = 0;
                continue;
            }
            misses += 1;
            log_line(&format!(
                "[watchdog] local service miss {misses}/{WATCHDOG_MISSES}"
            ));
            if misses < WATCHDOG_MISSES {
                continue;
            }
            misses = 0;
            if state.recovering.swap(true, Ordering::SeqCst) {
                continue;
            }
            log_line("[watchdog] local service unresponsive -> branded offline screen");
            show_offline_screen(
                &handle,
                OfflineReason::LocalService,
                "watchdog: app did not answer /api/health",
            );
            emit_status(
                &handle,
                "error",
                "The local service stopped responding. Click Try again. Your data is safe.",
            );
        }
    });
}

/// Injected before any application script runs. WebView2 does not implement
/// the Notification API, so the app's alerts settings screen would report "not
/// supported" inside the desktop window. This maps the standard constructor onto
/// a native toast, so the existing browser-notifier code keeps working unchanged.
///
/// IMPORTANT: this talks to Rust through **events**, not `invoke`. Tauri 2 denies
/// app-defined commands to remote origins (the window loads
/// `http://127.0.0.1:3100`, which is remote as far as the ACL is concerned) —
/// `invoke('desktop_notify')` fails with "not allowed. Plugin not found". Core
/// event commands ARE permitted to a capability-listed remote origin, so
/// `be-notify` / `be-shortcut` are the transport.
const INIT_SCRIPT: &str = r#"
(function () {
  var T = window.__TAURI__;
  var emit = T && T.event && typeof T.event.emit === 'function' ? T.event.emit : null;
  // If the global API is not exposed (an older build, or a remote origin the
  // capability did not list), fall back to the raw IPC invoke. Core event
  // commands are the one surface Tauri guarantees to a capability-listed
  // remote origin, so window chrome and notifications keep working.
  if (!emit) {
    var I = window.__TAURI_INTERNALS__;
    if (I && typeof I.invoke === 'function') {
      emit = function (name, payload) {
        return I.invoke('plugin:event|emit', { event: name, payload: payload });
      };
    }
  }
  if (!emit) return;

  // The tab strip is part of the page, not a separate title bar: keep it
  // transparent. Injected because this shell may load a payload whose CSS still
  // painted it with the page-background token.
  try {
    var stripStyle = document.createElement('style');
    stripStyle.textContent = '.desktop-tab-bar{background-color:transparent!important}';
    (document.head || document.documentElement).appendChild(stripStyle);
  } catch (e) {}

  // Desktop default: turn OS notifications ON for a first run, without ever
  // overriding a user who has explicitly turned them off. The storage key is the
  // one `src/lib/alerts/browser-notifier.ts` reads. The browser keeps its opt-in
  // behaviour because this script only runs inside the shell.
  try {
    if (window.localStorage.getItem('be_alerts_browser_v1') === null) {
      window.localStorage.setItem('be_alerts_browser_v1', '1');
    }
  } catch (e) {}

  // A main-page reload (refresh / dev HMR) leaves native child webviews alive
  // in between page loads; hide them so a stale browser page never paints over
  // the freshly loaded UI. The Browser screen re-shows its own view when visited.
  try { emit('be-browser', { action: 'hide-all', id: 'main' }); } catch (e) {}

  // Desktop default: open with the FULL sidebar. The icon rail is a choice the
  // user can still make at runtime (Ctrl/Cmd+B); it must not be restored from an
  // earlier session and leave the desktop shell looking collapsed.
  try {
    window.localStorage.setItem('be_sidebar_collapsed_v1', '0');
  } catch (e) {}

  function NativeNotification(title, opts) {    opts = opts || {};
    this.title = title;
    this.body = opts.body || '';
    this.tag = opts.tag || '';
    this.icon = opts.icon || '';
    this.onclick = null;
    this.onclose = null;
    this.onerror = null;
    try {
      emit('be-notify', {
        title: String(title == null ? 'Black Eclipse' : title),
        body: String(opts.body == null ? '' : opts.body)
      });
    } catch (e) {}
  }
  NativeNotification.permission = 'granted';
  NativeNotification.maxActions = 2;
  NativeNotification.requestPermission = function () {
    return Promise.resolve('granted');
  };
  NativeNotification.prototype.close = function () {};
  try {
    Object.defineProperty(window, 'Notification', {
      value: NativeNotification,
      writable: true,
      configurable: true
    });
  } catch (e) {}

  // Shell-level shortcuts. Deliberately no Ctrl+R: reloading the app would
  // discard unsaved composer state, and the app's own shortcuts already cover
  // navigation.
  window.addEventListener('keydown', function (e) {
    try {
      if (e.key === 'F11') {
        e.preventDefault();
        emit('be-shortcut', { action: 'fullscreen' });
      } else if (e.ctrlKey && e.shiftKey && (e.key === 'I' || e.key === 'i')) {
        e.preventDefault();
        emit('be-shortcut', { action: 'devtools' });
      }
    } catch (err) {}
  }, true);

  // Frameless window chrome. The app's tab strip marks empty space with
  // `data-be-drag`; interactive children opt out with `data-be-no-drag`. Window
  // buttons (and the splash) use the same `be-window` event -> Rust bridge.
  function windowAction(action) {
    try { emit('be-window', { action: action }); } catch (e) {}
  }
  window.addEventListener('be-window-action', function (e) {
    var detail = (e && e.detail) || {};
    if (detail.action) emit('be-window', detail);
  });
  document.addEventListener('mousedown', function (e) {
    if (e.button !== 0) return;
    var target = e.target;
    if (!target || !target.closest) return;
    if (target.closest('[data-be-no-drag]')) return;
    if (!target.closest('[data-be-drag]')) return;
    windowAction('start-drag');
  }, true);
  document.addEventListener('dblclick', function (e) {
    var target = e.target;
    if (!target || !target.closest) return;
    if (target.closest('[data-be-no-drag]') || !target.closest('[data-be-drag]')) return;
    windowAction('toggle-maximize');
  }, true);
})();
"#;

/// Current prefs schema. Bump when a stored *default* must be re-interpreted.
/// v1: `keep_warm` defaults to false — see `migrate_prefs`.
const PREFS_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Prefs {
    /// Absent in files written before v1 (`#[serde(default)]` ⇒ 0), which is
    /// what the one-time close-behaviour migration keys on.
    #[serde(default)]
    version: u32,
    keep_warm: bool,
    /// Start (minimized) when the operator signs in (HKCU Run entry). Owned
    /// independently by Settings > General > Window and the tray's "Start with
    /// Windows" item; pairs with `keep_warm` for an always-warm launch but does
    /// not require it.
    #[serde(default)]
    auto_start: bool,
    width: u32,
    height: u32,
    x: Option<i32>,
    y: Option<i32>,
    maximized: bool,
    /// Translucent, acrylic-blurred window (desktop only). The app's sidebar
    /// stays opaque; see `apply_window_glass`.
    #[serde(default = "default_window_glass")]
    window_glass: bool,
}

fn default_window_glass() -> bool {
    true
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            // Closing the window must close the app. Keep-warm is opt-in from
            // the tray (and remembered); it is not the out-of-the-box answer,
            // because a window that only minimizes on close reads as a bug.
            keep_warm: false,
            auto_start: false,
            version: PREFS_VERSION,
            width: 1440,
            height: 900,
            x: None,
            y: None,
            maximized: false,
            window_glass: true,
        }
    }
}

/// Older builds defaulted `keep_warm` to true and persisted it on every bounds
/// save, so a stored `true` cannot be told apart from an explicit choice.
/// Reset it exactly once (files without a `version` field) instead of making
/// every existing install keep minimizing on close forever.
fn migrate_prefs(path: &PathBuf, prefs: &mut Prefs) {
    if prefs.version >= PREFS_VERSION {
        return;
    }
    prefs.keep_warm = false;
    prefs.version = PREFS_VERSION;
    save_prefs(path, prefs);
    log_line("[shell] migrated prefs: close now quits (keep-warm is opt-in)");
}

struct AppState {
    root: PathBuf,
    /// Runtime state (locks, log, prefs). Its parent is the data directory.
    runtime_dir: PathBuf,
    prefs_file: PathBuf,
    prefs: Mutex<Prefs>,
    child: Mutex<Option<Child>>,
    /// Throttles bounds writes: Windows emits drag/resize events continuously.
    last_bounds_save: Mutex<Instant>,
    /// One supervisor at a time; the retry button must not stack boot attempts.
    supervising: AtomicBool,
    /// True only when this shell started the server. An attached server belongs
    /// to the browser path and must never be killed on quit.
    owns_server: AtomicBool,
    quitting: AtomicBool,
    /// Presentation state for the borderless window. Windows' native `maximize`
    /// fills the whole monitor (taskbar included) for a frameless window, so the
    /// shell emulates maximize by filling the monitor's WORK AREA instead.
    maximized: AtomicBool,
    /// Last unread total the page asked the taskbar to show. Held here so the
    /// badge survives a hide/show cycle: Windows destroys the taskbar button
    /// when the window hides (keep-warm) and does not restore its overlay.
    taskbar_unread: AtomicI64,
    /// Whether a stream was working when the page last spoke. Re-applied on
    /// focus for the same reason as the badge.
    taskbar_working: AtomicBool,
    /// The bundled splash URL captured when the window was built. A failed
    /// navigation leaves WebView2 showing its own Edge/Bing error page, which
    /// the shell cannot style; this is the one document it owns and can return
    /// to. Captured rather than hard-coded so the Tauri asset origin can differ
    /// per platform (and future Tauri versions).
    splash_url: Mutex<Option<tauri::Url>>,
    /// Set while the shell is replacing a failed navigation, so the
    /// NavigationCompleted guard never fights itself.
    recovering: AtomicBool,
    /// One liveness watchdog per process. It only acts while the window is
    /// showing the app (never the splash), so a failed boot is not reported as
    /// a mid-session hang.
    watchdog: AtomicBool,
    /// Set when the supervisor receives READY/ATTACH (which can now happen
    /// while `build_window()` is still initializing WebView2).
    server_ready: AtomicBool,
    /// Desired WebView2 idle/low-memory state (true while minimized or
    /// backgrounded). Shared with the async `TrySuspend` completion handler so
    /// a suspend that lands after a restore is immediately undone.
    webview_low: AtomicBool,
    /// WebView2 confirmed suspended by `TrySuspend`; it must be resumed before
    /// it paints again.
    webview_suspended: AtomicBool,
    /// A `TrySuspend` request is waiting for its completion callback.
    suspend_in_flight: AtomicBool,
    /// True after the window was minimized, until the first real-size resize
    /// reports that it is back. Restoring re-applies the intended geometry so
    /// Windows can never leave a maximized window at a smaller restore rect.
    was_minimized: AtomicBool,
    /// Generation counter for the unfocused low-memory debounce timer.
    /// Incremented on every focus/blur/restore so stale wakeups never lower
    /// memory early, and paired with `unfocus_timer_active` + `unfocus_deadline`
    /// so at most one sleeper thread exists regardless of Alt-Tab frequency.
    unfocus_gen: AtomicU64,
    unfocus_timer_active: AtomicBool,
    unfocus_deadline: Mutex<Option<Instant>>,
}

static SHELL_START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

fn shell_elapsed_ms() -> u128 {
    SHELL_START
        .get_or_init(Instant::now)
        .elapsed()
        .as_millis()
}

fn log_line(line: &str) {
    // Bounded, append-only. Never let a chatty server fill the disk.
    let path = std::env::var("BE_DESKTOP_LOG").ok().map(PathBuf::from);
    if let Some(path) = path {
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() > 8 * 1024 * 1024 {
                let _ = fs::write(&path, b"");
            }
        }
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "[+{:>6}ms] {line}", shell_elapsed_ms());
        }
    }
}

/// Where user data lives, mirroring `scripts/desktop-server.js`. Used only when
/// the install directory cannot be written to.
fn data_fallback_dir(root: &std::path::Path) -> PathBuf {
    if let Ok(dir) = std::env::var("BE_DATA_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }
    #[cfg(windows)]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join("BlackEclipse").join("data");
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join("Library/Application Support/BlackEclipse/data");
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            if !xdg.trim().is_empty() {
                return PathBuf::from(xdg).join("BlackEclipse/data");
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(".local/share/BlackEclipse/data");
        }
    }
    root.to_path_buf()
}

/// Locate the repository root by walking up from the executable and looking for
/// the bootstrap script. Works for `target/debug`, `target/release` and a
/// future packaged layout without any hard-coded depth.
fn looks_like_app_root(p: &std::path::Path) -> bool {
    p.join("dist-spa").is_dir()
        || p.join("be-server.exe").is_file()
        || p.join("be-server").is_file()
        || p.join("rust").join("Cargo.toml").is_file()
        || p.join("scripts").join("desktop-server.js").exists()
}

fn resolve_root() -> Option<PathBuf> {
    // Packaged layout: <exe dir>\app\be-server.exe + app\dist-spa
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let packaged = dir.join("app");
            if looks_like_app_root(&packaged) {
                return Some(packaged);
            }
        }
    }
    if let Ok(explicit) = std::env::var("BE_DESKTOP_ROOT") {
        let p = PathBuf::from(explicit);
        if looks_like_app_root(&p) {
            return Some(p);
        }
    }
    let mut dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    for _ in 0..10 {
        if looks_like_app_root(&dir) {
            return Some(dir);
        }
        dir = dir.parent()?.to_path_buf();
    }
    None
}

fn emit_status(app: &AppHandle, kind: &str, message: &str) {
    let _ = app.emit(
        "be-status",
        serde_json::json!({ "kind": kind, "message": message }),
    );
}

fn load_prefs(path: &PathBuf) -> Prefs {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Prefs>(&s).ok())
        .unwrap_or_default()
}

fn save_prefs(path: &PathBuf, prefs: &Prefs) {
    if let Ok(json) = serde_json::to_string_pretty(prefs) {
        let _ = fs::write(path, json);
    }
}

/// The HKCU Run value that launches this build at sign-in.
#[cfg(windows)]
const LOGIN_ITEM_NAME: &str = "Black Eclipse";

/// The exact `reg.exe` invocation. Pure so the value name, the
/// `--background` argument and the quoted path are testable without touching a
/// real registry.
#[cfg(windows)]
fn login_item_command(enabled: bool, exe: &std::path::Path) -> (String, Vec<String>) {
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    if enabled {
        (
            "reg".to_string(),
            vec![
                "add".to_string(),
                key.to_string(),
                "/v".to_string(),
                LOGIN_ITEM_NAME.to_string(),
                "/t".to_string(),
                "REG_SZ".to_string(),
                "/d".to_string(),
                format!("\"{}\" --background", exe.display()),
                "/f".to_string(),
            ],
        )
    } else {
        (
            "reg".to_string(),
            vec![
                "delete".to_string(),
                key.to_string(),
                "/v".to_string(),
                LOGIN_ITEM_NAME.to_string(),
                "/f".to_string(),
            ],
        )
    }
}

#[cfg(windows)]
fn login_item_present() -> bool {
    Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            LOGIN_ITEM_NAME,
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

/// Register/unregister the sign-in launch. Returns an error instead of
/// pretending: the tray switch is only turned on when the registry write
/// actually succeeded.
#[cfg(windows)]
fn set_login_item(enabled: bool) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|err| format!("current_exe: {err}"))?;
    let (program, args) = login_item_command(enabled, &exe);
    let output = Command::new(&program)
        .args(&args)
        .output()
        .map_err(|err| format!("{program} failed to start: {err}"))?;
    if output.status.success() {
        return Ok(());
    }
    // Deleting a value that is already absent is success, not a lie.
    if !enabled && !login_item_present() {
        return Ok(());
    }
    Err(format!(
        "{program} exited {}: {}",
        output.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&output.stderr).trim()
    ))
}

/// Only Windows ships today (the browser lane is deleted and no macOS/Linux
/// shell exists). If one lands, replace this one function with the platform's
/// login-item API; nothing else knows how autostart is implemented.
#[cfg(not(windows))]
fn set_login_item(_enabled: bool) -> Result<(), String> {
    Err("starting at sign-in is not implemented on this platform".to_string())
}

/// Apply independent launch preferences. `auto_start` must succeed at the
/// registry before any pref is reported changed; `keep_warm` needs no OS write.
fn update_launch_prefs(
    state: &AppState,
    keep_warm: Option<bool>,
    auto_start: Option<bool>,
) -> Result<(), String> {
    let mut prefs = state
        .prefs
        .lock()
        .map_err(|_| "prefs lock poisoned".to_string())?;
    let next_auto = match auto_start {
        Some(enabled) => {
            set_login_item(enabled)?;
            enabled
        }
        None => prefs.auto_start,
    };
    prefs.auto_start = next_auto;
    if let Some(enabled) = keep_warm {
        prefs.keep_warm = enabled;
    }
    save_prefs(&state.prefs_file, &prefs);
    Ok(())
}

fn launch_prefs_json(state: &AppState) -> serde_json::Value {
    let prefs = state.prefs.lock().ok();
    serde_json::json!({
        "keepWarm": prefs.as_ref().map(|p| p.keep_warm).unwrap_or(false),
        "autoStart": prefs.as_ref().map(|p| p.auto_start).unwrap_or(false),
    })
}

/// Push authoritative launch preferences to the app page (which cannot call
/// app-defined commands from the loopback origin, so it listens for events).
fn emit_launch_prefs(app: &AppHandle) {
    let state = app.state::<AppState>();
    let _ = app.emit("be-launch-prefs-state", launch_prefs_json(&state));
}

/// Kill the whole process tree. `next start` runs as a grandchild (Rust →
/// bootstrap → next), and `Child::kill` does not reap descendants on Windows.
fn kill_tree(state: &AppState) {
    if !state.owns_server.load(Ordering::SeqCst) {
        return;
    }
    let mut guard = match state.child.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    if let Some(mut child) = guard.take() {
        let pid = child.id();
        #[cfg(windows)]
        {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        // On Unix the child was started in its own session (see `spawn_bootstrap`),
        // so signalling the process group takes the Next server and the Python
        // harness with it — `Child::kill` alone would orphan both.
        #[cfg(unix)]
        {
            unsafe {
                libc::kill(-(pid as i32), libc::SIGKILL);
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        log_line(&format!("[shell] server tree {pid} stopped"));
    }
}

/// One-time, dismissible notice injected after the app loads.
///
/// The installed app keeps its data in the platform data directory, which is NOT
/// the repository's `jdds.db`. A user coming from the browser version opens the
/// desktop app and sees an empty workspace with no explanation. This says where
/// the data is, that nothing was imported, and that nothing was deleted.
fn maybe_show_first_run_notice(app: &AppHandle, data_dir: &std::path::Path) {
    let marker = data_dir.join("first-run-notice-shown");
    if marker.exists() {
        return;
    }
    let win = match app.get_webview_window("main") {
        Some(w) => w,
        None => return,
    };
    let shown = serde_json::to_string(&data_dir.to_string_lossy().to_string())
        .unwrap_or_else(|_| "\"\"".to_string());
    // Placement and timing are deliberate:
    //   * TOP-right, never bottom-right: the setup wizard's primary
    //     ("Finish setup") lives in the bottom-right of its card and this card
    //     used to sit directly on top of it, swallowing the click.
    //   * Never shown while the setup wizard is on screen: a first run has not
    //     reached the data story yet, and it must stay the only thing visible.
    //     `OnboardingShell` also contains a shim for builds that predate this.
    //   * Never intercepts pointer events; only the dismiss button is clickable.
    //   * Shown ONCE, remembered on both sides: the legacy marker file (an
    //     install that already saw it) and webview localStorage (written only
    //     when the card was actually appended).
    let script = format!(
        r#"(function () {{
  if (document.getElementById('be-first-run')) return;
  try {{ if (localStorage.getItem('be-first-run-notice') === '1') return; }} catch (e) {{}}
  if (document.querySelector('[role="dialog"][aria-label="BlackEclipse setup"]')) return;
  var wrap = document.createElement('div');
  wrap.id = 'be-first-run';
  wrap.style.cssText = 'position:fixed;top:18px;right:18px;z-index:2147483000;max-width:400px;padding:16px 18px;border-radius:14px;border:1px solid rgba(255,255,255,0.12);background:rgba(24,24,27,0.96);color:#fafafa;font-family:"Segoe UI",system-ui,sans-serif;font-size:12.5px;line-height:1.55;box-shadow:0 18px 50px -12px rgba(0,0,0,0.8);pointer-events:none';
  var title = document.createElement('div');
  title.textContent = 'Where your data lives';
  title.style.cssText = 'font-weight:600;font-size:13px;margin-bottom:6px';
  var body = document.createElement('div');
  body.style.cssText = 'color:rgba(250,250,250,0.66)';
  body.textContent = 'This app stores its data in ' + {shown} + '. If you used the browser version before, that data was not imported and nothing was deleted — it is still where it was.';
  var row = document.createElement('div');
  row.style.cssText = 'margin-top:12px;display:flex;gap:8px;justify-content:flex-end';
  var btn = document.createElement('button');
  btn.textContent = 'Got it';
  btn.style.cssText = 'font:inherit;font-size:12px;padding:6px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.08);color:#fafafa;cursor:pointer;pointer-events:auto';
  btn.addEventListener('click', function () {{ wrap.remove(); }});
  row.appendChild(btn);
  wrap.appendChild(title);
  wrap.appendChild(body);
  wrap.appendChild(row);
  document.body.appendChild(wrap);
  try {{ localStorage.setItem('be-first-run-notice', '1'); }} catch (e) {{}}
}})();"#
    );
    let _ = win.eval(script);
    // The card may decline to appear (setup is open). Marking the file here
    // would then lose the notice forever, so the webview records "shown".
    log_line("[shell] first-run data notice requested");
}

fn navigate_to_app(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let url: tauri::Url = match format!("http://127.0.0.1:{}/", app_port()).parse() {
            Ok(u) => u,
            Err(_) => return,
        };
        let _ = win.navigate(url);
        maybe_run_diagnostics(app);
        // One watchdog per process. It starts with the first navigation to the
        // app and idles whenever the window is not on the app origin.
        start_watchdog(app);

        // The notice is injected after the page has had time to render; it is
        // written once, so it never nags on later launches.
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(5));
            let state = handle.state::<AppState>();
            if let Some(data_dir) = state.runtime_dir.parent() {
                let data_dir = data_dir.to_path_buf();
                maybe_show_first_run_notice(&handle, &data_dir);
            }
        });
    }
}

/// Replace the current page with an in-place failure panel. Used when an owned
/// server dies after the app is already showing: a dead UI that silently
/// swallows every click is the worst possible outcome.
fn show_failure_overlay(app: &AppHandle, message: &str) {
    let win = match app.get_webview_window("main") {
        Some(w) => w,
        None => return,
    };
    // If a failed navigation already moved the window to the bundled splash, the
    // splash is rendering the branded offline state (and `emit_status("error")`
    // updates it). Injecting a second panel over it would stack two failures.
    if win.url().ok().map(|url| !is_app_origin(&url)).unwrap_or(false) {
        return;
    }
    let quoted = serde_json::to_string(message).unwrap_or_else(|_| "\"Server stopped\"".to_string());
    let script = format!(
        r#"(function () {{
  if (document.getElementById('be-failure')) return;
  var wrap = document.createElement('div');
  wrap.id = 'be-failure';
  wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(8,8,10,0.94);font-family:"Segoe UI",system-ui,sans-serif;color:#fafafa';
  var card = document.createElement('div');
  card.style.cssText = 'max-width:440px;padding:28px 30px;border:1px solid rgba(255,255,255,0.1);border-radius:16px;background:rgba(24,24,27,0.92);text-align:center';
  var title = document.createElement('div');
  title.textContent = 'Black Eclipse';
  title.style.cssText = 'font-size:15px;font-weight:600;margin-bottom:8px';
  var body = document.createElement('div');
  body.textContent = {quoted};
  body.style.cssText = 'font-size:12.5px;color:rgba(250,250,250,0.62);line-height:1.55;margin-bottom:16px';
  var btn = document.createElement('button');
  btn.textContent = 'Reload';
  btn.style.cssText = 'font:inherit;font-size:12px;padding:7px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.08);color:#fafafa;cursor:pointer';
  btn.addEventListener('click', function () {{ location.reload(); }});
  card.appendChild(title);
  card.appendChild(body);
  card.appendChild(btn);
  wrap.appendChild(card);
  document.body.appendChild(wrap);
}})();"#
    );
    let _ = win.eval(script);
}

/// Read a `REG_SZ` value directly via advapi32 (zero subprocess spawns).
#[cfg(windows)]
fn read_reg_sz(hkey_root: usize, subkey: &str, value_name: &str) -> Option<String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    const KEY_READ: u32 = 0x20019;
    const REG_SZ: u32 = 1;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            hkey: usize,
            sub_key: *const u16,
            options: u32,
            sam_desired: u32,
            phk_result: *mut usize,
        ) -> i32;
        fn RegQueryValueExW(
            hkey: usize,
            value_name: *const u16,
            reserved: *mut u32,
            lp_type: *mut u32,
            lp_data: *mut u8,
            lpcb_data: *mut u32,
        ) -> i32;
        fn RegCloseKey(hkey: usize) -> i32;
    }

    let wide = |s: &str| -> Vec<u16> { OsStr::new(s).encode_wide().chain(Some(0)).collect() };
    let mut hkey: usize = 0;
    let sub = wide(subkey);
    if unsafe { RegOpenKeyExW(hkey_root, sub.as_ptr(), 0, KEY_READ, &mut hkey) } != 0 {
        return None;
    }
    let name = wide(value_name);
    let mut value_type: u32 = 0;
    let mut size: u32 = 0;
    let query_size = unsafe {
        RegQueryValueExW(hkey, name.as_ptr(), std::ptr::null_mut(), &mut value_type, std::ptr::null_mut(), &mut size)
    };
    if query_size != 0 || value_type != REG_SZ || size == 0 {
        unsafe { RegCloseKey(hkey) };
        return None;
    }
    let mut buf = vec![0u8; size as usize];
    let query_val = unsafe {
        RegQueryValueExW(hkey, name.as_ptr(), std::ptr::null_mut(), &mut value_type, buf.as_mut_ptr(), &mut size)
    };
    unsafe { RegCloseKey(hkey) };
    if query_val != 0 || value_type != REG_SZ {
        return None;
    }
    let units: Vec<u16> = buf[..size as usize]
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .take_while(|&u| u != 0)
        .collect();
    let val = String::from_utf16_lossy(&units).trim().to_string();
    if val.is_empty() { None } else { Some(val) }
}

/// WebView2 is part of Windows 11 but not guaranteed on Windows 10. Detect it
/// before building the window so a missing runtime produces instructions rather
/// than a shell that opens nothing.
#[cfg(windows)]
fn webview2_version() -> Option<String> {
    const HKEY_LOCAL_MACHINE: usize = 0x8000_0002;
    const HKEY_CURRENT_USER: usize = 0x8000_0001;
    const KEYS: [(usize, &str); 3] = [
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"),
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"),
        (HKEY_CURRENT_USER, r"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"),
    ];
    for (root, subkey) in KEYS {
        if let Some(v) = read_reg_sz(root, subkey, "pv") {
            return Some(v);
        }
    }
    None
}

#[cfg(windows)]
fn message_box(text: &str) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(hwnd: *mut std::ffi::c_void, text: *const u16, caption: *const u16, utype: u32) -> i32;
    }

    let wide = |s: &str| -> Vec<u16> { OsStr::new(s).encode_wide().chain(Some(0)).collect() };
    let title = wide("Black Eclipse");
    let body = wide(text);
    // 0x10 = MB_ICONERROR, 0x0 = MB_OK, foreground
    unsafe {
        MessageBoxW(std::ptr::null_mut(), body.as_ptr(), title.as_ptr(), 0x10);
    }
}

/// Bounded automatic restarts of an owned server that exits after readiness
/// (QA O4). Backoff is 1/2/4/8/16 s; a long healthy run resets the budget.
const MAX_SERVER_RESPAWNS: u32 = 5;

/// Thread: run one supervision attempt, then allow the splash's retry button to
/// start another. A stuck `supervising` flag would make "Try again" dead.
/// When an OWNED server exits after readiness, respawn it with bounded backoff
/// instead of immediately replacing the app with the offline overlay; the
/// overlay is shown only after the retry budget is exhausted.
fn start_supervisor(app: AppHandle) {
    std::thread::spawn(move || {
        if app.state::<AppState>().supervising.swap(true, Ordering::SeqCst) {
            return;
        }
        let mut attempt: u32 = 0;
        loop {
            let started = Instant::now();
            supervise(app.clone(), attempt);
            let state = app.state::<AppState>();
            if state.quitting.load(Ordering::SeqCst) || !state.owns_server.load(Ordering::SeqCst) {
                break;
            }
            if started.elapsed() >= Duration::from_secs(60) {
                attempt = 0;
            }
            attempt += 1;
            if attempt > MAX_SERVER_RESPAWNS {
                break;
            }
            let backoff = Duration::from_secs(1u64 << (attempt - 1).min(4));
            log_line(&format!(
                "[shell] owned server exited; respawn {attempt}/{MAX_SERVER_RESPAWNS} in {}s",
                backoff.as_secs()
            ));
            state.recovering.store(true, Ordering::SeqCst);
            emit_status(&app, "info", "Restarting the local server...");
            std::thread::sleep(backoff);
            if app.state::<AppState>().quitting.load(Ordering::SeqCst) {
                break;
            }
        }
        app.state::<AppState>()
            .supervising
            .store(false, Ordering::SeqCst);
    });
}

/// Spawn the bootstrap, stream its output to the log, and translate the
/// `@@BE:*@@` markers into splash events.
fn supervise(app: AppHandle, attempt: u32) {
    let state = app.state::<AppState>();
    let root = state.root.clone();

        // Native backend: spawn `be-server` directly (it supervises the Python
        // harness and serves the built Vite SPA from `dist-spa/`).
        let rust_bin = std::env::var("BE_SERVER_BIN")
            .ok()
            .map(PathBuf::from)
            .filter(|p| p.is_file())
            .or_else(|| {
                [
                    root.join("be-server.exe"),
                    root.join("be-server"),
                    root.join("rust/target/release/be-server.exe"),
                    root.join("rust/target/debug/be-server.exe"),
                    root.join("rust/target/release/be-server"),
                    root.join("rust/target/debug/be-server"),
                ]
                .into_iter()
                .find(|p| p.is_file())
            });
        let Some(bin) = rust_bin else {
            emit_status(
                &app,
                "error",
                "The Black Eclipse server binary (be-server) is missing from this installation. Reinstall Black Eclipse, then click Try again.",
            );
            return;
        };
        emit_status(&app, "info", "Starting Black Eclipse...");
        let packaged = root
            .join(if cfg!(windows) { "be-server.exe" } else { "be-server" })
            .is_file();
        let mut cmd = Command::new(bin);
        cmd.current_dir(&root)
            .env("BE_DESKTOP_SHELL", "1")
            .env("BE_AUTO_SPAWN_PYTHON", "1")
            .env("BE_SPA_DIR", root.join("dist-spa"))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if packaged {
            let data_dir = std::env::var("BE_DATA_DIR")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| data_fallback_dir(&root));
            let _ = fs::create_dir_all(&data_dir);
            let db_path = std::env::var("BE_DB_PATH")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| data_dir.join("jdds.db"));
            if !db_path.exists() {
                let seed = root.join("seed").join("jdds.db");
                if seed.is_file() {
                    if let Some(parent) = db_path.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    let _ = fs::copy(&seed, &db_path);
                }
            }
            cmd.env("BE_DATA_DIR", &data_dir);
            if std::env::var("HARNESS_AUTH")
                .ok()
                .map(|v| v.trim().is_empty())
                .unwrap_or(true)
            {
                cmd.env("HARNESS_AUTH", "off");
            }
            let existing_secret = std::env::var("CRON_SECRET")
                .ok()
                .filter(|v| !v.trim().is_empty());
            if let Some(secret) = existing_secret {
                cmd.env("HARNESS_RUNTIME_OPERATOR_TOKEN", secret);
            } else {
                let secret_path = data_dir.join("operator-secret");
                let mut secret = fs::read_to_string(&secret_path)
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| s.len() >= 16)
                    .unwrap_or_default();
                if secret.is_empty() {
                    let nanos = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_nanos())
                        .unwrap_or(0);
                    let mut state = nanos ^ ((std::process::id() as u128) << 64) ^ 0x9e3779b97f4a7c15u128;
                    let mut bytes = Vec::with_capacity(32);
                    for _ in 0..32 {
                        state ^= state << 13;
                        state ^= state >> 7;
                        state ^= state << 17;
                        bytes.push((state & 0xff) as u8);
                    }
                    secret = bytes.iter().map(|b| format!("{b:02x}")).collect();
                    let _ = fs::write(&secret_path, &secret);
                }
                cmd.env("CRON_SECRET", &secret)
                    .env("HARNESS_RUNTIME_OPERATOR_TOKEN", &secret);
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // CREATE_NO_WINDOW: no console flash for the child.
            cmd.creation_flags(0x0800_0000);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // Own session, so `kill_tree` can signal the whole group and take the
            // Next server and the Python harness down with the bootstrap.
            unsafe {
                cmd.pre_exec(|| {
                    if libc::setsid() == -1 {
                        return Err(std::io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
        }

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                emit_status(&app, "error", &format!("Could not start the server: {e}"));
                return;
            }
        };

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        // Store the handle IMMEDIATELY. The server keeps writing to stdout for
        // its whole life, so the read loop below never returns while it is
        // healthy — deferring the store would leave the process unkillable.
        if let Ok(mut guard) = state.child.lock() {
            *guard = Some(child);
        }

        if let Some(err) = stderr {
            std::thread::spawn(move || {
                // Byte-wise, lossy: Next and the Python harness can emit bytes
                // that are not valid UTF-8 on a Windows console. `lines()` would
                // return an error and end the stream, silently killing the log.
                let mut reader = BufReader::new(err);
                let mut buf = Vec::new();
                loop {
                    buf.clear();
                    match reader.read_until(b'\n', &mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            let line = String::from_utf8_lossy(&buf);
                            log_line(&format!("[server:err] {}", line.trim_end()));
                        }
                    }
                }
            });
        }

        let mut ready = false;

        if let Some(out) = stdout {
            let mut reader = BufReader::new(out);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match reader.read_until(b'\n', &mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                let line = String::from_utf8_lossy(&buf).trim_end().to_string();
                if let Some(rest) = line.strip_prefix("@@BE:") {
                    if let Some((kind, payload)) = rest.split_once("@@") {
                        match kind {
                            "ATTACH" => {
                                state.owns_server.store(false, Ordering::SeqCst);
                                state.server_ready.store(true, Ordering::SeqCst);
                                // The bootstrapper exits right after this marker:
                                // release the handle so we never taskkill a
                                // server that belongs to the browser path.
                                if let Ok(mut guard) = state.child.lock() {
                                    guard.take();
                                }
                                log_line(&format!(
                                    "[shell] attaching to an already-running server ({payload})"
                                ));
                                emit_status(&app, "info", "Connecting to the running server...");
                                navigate_to_app(&app);
                                ready = true;
                            }
                            "CONFLICT" => {
                                state.owns_server.store(false, Ordering::SeqCst);
                                if let Ok(mut guard) = state.child.lock() {
                                    guard.take();
                                }
                                log_line(&format!("[shell] conflict: {payload}"));
                                emit_status(&app, "error", payload);
                            }
                            "WARN" => {
                                log_line(&format!("[shell] warn: {payload}"));
                                emit_status(&app, "info", payload);
                            }
                            "ERROR" => {
                                log_line(&format!("[shell] error: {payload}"));
                                emit_status(&app, "error", payload);
                            }
                            "READY" => {
                                state.owns_server.store(true, Ordering::SeqCst);
                                state.recovering.store(false, Ordering::SeqCst);
                                state.server_ready.store(true, Ordering::SeqCst);
                                log_line("[shell] server READY — navigating window");
                                emit_status(&app, "ready", "Opening...");
                                navigate_to_app(&app);
                                ready = true;
                            }
                            _ => {}
                        }
                        continue;
                    }
                }
                log_line(&format!("[server] {line}"));
            }
        }

        // Reap the bootstrap if it exited on its own; a live server keeps its
        // handle in state for shutdown.
        let exited = match state.child.lock() {
            Ok(mut guard) => guard.take(),
            Err(_) => None,
        };
        if let Some(mut child) = exited {
            let _ = child.wait();
        }

        if ready && state.owns_server.load(Ordering::SeqCst) {
            // The server died AFTER the app was showing. While the retry budget
            // remains, start_supervisor respawns it; only the final failure
            // replaces the window with the branded failure panel (O4).
            log_line("[shell] owned server exited after readiness");
            if attempt >= MAX_SERVER_RESPAWNS || state.quitting.load(Ordering::SeqCst) {
                state.recovering.store(false, Ordering::SeqCst);
                show_failure_overlay(
                    &app,
                    "The local server stopped after several restart attempts. Your data is safe - nothing was deleted. Click Reload to try again; if this keeps happening, open the log folder from the start screen to see the first error.",
                );
                emit_status(
                    &app,
                    "error",
                    "The local server stopped. Click Try again. Your data is safe.",
                );
            }
        } else if !ready {
            emit_status(
                &app,
                "error",
                "The server stopped before the app was ready. Click Try again; if it fails twice, use Open log folder and send the last error line.",
            );
        }
}

/// After the window has navigated to the app, prove the whole notification
/// chain: init script installed → `Notification` shim → native command → OS
/// toast. Gated by `BE_DESKTOP_DIAGNOSTICS=1` so it can never fire in normal use.
///
/// The probe reports through the webview URL (`history.replaceState`, no reload)
/// rather than through IPC, because proving IPC is one of the things under test.
/// If IPC were the channel, a broken IPC would look identical to a broken probe.
fn maybe_run_diagnostics(app: &AppHandle) {
    if std::env::var("BE_DESKTOP_DIAGNOSTICS").ok().as_deref() != Some("1") {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        // The app is a heavy client; give hydration a moment.
        std::thread::sleep(Duration::from_secs(6));
        let win = match handle.get_webview_window("main") {
            Some(w) => w,
            None => return,
        };
        log_line("[diag] injecting notification probe into the app origin");

        // Safe tokens only: the result travels in the URL, so no decoding.
        let probe = r#"(function () {
  var safe = function (v) {
    return String(v == null ? 'none' : v).replace(/[^A-Za-z0-9_.-]/g, '');
  };
  var out = [];
  var T = window.__TAURI__;
  var invoke = T && T.core && T.core.invoke;
  out.push('hn:' + (typeof Notification !== 'undefined' ? 1 : 0));
  out.push('perm:' + safe(typeof Notification !== 'undefined' ? Notification.permission : 'undefined'));
  out.push('sec:' + (window.isSecureContext === true ? 1 : 0));
  out.push('tauri:' + (invoke ? 1 : 0));
  out.push('ctor:' + safe(typeof Notification !== 'undefined' && Notification.name ? Notification.name : 'none'));
  try {
    out.push('pref:' + safe(window.localStorage.getItem('be_alerts_browser_v1')));
  } catch (e) {
    out.push('pref:locked');
  }

  var shimCall = 'skipped';
  try {
    new Notification('Black Eclipse', { body: 'Diag: shim path.' });
    shimCall = 'dispatched';
  } catch (e) {
    shimCall = 'err-' + safe(e && e.message ? e.message : e);
  }
  out.push('shimcall:' + shimCall);

  var direct = (T && T.event && typeof T.event.emit === 'function')
    ? T.event.emit('be-notify', { title: 'Black Eclipse', body: 'Diag: direct event path.' })
        .then(function () { return 'ok'; })
        .catch(function (e) { return 'err-' + safe(e && e.message ? e.message : e); })
    : Promise.resolve('noevent');

  direct.then(function (result) {
    out.push('direct:' + result);
    try {
      history.replaceState(null, '', '/?diag=' + out.join('~'));
    } catch (e) {}
  });
})();"#;
        let _ = win.eval(probe);

        // Poll the webview URL for the report.
        for _ in 0..40 {
            std::thread::sleep(Duration::from_millis(500));
            if let Ok(url) = win.url() {
                let text = url.as_str();
                if let Some(idx) = text.find("diag=") {
                    let rest = &text[idx + 5..];
                    let payload = rest.split('&').next().unwrap_or(rest);
                    log_line(&format!("[diag] {payload}"));
                    return;
                }
            }
        }
        log_line("[diag] no report received (probe blocked or page replaced)");
    });
}

#[tauri::command]
fn desktop_diag_report(payload: String) {
    log_line(&format!("[diag] {payload}"));
}

/// Where this shell writes its own log. The splash shows it when startup fails;
/// a path the user can read is worth more than "check the logs".
#[tauri::command]
fn desktop_log_path() -> serde_json::Value {
    let log = std::env::var("BE_DESKTOP_LOG").ok();
    let dir = log
        .as_deref()
        .and_then(|value| std::path::Path::new(value).parent())
        .map(|p| p.to_string_lossy().to_string());
    serde_json::json!({ "log": log, "dir": dir })
}

/// Open the folder that holds the log (and the runtime state) in the OS file
/// manager. Nothing is executed; the path comes from this process's own env.
#[tauri::command]
fn desktop_open_log() {
    let Some(log) = std::env::var("BE_DESKTOP_LOG").ok() else {
        return;
    };
    let path = std::path::PathBuf::from(&log);
    let dir = path.parent().map(|p| p.to_path_buf()).unwrap_or(path);
    let opened = {
        #[cfg(windows)]
        {
            Command::new("explorer").arg(&dir).spawn()
        }
        #[cfg(target_os = "macos")]
        {
            Command::new("open").arg(&dir).spawn()
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            Command::new("xdg-open").arg(&dir).spawn()
        }
    };
    match opened {
        Ok(_) => log_line(&format!("[shell] opened the log folder {}", dir.to_string_lossy())),
        Err(err) => log_line(&format!("[shell] could not open the log folder: {err}")),
    }
}

/// Reveal a file in the OS file manager. The webview asks for this through the
/// `be-reveal-path` core event, the same transport as notifications. Only an
/// existing ABSOLUTE path is acted on, and nothing is executed: the file manager
/// highlights the item. A malicious payload can therefore reveal a path the user
/// already has, but cannot run a program.
fn reveal_path(raw: &str) {
    let path = PathBuf::from(raw);
    if !path.is_absolute() || !path.exists() {
        log_line(&format!(
            "[reveal] refused (an absolute, existing path is required): {raw}"
        ));
        return;
    }
    let opened = {
        #[cfg(windows)]
        {
            if path.is_dir() {
                Command::new("explorer").arg(&path).spawn()
            } else {
                Command::new("explorer")
                    .arg(format!("/select,{}", path.to_string_lossy()))
                    .spawn()
            }
        }
        #[cfg(target_os = "macos")]
        {
            Command::new("open").arg("-R").arg(&path).spawn()
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let dir = if path.is_dir() {
                path.clone()
            } else {
                path.parent()
                    .map(|p| p.to_path_buf())
                    .unwrap_or_else(|| path.clone())
            };
            Command::new("xdg-open").arg(&dir).spawn()
        }
    };
    match opened {
        Ok(_) => log_line(&format!("[reveal] {}", path.to_string_lossy())),
        Err(err) => log_line(&format!("[reveal] failed: {err}")),
    }
}

/// Parse and validate an external URL.
///
/// Only absolute http(s) URLs with a host, no embedded credentials and no
/// whitespace/control characters are allowed. The parsed, re-serialized URL is
/// returned so callers never hand a raw, attacker-shaped string to the OS.
fn parse_external_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
    {
        return None;
    }
    let url = tauri::Url::parse(trimmed).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    Some(url.to_string())
}

/// Open an http(s) URL in the person's real browser.
///
/// The desktop window is a single WebView2 instance: a `target="_blank"` link
/// (the update download, a release page) is a new-window request the shell does
/// not host, so without this the click does nothing. Only a validated http(s)
/// URL is accepted. Windows calls ShellExecuteW directly — never
/// `cmd /C start`, whose metacharacter parsing turned `&...` in a URL into
/// arbitrary command execution.
fn open_external(raw: &str) {
    let Some(url) = parse_external_url(raw) else {
        log_line(&format!("[external] refused (invalid http/https URL): {raw}"));
        return;
    };
    #[cfg(windows)]
    let opened: Result<(), String> = {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let verb: Vec<u16> = "open\0".encode_utf16().collect();
        let wide: Vec<u16> = std::ffi::OsStr::new(&url)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                wide.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if (result as isize) > 32 {
            Ok(())
        } else {
            Err(format!("ShellExecuteW returned {}", result as isize))
        }
    };
    #[cfg(target_os = "macos")]
    let opened: Result<(), String> = Command::new("open")
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|err| err.to_string());
    #[cfg(all(unix, not(target_os = "macos")))]
    let opened: Result<(), String> = Command::new("xdg-open")
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|err| err.to_string());
    match opened {
        Ok(()) => log_line(&format!("[external] opened {url}")),
        Err(err) => log_line(&format!("[external] failed: {err}")),
    }
}

/// Save a file the page produced into the user's Downloads folder.
///
/// Why this exists: the desktop window is WebView2, which has no download shelf
/// of its own — an `<a download>` click or a blob download can silently do
/// nothing. Every download button in the app therefore sends its bytes here
/// through the `be-save-download` event, and Rust writes a real file, reveals
/// it and reports the absolute path back over `be-download-saved`. The browser
/// lane keeps using the ordinary anchor download.
fn sanitise_file_name(raw: &str) -> String {
    let name: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '\\' | '/' | ':' | '<' | '>' | '"' | '|' | '?' | '*') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let name = name.trim_matches(|c: char| c == ' ' || c == '.').replace("..", "-");
    let name = if name.is_empty() { "eclipse-download".to_string() } else { name };
    name.chars().take(180).collect()
}

fn unique_path_in(dir: &std::path::Path, name: &str) -> PathBuf {
    let mut target = dir.join(name);
    if !target.exists() {
        return target;
    }
    let base = std::path::Path::new(name);
    let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or("eclipse-download");
    let suffix = base.extension().and_then(|s| s.to_str()).map(|s| format!(".{s}")).unwrap_or_default();
    for index in 2..1000 {
        target = dir.join(format!("{stem} ({index}){suffix}"));
        if !target.exists() {
            break;
        }
    }
    target
}

/// Minimal standard-alphabet base64 decoder (no new dependency for one call).
fn decode_base64(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let mut buffer: u32 = 0;
    let mut bits: u32 = 0;
    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b'\r' | b'\n' | b' ' | b'\t' => continue,
            _ => return None,
        };
        buffer = (buffer << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
            buffer &= (1u32 << bits) - 1;
        }
    }
    Some(out)
}

fn write_download(dir: &std::path::Path, raw_name: &str, data: &[u8]) -> Result<PathBuf, String> {
    if data.is_empty() {
        return Err("the download was empty".into());
    }
    if data.len() > 512 * 1024 * 1024 {
        return Err("the download is larger than 512 MB".into());
    }
    std::fs::create_dir_all(dir).map_err(|err| format!("could not create {}: {err}", dir.display()))?;
    let target = unique_path_in(dir, &sanitise_file_name(raw_name));
    std::fs::write(&target, data).map_err(|err| format!("could not write {}: {err}", target.display()))?;
    Ok(target)
}

fn save_download(app: &AppHandle, raw_name: &str, data: &[u8]) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .download_dir()
        .map_err(|err| format!("no Downloads folder: {err}"))?;
    write_download(&dir, raw_name, data)
}

/// Window chrome actions. The app is served from a remote (loopback) origin,
/// where app-defined commands are denied, so the webview reaches this through
/// the `be-window` event; the bundled splash can invoke the command directly.
/// Restore the last windowed bounds saved before maximize.
fn restore_windowed(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let state = app.state::<AppState>();
    let (width, height, x, y) = match state.prefs.lock() {
        Ok(prefs) => (
            prefs.width,
            prefs.height,
            prefs.x.filter(|_| prefs.y.is_some()),
            prefs.y,
        ),
        Err(_) => return,
    };
    let _ = win.set_size(tauri::PhysicalSize::new(width, height));
    if let (Some(x), Some(y)) = (x, y) {
        if is_plausible_window_position(x, y) {
            let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
        }
    }
}

/// Re-assert the native maximize state after Windows restores from minimized.
fn restore_after_unminimize(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Some(win) = app.get_webview_window("main") {
        if state.maximized.load(Ordering::SeqCst) {
            log_line("[window] unminimized -> re-maximize");
            let _ = win.maximize();
            return;
        }
    }
    log_line("[window] unminimized -> restore windowed bounds");
    restore_windowed(app);
}

/// Native maximize/unmaximize. Emulated maximize (manual `set_position`/`set_size`)
/// left the window without the OS maximized style, so the first title-bar drag
/// or Snap gesture restored the small saved bounds instead of behaving normally.
/// Windows 11 respects the taskbar work area for a native maximized frameless
/// window, so native `maximize()` gives a true full-size window with working
/// drag, Snap, and restore.
fn toggle_maximize(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let currently_maximized = win.is_maximized().unwrap_or_else(|_| state.maximized.load(Ordering::SeqCst));
    let next = !currently_maximized;
    state.maximized.store(next, Ordering::SeqCst);
    if let Ok(mut prefs) = state.prefs.lock() {
        if next {
            // Remember the windowed geometry BEFORE maximizing.
            if let (Ok(size), Ok(pos)) = (win.inner_size(), win.outer_position()) {
                if size.width > 200 && size.height > 200 && is_plausible_window_position(pos.x, pos.y) {
                    prefs.width = size.width;
                    prefs.height = size.height;
                    prefs.x = Some(pos.x);
                    prefs.y = Some(pos.y);
                }
            }
        }
        prefs.maximized = next;
        save_prefs(&state.prefs_file, &prefs);
    }
    if next {
        let _ = win.maximize();
    } else {
        let _ = win.unmaximize();
    }
    log_line(&format!("[window] toggle-maximize -> {next}; inner={:?}", win.inner_size().ok()));
}

/// Apply or clear the OS-level glass behind the WebView. Acrylic is the real
/// blur (the CSS cannot blur the desktop); `apply_blur` is the older fallback.
#[cfg(windows)]
fn apply_window_glass(win: &WebviewWindow, enabled: bool) {
    use window_vibrancy::{apply_acrylic, apply_blur, clear_acrylic, clear_blur};
    if enabled {
        match apply_acrylic(win, Some((8, 9, 12, 175))) {
            Ok(()) => log_line("[window] acrylic enabled"),
            Err(err) => {
                log_line(&format!("[window] acrylic failed: {err}; trying blur"));
                match apply_blur(win, Some((10, 10, 12, 200))) {
                    Ok(()) => log_line("[window] blur fallback enabled"),
                    Err(err) => log_line(&format!("[window] blur failed: {err}")),
                }
            }
        }
    } else {
        let _ = clear_acrylic(win);
        let _ = clear_blur(win);
        log_line("[window] glass disabled");
    }
}

#[cfg(not(windows))]
fn apply_window_glass(_win: &WebviewWindow, _enabled: bool) {}

fn set_window_glass(app: &AppHandle, enabled: bool) {
    if let Some(win) = app.get_webview_window("main") {
        apply_window_glass(&win, enabled);
    }
    let state = app.state::<AppState>();
    if let Ok(mut prefs) = state.prefs.lock() {
        if prefs.window_glass != enabled {
            prefs.window_glass = enabled;
            save_prefs(&state.prefs_file, &prefs);
        }
    };
}

fn perform_window_action(app: &AppHandle, action: &str) {
    let win = match app.get_webview_window("main") {
        Some(win) => win,
        None => return,
    };
    log_line(&format!("[window] {action}"));
    match action {
        "minimize" => {
            app.state::<AppState>().was_minimized.store(true, Ordering::SeqCst);
            let _ = win.minimize();
            set_webview_memory(app, WebviewMemoryMode::Idle);
        }
        "toggle-maximize" => toggle_maximize(app),
        "close" => {
            let _ = win.close();
        }
        "start-drag" => {
            let _ = win.start_dragging();
        }
        _ => {}
    }
}

#[tauri::command]
fn desktop_window_action(app: AppHandle, action: String) {
    perform_window_action(&app, &action);
}

fn notify_native(app: &AppHandle, title: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;
    match app.notification().builder().title(title).body(body).show() {
        Ok(()) => log_line(&format!("[notify] sent: {title}")),
        Err(err) => log_line(&format!("[notify] failed: {err}")),
    }
}

#[tauri::command]
fn desktop_notify(app: AppHandle, title: String, body: String) {
    notify_native(&app, &title, &body);
}

// ── Taskbar presence ───────────────────────────────────────────────────────
//
// The page owns the state (it knows the unread count and the preference); Rust
// translates one `be-taskbar` event into the affordances a taskbar button has:
// an overlay badge on the icon (`SetOverlayIcon`) and a one-shot attention
// flash (`FlashWindowEx`) when the operator is elsewhere.
//
// The overlay is drawn, not decoded: a handful of digits does not justify the
// PNG decoder dependency, and nothing from the page crosses the IPC bridge.
//
// Focus deliberately does NOT clear the badge. The page re-emits on focus, and
// a Rust-side clear would race that emit and win often enough to leave a stale
// badge on a page that still considers the item unread. `markTabRead` in the
// notification ledger is the single place unread goes down.

/// The badge text for a count. Anything past 9 collapses to `9+` so the badge
/// stays a single compact character-plus-sign at taskbar size.
#[cfg(target_os = "windows")]
fn overlay_badge_text(count: i64) -> String {
    let count = count.max(0);
    if count > 9 {
        "9+".to_string()
    } else {
        count.to_string()
    }
}

/// Rasterise the badge text at 32×32 with GDI+antialiasing and return one
/// coverage value (0..=1) per pixel. A real UI font (Segoe UI Bold) is used
/// because the taskbar shrinks a 32px overlay to ~16px — the old 3×5 bitmap
/// digits collapsed into illegible blocks there, especially `7`.
#[cfg(target_os = "windows")]
fn render_badge_text(text: &str, size: u32) -> Vec<f32> {
    use std::ffi::c_void;

    #[repr(C)]
    struct Size {
        cx: i32,
        cy: i32,
    }
    #[repr(C)]
    struct BitmapInfoHeader {
        size: u32,
        width: i32,
        height: i32,
        planes: u16,
        bit_count: u16,
        compression: u32,
        size_image: u32,
        x_pels_per_meter: i32,
        y_pels_per_meter: i32,
        clr_used: u32,
        clr_important: u32,
    }
    #[repr(C)]
    struct BitmapInfo {
        header: BitmapInfoHeader,
        colors: [u32; 1],
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn CreateCompatibleDC(hdc: *mut c_void) -> *mut c_void;
        fn CreateDIBSection(
            hdc: *mut c_void,
            pbmi: *const BitmapInfo,
            usage: u32,
            bits: *mut *mut c_void,
            section: *mut c_void,
            offset: u32,
        ) -> *mut c_void;
        fn SelectObject(hdc: *mut c_void, obj: *mut c_void) -> *mut c_void;
        fn DeleteObject(obj: *mut c_void) -> i32;
        fn DeleteDC(hdc: *mut c_void) -> i32;
        fn CreateFontW(
            height: i32,
            width: i32,
            escapement: i32,
            orientation: i32,
            weight: i32,
            italic: u32,
            underline: u32,
            strikeout: u32,
            charset: u32,
            out_precision: u32,
            clip_precision: u32,
            quality: u32,
            pitch_and_family: u32,
            face: *const u16,
        ) -> *mut c_void;
        fn SetBkMode(hdc: *mut c_void, mode: i32) -> i32;
        fn SetBkColor(hdc: *mut c_void, color: u32) -> u32;
        fn SetTextColor(hdc: *mut c_void, color: u32) -> u32;
        fn GetTextExtentPoint32W(
            hdc: *mut c_void,
            text: *const u16,
            len: i32,
            size: *mut Size,
        ) -> i32;
        fn TextOutW(
            hdc: *mut c_void,
            x: i32,
            y: i32,
            text: *const u16,
            len: i32,
        ) -> i32;
        fn SetTextCharacterExtra(hdc: *mut c_void, extra: i32) -> i32;
    }

    let mut coverage = vec![0.0_f32; (size * size) as usize];
    // Em height in pixels: scale down as characters are added so `99+` fits
    // the 25px inner disc without touching the rim.
    let em_height: i32 = match text.chars().count() {
        0 | 1 => 25,
        2 => 19,
        _ => 14,
    };
    let wide_text: Vec<u16> = text.encode_utf16().collect();
    let wide_face: Vec<u16> = "Segoe UI".encode_utf16().chain(Some(0)).collect();

    unsafe {
        let hdc = CreateCompatibleDC(std::ptr::null_mut());
        if hdc.is_null() {
            return coverage;
        }
        let header = BitmapInfoHeader {
            size: std::mem::size_of::<BitmapInfoHeader>() as u32,
            width: size as i32,
            height: -(size as i32), // top-down
            planes: 1,
            bit_count: 32,
            compression: 0, // BI_RGB
            size_image: 0,
            x_pels_per_meter: 0,
            y_pels_per_meter: 0,
            clr_used: 0,
            clr_important: 0,
        };
        let bmi = BitmapInfo {
            header,
            colors: [0],
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        let bitmap = CreateDIBSection(hdc, &bmi, 0, &mut bits, std::ptr::null_mut(), 0);
        if bitmap.is_null() || bits.is_null() {
            DeleteDC(hdc);
            return coverage;
        }
        // 400 = FW_BOLD, 4 = ANTIALIASED_QUALITY (grayscale, no ClearType).
        let font = CreateFontW(
            -em_height,
            0,
            0,
            0,
            700,
            0,
            0,
            0,
            1,
            0,
            0,
            4,
            0,
            wide_face.as_ptr(),
        );
        let old_bitmap = SelectObject(hdc, bitmap);
        let old_font = if font.is_null() {
            std::ptr::null_mut()
        } else {
            SelectObject(hdc, font)
        };
        std::ptr::write_bytes(bits as *mut u8, 0, (size * size * 4) as usize);
        SetBkMode(hdc, 1); // TRANSPARENT
        SetBkColor(hdc, 0);
        SetTextColor(hdc, 0x00FF_FFFF);
        let _ = SetTextCharacterExtra(hdc, 0);

        let mut extent = Size { cx: 0, cy: 0 };
        GetTextExtentPoint32W(
            hdc,
            wide_text.as_ptr(),
            wide_text.len() as i32,
            &mut extent,
        );
        let x = ((size as i32) - extent.cx) / 2;
        let y = ((size as i32) - extent.cy) / 2;
        TextOutW(
            hdc,
            x,
            y,
            wide_text.as_ptr(),
            wide_text.len() as i32,
        );

        let pixels = std::slice::from_raw_parts(bits as *const u8, (size * size * 4) as usize);
        for i in 0..coverage.len() {
            // BGRA: red channel is the second byte and equals the grayscale
            // coverage of white text drawn over a black background.
            coverage[i] = pixels[i * 4 + 2] as f32 / 255.0;
        }

        if !old_font.is_null() {
            SelectObject(hdc, old_font);
        }
        if !font.is_null() {
            DeleteObject(font);
        }
        SelectObject(hdc, old_bitmap);
        DeleteObject(bitmap);
        DeleteDC(hdc);
    }
    coverage
}

/// A red disc with a darker rim and the unread count painted in white. The
/// font shrinks as characters are added so one to three characters always
/// fit: 25px for one digit, 19px for two, 14px fallback.
///
/// Rasterising a 32px asset avoids pulling Tauri's `image-png` decoder into
/// the shell, and supersampling makes it crisp at any taskbar scale.
#[cfg(target_os = "windows")]
fn overlay_unread_image(count: i64) -> tauri::image::Image<'static> {
    const SIZE: u32 = 32;
    const SAMPLES: u32 = 4;
    const DOT: [f32; 3] = [239.0, 68.0, 68.0]; // red-500
    const RIM: [f32; 3] = [127.0, 29.0, 29.0]; // red-800
    const INK: [f32; 3] = [255.0, 255.0, 255.0];

    let text = overlay_badge_text(count);
    let coverage = render_badge_text(&text, SIZE);

    let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];
    let center = (SIZE as f32 - 1.0) / 2.0;
    let outer = 16.0_f32;
    let inner = 13.5_f32;
    let samples = (SAMPLES * SAMPLES) as f32;

    for y in 0..SIZE {
        for x in 0..SIZE {
            let (mut covered, mut dot, mut rim, mut ink) = (0.0_f32, 0.0_f32, 0.0_f32, 0.0_f32);
            for sy in 0..SAMPLES {
                for sx in 0..SAMPLES {
                    let px = x as f32 + (sx as f32 + 0.5) / SAMPLES as f32;
                    let py = y as f32 + (sy as f32 + 0.5) / SAMPLES as f32;
                    let dist = ((px - center).powi(2) + (py - center).powi(2)).sqrt();
                    if dist > outer {
                        continue;
                    }
                    covered += 1.0;
                    if dist <= inner {
                        dot += 1.0;
                    } else {
                        rim += 1.0;
                    }
                    // Sample the antialiased text coverage map.
                    let tx = (px.floor() as u32).min(SIZE - 1);
                    let ty = (py.floor() as u32).min(SIZE - 1);
                    ink += coverage[(ty * SIZE + tx) as usize];
                }
            }
            if covered <= 0.0 {
                continue;
            }
            // Blend the white glyph over the red disc. Both use the same
            // coverage, so the rim stays visible around the text.
            let ink_ratio = ink / covered;
            let base = |channel: usize, dot: f32, rim: f32| {
                (dot * DOT[channel] + rim * RIM[channel]) / covered
            };
            let idx = ((y * SIZE + x) * 4) as usize;
            for channel in 0..3 {
                let red = base(channel, dot, rim);
                rgba[idx + channel] = (red * (1.0 - ink_ratio) + INK[channel] * ink_ratio) as u8;
            }
            rgba[idx + 3] = (covered / samples * 255.0).round() as u8;
        }
    }
    tauri::image::Image::new_owned(rgba, SIZE, SIZE)
}

/// `count == 0` removes the badge. Windows paints the number itself on the
/// overlay icon; macOS and Linux use the native count where supported.
fn set_taskbar_badge(app: &AppHandle, count: i64) {
    let count = count.max(0);
    app.state::<AppState>()
        .taskbar_unread
        .store(count, Ordering::SeqCst);

    let Some(win) = app.get_webview_window("main") else {
        return;
    };

    #[cfg(target_os = "windows")]
    {
        let icon = if count > 0 {
            Some(overlay_unread_image(count))
        } else {
            None
        };
        if let Err(err) = win.set_overlay_icon(icon) {
            log_line(&format!("[taskbar] overlay failed: {err}"));
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Err(err) = win.set_badge_count(if count > 0 { Some(count) } else { None }) {
            log_line(&format!("[taskbar] badge failed: {err}"));
        }
    }
}

/// Indeterminate taskbar progress while a stream is doing work. `None` clears
/// it. Windows treats this as the green sweeping bar on the button, which is the
/// same cue ChatGPT and Teams use for "thinking"; Linux/macOS apply it app-wide
/// where the launcher supports it.
fn set_taskbar_progress(app: &AppHandle, working: bool) {
    app.state::<AppState>()
        .taskbar_working
        .store(working, Ordering::SeqCst);

    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let state = tauri::window::ProgressBarState {
        status: if working {
            Some(tauri::window::ProgressBarStatus::Indeterminate)
        } else {
            Some(tauri::window::ProgressBarStatus::None)
        },
        progress: None,
    };
    if let Err(err) = win.set_progress_bar(state) {
        log_line(&format!("[taskbar] progress failed: {err}"));
    }
}

/// Ask for attention once. `Critical` keeps flashing until the window is
/// focused; `Focused(true)` clears it. A hidden (keep-warm) window has no
/// taskbar button, so there is nothing to flash.
fn flash_taskbar(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    if !win.is_visible().unwrap_or(true) || win.is_focused().unwrap_or(false) {
        return;
    }
    if let Err(err) = win.request_user_attention(Some(tauri::UserAttentionType::Critical)) {
        log_line(&format!("[taskbar] attention request failed: {err}"));
    }
}

/// Re-assert the badge/progress and stop any flash after the window regains
/// focus. Windows drops both when it recreates the taskbar button.
fn on_window_focused(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.request_user_attention(None);
    }
    let state = app.state::<AppState>();
    let count = state.taskbar_unread.load(Ordering::SeqCst);
    let working = state.taskbar_working.load(Ordering::SeqCst);
    if count > 0 {
        set_taskbar_badge(app, count);
    }
    if working {
        set_taskbar_progress(app, true);
    }
}

#[tauri::command]
fn desktop_toggle_fullscreen(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let full = win.is_fullscreen().unwrap_or(false);
        let _ = win.set_fullscreen(!full);
    }
}

#[tauri::command]
fn desktop_devtools(app: AppHandle) {
    #[cfg(debug_assertions)]
    if let Some(win) = app.get_webview_window("main") {
        win.open_devtools();
    }
    #[cfg(not(debug_assertions))]
    let _ = &app;
}

#[tauri::command]
fn desktop_retry(app: AppHandle) {
    start_supervisor(app);
}

/// The branded fallback's primary action.
///
/// `desktop_retry` always restarts supervision, which is the right move after a
/// crash but adds seconds of boot noise when the server is in fact alive and a
/// single navigation failed. Probe the loopback port first (a TCP connect is the
/// cheapest honest liveness check) and only start the supervisor when it is
/// actually down.
#[tauri::command]
fn desktop_reopen(app: AppHandle) {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], app_port()));
    let live = std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(400)).is_ok();
    log_line(&format!(
        "[shell] retry: local service {}",
        if live { "alive" } else { "down" }
    ));
    if live {
        navigate_to_app(&app);
    } else {
        start_supervisor(app);
    }
}

#[tauri::command]
fn desktop_info(state: tauri::State<AppState>) -> serde_json::Value {
    serde_json::json!({
        "root": state.root.to_string_lossy(),
        "port": app_port(),
        "keepWarm": state.prefs.lock().map(|p| p.keep_warm).unwrap_or(false),
        "autoStart": state.prefs.lock().map(|p| p.auto_start).unwrap_or(false),
    })
}

fn show_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        set_webview_memory(app, WebviewMemoryMode::Active);
    }
}

/// How the shell wants WebView2 to treat memory/paint state right now.
#[derive(Clone, Copy, PartialEq, Eq)]
enum WebviewMemoryMode {
    /// Visible/focused window: normal memory target, resume if suspended.
    Active,
    /// Minimized or closed-to-tray: lower the target and try to suspend.
    Idle,
    /// `--background` startup: lower the target, but do not suspend until the
    /// first navigation and app hydration have had time to finish.
    Boot,
    /// Window visible but unfocused for a while: lower the memory target while
    /// keeping paint/streaming alive (no `TrySuspend`).
    Unfocused,
}

/// Ask WebView2 to lower its memory target while the window is minimized or
/// closed-to-tray, and restore normal usage when it is shown again. Best-effort:
/// older WebView2 runtimes without `ICoreWebView2_19` simply ignore it.
///
/// Suspension is tracked because `TrySuspend` completes asynchronously. If the
/// window is restored while a suspend is in flight, the completion handler
/// sees the new `Active` state and resumes instead of leaving a blank window.
fn set_webview_memory(app: &AppHandle, mode: WebviewMemoryMode) {
    let state = app.state::<AppState>();
    let target_low = mode != WebviewMemoryMode::Active;
    let was_low = state.webview_low.swap(target_low, Ordering::SeqCst);
    if mode == WebviewMemoryMode::Active
        && !was_low
        && !state.webview_suspended.load(Ordering::SeqCst)
        && !state.suspend_in_flight.load(Ordering::SeqCst)
    {
        // Already active; resized/focus events are frequent, keep this cheap.
        return;
    }
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let app_for_webview = app.clone();
    let _ = win.with_webview(move |platform| {
        apply_webview_memory(app_for_webview, platform, target_low, mode);
    });
}

#[cfg(windows)]
fn apply_webview_memory(
    app: AppHandle,
    platform: tauri::webview::PlatformWebview,
    target_low: bool,
    mode: WebviewMemoryMode,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, ICoreWebView2_3, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL,
    };
    use webview2_com::TrySuspendCompletedHandler;
    use windows_core::Interface;

    let controller = platform.controller();
    let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
        return;
    };
    if let Ok(webview) = core.cast::<ICoreWebView2_19>() {
        let level = COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL(if target_low { 1 } else { 0 });
        let _ = unsafe { webview.SetMemoryUsageTargetLevel(level) };
    }
    let Ok(webview3) = core.cast::<ICoreWebView2_3>() else {
        return;
    };
    match mode {
        WebviewMemoryMode::Active => {
            app.state::<AppState>()
                .webview_suspended
                .store(false, Ordering::SeqCst);
            let _ = unsafe { webview3.Resume() };
        }
        WebviewMemoryMode::Boot | WebviewMemoryMode::Unfocused => {
            // Low target only; keep the renderer live so streaming/timers work.
            let state = app.state::<AppState>();
            if state.webview_suspended.swap(false, Ordering::SeqCst) {
                let _ = unsafe { webview3.Resume() };
            }
        }
        WebviewMemoryMode::Idle => {
            let state = app.state::<AppState>();
            if !state.webview_low.load(Ordering::SeqCst) {
                return; // restored before this ran
            }
            if state.webview_suspended.load(Ordering::SeqCst) {
                return;
            }
            if state.suspend_in_flight.swap(true, Ordering::SeqCst) {
                return;
            }
            let resume_handle = app.clone();
            let handler = TrySuspendCompletedHandler::create(Box::new(move |result, ok| {
                let state = resume_handle.state::<AppState>();
                state.suspend_in_flight.store(false, Ordering::SeqCst);
                if result.is_ok() && ok {
                    state.webview_suspended.store(true, Ordering::SeqCst);
                }
                if !state.webview_low.load(Ordering::SeqCst) {
                    // The window came back while the suspend was completing.
                    set_webview_memory(&resume_handle, WebviewMemoryMode::Active);
                }
                Ok(())
            }));
            if unsafe { webview3.TrySuspend(&handler) }.is_err() {
                state.suspend_in_flight.store(false, Ordering::SeqCst);
            }
        }
    }
}

#[cfg(not(windows))]
fn apply_webview_memory(
    _app: AppHandle,
    _platform: tauri::webview::PlatformWebview,
    _target_low: bool,
    _mode: WebviewMemoryMode,
) {
}

/// Windows parks minimized (and some hidden) windows at the `(-32000, -32000)`
/// sentinel. Legitimately negative coordinates exist for monitors left of or
/// above the primary one, but those are thousands, not tens of thousands.
const MINIMIZED_POSITION_SENTINEL: i32 = -30_000;

/// True for real restore coordinates; false for Windows' minimized sentinel.
fn is_plausible_window_position(x: i32, y: i32) -> bool {
    x > MINIMIZED_POSITION_SENTINEL && y > MINIMIZED_POSITION_SENTINEL
}

/// Logical (width, height, x, y) for the monitor work area to open a maximized
/// window at full size immediately (no small-window flash before maximize).
fn maximized_logical_bounds(app: &AppHandle, prefs: &Prefs) -> Option<(f64, f64, f64, f64)> {
    let saved_position = prefs
        .x
        .zip(prefs.y)
        .filter(|&(x, y)| is_plausible_window_position(x, y));
    let monitor = app
        .available_monitors()
        .ok()
        .and_then(|monitors| {
            monitors.into_iter().find(|monitor| {
                let origin = monitor.position();
                let size = monitor.size();
                match saved_position {
                    Some((x, y)) => {
                        x >= origin.x
                            && x < origin.x + size.width as i32
                            && y >= origin.y
                            && y < origin.y + size.height as i32
                    }
                    None => false,
                }
            })
        })
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let work = monitor.work_area();
    let scale = monitor.scale_factor().max(0.5);
    Some((
        work.size.width as f64 / scale,
        work.size.height as f64 / scale,
        work.position.x as f64 / scale,
        work.position.y as f64 / scale,
    ))
}

/// Saved bounds can exceed the monitor's WORK AREA (a previous resize, a
/// different taskbar size, a resolution change). Restoring them verbatim puts
/// the bottom of the frameless window under the Windows taskbar. Clamp both the
/// size and the position to the work area of the monitor the window belongs to.
fn clamped_bounds(app: &AppHandle, prefs: &Prefs) -> (f64, f64, Option<(f64, f64)>) {
    // A minimized sentinel left behind by an older build is not a real point:
    // treat it as unset so the window centers on the primary monitor instead of
    // being clamped to its top-left corner.
    let saved_position = prefs
        .x
        .zip(prefs.y)
        .filter(|&(x, y)| is_plausible_window_position(x, y));
    // Pick the monitor that physically contains the saved point. `monitor_from_point`
    // takes LOGICAL coordinates, while prefs are physical, so scan the monitor
    // rects directly and fall back to the primary monitor.
    let monitor = app
        .available_monitors()
        .ok()
        .and_then(|monitors| {
            monitors.into_iter().find(|monitor| {
                let origin = monitor.position();
                let size = monitor.size();
                match saved_position {
                    Some((x, y)) => {
                        x >= origin.x
                            && x < origin.x + size.width as i32
                            && y >= origin.y
                            && y < origin.y + size.height as i32
                    }
                    None => false,
                }
            })
        })
        .or_else(|| app.primary_monitor().ok().flatten());

    let Some(monitor) = monitor else {
        return (
            prefs.width as f64,
            prefs.height as f64,
            saved_position.map(|(x, y)| (x as f64, y as f64)),
        );
    };

    let work = monitor.work_area();
    // Builder sizes/positions are LOGICAL; prefs and the work area are physical.
    let scale = monitor.scale_factor().max(0.5);
    let min_w = 880.0 * scale;
    let min_h = 620.0 * scale;
    let max_w = (work.size.width as f64).max(min_w);
    let max_h = (work.size.height as f64).max(min_h);
    let width_px = (prefs.width as f64).clamp(min_w, max_w);
    let height_px = (prefs.height as f64).clamp(min_h, max_h);

    let position = saved_position.map(|(x, y)| {
        let max_x = (work.position.x + work.size.width as i32 - width_px as i32).max(work.position.x);
        let max_y = (work.position.y + work.size.height as i32 - height_px as i32).max(work.position.y);
        (
            x.clamp(work.position.x, max_x) as f64 / scale,
            y.clamp(work.position.y, max_y) as f64 / scale,
        )
    });

    (width_px / scale, height_px / scale, position)
}

fn build_window(app: &AppHandle, prefs: &Prefs) -> tauri::Result<WebviewWindow> {
    let (width, height, position) = if prefs.maximized {
        if let Some((w, h, x, y)) = maximized_logical_bounds(app, prefs) {
            (w, h, Some((x, y)))
        } else {
            clamped_bounds(app, prefs)
        }
    } else {
        clamped_bounds(app, prefs)
    };
    let app_for_new_window = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App(SPLASH.into()))
        .title("Black Eclipse")
        .inner_size(width, height)
        .min_inner_size(880.0, 620.0)
        // Frameless: the app's own tab strip is the title bar (drag region +
        // minimize/maximize/close). The native title text/logo is gone; the
        // title stays for the taskbar and accessibility.
        .decorations(false)
        // WebView2 replaces the page's HTML5 drag-and-drop handler with Tauri's
        // own file-drop handler. That silently kills every `draggable` element
        // in the app (tab reordering, workspace widgets, chart symbol drops).
        // The app uses HTML5 DnD, never Tauri's DragDropEvent, so opt out.
        .disable_drag_drop_handler()
        .initialization_script(INIT_SCRIPT)
        // The window only ever shows documents this shell can brand. A link to
        // a remote page used to navigate the WebView away from the app (and,
        // offline, render Edge's own error page). Cancelling it and handing the
        // URL to the OS browser keeps the app window on-brand; returning false
        // cancels the navigation without creating an error document.
        .on_navigation(|url| {
            if is_bundled_asset(url) || is_app_origin(url) {
                return true;
            }
            if matches!(url.scheme(), "http" | "https") {
                log_line(&format!("[navigation] external link -> browser: {url}"));
                open_external(url.as_str());
            } else {
                log_line(&format!("[navigation] refused non-web navigation: {url}"));
            }
            false
        })
        // `window.open` / `target="_blank"` is not hosted by this single-window
        // shell. Open it in the real browser instead of silently swallowing it.
        .on_new_window(move |url, _features| {
            if is_app_origin(&url) {
                // An in-app popout (the terminal dock) belongs in the one shell
                // window: the app has no second branded window.
                if let Some(win) = app_for_new_window.get_webview_window("main") {
                    let _ = win.navigate(url);
                }
            } else if matches!(url.scheme(), "http" | "https") {
                open_external(url.as_str());
            }
            tauri::webview::NewWindowResponse::Deny
        });

    // A transparent window is what lets the acrylic/blur layer show through the
    // WebView. The app paints an opaque background when the glass setting is
    // off, so transparency itself is always safe.
    #[cfg(windows)]
    {
        builder = builder
            .transparent(true)
            .background_color(tauri::window::Color(0, 0, 0, 0));
    }
    #[cfg(not(windows))]
    {
        builder = builder.background_color(tauri::window::Color(10, 10, 12, 255));
    }

    if let Some((x, y)) = position {
        builder = builder.position(x, y);
    } else {
        builder = builder.center();
    }

    let win = builder.build()?;

    // Remember the bundled document (the branded fallback) before the app is
    // ever navigated to it. `url()` is the source WebView2 has already been
    // given; validate it so a not-yet-committed `about:blank` can never become
    // the fallback target.
    let splash = win
        .url()
        .ok()
        .filter(is_bundled_asset)
        .unwrap_or_else(default_splash_url);
    if let Ok(mut slot) = app.state::<AppState>().splash_url.lock() {
        *slot = Some(splash);
    }

    apply_window_glass(&win, prefs.window_glass);

    log_line(&format!(
        "[window] restore inner={}x{} logical at {:?}; actual={:?}",
        width.round(),
        height.round(),
        position,
        win.inner_size().ok()
    ));

    if prefs.maximized {
        // Native maximize sets the real OS maximized style so dragging, Snap
        // and restore all behave properly. The builder already opened at the
        // work-area size, so there is no small-window flash.
        let _ = win.maximize();
        log_line(&format!(
            "[window] native maximize -> inner={:?} outer={:?}",
            win.inner_size().ok(),
            win.outer_size().ok()
        ));
    }

    Ok(win)
}

fn persist_bounds(app: &AppHandle) {
    let state = app.state::<AppState>();
    // Emulated maximize must not overwrite the saved WINDOWED geometry.
    if state.maximized.load(Ordering::SeqCst) {
        return;
    }
    let prefs_file = state.prefs_file.clone();
    let win = match app.get_webview_window("main") {
        Some(w) => w,
        None => return,
    };
    // Minimizing emits Moved/Resized with Windows' -32000 sentinel position
    // and a 0x0 size. Never let that overwrite the remembered restore geometry
    // (and do not consume the throttle slot, so a quick restore still saves).
    if win.is_minimized().unwrap_or(false) {
        return;
    }

    if win.is_maximized().unwrap_or(false) {
        // Never record the maximized geometry as the restore geometry.
        if let Ok(mut prefs) = state.prefs.lock() {
            prefs.maximized = true;
            save_prefs(&prefs_file, &prefs);
        }
        return;
    }

    // Windows emits drag/resize events continuously; write at most ~2/second.
    let allowed = match state.last_bounds_save.lock() {
        Ok(mut last) => {
            if last.elapsed() < Duration::from_millis(400) {
                false
            } else {
                *last = Instant::now();
                true
            }
        }
        Err(_) => true,
    };
    if !allowed {
        return;
    }

    let size = win.inner_size().ok();
    let pos = win.outer_position().ok();
    write_bounds(&state, size, pos);
}

/// Split out of `persist_bounds` so the `MutexGuard` temporary is dropped at
/// the call boundary instead of at the end of the caller's scope.
fn write_bounds(state: &AppState, size: Option<tauri::PhysicalSize<u32>>, pos: Option<tauri::PhysicalPosition<i32>>) {
    if let Ok(mut prefs) = state.prefs.lock() {
        if let Some(size) = size {
            if size.width > 200 && size.height > 200 {
                prefs.width = size.width;
                prefs.height = size.height;
            }
        }
        if let Some(pos) = pos {
            if is_plausible_window_position(pos.x, pos.y) {
                prefs.x = Some(pos.x);
                prefs.y = Some(pos.y);
            }
        }
        prefs.maximized = false;
        save_prefs(&state.prefs_file, &prefs);
    }
}

fn main() {
    let _ = SHELL_START.set(Instant::now());
    // WebView2 draws its own media-consent dialog in the top-left corner of the
    // window: it cannot be themed, moved, or anchored to the mic that asked.
    // The app takes responsibility for that consent in the composer instead
    // (VoiceInputButton's "Allow" card), so the native dialog is suppressed for
    // this process. The window only ever loads our own loopback origin, and
    // this switch affects the consent UI only — the real microphone is used.
    #[cfg(windows)]
    {
        let existing = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
        let mut merged = existing.trim().to_string();
        // Voice input consent UI stays suppressed for our own loopback origin.
        // Memory flags: cap the V8 old-space and prefer size over speed, keep a
        // single renderer process for the one webview, disable background
        // prerender/bfcache-style features, and cap the HTTP disk cache. Users
        // who already passed their own `--js-flags` keep their setting.
        let flags: [(&str, &str); 6] = [
            ("--use-fake-ui-for-media-stream", "--use-fake-ui-for-media-stream"),
            (
                "--js-flags",
                "--js-flags=\"--max-old-space-size=256 --optimize-for-size\"",
            ),
            ("--renderer-process-limit", "--renderer-process-limit=1"),
            (
                "--disable-features",
                "--disable-features=BackForwardCache,Translate,MediaRouter,OptimizationHints,Spellcheck",
            ),
            ("--disk-cache-size", "--disk-cache-size=33554432"),
            (
                "--disable-background-networking",
                "--disable-background-networking",
            ),
        ];
        for (needle, flag) in flags {
            if !existing.contains(needle) {
                if !merged.is_empty() {
                    merged.push(' ');
                }
                merged.push_str(flag);
            }
        }
        if merged != existing {
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", merged);
        }
    }

    let root = match resolve_root() {
        Some(r) => r,
        None => {
            // Nothing to attach to the UI yet; fail loudly in the log.
            eprintln!("[black-eclipse] could not locate the application root (scripts/desktop-server.js)");
            return;
        }
    };

    // Runtime state prefers the install directory (works for a per-user install
    // and for a checkout) but falls back beside the user's data when the install
    // is read-only — a system-wide .deb lives under /usr/lib, owned by root.
    let mut runtime_dir = root.join(".black-eclipse");
    if fs::create_dir_all(&runtime_dir).is_err() {
        let fallback = data_fallback_dir(&root).join(".runtime");
        match fs::create_dir_all(&fallback) {
            Ok(()) => {
                runtime_dir = fallback;
                eprintln!(
                    "[black-eclipse] install directory is not writable; runtime state goes to {}",
                    runtime_dir.to_string_lossy()
                );
            }
            Err(err) => eprintln!("[black-eclipse] no writable runtime directory: {err}"),
        }
    }
    let prefs_file = runtime_dir.join("desktop-prefs.json");
    let log_file = runtime_dir.join("desktop-native.log");
    std::env::set_var("BE_DESKTOP_LOG", &log_file);

    let mut prefs = load_prefs(&prefs_file);
    migrate_prefs(&prefs_file, &mut prefs);
    // Always launch full size: a stale `maximized: false` (e.g. from a drag or
    // an older build) must not leave the app opening at half the screen.
    if !prefs.maximized {
        prefs.maximized = true;
        save_prefs(&prefs_file, &prefs);
    }

    log_line(&format!(
        "[shell] starting — root={} port={}",
        root.to_string_lossy(),
        app_port()
    ));

    // Tauri's capability URL patterns cannot wildcard the port, so IPC (and with
    // it desktop notifications) is only granted on the canonical port. Say so
    // instead of letting a non-default port fail silently.
    if app_port() != APP_PORT && app_port() != DEV_PORT {
        log_line(&format!(
            "[shell] WARNING: port {} is not a channel port ({APP_PORT} stable / {DEV_PORT} dev); \
             desktop notifications will not work because the app origin is not in the IPC allowlist",
            app_port()
        ));
    }

    // §7: never open a window that cannot render. WebView2 ships with Windows 11
    // but not every Windows 10 machine.
    #[cfg(windows)]
    match webview2_version() {
        Some(version) => log_line(&format!("[shell] WebView2 runtime {version}")),
        None => {
            log_line("[shell] WebView2 runtime not found");
            message_box(
                "Black Eclipse needs the Microsoft Edge WebView2 Runtime, which is not installed.\n\n\
                 Windows 10 does not always include it. Install it once from:\n\
                 https://developer.microsoft.com/microsoft-edge/webview2/\n\n\
                 Then open Black Eclipse again. The installer can also do this for you: \
                 run BlackEclipse-Setup.exe again and it will install the runtime.",
            );
            return;
        }
    }

    // macOS (WKWebView) and Linux (WebKitGTK) use an OS-provided webview, so
    // there is nothing to detect there.
    #[cfg(not(windows))]
    log_line("[shell] using the system webview (no runtime probe needed)");

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_window(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .manage(browser::BrowserState::default())
        .manage(AppState {
            root: root.clone(),
            runtime_dir: runtime_dir.clone(),
            prefs_file: prefs_file.clone(),
            prefs: Mutex::new(prefs.clone()),
            child: Mutex::new(None),
            last_bounds_save: Mutex::new(Instant::now() - Duration::from_secs(2)),
            supervising: AtomicBool::new(false),
            owns_server: AtomicBool::new(false),
            quitting: AtomicBool::new(false),
            maximized: AtomicBool::new(prefs.maximized),
            taskbar_unread: AtomicI64::new(0),
            taskbar_working: AtomicBool::new(false),
            splash_url: Mutex::new(None),
            recovering: AtomicBool::new(false),
            watchdog: AtomicBool::new(false),
            server_ready: AtomicBool::new(false),
            webview_low: AtomicBool::new(false),
            webview_suspended: AtomicBool::new(false),
            suspend_in_flight: AtomicBool::new(false),
            was_minimized: AtomicBool::new(false),
            unfocus_gen: AtomicU64::new(0),
            unfocus_timer_active: AtomicBool::new(false),
            unfocus_deadline: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            desktop_notify,
            desktop_retry,
            desktop_reopen,
            desktop_window_action,
            desktop_toggle_fullscreen,
            desktop_devtools,
            desktop_diag_report,
            desktop_info,
            desktop_log_path,
            desktop_open_log
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            // Spawn the Node/Next server in parallel with WebView2 window creation
            // instead of waiting for `build_window()` (~630 ms) to finish first.
            start_supervisor(handle.clone());
            let win = build_window(&handle, &prefs)?;
            log_line("[shell] window built");
            browser::install(&handle);

            // Own every failed navigation from the first page load. Windows is
            // where WebView2 paints its own Edge/Bing error document; other
            // platforms use their own system webviews (see the module docs).
            #[cfg(windows)]
            install_offline_guard(&handle, &win);

            // If the server already finished starting (or attached) while WebView2
            // was initializing, navigate immediately now that the window exists.
            if handle.state::<AppState>().server_ready.load(Ordering::SeqCst) {
                navigate_to_app(&handle);
            }

            // Launched by the sign-in entry: show on the taskbar, minimized —
            // never hidden, because a hidden window has no taskbar button and
            // the operator needs to see that it is running.
            if std::env::args().any(|arg| arg == "--background") {
                handle
                    .state::<AppState>()
                    .was_minimized
                    .store(true, Ordering::SeqCst);
                let _ = win.minimize();
                // Lower the memory target now, but do not TrySuspend while the
                // splash, server handshake and first app navigation are still
                // booting: a suspended WebView can strand the first paint until
                // a later focus event resumes it. Suspend once boot has settled.
                set_webview_memory(&handle, WebviewMemoryMode::Boot);
                let boot_app = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(10));
                    let state = boot_app.state::<AppState>();
                    if state.quitting.load(Ordering::SeqCst) {
                        return;
                    }
                    let still_minimized = boot_app
                        .get_webview_window("main")
                        .and_then(|w| w.is_minimized().ok())
                        .unwrap_or(false);
                    if still_minimized && state.webview_low.load(Ordering::SeqCst) {
                        set_webview_memory(&boot_app, WebviewMemoryMode::Idle);
                    }
                });
                log_line("[shell] started with --background (minimized)");
            }

            // --- window lifecycle -------------------------------------------------
            let win_for_events = win.clone();
            let app_for_events = handle.clone();
            win.on_window_event(move |event| match event {
                WindowEvent::CloseRequested { api, .. } => {
                    let state = app_for_events.state::<AppState>();
                    let keep_warm = state
                        .prefs
                        .lock()
                        .map(|p| p.keep_warm)
                        .unwrap_or(false);
                    let quitting = state.quitting.load(Ordering::SeqCst);
                    if keep_warm && !quitting {
                        // Keep the server warm so reopening is instant. Minimize,
                        // not hide: a hidden window has no taskbar button, which
                        // would remove the badge, the progress bar and the flash —
                        // exactly the affordances a background app needs. This is
                        // also what the reference apps do.
                        api.prevent_close();
                        log_line("[shell] window minimized (keep-warm)");
                        app_for_events
                            .state::<AppState>()
                            .was_minimized
                            .store(true, Ordering::SeqCst);
                        let _ = win_for_events.minimize();
                        set_webview_memory(&app_for_events, WebviewMemoryMode::Idle);
                    } else {
                        log_line("[shell] window closed — quitting");
                        let _ = win_for_events.hide();
                        let state = app_for_events.state::<AppState>();
                        state.quitting.store(true, Ordering::SeqCst);
                        kill_tree(&state);
                        app_for_events.exit(0);
                    }
                }
                WindowEvent::Moved(_) => {
                    persist_bounds(&app_for_events);
                }
                WindowEvent::Resized(size) => {
                    let state = app_for_events.state::<AppState>();
                    // Minimized windows report 0x0 / the tiny taskbar
                    // placeholder and tao also emits a frame-change resize
                    // while minimizing. Neither is a restore.
                    let minimized = win_for_events.is_minimized().unwrap_or(false)
                        || size.width == 0
                        || size.height == 0
                        || (size.width < 320 && size.height < 120);
                    if minimized {
                        state.was_minimized.store(true, Ordering::SeqCst);
                        // Minimizing via the title-bar button also emits Resized
                        // (not just keep-warm CloseRequested): lower the target
                        // and suspend the hidden renderer here too.
                        set_webview_memory(&app_for_events, WebviewMemoryMode::Idle);
                        return;
                    }
                    // A real size after minimize is the restore. Re-apply the
                    // intended geometry (full work area when maximized, or the
                    // saved windowed bounds) so Windows cannot settle on a
                    // smaller restore rect. This also covers restores that
                    // never produce Focused(true).
                    if state.was_minimized.swap(false, Ordering::SeqCst) {
                        restore_after_unminimize(&app_for_events);
                    }
                    set_webview_memory(&app_for_events, WebviewMemoryMode::Active);
                    persist_bounds(&app_for_events);
                }
                WindowEvent::Focused(true) => {
                    let state = app_for_events.state::<AppState>();
                    state.unfocus_gen.fetch_add(1, Ordering::SeqCst);
                    if let Ok(mut deadline) = state.unfocus_deadline.lock() {
                        *deadline = None;
                    }
                    if !win_for_events.is_minimized().unwrap_or(false)
                        && state.was_minimized.swap(false, Ordering::SeqCst)
                    {
                        restore_after_unminimize(&app_for_events);
                    }
                    set_webview_memory(&app_for_events, WebviewMemoryMode::Active);
                    on_window_focused(&app_for_events);
                }
                WindowEvent::Focused(false) => {
                    // Visible but unfocused for 60 s: lower WebView2's memory
                    // target without suspending, so background streaming and
                    // timers keep working while Chromium releases caches.
                    // Coalesce into at most one timer thread so rapid Alt-Tab
                    // never spawns a storm of sleeping OS threads or fires early.
                    let state = app_for_events.state::<AppState>();
                    state.unfocus_gen.fetch_add(1, Ordering::SeqCst);
                    if let Ok(mut deadline) = state.unfocus_deadline.lock() {
                        *deadline = Some(Instant::now() + Duration::from_secs(60));
                    }
                    if !state.unfocus_timer_active.swap(true, Ordering::SeqCst) {
                        let focus_app = app_for_events.clone();
                        std::thread::spawn(move || {
                            loop {
                                let state = focus_app.state::<AppState>();
                                let (gen, target) = {
                                    let deadline = state
                                        .unfocus_deadline
                                        .lock()
                                        .ok()
                                        .and_then(|d| *d);
                                    (state.unfocus_gen.load(Ordering::SeqCst), deadline)
                                };
                                let Some(target) = target else {
                                    state.unfocus_timer_active.store(false, Ordering::SeqCst);
                                    // Re-check once in case a blur arrived just before clearing.
                                    let pending = state
                                        .unfocus_deadline
                                        .lock()
                                        .ok()
                                        .and_then(|d| *d)
                                        .is_some();
                                    if pending && !state.unfocus_timer_active.swap(true, Ordering::SeqCst) {
                                        continue;
                                    }
                                    return;
                                };
                                let now = Instant::now();
                                if now < target {
                                    std::thread::sleep(target - now);
                                    continue;
                                }
                                if state.quitting.load(Ordering::SeqCst) {
                                    state.unfocus_timer_active.store(false, Ordering::SeqCst);
                                    return;
                                }
                                if state.unfocus_gen.load(Ordering::SeqCst) != gen {
                                    continue;
                                }
                                if let Ok(mut deadline) = state.unfocus_deadline.lock() {
                                    *deadline = None;
                                }
                                if let Some(win) = focus_app.get_webview_window("main") {
                                    if !win.is_focused().unwrap_or(false)
                                        && !win.is_minimized().unwrap_or(false)
                                    {
                                        set_webview_memory(&focus_app, WebviewMemoryMode::Unfocused);
                                    }
                                }
                            }
                        });
                    }
                }
                _ => {}
            });

            // --- tray -------------------------------------------------------------
            let open_item = MenuItem::with_id(&handle, "open", "Open Black Eclipse", true, None::<&str>)?;
            let keep_warm_item = CheckMenuItem::with_id(
                &handle,
                "keep-warm",
                "Keep running when closed (fast launch)",
                true,
                prefs.keep_warm,
                None::<&str>,
            )?;
            let auto_start_item = CheckMenuItem::with_id(
                &handle,
                "auto-start",
                "Start with Windows",
                true,
                prefs.auto_start,
                None::<&str>,
            )?;
            let quit_item = MenuItem::with_id(&handle, "quit", "Quit Black Eclipse", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(&handle)?;
            let menu = Menu::with_items(
                &handle,
                &[&open_item, &keep_warm_item, &auto_start_item, &separator, &quit_item],
            )?;

            // The check items are the source of truth for the tray click; the
            // Settings page talks to Rust over `be-launch-prefs`, and Rust pushes
            // the resulting state back to both the page and these menu items.
            let keep_warm_switch = keep_warm_item.clone();
            let auto_start_switch = auto_start_item.clone();

            let mut tray = TrayIconBuilder::with_id("main-tray")
                .tooltip("Black Eclipse")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open" => show_window(app),
                    "keep-warm" => {
                        let state = app.state::<AppState>();
                        let next = keep_warm_switch.is_checked().unwrap_or(false);
                        if let Err(err) = update_launch_prefs(&state, Some(next), None) {
                            log_line(&format!("[shell] keep-warm failed: {err}"));
                            let _ = keep_warm_switch.set_checked(!next);
                        } else {
                            log_line(&format!("[shell] keep-warm = {next}"));
                            emit_launch_prefs(app);
                        }
                    }
                    "auto-start" => {
                        let state = app.state::<AppState>();
                        // On a read error fall back to "off": closing must quit.
                        let next = auto_start_switch.is_checked().unwrap_or(false);
                        if let Err(err) = update_launch_prefs(&state, None, Some(next)) {
                            // The registry write failed: put the switch back so the
                            // menu never claims a launch-at-sign-in that will not happen.
                            log_line(&format!("[shell] auto-start failed: {err}"));
                            let _ = auto_start_switch.set_checked(!next);
                        } else {
                            log_line(&format!("[shell] auto-start = {next}"));
                            emit_launch_prefs(app);
                        }
                    }
                    "quit" => {
                        let state = app.state::<AppState>();
                        state.quitting.store(true, Ordering::SeqCst);
                        kill_tree(&state);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_window(tray.app_handle());
                    }
                });

            if let Some(icon) = handle.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(&handle)?;

            // --- events from the app origin -------------------------------------
            // App commands are denied to remote origins, so the injected script
            // talks to us through core events (`core:default` includes emit).
            let notify_app = handle.clone();
            handle.listen("be-notify", move |event| {
                let payload = event.payload();
                match serde_json::from_str::<serde_json::Value>(payload) {
                    Ok(value) => {
                        let title = value
                            .get("title")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Black Eclipse");
                        let body = value.get("body").and_then(|v| v.as_str()).unwrap_or("");
                        notify_native(&notify_app, title, body);
                    }
                    Err(err) => log_line(&format!("[notify] bad payload: {err}")),
                }
            });

            // --- reveal a reviewed file in the OS file manager --------------------
            // The Code review tree asks to show a changed file where it lives.
            // Rust validates the path and only reveals it; execution is never an
            // option here, so a forged payload cannot launch anything.
            handle.listen("be-reveal-path", move |event| {
                let value = match serde_json::from_str::<serde_json::Value>(event.payload()) {
                    Ok(value) => value,
                    Err(err) => {
                        log_line(&format!("[reveal] bad payload: {err}"));
                        return;
                    }
                };
                if let Some(path) = value.get("path").and_then(|v| v.as_str()) {
                    reveal_path(path);
                }
            });

            // --- open an external page in the real browser ------------------------
            // A `target="_blank"` download/release link is a new-window request the
            // single-window shell does not host, so it used to do nothing.
            handle.listen("be-open-external", move |event| {
                let value = match serde_json::from_str::<serde_json::Value>(event.payload()) {
                    Ok(value) => value,
                    Err(err) => {
                        log_line(&format!("[external] bad payload: {err}"));
                        return;
                    }
                };
                if let Some(url) = value.get("url").and_then(|v| v.as_str()) {
                    open_external(url);
                }
            });

            // --- save a produced file to Downloads -------------------------------
            // WebView2 in the shell has no download shelf, so a blob/anchor
            // download can silently fail. The page sends the bytes; Rust writes
            // a real file, reveals it and reports its absolute path.
            let save_app = handle.clone();
            handle.listen("be-save-download", move |event| {
                let value = match serde_json::from_str::<serde_json::Value>(event.payload()) {
                    Ok(value) => value,
                    Err(err) => {
                        log_line(&format!("[download] bad payload: {err}"));
                        return;
                    }
                };
                let name = value.get("name").and_then(|v| v.as_str()).unwrap_or("eclipse-download");
                let Some(encoded) = value.get("dataBase64").and_then(|v| v.as_str()) else {
                    log_line("[download] refused: no dataBase64");
                    return;
                };
                let Some(bytes) = decode_base64(encoded) else {
                    log_line("[download] refused: dataBase64 is not base64");
                    return;
                };
                match save_download(&save_app, name, &bytes) {
                    Ok(path) => {
                        log_line(&format!("[download] saved {}", path.to_string_lossy()));
                        let _ = save_app.emit(
                            "be-download-saved",
                            serde_json::json!({ "path": path.to_string_lossy(), "name": name }),
                        );
                        reveal_path(&path.to_string_lossy());
                    }
                    Err(err) => {
                        log_line(&format!("[download] failed: {err}"));
                        let _ = save_app.emit(
                            "be-download-saved",
                            serde_json::json!({ "error": err, "name": name }),
                        );
                    }
                }
            });

            // --- taskbar badge / attention ---------------------------------------
            // One channel, two OS affordances. The page decides; Rust renders.
            let taskbar_app = handle.clone();
            handle.listen("be-taskbar", move |event| {
                let value = match serde_json::from_str::<serde_json::Value>(event.payload()) {
                    Ok(value) => value,
                    Err(err) => {
                        log_line(&format!("[taskbar] bad payload: {err}"));
                        return;
                    }
                };
                let state = value.get("state").and_then(|v| v.as_str()).unwrap_or("idle");
                let count = value.get("count").and_then(|v| v.as_i64()).unwrap_or(0);
                let flash = value
                    .get("flash")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                // Unknown states are treated as idle: a future state from a newer
                // page must never leave a stale badge behind.
                let unread = state == "unread" && count > 0;
                let working = value.get("working").and_then(|v| v.as_bool()).unwrap_or(false);
                set_taskbar_badge(&taskbar_app, if unread { count } else { 0 });
                set_taskbar_progress(&taskbar_app, working);
                if unread && flash {
                    flash_taskbar(&taskbar_app);
                }
                log_line(&format!(
                    "[taskbar] state={state} count={} flash={flash} working={working}",
                    if unread { count } else { 0 }
                ));
            });

            let window_app = handle.clone();
            handle.listen("be-window", move |event| {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(event.payload()) {
                    if let Some(action) = value.get("action").and_then(|v| v.as_str()) {
                        if action == "set-glass" {
                            let enabled = value
                                .get("enabled")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(true);
                            set_window_glass(&window_app, enabled);
                        } else {
                            perform_window_action(&window_app, action);
                        }
                    }
                }
            });

            let shortcut_app = handle.clone();
            handle.listen("be-shortcut", move |event| {                let payload = event.payload();
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(payload) {
                    match value.get("action").and_then(|v| v.as_str()) {
                        Some("fullscreen") => desktop_toggle_fullscreen(shortcut_app.clone()),
                        Some("devtools") => desktop_devtools(shortcut_app.clone()),
                        _ => {}
                    }
                }
            });

            // --- launch preferences from the app page -----------------------------
            let prefs_app = handle.clone();
            let event_keep_warm = keep_warm_item.clone();
            let event_auto_start = auto_start_item.clone();
            handle.listen("be-launch-prefs", move |event| {
                let value = serde_json::from_str::<serde_json::Value>(event.payload())
                    .unwrap_or_else(|_| serde_json::json!({}));
                let action = value.get("action").and_then(|v| v.as_str());
                let keep = value.get("keepWarm").and_then(|v| v.as_bool());
                let auto = value.get("autoStart").and_then(|v| v.as_bool());
                if action == Some("get") || (keep.is_none() && auto.is_none()) {
                    emit_launch_prefs(&prefs_app);
                    return;
                }
                let state = prefs_app.state::<AppState>();
                match update_launch_prefs(&state, keep, auto) {
                    Ok(()) => {
                        let current = launch_prefs_json(&state);
                        let _ = event_keep_warm.set_checked(
                            current.get("keepWarm").and_then(|v| v.as_bool()).unwrap_or(false),
                        );
                        let _ = event_auto_start.set_checked(
                            current.get("autoStart").and_then(|v| v.as_bool()).unwrap_or(false),
                        );
                        log_line(&format!("[shell] launch prefs = {current}"));
                        emit_launch_prefs(&prefs_app);
                    }
                    Err(err) => {
                        log_line(&format!("[shell] launch prefs failed: {err}"));
                        let mut current = launch_prefs_json(&state);
                        if let Some(obj) = current.as_object_mut() {
                            obj.insert("error".to_string(), serde_json::Value::String(err));
                        }
                        let _ = prefs_app.emit("be-launch-prefs-state", current);
                    }
                }
            });

            // --- staged update: restart onto the new build ------------------------
            // The page stages an update (git tag + build) and then asks for this.
            // Promotion kills the window (`stopShell`) and `taskkill /T`s the
            // server tree (`stopOwnedServer`), so it MUST be spawned here: this
            // shell is not in the server's tree, and `stopShell` kills only the
            // window pid, not its children. A promote spawned by the server
            // would be killed halfway through, after the copy but possibly
            // before the pointer moved.
            let update_app = handle.clone();
            handle.listen("be-update", move |event| {
                let value = match serde_json::from_str::<serde_json::Value>(event.payload()) {
                    Ok(value) => value,
                    Err(err) => {
                        log_line(&format!("[update] bad payload: {err}"));
                        return;
                    }
                };
                let action = value
                    .get("action")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if action != "apply" && action != "restart" {
                    return;
                }
                let message = "Native Rust updater stages verified releases via POST /api/updates/apply.";
                log_line(&format!("[update] action={action}; {message}"));
                let _ = update_app.emit(
                    "be-update-status",
                    serde_json::json!({
                        "ok": true,
                        "status": "delegate",
                        "endpoint": "/api/updates/apply",
                        "message": message,
                    }),
                );
            });

            // --- boot -------------------------------------------------------------
            // Supervisor already spawned before `build_window()` for parallel boot.
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build the Black Eclipse shell");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            let state = handle.state::<AppState>();
            if let Ok(prefs) = state.prefs.lock() {
                save_prefs(&state.prefs_file, &prefs);
            }
            kill_tree(&state);
        }
    });
}

/// The download bridge is pure stdlib work (base64 + a safe file name), so it
/// can be checked without a window: a regression here is the "download button
/// does nothing" bug coming back.
#[cfg(test)]
mod download_tests {
    use super::{decode_base64, sanitise_file_name, unique_path_in};

    #[test]
    fn base64_round_trips_the_shapes_the_page_sends() {
        assert_eq!(decode_base64("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(decode_base64("JVBERi0xLjQ=").unwrap(), b"%PDF-1.4");
        assert_eq!(decode_base64("aGVs\nbG8=").unwrap(), b"hello");
        assert!(decode_base64("not base64!!").is_none());
    }

    #[test]
    fn a_download_lands_on_disk_with_its_real_bytes() {
        // The write path the window uses, into a throwaway "Downloads" folder.
        let dir = std::env::temp_dir().join(format!("be-dl-write-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let first = super::write_download(&dir, "Q3 report.pdf", b"%PDF-1.4 hello").unwrap();
        assert!(first.is_absolute());
        assert_eq!(first.file_name().unwrap(), "Q3 report.pdf");
        assert_eq!(std::fs::read(&first).unwrap(), b"%PDF-1.4 hello");
        let second = super::write_download(&dir, "Q3 report.pdf", b"second").unwrap();
        assert_eq!(second.file_name().unwrap(), "Q3 report (2).pdf");
        assert!(super::write_download(&dir, "empty.bin", b"").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_download_name_can_never_escape_downloads() {
        let sanitised = sanitise_file_name("../../evil.pdf");
        assert!(!sanitised.contains(".."));
        assert!(!sanitised.contains('/') && !sanitised.contains('\\'));
        assert!(sanitised.ends_with("evil.pdf"));
        assert_eq!(sanitise_file_name("Q3: review?.pdf"), "Q3- review-.pdf");
        assert_eq!(sanitise_file_name("   "), "eclipse-download");
    }

    #[test]
    fn a_second_download_never_overwrites_the_first() {
        let dir = std::env::temp_dir().join(format!("be-download-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let first = unique_path_in(&dir, "report.pdf");
        assert_eq!(first.file_name().unwrap(), "report.pdf");
        std::fs::write(&first, b"x").unwrap();
        let second = unique_path_in(&dir, "report.pdf");
        assert_eq!(second.file_name().unwrap(), "report (2).pdf");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// External URL validation: only clean http(s) URLs with a host and no
/// embedded credentials may be handed to the OS. Regression for the
/// `cmd /C start` metacharacter injection.
#[cfg(test)]
mod external_url_tests {
    use super::parse_external_url;

    #[test]
    fn accepts_clean_http_and_https_urls() {
        assert_eq!(
            parse_external_url("https://github.com/blackeclipse/releases").unwrap(),
            "https://github.com/blackeclipse/releases"
        );
        assert!(parse_external_url("http://example.com/a?b=1#c").is_some());
    }

    #[test]
    fn rejects_non_web_credentials_whitespace_and_control_chars() {
        for bad in [
            "file:///C:/Windows/System32/cmd.exe",
            "javascript:alert(1)",
            "mailto:someone@example.com",
            "https://user:pass@example.com/",
            "https://example.com/ path",
            "https://example.com/\ncalc",
            "not a url",
            "",
        ] {
            assert!(parse_external_url(bad).is_none(), "expected reject: {bad:?}");
        }
        // `&` is valid inside a URL's query string and remains one argument:
        // Windows now passes it to ShellExecuteW, never to cmd.exe.
        assert_eq!(
            parse_external_url("https://example.com/&calc").unwrap(),
            "https://example.com/&calc"
        );
    }

    #[test]
    fn shell_metacharacters_stay_inside_one_url_argument() {
        let parsed = parse_external_url("https://example.com/&calc").unwrap();
        assert!(parsed.contains("&calc"));
        // Whitespace that could split a command line is refused outright.
        assert!(parse_external_url("https://example.com/&echo PWNED").is_none());
    }
}

/// The navigation policy is a string contract with the browser: a mistake here
/// either strands the window on an unbranded page or blocks the app itself.
/// These are pure URL checks, so they run without a webview.
#[cfg(test)]
mod navigation_tests {
    use super::{
        is_app_origin, is_bundled_asset, is_ok_status_line, probe_app_health_at,
        reason_for_failure, OfflineReason,
    };

    fn url(raw: &str) -> tauri::Url {
        tauri::Url::parse(raw).expect("test URL")
    }

    #[test]
    fn only_the_local_app_port_may_own_the_window() {
        assert!(is_app_origin(&url("http://127.0.0.1:3100/")));
        assert!(is_app_origin(&url("http://localhost:3100/alerts")));
        assert!(!is_app_origin(&url("http://127.0.0.1:3101/")));
        assert!(!is_app_origin(&url("http://127.0.0.1/")));
        assert!(!is_app_origin(&url("https://example.com/")));
        assert!(!is_app_origin(&url("tauri://localhost/")));
    }

    #[test]
    fn the_bundled_splash_is_recognized_on_both_asset_origins() {
        assert!(is_bundled_asset(&url("tauri://localhost/")));
        assert!(is_bundled_asset(&url("http://tauri.localhost/")));
        assert!(!is_bundled_asset(&url("http://127.0.0.1:3100/")));
        assert!(!is_bundled_asset(&url("https://tauri.localhost.evil.example/")));
    }

    #[test]
    fn a_loopback_failure_is_never_reported_as_no_internet() {
        assert_eq!(reason_for_failure(true, 11), OfflineReason::LocalService);
        assert_eq!(reason_for_failure(true, 13), OfflineReason::LocalService);
        assert_eq!(reason_for_failure(false, 13), OfflineReason::Offline);
        assert_eq!(reason_for_failure(false, 12), OfflineReason::Offline);
        assert_eq!(reason_for_failure(false, 7), OfflineReason::Timeout);
        assert_eq!(reason_for_failure(false, 0), OfflineReason::Other);
    }

    /// The guard's target is a CONTRACT with the embedded splash: the fragment
    /// key, the branded mark and the retry command must all exist, or a failed
    /// navigation lands on a page that cannot explain itself.
    #[test]
    fn the_embedded_splash_can_render_the_offline_state() {
        let splash = include_str!("../../ui/index.html");
        assert!(splash.contains("params.get(\"offline\")"), "splash must read #offline=<reason>");
        assert!(splash.contains("desktop_reopen"), "splash retry must call desktop_reopen");
        assert!(
            splash.contains("class=\"mark\"")
                && splash.contains("class=\"ring\"")
                && splash.contains("class=\"core\""),
            "splash must carry the brand mark inline"
        );
        assert!(!splash.contains("data-state=\"error\""), "the old unbranded error state must be gone");
    }

    #[test]
    fn the_watchdog_accepts_only_a_served_http_response() {
        assert!(is_ok_status_line("HTTP/1.1 200 OK\r\n"));
        assert!(is_ok_status_line("HTTP/1.1 307 Temporary Redirect\r\n"));
        assert!(!is_ok_status_line("HTTP/1.1 500 Internal Server Error\r\n"));
        assert!(!is_ok_status_line("HTTP/1.1 404 Not Found\r\n"));
        assert!(!is_ok_status_line(""));
        assert!(!is_ok_status_line("garbage"));
    }

    /// The probe must distinguish a served response from a closed port and from
    /// a listener that accepts the socket but never answers (the hung event loop
    /// this watchdog exists for).
    #[test]
    fn the_liveness_probe_talks_http_and_gives_up_on_a_silent_socket() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let (tx, rx) = std::sync::mpsc::channel();
        let server = std::thread::spawn(move || {
            if let Ok((mut socket, _)) = listener.accept() {
                let mut buf = [0u8; 256];
                let n = socket.read(&mut buf).unwrap_or(0);
                let request = String::from_utf8_lossy(&buf[..n]).to_string();
                let _ = tx.send(request);
                let _ = socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}");
            }
        });
        assert!(probe_app_health_at(port));
        server.join().expect("server thread");
        let request = rx.recv().expect("captured request");
        assert!(
            request.starts_with("GET /api/health "),
            "watchdog must probe the cheap health route, not /api/updates: {request}"
        );

        // Nothing is listening on this port any more.
        assert!(!probe_app_health_at(port));

        // Accept but never reply: connect succeeds, the read timeout fails it.
        let silent = TcpListener::bind("127.0.0.1:0").expect("bind silent");
        let silent_port = silent.local_addr().expect("addr").port();
        let held = std::thread::spawn(move || {
            let _guard = silent.accept();
            std::thread::sleep(std::time::Duration::from_secs(5));
        });
        assert!(!probe_app_health_at(silent_port));
        drop(held);
    }
}

/// The badge is pure geometry, so it can be checked without a window or a
/// taskbar. Shape and glyph regressions here would otherwise only show up by
/// eye.
#[cfg(all(test, target_os = "windows"))]
mod taskbar_icon_tests {
    use super::{overlay_badge_text, overlay_unread_image};

    fn pixel(img: &tauri::image::Image<'_>, x: u32, y: u32) -> (u8, u8, u8, u8) {
        let i = ((y * 32 + x) * 4) as usize;
        let rgba = img.rgba();
        (rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3])
    }

    #[test]
    fn large_counts_collapse_to_a_legible_cap() {
        assert_eq!(overlay_badge_text(0), "0");
        assert_eq!(overlay_badge_text(7), "7");
        assert_eq!(overlay_badge_text(9), "9");
        assert_eq!(overlay_badge_text(42), "9+");
        assert_eq!(overlay_badge_text(99), "9+");
        assert_eq!(overlay_badge_text(100), "9+");
        assert_eq!(overlay_badge_text(1200), "9+");
        assert_eq!(overlay_badge_text(-3), "0");
    }

    #[test]
    fn badge_is_a_centered_disc_with_a_darker_rim_on_transparency() {
        let img = overlay_unread_image(3);
        assert_eq!((img.width(), img.height()), (32, 32));

        let centre = pixel(&img, 16, 16);
        assert_eq!(centre.3, 255, "centre must be fully opaque");
        // Real-font glyphs do not guarantee ink at the exact centre pixel, so
        // check that the digit paints white ink somewhere inside the disc.
        let ink_pixels = (6..26)
            .flat_map(|y| (6..26).map(move |x| (x, y)))
            .filter(|&(x, y)| {
                let (r, g, b, a) = pixel(&img, x, y);
                a > 0 && r > 200 && g > 140 && b > 140
            })
            .count();
        assert!(ink_pixels > 30, "centre must carry white digits, got {ink_pixels}");

        assert_eq!(pixel(&img, 0, 0).3, 0, "corner must stay transparent");
        assert_eq!(pixel(&img, 31, 31).3, 0, "corner must stay transparent");
        assert!(pixel(&img, 0, 16).3 > 0, "disc should fill the taskbar icon edge");

        // Up/left of centre: inside the outer radius, outside the inner one,
        // and outside the glyph box for a single digit.
        let rim = pixel(&img, 5, 5);
        assert!(rim.3 > 0, "rim must be drawn, not a hole");
        let disc = pixel(&img, 4, 16);
        assert!(
            rim.0 < disc.0 && disc.0 > 200 && disc.1 < 100,
            "rim must be darker than the red disc, got rim={rim:?} disc={disc:?}"
        );
    }

    #[test]
    fn badge_paints_the_number_as_white_ink() {
        for count in [1_i64, 9, 12, 99, 100, 12345] {
            let img = overlay_unread_image(count);
            let white = (0..32)
                .flat_map(|y| (0..32).map(move |x| (x, y)))
                .filter(|&(x, y)| {
                    let (r, g, b, a) = pixel(&img, x, y);
                    a > 200 && r > 230 && g > 230 && b > 230
                })
                .count();
            assert!(
                white > 20,
                "count {count} must paint visible digits, only {white} white pixels"
            );
        }
    }
}

/// The sign-in entry is a string contract with Windows: the value name, the
/// quoted path and `--background` must match what the shell parses at startup.
#[cfg(all(test, windows))]
mod login_item_tests {
    use super::login_item_command;

    #[test]
    fn sign_in_entry_launches_this_exe_minimized() {
        let exe = std::path::Path::new(r"C:\Program Files\Black Eclipse\black-eclipse.exe");
        let (program, add) = login_item_command(true, exe);
        assert_eq!(program, "reg");
        assert_eq!(add[0], "add");
        assert!(add.iter().any(|arg| arg == "REG_SZ"));
        let data = &add[add.iter().position(|arg| arg == "/d").expect("/d") + 1];
        assert_eq!(
            data,
            "\"C:\\Program Files\\Black Eclipse\\black-eclipse.exe\" --background"
        );
    }

    #[test]
    fn disabling_removes_the_same_value() {
        let exe = std::path::Path::new(r"C:\Black Eclipse\black-eclipse.exe");
        let (_, delete) = login_item_command(false, exe);
        assert_eq!(delete[0], "delete");
        assert!(delete.iter().any(|arg| arg == "Black Eclipse"));
    }
}

/// Minimized windows live at Windows' (-32000, -32000) sentinel; saving that
/// as the restore position made the next launch jump to the primary monitor's
/// top-left corner. Legitimately negative positions (a monitor left of/above
/// the primary one) must still be accepted.
#[cfg(test)]
mod window_bounds_tests {
    use super::is_plausible_window_position;

    #[test]
    fn a_minimized_sentinel_position_is_never_saved() {
        assert!(!is_plausible_window_position(-32000, -32000));
        assert!(!is_plausible_window_position(-32000, 120));
        assert!(!is_plausible_window_position(120, -32000));
        assert!(!is_plausible_window_position(-30_001, -30_001));
    }

    #[test]
    fn real_positions_including_secondary_monitors_are_saved() {
        assert!(is_plausible_window_position(0, 0));
        assert!(is_plausible_window_position(120, 80));
        assert!(is_plausible_window_position(-1920, 40));
        assert!(is_plausible_window_position(40, -1080));
        assert!(is_plausible_window_position(-29_999, -29_999));
    }
}
