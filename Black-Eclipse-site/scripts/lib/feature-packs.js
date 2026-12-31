// Optional Python feature packs split out of the slim desktop install.
//
// The chat chart engine (`python/harness/charts/`) is a CORE surface: it
// imports matplotlib and plotly lazily, and `chartEngineReadiness` refuses
// every chart with CHART_RENDER_UNAVAILABLE when either package is absent.
// Never list those packages (or numpy, which the engine also imports) here -
// moving them into an optional pack leaves a slim install with a working
// window where every chat chart refuses to draw.
const FEATURE_PACKS = {
  browser: ["playwright"],
  ml: ["xgboost", "sklearn", "scipy", "scipy.libs"],
  documents: ["pymupdf"],
  computer: ["winsdk"],
  bayesian: ["pymc", "arviz"],
};

/** Packages that must stay in the core site-packages for chat charts to draw. */
// `PIL` (Pillow) is required by matplotlib's PNG save path and by seaborn.
const CORE_CHART_PACKAGES = ["PIL", "matplotlib", "seaborn", "mplfinance", "plotly", "numpy"];

module.exports = { FEATURE_PACKS, CORE_CHART_PACKAGES };
