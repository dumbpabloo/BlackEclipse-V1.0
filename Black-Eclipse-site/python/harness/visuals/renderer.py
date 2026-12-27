"""Headless Chromium renderer for ``visual_preview`` and ``visual_render``.

Drives an installed Chrome/Chromium/Edge directly over the Chrome DevTools
Protocol using the ``websockets`` package the harness already ships — no
Playwright dependency. External network requests are blocked with
``Network.setBlockedURLs``; the page is loaded from a self-contained data URL.
When no browser executable is available the functions return honest
``available=False`` metadata so ``visual_render`` still publishes without
pre-measured heights.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import platform
import re
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from typing import Any, Optional

from .validator import MAX_TEXT_SIDECAR_CHARS, inject_visual_bootstrap

MEASURE_WIDTHS: tuple[int, ...] = (320, 375, 430, 520, 640, 728, 860, 1000, 1144)
MAX_CAPTURE_HEIGHT = 4000
MAX_CONSOLE_MESSAGES = 20
MAX_CONSOLE_CHARS = 500
VIEWPORT_HEIGHT = 800

_SETTLE_EXPRESSION = (
    "document.fonts && document.fonts.ready"
    " ? document.fonts.ready.then(() => new Promise((resolve) => "
    "requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))"
    " : new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))"
)
_INTRINSIC_HEIGHT_JS = """const root = document.documentElement;
    const body = document.body;
    const bodyH = body ? Math.max(body.scrollHeight, Math.ceil(body.getBoundingClientRect().height)) : 0;
    const scrollH = root ? root.scrollHeight : 0;
    const h = Math.ceil(Math.max(bodyH, root && scrollH > root.clientHeight ? scrollH : 0));"""
_HEIGHT_EXPRESSION = "(() => {%s return h; })()" % _INTRINSIC_HEIGHT_JS
_METRICS_EXPRESSION = """(() => {
    %s
    const imgs = Array.from(document.querySelectorAll('img'));
    const broken = imgs
        .filter(i => !i.complete || i.naturalWidth === 0)
        .map(i => i.getAttribute('src') || '(no src)')
        .slice(0, 10);
    return { height: h, broken };
})()""" % _INTRINSIC_HEIGHT_JS

_STRIP_TAGS_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1\s*>", re.IGNORECASE | re.DOTALL)
_ANY_TAG_RE = re.compile(r"<[^>]+>")
_SPACE_RE = re.compile(r"[ \t\r\f\v]+")


@dataclass
class PreviewResult:
    available: bool
    width: int
    content_height: int
    captured_height: int
    png_base64: Optional[str] = None
    console_messages: list[str] = field(default_factory=list)
    missing_images: list[str] = field(default_factory=list)
    reason: Optional[str] = None


@dataclass
class PublishMeasureResult:
    available: bool
    heights: list[dict[str, int]] = field(default_factory=list)
    text_sidecar: str = ""
    reason: Optional[str] = None


def extract_fallback_text(html: str) -> str:
    """Best-effort plain-text sidecar extractor when headless Chromium is unavailable."""
    cleaned = _STRIP_TAGS_RE.sub(" ", html or "")
    cleaned = _ANY_TAG_RE.sub(" ", cleaned)
    lines = [_SPACE_RE.sub(" ", line).strip() for line in cleaned.splitlines()]
    text = "\n".join(line for line in lines if line)
    return text[:MAX_TEXT_SIDECAR_CHARS]


def find_chrome_executable() -> Optional[str]:
    """Locate an installed Chromium-family browser (honors env overrides)."""
    for key in (
        "BE_CHROME_PATH",
        "HARNESS_CHROME_PATH",
        "CHROME_PATH",
        "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH",
    ):
        candidate = (os.environ.get(key) or "").strip()
        if candidate and os.path.isfile(candidate):
            return candidate

    system = platform.system()
    candidates: list[str] = []
    if system == "Windows":
        bases = [
            os.environ.get("PROGRAMFILES"),
            os.environ.get("PROGRAMFILES(X86)"),
            os.environ.get("LOCALAPPDATA"),
        ]
        for base in bases:
            if not base:
                continue
            candidates.extend(
                [
                    os.path.join(base, "Google", "Chrome", "Application", "chrome.exe"),
                    os.path.join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
                    os.path.join(base, "Chromium", "Application", "chrome.exe"),
                ]
            )
    elif system == "Darwin":
        candidates.extend(
            [
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
                "/Applications/Chromium.app/Contents/MacOS/Chromium",
            ]
        )
    else:
        for name in (
            "google-chrome",
            "google-chrome-stable",
            "chromium",
            "chromium-browser",
            "microsoft-edge",
            "microsoft-edge-stable",
        ):
            found = shutil.which(name)
            if found:
                candidates.append(found)
    for candidate in candidates:
        if candidate and os.path.isfile(candidate):
            return candidate
    return None


class _ChromeUnavailable(RuntimeError):
    pass


class _CdpError(RuntimeError):
    pass


def _pick_page_ws(port: int) -> str:
    """Return a page target's WebSocket URL from the local DevTools endpoint."""
    import httpx  # noqa: PLC0415

    base = f"http://127.0.0.1:{port}"
    with httpx.Client(timeout=8.0) as client:  # 8 s: a cold Chrome on a loaded CI runner answers slowly
        listing = client.get(f"{base}/json/list").json()
        for target in listing if isinstance(listing, list) else []:
            if isinstance(target, dict) and target.get("type") == "page":
                ws = target.get("webSocketDebuggerUrl")
                if isinstance(ws, str) and ws:
                    return ws
        created = client.put(f"{base}/json/new?about:blank").json()
        ws = created.get("webSocketDebuggerUrl") if isinstance(created, dict) else None
        if isinstance(ws, str) and ws:
            return ws
    raise _CdpError("No Chrome page target was available.")


