"""Universal model provider factory.

Goal: connect EVERY model the operator has a key for, without hard-coding a
vendor into the agent runtime. Two mechanisms cover the field:

  1. Native LangChain integrations for first-party APIs (Anthropic, Google
     Gemini, Mistral, Groq, AWS Bedrock, Cohere, ...).
  2. The OpenAI-compatible protocol for everything else — Ollama, LM Studio,
     vLLM, OpenRouter, DeepSeek, xAI, Perplexity, Together, Fireworks, and any
     custom base URL. This one path alone reaches most hosted + local models.

The catalog is data, not branches: `PROVIDER_CATALOG` declares each provider's
LangChain class, its default base URL, model, and which env var holds its key.
Adding a provider is an entry here plus a requirements line.

Credentials are passed in per run (resolved by the TS vault) — this service
never reads env for secrets except as an explicit fallback.
"""

from __future__ import annotations

import os
import re
import uuid
from dataclasses import dataclass
from typing import Any, Optional

from .schemas import ModelSettings

# ── Privacy mode: the ONE place a model call is allowed to leave this machine ──
# `ECLIPSE_PRIVACY=local-models` refuses any provider whose endpoint is not
# loopback, before a request is built. This is the authoritative check: every
# agent run, job, automation and vision fallback constructs its model here, so a
# cloud provider cannot be reached by another code path that forgot to ask.
# See `docs/data-and-privacy.md` and `src/lib/privacy.ts` (the UI-side mirror).
_LOCAL_PRIVACY_VALUES = {
    "local-models", "local_models", "local", "local-only", "local_only",
    "no-cloud", "nocloud",
}
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"}

# A process-stable fallback for gateways that require a session id when a
# caller did not supply one (OpenCode Go). Per-conversation ids are better for
# cache routing and are passed through `ModelSettings.session_id` by the TS
# front door; this only prevents a hard 400 on a sessionless utility call.
_SESSION_FALLBACK = str(uuid.uuid4())


def privacy_local_models() -> bool:
    return (os.environ.get("ECLIPSE_PRIVACY", "").strip().lower() in _LOCAL_PRIVACY_VALUES)


def _is_loopback_url(base_url: Optional[str]) -> bool:
    if not base_url:
        return False
    try:
        from urllib.parse import urlparse

        host = (urlparse(base_url).hostname or "").lower()
    except Exception:  # noqa: BLE001 - an unparsable URL is not local
        return False
    return host in _LOOPBACK_HOSTS


@dataclass(frozen=True)
class ProviderSpec:
    id: str
    label: str
    # LangChain integration family:
    #   "openai"    -> langchain_openai.ChatOpenAI (also all compatible endpoints)
    #   "anthropic" -> langchain_anthropic.ChatAnthropic
    #   "google"    -> langchain_google_genai.ChatGoogleGenerativeAI
    #   "mistral"   -> langchain_mistralai.ChatMistralAI
    #   "groq"      -> langchain_groq.ChatGroq
    kind: str
    default_base_url: Optional[str] = None
    default_model: str = ""
    env_var: Optional[str] = None
    keyless: bool = False
    # OpenAI-compatible endpoints beyond the first-party ones.
    openai_compatible: bool = False
    # True when the provider can enumerate its models on demand (a local server
    # lists its installed models; a hosted API or router lists its live
    # catalog). The UI offers a "Discover" probe for these, and the result is
    # merged into the picker (and cached) so the operator sees the real,
    # current model ids — never only the declared sample. False = the declared
    # list is the whole story.
    dynamic_discovery: bool = False
    # Header that must carry a stable per-conversation id. OpenCode Go rejects
    # requests without `x-opencode-session` (HTTP 400 MissingSessionID).
    session_header: Optional[str] = None
    # The provider's conservative context window (tokens), or None when it is
    # genuinely unknown. This is the FALLBACK when no model-specific value
    # applies. Where a provider's models vary widely this is a conservative
    # FLOOR, not a best-case maximum — see the provenance comment on each row.
    context_window: Optional[int] = None
    # Wire protocol this row speaks by default: "chat" (chat-completions) or
    # "responses" (the native OpenAI Responses API). A run may override it with
    # `ModelSettings.api_style`.
    api_style: str = "chat"
    # True when the credential is a subscription OAuth token rather than an API
    # key. Declared for the catalog; subscription sign-in itself is decision-gated.
    subscription: bool = False


