"""Mathematical optimisation: SciPy solvers, CVXPY, Optuna and SymPy.

Only *structured* problems are exposed. The model chooses an operation and
supplies validated arrays/coefficients — it never supplies Python or an
arbitrary expression to evaluate. That keeps the bridge useful for real
research without turning the harness into an unrestricted code runner.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

import numpy as np

from ..errors import QuantLibraryError, computation, invalid, unavailable
from ..validation import choice, integer, matrix, number, series
from ..catalog import installed


def _module(key: str, capability: str) -> Any:
    module, spec, error = installed(key)
    if module is None:
        raise unavailable(key, capability=capability,
                          group=(spec.group if spec else "core"),
                          package=(spec.package if spec else key), reason=error or "")
    return module


# ── curve fitting ────────────────────────────────────────────────────────────

def _models() -> dict[str, tuple[Callable[..., np.ndarray], list[float]]]:
    return {
        "exponential": (lambda x, a, b, c: a * np.exp(b * x) + c, [1.0, 0.1, 0.0]),
        "power": (lambda x, a, b, c: a * np.power(np.maximum(x, 1e-12), b) + c,
                  [1.0, 0.5, 0.0]),
        "logistic": (lambda x, L, k, x0: L / (1.0 + np.exp(-k * (x - x0))),
                     [1.0, 1.0, 0.0]),
        "polynomial2": (lambda x, a, b, c: a * x ** 2 + b * x + c, [0.0, 0.0, 0.0]),
        "polynomial3": (lambda x, a, b, c, d: a * x ** 3 + b * x ** 2 + c * x + d,
                        [0.0, 0.0, 0.0, 0.0]),
    }


def _curve_fit(args: dict[str, Any]) -> dict[str, Any]:
    scipy = _module("scipy", "curve fitting")
    from scipy.optimize import curve_fit  # noqa: PLC0415

    x = series(args.get("x"), "x", minimum=5)
    y = series(args.get("y"), "y", minimum=5)
    if x.size != y.size:
        raise invalid("`x` and `y` must have the same length",
                      x=int(x.size), y=int(y.size))
    model = choice(args.get("model"), "model", tuple(_models()), default="exponential")
    fn, defaults = _models()[model]
    p0 = args.get("initialParams")
    if p0 is not None:
        p0 = series(p0, "initialParams", minimum=len(defaults))
        if p0.size != len(defaults):
            raise invalid(f"{model} needs {len(defaults)} initial parameters",
                          expected=len(defaults), got=int(p0.size))
    try:
        params, covariance = curve_fit(fn, x, y, p0=p0 or defaults, maxfev=20_000)
    except Exception as exc:  # noqa: BLE001
        raise computation(f"curve fit failed: {exc}", model=model) from None
    fitted = fn(x, *params)
    residual = y - fitted
    ss_res = float(np.sum(residual ** 2))
    ss_tot = float(np.sum((y - np.mean(y)) ** 2))
    r2 = 1.0 - ss_res / ss_tot if ss_tot > 0 else None
    stderr = None
    try:
        stderr = np.sqrt(np.diag(covariance))
    except Exception:  # noqa: BLE001
        stderr = None
    return {
        "operation": "curve_fit",
        "model": model,
        "parameters": [float(v) for v in params],
        "standardErrors": None if stderr is None else [float(v) for v in stderr],
        "r2": r2,
        "rmse": float(np.sqrt(ss_res / y.size)),
        "fitted": [float(v) for v in fitted],
        "library": f"scipy {getattr(scipy, '__version__', 'unknown')}",
        "assumptions": [
            "Least-squares fit on the supplied points; the model form is the caller's choice.",
            "R² and RMSE are in-sample; they are not a forecast of out-of-sample error.",
            "Standard errors assume independent, identically distributed residuals.",
        ],
    }


# ── constrained mean-variance ────────────────────────────────────────────────

def _constrained(args: dict[str, Any]) -> dict[str, Any]:
    returns = matrix(args.get("returns"), "returns")
    if returns.shape[0] < 3 or returns.shape[1] < 1:
        raise invalid("`returns` must be a T×N matrix with T>=3 and N>=1")
    n = int(returns.shape[1])
    periods = integer(args.get("periodsPerYear"), "periodsPerYear", minimum=1,
                      maximum=525_600, default=252)
    risk_free = number(args.get("riskFreeRate"), "riskFreeRate", default=0.0)
    target = (number(args.get("targetReturn"), "targetReturn")
              if args.get("targetReturn") is not None else None)
    min_w = number(args.get("minWeight"), "minWeight", minimum=-1.0, maximum=1.0,
                   default=0.0)
    max_w = number(args.get("maxWeight"), "maxWeight", minimum=1e-6, maximum=2.0,
                   default=1.0)
    backend = choice(args.get("backend"), "backend", ("scipy", "cvxpy"), default="scipy")
    mu = np.mean(returns, axis=0) * periods
    cov = np.cov(returns, rowvar=False) * periods
    if n == 1:
        cov = np.asarray([[float(np.var(returns[:, 0]) * periods)]])
    # A tiny ridge keeps a degenerate covariance matrix solvable and is reported.
    ridge = 1e-12 * float(np.trace(cov)) / max(1, n)
    cov = cov + np.eye(n) * ridge

    def stats(w: np.ndarray) -> dict[str, Any]:
        vol = float(np.sqrt(max(0.0, w @ cov @ w)))
        ret = float(w @ mu)
        return {"expectedReturn": ret, "volatility": vol,
                "sharpe": None if vol <= 0 else float((ret - risk_free) / vol)}

    if backend == "cvxpy":
        cvxpy = _module("cvxpy", "convex portfolio optimisation")
        w = cvxpy.Variable(n)
        constraints = [cvxpy.sum(w) == 1.0, w >= min_w, w <= max_w]
        if target is not None:
            constraints.append(mu @ w >= target)
        objective = cvxpy.Minimize(cvxpy.quad_form(w, cvxpy.psd_wrap(cov)))
        problem = cvxpy.Problem(objective, constraints)
        try:
            problem.solve()
        except Exception as exc:  # noqa: BLE001
            raise computation(f"CVXPY could not solve the problem: {exc}") from None
        if problem.status not in ("optimal", "optimal_inaccurate") or w.value is None:
            raise computation(f"CVXPY returned status {problem.status!r}",
                              status=problem.status)
        weights = np.asarray(w.value, dtype=float).ravel()
        library = f"cvxpy {getattr(cvxpy, '__version__', 'unknown')}"
        solver = str(problem.solver_stats.solver_name) if problem.solver_stats else None
    else:
        scipy = _module("scipy", "constrained optimisation")
        from scipy.optimize import minimize  # noqa: PLC0415

        def objective(w: np.ndarray) -> float:
            return float(w @ cov @ w)

        def jacobian(w: np.ndarray) -> np.ndarray:
            return 2.0 * (cov @ w)

        cons: list[dict[str, Any]] = [{"type": "eq", "fun": lambda w: float(np.sum(w) - 1.0),
                                       "jac": lambda w: np.ones_like(w)}]
        if target is not None:
            cons.append({"type": "ineq", "fun": lambda w: float(mu @ w - target),
                         "jac": lambda w: mu})
        bounds = [(min_w, max_w)] * n
        x0 = np.clip(np.full(n, 1.0 / n), min_w, max_w)
        x0 = x0 / x0.sum() if x0.sum() > 0 else np.full(n, 1.0 / n)
        result = minimize(objective, x0, jac=jacobian, bounds=bounds,
                          constraints=cons, method="SLSQP",
                          options={"maxiter": 1000, "ftol": 1e-12})
        if not result.success:
            raise computation(f"SciPy SLSQP did not converge: {result.message}",
                              status=int(result.status))
        weights = np.asarray(result.x, dtype=float).ravel()
        library = f"scipy {getattr(scipy, '__version__', 'unknown')}"
        solver = "SLSQP"

    sums = float(np.sum(weights))
    if not np.all(np.isfinite(weights)) or abs(sums - 1.0) > 1e-4:
        raise computation("the solver returned weights that do not sum to one",
                          sum=sums)
    return {
        "operation": "constrained_min_variance",
        "backend": backend,
        "library": library,
        "solver": solver,
        "weights": [float(v) for v in weights],
        "metrics": stats(weights),
        "inputs": {"assets": n, "observations": int(returns.shape[0]),
                   "periodsPerYear": periods, "targetReturn": target,
                   "minWeight": min_w, "maxWeight": max_w,
                   "riskFreeRate": risk_free, "ridge": ridge},
        "assumptions": [
            "Minimises portfolio variance subject to a fully-invested long-only budget "
            "and the declared bounds.",
            "A target return is an in-sample constraint, not a promise.",
            f"A {ridge:.3g} ridge was added to the covariance matrix for numerical "
            "stability; it is disclosed, not hidden.",
            "Expected returns and covariance are sample estimates.",
        ],
    }


# ── Optuna hyperparameter search ─────────────────────────────────────────────

def _optuna_tune(args: dict[str, Any]) -> dict[str, Any]:
    optuna = _module("optuna", "hyperparameter optimisation")
    from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor
    from sklearn.linear_model import Ridge
    from sklearn.metrics import accuracy_score, mean_squared_error
    from sklearn.ensemble import GradientBoostingClassifier, RandomForestClassifier
    from sklearn.linear_model import LogisticRegression  # noqa: PLC0415

    X = matrix(args.get("features"), "features")
    y = series(args.get("target"), "target", minimum=X.shape[0])
    if y.size != X.shape[0]:
        raise invalid("`target` must have one value per feature row",
                      rows=int(X.shape[0]), target=int(y.size))
    task = choice(args.get("task"), "task", ("regression", "classification"),
                  default="regression")
    family = choice(args.get("family"), "family",
                    ("ridge", "random_forest", "gradient_boosting"), default="ridge")
    trials = integer(args.get("trials"), "trials", minimum=1, maximum=500, default=30)
    seed = integer(args.get("randomSeed"), "randomSeed", minimum=0, default=42)
    folds = integer(args.get("folds"), "folds", minimum=2, maximum=10, default=3)
    if X.shape[0] < folds * 4:
        raise invalid("not enough rows for chronological folds",
                      rows=int(X.shape[0]), folds=folds)
    # Chronological folds: no shuffling, so tuning cannot see the future.
    from sklearn.model_selection import TimeSeriesSplit  # noqa: PLC0415
    splits = list(TimeSeriesSplit(n_splits=folds).split(X))

    def objective(trial: Any) -> float:
        if family == "ridge":
            params = {"alpha": trial.suggest_float("alpha", 1e-4, 1e3, log=True)}
            model = (Ridge(**params) if task == "regression"
                     else LogisticRegression(C=1.0 / max(params["alpha"], 1e-9),
                                             max_iter=2000))
        elif family == "random_forest":
            params = {
                "n_estimators": trial.suggest_int("n_estimators", 50, 300, step=25),
                "max_depth": trial.suggest_int("max_depth", 2, 12),
                "min_samples_leaf": trial.suggest_int("min_samples_leaf", 1, 20),
            }
            cls = RandomForestRegressor if task == "regression" else RandomForestClassifier
            model = cls(random_state=seed, n_jobs=1, **params)
        else:
            params = {
                "n_estimators": trial.suggest_int("n_estimators", 50, 300, step=25),
                "learning_rate": trial.suggest_float("learning_rate", 0.01, 0.3, log=True),
                "max_depth": trial.suggest_int("max_depth", 2, 6),
            }
            cls = GradientBoostingRegressor if task == "regression" else GradientBoostingClassifier
            model = cls(random_state=seed, **params)
        scores = []
        for train_idx, test_idx in splits:
            try:
                model.fit(X[train_idx], y[train_idx])
                pred = model.predict(X[test_idx])
                if task == "classification":
                    scores.append(float(accuracy_score(y[test_idx], pred)))
                else:
                    scores.append(-float(mean_squared_error(y[test_idx], pred)))
            except Exception:  # noqa: BLE001 - a fold that cannot fit is a bad trial
                scores.append(-1e12)
        return float(np.mean(scores))

    sampler = optuna.samplers.TPESampler(seed=seed)
    optuna.logging.set_verbosity(optuna.logging.WARNING)
    study = optuna.create_study(direction="maximize", sampler=sampler)
    study.optimize(objective, n_trials=trials, show_progress_bar=False)
    # A held-out tail is scored once with the best params — never used for tuning.
    cut = max(1, int(X.shape[0] * 0.8))
    tune_split = (np.arange(cut), np.arange(cut, X.shape[0]))
    best = study.best_params
    if family == "ridge":
        model = (Ridge(alpha=best["alpha"]) if task == "regression"
                 else LogisticRegression(C=1.0 / max(best["alpha"], 1e-9), max_iter=2000))
    elif family == "random_forest":
        cls = RandomForestRegressor if task == "regression" else RandomForestClassifier
        model = cls(random_state=seed, n_jobs=1, **best)
    else:
        cls = GradientBoostingRegressor if task == "regression" else GradientBoostingClassifier
        model = cls(random_state=seed, **best)
    model.fit(X[tune_split[0]], y[tune_split[0]])
    pred = model.predict(X[tune_split[1]])
    holdout = (float(accuracy_score(y[tune_split[1]], pred)) if task == "classification"
               else -float(mean_squared_error(y[tune_split[1]], pred)))
    return {
        "operation": "optuna_tune",
        "family": family,
        "task": task,
        "bestParams": {str(k): v for k, v in best.items()},
        "bestCvScore": float(study.best_value),
        "trials": len(study.trials),
        "chronologicalFolds": folds,
        "holdoutScore": holdout,
        "library": f"optuna {getattr(optuna, '__version__', 'unknown')}",
        "assumptions": [
            "Folds are contiguous chronological slices; no shuffling is used.",
            "The tail holdout is scored once after tuning and never used to pick params.",
            "A best CV score is a model-selection statistic, not expected live return.",
            f"Search budget: {trials} TPE trials, seed {seed}.",
        ],
    }


# ── SymPy structured polynomial maths ────────────────────────────────────────

def _polynomial(args: dict[str, Any]) -> dict[str, Any]:
    sympy = _module("sympy", "symbolic mathematics")
    coefficients = series(args.get("coefficients"), "coefficients", minimum=2)
    operation = choice(args.get("polyOperation", args.get("operation2")), "operation",
                       ("roots", "derivative", "integral", "evaluate"), default="roots")
    x = sympy.Symbol("x")
    expression = sum(float(c) * x ** i for i, c in enumerate(coefficients))
    if operation == "roots":
        roots = sympy.nroots(expression)
        values = [complex(r) for r in roots]
        return {
            "operation": "polynomial_roots", "degree": len(coefficients) - 1,
            "realRoots": [float(sympy.re(r)) for r in values if abs(sympy.im(r)) < 1e-9],
            "complexRoots": [{"real": float(sympy.re(r)), "imag": float(sympy.im(r))}
                             for r in values],
            "library": f"sympy {getattr(sympy, '__version__', 'unknown')}",
            "assumptions": ["Roots are numerical approximations of the declared polynomial."],
        }
    if operation == "derivative":
        derived = sympy.diff(expression, x)
        return {"operation": "polynomial_derivative",
                "coefficients": [float(c) for c in sympy.Poly(derived, x).all_coeffs()[::-1]],
                "expression": str(derived),
                "library": f"sympy {getattr(sympy, '__version__', 'unknown')}",
                "assumptions": ["Derivative is with respect to x."]}
    if operation == "integral":
        integrated = sympy.integrate(expression, x)
        return {"operation": "polynomial_integral",
                "coefficients": [float(c) for c in sympy.Poly(integrated, x).all_coeffs()[::-1]],
                "expression": str(integrated),
                "library": f"sympy {getattr(sympy, '__version__', 'unknown')}",
                "assumptions": ["Indefinite integral with constant of integration omitted."]}
    at = number(args.get("at"), "at", default=0.0)
    value = float(sympy.N(expression.subs(x, at)))
    return {"operation": "polynomial_evaluate", "at": at, "value": value,
            "library": f"sympy {getattr(sympy, '__version__', 'unknown')}",
            "assumptions": ["Evaluation of the declared polynomial at x = at."]}


def run(args: dict[str, Any]) -> dict[str, Any]:
    operation = choice(args.get("operation"), "operation",
                       ("curve_fit", "constrained", "optuna_tune", "polynomial"),
                       default="curve_fit")
    try:
        if operation == "curve_fit":
            return _curve_fit(args)
        if operation == "constrained":
            return _constrained(args)
        if operation == "optuna_tune":
            return _optuna_tune(args)
        return _polynomial(args)
    except QuantLibraryError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise computation(f"{operation} failed: {type(exc).__name__}: {exc}",
                          operation=operation) from None


__all__ = ["run"]
