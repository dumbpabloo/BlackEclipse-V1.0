"""Visual artifact persistence, HMAC URL signing, viewer theme, and recovery ring.

Reuses ``LocalArtifactStorage`` (``python/harness/artifacts/storage.py``) so
there is no second file store. Each published visual stores:
- ``<id>.html`` — validated HTML document
- ``<id>.html.txt`` — extracted visible text sidecar for Find-in-Thread
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import threading
import time
import uuid
from collections import deque
from dataclasses import asdict, dataclass, field
from typing import Any, Optional

from ..artifacts.storage import LocalArtifactStorage
from .validator import MAX_TEXT_SIDECAR_CHARS

VALID_PROVENANCE = ("jdds_verified", "computed", "illustrative", "mcp_external")
DEFAULT_SIGN_TTL_S = 3600
MAX_RECOVERY_PER_THREAD = 64
SIGNING_KEY_FILE = ".visual-signing-key"


def _load_or_create_secret(root: object) -> bytes:
    """A stable per-artifact-root HMAC key so signed URLs survive restarts."""
    env_secret = os.environ.get("HARNESS_VISUAL_SECRET", "").strip()
    if env_secret:
        return env_secret.encode("utf-8")
    from pathlib import Path

    key_path = Path(root) / SIGNING_KEY_FILE  # type: ignore[arg-type]
    try:
        if key_path.is_file():
            raw = key_path.read_text(encoding="utf-8").strip()
            data = bytes.fromhex(raw)
            if len(data) >= 16:
                return data
    except (OSError, ValueError):
        pass
    secret = secrets.token_bytes(32)
    try:
        key_path.parent.mkdir(parents=True, exist_ok=True)
        try:
            fd = os.open(str(key_path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            raw = key_path.read_text(encoding="utf-8").strip()
            try:
                existing = bytes.fromhex(raw)
                if len(existing) >= 16:
                    return existing
            except ValueError:
                pass
            fd = os.open(str(key_path), os.O_WRONLY | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(secret.hex())
    except OSError:
        pass
    return secret


def _record_from_manifest(value: object) -> Optional[VisualRecord]:
    if not isinstance(value, dict):
        return None
    required = ("attachment_id", "thread_id", "title", "provenance", "storage_key")
    if any(not isinstance(value.get(key), str) or not value.get(key) for key in required):
        return None
    provenance = value.get("provenance")
    if provenance not in VALID_PROVENANCE:
        return None

    def _int(key: str, default: int) -> int:
        raw = value.get(key)
        try:
            return int(raw)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return default

    heights: list[dict[str, int]] = []
    raw_heights = value.get("heights")
    if isinstance(raw_heights, list):
        for entry in raw_heights:
            if (
                isinstance(entry, dict)
                and isinstance(entry.get("width"), int)
                and isinstance(entry.get("height"), int)
            ):
                heights.append({"width": entry["width"], "height": entry["height"]})
    sources = value.get("data_sources")
    data_sources = [str(item)[:240] for item in sources[:20]] if isinstance(sources, list) else []
    try:
        created_at = float(value.get("created_at") or 0.0)
    except (TypeError, ValueError):
        created_at = 0.0
    text_key = value.get("text_storage_key")
    return VisualRecord(
        attachment_id=str(value["attachment_id"]),
        thread_id=str(value["thread_id"]),
        title=str(value["title"])[:200],
        height=max(80, min(2000, _int("height", 420))),
        provenance=str(provenance),
        storage_key=str(value["storage_key"]),
        text_storage_key=text_key if isinstance(text_key, str) and text_key else None,
        heights=heights,
        data_sources=data_sources,
        has_text_sidecar=bool(value.get("has_text_sidecar")),
        etag=str(value.get("etag") or ""),
        created_at=created_at,
    )


@dataclass(frozen=True)
class VisualRecord:
    attachment_id: str
    thread_id: str
    title: str
    height: int
    provenance: str
    storage_key: str
    text_storage_key: Optional[str] = None
    heights: list[dict[str, int]] = field(default_factory=list)
    data_sources: list[str] = field(default_factory=list)
    has_text_sidecar: bool = False
    etag: str = ""
    created_at: float = field(default_factory=time.time)

    def to_ref(self, *, sig: Optional[str] = None, exp: Optional[int] = None) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "attachmentId": self.attachment_id,
            "title": self.title,
            "height": self.height,
            "provenance": self.provenance,
            "hasTextSidecar": self.has_text_sidecar,
        }
        if self.heights:
            payload["heights"] = self.heights
        if self.data_sources:
            payload["dataSources"] = self.data_sources
        if sig and exp is not None:
            payload["url"] = f"/api/visuals/{self.attachment_id}?sig={sig}&exp={exp}"
        return payload

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class VisualArtifactStore:
    """Thread-safe visual store backed by ``LocalArtifactStorage``."""

    def __init__(self, storage: Optional[LocalArtifactStorage] = None) -> None:
        self._storage = storage or LocalArtifactStorage()
        self._lock = threading.Lock()
        self._records: dict[str, VisualRecord] = {}
        self._recovery: dict[str, deque[dict[str, Any]]] = {}
        self._viewer_themes: dict[str, str] = {}
        self._secret = _load_or_create_secret(self._storage.root)
        self._load_existing()

    def _load_existing(self) -> None:
        """Reload persisted metadata manifests so published visuals survive restarts."""
        try:
            manifests = list(self._storage.root.rglob("*.meta.json"))
        except OSError:
            return
        records: dict[str, VisualRecord] = {}
        for path in manifests:
            try:
                if path.stat().st_size > 64_000:
                    continue
                record = _record_from_manifest(json.loads(path.read_text(encoding="utf-8")))
            except (OSError, ValueError):
                continue
            if record is None:
                continue
            existing = records.get(record.attachment_id)
            if existing is None or record.created_at >= existing.created_at:
                records[record.attachment_id] = record
        self._records = records
        ordered = sorted(records.values(), key=lambda item: item.created_at)
        for record in ordered:
            ring = self._recovery.setdefault(
                record.thread_id, deque(maxlen=MAX_RECOVERY_PER_THREAD)
            )
            sig, exp = self.sign(record.attachment_id)
            ring.append(record.to_ref(sig=sig, exp=exp))

    def sign(self, attachment_id: str, *, ttl_s: int = DEFAULT_SIGN_TTL_S) -> tuple[str, int]:
        exp = int(time.time()) + max(60, ttl_s)
        msg = f"{attachment_id}:{exp}".encode("utf-8")
        sig = hmac.new(self._secret, msg, hashlib.sha256).hexdigest()
        return sig, exp

    def verify(self, attachment_id: str, sig: str, exp: int) -> bool:
        if not sig or exp < int(time.time()):
            return False
        msg = f"{attachment_id}:{exp}".encode("utf-8")
        expected = hmac.new(self._secret, msg, hashlib.sha256).hexdigest()
        return hmac.compare_digest(expected, sig)

    def refresh_ref(self, attachment_id: str) -> Optional[dict[str, Any]]:
        """Re-sign an existing visual so a persisted transcript URL survives TTL."""
        record = self.get(attachment_id)
        if record is None or self.read_html(attachment_id) is None:
            return None
        sig, exp = self.sign(attachment_id)
        return record.to_ref(sig=sig, exp=exp)

    def set_viewer_theme(self, thread_id: str, appearance: str) -> str:
        norm = "light" if appearance == "light" else "dark"
        with self._lock:
            self._viewer_themes[thread_id or "default"] = norm
        return norm

    def get_viewer_theme(self, thread_id: Optional[str] = None) -> str:
        with self._lock:
            return self._viewer_themes.get(thread_id or "default", "dark")

    def save_visual(
        self,
        *,
        html: str,
        title: str,
        height: int,
        provenance: str = "computed",
        thread_id: str = "default",
        run_id: str = "local",
        heights: Optional[list[dict[str, int]]] = None,
        data_sources: Optional[list[str]] = None,
        text_sidecar: Optional[str] = None,
    ) -> VisualRecord:
        prov = provenance if provenance in VALID_PROVENANCE else "illustrative"
        run_seg = "".join(c for c in (run_id or "local")[:12] if c.isalnum() or c in "-_") or "local"
        attachment_id = f"vis_{run_seg}_{uuid.uuid4().hex[:12]}"

        html_bytes = html.encode("utf-8")
        html_obj = self._storage.save_bytes(
            html_bytes,
            name=f"{attachment_id}.html",
            owner_id="visuals",
            mime_type="text/html; charset=utf-8",
        )

        text_key: Optional[str] = None
        has_sidecar = False
        if text_sidecar and text_sidecar.strip():
            clipped = text_sidecar.strip()[:MAX_TEXT_SIDECAR_CHARS]
            txt_obj = self._storage.save_bytes(
                clipped.encode("utf-8"),
                name=f"{attachment_id}.html.txt",
                owner_id="visuals",
                mime_type="text/plain; charset=utf-8",
            )
            text_key = txt_obj.storage_key
            has_sidecar = True

        clamped_height = max(80, min(2000, int(height)))
        record = VisualRecord(
            attachment_id=attachment_id,
            thread_id=thread_id or "default",
            title=(title or "Visual").strip()[:200],
            height=clamped_height,
            provenance=prov,
            storage_key=html_obj.storage_key,
            text_storage_key=text_key,
            heights=list(heights or []),
            data_sources=[str(s)[:240] for s in (data_sources or [])[:20]],
            has_text_sidecar=has_sidecar,
            etag=html_obj.checksum[:24],
        )

        # Persist a small metadata manifest next to the artifact so lookups
        # survive process restarts inside the same artifact root.
        meta_bytes = json.dumps(record.to_dict()).encode("utf-8")
        self._storage.save_bytes(
            meta_bytes,
            name=f"{attachment_id}.meta.json",
            owner_id="visuals",
            mime_type="application/json",
        )

        with self._lock:
            self._records[attachment_id] = record
            ring = self._recovery.setdefault(
                record.thread_id, deque(maxlen=MAX_RECOVERY_PER_THREAD)
            )
            sig, exp = self.sign(attachment_id)
            ring.append(record.to_ref(sig=sig, exp=exp))
        return record

    def get(self, attachment_id: str) -> Optional[VisualRecord]:
        with self._lock:
            return self._records.get(attachment_id)

    def read_html(self, attachment_id: str) -> Optional[str]:
        record = self.get(attachment_id)
        if record is None:
            return None
        path = self._storage._resolve(record.storage_key)
        try:
            return path.read_text(encoding="utf-8")
        except OSError:
            return None

    def read_text_sidecar(self, attachment_id: str) -> Optional[str]:
        record = self.get(attachment_id)
        if record is None or not record.text_storage_key:
            return None
        path = self._storage._resolve(record.text_storage_key)
        try:
            return path.read_text(encoding="utf-8")
        except OSError:
            return None

    def recent_for_thread(self, thread_id: str) -> list[dict[str, Any]]:
        with self._lock:
            ring = self._recovery.get(thread_id or "default")
            if not ring:
                return []
            # Re-sign on read so a viewer reopening a thread gets a fresh URL
            # after the previous signature's TTL elapsed.
            refreshed: list[dict[str, Any]] = []
            for entry in ring:
                ref = dict(entry)
                attachment_id = ref.get("attachmentId")
                if isinstance(attachment_id, str):
                    sig, exp = self.sign(attachment_id)
                    ref["url"] = f"/api/visuals/{attachment_id}?sig={sig}&exp={exp}"
                refreshed.append(ref)
            return refreshed


_GLOBAL_STORE: Optional[VisualArtifactStore] = None
_STORE_LOCK = threading.Lock()


def get_visual_store() -> VisualArtifactStore:
    global _GLOBAL_STORE
    with _STORE_LOCK:
        if _GLOBAL_STORE is None:
            _GLOBAL_STORE = VisualArtifactStore()
        return _GLOBAL_STORE
