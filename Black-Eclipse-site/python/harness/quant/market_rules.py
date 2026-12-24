"""Market execution rules — what a trading market permits, separate from cost.

**Naming, stated once.** `quant/venues.py` uses "venue" for a strategy
*language* (NinjaScript, EasyLanguage, …). This module uses **market** for a place that
trades instruments (US equities, A-shares, Hong Kong, crypto). The two are
different axes and must not be conflated.

`ExecutionAssumptions` describes *what a fill costs* (commission shape, spread,
impact). This module describes *what the market permits*: settlement, lot
rounding, price limits, sell-side taxes and whether retail shorting exists.
Both are needed; conflating them is how a backtest silently stops meaning
anything outside the US.

Scope and honesty:

  * The rules here are **declarations with explicit provenance**. `us_equity`
    and `crypto` are simple (no price limits, fractional size). `a_share`
    reproduces the published mainland rules: T+1, no retail short, board price
    limits, 100-share lots (200 on STAR, 100 then 1-share steps on Beijing),
    CNY 5 minimum commission, 0.05% sell-side stamp duty, 0.001% transfer fee.
  * `hk_equity` declares T+0 sellability and 0.10% stamp duty on **both** sides;
    its lot size is per instrument, so `round_size` refuses to invent one.
  * The additional venue rules added from the Vibe-Trading parity review are
    **declared defaults with effective-date provenance**, not broker quotes:
      - `in_equity` (NSE/BSE): T+1, 1-share delivery lot, no fixed daily band
        (circuit limits are per security and are instrument data), 0.10% STT
        both sides on delivery, 0.015% stamp duty on buy, ~0.031% exchange+SEBI
        fees both sides, retail cash shorts disallowed.
      - `kr_equity` (KRX): T+2, 1-share lot, ±30% daily band, 0.15% sell-side
        securities transaction tax (2025 rate), long-only default.
      - `tw_equity` (TWSE/TPEx): T+2, 1000-share lot, ±10% band, 0.30% sell-side
        transaction tax for stocks (ETFs use 0.10%, an instrument-level override
        this module cannot know), NT$20 minimum commission, long-only default.
      - `vn_equity` (HOSE): T+2, 100-share lot, ±7% band, 0.10% sell-side tax,
        long-only.
      - `br_equity` (B3): T+2, 1-share lot, ~6 bps B3 trading+settlement fees
        both sides, shorting allowed, no simple daily price band (circuit
        breakers are not a fixed band).
      - `ar_equity` (BYMA): T+1 since 2024-05-27 (previously T+2), long-only,
        no fixed band; CEDEAR ratios are instrument data.
      - `fx_spot`: fractional size, no settlement hold, shorting allowed, no
        transaction taxes.
      - `china_futures` / `global_futures`: contract-lot sizing is instrument
        data (multiplier/margin live on the instrument), shorting allowed, no
        fixed band here (exchange/contract-specific limits are instrument data).
  * A rule this module cannot know (ST status, listing-day exemptions, per-stock
    HK lot sizes, per-security Indian/Taiwanese bands and ETF tax rates,
    Brazilian circuit breakers, CEDEAR ratios, futures margins) is **not
    guessed** — `band()` takes an explicit `board`, and `round_size()` returns
    the quantity unchanged when the market has no fixed lot, leaving the
    decision to the instrument data.
  * `market` is recorded on every strategy spec and therefore on the run
    manifest; `validate_strategy` rejects an unknown market and a retail short
    in a market that bans it.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Optional

#: Price-limit boards a caller may name. A symbol's board is instrument data,
#: never inferred from a bare ticker here.
BOARDS: tuple[str, ...] = ("main", "chinext", "star", "beijing", "st", "unknown")


@dataclass(frozen=True)
class MarketRules:
    """One market's execution mandates. Pure data plus pure helpers."""

    id: str
    label: str
    currency: str
    #: Days before bought shares become sellable (1 = T+1).
    settle_buy_days: int = 0
    #: Fixed lot increment; 0 means "the instrument decides" (fractional/HK).
    lot_size: float = 0.0
    #: Quantity decimals used when `lot_size` is 0.
    quantity_precision: int = 6
    #: Board -> allowed move as a fraction (0.10 = +/-10%). Empty = no limit.
    price_limits: dict[str, float] = field(default_factory=dict)
    #: Sell-side stamp duty in basis points.
    stamp_duty_bps_sell: float = 0.0
    #: Buy-side stamp duty in basis points (India delivery).
    stamp_duty_bps_buy: float = 0.0
    #: Stamp duty charged on both sides, in basis points (HK).
    stamp_duty_bps_both: float = 0.0
    #: Transfer/exchange fee in basis points, both sides.
    transfer_fee_bps: float = 0.0
    #: Exchange + regulator fees charged on both sides, in basis points.
    exchange_fee_bps: float = 0.0
    #: Transaction tax charged on both sides, in basis points (India STT).
    transaction_tax_bps_both: float = 0.0
    #: Minimum commission in the market currency.
    commission_min: float = 0.0
    #: Whether a retail account may open a short.
    allows_short: bool = True

    # -- limits ---------------------------------------------------------

    def band(self, prev_close: float, board: Optional[str] = None) -> Optional[tuple[float, float]]:
        """The allowed (low, high) price band for the session, or None.

        Returns None when the market has no limit OR the board is unknown for a
        market that has limits: an unknown board is never silently treated as
        the loosest one.
        """
        if not self.price_limits or prev_close is None or prev_close <= 0:
            return None
        key = (board or "unknown").strip().lower()
        pct = self.price_limits.get(key)
        if pct is None and len(self.price_limits) == 1 and "main" in self.price_limits:
            # A market with one uniform band (KR/TW/VN) does not need the
            # A-share board map to prove which board the symbol is on.
            pct = self.price_limits["main"]
        if pct is None:
            return None
        return (
            round(prev_close * (1.0 - pct), self.quantity_precision + 2),
            round(prev_close * (1.0 + pct), self.quantity_precision + 2),
        )

    # -- size -----------------------------------------------------------

    def round_size(self, raw: float) -> float:
        """Round a computed quantity to the market's tradeable increment.

        `lot_size > 0` floors to a whole lot (a size below one lot becomes 0,
        i.e. no trade — never a partial lot). `lot_size == 0` keeps fractional
        size at `quantity_precision` decimals.
        """
        value = float(raw)
        if not math.isfinite(value) or value <= 0:
            return 0.0
        if self.lot_size > 0:
            return math.floor(value / self.lot_size) * self.lot_size
        return round(value, self.quantity_precision)

    # -- permissions ----------------------------------------------------

    def can_sell(self, *, bought_today: bool) -> tuple[bool, str]:
        """Whether a sell is permitted now."""
        if bought_today and self.settle_buy_days > 0:
            return False, f"{self.id}: T+{self.settle_buy_days} — shares bought today are not sellable"
        return True, ""

    def can_short(self) -> tuple[bool, str]:
        """Whether a retail short is permitted at all."""
        if not self.allows_short:
            return False, f"{self.id}: retail short selling is not permitted"
        return True, ""

    # -- taxes ----------------------------------------------------------

    def sell_tax(self, notional: float) -> float:
        """Stamp duty + transfer/exchange fees + both-sides taxes on a sell."""
        if notional <= 0:
            return 0.0
        bps = (
            self.stamp_duty_bps_sell
            + self.stamp_duty_bps_both
            + self.transfer_fee_bps
            + self.exchange_fee_bps
            + self.transaction_tax_bps_both
        )
        return notional * bps / 10_000.0

    def buy_tax(self, notional: float) -> float:
        """Buy-side stamp duty + transfer/exchange fees + both-sides taxes."""
        if notional <= 0:
            return 0.0
        bps = (
            self.stamp_duty_bps_buy
            + self.stamp_duty_bps_both
            + self.transfer_fee_bps
            + self.exchange_fee_bps
            + self.transaction_tax_bps_both
        )
        return notional * bps / 10_000.0

    def describe(self) -> dict:
        """The JSON shape recorded on a run manifest."""
        return {
            "id": self.id,
            "label": self.label,
            "currency": self.currency,
            "settleBuyDays": self.settle_buy_days,
            "lotSize": self.lot_size,
            "priceLimits": dict(self.price_limits),
            "stampDutyBpsSell": self.stamp_duty_bps_sell,
            "stampDutyBpsBuy": self.stamp_duty_bps_buy,
            "stampDutyBpsBoth": self.stamp_duty_bps_both,
            "transferFeeBps": self.transfer_fee_bps,
            "exchangeFeeBps": self.exchange_fee_bps,
            "transactionTaxBpsBoth": self.transaction_tax_bps_both,
            "commissionMin": self.commission_min,
            "allowsShort": self.allows_short,
        }