# ─── Catalog ─────────────────────────────────────────────────────────────────
# Model IDs are sensible defaults; the operator's saved config wins. "all models
# that exist" is reached through the openai-compatible rows, which accept ANY
# base URL + model id.
#
# `context_window` values are DECLARED, CONSERVATIVE FLOORS from each provider's
# published model documentation, never a best-case maximum. A provider row whose
# hosted models vary widely (a router, or a local server) is left `None` on
# purpose — the runtime then falls back to the conservative history ceiling
# instead of inventing a number (see `resolve_context_window`). Provenance for
# each value is in the trailing comment.
PROVIDER_CATALOG: dict[str, ProviderSpec] = {
    # OpenAI current text models are 128k; the older gpt-3.5-turbo is 16k. The
    # provider row is the floor for an unrecognised OpenAI model.
    "openai": ProviderSpec("openai", "OpenAI", "openai", "https://api.openai.com/v1", "gpt-4o-mini", "OPENAI_API_KEY", openai_compatible=True, dynamic_discovery=True, context_window=128_000),
    # Anthropic Claude 3.x text models are 200k.
    "anthropic": ProviderSpec("anthropic", "Anthropic", "anthropic", "https://api.anthropic.com", "claude-3-5-sonnet-latest", "ANTHROPIC_API_KEY", dynamic_discovery=True, context_window=200_000),
    # Gemini 1.5/2.0 are 1M input tokens.
    "google": ProviderSpec("google", "Google Gemini", "google", None, "gemini-2.0-flash", "GEMINI_API_KEY", dynamic_discovery=True, context_window=1_000_000),
    # Mistral model windows vary (7B is 32k, Large is 128k); the row is the 32k
    # floor, with a model-specific 128k for the large family below.
    "mistral": ProviderSpec("mistral", "Mistral", "mistral", "https://api.mistral.ai/v1", "mistral-large-latest", "MISTRAL_API_KEY", openai_compatible=True, dynamic_discovery=True, context_window=32_000),
    # Groq hosts many small 8k models; the row is that floor, with a 128k
    # model-specific value for the Llama-3.3 family below.
    "groq": ProviderSpec("groq", "Groq", "groq", "https://api.groq.com/openai/v1", "llama-3.3-70b-versatile", "GROQ_API_KEY", openai_compatible=True, dynamic_discovery=True, context_window=8_192),
    # Local servers: the window is chosen by the operator's loaded model, which
    # the runtime cannot know. Unknown stays unknown (conservative ceiling).
    "ollama": ProviderSpec("ollama", "Ollama (local)", "openai", "http://localhost:11434/v1", "llama3.1", "OLLAMA_BASE_URL", keyless=True, openai_compatible=True, dynamic_discovery=True),
    # Ollama's hosted models (no local server). Direct cloud access is keyed; the
    # local endpoint above stays keyless.
    "ollama-cloud": ProviderSpec("ollama-cloud", "Ollama Cloud", "openai", "https://ollama.com/v1", "gemma4:31b", "OLLAMA_API_KEY", openai_compatible=True, dynamic_discovery=True),
    "lmstudio": ProviderSpec("lmstudio", "LM Studio (local)", "openai", "http://localhost:1234/v1", "local-model", keyless=True, openai_compatible=True, dynamic_discovery=True),
    # DeepSeek V3 chat models are 64k.
    "deepseek": ProviderSpec("deepseek", "DeepSeek", "openai", "https://api.deepseek.com/v1", "deepseek-chat", "DEEPSEEK_API_KEY", openai_compatible=True, dynamic_discovery=True, context_window=64_000),
    # Grok 2 is 131k.
    "xai": ProviderSpec("xai", "xAI (Grok)", "openai", "https://api.x.ai/v1", "grok-2-latest", "XAI_API_KEY", openai_compatible=True, dynamic_discovery=True, context_window=131_072),
    # A router fronts models with wildly different windows. Do not guess.
    "openrouter": ProviderSpec("openrouter", "OpenRouter", "openai", "https://openrouter.ai/api/v1", "openai/gpt-4o-mini", "OPENROUTER_API_KEY", openai_compatible=True, dynamic_discovery=True),
    # OpenCode Console gateway. Chat goes through its OpenAI-compatible endpoint
    # (`…/inference/openai/v1`); the catalog is published one level up
    # (`…/inference/v1/models`), which the OpenCode adapter probes directly. Its
    # hosted models vary widely, so the window stays unknown.
    "opencode": ProviderSpec("opencode", "OpenCode Zen", "openai", "https://opencode.ai/inference/openai/v1", "glm-5.3", "OPENCODE_API_KEY", openai_compatible=True, dynamic_discovery=True, session_header="x-opencode-session"),
    # OpenCode Go is the subscription gateway: same Console key, different base
    # URL. Sending a Go key to the Zen base bills it as pay-as-you-go, which is
    # why Go gets its own row (and its own TS preset).
    "opencode-go": ProviderSpec("opencode-go", "OpenCode Go", "openai", "https://opencode.ai/inference/go/openai/v1", "deepseek-v4.1-flash", "OPENCODE_GO_API_KEY", openai_compatible=True, dynamic_discovery=True, session_header="x-opencode-session"),
    # Together/Fireworks host many model families of different sizes. Only the
    # known Llama-3.3 entry is declared (below); the row is left unknown.
    "together": ProviderSpec("together", "Together AI", "openai", "https://api.together.xyz/v1", "meta-llama/Llama-3.3-70B-Instruct-Turbo", "TOGETHER_API_KEY", openai_compatible=True, dynamic_discovery=True),
    # Perplexity sonar is ~128k.
    "perplexity": ProviderSpec("perplexity", "Perplexity", "openai", "https://api.perplexity.ai", "sonar", "PERPLEXITY_API_KEY", openai_compatible=True, dynamic_discovery=True, context_window=128_000),
    "fireworks": ProviderSpec("fireworks", "Fireworks AI", "openai", "https://api.fireworks.ai/inference/v1", "accounts/fireworks/models/llama-v3p3-70b-instruct", "FIREWORKS_API_KEY", openai_compatible=True, dynamic_discovery=True),
    # Any endpoint not listed: give a base URL and a model id.
    "custom": ProviderSpec("custom", "Custom (OpenAI-compatible)", "openai", None, "", keyless=True, openai_compatible=True, dynamic_discovery=True),
}


