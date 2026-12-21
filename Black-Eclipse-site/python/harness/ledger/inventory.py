"""Perpetual inventory & COGS costing engine (FIFO, LIFO, WEIGHTED_AVERAGE).

Exact `Decimal` quantities and unit costs; refuses overselling. Emits balanced
COGS/Inventory journal proposals without mutating the GL directly.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from .money import D, ZERO, q_money

METHODS = ("FIFO", "LIFO", "WEIGHTED_AVERAGE")


@dataclass
class InventoryLayer:
    date: str
    qty: Decimal
    unit_cost: Decimal


class InventoryBook:
    """In-memory cost-layer engine for one SKU."""

    def __init__(self, sku: str, method: str = "FIFO") -> None:
        m = str(method or "FIFO").strip().upper()
        if m not in METHODS:
            raise ValueError(f"method must be one of {METHODS}; got {method!r}")
        self.sku = str(sku).strip()
        self.method = m
        self.layers: list[InventoryLayer] = []

    @property
    def qty_on_hand(self) -> Decimal:
        return sum((layer.qty for layer in self.layers), ZERO)

    @property
    def valuation(self) -> Decimal:
        return q_money(sum((layer.qty * layer.unit_cost for layer in self.layers), ZERO))

    def receive(self, *, entry_date: str, qty: str | Decimal, unit_cost: str | Decimal) -> dict[str, Any]:
        q = D(qty)
        uc = D(unit_cost)
        if q <= ZERO or uc < ZERO:
            raise ValueError("qty must be positive and unit_cost non-negative")
        self.layers.append(InventoryLayer(date=str(entry_date)[:10], qty=q, unit_cost=uc))
        return {
            "sku": self.sku,
            "qtyOnHand": format(self.qty_on_hand, "f"),
            "valuation": f"{self.valuation:f}",
        }

    def issue(
        self,
        *,
        entry_date: str,
        qty: str | Decimal,
        cogs_account: str = "5000",
        inventory_account: str = "1200",
        memo: str = "",
    ) -> dict[str, Any]:
        q = D(qty)
        if q <= ZERO:
            raise ValueError("issue qty must be positive")
        if q > self.qty_on_hand:
            raise ValueError(f"insufficient inventory for {self.sku}: need {q}, have {self.qty_on_hand}")

        if self.method == "WEIGHTED_AVERAGE":
            avg_cost = self.valuation / self.qty_on_hand
            cogs = q_money(q * avg_cost)
            remaining = self.qty_on_hand - q
            self.layers = [InventoryLayer(date=str(entry_date)[:10], qty=remaining, unit_cost=avg_cost)] if remaining > ZERO else []
        else:
            need = q
            raw_cogs = ZERO
            while need > ZERO:
                idx = 0 if self.method == "FIFO" else -1
                layer = self.layers[idx]
                take = min(layer.qty, need)
                raw_cogs += take * layer.unit_cost
                layer.qty -= take
                need -= take
                if layer.qty == ZERO:
                    self.layers.pop(idx)
            cogs = q_money(raw_cogs)

        return {
            "sku": self.sku,
            "method": self.method,
            "qtyIssued": format(q, "f"),
            "cogs": f"{cogs:f}",
            "qtyOnHand": format(self.qty_on_hand, "f"),
            "endingValuation": f"{self.valuation:f}",
            "entry": {
                "entry_date": str(entry_date)[:10],
                "memo": memo or f"COGS issue {self.sku} ({q})",
                "source": "inventory_cogs",
                "lines": [
                    {"account_code": cogs_account, "debit": f"{cogs:f}"},
                    {"account_code": inventory_account, "credit": f"{cogs:f}"},
                ],
            },
        }


__all__ = ["METHODS", "InventoryBook", "InventoryLayer"]