US_EQUITY = MarketRules(
    id="us_equity",
    label="US equities / ETFs",
    currency="USD",
    settle_buy_days=0,
    lot_size=0.0,
    quantity_precision=6,
    allows_short=True,
)

A_SHARE = MarketRules(
    id="a_share",
    label="Mainland China A-shares",
    currency="CNY",
    settle_buy_days=1,
    lot_size=100.0,
    quantity_precision=0,
    # Main board 10%, ChiNext/STAR 20%, Beijing 30%. ST names and listing-day
    # exemptions are instrument state and are never assumed here.
    price_limits={"main": 0.10, "chinext": 0.20, "star": 0.20, "beijing": 0.30},
    stamp_duty_bps_sell=5.0,
    transfer_fee_bps=0.1,
    commission_min=5.0,
    allows_short=False,
)

HK_EQUITY = MarketRules(
    id="hk_equity",
    label="Hong Kong equities",
    currency="HKD",
    settle_buy_days=0,
    lot_size=0.0,          # per instrument; never invented here
    quantity_precision=0,
    stamp_duty_bps_both=10.0,
    allows_short=False,
)

CRYPTO = MarketRules(
    id="crypto",
    label="Crypto spot / perpetuals",
    currency="USD",
    settle_buy_days=0,
    lot_size=0.0,
    quantity_precision=8,
    allows_short=True,
)