# Declared, known model ids per provider, for the settings picker. This is a
# convenience list, never an allowlist — the operator may always type a model id
# the catalog does not know (the OpenAI-compatible path accepts any). Kept here,
# beside the context windows, so the UI never keeps a second, drifting copy.
PROVIDER_MODELS: dict[str, list[str]] = {
    # Ordered NEWEST FIRST. This is the offline seed for the picker; a live
    # "Discover" probe replaces it with the provider's own list.
    "openai": ["gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-4.1", "gpt-4.1-mini", "gpt-4o", "gpt-4o-mini"],
    "anthropic": [
        "claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5", "claude-sonnet-4",
        "claude-3-5-sonnet-latest", "claude-3-5-haiku-latest",
    ],
    "google": [
        "gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite",
        "gemini-2.0-flash", "gemini-2.0-flash-lite",
    ],
    "mistral": ["mistral-large-latest", "mistral-medium-latest", "mistral-small-latest", "codestral-latest"],
    "groq": [
        "openai/gpt-oss-120b", "openai/gpt-oss-20b", "llama-3.3-70b-versatile",
        "llama-3.1-8b-instant", "gemma2-9b-it", "mixtral-8x7b-32768",
    ],
    "deepseek": ["deepseek-reasoner", "deepseek-chat"],
    "xai": ["grok-4", "grok-3", "grok-3-mini", "grok-2-latest"],
    "perplexity": ["sonar-deep-research", "sonar-reasoning-pro", "sonar-reasoning", "sonar-pro", "sonar"],
    "together": [
        "meta-llama/Llama-3.3-70B-Instruct-Turbo",
        "meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo",
        "mistralai/Mixtral-8x7B-Instruct-v0.1",
    ],
    "fireworks": [
        "accounts/fireworks/models/llama-v3p3-70b-instruct",
        "accounts/fireworks/models/llama-v3p1-8b-instruct",
        "accounts/fireworks/models/mixtral-8x7b-instruct",
    ],
    # Local servers and routers list models at runtime; the operator supplies the
    # id. The declared lists include the common open-weight VISION models so the
    # vision subsystem can find a local VLM without a discovery round-trip; the
    # list is a convenience, never an allowlist.
    "ollama": ["qwen3", "gemma3", "llama3.2", "llama3.1", "qwen2.5", "qwen2.5-vl", "llava", "llava-llama3", "minicpm-v", "moondream", "mistral", "phi3"],
    "lmstudio": ["local-model", "qwen2.5-vl", "gemma-3", "llava"],
    "openrouter": [
        "openai/gpt-5", "anthropic/claude-sonnet-4.5", "google/gemini-2.5-pro",
        "deepseek/deepseek-chat-v3.1", "meta-llama/llama-3.3-70b-instruct",
        "qwen/qwen2.5-vl-72b-instruct", "openai/gpt-4o-mini",
    ],
    # OpenCode Console models served on its OpenAI-compatible chat endpoint
    # (newest first). Models on the responses/Anthropic/Google endpoints are not
    # listed here because this app speaks chat-completions; discovery still
    # reports the gateway's full catalog.
    "opencode": [
        "kimi-k3", "kimi-k2.7-code", "kimi-k2.6", "kimi-k2.5",
        "qwen3.8-max", "glm-5.3", "glm-5.2", "glm-5.1", "deepseek-v4-pro",
        "minimax-m3", "mistral-large-4", "big-pickle",
        "glm-5.3-flash-free", "deepseek-v4.1-flash-free", "nemotron-3-ultra-free",
    ],
    # OpenCode Go subscription catalog. DeepSeek V4.1 Flash leads so the default
    # model is never Kimi (which burns Go quota faster). Dynamic discovery
    # replaces/extends this with the gateway's live list.
    "opencode-go": [
        "deepseek-v4.1-flash", "deepseek-v4.1-flash-fast", "deepseek-v4-pro",
        "glm-5.4", "glm-5.3", "glm-5.3-fast", "glm-5.3-flash",
        "grok-4.7", "gpt-6-luna", "gpt-6-luna-decision", "gpt-5.6-luna",
        "claude-haiku-5-5", "kimi-k3.1-pro", "kimi-k3.1-pro-fast", "kimi-k3",
        "mimo-v2.6-flash", "mimo-v2.6-pro", "minimax-m4", "minimax-m3.1-flash",
        "minimax-m3", "qwen4-max", "qwen3.8-flash", "qwen3.8-max", "qwen3.7-plus",
        "gemini-4-argon", "hy4", "hy4-flash", "longcat-2.5", "step-5",
        "jev-1.16", "jev-1.14", "gemini-decision-2", "gemini-decision-1",
    ],
}


