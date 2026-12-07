"""Print the designed HTML report to a real PDF with a headless browser.

The report pipeline has one design system (``html_report.py``): serif headings,
metric cards, SVG charts and a print stylesheet. This module turns that HTML into
a PDF instead of re-drawing a plainer document with a plotting library.

Two engines, in order:

1. Playwright's Chromium (the pinned dependency). It gives page margins and a
   real header/footer template, including page numbers.
2. The Chromium/Chrome/Edge executable directly via ``--print-to-pdf``. No
   Python dependency but no custom footer either.

If neither exists the caller keeps its deterministic Matplotlib writer and says
so; a plain PDF is never presented as the designed one.
"""

from __future__ import annotations

import asyncio
import concurrent.futures
import glob
import html as _html
import logging
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Optional

LOGGER = logging.getLogger("harness.documents.pdf_print")

#: The browser timeout in milliseconds. A report is a page of text, not a web
#: app; anything slower than this is a hung browser rather than a slow report.
DEFAULT_TIMEOUT_MS = 20_000
#: Sane print margins (inches). The HTML print stylesheet zeroes the screen
#: padding so these are the only margins.
_MARGIN = {"top": "0.55in", "bottom": "0.62in", "left": "0.7in", "right": "0.7in"}

_FOOTER_TEMPLATE = """
<div style="width:100%;box-sizing:border-box;padding:0 0.7in;
     font-family:'Segoe UI',Arial,sans-serif;font-size:7.5px;color:#6b7280;
     display:flex;justify-content:space-between;align-items:center;">
  <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:62%;">{left}</span>
  <span style="font-variant-numeric:tabular-nums;">
    <span class="pageNumber"></span> / <span class="totalPages"></span>
  </span>
</div>
"""

_HEADER_TEMPLATE = '<div style="font-size:0;color:transparent;"></div>'


def _playwright_available() -> bool:
    try:
        from playwright.async_api import async_playwright  # noqa: F401, PLC0415
    except Exception:  # noqa: BLE001
        return False
    return True


_PLAYWRIGHT_BROWSER: Optional[bool] = None


def _playwright_browser_available() -> bool:
    """True only when Playwright's Chromium binary is actually installed.

    `_playwright_available` only proves the Python package imports; the browser
    download is a separate step. Reporting "Playwright Chromium" when the
    binary is missing made the footer/header template look supported while the
    CLI fallback silently printed without it. Ask Playwright for the resolved
    executable instead of assuming.
    """
    global _PLAYWRIGHT_BROWSER
    if _PLAYWRIGHT_BROWSER is not None:
        return _PLAYWRIGHT_BROWSER
    if not _playwright_available():
        _PLAYWRIGHT_BROWSER = False
        return False
    try:
        from playwright.sync_api import sync_playwright  # noqa: PLC0415

        with sync_playwright() as playwright:
            executable = playwright.chromium.executable_path
        _PLAYWRIGHT_BROWSER = bool(executable) and Path(executable).is_file()
    except Exception:  # noqa: BLE001 - a running loop or a broken install
        _PLAYWRIGHT_BROWSER = False
    return _PLAYWRIGHT_BROWSER


def _candidate_browsers() -> list[str]:
    """Every plausible Chromium binary, most specific first."""
    candidates: list[str] = []
    configured = os.environ.get("ECLIPSE_CHROMIUM") or os.environ.get("ECLIPSE_BROWSER")
    if configured:
        candidates.append(configured)

    # Playwright's shared browser cache (the app's Node Playwright uses it too).
    cache_roots = []
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        cache_roots.append(Path(local_app_data) / "ms-playwright")
    home = Path.home()
    cache_roots.extend([
        home / "Library" / "Caches" / "ms-playwright",
        home / ".cache" / "ms-playwright",
    ])
    for root in cache_roots:
        if not root.is_dir():
            continue
        patterns = [
            "chromium-*/chrome-win64/chrome.exe",
            "chromium-*/chrome-linux/chrome",
            "chromium-*/chrome-mac*/Chromium.app/Contents/MacOS/Chromium",
            "chromium_headless_shell-*/chrome-win64/headless_shell.exe",
            "chromium_headless_shell-*/chrome-linux/headless_shell",
        ]
        for pattern in patterns:
            candidates.extend(sorted(glob.glob(str(root / pattern)), reverse=True))

    # Installed browsers, then PATH.
    candidates.extend([
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ])
    for name in ("chrome", "chromium", "chromium-browser", "google-chrome", "msedge"):
        found = shutil.which(name)
        if found:
            candidates.append(found)
    return candidates


def find_browser() -> Optional[str]:
    """Return an executable Chromium path, or ``None`` when there is none."""
    for candidate in _candidate_browsers():
        try:
            if candidate and Path(candidate).is_file():
                return str(candidate)
        except OSError:
            continue
    return None


def renderer_available() -> bool:
    """True when a browser PDF engine can be used."""
    return _playwright_browser_available() or find_browser() is not None