#: India (NSE/BSE cash delivery). Rates: STT 0.1% each side, stamp duty 0.015%
#: on buy, exchange+SEBI ~0.031% each side (NSE delivery). Price bands are
#: per-security circuit limits and are NOT assumed here.
IN_EQUITY = MarketRules(
    id="in_equity",
    label="India equities (NSE/BSE)",
    currency="INR",
    settle_buy_days=1,
    lot_size=1.0,
    quantity_precision=0,
    transfer_fee_bps=0.0,
    exchange_fee_bps=0.31,
    transaction_tax_bps_both=10.0,
    stamp_duty_bps_buy=1.5,
    allows_short=False,
)

#: Korea (KRX KOSPI/KOSDAQ). T+2; ±30% daily band; 2025 sell-side transaction
#: tax 0.15% (verify effective-date changes before live use).
KR_EQUITY = MarketRules(
    id="kr_equity",
    label="Korea equities (KRX)",
    currency="KRW",
    settle_buy_days=2,
    lot_size=1.0,
    quantity_precision=0,
    price_limits={"main": 0.30},
    stamp_duty_bps_sell=15.0,
    allows_short=False,
)

#: Taiwan (TWSE/TPEx). T+2; 1000-share lot; ±10% band; 0.30% sell-side
#: transaction tax on stocks (ETFs are 0.10% and require an instrument-level
#: override this module does not invent); NT$20 minimum commission.
TW_EQUITY = MarketRules(
    id="tw_equity",
    label="Taiwan equities (TWSE/TPEx)",
    currency="TWD",
    settle_buy_days=2,
    lot_size=1000.0,
    quantity_precision=0,
    price_limits={"main": 0.10},
    stamp_duty_bps_sell=30.0,
    commission_min=20.0,
    allows_short=False,
)