# Model-specific windows. Keyed by provider id, then by a lowercase model
# SUBSTRING; a longer substring wins over a shorter one (so `gpt-4o-mini-…`
# matches `gpt-4o-mini`, not just `gpt-4o`). Only documented families are listed
# — an unlisted model falls back to the provider row, then to unknown.
MODEL_CONTEXT_WINDOWS: dict[str, dict[str, int]] = {
    "openai": {
        "gpt-4o": 128_000,       # gpt-4o / gpt-4o-mini: 128k input
        "gpt-4.1": 128_000,
        "gpt-3.5-turbo": 16_385,
    },
    "anthropic": {
        "claude-3": 200_000,     # Claude 3.x family: 200k
        "claude-4": 200_000,
    },
    "google": {
        "gemini-2.0": 1_000_000,
        "gemini-1.5": 1_000_000,
    },
    "mistral": {
        "mistral-large": 128_000,
    },
    "groq": {
        "llama-3.3-70b": 128_000,
        "llama-3.1-70b": 128_000,
    },
    "deepseek": {
        "deepseek-chat": 64_000,
        "deepseek-reasoner": 64_000,
        "deepseek-v4": 128_000,
    },
    "opencode-go": {
        # DeepSeek V4.x Flash on the OpenCode Go route advertises a 1M-token
        # context window; keep the old 128k only as the fallback for rows that
        # do not match this family.
        "deepseek-v4": 1_000_000,
        "kimi-k3": 128_000,
        "qwen3": 128_000,
        "glm-5": 128_000,
        "nemotron-3": 128_000,
    },
    "xai": {
        "grok-2": 131_072,
        "grok-3": 131_072,
    },
    "together": {
        "llama-3.3": 128_000,
    },
    "fireworks": {
        "llama-v3p3": 131_072,
    },
}


def resolve_context_window(provider: str, model: str) -> Optional[int]:
    """The declared context window for a provider+model, or None when unknown.

    Pure and deterministic — no network call. Resolution order:

    1. a model-specific declared window (`MODEL_CONTEXT_WINDOWS`), longest
       matching substring wins;
    2. the provider's declared window (`ProviderSpec.context_window`);
    3. `None` — never a fabricated number.

    A `None` result must be treated as unknown by the caller: the budget falls
    back to the conservative history ceiling and every surface reports "unknown".
    """
    provider_models = MODEL_CONTEXT_WINDOWS.get((provider or "").lower())
    if provider_models and model:
        needle = model.lower()
        best_substring = ""
        best_window: Optional[int] = None
        for substring, window in provider_models.items():
            if substring in needle and len(substring) > len(best_substring):
                best_substring = substring
                best_window = window
        if best_window is not None:
            return best_window
    spec = PROVIDER_CATALOG.get(provider)
    if spec is not None and spec.context_window is not None:
        return spec.context_window
    return None


# Bounded message patterns for a provider's native context-length rejection.
# Matched ONLY after a structured signal, or when the message is specific enough
# that an unrelated error cannot be mistaken for overflow. Deliberately does NOT
# match "rate limit", "timeout", "unauthorized", "quota" or "429".
_OVERFLOW_CODE_HINTS = frozenset({
    "context_length_exceeded",
    "contextlengthexceeded",
    "context_window_exceeded",
    "string_above_max_length",
    "max_tokens_exceeded",
})

