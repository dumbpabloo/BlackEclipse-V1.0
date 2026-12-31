// postinstall: install Python deps if Python is available.
// Two dependency sets:
//   1. yfinance bridge deps (live prices)
//   2. the harness agent runtime (FastAPI + LangChain + LangGraph)
// On Windows, auto-provisions a vendored embedded Python when none exists so
// the app works out of the box for new users.
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// Windows ships the embeddable zip (`python.exe`); macOS/Linux ship a
// python-build-standalone tree (`bin/python3`) from setup-portable-python.js.
// This must match `doctor.js` / `setup-portable-python.js`: hardcoding
// `python.exe` made macOS/Linux fall through to the system python3, which is
// PEP 668 "externally managed" on CI runners — pip refused, the chart stack
// stayed missing, and the release job exited 1 after the portable runtime had
// already been installed correctly.
const vendored = path.join(
  __dirname,
  "vendor",
  "python",
  process.platform === "win32" ? "python.exe" : path.join("bin", "python3")
);
const requirementsLock = path.join(__dirname, "..", "python", "requirements.lock");
const requirements = fs.existsSync(requirementsLock)
  ? requirementsLock
  : path.join(__dirname, "..", "python", "requirements.txt");
const analysisRequirements = path.join(__dirname, "..", "python", "analysis-requirements.txt");
// The quant-library bridge's default research base. OPTIONAL in effect: every
// `ql_*` tool reports LIBRARY_UNAVAILABLE with its install command when a wheel
// is absent, so a failed install never blocks boot. It is installed best-effort
// here so the agent can actually use the libraries out of the box.
const quantRequirements = path.join(__dirname, "..", "python", "requirements-quant.txt");

// The SANDBOX runs in the vendored interpreter, never in whatever Python
// happens to be on PATH. So the vendored one is provisioned FIRST and used for
// every install — a system Python cannot serve the sandbox. Windows uses the
// embedded zip; macOS/Linux use the portable build, which is also what a
// packaged install ships.
const supportsVendored = ["win32", "darwin", "linux"].includes(process.platform);
if (supportsVendored && !fs.existsSync(vendored)) {
  const provisioner =
    process.platform === "win32" ? "setup-embedded-python.js" : "setup-portable-python.js";
  console.log("[setup] Provisioning the vendored Python the sandbox runs in...");
  try {
    execSync(`node "${path.join(__dirname, provisioner)}"`, { stdio: "inherit" });
  } catch {
    console.warn("[setup] Could not provision the vendored Python. The analysis sandbox");
    console.warn("         will report SANDBOX_UNAVAILABLE until it exists.");
  }
}

// The vendored runtime is what a package ships and what `findPython()` prefers
// on every platform, so these checks and installs target it first. macOS/Linux
// used to omit it, which made a release runner install the whole stack a second
// time into the runner's system Python (the vendored copy already had it).
const candidates = [
  fs.existsSync(vendored) ? vendored : null,
  ...(process.platform === "win32" ? ["python", "python3", "py"] : ["python3", "python"]),
].filter(Boolean);

function hasModule(cmd, module, timeout = 20000) {
  try {
    execSync(`"${cmd}" -c "import ${module}"`, { stdio: "ignore", timeout });
    return true;
  } catch {
    return false;
  }
}

