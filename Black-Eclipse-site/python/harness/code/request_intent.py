"""The deterministic chat code-request classifier (Phase 14 §6.1).

Decides whether an ordinary chat turn is a request to CHANGE software or to
work on DATA (or a question about either), so the front door can hand the turn
the narrow chat code profile or activate the analysis sandbox. It is pure,
deterministic code with NO model call — a model's opinion cannot grant a
capability (ADR-H117, roadmap §3.1/§3.2).

Bias: a wrong `code_change` hands the turn a narrow, workspace-confined tool set;
a wrong `data_task` only ACTIVATES the analysis sandbox on the ordinary finance
surface (additive, no widening), and a wrong `not_code` answers a constructible
request with finance tools and refuses honestly. An ambiguous turn is still
`not_code` — the refusal path remains the safe failure — but an explicit data
signal routes to `data_task`, so Eclipse computes instead of refusing.

This module imports nothing from `graph.py` (it is a leaf), so it can be tested
and called independently of the run loop.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal, Optional

IntentVerdict = Literal["code_change", "code_question", "data_task", "app_control", "not_code"]
Confidence = Literal["certain", "likely"]

# A directive verb. It must sit in the SAME clause as a software object.
_DIRECTIVE_VERBS = (
    "build", "create", "add", "fix", "refactor", "rename", "delete", "remove",
    "test", "run", "implement", "write", "update", "change", "modify", "make",
    # Perform-style directives ("do a backtest", "perform a walk-forward",
    # "produce a report generator"). The software-object gate below keeps
    # "do a DCF" / "do a comparison" on the ordinary finance path, so these are
    # safe to add: without them "do a backtest" read as not_code and the turn
    # never received the code/quant surface.
    "do", "perform", "produce", "develop", "assemble",
    "move", "edit", "wire", "hook", "patch", "repair", "debug", "upgrade",
    "generate", "rewrite", "extract", "support", "handle", "convert", "migrate",
    # file-system style directives: without them, "count the files on my desktop"
    # classified as not_code and the user saw a refusal of all tools.
    "count", "list", "show", "display", "view", "open", "inspect", "scan",
    "search", "find", "read", "pull up", "check",
    # software acquisition: "download and install X" is work on the machine.
    # "download the prices" is unaffected — a data object with no software
    # object still routes to `data_task`.
    "install", "uninstall", "download", "set up", "setup",
)

# Acquisition verbs strong enough to stand alone: "install X" has no finance
# reading, so no software object is required. Kept separate from
# `_DIRECTIVE_VERBS` so "download the prices" still routes to `data_task`.
_STRONG_ACQUIRE_VERBS = ("install", "uninstall")

# Read-only directives. A turn that only asks to READ code ("read the codebase",
# "show me the login route") is a code QUESTION: it must get `plan_only`, never
# the write half. A symptom ("the test fails") or a "bug" keeps the change path.
_READ_ONLY_VERBS = (
    "read", "show", "list", "display", "view", "open", "inspect", "scan",
    "search", "find", "count", "check", "pull up",
)
_WRITE_VERBS = tuple(v for v in _DIRECTIVE_VERBS if v not in _READ_ONLY_VERBS)

# A software object — a thing a code change acts on. Concrete on purpose: a
# vague finance noun ("report", "portfolio", "watchlist") is NOT here, so
# "build me a report" stays `not_code`. But the product's own reason to exist
# ("create a new application", "build algorithms", "write a backtest") IS here;
# omitting those made the classifier answer the user's literal wish with
# `not_code` — the very refusal this phase exists to remove.
_SOFTWARE_OBJECTS = (
    "file", "function", "method", "component", "endpoint", "api", "route",
    "handler", "test", "tests", "script", "feature", "bug", "type error",
    "typeerror", "class", "module", "interface", "variable", "import",
    "config", "configuration", "migration", "schema", "page", "button", "form",
    "parser", "service", "hook", "utility", "utils", "library", "package",
    "dependency", "exception", "stack trace", "traceback", "code",
    "regex", "regexp", "template", "widget", "check", "checks", "linter",
    "compiler", "server", "client", "database", "query", "sql", "css", "html",
    "reducer", "prop", "props", "build",
    # Concrete code nouns a person actually types in a code question. Without
    # these, "how does my auth middleware work?" classified as `not_code` and the
    # turn never received the read-only code surface that could inspect it.
    "middleware", "codebase", "repository", "source code", "unit test",
    "integration test", "useeffect", "react", "typescript", "javascript",
    "nextjs", "next.js",
    # Things the user asks Eclipse to build (the "create applications / build
    # algorithms" complaint). Each is a software artifact, not a finance fact.
    "application", "app", "algorithm", "algorithms", "dashboard", "tool",
    "pipeline", "backtest", "simulator", "simulation", "bot", "cli",
    "screener", "screen", "indicator", "automation", "integration",
    "plugin", "extension", "backend", "frontend", "ui", "report generator",
    "tracker", "chart", "scraper",
    # A quantitative MODEL is a software artifact the user asks Eclipse to
    # build ("build me a quant model"): without it the request read as
    # `not_code`, so it never reached the quant tools or the sandbox. The
    # phrases are SPECIFIC on purpose — a bare "model" is a finance word
    # ("the business model"), and a bare "strategy" is a conversation.
    "quant model", "trading model", "alpha model", "factor model",
    "statistical model", "momentum strategy", "trading strategy",
    "quant strategy", "backtest strategy",
    # software a user downloads or installs, and the skill it may arrive as
    "software", "program", "executable", "installer", "binary",
    "skill", "skills",
    # places a user asks the agent to read/write in
    "desktop", "desktop folder", "folder", "directory", "files", "file system",
    "filesystem", "path", "website", "web site",
)

# A data-work verb names work on DATA — extracting, cleaning, transforming,
# computing — rather than on software. Kept separate from `_DIRECTIVE_VERBS` so
# "show the data" stays an ordinary retrieval ask. This verdict does NOT widen
# the tool surface: it activates the analysis sandbox for the turn.
_DATA_VERBS = (
    "scrape", "crawl", "extract", "clean", "cleanse", "transform", "convert",
    "parse", "collect", "download", "export", "import", "merge", "join",
    "dedupe", "deduplicate", "normalize", "normalise", "wrangle", "resample",
    "simulate", "compute", "calculate", "aggregate", "reconcile",
    "plot", "chart", "visualize", "visualise",
    # Computation/analysis verbs ("analyze the drawdown", "backtest this
    # strategy") — work the deterministic analysis sandbox exists to do.
    "analyze", "analyse", "backtest", "optimize", "optimise",
    "annualize", "annualise", "stress-test",
)

# A data object — a thing data work acts on. Deliberately narrower than every
# finance noun: "report", "portfolio" and "watchlist" are NOT here, so a display
# ask like "show me the data" stays `not_code`; but a COMPUTATION ask ("compute
# the YTD return") names a metric and is a data task.
_DATA_OBJECTS = (
    "data", "dataset", "datasets", "data set", "csv", "excel", "xlsx", "xls",
    "spreadsheet", "sheet", "workbook", "json", "xml", "parquet", "dataframe",
    "table", "tables", "file", "files", "records", "entries", "rows", "columns",
    "series", "time series", "history", "prices", "price history", "ohlcv",
    "candles", "ticks", "returns", "drawdown", "correlation", "covariance",
    "volatility", "ratio", "ratios", "metric", "metrics", "sharpe", "sortino",
    "number", "numbers", "value", "values",
    # Finance-computation metrics observed in live asks ("AAPL 11,551 bars" →
    # YTD refused with ANALYSIS_NOT_ENABLED because no object matched).
    "ytd", "year to date", "return", "performance", "cagr", "alpha", "beta",
    "exposure", "allocation", "holdings",
    "site", "website", "web site", "webpage", "web page", "url", "page",
)

# Distinctive phrases that are data work on their own, with any directive
# ("run a Monte Carlo" is not a software object, but it is work to construct).
_DATA_PHRASES = (
    "monte carlo", "monte-carlo",
    # A report/analysis OF something is computation, not a software change
    # ("run a report on my portfolio"). "report" alone stays a finance noun.
    "an analysis", "analysis of", "analyses of", "a report on", "a report of",
)

# A question ABOUT code is read-only. These openers plus a software object (or a
# pasted path) classify as `code_question`.
_QUESTION_OPENERS = (
    "how", "how would", "how do", "how does", "what's", "what is", "whats",
    "what does", "what do", "what are", "what is wrong", "what's wrong",
    "why", "where", "when", "which", "who",
    "can you tell me", "can you explain", "could you explain", "explain",
    "is there", "are there", "does",
)

# A bug report: a symptom the user reports, with a software object or a path in
# the turn. "the app crashes when I click" is a request to fix code, not a
# finance question; "the market crashed" is not (no software object).
_SYMPTOMS = (
    "crashes", "crash", "crashed", "doesn't work", "does not work",
    "isn't working", "is not working", "won't work", "will not work",
    "broken", "is broken", "fails", "failing", "is failing", "throws",
    "won't compile", "doesn't compile", "won't build", "doesn't build",
    "errors out", "goes wrong", "returning an error", "not loading",
    # A named exception/error. The regex is bounded to a bare type token + the
    # word "error" so an ordinary prose "errors" does not match.
    "typeerror", "valueerror", "keyerror", "indexerror", "attributeerror",
    "null pointer", "stack overflow", "segfault",
)
_NAMED_ERROR_RE = re.compile(
    r"(?:[A-Z][A-Za-z]+Error|TypeError|AttributeError|KeyError|IndexError|"
    r"NullPointer\w*|\b\d{3}\b\s+error)",
)

# A follow-up to a prior coding turn.
_FOLLOW_UPS = (
    "do it", "do that", "yes", "yes please", "yes go ahead", "go ahead",
    "go for it", "proceed", "continue", "please do", "make it so", "sounds good",
)

_PATH_RE = re.compile(
    r"(?:[A-Za-z]:[\\/]|\.{0,2}[\\/])?[\w.-]+[\\/][\w./\\-]+"
    r"\.(?:py|ts|tsx|js|jsx|json|md|css|html|sql|yml|yaml|toml|sh)\b",
    re.IGNORECASE,
)
_STACK_TRACE_RE = re.compile(
    r"(traceback \(most recent call last\)|^\s+file \"[^\"]+\", line \d+|"
    r"\w*error:\s.+\n\s+at\s|^\s+at\s+[\w.$]+\([^)]*:\d+:\d+\))",
    re.IGNORECASE | re.MULTILINE,
)
# A trailing document extension names a project file ("update the README",
# "update the docs"), a change request — not the finance noun "report".
_DOC_OBJECTS = ("readme", "changelog", "docs", "documentation", "docstring")
_CLAUSE_SPLIT_RE = re.compile(r"[.!?;\n]+|\bthen\b|\band\b|\bbut\b", re.IGNORECASE)

_APP_CONTROL_ACTIONS = _DIRECTIVE_VERBS + (
    "apply", "restyle", "style", "lock", "unlock", "save", "reset", "set", "switch",
    "hide", "reorder", "rearrange", "organize", "organise", "customize", "customise",
    "pin", "unpin", "enable", "disable",
)
_APP_CONTROL_STRONG_SURFACES = (
    "command center", "dashboard layout", "layout", "layouts", "board", "boards",
    "theme", "themes", "color scheme", "colour scheme", "dark mode", "light mode",
    "sidebar", "navigation", "nav", "watchlist", "columns", "column", "zones", "zone",
    "preset", "presets",
)
_APP_CONTROL_CODE_ONLY = (
    "react", "tsx", "typescript", "source code", "the source", "edit the source",
    "new widget kind", "new kind of widget", "new widget type", "new kind",
    "renderer", "dependency", "codebase", "implementation", "bug", "compile",
    "refactor", "backend", "frontend", "unit test", "unit tests",
)
_APP_CONTROL_DASHBOARD_RE = re.compile(
    r"\b(my|the|this|active|current)\s+(command center|dashboard)\b", re.IGNORECASE,
)
_APP_CONTROL_FOLLOW_UP_RE = re.compile(
    r"^(save|keep|store|name|call)\s+(this|it|that)(\s+as\s+.+)?[.!]?$", re.IGNORECASE
)
# The product's OWN inline-block vocabulary names a RESPONSE deliverable, not a
# workspace edit. "Build … return it as one interactive block" authors HTML
# inside the answer (ADR-052). Without this, the word "file" in "single-file"
# matched a software object and the turn was routed down the code-workspace path
# it never needed (repo map + code-index slice before the first model call).
_RESPONSE_BLOCK_RE = re.compile(
    r"\b(?:return|output|render|deliver|give|show|display|put)\b[^.\n]{0,80}"
    r"\b(?:interactive|response|inline)\s+block\b"
    r"|\b(?:return|output|deliver)\b[^.\n]{0,40}\bas\s+(?:an?|one)\s+(?:[\w-]+\s+){0,2}block\b",
    re.IGNORECASE,
)
# The same deliverable named without the block vocabulary: "a self-contained
# HTML document", "return it as a single ```html code fence", "inline SVG",
# "mini-app". Without this, "single-file HTML" supplied the software object
# `file` and the turn went down the code-workspace path (repo map + code-index
# slice, then a diff) instead of authoring the app in the answer (ADR-052).
_INLINE_APP_RE = re.compile(
    r"\b(?:self-contained|standalone)\b[^.\n]{0,50}"
    r"\b(?:html|document|web\s?page|app|widget|visuali[sz]ation)\b"
    r"|\b(?:single[- ]file|one[- ]file)\b[^.\n]{0,40}"
    r"\b(?:html|document|web\s?page|app|widget|visuali[sz]ation)\b"
    r"|\b(?:single|one|a)\b[^.\n]{0,30}\b(?:html|svg)\b[^.\n]{0,30}\b(?:code\s+)?fence\b"
    r"|\bmini[- ]?app\b",
    re.IGNORECASE,
)
# A turn that is really about the PRODUCT's code keeps the code profile even if
# it mentions HTML/SVG: "add inline SVG support to the chart component".
_INLINE_APP_GUARD = (
    "renderer", "component", "implementation", "source code", "codebase",
    "dependency", "unit test", "unit tests", "block type", "the source",
    "desktop", "install", "installer", "binary", "executable", "repo",
    "repository", "deploy", "compile",
)



# A bare quant/analysis verb at the START of the turn ("backtest my strategy",
# "simulate this portfolio", "analyse the drawdown") is DATA work even without a
# directive verb. The native quant engine and the analysis sandbox serve it;
# without this rule the turn fell to `not_code` and the model had no route to the
# engine — the live "do a backtest → it refuses" failure.
_LEADING_DATA_WORK_RE = re.compile(
    r"^(?:please\s+|can you\s+|could you\s+|would you\s+|help me\s+"
    r"|i want you to\s+|i need you to\s+)?"
    r"(?:(?:do|perform|run)\s+(?:me\s+)?(?:a|an|the)\s+)?"
    r"(backtest|simulate|analy[sz]e|optimize|optimise|stress[- ]test|"
    r"walk[- ]forward|monte[- ]carlo)\b",
    re.IGNORECASE,
)


# The product's OWN code/source. A bare "changes" is too generic for
# `_SOFTWARE_OBJECTS` (it would catch "market changes"), so the change verb and
# an explicit target are required together. "make changes in eclipse" otherwise
# fell to `not_code` and the turn had no write surface at all.
_SELF_EDIT_RE = re.compile(
    r"\b(?:in|to|into)\s+(?:the\s+)?eclipse\b"
    r"|\beclipse(?:'s)?\s+(?:code|source|app|ui)\b"
    r"|\b(?:the\s+)?(?:codebase|source code)\b",
    re.IGNORECASE,
)
_CHANGE_VERBS = (
    "change", "changes", "changed", "modify", "modifies", "modifying",
    "edit", "edits", "editing", "update", "updates", "updating",
)


@dataclass(frozen=True)
class CodeIntent:
    """The classifier's verdict. `confidence` is never a float and never shown."""

    verdict: IntentVerdict
    confidence: Confidence
    reason: str
    signals: tuple[str, ...]