async def _read_devtools_port(profile_dir: str, proc: subprocess.Popen[bytes], timeout: float = 10.0) -> int:
    active_port = os.path.join(profile_dir, "DevToolsActivePort")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise _CdpError(f"Chrome exited before DevTools started (exit code {proc.returncode}).")
        try:
            with open(active_port, "r", encoding="utf-8") as handle:
                first = handle.readline().strip()
            if first.isdigit():
                return int(first)
        except OSError:
            pass
        await asyncio.sleep(0.05)
    raise _CdpError("Chrome did not expose its DevTools port in time.")


def _terminate_process(proc: subprocess.Popen[bytes]) -> None:
    if proc.poll() is not None:
        return
    if os.name == "nt":
        # Chrome's renderer/GPU children keep the temp profile locked unless
        # the whole tree is terminated before the profile directory is removed.
        try:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=5,
                check=False,
            )
        except Exception:  # noqa: BLE001
            pass
    try:
        proc.terminate()
        proc.wait(timeout=2)
    except Exception:  # noqa: BLE001
        try:
            proc.kill()
            proc.wait(timeout=2)
        except Exception:  # noqa: BLE001
            pass


class _CdpPage:
    """Minimal CDP page session over one WebSocket connection."""

    def __init__(self, ws: Any, console_messages: list[str]) -> None:
        self._ws = ws
        self._next_id = 0
        self._pending: dict[int, asyncio.Future[dict[str, Any]]] = {}
        self._reader: Optional[asyncio.Task[None]] = None
        self._load_event = asyncio.Event()
        self.console_messages = console_messages
        self._closed = False

    async def start(self) -> None:
        self._reader = asyncio.create_task(self._read_loop())

    async def close(self) -> None:
        self._closed = True
        if self._reader is not None:
            self._reader.cancel()
            try:
                await self._reader
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
        for future in list(self._pending.values()):
            if not future.done():
                future.cancel()
        self._pending.clear()
        try:
            await self._ws.close()
        except Exception:  # noqa: BLE001
            pass

    async def _read_loop(self) -> None:
        try:
            async for raw in self._ws:
                try:
                    message = json.loads(raw)
                except Exception:  # noqa: BLE001
                    continue
                if not isinstance(message, dict):
                    continue
                message_id = message.get("id")
                if isinstance(message_id, int):
                    future = self._pending.pop(message_id, None)
                    if future is not None and not future.done():
                        future.set_result(message)
                    continue
                self._handle_event(message)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            for future in list(self._pending.values()):
                if not future.done():
                    future.set_exception(_CdpError(f"CDP connection closed: {exc}"))
            self._pending.clear()

    def _append_console(self, level: str, text: str) -> None:
        if level not in ("error", "warning"):
            return
        if len(self.console_messages) >= MAX_CONSOLE_MESSAGES:
            return
        cleaned = re.sub(r"\s+", " ", text or "").strip()[:MAX_CONSOLE_CHARS]
        if cleaned:
            self.console_messages.append(f"[{level}] {cleaned}")

    @staticmethod
    def _remote_text(arg: Any) -> str:
        if not isinstance(arg, dict):
            return str(arg)
        if "value" in arg:
            value = arg["value"]
            if isinstance(value, str):
                return value
            try:
                return json.dumps(value)
            except Exception:  # noqa: BLE001
                return str(value)
        return str(arg.get("description") or arg.get("type") or "")

    def _handle_event(self, message: dict[str, Any]) -> None:
        method = message.get("method")
        params = message.get("params") if isinstance(message.get("params"), dict) else {}
        if method == "Page.loadEventFired":
            self._load_event.set()
            return
        if method == "Runtime.consoleAPICalled":
            kind = str(params.get("type") or "log")
            level = "error" if kind in ("error", "assert") else "warning" if kind == "warning" else "log"
            args = params.get("args") if isinstance(params.get("args"), list) else []
            text = " ".join(self._remote_text(arg) for arg in args)
            if kind == "assert":
                text = f"Assertion failed: {text}"
            self._append_console(level, text)
            return
        if method == "Runtime.exceptionThrown":
            details = params.get("exceptionDetails") if isinstance(params.get("exceptionDetails"), dict) else {}
            exception = details.get("exception") if isinstance(details.get("exception"), dict) else {}
            text = str(exception.get("description") or details.get("text") or "Uncaught exception")
            self._append_console("error", text)
            return
        if method == "Log.entryAdded":
            entry = params.get("entry") if isinstance(params.get("entry"), dict) else {}
            text = str(entry.get("text") or "")
            url = entry.get("url")
            if isinstance(url, str) and url:
                text = f"{text} {url}"
            self._append_console(str(entry.get("level") or "log"), text)

    async def send(self, method: str, params: Optional[dict[str, Any]] = None, *, timeout: float = 10.0) -> dict[str, Any]:
        if self._closed:
            raise _CdpError("CDP session is closed.")
        self._next_id += 1
        message_id = self._next_id
        future: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        self._pending[message_id] = future
        await self._ws.send(json.dumps({"id": message_id, "method": method, "params": params or {}}))
        try:
            message = await asyncio.wait_for(future, timeout)
        except asyncio.TimeoutError as exc:
            raise _CdpError(f"CDP {method} timed out") from exc
        finally:
            self._pending.pop(message_id, None)
        if isinstance(message.get("error"), dict):
            raise _CdpError(str(message["error"].get("message") or f"{method} failed"))
        result = message.get("result")
        return result if isinstance(result, dict) else {}

    async def evaluate(self, expression: str, *, timeout: float = 10.0) -> Any:
        result = await self.send(
            "Runtime.evaluate",
            {"expression": expression, "returnByValue": True, "awaitPromise": True},
            timeout=timeout,
        )
        if result.get("exceptionDetails"):
            details = result["exceptionDetails"]
            text = details.get("text") if isinstance(details, dict) else "evaluation failed"
            raise _CdpError(str(text))
        remote = result.get("result") if isinstance(result.get("result"), dict) else {}
        return remote.get("value")

    async def configure(self, width: int, height: int, appearance: str) -> None:
        await self.send(
            "Emulation.setEmulatedMedia",
            {"features": [{"name": "prefers-color-scheme", "value": appearance}]},
        )
        await self.send(
            "Emulation.setDeviceMetricsOverride",
            {"width": width, "height": height, "deviceScaleFactor": 1, "mobile": False},
        )

    async def load_html(self, html: str, *, timeout: float = 6.0) -> None:
        self._load_event.clear()
        tree = await self.send("Page.getFrameTree", timeout=timeout)
        frame = (tree.get("frameTree") or {}).get("frame") or {}
        frame_id = frame.get("id") if isinstance(frame, dict) else None
        if not isinstance(frame_id, str) or not frame_id:
            raise _CdpError("page has no main frame")
        # `Page.setDocumentContent` has no data-URL size cap, so large visuals
        # with embedded data images still render; navigation stays offline.
        await self.send(
            "Page.setDocumentContent",
            {"frameId": frame_id, "html": html},
            timeout=timeout,
        )
        try:
            await asyncio.wait_for(self._load_event.wait(), timeout=min(2.0, timeout))
        except asyncio.TimeoutError:
            # Some Chromium builds do not emit load for setDocumentContent;
            # accept a fully ready document instead of failing a valid visual.
            state = await self.evaluate("document.readyState", timeout=2.0)
            if state not in ("interactive", "complete"):
                raise _CdpError("page load timed out")
        try:
            await self.evaluate(_SETTLE_EXPRESSION, timeout=3.0)
        except Exception:  # noqa: BLE001 - settle is best-effort
            pass


