// Privacy mode — the ONE decision about whether a model call is allowed to leave
// this machine.
//
// WHY: BlackEclipse is a local-first workbench that can hold a portfolio, a
// journal, personal memory and document text. The single largest way that data
// leaves the machine is the model provider: OpenAI, Anthropic, Gemini, Groq and
// every other hosted endpoint receive the prompt (and therefore the user's
// conversations). "Local-only" is a real, enforceable mode, not a label.
//
//   ECLIPSE_PRIVACY unset          -> any configured provider (default)
//   ECLIPSE_PRIVACY=local-models   -> ONLY loopback base URLs / keyless local
//                                     providers. A remote provider is refused,
//                                     fail closed, before any request is sent.
//
// The environment is the MACHINE DEFAULT, not the only way to change the mode.
// An operator choice saved in Settings › AI lives in the settings vault (see
// `lib/privacy-store.ts`) and takes precedence, so a user can always see and
// change the switch from inside the app instead of hunting an env var. The
// resolved choice is cached in this module (`setPrivacyModeOverride`) so every
// enforcement point — settings save, connection test, TS chat — agrees without
// an async DB read on each model call.
//
// The authoritative enforcement is server-side in Python
// (`python/harness/models.py: build_chat_model`), because that is the chokepoint
// every agent run, job and automation passes through. The TS payload carries the
// resolved mode (`settings.privacyMode`) so Python follows the same choice.
//
// Scope: this mode governs MODEL traffic. Web search/fetch tools still contact
// their own providers unless you also disconnect the network; see
// `docs/data-and-privacy.md`.

import { isLocalBaseUrl } from "@/lib/agent/presets";

export type PrivacyMode = "off" | "local-models";

/** Where the effective mode came from — surfaced in Settings so it is never a mystery. */
export type PrivacySource = "setting" | "environment" | "default";

const LOCAL_MODELS_VALUES = new Set([
  "local-models",
  "local_models",
  "local",
  "local-only",
  "local_only",
  "no-cloud",
  "nocloud",
]);

/** The mode the ENVIRONMENT asks for (the machine default). */
export function privacyMode(env: Record<string, string | undefined> = process.env): PrivacyMode {
  const raw = (env.ECLIPSE_PRIVACY ?? "").trim().toLowerCase();
  return LOCAL_MODELS_VALUES.has(raw) ? "local-models" : "off";
}

// The operator's saved choice, hydrated once from the settings vault. `null`
// means "no explicit choice" — fall back to the environment default.
let override: PrivacyMode | null = null;

/** Hydrate/clear the saved operator choice. Called by `lib/privacy-store.ts`. */
export function setPrivacyModeOverride(mode: PrivacyMode | null): void {
  override = mode;
}

/** The saved operator choice, or null when the environment default applies. */
export function privacyModeOverride(): PrivacyMode | null {
  return override;
}

/** The EFFECTIVE mode: an explicit setting wins, otherwise the environment. */
export function currentPrivacyMode(
  env: Record<string, string | undefined> = process.env,
): PrivacyMode {
  return override ?? privacyMode(env);
}

export function currentPrivacySource(
  env: Record<string, string | undefined> = process.env,
): PrivacySource {
  if (override !== null) return "setting";
  return (env.ECLIPSE_PRIVACY ?? "").trim() ? "environment" : "default";
}

export function localModelsOnly(env: Record<string, string | undefined> = process.env): boolean {
  return currentPrivacyMode(env) === "local-models";
}

export class PrivacyViolationError extends Error {
  readonly code = "PRIVACY_LOCAL_MODELS_ONLY";
  constructor(message: string) {
    super(message);
    this.name = "PrivacyViolationError";
  }
}

/**
 * Throw when local-only mode forbids this provider. `mock` is the built-in
 * offline provider and is always allowed.
 *
 * Call this wherever a provider config is accepted (save, test, run). It throws
 * `PrivacyViolationError` — callers should map it to a 4xx/403 with the message,
 * never silently fall back to a cloud provider.
 *
 * Pass an explicit `mode` to evaluate a candidate policy (used by the settings
 * API before persisting a choice); otherwise the effective mode applies.
 */
export function assertModelAllowed(
  baseUrl: string | null | undefined,
  provider: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
  mode?: PrivacyMode,
): void {
  if ((mode ?? currentPrivacyMode(env)) !== "local-models") return;
  if ((provider ?? "").trim().toLowerCase() === "mock") return;
  if (baseUrl && isLocalBaseUrl(baseUrl)) return;
  throw new PrivacyViolationError(
    "Local-only privacy mode is on (ECLIPSE_PRIVACY=local-models or the saved " +
      "privacy setting): the configured model provider is remote, so the request " +
      "was blocked before any data left this machine. Turn off Settings → AI → " +
      "Privacy → “Use models on this computer only”, point the provider at a " +
      "local server (Ollama / LM Studio), or unset ECLIPSE_PRIVACY.",
  );
}
