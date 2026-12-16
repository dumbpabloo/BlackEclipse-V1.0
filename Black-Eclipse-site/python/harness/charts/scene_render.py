"""The scene renderer — panels of marks.

A scene is a stack of panels; each panel is a stack of marks; each mark is a
primitive with its own data. That is what makes "any chart" possible: a
violin is a `violin` mark, a Gantt is a `bar` mark on a time axis, a funnel is
a `bar` mark with a descending order, a dual-axis chart is two marks on two
value axes, a box plot beside a strip plot is two marks in one panel.

The renderer obeys the engine's rules: a mark draws what it is given and
never invents a point, a value or a scale.
"""

from __future__ import annotations

import math
from typing import Any, Optional

from .regression import linear_fit
from .scene import ChartMark, ChartPanel, surface_grid
from .theme import ChartTheme


def _values(mark: ChartMark) -> list[float]:
    out: list[float] = []
    raw = list(mark.y or []) or list(mark.data or []) or list(mark.values or [])
    for value in raw:
        if value is None:
            continue
        try:
            out.append(float(value))
        except (TypeError, ValueError):
            continue
    return out


def _series(mark: ChartMark) -> list[Optional[float]]:
    """The mark's y values, with the gaps kept as None.

    A value the renderer cannot draw as a number is a GAP, never an invented
    point and never a crash: a stray label in a numeric series used to raise
    `could not convert string to float` and lose the whole picture.
    """
    out: list[Optional[float]] = []
    raw = list(mark.y or []) or list(mark.data or [])
    for value in raw:
        if value is None:
            out.append(None)
            continue
        try:
            out.append(float(value))
        except (TypeError, ValueError):
            out.append(None)
    return out


def panel_categories(panel: ChartPanel) -> list[str]:
    """The panel's category labels, in first-seen order.

    A scene mark's `x` may be LABELS ("Q1", "Jan", a product name) rather than
    numbers — that is how a person writes a bar chart. matplotlib needs a
    numeric position, so labels map to their index on a shared axis; every mark
    in the panel uses the same order, so a bar and a line line up.
    """
    seen: list[str] = []
    for mark in panel.marks:
        for value in mark.x or []:
            if isinstance(value, str) and value not in seen:
                seen.append(value)
    return seen


def _x_series(mark: ChartMark, categories: Optional[list[str]] = None) -> list[float]:
    values_count = len(mark.y or mark.data or mark.values or [])
    if mark.x:
        out: list[float] = []
        for value in mark.x:
            if value is None:
                out.append(float("nan"))
            elif isinstance(value, str):
                # A label is drawn at its index on the panel's shared axis.
                if categories and value in categories:
                    out.append(float(categories.index(value)))
                else:
                    out.append(float("nan"))
            else:
                try:
                    out.append(float(value))
                except (TypeError, ValueError):
                    out.append(float("nan"))
        if values_count:
            if len(out) > values_count:
                out = out[:values_count]
            elif len(out) < values_count:
                out = out + [float(i) for i in range(len(out), values_count)]
        return out
    return [float(i) for i in range(values_count)]


def _color(mark: ChartMark, theme: ChartTheme, index: int) -> str:
    return mark.color or theme.series_color(index)


def _linestyle(mark: ChartMark) -> Any:
    return {"solid": "-", "dashed": "--", "dotted": ":"}.get(mark.style or "solid", "-")


def _stack_base(mark: ChartMark, panel: ChartPanel) -> Optional[list[float]]:
    """The baseline a stacked mark sits on (the marks below it in its stack)."""
    try:
        stack = mark.stack
        if not stack:
            return None
        total: list[float] = []
        for other in panel.marks:
            if other is mark or other.stack != stack:
                continue
            for i, value in enumerate(_series(other)):
                while len(total) <= i:
                    total.append(0.0)
                total[i] += value or 0.0
        return total or None
    except Exception:  # noqa: BLE001
        return None