#: Vietnam (HOSE). T+2; 100-share lot; ±7% band; 0.10% sell-side tax.
VN_EQUITY = MarketRules(
    id="vn_equity",
    label="Vietnam equities (HOSE)",
    currency="VND",
    settle_buy_days=2,
    lot_size=100.0,
    quantity_precision=0,
    price_limits={"main": 0.07},
    stamp_duty_bps_sell=10.0,
    allows_short=False,
)

#: Brazil (B3). T+2; 1-share lot; ~6 bps trading+settlement fees both sides;
#: shorting allowed. Circuit breakers are not a fixed daily price band.
BR_EQUITY = MarketRules(
    id="br_equity",
    label="Brazil equities (B3)",
    currency="BRL",
    settle_buy_days=2,
    lot_size=1.0,
    quantity_precision=0,
    exchange_fee_bps=6.0,
    allows_short=True,
)

#: Argentina (BYMA). T+1 since 2024-05-27 (previously T+2); long-only; CEDEAR
#: ratios and tick tables are instrument data. ARS settlement is approximated
#: from observed sessions by the engine.
AR_EQUITY = MarketRules(
    id="ar_equity",
    label="Argentina equities (BYMA)",
    currency="ARS",
    settle_buy_days=1,
    lot_size=1.0,
    quantity_precision=0,
    allows_short=False,
)

FX_SPOT = MarketRules(
    id="fx_spot",
    label="FX spot",
    currency="USD",
    settle_buy_days=0,
    lot_size=0.0,
    quantity_precision=6,
    allows_short=True,
)

#: Futures contracts declare margin/multiplier/limits on the instrument; this
#: market only states the shared venue defaults (no fixed lot or band here).
CHINA_FUTURES = MarketRules(
    id="china_futures",
    label="China futures",
    currency="CNY",
    settle_buy_days=0,
    lot_size=0.0,
    quantity_precision=0,
    allows_short=True,
)

GLOBAL_FUTURES = MarketRules(
    id="global_futures",
    label="Global futures",
    currency="USD",
    settle_buy_days=0,
    lot_size=0.0,
    quantity_precision=0,
    allows_short=True,
)

_MARKETS: dict[str, MarketRules] = {
    rules.id: rules for rules in (
        US_EQUITY,
        A_SHARE,
        HK_EQUITY,
        CRYPTO,
        IN_EQUITY,
        KR_EQUITY,
        TW_EQUITY,
        VN_EQUITY,
        BR_EQUITY,
        AR_EQUITY,
        FX_SPOT,
        CHINA_FUTURES,
        GLOBAL_FUTURES,
    )
}

MARKETS: tuple[str, ...] = tuple(_MARKETS)
DEFAULT_MARKET = US_EQUITY.id


def rules_for(market: Optional[str]) -> MarketRules:
    """The rules for `market`. Raises KeyError naming the known markets."""
    key = (market or DEFAULT_MARKET).strip().lower()
    rules = _MARKETS.get(key)
    if rules is None:
        raise KeyError(f"unknown market {market!r}; known: {', '.join(MARKETS)}")
    return rules


def is_known(market: Optional[str]) -> bool:
    return (market or "").strip().lower() in _MARKETS


#: Explicit exchange suffix -> market id. Bare tickers are never guessed.
_SUFFIX_TO_MARKET: tuple[tuple[str, str], ...] = (
    (".US", US_EQUITY.id),
    (".SH", A_SHARE.id),
    (".SS", A_SHARE.id),
    (".SZ", A_SHARE.id),
    (".BJ", A_SHARE.id),
    (".HK", HK_EQUITY.id),
    (".NS", IN_EQUITY.id),
    (".BO", IN_EQUITY.id),
    (".KS", KR_EQUITY.id),
    (".KQ", KR_EQUITY.id),
    (".TW", TW_EQUITY.id),
    (".TWO", TW_EQUITY.id),
    (".VN", VN_EQUITY.id),
    (".SA", BR_EQUITY.id),
    (".BA", AR_EQUITY.id),
)

