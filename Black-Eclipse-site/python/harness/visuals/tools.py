"""Agent tools: ``visual_preview`` and ``visual_render``."""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, ValidationError

from ..code.media import media_payload
from ..tools import ToolContext, ToolDefinition, ToolRegistry
from .renderer import extract_fallback_text, measure_and_extract, preview_html
from .store import get_visual_store
from .validator import VisualValidationError, read_safe_html_file, validate_html_content

VISUAL_TOOL_NAMES: tuple[str, ...] = ("visual_preview", "visual_render")


class VisualPreviewArgs(BaseModel):
    html: Optional[str] = Field(
        default=None, description="Inline HTML document or fragment (mutually exclusive with path)."
    )
    path: Optional[str] = Field(
        default=None, description="Absolute path to a local .html/.htm file."
    )
    width: int = Field(default=728, ge=240, le=1600, description="Viewport width in CSS pixels.")
    appearance: Optional[Literal["dark", "light"]] = Field(
        default=None, description="Color scheme; defaults to the active viewer theme."
    )


class VisualRenderArgs(BaseModel):
    html: Optional[str] = Field(
        default=None, description="Inline HTML document or fragment (mutually exclusive with path)."
    )
    path: Optional[str] = Field(
        default=None, description="Absolute path to a local .html/.htm file."
    )
    title: str = Field(min_length=1, max_length=200, description="Short visual title.")
    height: int = Field(
        default=420, ge=80, le=2000, description="Initial height (use contentHeight from visual_preview)."
    )
    provenance: Literal["jdds_verified", "computed", "illustrative"] = Field(
        default="computed",
        description="Honest provenance label rendered outside the iframe.",
    )
    dataSources: list[str] = Field(
        default_factory=list,
        description="Optional list of source/asOf strings shown in the host badge.",
    )


def _clean_args(args: dict[str, Any]) -> dict[str, Any]:
    """Drop null placeholders the generated registry schema fills for omitted fields."""
    return {key: value for key, value in (args or {}).items() if value is not None}


def _thread_id(ctx: ToolContext) -> str:
    return (
        getattr(ctx, "session_id", None)
        or getattr(ctx, "conversation_id", None)
        or "default"
    )


def _workspace_root(ctx: ToolContext) -> Optional[Path]:
    workspace = getattr(ctx, "workspace", None)
    root = getattr(workspace, "root", None)
    if root is None:
        return None
    try:
        return Path(root)
    except (TypeError, ValueError):
        return None


def _load_html(html: Optional[str], path: Optional[str], ctx: ToolContext) -> str:
    has_html = html is not None and html.strip() != ""
    has_path = path is not None and path.strip() != ""
    if has_html == has_path:
        raise VisualValidationError("Provide exactly one of `html` or `path`.")
    if has_path:
        root = _workspace_root(ctx)
        if root is None:
            raise VisualValidationError(
                "Local HTML paths require a bound workspace; pass inline `html` instead."
            )
        return read_safe_html_file(str(path), root=root)
    return validate_html_content(str(html))


def _failure_payload(message: str) -> tuple[str, dict[str, Any]]:
    payload: dict[str, Any] = {"ok": False, "error": message}
    return json.dumps(payload), payload