for (const cmd of candidates) {
  try {
    execSync(`"${cmd}" --version`, { stdio: "ignore" });
  } catch {
    continue;
  }

  // 1. yfinance bridge.
  if (hasModule(cmd, "yfinance")) {
    console.log("[setup] Python yfinance bridge already installed.");
  } else {
    console.log("[setup] Installing Python deps (yfinance) for live prices...");
    try {
      execSync(`"${cmd}" -m pip install yfinance`, { stdio: "inherit" });
    } catch {
      console.warn("[setup] Could not install yfinance. Live prices disabled; install manually with:");
      console.warn(`         ${cmd} -m pip install yfinance`);
    }
  }

  // 2. Harness agent runtime (FastAPI + LangChain + LangGraph).
  //    `langgraph` ALONE is not the marker: a partial install can import it
  //    while every provider package is missing, which selected that interpreter
  //    and made every model call fail with "No module named 'langchain_openai'".
  //    Require the graph engine AND a provider integration before calling it
  //    installed.
  if (hasModule(cmd, "langgraph") && hasModule(cmd, "langchain_openai")) {
    console.log("[setup] Python agent runtime already installed.");
  } else {
    console.log("[setup] Installing Python agent runtime (LangChain + LangGraph)...");
    try {
      execSync(`"${cmd}" -m pip install -r "${requirements}" --disable-pip-version-check`, {
        stdio: "inherit",
        timeout: 600000,
      });
      console.log("[setup] Python agent runtime installed.");
    } catch {
      console.warn("[setup] Could not install the agent runtime. The agentic harness will be");
      console.warn("         unavailable until you run:");
      console.warn(`         ${cmd} -m pip install -r python/requirements.txt`);
    }
  }

  // 3. The SANDBOX's numerical stack (numpy, pandas, matplotlib) AND the chart
  //    engine's live output (plotly). This is the environment an `analysis_run`
  //    program executes in, so it must live in the SAME interpreter the sandbox
  //    runs (the vendored one on Windows). `plotly` is checked here too: it is
  //    what turns a drawn PNG into a real, zoomable chart, and a runtime that
  //    had langgraph from an earlier install used to skip it forever.
  let chartStackMissing = [];
  {
    const chartModules = ["numpy", "pandas", "PIL", "matplotlib", "seaborn", "mplfinance", "plotly"];
    const missingBefore = chartModules.filter((m) => !hasModule(cmd, m));
    if (missingBefore.length === 0) {
      console.log("[setup] Python analysis and chart stack already installed.");
    } else {
      console.log(
        `[setup] Installing the analysis and chart stack (missing: ${missingBefore.join(", ")})...`
      );
      try {
        execSync(`"${cmd}" -m pip install -r "${analysisRequirements}" --disable-pip-version-check`, {
          stdio: "inherit",
          timeout: 600000,
        });
        console.log("[setup] Python analysis stack installed.");
      } catch {
        console.warn("[setup] Could not install the analysis stack. The sandbox can still run,");
        console.warn("         but a computation that needs numpy/pandas/matplotlib will fail");
        console.warn("         honestly. Install later with:");
        console.warn(`         ${cmd} -m pip install -r python/analysis-requirements.txt`);
      }
    }
    // VERIFY with the SAME interpreter. A silent skip used to leave a machine
    // that "had the runtime" (langgraph) with no drawing library at all: every
    // chart 503'd while the doctor said the runtime was healthy. A failed
    // install must be a loud failure here, not a surprise in the chat.
    chartStackMissing = chartModules.filter((m) => !hasModule(cmd, m));
    if (chartStackMissing.length > 0) {
      // A `pip install` can be a no-op while the distribution metadata exists
      // but its package directory is gone (a partially deleted site-packages
      // tree). That is precisely the state that produced "no matplotlib" on a
      // machine whose install said it was satisfied. Force a real reinstall
      // once, then verify again.
      console.warn(
        `[setup] Chart libraries still unimportable (${chartStackMissing.join(", ")}) — force-reinstalling...`
      );
      try {
        execSync(
          `"${cmd}" -m pip install --force-reinstall "Pillow>=13.0.0" "matplotlib>=3.8" "seaborn>=0.13" "mplfinance>=0.12.10b0" "plotly>=5.20" "numpy>=1.26" --disable-pip-version-check`,
          { stdio: "inherit", timeout: 600000 }
        );
      } catch {
        /* verification below reports the truth either way */
      }
      chartStackMissing = chartModules.filter((m) => !hasModule(cmd, m));
    }
    if (chartStackMissing.length > 0) {
      console.error(
        `[setup] CHART ENGINE UNAVAILABLE — ${cmd} cannot import: ${chartStackMissing.join(", ")}`
      );
      console.error("         Chat charts will fail with CHART_RENDER_UNAVAILABLE until this is fixed.");
      console.error(`         Run: "${cmd}" -m pip install --force-reinstall -r "${analysisRequirements}"`);
    } else {
      console.log("[setup] Verified the chart engine can draw (numpy, pandas, matplotlib, seaborn, mplfinance, plotly).");
    }
  }

  // 3b. The quant-library bridge's research base (scipy/statsmodels/arch/
  //    QuantLib/PyPortfolioOpt/quantstats/optuna/...). Best-effort: absence is an
  //    honest per-tool refusal, never a fake result. The remaining opt-in groups
  //    (portfolio/backtesting/research/ml) are installed on demand from
  //    python/requirements-quant-*.txt.
  {
    const quantModules = ["scipy", "statsmodels", "linearmodels", "arch", "QuantLib", "pypfopt",
                          "quantstats", "optuna", "hmmlearn", "ruptures", "pywt"];
    const quantMissing = quantModules.filter((m) => !hasModule(cmd, m));
    if (quantMissing.length === 0) {
      console.log("[setup] Quant-library research base already installed.");
    } else {
      console.log(
        `[setup] Installing the quant-library research base (missing: ${quantMissing.join(", ")})...`
      );
      try {
        execSync(`"${cmd}" -m pip install -r "${quantRequirements}" --disable-pip-version-check`, {
          stdio: "inherit",
          timeout: 900000,
        });
        console.log("[setup] Quant-library research base installed.");
      } catch {
        console.warn("[setup] Could not install the quant-library research base. Agent tools");
        console.warn("         still work; a library-dependent call reports an honest");
        console.warn("         LIBRARY_UNAVAILABLE. Install later with:");
        console.warn(`         ${cmd} -m pip install -r python/requirements-quant.txt`);
      }
    }
  }

  // 4. Computer Use Engine backends (Pillow capture, Windows UIA + OCR). OPTIONAL
  //    in effect: a missing one degrades to an honest UNAVAILABLE, but installing
  //    it by default makes the desktop toolset fully functional out of the box.
  //    The `-r requirements.txt` install above already includes these (with
  //    platform markers), so only repair them explicitly if the runtime marker
  //    landed but the extras did not.
  if (hasModule(cmd, "PIL") && (process.platform !== "win32" || hasModule(cmd, "uiautomation"))) {
    console.log("[setup] Computer-use backends already installed.");
  } else {
    console.log("[setup] Installing computer-use backends (Pillow, and Windows UIA/OCR)...");
    try {
      const extras = ["Pillow"];
      if (process.platform === "win32") extras.push("uiautomation", "winsdk");
      execSync(`"${cmd}" -m pip install ${extras.join(" ")} --disable-pip-version-check`, {
        stdio: "inherit",
        timeout: 300000,
      });
    } catch {
      console.warn("[setup] Could not install optional computer-use backends. Desktop");
      console.warn("         tools stay available with honest fallbacks (OCR/accessibility may");
      console.warn("         report unavailable). Install later with:");
      console.warn(`         ${cmd} -m pip install Pillow${process.platform === "win32" ? " uiautomation winsdk" : ""}`);
    }
  }
  // 5. Pre-compile harness bytecode so the first runtime launch skips compiling
  //    hundreds of .py files on disk. Best-effort only.
  try {
    execSync(`"${cmd}" -m compileall -q "${path.join(__dirname, "..", "python", "harness")}"`, {
      stdio: "ignore",
      timeout: 60000,
    });
  } catch {
    /* non-fatal — Python compiles lazily if compileall fails */
  }
  if (chartStackMissing.length > 0) {
    // Exit non-zero so `npm install` / `npm run setup:python` cannot report a
    // clean install while the chart engine is dead.
    process.exit(1);
  }
  process.exit(0);
}
const provisionScript =
  process.platform === "win32" ? "setup-embedded-python.js" : "setup-portable-python.js";
console.log(`[setup] Python not found — provisioning Python via ${provisionScript}...`);
try {
  execSync(`node "${path.join(__dirname, provisionScript)}"`, {
    stdio: "inherit",
    env: { ...process.env, PIP_USER: "0" },
  });
} catch {
  console.log("        Install Python 3 from https://python.org, then:");
  console.log("        pip install yfinance");
  console.log("        pip install -r python/requirements.txt");
}
