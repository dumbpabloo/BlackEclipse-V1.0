# Journey: backtest an idea

**Goal:** turn a plain-language idea into a governed, reproducible backtest.

1. Describe the idea and the constraints:

   > Backtest a 20/50 EMA crossover on SPY, daily bars, 1 bp commission and 2 bp
   > slippage. Paper only. Show the metrics and the drawdown chart.

2. Check what the engine reports. The result should name the strategy spec, the
   data source and its coverage, and the cost model. An unavailable dataset is an
   explicit `UNAVAILABLE`, not a silent zero.

3. Ask for robustness:

   > Run a walk-forward and a parameter sensitivity on the same strategy. Tell me
   > where it breaks.

4. Ask for the artifact:

   > Save the equity curve and the report as artifacts.

**What "done" looks like:** one strategy with a versioned spec, one experiment
with metrics you can reproduce, and an honest statement of the failure region.
No live order is placed; paper is the default.