_OVERFLOW_MESSAGE_PATTERNS = (
    re.compile(r"maximum context length", re.IGNORECASE),
    re.compile(r"context (?:window|length)", re.IGNORECASE),
    re.compile(r"prompt is too long", re.IGNORECASE),
    re.compile(r"exceeds? the maximum number of tokens", re.IGNORECASE),
    re.compile(r"reduce the length of the messages", re.IGNORECASE),
    re.compile(r"too many tokens", re.IGNORECASE),
    re.compile(r"input token count.*exceeds", re.IGNORECASE),
)


def _structured_overflow_code(exc: BaseException) -> Optional[str]:
    """Best-effort read of a provider error's structured code, if any."""
    for attr in ("code", "error_code", "type"):
        value = getattr(exc, attr, None)
        if isinstance(value, str) and value:
            return value.lower()
    # OpenAI-compatible SDKs expose the parsed body on `.response`/`.body`.
    for attr in ("body", "response"):
        value = getattr(exc, attr, None)
        if isinstance(value, dict):
            nested = value.get("error")
            if isinstance(nested, dict) and isinstance(nested.get("code"), str):
                return nested["code"].lower()
            if isinstance(value.get("code"), str):
                return value["code"].lower()
    return None


def classify_context_overflow(exc: BaseException) -> bool:
    """True when a provider exception is a context-length rejection.

    Requires a SPECIFIC signal — a known structured error code, or a bounded
    message pattern that only a context-length error carries. An unrelated error
    (rate limit, timeout, auth, quota) returns False, so the generic classifier
    keeps its existing code. Pure; no network.
    """
    code = _structured_overflow_code(exc)
    if code and code in _OVERFLOW_CODE_HINTS:
        return True
    message = str(exc) or ""
    if not message:
        return False
    # A structured code that is present and is clearly something else means the
    # message alone must not override it.
    if code and any(hint in code for hint in ("rate", "auth", "permission", "timeout")):
        return False
    return any(pattern.search(message) for pattern in _OVERFLOW_MESSAGE_PATTERNS)


def context_overflow_error(
    provider: str, model: str, window: Optional[int], *, retried: bool = False,
) -> tuple[str, str]:
    """The honest `(code, message)` shown when overflow cannot be recovered.

    States what happened and the remedy — never a fabricated window, and it only
    claims a retry when one was actually attempted.
    """
    if window:
        detail = f"the resolved model {provider}/{model} has a {window}-token window"
    else:
        detail = f"the context window for {provider}/{model} is unknown to the runtime"
    if retried:
        action = (
            "The runtime trimmed the conversation history and retried once, but "
            "the request still did not fit."
        )
    else:
        action = "The conversation history could not be trimmed enough to fit."
    message = (
        f"The request exceeded the model's context window ({detail}). {action} "
        "Start a shorter conversation, or switch to a larger-context model."
    )
    return "CONTEXT_OVERFLOW", message


def _resolve_key(settings: ModelSettings, spec: ProviderSpec) -> Optional[str]:
    """Prefer the per-run key from the vault, then the env var, then a local default."""
    if settings.api_key:
        return settings.api_key
    if spec.env_var:
        env_value = os.environ.get(spec.env_var)
        if env_value:
            return env_value
    if spec.keyless:
        return "local"
    return None


def provider_has_credentials(provider_id: str) -> bool:
    """Whether a credential for `provider_id` is resolvable OUTSIDE the run.

    True for a keyless (local) provider, or a hosted provider whose declared env
    var holds a key. This lets a subsystem (notably vision) use a DIFFERENT
    provider's model as a fallback ONLY when the operator has actually supplied a
    credential for it — never routing to a provider the process holds no key for
    (ADR-H146 §31/§45).
    """
    spec = PROVIDER_CATALOG.get(provider_id or "")
    if spec is None:
        return False
    if spec.keyless:
        return True
    if spec.env_var and os.environ.get(spec.env_var):
        return True
    return False


def auth_header_overrides(settings: ModelSettings, api_key: Optional[str]) -> dict[str, str]:
    """The extra header a named custom connection needs, or `{}` for Bearer.

    Pure and deterministic. A standard Bearer endpoint returns `{}` so the SDK's
    normal `Authorization` path is untouched. For x-api-key / api-key / a custom
    header the key travels in exactly that header. An `authorization` header is
    always treated as Bearer (the SDK owns that header); a non-Bearer
    Authorization prefix is not supported by ChatOpenAI's public API.
    """
    header_name = (settings.api_key_header or "").strip()
    if not header_name or not api_key or header_name.lower() == "authorization":
        return {}
    return {header_name: f"{settings.api_key_prefix or ''}{api_key}"}


