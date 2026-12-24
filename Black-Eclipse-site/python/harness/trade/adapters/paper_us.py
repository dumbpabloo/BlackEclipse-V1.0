"""Paper-first Webull / moomoo adapters (W20).

The providers' live APIs need partner credentials and terms; this module ships the
part Eclipse can own today: a **paper simulator** with the SAME `TradingAdapter`
surface, registered under the real broker kinds with `modes=("demo",)` and
`execution_modes=("demo",)`. The service therefore cannot route a live order
through it, and `account()["mode"] == "demo"` makes the live gate refuse.

It is deterministic and offline: quotes come from the connection's configured
`prices` (a paper mark the operator declares), state persists as JSON under
`HARNESS_PAPER_DIR` (default `.black-eclipse/paper/`), and every fill/cancel is a
real ledger mutation of that paper book. Live connectivity (OAuth, sockets,
order endpoints) remains a partner-gated follow-up.
"""

from __future__ import annotations

import json
import os
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from ..adapter import AdapterUnavailable, TradingAdapter
from .orders import build_preview, build_result, client_order_id, owns_order, step_volume

DEFAULT_PRICE = 100.0
DEFAULT_CASH = 100_000.0


def _default_dir() -> Path:
    override = os.environ.get("HARNESS_PAPER_DIR")
    if override:
        return Path(override).expanduser()
    return Path(__file__).resolve().parents[2] / ".black-eclipse" / "paper"