def renderer_description() -> str:
    if _playwright_browser_available():
        return "Playwright Chromium"
    browser = find_browser()
    if browser:
        return f"Chromium CLI ({browser})"
    return "unavailable"


def _footer_template(title: str, footer: str) -> str:
    left = " · ".join(part for part in (footer.strip(), title.strip()) if part)
    return _FOOTER_TEMPLATE.format(left=_html.escape(left, quote=True))


async def html_to_pdf_async(
    html: bytes | str,
    *,
    title: str = "",
    footer: str = "Generated by Eclipse",
    page_size: str = "Letter",
    landscape: bool = False,
    timeout_ms: int = DEFAULT_TIMEOUT_MS,
) -> Optional[bytes]:
    """Print one self-contained HTML document to PDF bytes.

    Returns ``None`` when no engine is available or the print fails; callers use
    their deterministic fallback and report it. Never raises for a missing
    browser: a report must still be produced.
    """
    document = html.decode("utf-8") if isinstance(html, (bytes, bytearray)) else str(html)
    if not document.strip():
        return None

    if _playwright_available():
        try:
            return await _print_with_playwright(
                document,
                title=title,
                footer=footer,
                page_size=page_size,
                landscape=landscape,
                timeout_ms=timeout_ms,
            )
        except Exception as exc:  # noqa: BLE001 - fall back, never lose the report
            LOGGER.warning("Playwright PDF print failed (%s); trying the browser CLI", exc)

    return _print_with_cli(
        document,
        page_size=page_size,
        landscape=landscape,
        timeout_ms=timeout_ms,
    )


async def _print_with_playwright(
    document: str,
    *,
    title: str,
    footer: str,
    page_size: str,
    landscape: bool,
    timeout_ms: int,
) -> Optional[bytes]:
    from playwright.async_api import async_playwright  # noqa: PLC0415

    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(
            headless=True,
            args=["--disable-dev-shm-usage", "--font-render-hinting=none"],
        )
        try:
            page = await browser.new_page()

            async def _block(route) -> None:  # noqa: ANN001 - Playwright route
                # A report is self-contained. Refusing every request keeps the
                # print offline and makes a network asset impossible.
                await route.abort()

            await page.route("**/*", _block)
            await page.set_content(document, wait_until="load", timeout=timeout_ms)
            pdf = await page.pdf(
                format=page_size,
                landscape=landscape,
                print_background=True,
                display_header_footer=True,
                header_template=_HEADER_TEMPLATE,
                footer_template=_footer_template(title, footer),
                margin=dict(_MARGIN),
                prefer_css_page_size=False,
            )
            return bytes(pdf) if pdf else None
        finally:
            await browser.close()


def _print_with_cli(
    document: str,
    *,
    page_size: str,
    landscape: bool,
    timeout_ms: int,
) -> Optional[bytes]:
    browser = find_browser()
    if not browser:
        return None
    with tempfile.TemporaryDirectory(prefix="eclipse-pdf-") as folder:
        source = Path(folder) / "report.html"
        target = Path(folder) / "report.pdf"
        source.write_text(document, encoding="utf-8")
        command = [
            browser,
            "--headless=new",
            "--disable-gpu",
            "--no-sandbox",
            "--hide-scrollbars",
            "--no-pdf-header-footer",
            "--run-all-compositor-stages-before-draw",
            "--virtual-time-budget=5000",
            f"--print-to-pdf={target}",
        ]
        if landscape:
            command.append("--landscape")
        # `--print-to-pdf` honours paper size via the page's @page rule; the
        # CLI has no --format flag, so a Letter/A4 request uses the stylesheet.
        command.append(source.as_uri())
        try:
            subprocess.run(
                command,
                capture_output=True,
                timeout=max(5.0, min(timeout_ms, 20_000) / 1000.0),
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            LOGGER.warning("Chromium CLI PDF print failed: %s", exc)
            return None
        try:
            if target.is_file() and target.stat().st_size > 200:
                return target.read_bytes()
        except OSError:
            return None
    return None


def html_to_pdf(
    html: bytes | str,
    *,
    title: str = "",
    footer: str = "Generated by Eclipse",
    page_size: str = "Letter",
    landscape: bool = False,
    timeout_ms: int = DEFAULT_TIMEOUT_MS,
) -> Optional[bytes]:
    """Synchronous wrapper for callers that are not async.

    When an event loop is already running, the print is executed in a worker
    thread with its own loop so the caller is never blocked on a nested loop.
    """
    kwargs = {
        "title": title,
        "footer": footer,
        "page_size": page_size,
        "landscape": landscape,
        "timeout_ms": timeout_ms,
    }
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(html_to_pdf_async(html, **kwargs))
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(
            lambda: asyncio.run(html_to_pdf_async(html, **kwargs))
        ).result()


__all__ = [
    "DEFAULT_TIMEOUT_MS",
    "find_browser",
    "html_to_pdf",
    "html_to_pdf_async",
    "renderer_available",
    "renderer_description",
]
