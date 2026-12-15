---
title: Eclipse Browser (native in-app browser)
status: Current
last-verified: 2026-12-14
owner: Desktop shell
scope: Browser tabs, native child webview, toolbar, security policy
---

# Eclipse Browser

Eclipse has a desktop-only in-app browser. It is a **companion browser** for
research, reading and local previews — not a replacement for a primary browser
(sign-in providers such as Google block embedded webviews; password managers,
passkeys and extensions are not available).

## How it works

- **Tab strip:** a browser tab is an ordinary `DesktopTab` with
  `page: 'browser'` and persisted `browserUrl` / `browserTitle`
  (`src/lib/desktop/tabs.ts`, `tab-store.ts`). There is no nested tab bar.
- **UI (`src/components/screens/browser/browser-screen.tsx`):** renders the
  glass toolbar (back / forward / reload-stop / address bar / open-in-browser)
  and measures a placeholder div. The placeholder's rect is sent to Rust over
  core events (`src/lib/browser/bridge.ts`), because app-defined Tauri commands
  are denied to the loopback origin.
- **Shell (`desktop/src-tauri/src/browser.rs`):** owns one child webview per
  browser tab, labelled `be-browser-<tabId>`, created with Tauri's multiwebview
  API (`Window::add_child`, `unstable` feature). The shell is authoritative for
  page state and emits `be-browser-state` (`url`, `title`, `loading`, errors).
  Commands run on a worker thread because WebView2 child creation deadlocks when
  called synchronously from an event handler.
- **URL rules (`src/lib/browser/url.ts`):** the address bar accepts a URL or
  search query (DuckDuckGo), turns bare hosts into `https://` (`http://` for
  loopback), and rejects non-http(s) schemes and embedded credentials. Rust
  re-validates every navigation with the same rule.

## Security boundary

- Browser webviews are **not** listed in `capabilities/default.json` and get no
  init script, so remote pages receive no Tauri IPC permissions.
- Navigation allows only plain `http`/`https` URLs without credentials.
- Permissions (camera, microphone, geolocation, notifications, clipboard) are
  denied by default.
- `window.open` / `target="_blank"` is denied as a native popup and reported to
  the app over `be-browser-new-tab`, which opens a new Eclipse browser tab.
  This does not preserve `window.opener`; OAuth/SSO popups should open in the
  system browser (the toolbar always offers **Open in your browser**).
- Known embedded-blocked sign-in hosts show a banner pointing to the system
  browser instead of spoofing headers or user agents.
- Downloads are intercepted: sanitised unique filenames in Downloads, never
  auto-opened; progress/finish is reported over `be-browser-download`.

## Native-view coordination

The child webview paints above all DOM, so the toolbar coordinates it like a
fake DOM element:

- Position/size are sent as logical pixels from the placeholder rect
  (`ResizeObserver` + window resize); the view is hidden on inactive tabs,
  unmount, settings/mobile overlays, and whenever a visible dialog/menu is
  detected in the DOM.
- Re-showing an existing view (`open`) only repositions/shows it; navigation is
  an explicit `navigate` command, so closing a modal or returning to a tab
  never reloads the page.
- Closing a browser tab sends `close` and destroys its webview.

## Limits

- Windows/WebView2 is the primary target; macOS/Linux use the system webview.
- Back/forward history is lost on relaunch; only the last URL/title is restored.
- The native browser is independent of the Python `browser_*` agent runtime and
  exposes no agent control in v1.

## File map

| Path | Role |
| --- | --- |
| `desktop/src-tauri/src/browser.rs` | child webview lifecycle, URL policy, downloads, state events |
| `desktop/src-tauri/src/main.rs` | registers `BrowserState` and `browser::install` |
| `src/components/screens/browser/browser-screen.tsx` | toolbar + bounds/occlusion coordinator |
| `src/lib/browser/{bridge,url}.ts` | core-event bridge + pure URL/search rules |
| `src/lib/desktop/{tabs,tab-store}.ts` | browser tab persistence (`browserUrl`, `browserTitle`) |
| `src/lib/app-tabs.ts`, `sidebar/config.ts`, `search/registry.ts`, `search/deep-link.ts`, `i18n/nav.ts`, `i18n/dictionaries/navigation.ts` | app tab registration (`?tab=browser`, sidebar, palette) |
| `src/components/layout/desktop-tab-bar.tsx` | browser page title in the tab + view cleanup on close |
| `src/components/screens/stock-chat.tsx` | mounts the lazy screen and wires tab meta/new-tab callbacks |