def _has_word(text: str, words: tuple[str, ...]) -> bool:
    lowered = text.casefold()
    for word in words:
        if " " in word:
            if word in lowered:
                return True
        elif re.search(rf"(^|[^a-z0-9]){re.escape(word)}([^a-z0-9]|$)", lowered):
            return True
    return False


def _matched_terms(text: str, words: tuple[str, ...]) -> set[str]:
    """The set of dictionary terms that occur in `text` (whole-word)."""
    lowered = text.casefold()
    found: set[str] = set()
    for word in words:
        if " " in word:
            if word in lowered:
                found.add(word)
        elif re.search(rf"(^|[^a-z0-9]){re.escape(word)}([^a-z0-9]|$)", lowered):
            found.add(word)
    return found


def _has_directive_and_object(clause: str) -> bool:
    """A directive verb and a software object in the SAME clause.

    The object must be a word the directive does NOT already supply. Several
    terms are both a verb and a noun ("test", "build", "run", "check"); without
    this guard "test the market" matched `test` as both and misread a finance
    question as a code change.
    """
    verbs = _matched_terms(clause, _DIRECTIVE_VERBS)
    if not verbs:
        return False
    objects = _matched_terms(clause, _SOFTWARE_OBJECTS)
    return bool(objects - verbs)


