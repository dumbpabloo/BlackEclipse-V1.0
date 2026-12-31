"""Lazy heavy-library proxies for the quant contract modules.

`harness.quant.strategy` and `harness.quant.data` are imported at runtime boot
to parse/validate strategy metadata, but the numpy math is only needed when a
dataset or backtest is actually executed. Resolving numpy on first attribute
use keeps the boot import graph light (no numpy/OpenBLAS mapping).
"""

from __future__ import annotations

from typing import Any


class LazyNumpy:
    """Module-shaped proxy that imports numpy on first real use."""

    __slots__ = ("_module", "_namespace")

    def __init__(self, namespace: dict[str, Any]) -> None:
        object.__setattr__(self, "_module", None)
        object.__setattr__(self, "_namespace", namespace)

    def _load(self) -> Any:
        module = object.__getattribute__(self, "_module")
        if module is None:
            import numpy  # noqa: PLC0415

            module = numpy
            object.__setattr__(self, "_module", module)
            object.__getattribute__(self, "_namespace")["np"] = module
        return module

    def __getattr__(self, name: str) -> Any:
        return getattr(self._load(), name)

    def __repr__(self) -> str:
        module = object.__getattribute__(self, "_module")
        return "<lazy numpy>" if module is None else repr(module)


__all__ = ["LazyNumpy"]
