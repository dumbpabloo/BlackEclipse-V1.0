import { beforeEach, describe, expect, it, vi } from "vitest";

// Regression tests for the encrypted provider-key vault's WRITE path.
//
// The bugs these cover:
//   1. saving an empty value deleted the vault entry but left the value in
//      process.env, so the key kept working and kept showing as configured;
//   2. "remove" was a no-op when a prior partial clear had already removed the
//      vault entry but left process.env populated (a stuck key);
//   3. two overlapping saves each read the pre-write map, so the second write
//      silently dropped the first key ("I can only ever have one key").

const store = new Map<string, string>();

vi.mock("@/lib/db", () => ({
  prisma: {
    systemConfig: {
      findUnique: async ({ where }: { where: { key: string } }) =>
        store.has(where.key) ? { key: where.key, value: store.get(where.key)! } : null,
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: { value: string };
        update: { value: string };
      }) => {
        store.set(where.key, (update?.value ?? create?.value) as string);
        return { key: where.key, value: store.get(where.key) };
      },
    },
  },
}));

vi.mock("@/lib/connectors/secrets", () => ({
  encryptSecret: (plaintext: string) => `enc:${Buffer.from(plaintext, "utf8").toString("base64")}`,
  decryptSecret: (payload: string) => {
    if (!payload.startsWith("enc:")) throw new Error("Malformed secret payload");
    return Buffer.from(payload.slice(4), "base64").toString("utf8");
  },
  isEncryptedPayload: (value: string) => value.startsWith("enc:"),
}));

import {
  applyStoredKeysToEnv,
  deleteProviderKey,
  listProviderKeyStatus,
  PROVIDER_KEYS_CONFIG_KEY,
  resetVaultApplied,
  saveProviderKey,
  storedProviderKey,
} from "./provider-keys";

const ENV_VARS = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GROQ_API_KEY"];

beforeEach(() => {
  store.clear();
  resetVaultApplied();
  for (const envVar of ENV_VARS) delete process.env[envVar];
});

describe("provider key vault writes", () => {
  it("keeps several keys side by side", async () => {
    await saveProviderKey("OPENAI_API_KEY", "sk-openai-one");
    await saveProviderKey("ANTHROPIC_API_KEY", "sk-ant-two");

    expect(await storedProviderKey("OPENAI_API_KEY")).toBe("sk-openai-one");
    expect(await storedProviderKey("ANTHROPIC_API_KEY")).toBe("sk-ant-two");
    expect(process.env.OPENAI_API_KEY).toBe("sk-openai-one");
    expect(process.env.ANTHROPIC_API_KEY).toBe("sk-ant-two");

    const statuses = await listProviderKeyStatus();
    const openai = statuses.find((s) => s.envVar === "OPENAI_API_KEY");
    const anthropic = statuses.find((s) => s.envVar === "ANTHROPIC_API_KEY");
    expect(openai?.configured).toBe(true);
    expect(anthropic?.configured).toBe(true);
  });

  it("does not drop one key when two saves overlap", async () => {
    await Promise.all([
      saveProviderKey("OPENAI_API_KEY", "sk-openai-overlap"),
      saveProviderKey("ANTHROPIC_API_KEY", "sk-ant-overlap"),
    ]);

    expect(await storedProviderKey("OPENAI_API_KEY")).toBe("sk-openai-overlap");
    expect(await storedProviderKey("ANTHROPIC_API_KEY")).toBe("sk-ant-overlap");
  });

  it("removes only the requested key", async () => {
    await saveProviderKey("OPENAI_API_KEY", "sk-openai-three");
    await saveProviderKey("ANTHROPIC_API_KEY", "sk-ant-three");

    await deleteProviderKey("OPENAI_API_KEY");

    expect(process.env.OPENAI_API_KEY).toBeUndefined();
    expect(await storedProviderKey("OPENAI_API_KEY")).toBeNull();
    // The other key is untouched.
    expect(process.env.ANTHROPIC_API_KEY).toBe("sk-ant-three");
    expect(await storedProviderKey("ANTHROPIC_API_KEY")).toBe("sk-ant-three");
  });

  it("clears both the vault and process.env when saving an empty value", async () => {
    await saveProviderKey("OPENAI_API_KEY", "sk-openai-four");
    expect(process.env.OPENAI_API_KEY).toBe("sk-openai-four");

    await saveProviderKey("OPENAI_API_KEY", "");

    expect(process.env.OPENAI_API_KEY).toBeUndefined();
    expect(await storedProviderKey("OPENAI_API_KEY")).toBeNull();
    const openai = (await listProviderKeyStatus()).find(
      (s) => s.envVar === "OPENAI_API_KEY",
    );
    expect(openai?.configured).toBe(false);
  });

  it("can still remove a key after the applied-env memory is lost (module boundary)", async () => {
    await saveProviderKey("OPENAI_API_KEY", "sk-openai-five");
    // Simulate a different module instance (instrumentation vs. route handler,
    // or a dev HMR reload) that did not record this var in its own set.
    resetVaultApplied();

    await deleteProviderKey("OPENAI_API_KEY");

    expect(process.env.OPENAI_API_KEY).toBeUndefined();
    expect(await storedProviderKey("OPENAI_API_KEY")).toBeNull();
  });

  it("clears a stuck process.env value even when the vault entry is already gone", async () => {
    await saveProviderKey("OPENAI_API_KEY", "sk-openai-six");
    // A previous partial clear removed the vault entry but left the process var.
    // The applied-env memory still records it, so a retry can finish the job.
    store.delete(PROVIDER_KEYS_CONFIG_KEY);

    await deleteProviderKey("OPENAI_API_KEY");

    expect(process.env.OPENAI_API_KEY).toBeUndefined();
  });

  it("prunes stale applied variables when the vault no longer contains them", async () => {
    await saveProviderKey("GROQ_API_KEY", "gsk-stale");
    // Another process deleted the entry directly; this instance still holds it.
    store.delete(PROVIDER_KEYS_CONFIG_KEY);

    await applyStoredKeysToEnv();

    expect(process.env.GROQ_API_KEY).toBeUndefined();
  });
});