def _has_data_work(clause: str) -> bool:
    """Data work in ONE clause: a data verb + a data object (or distinctive
    phrase); or a distinctive phrase + any directive verb ("run a Monte Carlo").
    A bare data verb with no object ("clean it up") is too vague — `not_code`.
    """
    verbs = _matched_terms(clause, _DATA_VERBS)
    if verbs and (
        _matched_terms(clause, _DATA_OBJECTS)
        or _matched_terms(clause, _DATA_PHRASES)
    ):
        return True
    return bool(
        _matched_terms(clause, _DATA_PHRASES)
        and _matched_terms(clause, _DIRECTIVE_VERBS)
    )


def _last_user_turn(history: Optional[list[dict]]) -> Optional[str]:
    if not history:
        return None
    for turn in reversed(history):
        if not isinstance(turn, dict):
            continue
        if turn.get("role") != "user":
            continue
        content = turn.get("content")
        if isinstance(content, str) and content.strip():
            return content
    return None


def _looks_like_app_control(text: str) -> bool:
    lowered = text.casefold()
    if _has_word(text, _APP_CONTROL_CODE_ONLY):
        return False
    has_dashboard = bool(_APP_CONTROL_DASHBOARD_RE.search(lowered))
    has_surface = has_dashboard or _has_word(text, _APP_CONTROL_STRONG_SURFACES)
    if not has_surface and "page" in lowered:
        has_surface = _has_word(text, ("nav", "navigation", "sidebar", "called"))
    return has_surface and _has_word(text, _APP_CONTROL_ACTIONS)


