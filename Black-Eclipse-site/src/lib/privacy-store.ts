// Persisted privacy choice — the operator-facing companion to `lib/privacy.ts`.
//
// WHY this exists: the mode used to be readable ONLY from `ECLIPSE_PRIVACY`, so
// a user whose desktop app inherited that variable saw "local-only is on" with
// no way to change it from inside Eclipse. Now the switch is a normal app
// setting (settings vault → `SystemConfig.privacy_config`) that:
//
//   - defaults to the environment value (`ECLIPSE_PRIVACY`), and
//   - wins over it once the operator chooses explicitly in Settings › AI.
//
// The resolved mode is mirrored into `lib/privacy.ts` (sync, cached) so every TS
// enforcement point uses the same answer, and it is sent to the Python runtime
// with each model config so `build_chat_model` follows it too.

import { prisma } from "@/lib/db";
import {
  privacyMode,
  setPrivacyModeOverride,
  type PrivacyMode,
  type PrivacySource,
} from "@/lib/privacy";

export const PRIVACY_CONFIG_KEY = "privacy_config";

export interface PrivacyConfig {
  /** The effective mode model calls use right now. */
  localModelsOnly: boolean;
  mode: PrivacyMode;
  /** `setting` = operator choice, `environment` = ECLIPSE_PRIVACY default, `default` = off. */
  source: PrivacySource;
  /** The machine default from `ECLIPSE_PRIVACY` (shown in the UI for context). */
  envDefault: PrivacyMode;
}

let loaded = false;
let loadPromise: Promise<void> | null = null;

function pack(mode: PrivacyMode): PrivacyConfig {
  return {
    localModelsOnly: mode === "local-models",
    mode,
    source: "setting",
    envDefault: privacyMode(),
  };
}

function envFallback(): PrivacyConfig {
  const mode = privacyMode();
  return {
    localModelsOnly: mode === "local-models",
    mode,
    source: (process.env.ECLIPSE_PRIVACY ?? "").trim() ? "environment" : "default",
    envDefault: mode,
  };
}

async function readStoredMode(): Promise<PrivacyMode | null> {
  const row = await prisma.systemConfig.findUnique({ where: { key: PRIVACY_CONFIG_KEY } });
  if (!row?.value) return null;
  try {
    const parsed = JSON.parse(row.value) as { localModelsOnly?: unknown };
    if (typeof parsed.localModelsOnly !== "boolean") return null;
    return parsed.localModelsOnly ? "local-models" : "off";
  } catch {
    return null;
  }
}

/**
 * Resolve the effective privacy mode from the vault, hydrating the sync cache.
 * A DB failure falls back to the environment default and is retried next call —
 * it never turns local-only mode off by accident.
 */
export async function getPrivacyConfig(): Promise<PrivacyConfig> {
  try {
    const stored = await readStoredMode();
    setPrivacyModeOverride(stored);
    loaded = true;
    return stored === null ? envFallback() : pack(stored);
  } catch {
    // Vault unavailable: keep the environment default (fail closed) and do not
    // mark the cache loaded, so a later request retries.
    setPrivacyModeOverride(null);
    return envFallback();
  }
}

/** Hydrate the sync cache once. Safe to call from request paths; cheap after the first read. */
export async function ensurePrivacyConfigLoaded(): Promise<void> {
  if (loaded) return;
  if (!loadPromise) {
    loadPromise = getPrivacyConfig()
      .then(() => undefined)
      .finally(() => {
        loadPromise = null;
      });
  }
  await loadPromise;
}

/**
 * Persist an explicit operator choice. Returns the resolved config.
 * The DB row is the source of truth; the sync cache is updated immediately so
 * the very next model call honours the change without a restart.
 */
export async function setPrivacyConfig(localModelsOnly: boolean): Promise<PrivacyConfig> {
  const mode: PrivacyMode = localModelsOnly ? "local-models" : "off";
  await prisma.systemConfig.upsert({
    where: { key: PRIVACY_CONFIG_KEY },
    update: { value: JSON.stringify({ localModelsOnly, updatedAt: new Date().toISOString() }) },
    create: { key: PRIVACY_CONFIG_KEY, value: JSON.stringify({ localModelsOnly, updatedAt: new Date().toISOString() }) },
  });
  setPrivacyModeOverride(mode);
  loaded = true;
  return pack(mode);
}