def build_chat_model(settings: ModelSettings) -> Any:
    """Construct a LangChain chat model for the requested provider.

    Raises ValueError with a structured reason when the provider is unknown or
    unconfigured — the caller maps that to PROVIDER_NOT_CONFIGURED.
    """
    spec = PROVIDER_CATALOG.get(settings.provider)
    if spec is None:
        raise ValueError(f"Unknown model provider '{settings.provider}'")

    # The app setting (sent per run) wins over the process env, so a user who
    # turns local-only off in Settings is not left blocked by a stale
    # ECLIPSE_PRIVACY the runtime inherited when it was spawned.
    privacy_mode = settings.privacy_mode or (
        "local-models" if privacy_local_models() else "off"
    )
    # Make the SAVED mode visible to vision/decisions, which run inside this same
    # request but do not receive the model settings payload. Only an explicit
    # payload value is recorded: a caller that omits the field must not overwrite
    # a saved choice with the env default.
    if settings.privacy_mode is not None:
        from .privacy import set_app_privacy_mode  # noqa: PLC0415 - avoids a cycle

        set_app_privacy_mode(settings.privacy_mode)
    if privacy_mode == "local-models":
        endpoint = settings.base_url or spec.default_base_url
        if not _is_loopback_url(endpoint):
            raise ValueError(
                "PRIVACY_LOCAL_MODELS_ONLY: local-only privacy mode is on "
                "(ECLIPSE_PRIVACY=local-models or the saved privacy setting) and "
                f"the configured provider '{settings.provider}' is remote. Turn it "
                "off in Settings > AI > Privacy, point the provider at a local "
                "server (Ollama / LM Studio), or unset ECLIPSE_PRIVACY."
            )

    api_key = _resolve_key(settings, spec)
    temperature = settings.temperature
    max_tokens = settings.max_tokens

    if spec.kind == "openai":
        from langchain_openai import ChatOpenAI

        base_url = settings.base_url or spec.default_base_url
        model = settings.model or spec.default_model
        if not base_url:
            raise ValueError(f"Provider '{spec.id}' requires a base URL")
        # An endpoint typed into settings is an outbound request carrying the
        # user's key: an IP literal inside the host/private network is refused.
        # Local servers stay allowed when the URL is loopback or local-only mode
        # is on; hostname resolution is opt-in (`BE_ENDPOINT_PINNING`).
        from .model_runtime.endpoint_guard import EndpointBlocked, validate_endpoint  # noqa: PLC0415

        try:
            base_url = validate_endpoint(
                base_url,
                # Private/loopback endpoints are allowed only for an explicit
                # local server (loopback URL) or local-only privacy mode; a
                # remote metadata/link-local endpoint is always refused.
                allow_private=(privacy_mode == "local-models" or _is_loopback_url(base_url)),
            )
        except EndpointBlocked as exc:
            raise ValueError(f"ENDPOINT_NOT_ALLOWED: {exc.message}") from exc
        if not model:
            raise ValueError(f"Provider '{spec.id}' requires a model id")
        if not api_key:
            if settings.key_status == "undelivered":
                raise ValueError(
                    f"Provider '{spec.id}' has a key saved in Settings but it was not "
                    "delivered to the agent runtime. Restart Eclipse so the runtime "
                    "reloads the saved key, then retry."
                )
            raise ValueError(f"Provider '{spec.id}' is not configured (missing API key)")
        kwargs: dict[str, Any] = {"model": model, "base_url": base_url, "api_key": api_key}
        # Native Responses API when the row (or the run) asks for it. This is the
        # same official endpoint, a different wire protocol: it accepts a
        # reasoning-effort dial and can return encrypted reasoning items.
        style = str(settings.api_style or spec.api_style or "chat").strip().lower()
        if style == "responses":
            kwargs["use_responses_api"] = True
            kwargs["output_version"] = "responses/v1"
            if settings.preserve_reasoning:
                kwargs["include"] = ["reasoning.encrypted_content"]
        # Only send reasoning_effort to native OpenAI reasoning models so
        # OpenAI-compatible gateways and non-reasoning models (gpt-4o-mini,
        # gpt-4.1, DeepSeek, Ollama, LM Studio, OpenRouter, etc.) don't 400.
        model_lower = model.lower()
        is_openai_reasoning = spec.id == "openai" and any(
            model_lower.startswith(prefix)
            for prefix in ("o1", "o3", "o4", "gpt-5")
        )
        if settings.reasoning_effort and is_openai_reasoning:
            effort = settings.reasoning_effort
            if effort == "very_high":
                effort = "high"
            kwargs["reasoning_effort"] = effort
        # W25: OpenAI-compatible prefix caching accepts a stable cache key. Only
        # send it to OpenAI itself by default so third-party / local compatible
        # gateways don't reject step 1 with 400/422; `step.py` still drops it
        # once and retries if rejected.
        if settings.prompt_cache_key and spec.id == "openai":
            extra = dict(kwargs.get("extra_body") or {})
            extra["prompt_cache_key"] = settings.prompt_cache_key
            kwargs["extra_body"] = extra
        # A named custom connection may present its key in x-api-key / api-key /
        # a custom header rather than Authorization. `default_headers` is the
        # only public LangChain hook for that. The real key goes in the chosen
        # header; the SDK's required api_key is a harmless placeholder so the
        # credential is not ALSO sent as a Bearer token to a gateway that
        # rejects it.
        request_headers: dict[str, str] = {}
        if spec.session_header:
            request_headers[spec.session_header] = (
                (settings.session_id or "").strip() or _SESSION_FALLBACK
            )
            # Gateways fingerprint generic SDK clients; identify ourselves.
            request_headers["user-agent"] = "BlackEclipse/1.0"
        header_overrides = auth_header_overrides(settings, api_key)
        if header_overrides:
            # The real key travels in the chosen header, not as a Bearer token.
            kwargs["api_key"] = "not-used"
            request_headers.update(header_overrides)
        # Extra non-secret headers for a named custom connection (a gateway
        # session header, tenant id, …). Applied after auth so they cannot
        # weaken the credential header.
        if settings.extra_headers:
            for key, value in settings.extra_headers.items():
                name = str(key).strip().lower()
                if (
                    name
                    and name not in ("authorization", "host", "content-length", "cookie")
                    and isinstance(value, str)
                    and value.strip()
                ):
                    request_headers[name] = value.strip()
        if request_headers:
            kwargs["default_headers"] = request_headers
        if temperature is not None and not is_openai_reasoning:
            kwargs["temperature"] = temperature
        if max_tokens is not None:
            if is_openai_reasoning:
                kwargs["max_completion_tokens"] = max_tokens
            else:
                kwargs["max_tokens"] = max_tokens
        # Token analytics require usage on the streamed response. langchain-openai
        # disables this by default when a custom base_url is set (our case for
        # every OpenAI-compatible endpoint, incl. Ollama), so a streaming run
        # would report 0 tokens and the analytics panel would be blank. Ask the
        # endpoint to include usage on providers known to support stream_options.
        if spec.id in ("openai", "ollama", "ollama-cloud", "deepseek", "groq", "openrouter", "xai", "mistral"):
            kwargs["stream_usage"] = True
        return _build_compat_chat_openai(ChatOpenAI, kwargs)

    if spec.kind == "anthropic":
        from langchain_anthropic import ChatAnthropic

        if not api_key:
            raise ValueError("Anthropic is not configured (missing API key)")
        kwargs = {"model": settings.model or spec.default_model, "api_key": api_key}
        if settings.base_url:
            kwargs["base_url"] = settings.base_url
        if temperature is not None:
            kwargs["temperature"] = temperature
        if max_tokens is not None:
            kwargs["max_tokens"] = max_tokens
        return ChatAnthropic(**kwargs)

    if spec.kind == "google":
        from langchain_google_genai import ChatGoogleGenerativeAI

        if not api_key:
            raise ValueError("Google Gemini is not configured (missing API key)")
        kwargs = {"model": settings.model or spec.default_model, "api_key": api_key}
        if settings.base_url:
            raw_base = settings.base_url.rstrip("/")
            if "/openai" in raw_base:
                raw_base = raw_base.split("/openai")[0]
            if "/v1beta" in raw_base:
                raw_base = raw_base.split("/v1beta")[0]
            if raw_base and "generativelanguage.googleapis.com" not in raw_base:
                kwargs["client_options"] = {"api_endpoint": raw_base}
        if temperature is not None:
            kwargs["temperature"] = temperature
        if max_tokens is not None:
            # Gemini names the output cap differently from OpenAI.
            kwargs["max_output_tokens"] = max_tokens
        # W25: an explicit Gemini cache is referenced by resource name. Absent =
        # the provider's implicit caching is used and the trace says so.
        if settings.cached_content:
            kwargs["cached_content"] = settings.cached_content
        return ChatGoogleGenerativeAI(**kwargs)

    if spec.kind == "mistral":
        from langchain_mistralai import ChatMistralAI

        if not api_key:
            raise ValueError("Mistral is not configured (missing API key)")
        kwargs = {"model": settings.model or spec.default_model, "api_key": api_key}
        if settings.base_url:
            kwargs["endpoint"] = settings.base_url
        if temperature is not None:
            kwargs["temperature"] = temperature
        if max_tokens is not None:
            kwargs["max_tokens"] = max_tokens
        return ChatMistralAI(**kwargs)

    if spec.kind == "groq":
        from langchain_groq import ChatGroq

        if not api_key:
            raise ValueError("Groq is not configured (missing API key)")
        kwargs = {"model": settings.model or spec.default_model, "api_key": api_key}
        if settings.base_url:
            kwargs["base_url"] = settings.base_url
        if temperature is not None:
            kwargs["temperature"] = temperature
        if max_tokens is not None:
            kwargs["max_tokens"] = max_tokens
        return ChatGroq(**kwargs)

    raise ValueError(f"Provider '{spec.id}' has unsupported kind '{spec.kind}'")