def _is_question(text: str) -> bool:
    lowered = text.casefold().strip()
    if lowered.endswith("?"):
        return True
    # An opener only counts at the START of the turn (or right after a clause
    # boundary): "where it breaks" inside a statement must not turn a pasted path
    # into a question.
    for clause in _CLAUSE_SPLIT_RE.split(lowered):
        head = clause.strip()
        if not head:
            continue
        if any(head.startswith(opener) for opener in _QUESTION_OPENERS):
            return True
        break  # only the first non-empty clause decides the opener
    return False


def _verdict(
    verdict: IntentVerdict,
    confidence: Confidence,
    reason: str,
    signals: tuple[str, ...],
) -> CodeIntent:
    return CodeIntent(verdict=verdict, confidence=confidence, reason=reason, signals=signals)


# Pure mathematical / symbolic-calculus requests must not be hijacked into
# `code_question` / `code_change` just because they contain words like
# "function", "variable", "method", or "chart" (e.g. "find the derivative of
# the function f(x) = x^3 + 2x"). Explicit repository/code anchors override.
_MATH_REQUEST_RE = re.compile(
    r"(?:\b(?:derivative|differentiate|integral|integrate|antiderivative|"
    r"eigenvalue|eigenvector|determinant|polynomial|quadratic|cubic|"
    r"trigonometry|calculus|algebra|inequality|asymptote|inflection|"
    r"taylor\s+series|maclaurin|laplace|fourier|system\s+of\s+equations|"
    r"equations?|roots?\s+of|solve\s+for|limit\s+as|factor(?:ize|ise)?)\b|"
    r"\b(?:f|g|h|y)\s*\(\s*[a-z](?:\s*,\s*[a-z])?\s*\)\s*=|"
    r"\bd[a-z]/d[a-z]\b|\bd/d[a-z]\b)",
    re.IGNORECASE,
)
_MATH_CODE_ANCHORS = (
    "codebase", "repository", "repo", "source code", "unit test", "integration test",
    "typescript", "javascript", "nextjs", "next.js", "react", "component",
    "endpoint", "route", "handler", "middleware", "file", "files", "bug",
    "refactor", "pull request", "commit", "git", "module", "class", "script",
)


