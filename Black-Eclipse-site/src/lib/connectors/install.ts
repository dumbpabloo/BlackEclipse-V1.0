// ── Preset installation ─────────────────────────────────────────────────────
// One operator action turns a reviewed preset into a live connector.
//
// Idempotent by design: installing the same preset twice UPDATES the existing
// connector instead of silently no-oping or creating a duplicate. An omitted
// key keeps the stored one; a supplied key replaces it.

import type { ConnectorInput } from "./store";
import { ALLOWED_CAPABILITIES } from "./draft";
import { getPreset, presetToInput, type ConnectorPreset } from "./presets";

export type InstallAction = "created" | "updated";

export interface PresetStore<TRow extends { id: string; name: string }> {
  findByName(name: string): Promise<TRow | null>;
  create(input: ConnectorInput): Promise<TRow>;
  update(id: string, input: Partial<ConnectorInput>): Promise<TRow>;
}

export class PresetInstallError extends Error {
  readonly code: "UNKNOWN_PRESET" | "INVALID_PRESET";
  constructor(code: "UNKNOWN_PRESET" | "INVALID_PRESET", message: string) {
    super(message);
    this.name = "PresetInstallError";
    this.code = code;
  }
}

export interface InstallOptions {
  /** Plaintext from the operator. Encrypted by the store, never returned. */
  secret?: string;
  enabled?: boolean;
}

/** Refuse a preset that could not satisfy the connector contract. */
export function assertInstallable(preset: ConnectorPreset): void {
  let url: URL;
  try {
    url = new URL(preset.baseUrl);
  } catch {
    throw new PresetInstallError("INVALID_PRESET", `${preset.id}: base URL is not a valid URL`);
  }
  if (url.protocol !== "https:") {
    throw new PresetInstallError("INVALID_PRESET", `${preset.id}: base URL must use https`);
  }
  if (preset.capabilities.length === 0) {
    throw new PresetInstallError("INVALID_PRESET", `${preset.id}: at least one capability is required`);
  }
  const unknown = preset.capabilities.filter((c) => !ALLOWED_CAPABILITIES.includes(c));
  if (unknown.length > 0) {
    throw new PresetInstallError("INVALID_PRESET", `${preset.id}: unknown capabilities ${unknown.join(", ")}`);
  }
  if (preset.auth.scheme === "api_key" && !preset.auth.header) {
    throw new PresetInstallError("INVALID_PRESET", `${preset.id}: api_key auth needs a header name`);
  }
}

export async function installPreset<TRow extends { id: string; name: string }>(
  presetId: string,
  options: InstallOptions,
  store: PresetStore<TRow>
): Promise<{ action: InstallAction; row: TRow; preset: ConnectorPreset }> {
  const preset = getPreset(presetId);
  if (!preset) {
    throw new PresetInstallError("UNKNOWN_PRESET", `no connector preset named ${JSON.stringify(presetId)}`);
  }
  assertInstallable(preset);

  // An empty/absent key must never overwrite a stored one.
  const secret = options.secret && options.secret.trim() !== "" ? options.secret.trim() : undefined;
  const input = presetToInput(preset, secret, options.enabled ?? true);

  const existing = await store.findByName(preset.name);
  if (existing) {
    const partial: Partial<ConnectorInput> = { ...input };
    if (secret === undefined) delete partial.secret;
    const row = await store.update(existing.id, partial);
    return { action: "updated", row, preset };
  }
  const row = await store.create(input);
  return { action: "created", row, preset };
}