def normalize_openai_tool_calls(result: Any) -> Any:
    """Normalize stringified JSON tool-call arguments on OpenAI-compatible responses.

    Some OpenAI-compatible gateways (notably DeepSeek) return `tool_calls`
    arguments as JSON strings or double-encoded JSON strings where downstream
    LangChain/LangGraph expects a dict. Non-JSON or already-dict values are left
    untouched.
    """
    import json as _json

    generations = getattr(result, "generations", None) or ()
    for group in generations:
        items = group if isinstance(group, list) else [group]
        for gen in items:
            msg = getattr(gen, "message", None)
            if msg is None:
                continue
            extra = getattr(msg, "additional_kwargs", None)
            if isinstance(extra, dict):
                raw_calls = extra.get("tool_calls")
                if isinstance(raw_calls, list):
                    for call in raw_calls:
                        fn = call.get("function") if isinstance(call, dict) else None
                        if isinstance(fn, dict) and isinstance(fn.get("arguments"), str):
                            try:
                                parsed = _json.loads(fn["arguments"])
                                if isinstance(parsed, str):
                                    parsed = _json.loads(parsed)
                                if isinstance(parsed, dict):
                                    fn["arguments"] = _json.dumps(parsed)
                            except (ValueError, TypeError):
                                pass
            tool_calls = getattr(msg, "tool_calls", None)
            if isinstance(tool_calls, list):
                for call in tool_calls:
                    if isinstance(call, dict) and isinstance(call.get("args"), str):
                        try:
                            parsed = _json.loads(call["args"])
                            if isinstance(parsed, str):
                                parsed = _json.loads(parsed)
                            if isinstance(parsed, dict):
                                call["args"] = parsed
                        except (ValueError, TypeError):
                            pass
    return result


