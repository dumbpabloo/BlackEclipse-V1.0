"""Orderflow engine (pure core + helpers).

Trade/depth aggregation for the Charts page: tick-safe units, footprints,
volume profiles, POC/naked POC, TPO, tape/ladder, depth heatmap grids and
capability descriptors. The browser twin lives in
``src/lib/chart/orderflow/`` and ``src/lib/orderflow/``; both must produce
identical numbers (docs/charting-and-orderflow.md §4.3). No I/O, no network,
no database here.
"""

from .aggregate import derive_price_step, filter_trades, nice_step
from .depth import build_depth_grid, normalize_levels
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
from .runtime import capability_report, refusal
from .tape import big_prints, build_ladder, build_tape, summarize_flow, value_area
from .tpo import build_tpo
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
    "big_prints",
    "build_depth_grid",
    "build_footprint",
    "build_ladder",
    "build_tape",
    "build_tpo",
    "capability_report",
    "derive_price_step",
    "filter_trades",
    "footprint_imbalances",
    "nice_step",
    "normalize_levels",
    "price_to_ticks",
    "refusal",
    "round_to_step_nearest",
    "round_to_step_side",
    "step_decimals",
    "summarize_flow",
    "ticks_to_price",
    "track_naked_pocs",
    "value_area",
    "volume_profile",
]