def classify_code_request(
    query: str, history: Optional[list[dict]] = None,
) -> CodeIntent:
    """Decide whether a chat turn is a request to CHANGE software.

    Rules (deterministic, no model call):
      * a directive verb + a software object in the SAME clause
      * a pasted path or a stack trace
      * data work (a data verb + a data object) ⇒ `data_task`, which activates
        the analysis sandbox on the ordinary finance surface — additive
      * a follow-up ("do it") whose PREVIOUS user turn was `code_change` or
        `data_task`
      * a question ("how would you…", "what's wrong with…") ⇒ `code_question`
    """
    text = (query or "").strip()
    if not text:
        return _verdict("not_code", "certain", "The turn was empty.", ("empty",))

    # Pure math requests ("what is the derivative of the function f(x) = x^2?",
    # "find the roots of the function...") carry math terms alongside overloaded
    # words like "function" or "variable". Keep them on `data_task` unless an
    # explicit repository/code anchor or file path is present.
    if (
        _MATH_REQUEST_RE.search(text)
        and not _has_word(text, _MATH_CODE_ANCHORS)
        and not _PATH_RE.search(text)
        and not _STACK_TRACE_RE.search(text)
    ):
        return _verdict(
            "data_task", "likely",
            "The turn asks for mathematical computation or visualization.",
            ("math_task",),
        )

    # A question about code is read-only — checked FIRST, so a question that
    # merely mentions a path or a verb is not mistaken for a change.
    if _is_question(text):
        if _has_word(text, _SOFTWARE_OBJECTS) or _PATH_RE.search(text):
            return _verdict(
                "code_question", "likely",
                "The turn asks about code, so the answer may read it.",
                ("question", "software_object"),
            )
        return _verdict("not_code", "certain", "The turn is a question, not a request to change software.", ("question",))

    # A pasted path or a stack trace is an unambiguous change request.
    if _STACK_TRACE_RE.search(text):
        return _verdict(
            "code_change", "certain",
            "The turn pastes an error trace, so something needs changing.",
            ("stack_trace",),
        )
    if _PATH_RE.search(text):
        return _verdict(
            "code_change", "certain",
            "The turn names a project path, so a change is likely wanted.",
            ("pasted_path",),
        )

    if _looks_like_app_control(text):
        return _verdict(
            "app_control", "certain",
            "The turn controls an Eclipse app surface, so the SDK tools serve it.",
            ("app_control", "app_surface"),
        )

    # An explicit request to change Eclipse's own code/source. The pair (change
    # verb + self target) keeps generic "market changes" on the finance path.
    if _SELF_EDIT_RE.search(text) and _has_word(text, _CHANGE_VERBS):
        return _verdict(
            "code_change", "certain",
            "The turn asks to change Eclipse's own code, so the code profile serves it.",
            ("self_edit", "change_verb"),
        )

    if _APP_CONTROL_FOLLOW_UP_RE.match(text.strip()):
        previous = _last_user_turn(history)
        if previous:
            prior = classify_code_request(previous, history=_history_before(history))
            if prior.verdict == "app_control":
                return _verdict(
                    "app_control", "likely",
                    "This continues an earlier request to control an Eclipse app surface.",
                    ("follow_up", "app_control"),
                )

    # An inline RESPONSE block ("build … return it as one interactive block") is
    # authored inside the answer, not written into the workspace. This must be
    # decided before the directive+software-object rule: "single-file" otherwise
    # supplies the object `file` and the turn is narrowed to the code profile.
    if _RESPONSE_BLOCK_RE.search(text):
        return _verdict(
            "data_task", "likely",
            "The turn asks for an inline response block, a content deliverable.",
            ("response_block",),
        )

    # The same inline deliverable named as a document/fence/app. Decided BEFORE
    # the directive+software-object rule so "single-file HTML" does not supply
    # the software object `file`. A turn that names the product's own code
    # (renderer/component/codebase) is excluded and keeps the code profile.
    if _INLINE_APP_RE.search(text) and not _has_word(text, _INLINE_APP_GUARD):
        return _verdict(
            "data_task", "likely",
            "The turn asks for a self-contained inline app/visual, a content deliverable.",
            ("inline_app",),
        )

    clauses = [c for c in _CLAUSE_SPLIT_RE.split(text) if c.strip()]

    # A READ-ONLY directive ("read the codebase", "show me the route") is a code
    # QUESTION, not a change. Least privilege: it gets `plan_only`, never write.
    # A write directive paired with an object in ANY clause, a strong acquire
    # verb, a symptom or a "bug" keeps the change path.
    has_write_intent = any(
        _has_word(clause, _WRITE_VERBS)
        and (
            _has_word(clause, _SOFTWARE_OBJECTS)
            or _has_word(clause, _DOC_OBJECTS)
        )
        for clause in clauses
    ) or any(_matched_terms(clause, _STRONG_ACQUIRE_VERBS) for clause in clauses)
    if (
        not has_write_intent
        and not _has_word(text, _SYMPTOMS)
        and not _has_word(text, ("bug", "bugs"))
    ):
        for clause in clauses:
            if (
                _has_word(clause, _READ_ONLY_VERBS)
                and (
                    _has_word(clause, _SOFTWARE_OBJECTS)
                    or _has_word(clause, _DOC_OBJECTS)
                )
            ):
                return _verdict(
                    "code_question", "likely",
                    "The turn asks to read code, not to change it.",
                    ("read_only", "software_object"),
                )

    # A directive + software object in the SAME clause.
    for clause in clauses:
        if _has_directive_and_object(clause):
            return _verdict(
                "code_change", "certain",
                "The turn asks for a software change.",
                ("directive+software_object",),
            )

    # A directive + a project document ("update the README", "update the docs").
    for clause in clauses:
        if _has_word(clause, _DIRECTIVE_VERBS) and _has_word(clause, _DOC_OBJECTS):
            return _verdict(
                "code_change", "certain",
                "The turn asks to change a project document.",
                ("directive+doc_object",),
            )

    # A bare STRONG acquisition verb ("install blender", "uninstall foo") is
    # itself a code change — there is no finance reading of "install X". Weaker
    # acquisition words ("download", "set up") still need a software object, so
    # "download the prices" keeps routing to `data_task`.
    for clause in clauses:
        if _matched_terms(clause, _STRONG_ACQUIRE_VERBS):
            return _verdict(
                "code_change", "likely",
                "The turn asks to install or remove software.",
                ("acquire",),
            )

    # A reported symptom with a software object or a path ("the app crashes when
    # I click"). A symptom alone ("the market crashed") is not a code request.
    # A NAMED error/exception ("it says TypeError on line 5") is itself enough:
    # it can only come from running software.
    if (_has_word(text, _SYMPTOMS) and (
            _has_word(text, _SOFTWARE_OBJECTS) or _PATH_RE.search(text))) \
            or _NAMED_ERROR_RE.search(text):
        return _verdict(
            "code_change", "likely",
            "The turn reports something broken in software.",
            ("symptom",),
        )

    # A bare quant/analysis verb at the START is DATA work even with no directive
    # verb or object ("backtest my strategy"). The native engine and sandbox
    # serve it; `not_code` here is what left the model with no route at all.
    if _LEADING_DATA_WORK_RE.search(text):
        return _verdict(
            "data_task", "certain",
            "The turn asks for quantitative work, so the analysis sandbox is available.",
            ("data_work", "leading_verb"),
        )

    # Data work — extracting, scraping, cleaning, transforming, computing. The
    # verdict does NOT widen the tool surface: it activates the analysis sandbox
    # for the turn, so Eclipse can construct the result instead of refusing.
    for clause in clauses:
        if _has_data_work(clause):
            return _verdict(
                "data_task", "certain",
                "The turn asks for work on data, so the analysis sandbox is available.",
                ("data_work",),
            )

    # A follow-up to a prior coding or data turn. The previous USER turn is
    # classified recursively (bounded depth) so a chain of "do it" stays correct.
    if _has_word(text, _FOLLOW_UPS):
        previous = _last_user_turn(history)
        if previous:
            prior = classify_code_request(previous, history=_history_before(history))
            if prior.verdict == "code_change":
                return _verdict(
                    "code_change", "likely",
                    "This continues an earlier request to change software.",
                    ("follow_up",),
                )
            if prior.verdict == "data_task":
                return _verdict(
                    "data_task", "likely",
                    "This continues an earlier request to work on data.",
                    ("follow_up",),
                )
            if prior.verdict == "app_control":
                return _verdict(
                    "app_control", "likely",
                    "This continues an earlier request to control an Eclipse app surface.",
                    ("follow_up", "app_control"),
                )
        return _verdict("not_code", "certain", "The turn alone does not ask to change software.", ("follow_up",))

    return _verdict(
        "not_code", "certain",
        "The turn is ambiguous or not about software, so it stays on the ordinary path.",
        ("ambiguous",),
    )


def _history_before(history: Optional[list[dict]]) -> Optional[list[dict]]:
    """The history with its LAST user turn removed, so a follow-up chain is bounded."""
    if not history:
        return None
    for index in range(len(history) - 1, -1, -1):
        turn = history[index]
        if isinstance(turn, dict) and turn.get("role") == "user":
            return list(history[:index])
    return None


__all__ = ["CodeIntent", "IntentVerdict", "classify_code_request"]