def _build_compat_chat_openai(chat_openai_cls: Any, kwargs: dict[str, Any]) -> Any:
    """Instantiate ChatOpenAI with DeepSeek/compatible tool-call normalization."""
    if not isinstance(chat_openai_cls, type):
        # Preserve test monkeypatches that replace ChatOpenAI with a callable stub.
        return chat_openai_cls(**kwargs)

    class _CompatChatOpenAI(chat_openai_cls):  # type: ignore[misc,valid-type]
        def _generate(self, messages, stop=None, run_manager=None, **gen_kwargs):
            result = super()._generate(
                messages, stop=stop, run_manager=run_manager, **gen_kwargs
            )
            return normalize_openai_tool_calls(result)

        async def _agenerate(self, messages, stop=None, run_manager=None, **gen_kwargs):
            result = await super()._agenerate(
                messages, stop=stop, run_manager=run_manager, **gen_kwargs
            )
            return normalize_openai_tool_calls(result)

    _CompatChatOpenAI.__name__ = chat_openai_cls.__name__
    return _CompatChatOpenAI(**kwargs)


def list_providers() -> list[dict[str, Any]]:
    """Catalog for the TS side / UI — declares what can be connected.

    `models` is the declared known-model list for the picker (convenience, not
    an allowlist); `modelWindows` maps each declared model id to its resolved
    window (or None); `contextWindow` is the provider-level floor. All are
    additive and may be absent/None, so older consumers stay compatible.
    """
    providers: list[dict[str, Any]] = []
    for spec in PROVIDER_CATALOG.values():
        models = PROVIDER_MODELS.get(spec.id, ([spec.default_model] if spec.default_model else []))
        providers.append({
            "id": spec.id,
            "label": spec.label,
            "kind": spec.kind,
            "defaultBaseUrl": spec.default_base_url,
            "defaultModel": spec.default_model,
            "envVar": spec.env_var,
            "keyless": spec.keyless,
            "openaiCompatible": spec.openai_compatible,
            "dynamicDiscovery": spec.dynamic_discovery,
            "contextWindow": spec.context_window,
            "apiStyle": spec.api_style,
            "subscription": spec.subscription,
            "models": models,
            "modelWindows": {m: resolve_context_window(spec.id, m) for m in models},
        })
    return providers
