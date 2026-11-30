"""Orderflow engine (pure core).

Trade/depth aggregation for the Charts page: tick-safe units, footprints,
volume profiles, POC/naked POC. The browser twin lives in
``src/lib/chart/orderflow/``; both must produce identical numbers
(docs/charting-and-orderflow.md §4.3). No I/O, no network, no database here.
"""

from .footprint import (
    FootprintColumn,
    FootprintLevel,
    ImbalanceMark,
    Trade,
    build_footprint,
    footprint_imbalances,
)
from .profile import (
    DEFAULT_VALUE_AREA_PERCENT,
    PocLine,
    ProfileLevel,
    ProfileRange,
    ValueArea,
    VolumeProfile,
    track_naked_pocs,
    volume_profile,
)
from .units import (
    price_to_ticks,
    round_to_step_nearest,
    round_to_step_side,
    step_decimals,
    ticks_to_price,
)

__all__ = [
    "DEFAULT_VALUE_AREA_PERCENT",
    "FootprintColumn",
    "FootprintLevel",
    "ImbalanceMark",
    "PocLine",
    "ProfileLevel",
    "ProfileRange",
    "Trade",
    "ValueArea",
    "VolumeProfile",
    "build_footprint",
    "footprint_imbalances",
    "price_to_ticks",
    "round_to_step_nearest",
    "round_to_step_side",
    "step_decimals",
    "ticks_to_price",
    "track_naked_pocs",
    "volume_profile",
]
