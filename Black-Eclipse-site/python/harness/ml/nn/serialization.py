"""Safe PyTorch state_dict serialization (safetensors primary, JSON fallback)."""

from __future__ import annotations

import base64
import hashlib
from typing import Any


def serialize_state_dict(state_dict: dict[str, Any]) -> dict[str, Any]:
    """Serialize a PyTorch state_dict without pickle.

    Prefers ``safetensors`` (compact, zero-pickle binary encoded as base64);
    falls back to JSON float lists when ``safetensors`` is not installed.
    """
    detached = {k: v.detach().cpu().contiguous() for k, v in state_dict.items()}
    try:
        from safetensors.torch import save as st_save  # noqa: PLC0415

        blob = st_save(detached)
        return {
            "format": "safetensors",
            "sha256": hashlib.sha256(blob).hexdigest(),
            "blob": base64.b64encode(blob).decode("ascii"),
        }
    except Exception:  # noqa: BLE001
        return {
            "format": "json_lists",
            "stateKeys": list(detached.keys()),
            "state": [t.numpy().tolist() for t in detached.values()],
        }


def deserialize_state_dict(payload: dict[str, Any]) -> dict[str, Any]:
    """Restore a PyTorch state_dict serialized by :func:`serialize_state_dict`."""
    import torch  # noqa: PLC0415

    fmt = payload.get("format") or "json_lists"
    if fmt == "safetensors":
        from safetensors.torch import load as st_load  # noqa: PLC0415

        blob = base64.b64decode(payload["blob"])
        expected = payload.get("sha256")
        if expected and hashlib.sha256(blob).hexdigest() != expected:
            raise ValueError("safetensors weight payload failed SHA-256 verification")
        return st_load(blob)

    keys = list(payload.get("stateKeys") or [])
    values = payload.get("state") or []
    if len(keys) != len(values):
        raise ValueError("stateKeys and state lengths do not match")
    return {k: torch.as_tensor(v) for k, v in zip(keys, values)}


__all__ = ["deserialize_state_dict", "serialize_state_dict"]