async def _open_page(appearance: str, width: int, height: int) -> Any:
    """Async context manager: launch Chrome, connect CDP, yield a ready page."""
    from contextlib import asynccontextmanager  # noqa: PLC0415

    @asynccontextmanager
    async def manager():
        chrome = find_chrome_executable()
        if not chrome:
            raise _ChromeUnavailable(
                "No Chrome/Chromium executable found for headless visual preview."
            )
        console_messages: list[str] = []
        tmp = tempfile.mkdtemp(prefix="be-visual-chrome-")
        try:
            profile = os.path.join(tmp, "profile")
            os.makedirs(profile, exist_ok=True)
            args = [
                chrome,
                "--headless=new",
                "--disable-gpu",
                "--hide-scrollbars",
                "--mute-audio",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-extensions",
                "--disable-background-networking",
                "--disable-component-update",
                "--disable-domain-reliability",
                "--disable-sync",
                "--metrics-recording-only",
                "--no-pings",
                "--remote-debugging-port=0",
                f"--user-data-dir={profile}",
                "about:blank",
            ]
            if os.name != "nt" and hasattr(os, "geteuid") and os.geteuid() == 0:
                args.insert(2, "--no-sandbox")
            popen_kwargs: dict[str, Any] = {
                "stdout": subprocess.DEVNULL,
                "stderr": subprocess.DEVNULL,
                "stdin": subprocess.DEVNULL,
            }
            if os.name == "nt":
                popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            proc = subprocess.Popen(args, **popen_kwargs)
            page: Optional[_CdpPage] = None
            try:
                try:
                    port = await _read_devtools_port(profile, proc)
                    ws_url = await asyncio.to_thread(_pick_page_ws, port)
                    from websockets.asyncio.client import connect  # noqa: PLC0415
                except Exception as exc:  # noqa: BLE001
                    raise _CdpError(f"Chrome could not start: {exc}") from exc
                async with connect(ws_url, max_size=None, open_timeout=5) as ws:
                    page = _CdpPage(ws, console_messages)
                    await page.start()
                    await page.send("Page.enable")
                    await page.send("Runtime.enable")
                    await page.send("Log.enable")
                    await page.send("Network.enable")
                    await page.send(
                        "Network.setBlockedURLs",
                        {
                            "urls": [
                                "http://*",
                                "https://*",
                                "ws://*",
                                "wss://*",
                                "file://*",
                                "ftp://*",
                            ]
                        },
                    )
                    await page.send(
                        "Page.addScriptToEvaluateOnNewDocument",
                        {
                            "source": (
                                "try{delete window.RTCPeerConnection;"
                                "delete window.webkitRTCPeerConnection;}catch(err){}"
                            )
                        },
                    )
                    await page.configure(width, height, appearance)
                    yield page, console_messages
            finally:
                if page is not None:
                    await page.close()
                _terminate_process(proc)
                # Windows releases Chrome's profile locks shortly after the
                # process tree exits; retry briefly so temp dirs don't leak.
                for _ in range(10):
                    shutil.rmtree(tmp, ignore_errors=True)
                    if not os.path.exists(tmp):
                        break
                    await asyncio.sleep(0.1)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    return manager()