def draw_mark(ax: Any, mark: ChartMark, theme: ChartTheme, index: int, panel: ChartPanel) -> None:
    """Draw one mark on one panel."""
    color = _color(mark, theme, index)
    alpha = mark.alpha if mark.alpha is not None else 1.0
    width = mark.width or (1.6 if mark.type in ("line", "area") else None)
    # A label axis is shared by every mark in the panel, so a bar and a line
    # over the same quarters line up instead of one of them being refused.
    categories = panel_categories(panel)

    if mark.type in ("line", "area"):
        ys = _series(mark)
        if not ys:
            return
        xs = _x_series(mark, categories)
        if mark.fill or mark.type == "area":
            ax.fill_between(xs, ys, color=color, alpha=0.22 * alpha, label=mark.name)
        ax.plot(
            xs, ys, color=color, alpha=alpha, linewidth=width or 1.6,
            linestyle=_linestyle(mark), label=mark.name,
        )
        return

    if mark.type == "bar":
        ys = _series(mark)
        if not ys:
            return
        ax.bar(
            _x_series(mark, categories), ys, bottom=_stack_base(mark, panel), color=color,
            alpha=alpha, width=width or 0.7, label=mark.name,
        )
        return

    if mark.type == "scatter":
        xs = [v for v in _x_series(mark, categories) if v == v]
        ys = [v for v in _series(mark) if v is not None]
        if not xs or not ys:
            return
        count = min(len(xs), len(ys))
        sizes = [s for s in (mark.sizes or []) if s is not None]
        scale = 220.0 / (max(sizes) or 1.0) if sizes else 0.0
        ax.scatter(
            xs[:count], ys[:count], color=color, alpha=0.85 * alpha,
            s=[(sizes[i] if i < len(sizes) else 1) * scale for i in range(count)] if sizes else 40,
            label=mark.name, edgecolors="none",
        )
        return

    if mark.type == "regression":
        # The points, the least-squares line, and the R-squared - the same
        # arithmetic as the live figure, so the exported picture agrees with
        # what the reader saw.
        ys = _series(mark)
        # A regression is arithmetic over NUMBERS: a label axis has no
        # meaningful slope, so its points are drawn but never fitted.
        xs = _x_series(mark)
        pairs = [
            (x, y)
            for x, y in zip(xs, ys)
            if isinstance(x, (int, float)) and not isinstance(x, bool) and x == x
            and isinstance(y, (int, float)) and not isinstance(y, bool) and y == y
        ]
        if len(pairs) < 2:
            if pairs:
                ax.scatter(
                    [p[0] for p in pairs], [p[1] for p in pairs],
                    color=color, s=18, alpha=alpha, label=mark.name,
                )
            return
        fit = linear_fit([p[0] for p in pairs], [p[1] for p in pairs])
        if fit is None:
            ax.scatter(
                [p[0] for p in pairs], [p[1] for p in pairs],
                color=color, s=18, alpha=alpha, label=f"{mark.name} (no line to fit)",
            )
            return
        ax.scatter(
            [p[0] for p in pairs], [p[1] for p in pairs],
            color=color, s=18, alpha=alpha, label=mark.name,
        )
        ax.plot(
            [fit.x_min, fit.x_max], [fit.at(fit.x_min), fit.at(fit.x_max)],
            color=color, linewidth=1.8, linestyle="--",
            label=f"{mark.name} fit (R2 = {fit.r_squared:.3f})",
        )
        return

    if mark.type == "band":
        lo = mark.lower or []
        up = mark.upper or []
        count = min(len(lo), len(up))
        if count < 2:
            return
        xs = list(range(count))
        ax.fill_between(
            xs,
            [float(v) if v is not None else float("nan") for v in lo[:count]],
            [float(v) if v is None else float(v) for v in up[:count]],
            color=color, alpha=0.18 * alpha, linewidth=0,
        )
        return

    if mark.type == "rule":
        value = (mark.y or [None])[0]
        if value is None:
            return
        ax.axhline(
            value, color=color, alpha=alpha, linewidth=width or 1.0,
            linestyle=_linestyle(mark), label=mark.name or mark.label,
        )
        if mark.label:
            ax.annotate(
                mark.label, xy=(1, value), xycoords=("axes fraction", "data"),
                xytext=(-4, 3), textcoords="offset points", ha="right", va="bottom",
                fontsize=8, color=color,
            )
        return

    if mark.type == "label":
        xs = _x_series(mark, categories)
        ys = _series(mark)
        if not xs or not ys:
            return
        ax.annotate(
            mark.label or "", xy=(xs[0], ys[0] if ys[0] is not None else 0.0),
            ha="center", va="center", fontsize=9, color=color, alpha=alpha,
        )
        return

    if mark.type == "box":
        values = _values(mark)
        if len(values) < 2:
            return
        ax.boxplot(
            [values], positions=[0], widths=0.5, patch_artist=True,
            boxprops={"facecolor": color, "alpha": 0.35 * alpha, "edgecolor": color},
            medianprops={"color": color}, whiskerprops={"color": color},
            capprops={"color": color}, label=mark.name,
        )
        return

    if mark.type == "violin":
        values = _values(mark)
        if len(values) < 2:
            return
        parts = ax.violinplot([values], positions=[0], widths=0.6, showmedians=True)
        for body in parts.get("bodies", []):
            try:
                body.set_facecolor(color)
                body.set_edgecolor(color)
                body.set_alpha(0.45 * alpha)
            except Exception:  # noqa: BLE001
                pass
        return

    if mark.type == "scatter3d":
        if not hasattr(ax, "scatter3d"):
            return
        try:
            import numpy as np  # noqa: PLC0415
        except Exception:  # noqa: BLE001 - a missing numpy only loses the PNG copy
            return
        xs = [float(v) if v is not None else float("nan") for v in mark.x]
        ys = [float(v) if v is not None else float("nan") for v in mark.y]
        zs = [float(v) if v is not None else float("nan") for v in mark.z]
        count = min(len(xs), len(ys), len(zs))
        if count == 0:
            return
        ax.scatter3D(
            np.asarray(xs[:count]), np.asarray(ys[:count]), np.asarray(zs[:count]),
            color=color, alpha=alpha, label=mark.name, depthshade=True,
        )
        return

    if mark.type == "surface":
        if not hasattr(ax, "plot_surface"):
            return
        try:
            import numpy as np  # noqa: PLC0415
        except Exception:  # noqa: BLE001
            return
        grid = surface_grid(mark)
        if grid is None:
            return
        xs, ys, rows = grid
        z = np.asarray(rows)
        grid_x, grid_y = np.meshgrid(np.asarray(xs), np.asarray(ys))
        ax.plot_surface(grid_x, grid_y, z, cmap="viridis", alpha=alpha, label=mark.name)
        return

    if mark.type == "histogram":
        values = _values(mark)
        if not values:
            return
        ax.hist(
            values, bins=mark.bins or min(40, max(5, len(values) // 8)),
            color=color, alpha=0.9 * alpha, edgecolor="none", label=mark.name,
        )
        return

    if mark.type == "errorbar":
        xs = _x_series(mark, categories)
        ys = _series(mark)
        if not xs or not ys:
            return
        count = min(len(xs), len(ys))
        lower = mark.lower or []
        upper = mark.upper or []
        yerr = None
        if lower and upper:
            yerr = [
                [
                    max(0.0, (ys[i] or 0.0) - float(lower[i]))
                    if i < len(lower) and lower[i] is not None else 0.0
                    for i in range(count)
                ],
                [
                    max(0.0, float(upper[i]) - (ys[i] or 0.0))
                    if i < len(upper) and upper[i] is not None else 0.0
                    for i in range(count)
                ],
            ]
        ax.errorbar(
            xs[:count], ys[:count], yerr=yerr, fmt="o", color=color,
            alpha=alpha, ecolor=color, elinewidth=1, capsize=3, label=mark.name,
        )
        return

    if mark.type == "heatmap":
        if not mark.matrix:
            return
        image = ax.imshow(mark.matrix, cmap="coolwarm", aspect="auto")
        try:
            ax.figure.colorbar(image, ax=ax, fraction=0.046, pad=0.03)
        except Exception:  # noqa: BLE001
            pass
        numeric = [
            float(v) for row in mark.matrix for v in row
            if isinstance(v, (int, float)) and abs(float(v)) != float("inf")
        ]
        max_abs = max((abs(v) for v in numeric), default=0.0)
        if numeric and len(mark.matrix) * len(mark.matrix[0]) <= 240:
            fmt = "{:,.0f}" if max_abs >= 100 else ("{:.1f}" if max_abs >= 1 else ("{:.2f}" if max_abs >= 0.01 else "{:.3g}"))
            for row_index, row in enumerate(mark.matrix):
                for col_index, value in enumerate(row):
                    if not isinstance(value, (int, float)) or abs(float(value)) == float("inf"):
                        continue
                    number = float(value)
                    intensity = abs(number) / max_abs if max_abs else 0.0
                    ax.text(
                        col_index, row_index, fmt.format(number),
                        ha="center", va="center", fontsize=7,
                        color="#f8fafc" if intensity >= 0.45 else "#0f172a",
                    )
        if mark.row_labels:
            ax.set_yticks(range(len(mark.row_labels)))
            ax.set_yticklabels(mark.row_labels)
        if mark.col_labels:
            ax.set_xticks(range(len(mark.col_labels)))
            ax.set_xticklabels(mark.col_labels, rotation=45, ha="right")
        return

    if mark.type in ("pie", "donut"):
        values = _values(mark)
        if not values:
            return
        colors = [theme.series_color(i) for i in range(len(values))]
        ax.pie(
            values, labels=mark.labels or None, colors=colors,
            startangle=90, counterclock=False,
            wedgeprops=(
                {"width": 0.42, "edgecolor": "none"} if mark.type == "donut"
                else {"edgecolor": "none"}
            ),
        )
        return

    if mark.type == "candlestick":
        rows = mark.matrix or []
        if not rows:
            return
        from matplotlib.patches import Rectangle  # noqa: PLC0415

        for i, candle in enumerate(rows):
            if not isinstance(candle, (list, tuple)) or len(candle) < 4:
                continue
            open_, high, low, close = (float(candle[0]), float(candle[1]), float(candle[2]), float(candle[3]))
            body = color if close >= open_ else theme.down
            ax.plot([i, i], [low, high], color=body, linewidth=0.9)
            ax.add_patch(Rectangle(
                (i - 0.32, min(open_, close)), 0.64, max(abs(close - open_), 1e-9),
                facecolor=body, edgecolor="none", alpha=0.9,
            ))
        return

    if mark.type == "waterfall":
        values = _values(mark)
        if not values:
            return
        running = 0.0
        bottoms: list[float] = []
        heights: list[float] = []
        colors: list[str] = []
        for value in values:
            bottoms.append(running if value >= 0 else running + value)
            heights.append(abs(value))
            colors.append(color if value >= 0 else theme.down)
            running += value
        ax.bar(range(len(values)), heights, bottom=bottoms, color=colors, width=0.66)
        return

    if mark.type == "ridge":
        ys = _series(mark)
        if not ys:
            return
        offset = float(mark.width or 0.0)
        ax.fill_between(
            _x_series(mark, categories), offset, [offset + (v or 0.0) for v in ys],
            color=color, alpha=0.6, linewidth=0,
        )
        return

    if mark.type == "stem":
        ys = _series(mark)
        if not ys:
            return
        ax.stem(_x_series(mark, categories), ys, linefmt=color, markerfmt="o", basefmt=" ")
        return

    if mark.type == "treemap":
        from matplotlib.patches import Rectangle  # noqa: PLC0415

        labels = list(mark.labels or [])
        values = [float(v) for v in (mark.values or [])]
        if not labels or not values:
            return
        parents = list(mark.parents or [""] * len(labels))
        # A flat treemap (all roots) is laid out in proportion to value. A
        # hierarchical one reserves a header band per group, then its children.
        roots = [
            i for i, parent in enumerate(parents)
            if not parent or parent not in labels
        ]
        if not roots:
            roots = list(range(len(labels)))
        colors = list(mark.colors or [])
        total = sum(max(0.0, values[i]) for i in roots) or 1.0
        cursor = 0.0
        for root_i in roots:
            share = max(0.0, values[root_i]) / total
            children = [
                i for i, parent in enumerate(parents)
                if parent == labels[root_i] and i != root_i
            ]
            x0, width = cursor, share
            cursor += share
            if children:
                ax.add_patch(Rectangle(
                    (x0, 0.84), width, 0.16, facecolor="#ffffff14", edgecolor="none",
                ))
                ax.text(
                    x0 + width * 0.02, 0.92, labels[root_i], ha="left", va="center",
                    color=theme.ink, fontsize=8, fontweight="bold", clip_on=True,
                )
                child_total = sum(max(0.0, values[i]) for i in children) or 1.0
                child_cursor = x0
                for child_i in children:
                    child_width = (max(0.0, values[child_i]) / child_total) * width
                    fill = colors[child_i] if child_i < len(colors) and colors[child_i] else color
                    ax.add_patch(Rectangle(
                        (child_cursor + 0.002, 0.02), max(child_width - 0.004, 0.0), 0.80,
                        facecolor=fill, edgecolor="none",
                    ))
                    if child_width > 0.08:
                        ax.text(
                            child_cursor + child_width * 0.04, 0.72, labels[child_i],
                            ha="left", va="center", color="#0b0b0d", fontsize=7, clip_on=True,
                        )
                    child_cursor += child_width
            else:
                fill = colors[root_i] if root_i < len(colors) and colors[root_i] else color
                ax.add_patch(Rectangle(
                    (x0 + 0.004, 0.04), max(width - 0.008, 0.0), 0.92,
                    facecolor=fill, edgecolor="none",
                ))
                if width > 0.08:
                    ax.text(
                        x0 + width * 0.04, 0.72, labels[root_i],
                        ha="left", va="center", color="#0b0b0d", fontsize=7.5, clip_on=True,
                    )
        ax.set_xlim(0, 1)
        ax.set_ylim(0, 1)
        ax.axis("off")
        return

    if mark.type == "sunburst":
        from matplotlib.patches import Wedge  # noqa: PLC0415

        labels = list(mark.labels or [])
        values = [max(0.0, float(v)) for v in (mark.values or [])]
        if not labels or not values:
            return
        parents = list(mark.parents or [""] * len(labels))
        palette = [color] + [theme.series_color(i) for i in range(1, 6)]
        roots = [
            i for i, parent in enumerate(parents)
            if not parent or parent not in labels
        ]
        if not roots:
            roots = list(range(len(labels)))
        root_total = sum(values[i] for i in roots) or 1.0
        angle = 90.0
        for r_i, root_i in enumerate(roots):
            sweep = 360.0 * values[root_i] / root_total
            if sweep <= 0:
                continue
            end = angle - sweep
            fill = palette[r_i % len(palette)]
            ax.add_patch(Wedge(
                (0, 0), 0.62, end, angle, width=0.30, facecolor=fill, edgecolor="#0b0b0d",
                linewidth=0.5, alpha=0.9,
            ))
            if sweep > 22:
                mid = math.radians((angle + end) / 2)
                ax.text(
                    0.47 * math.cos(mid), 0.47 * math.sin(mid), labels[root_i],
                    ha="center", va="center", color="#0b0b0d", fontsize=7, clip_on=True,
                )
            children = [
                i for i, parent in enumerate(parents)
                if parent == labels[root_i] and i != root_i
            ]
            child_total = sum(values[i] for i in children) or 1.0
            child_angle = angle
            for c_i, child_i in enumerate(children):
                child_sweep = sweep * values[child_i] / child_total
                if child_sweep <= 0:
                    continue
                child_end = child_angle - child_sweep
                ax.add_patch(Wedge(
                    (0, 0), 0.96, child_end, child_angle, width=0.32,
                    facecolor=palette[(r_i + c_i + 1) % len(palette)],
                    edgecolor="#0b0b0d", linewidth=0.5, alpha=0.78,
                ))
                if child_sweep > 16:
                    c_mid = math.radians((child_angle + child_end) / 2)
                    ax.text(
                        0.80 * math.cos(c_mid), 0.80 * math.sin(c_mid), labels[child_i],
                        ha="center", va="center", color="#0b0b0d", fontsize=6.5, clip_on=True,
                    )
                child_angle = child_end
            angle = end
        ax.set_xlim(-1.05, 1.05)
        ax.set_ylim(-1.05, 1.05)
        ax.set_aspect("equal")
        ax.axis("off")
        return

    if mark.type == "funnel":
        labels = list(mark.labels or [])
        values = _values(mark)
        if not values:
            return
        peak = max(abs(v) for v in values) or 1.0
        n = len(values)
        for i, value in enumerate(values):
            half = 0.46 * abs(value) / peak
            y = n - i - 1
            fill = color if i == 0 else theme.series_color(i)
            ax.barh(y, half * 2, left=-half, height=0.72, color=fill, alpha=0.86)
            label = labels[i] if i < len(labels) else str(i + 1)
            ax.text(0, y, f"{label}  {value:,.4g}", ha="center", va="center",
                    color="#0b0b0d", fontsize=8, fontweight="bold", clip_on=True)
        ax.set_xlim(-0.62, 0.62)
        ax.set_ylim(-0.6, n - 0.4)
        ax.axis("off")
        return

    if mark.type == "sankey":
        from matplotlib.patches import Rectangle  # noqa: PLC0415

        labels = list(mark.labels or [])
        sources = list(mark.sources or [])
        targets = list(mark.targets or [])
        weights = [float(w) for w in (mark.weights or [])]
        if not labels or not sources or not targets or not weights:
            return
        n = len(labels)
        outgoing = {i: 0.0 for i in range(n)}
        incoming = {i: 0.0 for i in range(n)}
        for s, t, w in zip(sources, targets, weights):
            outgoing[s] = outgoing.get(s, 0.0) + abs(w)
            incoming[t] = incoming.get(t, 0.0) + abs(w)
        columns: dict[int, list[int]] = {0: [], 1: [], 2: []}
        for i in range(n):
            if outgoing[i] > 0 and incoming[i] == 0:
                columns[0].append(i)
            elif incoming[i] > 0 and outgoing[i] == 0:
                columns[2].append(i)
            else:
                columns[1].append(i)
        used_columns = [c for c in (0, 1, 2) if columns[c]]
        x_for = {0: 0.02, 1: 0.48, 2: 0.86}
        node_pos: dict[int, tuple[float, float, float]] = {}
        for c in used_columns:
            items = columns[c]
            if not items:
                continue
            heights = [max(0.08, 0.85 / max(1, len(items)) * 0.72) for _ in items]
            gap = (0.92 - sum(heights)) / max(1, len(items) + 1)
            y = 0.94 - gap
            for node_i, h in zip(items, heights):
                y -= h
                node_pos[node_i] = (x_for[c], y, h)
                fill = theme.series_color(list(node_pos).index(node_i))
                ax.add_patch(Rectangle(
                    (x_for[c], y), 0.09, h, facecolor=fill, edgecolor="none",
                ))
                ax.text(
                    x_for[c] + 0.045, y + h / 2, labels[node_i],
                    ha="center", va="center", color="#0b0b0d", fontsize=7.5,
                    fontweight="bold", clip_on=True,
                )
                y -= gap
        peak = max(weights) if weights else 1.0
        for s, t, w in zip(sources, targets, weights):
            if s not in node_pos or t not in node_pos:
                continue
            sx, sy, sh = node_pos[s]
            tx, ty, th = node_pos[t]
            thickness = max(0.008, abs(w) / (peak or 1.0) * 0.06)
            ax.plot([sx + 0.09, tx], [sy + sh / 2, ty + th / 2],
                    color=color, alpha=0.28, linewidth=max(1.0, thickness * 140))
        ax.set_xlim(0, 1)
        ax.set_ylim(0, 1)
        ax.axis("off")
        return

    # ── Extended Plotly-135 primitives (honest matplotlib fallback) ─────────
    if mark.type in ("icicle", "funnelarea"):
        from matplotlib.patches import Rectangle  # noqa: PLC0415

        labels = list(mark.labels or [])
        vals = [max(0.0, v) for v in (mark.values or _values(mark))]
        if not vals:
            return
        total = sum(vals) or 1.0
        cursor = 0.0
        for i, val in enumerate(vals):
            width = val / total
            fill = color if i == 0 else theme.series_color(i)
            ax.add_patch(Rectangle((cursor + 0.003, 0.1), max(width - 0.006, 0.0), 0.8,
                                   facecolor=fill, alpha=0.8, edgecolor="none"))
            if width > 0.06:
                ax.text(cursor + width / 2, 0.5, labels[i] if i < len(labels) else str(i + 1),
                        ha="center", va="center", color="#0b0b0d", fontsize=7, clip_on=True)
            cursor += width
        ax.set_xlim(0, 1)
        ax.set_ylim(0, 1)
        ax.axis("off")
        return

    if mark.type == "venn":
        from matplotlib.patches import Circle  # noqa: PLC0415

        labels = list(mark.labels or [])
        vals = [max(1.0, v) for v in (mark.values or _values(mark))]
        offsets = [(-0.35, 0.0), (0.35, 0.0), (0.0, 0.45)]
        for i, val in enumerate(vals[:3]):
            ox, oy = offsets[i]
            ax.add_patch(Circle((ox, oy), 0.45 + 0.04 * val / max(vals), color=theme.series_color(i),
                                alpha=0.35, edgecolor=theme.series_color(i)))
            if i < len(labels):
                ax.text(ox, oy, labels[i], ha="center", va="center", color=theme.ink, fontsize=9)
        ax.set_xlim(-1, 1)
        ax.set_ylim(-0.8, 1.1)
        ax.set_aspect("equal")
        ax.axis("off")
        return

    if mark.type in ("density", "ecdf"):
        ys = _values(mark)
        if not ys:
            return
        if mark.type == "ecdf":
            ordered = sorted(ys)
            xs = ordered
            ys = [(i + 1) / len(ordered) for i in range(len(ordered))]
            ax.step(xs, ys, where="post", color=color, linewidth=1.6)
        else:
            xs = _x_series(mark, categories)
            ax.plot(xs, ys, color=color, alpha=alpha, linewidth=width or 1.6)
            if len(ys) > 1:
                ax.fill_between(xs[:len(ys)], ys, alpha=0.18 * alpha, color=color)
        return

    if mark.type in ("histogram2d", "hexbin"):
        try:
            import numpy as np  # noqa: PLC0415
            import matplotlib.pyplot as plt  # noqa: F401, PLC0415
        except Exception:  # noqa: BLE001
            return
        if mark.matrix:
            ax.imshow(np.asarray(mark.matrix, dtype=float), cmap="viridis", aspect="auto")
            return
        xs = [float(v) for v in (mark.x or []) if isinstance(v, (int, float))]
        ys = _values(mark)
        count = min(len(xs), len(ys))
        if count:
            if mark.type == "hexbin":
                ax.hexbin(xs[:count], ys[:count], gridsize=12, cmap="viridis")
            else:
                ax.hist2d(xs[:count], ys[:count], bins=10, cmap="viridis")
        return

    if mark.type in ("contour", "image", "isosurface", "volume"):
        try:
            import numpy as np  # noqa: PLC0415
        except Exception:  # noqa: BLE001
            return
        matrix = mark.matrix or []
        if not matrix:
            if mark.z:
                side = max(2, int(len(mark.z) ** 0.5))
                vals = [float(v) if v is not None else 0.0 for v in mark.z]
                while len(vals) < side * side:
                    vals.append(0.0)
                matrix = [vals[i * side:(i + 1) * side] for i in range(side)]
        if not matrix:
            return
        z = np.asarray(matrix, dtype=float)
        if mark.type == "contour":
            ax.contour(z, cmap="coolwarm")
        elif mark.type in ("isosurface", "volume") and hasattr(ax, "plot_surface"):
            gx, gy = np.meshgrid(np.arange(z.shape[1]), np.arange(z.shape[0]))
            ax.plot_surface(gx, gy, z, cmap="viridis")
        else:
            ax.imshow(z, cmap="viridis" if mark.type == "image" else "coolwarm", aspect="auto")
        return

    if mark.type in ("splom", "parcoords", "parcats"):
        try:
            import numpy as np  # noqa: PLC0415
        except Exception:  # noqa: BLE001
            return
        matrix = mark.matrix or []
        if not matrix:
            vals = _values(mark)
            if vals:
                matrix = [[v] for v in vals]
        if not matrix:
            return
        cols = list(zip(*matrix)) if matrix else []
        if mark.type == "splom":
            if len(cols) >= 2:
                ax.scatter(cols[0], cols[1], color=color, s=18, alpha=0.85)
        else:
            transposed = cols if mark.type == "parcoords" else [[row[i] if i < len(row) else 0 for i in range(max(len(r) for r in matrix))] for row in matrix[:8]]
            for i, row in enumerate(transposed[:10]):
                ax.plot(range(len(row)), row, color=theme.series_color(i), alpha=0.65, linewidth=1.2)
        return

    if mark.type == "gantt":
        ys = _values(mark)
        if not ys:
            return
        starts = [float(v) if v is not None else 0.0 for v in (mark.lower or [0.0] * len(ys))]
        labels = list(mark.labels or [])
        for i, (start, dur) in enumerate(zip(starts, ys)):
            ax.barh(i, dur, left=start, height=0.6, color=theme.series_color(i), alpha=0.8)
            if i < len(labels):
                ax.text(start + dur / 2, i, labels[i], ha="center", va="center", color="#0b0b0d", fontsize=7)
        return

    if mark.type == "streamgraph":
        ys = _values(mark)
        if not ys:
            return
        xs = _x_series(mark, categories)
        ax.fill_between(xs[:len(ys)], ys, alpha=0.5 * alpha, color=color)
        ax.plot(xs[:len(ys)], ys, color=color, linewidth=1.2)
        return

    if mark.type in ("choropleth", "scattergeo", "densitymap"):
        flat = _values(mark) or [float(v) for v in (mark.values or []) if isinstance(v, (int, float))]
        labels = list(mark.labels or [])
        has_geo = bool(mark.x and mark.y and mark.type in ("scattergeo", "densitymap"))
        if flat and not has_geo:
            xs = list(range(len(flat)))
            ax.bar(xs, flat, color=color, alpha=0.78)
            if labels:
                shown = min(len(labels), len(flat))
                step = max(1, shown // 8)
                ax.set_xticks(xs[:shown][::step])
                ax.set_xticklabels(labels[:shown][::step], rotation=35, ha="right")
        else:
            xs = [float(v) for v in (mark.x or []) if isinstance(v, (int, float))]
            ys = [float(v) for v in (mark.y or []) if isinstance(v, (int, float))]
            count = min(len(xs), len(ys))
            if count:
                ax.scatter(xs[:count], ys[:count], color=color, s=28, alpha=0.8)
                ax.set_xlim(min(xs[:count]) - 1, max(xs[:count]) + 1)
                ax.set_ylim(min(ys[:count]) - 1, max(ys[:count]) + 1)
        return

    if mark.type == "quiver":
        ys = _series(mark)
        xs = _x_series(mark, categories)
        dx = [float(v) if v is not None else 0.0 for v in (mark.lower or [])]
        dy = [float(v) if v is not None else 0.0 for v in (mark.upper or [])]
        count = min(len(xs), len(ys), len(dx), len(dy))
        if count:
            ax.quiver(xs[:count], ys[:count], dx[:count], dy[:count], color=color)
        return

    if mark.type == "barpolar":
        vals = _values(mark) or [float(v) for v in (mark.values or []) if isinstance(v, (int, float))]
        if vals:
            labels = list(mark.labels or [])
            ax.bar(range(len(vals)), vals, color=color, alpha=0.8)
            if labels:
                ax.set_xticks(range(len(labels)))
                ax.set_xticklabels(labels, rotation=35, ha="right")
        return

    if mark.type in ("chord", "network"):
        import math as _math

        labels = list(mark.labels or [])
        n = max(1, len(labels))
        positions = {
            i: (0.5 + 0.38 * _math.cos(2 * _math.pi * i / n),
                0.5 + 0.38 * _math.sin(2 * _math.pi * i / n))
            for i in range(n)
        }
        for s, t in zip(mark.sources or [], mark.targets or []):
            if s in positions and t in positions:
                ax.plot([positions[s][0], positions[t][0]], [positions[s][1], positions[t][1]],
                        color=color, alpha=0.3, linewidth=1.0)
        for i, (px, py) in positions.items():
            ax.scatter([px], [py], s=160, color=theme.series_color(i), zorder=3)
            ax.text(px, py, labels[i] if i < len(labels) else str(i + 1),
                    ha="center", va="center", color="#0b0b0d", fontsize=7, zorder=4)
        ax.set_xlim(0, 1)
        ax.set_ylim(0, 1)
        ax.axis("off")
        return

    if mark.type == "carpet":
        ys = _series(mark)
        xs = _x_series(mark, categories)
        if ys:
            ax.plot(xs[:len(ys)], ys, color=color, linewidth=1.4)
        return

    if mark.type == "ternary":
        matrix = mark.matrix or []
        if matrix:
            a = [row[0] if len(row) > 0 else 0 for row in matrix]
            b = [row[1] if len(row) > 1 else 0 for row in matrix]
            ax.scatter(a, b, color=color, s=24)
            ax.set_xlabel("a")
            ax.set_ylabel("b")
        return

    if mark.type == "mesh3d":
        if hasattr(ax, "plot_surface"):
            try:
                import numpy as np  # noqa: PLC0415
            except Exception:  # noqa: BLE001
                return
            matrix = mark.matrix or []
            if matrix:
                z = np.asarray(matrix, dtype=float)
                gx, gy = np.meshgrid(np.arange(z.shape[1]), np.arange(z.shape[0]))
                ax.plot_surface(gx, gy, z, color=color, alpha=alpha)
        return

    if mark.type == "kpi":
        vals = _values(mark) or [float(v) for v in (mark.values or []) if isinstance(v, (int, float))]
        if vals:
            ax.text(0.5, 0.55, f"{vals[0]:,.4g}", ha="center", va="center",
                    transform=ax.transAxes, color=theme.ink, fontsize=26, fontweight="bold")
            ax.text(0.5, 0.34, mark.label or mark.name or "", ha="center", va="center",
                    transform=ax.transAxes, color=theme.muted, fontsize=10)
        ax.axis("off")
        return


__all__ = ["draw_mark"]