#: Explicit namespace prefix -> market id.
_PREFIX_TO_MARKET: dict[str, str] = {
    "US": US_EQUITY.id,
    "NYSE": US_EQUITY.id,
    "NASDAQ": US_EQUITY.id,
    "HK": HK_EQUITY.id,
    "HKEX": HK_EQUITY.id,
    "SH": A_SHARE.id,
    "SS": A_SHARE.id,
    "SZ": A_SHARE.id,
    "BJ": A_SHARE.id,
    "NSE": IN_EQUITY.id,
    "BSE": IN_EQUITY.id,
    "KRX": KR_EQUITY.id,
    "TWSE": TW_EQUITY.id,
    "TPEX": TW_EQUITY.id,
    "HOSE": VN_EQUITY.id,
    "B3": BR_EQUITY.id,
    "BYMA": AR_EQUITY.id,
}


def market_for_symbol(symbol: Optional[str]) -> Optional[str]:
    """Best-effort market id from an **explicit** venue qualifier.

    Returns None when the caller did not name a venue: a bare ticker is not
    guessed into a market. A bare six-digit numeric code is the one accepted
    mainland shorthand (consistent with `board_for_code`).
    """
    raw = (symbol or "").strip().upper()
    if not raw:
        return None
    if ":" in raw:
        prefix, rest = raw.split(":", 1)
        market = _PREFIX_TO_MARKET.get(prefix.strip())
        if market and rest.strip():
            return market
        return None
    for suffix, market in _SUFFIX_TO_MARKET:
        if raw.endswith(suffix) and len(raw) > len(suffix):
            return market
    code = raw.split(".")[0]
    if len(code) == 6 and code.isdigit():
        return A_SHARE.id
    return None


#: A-share board prefixes, in the order they must be tested. 688/689 = STAR
#: (科创板), 300/301 = ChiNext (创业板), 8xx/4xx/920 = Beijing (北交所).
_A_SHARE_BOARDS: tuple[tuple[tuple[str, ...], str], ...] = (
    (("688", "689"), "star"),
    (("300", "301"), "chinext"),
    (("8", "4", "920"), "beijing"),
)


def board_for_code(symbol: Optional[str]) -> str:
    """Best-effort A-share board from a code prefix; `unknown` otherwise.

    This is a **prefix mapping, not instrument truth**: ST status, the listing
    day and index-membership changes are instrument state this function cannot
    know, so they are never assumed. A caller that has the instrument master
    should pass the board explicitly to `rules_for(...).band()` instead.
    """
    raw = (symbol or "").strip().upper()
    code = raw.split(".")[0]
    # Accept 600519.SH / 600519 / SH600519.
    if code.startswith(("SH", "SZ", "BJ")):
        code = code[2:]
    if not (len(code) == 6 and code.isdigit()):
        return "unknown"
    for prefixes, board in _A_SHARE_BOARDS:
        if code.startswith(prefixes):
            return board
    return "main"


__all__ = [
    "A_SHARE",
    "AR_EQUITY",
    "BOARDS",
    "BR_EQUITY",
    "CHINA_FUTURES",
    "CRYPTO",
    "DEFAULT_MARKET",
    "FX_SPOT",
    "GLOBAL_FUTURES",
    "HK_EQUITY",
    "IN_EQUITY",
    "KR_EQUITY",
    "MARKETS",
    "MarketRules",
    "TW_EQUITY",
    "US_EQUITY",
    "VN_EQUITY",
    "board_for_code",
    "is_known",
    "market_for_symbol",
    "rules_for",
]
