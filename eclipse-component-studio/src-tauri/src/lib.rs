use std::time::Duration;
#[cfg(not(debug_assertions))]
use std::net::{SocketAddr, TcpStream};
#[cfg(not(debug_assertions))]
use std::path::PathBuf;
#[cfg(not(debug_assertions))]
use std::process::Command;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

/// 24 pre-rendered frames of the Studio mark on its dark rounded-square tile
/// (see scripts/make-spin-icons.mjs). The same frames drive the system-tray icon and the
/// window/taskbar button icon at ~22 fps for a smooth, recognizable rotation.
const SPIN_FRAMES: [&[u8]; 24] = [
    include_bytes!("../icons/spin/frame_00.png"),
    include_bytes!("../icons/spin/frame_01.png"),
    include_bytes!("../icons/spin/frame_02.png"),
    include_bytes!("../icons/spin/frame_03.png"),
    include_bytes!("../icons/spin/frame_04.png"),
    include_bytes!("../icons/spin/frame_05.png"),
    include_bytes!("../icons/spin/frame_06.png"),
    include_bytes!("../icons/spin/frame_07.png"),
    include_bytes!("../icons/spin/frame_08.png"),
    include_bytes!("../icons/spin/frame_09.png"),
    include_bytes!("../icons/spin/frame_10.png"),
    include_bytes!("../icons/spin/frame_11.png"),
    include_bytes!("../icons/spin/frame_12.png"),
    include_bytes!("../icons/spin/frame_13.png"),
    include_bytes!("../icons/spin/frame_14.png"),
    include_bytes!("../icons/spin/frame_15.png"),
    include_bytes!("../icons/spin/frame_16.png"),
    include_bytes!("../icons/spin/frame_17.png"),
    include_bytes!("../icons/spin/frame_18.png"),
    include_bytes!("../icons/spin/frame_19.png"),
    include_bytes!("../icons/spin/frame_20.png"),
    include_bytes!("../icons/spin/frame_21.png"),
    include_bytes!("../icons/spin/frame_22.png"),
    include_bytes!("../icons/spin/frame_23.png"),
];

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Rotate the tray icon and the window icon while the app is open. Windows has no API
/// for an animated taskbar button, but updating the window icon refreshes the taskbar
/// button on most shells, and the tray icon always animates in the notification area.
fn spawn_spinner(app: AppHandle) {
    std::thread::spawn(move || {
        let mut frame: usize = 0;
        loop {
            std::thread::sleep(Duration::from_millis(45));
            let bytes = SPIN_FRAMES[frame % SPIN_FRAMES.len()];
            if let Some(tray) = app.tray_by_id("main-tray") {
                if let Ok(icon) = Image::from_bytes(bytes) {
                    let _ = tray.set_icon(Some(icon));
                }
            }
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(icon) = Image::from_bytes(bytes) {
                    let _ = window.set_icon(icon);
                }
            }
            frame = frame.wrapping_add(1);
        }
    });
}

#[cfg(not(debug_assertions))]
fn port_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

#[cfg(not(debug_assertions))]
fn studio_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("ECS_STUDIO_DIR") {
        return PathBuf::from(dir);
    }
    // Compile-time project root (the parent of src-tauri). In this repository layout
    // the engine, preview harness and node_modules live there. Set ECS_STUDIO_DIR to
    // override when launching a built binary from a relocated checkout.
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Start the loopback preview server and engine for a release build, reusing whichever
/// services are already listening. In `tauri dev`, the beforeDevCommand (`pnpm dev`)
/// starts all three services instead.
#[cfg(not(debug_assertions))]
fn ensure_services() {
    let dir = studio_dir();
    if !port_open(4319) {
        spawn_service(&dir, &["exec", "vite", "--config", "preview/vite.config.ts", "--port", "4319", "--strictPort"]);
    }
    if !port_open(4317) {
        // Give the preview server a moment to claim its port before the engine opens the project.
        std::thread::sleep(Duration::from_millis(500));
        spawn_service(&dir, &["exec", "tsx", "engine/server.ts"]);
    }
}

#[cfg(not(debug_assertions))]
fn spawn_service(dir: &PathBuf, pnpm_args: &[&str]) {
    let mut command = if cfg!(target_os = "windows") {
        let mut c = Command::new("cmd");
        let mut args: Vec<&str> = vec!["/C", "pnpm"];
        args.extend_from_slice(pnpm_args);
        c.args(&args);
        c
    } else {
        let mut c = Command::new("sh");
        c.arg("-c").arg(format!("pnpm {}", pnpm_args.join(" ")));
        c
    };
    command.current_dir(dir);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    if let Err(error) = command.spawn() {
        eprintln!("[studio] could not start service (pnpm {}): {error}", pnpm_args.join(" "));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            #[cfg(not(debug_assertions))]
            if std::env::var("ECS_SERVICES_MANAGED").ok().as_deref() != Some("1") {
                ensure_services();
            }

            let open = MenuItem::with_id(app, "open", "Open Eclipse Component Studio", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Eclipse Component Studio", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let initial_icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;
            TrayIconBuilder::with_id("main-tray")
                .icon(initial_icon)
                .tooltip("Eclipse Component Studio")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            spawn_spinner(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Eclipse Component Studio");
}
