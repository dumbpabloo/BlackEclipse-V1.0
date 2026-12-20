"""5 built-in flagship Python Quantitative Chart Models.

All 5 run cleanly inside the isolated sandbox with only numpy & pandas
required, emitting rich multi-layer bundles (overlay bands/regimes/markers,
auxiliary sub-panes, and KPI/table Monitors).
"""

from __future__ import annotations

from typing import Any

MODEL_EXAMPLES: list[dict[str, Any]] = [
    {
        "slug": "kalman-trend-bands",
        "name": "Kalman Trend & 2σ Bands",
        "description": "Adaptive 1D Kalman filter trend with dynamic ±σ uncertainty bands and innovation z-score pane.",
        "category": "quant-model",
        "scope": "builtin",
        "version": "1.0.0",
        "status": "active",
        "manifest": {
            "id": "kalman-trend-bands",
            "name": "Kalman Trend & 2σ Bands",
            "version": "1.0.0",
            "kind": "model",
            "description": "Adaptive state-space Kalman filter trend with shaded uncertainty bands and innovation z-score.",
            "params": {
                "processVar": {"type": "float", "default": 0.005, "min": 0.0001, "max": 0.2, "label": "Process variance (Q)"},
                "obsVar": {"type": "float", "default": 0.25, "min": 0.01, "max": 5.0, "label": "Obs variance (R)"},
                "bandSigma": {"type": "float", "default": 2.0, "min": 0.5, "max": 4.0, "label": "Band width (σ)"},
            },
            "dataNeeds": ["bars"],
            "capabilities": [],
            "render": {"mode": "python", "paneHeight": 0.2},
            "limits": {"timeoutMs": 10000, "maxPoints": 5000, "maxCells": 20000},
        },
        "source": {
            "source": """import numpy as np

def run(ctx):
    df = ctx.bars_df()
    n = len(df)
    if n < 10:
        ctx.overlay.unavailable("Need at least 10 bars for Kalman filter.")
        return

    close = df["close"].to_numpy(dtype=float)
    q = float(ctx.params.get("processVar", 0.005))
    r = float(ctx.params.get("obsVar", 0.25))
    k_sigma = float(ctx.params.get("bandSigma", 2.0))

    # Scale variances to return magnitude so defaults work on both BTC and penny stocks
    rets = np.diff(close, prepend=close[0])
    scale = float(np.nanstd(rets))
    if not np.isfinite(scale) or scale <= 0:
        scale = float(np.nanmean(close)) * 0.01 or 1.0
    Q = q * (scale ** 2)
    R = r * (scale ** 2)

    x_est = np.full(n, np.nan)
    std_est = np.full(n, np.nan)
    z_innov = np.full(n, np.nan)

    x = close[0]
    P = scale ** 2
    for i in range(n):
        if not np.isfinite(close[i]):
            continue
        P_pred = P + Q
        innov = close[i] - x
        S = P_pred + R
        K = P_pred / S if S > 0 else 0.0
        x = x + K * innov
        P = (1.0 - K) * P_pred
        s = np.sqrt(max(S, 1e-12))
        x_est[i] = x
        std_est[i] = s
        z_innov[i] = innov / s

    upper = x_est + k_sigma * std_est
    lower = x_est - k_sigma * std_est
    slope = np.diff(x_est, prepend=x_est[0])
    regimes = np.where(slope >= 0, "bull", "bear")

    ctx.overlay.band("Kalman Band", upper, lower, fill="rgba(96,165,250,0.14)", upper_color="#60a5fa", lower_color="#60a5fa")
    ctx.overlay.line("Kalman Mean", x_est, color="#93c5fd", width=1.8)
    ctx.overlay.regime("Trend", regimes, palette={"bull": "#22c55e", "bear": "#ef4444"}, labels={"bull": "Up", "bear": "Down"}, opacity=0.06)

    pane = ctx.pane("Kalman Innovation Z", height=0.20)
    pane.histogram("Z-Score", z_innov, up_color="#22c55e", down_color="#ef4444")
    pane.rule(2.0, color="#ef4444", label="+2σ", dashed=True)
    pane.rule(0.0, color="#64748b", dashed=False)
    pane.rule(-2.0, color="#22c55e", label="-2σ", dashed=True)

    last_x = float(x_est[-1])
    last_z = float(z_innov[-1])
    spread_pct = float((upper[-1] - lower[-1]) / max(abs(last_x), 1e-9) * 100.0)
    ctx.monitor.kpis({
        "Kalman Mean": round(last_x, 4),
        "Innov Z": round(last_z, 2),
        "Band Width": f"{spread_pct:.2f}%",
        "State": "Bullish" if slope[-1] >= 0 else "Bearish",
    })
"""
        },
    },
    {
        "slug": "hmm-regime-detector",
        "name": "Market Regime Detector (3-State)",
        "description": "Classifies Bull/Trend, Chop, and High-Vol/Bear regimes using rolling return/volatility clustering with regime shading and summary table.",
        "category": "quant-model",
        "scope": "builtin",
        "version": "1.0.0",
        "status": "active",
        "manifest": {
            "id": "hmm-regime-detector",
            "name": "Market Regime Detector (3-State)",
            "version": "1.0.0",
            "kind": "model",
            "description": "3-state market regime detector (Bull, Chop, Stress) with full-height background shading and regime statistics.",
            "params": {
                "lookback": {"type": "int", "default": 20, "min": 5, "max": 100, "label": "Vol/Mom lookback"},
                "stressZ": {"type": "float", "default": 0.9, "min": 0.2, "max": 3.0, "label": "Stress vol z-threshold"},
            },
            "dataNeeds": ["bars"],
            "capabilities": [],
            "render": {"mode": "python", "paneHeight": 0.22},
            "limits": {"timeoutMs": 10000, "maxPoints": 5000, "maxCells": 20000},
        },
        "source": {
            "source": """import numpy as np
import pandas as pd

def run(ctx):
    df = ctx.bars_df()
    n = len(df)
    lb = int(ctx.params.get("lookback", 20))
    stress_z = float(ctx.params.get("stressZ", 0.9))
    if n < lb + 10:
        ctx.overlay.unavailable(f"Need at least {lb + 10} bars for regime detection.")
        return

    close = df["close"]
    ret = close.pct_change().fillna(0.0)
    roll_mu = ret.rolling(lb, min_periods=max(3, lb // 2)).mean()
    roll_vol = ret.rolling(lb, min_periods=max(3, lb // 2)).std().fillna(0.0)

    vol_mu = roll_vol.expanding(min_periods=lb).mean().fillna(roll_vol.mean())
    vol_sd = roll_vol.expanding(min_periods=lb).std().replace(0, np.nan).fillna(roll_vol.std() or 1e-6)
    vol_z = ((roll_vol - vol_mu) / vol_sd).fillna(0.0)

    # 0 = Bull/Trend, 1 = Chop/Neutral, 2 = High-Vol/Stress
    states = np.ones(n, dtype=int)
    states[(vol_z.to_numpy() >= stress_z) | (roll_mu.to_numpy() < -0.5 * roll_vol.to_numpy() / np.sqrt(max(lb, 1)))] = 2
    states[(states != 2) & (roll_mu.to_numpy() > 0)] = 0

    # Smooth single-bar flips for cleaner regimes
    for i in range(1, n - 1):
        if states[i - 1] == states[i + 1] and states[i] != states[i - 1]:
            states[i] = states[i - 1]

    palette = {"0": "#22c55e", "1": "#eab308", "2": "#ef4444"}
    labels = {"0": "Bull/Trend", "1": "Chop", "2": "Stress/Bear"}

    ctx.overlay.regime("Regime", states, palette=palette, labels=labels, opacity=0.11)
    ctx.overlay.line("EMA Trend", close.ewm(span=lb).mean(), color="#93c5fd", width=1.4)

    pane = ctx.pane("Regime Vol Z-Score", height=0.20)
    pane.line("Vol Z", vol_z, color="#f59e0b", width=1.6)
    pane.rule(stress_z, color="#ef4444", label="Stress", dashed=True)
    pane.rule(0.0, color="#64748b", dashed=False)

    rows = []
    for code in (0, 1, 2):
        mask = states == code
        cnt = int(mask.sum())
        pct = cnt / n * 100.0
        mean_r = float(ret.to_numpy()[mask].mean() * 100.0) if cnt else 0.0
        vol_r = float(ret.to_numpy()[mask].std() * 100.0) if cnt > 1 else 0.0
        rows.append([labels[str(code)], f"{cnt} ({pct:.0f}%)", f"{mean_r:+.3f}%", f"{vol_r:.3f}%"])

    cur = labels[str(int(states[-1]))]
    ctx.monitor.kpis({
        "Current Regime": cur,
        "Vol Z-Score": round(float(vol_z.iloc[-1]), 2),
        "Bars Analyzed": n,
    })
    ctx.monitor.table("Regime Summary", ["Regime", "Bars", "Avg Ret/Bar", "Vol/Bar"], rows)
"""
        },
    },
    {
        "slug": "garch-vol-envelope",
        "name": "GARCH(1,1) Vol Envelope",
        "description": "Conditional volatility forecast (EWMA/GARCH-style recursion) plotted as dynamic price envelopes with realized vs conditional volatility pane.",
        "category": "quant-model",
        "scope": "builtin",
        "version": "1.0.0",
        "status": "active",
        "manifest": {
            "id": "garch-vol-envelope",
            "name": "GARCH(1,1) Vol Envelope",
            "version": "1.0.0",
            "kind": "model",
            "description": "Conditional volatility envelope on price and realized vs conditional vol sub-pane.",
            "params": {
                "alpha": {"type": "float", "default": 0.09, "min": 0.01, "max": 0.35, "label": "Shock weight (α)"},
                "beta": {"type": "float", "default": 0.88, "min": 0.5, "max": 0.98, "label": "Persistence (β)"},
                "sigmaMult": {"type": "float", "default": 2.0, "min": 0.5, "max": 4.0, "label": "Envelope σ"},
            },
            "dataNeeds": ["bars"],
            "capabilities": [],
            "render": {"mode": "python", "paneHeight": 0.22},
            "limits": {"timeoutMs": 10000, "maxPoints": 5000, "maxCells": 20000},
        },
        "source": {
            "source": """import numpy as np

def run(ctx):
    df = ctx.bars_df()
    n = len(df)
    if n < 20:
        ctx.overlay.unavailable("Need at least 20 bars for conditional volatility.")
        return

    close = df["close"].to_numpy(dtype=float)
    alpha = float(ctx.params.get("alpha", 0.09))
    beta = float(ctx.params.get("beta", 0.88))
    mult = float(ctx.params.get("sigmaMult", 2.0))
    if alpha + beta >= 0.999:
        scale_ab = 0.995 / (alpha + beta)
        alpha *= scale_ab
        beta *= scale_ab
        ctx.warn("α + β clamped below 1.0 for stationarity.")

    rets = np.zeros(n, dtype=float)
    valid = (close[:-1] > 0) & np.isfinite(close[:-1]) & np.isfinite(close[1:])
    rets[1:] = np.where(valid, np.log(close[1:] / close[:-1]), 0.0)
    mu = float(np.mean(rets))
    eps = rets - mu

    var_lr = max(float(np.var(eps)), 1e-10)
    omega = (1.0 - alpha - beta) * var_lr

    cond_var = np.full(n, var_lr, dtype=float)
    for i in range(1, n):
        cond_var[i] = max(omega + alpha * (eps[i - 1] ** 2) + beta * cond_var[i - 1], 1e-12)
    cond_vol = np.sqrt(cond_var)

    # Realized 20-bar rolling vol
    realized = df["close"].pct_change().rolling(20, min_periods=5).std().fillna(cond_vol[0]).to_numpy()

    anchor = df["close"].ewm(span=14).mean().to_numpy()
    upper = anchor * (1.0 + mult * cond_vol)
    lower = anchor * (1.0 - mult * cond_vol)

    ctx.overlay.band("GARCH Envelope", upper, lower, fill="rgba(168,85,247,0.12)", upper_color="#c084fc", lower_color="#c084fc")
    ctx.overlay.line("Vol Anchor", anchor, color="#e879f9", width=1.4)

    ann_factor = np.sqrt(252.0 if ctx.timeframe == "1D" else 365.0)
    pane = ctx.pane("Conditional vs Realized Vol (%)", height=0.22)
    pane.line("GARCH Vol", cond_vol * ann_factor * 100.0, color="#c084fc", width=1.8)
    pane.line("Realized 20", realized * ann_factor * 100.0, color="#64748b", width=1.2, dashed=True)

    vol_pct = float(np.mean(cond_vol <= cond_vol[-1]) * 100.0)
    ctx.monitor.kpis({
        "Cond Vol (Ann)": f"{cond_vol[-1] * ann_factor * 100.0:.1f}%",
        "Vol Percentile": f"{vol_pct:.0f}th",
        "Persistence": f"{alpha + beta:.3f}",
        "α / β": f"{alpha:.2f} / {beta:.2f}",
    })
    ctx.monitor.gauge("Vol Percentile", vol_pct, 0, 100, "%")
"""
        },
    },
    {
        "slug": "zscore-mean-reversion",
        "name": "Z-Score Mean Reversion + Backtest",
        "description": "Rolling z-score mean-reversion strategy with entry/exit arrow markers, z-score threshold pane, equity curve pane, and full cost-aware KPIs.",
        "category": "quant-model",
        "scope": "builtin",
        "version": "1.0.0",
        "status": "active",
        "manifest": {
            "id": "zscore-mean-reversion",
            "name": "Z-Score Mean Reversion + Backtest",
            "version": "1.0.0",
            "kind": "model",
            "description": "Mean-reversion z-score strategy with next-bar execution, fees, trade markers, equity curve, and Sharpe/DD monitor.",
            "params": {
                "window": {"type": "int", "default": 20, "min": 5, "max": 200, "label": "Lookback window"},
                "entryZ": {"type": "float", "default": 1.8, "min": 0.5, "max": 4.0, "label": "Entry |Z|"},
                "exitZ": {"type": "float", "default": 0.25, "min": 0.0, "max": 2.0, "label": "Exit |Z|"},
                "feeBps": {"type": "float", "default": 5.0, "min": 0.0, "max": 50.0, "label": "Fee (bps)"},
            },
            "dataNeeds": ["bars"],
            "capabilities": [],
            "render": {"mode": "python", "paneHeight": 0.22},
            "limits": {"timeoutMs": 10000, "maxPoints": 5000, "maxCells": 20000},
        },
        "source": {
            "source": """import numpy as np

def run(ctx):
    df = ctx.bars_df()
    n = len(df)
    win = int(ctx.params.get("window", 20))
    entry_z = float(ctx.params.get("entryZ", 1.8))
    exit_z = float(ctx.params.get("exitZ", 0.25))
    fee_bps = float(ctx.params.get("feeBps", 5.0))
    if n < win + 5:
        ctx.overlay.unavailable(f"Need at least {win + 5} bars for Z-score strategy.")
        return

    close = df["close"]
    mu = close.rolling(win, min_periods=max(3, win // 2)).mean()
    sd = close.rolling(win, min_periods=max(3, win // 2)).std().replace(0, np.nan)
    z = ((close - mu) / sd).fillna(0.0).to_numpy()

    signals = np.zeros(n, dtype=float)
    pos = 0.0
    for i in range(win, n):
        if pos == 0.0:
            if z[i] <= -entry_z:
                pos = 1.0
            elif z[i] >= entry_z:
                pos = -1.0
        elif pos > 0 and z[i] >= -exit_z:
            pos = 0.0
        elif pos < 0 and z[i] <= exit_z:
            pos = 0.0
        signals[i] = pos

    bt = ctx.backtest(signals, fee_bps=fee_bps, slippage_bps=2.0)

    upper = (mu + entry_z * sd).to_numpy()
    lower = (mu - entry_z * sd).to_numpy()
    ctx.overlay.band("Z Band", upper, lower, fill="rgba(245,158,11,0.10)", upper_color="#f59e0b", lower_color="#f59e0b")
    ctx.overlay.line("Rolling Mean", mu, color="#fbbf24", width=1.4, dashed=True)
    ctx.overlay.markers("Signals", bt["markers"])

    zp = ctx.pane("Z-Score", height=0.18)
    zp.line("Z-Score", z, color="#f59e0b", width=1.6)
    zp.rule(entry_z, color="#ef4444", label=f"+{entry_z:.1f}", dashed=True)
    zp.rule(0.0, color="#64748b", dashed=False)
    zp.rule(-entry_z, color="#22c55e", label=f"-{entry_z:.1f}", dashed=True)

    ep = ctx.pane("Equity Curve ($10k)", height=0.20)
    ep.line("Equity", bt["equity"], color="#22c55e", width=1.8)
    ep.rule(10000.0, color="#64748b", label="Start", dashed=True)

    ctx.monitor.kpis(bt["metrics"])
    ctx.monitor.text("Simulated backtest (next-bar fill, includes fee + 2 bps slippage). Not live performance.")
"""
        },
    },
    {
        "slug": "ols-stat-channel",
        "name": "Rolling OLS Channel & R²",
        "description": "Rolling linear regression trend line with ±σ residual channel on price and a rolling R² fit quality sub-pane.",
        "category": "quant-model",
        "scope": "builtin",
        "version": "1.0.0",
        "status": "active",
        "manifest": {
            "id": "ols-stat-channel",
            "name": "Rolling OLS Channel & R²",
            "version": "1.0.0",
            "kind": "model",
            "description": "Rolling ordinary least squares channel with residual std bands and R² goodness-of-fit pane.",
            "params": {
                "window": {"type": "int", "default": 40, "min": 10, "max": 200, "label": "Regression window"},
                "bandSigma": {"type": "float", "default": 2.0, "min": 0.5, "max": 4.0, "label": "Channel width (σ)"},
            },
            "dataNeeds": ["bars"],
            "capabilities": [],
            "render": {"mode": "python", "paneHeight": 0.18},
            "limits": {"timeoutMs": 10000, "maxPoints": 5000, "maxCells": 20000},
        },
        "source": {
            "source": """import numpy as np

def run(ctx):
    df = ctx.bars_df()
    n = len(df)
    win = int(ctx.params.get("window", 40))
    mult = float(ctx.params.get("bandSigma", 2.0))
    if n < win + 2:
        ctx.overlay.unavailable(f"Need at least {win + 2} bars for OLS channel.")
        return

    y_all = df["close"].to_numpy(dtype=float)
    x = np.arange(win, dtype=float)
    x_mean = x.mean()
    x_var = np.sum((x - x_mean) ** 2)

    fit = np.full(n, np.nan)
    upper = np.full(n, np.nan)
    lower = np.full(n, np.nan)
    r2 = np.full(n, np.nan)
    slope_pct = np.full(n, np.nan)

    for i in range(win - 1, n):
        y = y_all[i - win + 1 : i + 1]
        if not np.all(np.isfinite(y)):
            continue
        y_mean = y.mean()
        cov = np.sum((x - x_mean) * (y - y_mean))
        slope = cov / x_var
        intercept = y_mean - slope * x_mean
        pred = slope * x + intercept
        resid = y - pred
        ss_res = np.sum(resid ** 2)
        ss_tot = np.sum((y - y_mean) ** 2)
        sd = np.sqrt(ss_res / max(win - 2, 1))
        fit[i] = pred[-1]
        upper[i] = pred[-1] + mult * sd
        lower[i] = pred[-1] - mult * sd
        r2[i] = max(0.0, min(1.0, 1.0 - (ss_res / ss_tot))) if ss_tot > 1e-12 else 0.0
        slope_pct[i] = (slope / max(abs(y_mean), 1e-9)) * 100.0

    ctx.overlay.band("OLS Channel", upper, lower, fill="rgba(56,189,248,0.12)", upper_color="#38bdf8", lower_color="#38bdf8")
    ctx.overlay.line("OLS Fit", fit, color="#7dd3fc", width=1.8)

    rp = ctx.pane("Rolling R² (Trend Fit)", height=0.18, domain={"min": 0.0, "max": 1.0})
    rp.line("R²", r2, color="#38bdf8", width=1.6)
    rp.rule(0.7, color="#22c55e", label="Strong Trend", dashed=True)
    rp.rule(0.3, color="#94a3b8", label="Choppy", dashed=True)

    ctx.monitor.kpis({
        "R² Fit": round(float(r2[-1]), 3) if np.isfinite(r2[-1]) else "N/A",
        "Slope/Bar": f"{float(slope_pct[-1]):+.3f}%" if np.isfinite(slope_pct[-1]) else "N/A",
        "Channel Upper": round(float(upper[-1]), 4) if np.isfinite(upper[-1]) else "N/A",
        "Channel Lower": round(float(lower[-1]), 4) if np.isfinite(lower[-1]) else "N/A",
    })
"""
        },
    },
]