async def preview_html(
    html: str,
    *,
    width: int = 728,
    appearance: str = "dark",
    timeout_s: float = 20.0,
) -> PreviewResult:
    """Render a visual in headless Chromium and return PNG + height + console output."""
    clamped_width = max(240, min(1600, int(width)))
    wrapped = inject_visual_bootstrap(html, appearance=appearance)

    async def run() -> PreviewResult:
        async with await _open_page(appearance, clamped_width, VIEWPORT_HEIGHT) as (page, console_messages):
            await page.load_html(wrapped, timeout=min(6.0, timeout_s))
            metrics = await page.evaluate(_METRICS_EXPRESSION)
            data = metrics if isinstance(metrics, dict) else {}
            content_height = max(80, min(20_000, int(data.get("height") or 420)))
            captured_height = min(MAX_CAPTURE_HEIGHT, content_height)
            missing_images = [str(item) for item in (data.get("broken") or [])][:10]
            shot = await page.send(
                "Page.captureScreenshot",
                {
                    "format": "png",
                    "captureBeyondViewport": True,
                    "clip": {
                        "x": 0,
                        "y": 0,
                        "width": clamped_width,
                        "height": captured_height,
                        "scale": 1,
                    },
                },
                timeout=15.0,
            )
            png_base64 = shot.get("data") if isinstance(shot.get("data"), str) else None
            return PreviewResult(
                available=True,
                width=clamped_width,
                content_height=content_height,
                captured_height=captured_height,
                png_base64=png_base64,
                console_messages=list(console_messages),
                missing_images=missing_images,
            )

    try:
        return await asyncio.wait_for(run(), timeout=timeout_s)
    except _ChromeUnavailable as exc:
        return PreviewResult(
            available=False,
            width=clamped_width,
            content_height=0,
            captured_height=0,
            reason=str(exc),
        )
    except Exception as exc:  # noqa: BLE001
        return PreviewResult(
            available=False,
            width=clamped_width,
            content_height=0,
            captured_height=0,
            reason=f"Headless Chromium render failed: {str(exc)[:240]}",
        )