class PaperBook:
    """One connection's paper ledger (cash, positions, working orders, fills)."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self.cash = DEFAULT_CASH
        self.positions: dict[str, dict[str, Any]] = {}
        self.orders: dict[str, dict[str, Any]] = {}
        self.fills: list[dict[str, Any]] = []
        self._load()

    def _load(self) -> None:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        self.cash = float(raw.get("cash", DEFAULT_CASH))
        self.positions = dict(raw.get("positions") or {})
        self.orders = dict(raw.get("orders") or {})
        self.fills = list(raw.get("fills") or [])

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "cash": round(self.cash, 6),
            "positions": self.positions,
            "orders": self.orders,
            "fills": self.fills[-500:],
        }
        fd, temp = tempfile.mkstemp(dir=str(self.path.parent), prefix=".paper-")
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                json.dump(payload, handle, indent=2, sort_keys=True)
            os.replace(temp, self.path)
        finally:
            try:
                os.unlink(temp)
            except OSError:
                pass

    def mark(self, symbol: str, price: float) -> None:
        position = self.positions.get(symbol)
        if position:
            position["price"] = round(price, 6)

    def equity(self) -> float:
        value = self.cash
        for position in self.positions.values():
            value += float(position["quantity"]) * float(position.get("price") or position["avgPrice"])
        return round(value, 6)

    def fill(self, *, symbol: str, side: str, quantity: float, price: float, client_id: str) -> dict[str, Any]:
        signed = quantity if side == "buy" else -quantity
        self.cash -= signed * price
        existing = self.positions.get(symbol) or {"quantity": 0.0, "avgPrice": 0.0, "price": price}
        held = float(existing["quantity"])
        new_quantity = held + signed
        if new_quantity == 0:
            self.positions.pop(symbol, None)
        elif (held >= 0 and signed > 0) or (held <= 0 and signed < 0):
            total = abs(held) * float(existing["avgPrice"]) + abs(signed) * price
            existing["avgPrice"] = round(total / abs(new_quantity), 6)
            existing["quantity"] = round(new_quantity, 8)
            existing["price"] = price
            self.positions[symbol] = existing
        else:
            existing["quantity"] = round(new_quantity, 8)
            existing["price"] = price
            self.positions[symbol] = existing
        fill = {
            "ticket": f"fill_{uuid.uuid4().hex[:10]}",
            "symbol": symbol, "side": side, "volume": round(quantity, 8),
            "price": round(price, 6), "clientOrderId": client_id,
            "at": datetime.now(timezone.utc).isoformat(),
        }
        self.fills.append(fill)
        return fill


class PaperUsAdapter(TradingAdapter):
    ENVIRONMENT_DISCRIMINATOR = "paper-book"
    """Shared paper implementation; subclasses only set `kind`/`label`."""

    kind = "paper"
    label = "Paper"

    def __init__(self, config: Optional[dict[str, Any]] = None) -> None:
        super().__init__(config)
        account = str(self.config.get("accountId") or "default")[:64]
        safe = "".join(ch for ch in account if ch.isalnum() or ch in "-_") or "default"
        self._book = PaperBook(_default_dir() / f"{self.kind}-{safe}.json")

    # ── availability / reads ────────────────────────────────────────────────

    @classmethod
    def availability(cls) -> tuple[bool, Optional[str]]:
        # No package, terminal or network: the paper book is always usable.
        return True, None

    def _price(self, symbol: str) -> float:
        prices = self.config.get("prices") if isinstance(self.config.get("prices"), dict) else {}
        raw = prices.get(symbol) or prices.get(str(symbol).upper()) or self.config.get("price")
        try:
            value = float(raw)
        except (TypeError, ValueError):
            value = DEFAULT_PRICE
        return value if value > 0 else DEFAULT_PRICE

    def quote(self, symbol: str) -> dict[str, Any]:
        clean = str(symbol or "").upper().strip()
        if not clean:
            raise AdapterUnavailable("PAPER_SYMBOL_REQUIRED", "a symbol is required")
        price = self._price(clean)
        return {
            "symbol": clean, "bid": price, "ask": price, "last": price,
            "time": int(datetime.now(timezone.utc).timestamp() * 1000),
            "source": "paper:configured mark",
        }

    def account(self) -> dict[str, Any]:
        return {
            "login": 0, "armRef": "paper", "mode": "demo",
            "server": self.kind, "company": self.label, "currency": "USD",
            "balance": round(self._book.cash, 6), "equity": self._book.equity(),
            "margin": 0.0, "marginFree": round(self._book.cash, 6), "marginLevel": 0.0,
            "profit": round(self._book.equity() - DEFAULT_CASH, 6),
            "leverage": 1.0, "marginMode": "cash",
            "tradeAllowed": True, "expertAllowed": True,
            "paper": True,
        }

    def positions(self) -> list[dict[str, Any]]:
        out = []
        for symbol, position in sorted(self._book.positions.items()):
            quantity = float(position["quantity"])
            out.append({
                "ticket": symbol, "symbol": symbol,
                "type": "buy" if quantity > 0 else "sell",
                "volume": abs(round(quantity, 8)), "priceOpen": position["avgPrice"],
                "priceCurrent": position.get("price", position["avgPrice"]),
                "profit": round((float(position.get("price", position["avgPrice"])) - float(position["avgPrice"])) * quantity, 6),
                "magic": int(self.config.get("magic") or 0), "comment": "paper",
            })
        return out

    def orders(self) -> list[dict[str, Any]]:
        return [dict(order) for _, order in sorted(self._book.orders.items())]

    def deals_since(self, since_ms: int) -> list[dict[str, Any]]:
        out = []
        for fill in self._book.fills:
            try:
                at = datetime.fromisoformat(str(fill.get("at") or "")).timestamp() * 1000
            except ValueError:
                continue
            if at < float(since_ms or 0):
                continue
            out.append({
                "ticket": fill["ticket"], "symbol": fill["symbol"], "side": fill["side"],
                "volume": fill["volume"], "price": fill["price"],
                "time": int(at), "clientOrderId": fill.get("clientOrderId"),
            })
        return out

    def probe(self) -> dict[str, Any]:
        return {
            "available": True, "connected": True, "code": None, "reason": None,
            "terminal": {"api": "paper", "broker": self.kind},
            "account": self.account(), "warnings": ["paper simulator: no live trading path"],
        }

    # ── execution ───────────────────────────────────────────────────────────

    def order_preview(self, intent: Any) -> dict[str, Any]:
        quote = self.quote(intent.symbol)
        volume, reasons = step_volume(intent.volume, 0.000001, 0.000001)
        price = (
            float(intent.price) if intent.order_type in ("limit", "stop") and intent.price
            else (quote["ask"] if intent.side == "buy" else quote["bid"])
        )
        return build_preview(
            intent, account=self.account(), quote=quote, volume=volume, price=price,
            contract_size=1.0, margin=max(0.0, volume * price),
            open_positions=len(self._book.positions), reasons=reasons,
            digits=2, volume_step=0.000001, volume_min=0.000001,
            extra={"venue": self.kind, "paper": True},
        )

    def submit_order(self, intent: Any) -> dict[str, Any]:
        preview = self.order_preview(intent)
        if preview.get("reasons"):
            return build_result(
                ok=False, status="REFUSED", symbol=intent.symbol, side=intent.side,
                order_type=intent.order_type, volume=preview.get("volume") or intent.volume,
                price=preview.get("price") or 0.0, retcode=None, retcode_name="PREVIEW_REJECTED",
                reasons=preview["reasons"], account=preview.get("account") or {},
            )
        volume = float(preview["volume"])
        price = float(preview["price"])
        client_id = client_order_id(intent.magic, intent.digest)
        fill_now = (
            intent.order_type == "market"
            or (intent.order_type == "limit" and (
                (intent.side == "buy" and price >= float(preview["quote"]["ask"]))
                or (intent.side == "sell" and price <= float(preview["quote"]["bid"]))
            ))
        )
        if fill_now:
            fill = self._book.fill(
                symbol=str(intent.symbol).upper(), side=str(intent.side).lower(),
                quantity=volume, price=price, client_id=client_id,
            )
            self._book.save()
            return build_result(
                ok=True, status="FILLED", symbol=intent.symbol, side=intent.side,
                order_type=intent.order_type, volume=volume, fill_volume=volume, price=price,
                ticket=fill["ticket"], retcode=0, retcode_name="FILLED", comment=client_id,
                reasons=[], account=self.account(), clientOrderId=client_id,
            )
        ticket = f"paper_{uuid.uuid4().hex[:10]}"
        self._book.orders[ticket] = {
            "ticket": ticket, "symbol": str(intent.symbol).upper(), "side": intent.side,
            "type": intent.order_type, "volume": volume, "price": price,
            "clientOrderId": client_id, "magic": int(intent.magic or 0),
            "status": "placed",
        }
        self._book.save()
        return build_result(
            ok=True, status="placed", symbol=intent.symbol, side=intent.side,
            order_type=intent.order_type, volume=volume, price=price, ticket=ticket,
            retcode=0, retcode_name="PLACED", comment=client_id, reasons=[],
            account=self.account(), clientOrderId=client_id,
        )

    def cancel_order(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        if order_id not in self._book.orders:
            return {"ok": False, "ticket": order_id, "retcode": 404,
                    "retcodeName": "ORDER_NOT_FOUND", "reasons": [f"no working order {order_id}"]}
        self._book.orders.pop(order_id, None)
        self._book.save()
        return {"ok": True, "ticket": order_id, "retcode": 200,
                "retcodeName": "CANCELLED", "reasons": []}

    def cancel_all(self, magic: int) -> dict[str, Any]:
        results = []
        for order_id, order in list(self._book.orders.items()):
            if not owns_order(order.get("clientOrderId"), magic):
                continue
            results.append(self.cancel_order(order_id))
        cancelled = sum(1 for item in results if item.get("ok"))
        return {
            "ok": not any(not item.get("ok") for item in results),
            "cancelled": cancelled, "failed": len(results) - cancelled,
            "results": results,
            "retcodeName": "CANCELLED" if cancelled else "NO_ORDERS", "reasons": [],
        }

    def close_position(self, ticket: Any, deviation: int = 20, volume: float | None = None) -> dict[str, Any]:
        symbol = str(ticket or "").upper()
        position = self._book.positions.get(symbol)
        if position is None:
            return {"ok": False, "ticket": symbol, "retcode": 404,
                    "retcodeName": "POSITION_NOT_FOUND", "reasons": [f"no position in {symbol}"]}
        quantity = abs(float(position["quantity"]))
        side = "sell" if float(position["quantity"]) > 0 else "buy"
        quote = self.quote(symbol)
        price = quote["bid"] if side == "sell" else quote["ask"]
        close_volume = min(quantity, float(volume)) if volume and volume > 0 else quantity
        fill = self._book.fill(symbol=symbol, side=side, quantity=close_volume, price=price,
                               client_id=client_order_id(0, "close"))
        self._book.save()
        return {"ok": True, "ticket": fill["ticket"], "retcode": 0,
                "retcodeName": "CLOSED", "reasons": [], "price": price, "volume": close_volume}

    def order_status(self, ticket: Any) -> dict[str, Any]:
        order = self._book.orders.get(str(ticket))
        if order:
            return {"found": True, **order}
        for fill in reversed(self._book.fills):
            if fill["ticket"] == str(ticket):
                return {"found": True, "status": "filled", **fill}
        return {"found": False}


class WebullPaperAdapter(PaperUsAdapter):
    kind = "webull"
    label = "Webull (paper)"


class MoomooPaperAdapter(PaperUsAdapter):
    kind = "moomoo"
    label = "moomoo (paper)"


__all__ = ["MoomooPaperAdapter", "PaperBook", "PaperUsAdapter", "WebullPaperAdapter"]