async def _handle_visual_preview(
    args: dict[str, Any], ctx: ToolContext
) -> tuple[str, dict[str, Any]]:
    try:
        parsed = VisualPreviewArgs.model_validate(_clean_args(args))
    except ValidationError as exc:
        return _failure_payload(str(exc))
    try:
        html = _load_html(parsed.html, parsed.path, ctx)
    except VisualValidationError as exc:
        return _failure_payload(str(exc))

    store = get_visual_store()
    thread_id = _thread_id(ctx)
    appearance = parsed.appearance or store.get_viewer_theme(thread_id)
    result = await preview_html(html, width=parsed.width, appearance=appearance)
    payload: dict[str, Any] = {
        "ok": result.available,
        "width": result.width,
        "contentHeight": result.content_height,
        "capturedHeight": result.captured_height,
        "consoleMessages": result.console_messages,
        "missingImages": result.missing_images,
        "appearance": appearance,
    }
    if result.reason:
        payload["reason"] = result.reason

    screenshot_attached = False
    data: dict[str, Any] = dict(payload)
    if result.png_base64:
        try:
            png = base64.b64decode(result.png_base64, validate=True)
            media = media_payload("visual-preview.png", png, "image/png", "image")
            media["caption"] = (
                f"Headless Chromium preview ({result.width}x{result.captured_height}). "
                "Inspect layout and errors, then publish with visual_render."
            )
            data["media"] = media
            screenshot_attached = True
        except Exception:  # noqa: BLE001 - a bad capture never fails the preview
            screenshot_attached = False

    # Model-facing text omits the base64 bytes; the image rides as a real
    # multimodal content part collected from `data["media"]` by the tool loop.
    data["screenshotAttached"] = screenshot_attached
    text_payload = {**payload, "screenshotAttached": screenshot_attached}
    return json.dumps(text_payload), data


async def _handle_visual_render(
    args: dict[str, Any], ctx: ToolContext
) -> tuple[str, dict[str, Any]]:
    try:
        parsed = VisualRenderArgs.model_validate(_clean_args(args))
    except ValidationError as exc:
        return _failure_payload(str(exc))
    try:
        html = _load_html(parsed.html, parsed.path, ctx)
    except VisualValidationError as exc:
        return _failure_payload(str(exc))

    store = get_visual_store()
    thread_id = _thread_id(ctx)
    run_id = getattr(ctx, "run_id", None) or "local"
    appearance = store.get_viewer_theme(thread_id)

    measured = await measure_and_extract(html, appearance=appearance)
    sidecar = measured.text_sidecar or extract_fallback_text(html)
    record = store.save_visual(
        html=html,
        title=parsed.title,
        height=parsed.height,
        provenance=parsed.provenance,
        thread_id=thread_id,
        run_id=run_id,
        heights=measured.heights,
        data_sources=parsed.dataSources,
        text_sidecar=sidecar,
    )
    sig, exp = store.sign(record.attachment_id)
    ref = record.to_ref(sig=sig, exp=exp)

    emitter = getattr(ctx, "emitter", None)
    if emitter is not None and hasattr(emitter, "emit"):
        try:
            await emitter.emit("visual.published", {"visualRender": ref})
        except Exception:  # noqa: BLE001 - the tool card result still publishes it
            pass

    data: dict[str, Any] = {
        "ok": True,
        "visualRender": ref,
        "message": "Published inline visual.",
        "measurementAvailable": measured.available,
        **({"measurementNote": measured.reason} if measured.reason else {}),
    }
    return json.dumps(data), data


def register_visual_tools(registry: ToolRegistry) -> None:
    """Register ``visual_preview`` and ``visual_render`` on the shared registry."""
    registry.register(
        ToolDefinition(
            name="visual_preview",
            description=(
                "Validate and preview an inline HTML/SVG visual in isolated headless Chromium. "
                "Rejects viewport-height units (vh/svh/lvh/dvh/vb/vmax) and returns contentHeight, "
                "consoleMessages, missingImages, and a PNG screenshot attached for you to inspect."
            ),
            input_schema=VisualPreviewArgs.model_json_schema(),
            handler=_handle_visual_preview,
            permission="read",
            risk="low",
            timeout_ms=30_000,
        )
    )
    registry.register(
        ToolDefinition(
            name="visual_render",
            description=(
                "Publish a durable, sandboxed inline visual artifact to the current thread. "
                "Measures heights across 9 widths and extracts a .html.txt sidecar for Find-in-Thread."
            ),
            input_schema=VisualRenderArgs.model_json_schema(),
            handler=_handle_visual_render,
            permission="read",
            risk="low",
            timeout_ms=45_000,
        )
    )


__all__ = [
    "VISUAL_TOOL_NAMES",
    "VisualPreviewArgs",
    "VisualRenderArgs",
    "register_visual_tools",
]