async def measure_and_extract(
    html: str,
    *,
    appearance: str = "dark",
) -> PublishMeasureResult:
    """Measure the visual across 9 standard widths and extract text for Find-in-Thread."""
    fallback_text = extract_fallback_text(html)
    wrapped = inject_visual_bootstrap(html, appearance=appearance)

    async def run() -> PublishMeasureResult:
        heights: list[dict[str, int]] = []
        sidecar = fallback_text
        async with await _open_page(appearance, MEASURE_WIDTHS[0], 600) as (page, _console):
            for width in MEASURE_WIDTHS:
                await page.configure(width, 600, appearance)
                await page.load_html(wrapped, timeout=6.0)
                value = await page.evaluate(_HEIGHT_EXPRESSION)
                height = max(80, min(20_000, int(value or 420)))
                heights.append({"width": width, "height": height})
                if width == 728:
                    try:
                        text = await page.evaluate(
                            "() => (document.body && document.body.innerText) || ''"
                        )
                        if isinstance(text, str) and text.strip():
                            sidecar = text.strip()[:MAX_TEXT_SIDECAR_CHARS]
                    except Exception:  # noqa: BLE001 - fallback text remains
                        pass
        return PublishMeasureResult(available=True, heights=heights, text_sidecar=sidecar)

    try:
        return await asyncio.wait_for(run(), timeout=40.0)
    except _ChromeUnavailable as exc:
        return PublishMeasureResult(
            available=False,
            heights=[],
            text_sidecar=fallback_text,
            reason=f"{exc} Published without pre-measured heights.",
        )
    except Exception as exc:  # noqa: BLE001
        return PublishMeasureResult(
            available=False,
            heights=[],
            text_sidecar=fallback_text,
            reason=f"Measurement skipped: {str(exc)[:200]}",
        )
