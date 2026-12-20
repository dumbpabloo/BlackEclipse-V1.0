"""Device detection for optional PyTorch deep learning."""

from __future__ import annotations

from typing import Any


def detect_device(requested: str = "auto") -> dict[str, Any]:
    """Detect the compute device for PyTorch training (honest, never fabricates GPU)."""
    try:
        import torch  # noqa: PLC0415
    except Exception as exc:  # noqa: BLE001
        return {
            "available": False,
            "device": "cpu",
            "gpuName": None,
            "vramMb": None,
            "ampSupported": False,
            "reason": str(exc),
        }

    req = str(requested or "auto").strip().lower()
    has_cuda = bool(torch.cuda.is_available())
    has_mps = bool(getattr(getattr(torch, "backends", None), "mps", None)
                   and torch.backends.mps.is_available())

    if req == "cuda" and has_cuda:
        chosen = "cuda"
    elif req == "mps" and has_mps:
        chosen = "mps"
    elif req == "cpu":
        chosen = "cpu"
    elif has_cuda:
        chosen = "cuda"
    elif has_mps:
        chosen = "mps"
    else:
        chosen = "cpu"

    gpu_name = None
    vram_mb = None
    if chosen == "cuda":
        try:
            props = torch.cuda.get_device_properties(0)
            gpu_name = str(props.name)
            vram_mb = int(props.total_memory // (1024 * 1024))
        except Exception:  # noqa: BLE001
            gpu_name = "cuda:0"
    elif chosen == "mps":
        gpu_name = "Apple Silicon MPS"

    return {
        "available": True,
        "device": chosen,
        "torchVersion": str(torch.__version__),
        "gpuName": gpu_name,
        "vramMb": vram_mb,
        "ampSupported": chosen == "cuda",
        "reason": None,
    }


__all__ = ["detect_device"]
