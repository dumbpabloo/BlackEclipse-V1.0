import { describe, expect, it } from "vitest";
import { assertInstallable, installPreset, PresetInstallError, type PresetStore } from "./install";
import type { ConnectorInput } from "./store";
import { LSE_PRESET } from "./presets";

interface Row {
  id: string;
  name: string;
  input: ConnectorInput;
}

function memoryStore(seed: Row[] = []): PresetStore<Row> & { rows: Row[]; updates: Array<{ id: string; input: Partial<ConnectorInput> }> } {
  const rows = [...seed];
  const updates: Array<{ id: string; input: Partial<ConnectorInput> }> = [];
  let counter = seed.length;
  return {
    rows,
    updates,
    async findByName(name) {
      return rows.find((r) => r.name === name) ?? null;
    },
    async create(input) {
      counter += 1;
      const row: Row = { id: `row_${counter}`, name: input.name, input };
      rows.push(row);
      return row;
    },
    async update(id, input) {
      updates.push({ id, input });
      const row = rows.find((r) => r.id === id);
      if (!row) throw new Error("missing row");
      row.input = { ...row.input, ...input };
      return row;
    },
  };
}

describe("installPreset", () => {
  it("creates a live connector from the reviewed preset", async () => {
    const store = memoryStore();
    const result = await installPreset("lse-data", { secret: "fresh-key" }, store);

    expect(result.action).toBe("created");
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].input.baseUrl).toBe("https://download.londonstrategicedge.com");
    expect(store.rows[0].input.capabilities).toEqual(["OHLCV", "CUSTOM_DATASET"]);
    expect(store.rows[0].input.auth).toEqual({ scheme: "api_key", header: "X-API-Key" });
    expect(store.rows[0].input.enabled).toBe(true);
  });

  it("UPDATES on a second run instead of silently no-oping", async () => {
    const store = memoryStore();
    const first = await installPreset("lse-data", { secret: "first-key" }, store);
    const second = await installPreset("lse-data", { secret: "second-key" }, store);

    expect(first.action).toBe("created");
    expect(second.action).toBe("updated");
    expect(store.rows).toHaveLength(1);
    expect(second.row.id).toBe(first.row.id);
    expect(store.updates).toHaveLength(1);
    expect(store.updates[0].input.secret).toBe("second-key");
  });

  it("keeps the stored key when a re-install omits it", async () => {
    const store = memoryStore();
    await installPreset("lse-data", { secret: "original-key" }, store);
    await installPreset("lse-data", {}, store);

    const patch = store.updates[0].input;
    expect("secret" in patch).toBe(false);
    // The previous value is untouched (the store keeps it).
    expect(store.rows[0].input.secret).toBe("original-key");
  });

  it("treats an empty key as 'keep the stored one'", async () => {
    const store = memoryStore();
    await installPreset("lse-data", { secret: "original-key" }, store);
    await installPreset("lse-data", { secret: "   " }, store);
    expect("secret" in store.updates[0].input).toBe(false);
  });

  it("returns an actionable error for an unknown preset", async () => {
    const store = memoryStore();
    await expect(installPreset("no-such-preset", {}, store)).rejects.toMatchObject({
      code: "UNKNOWN_PRESET",
    });
    expect(store.rows).toHaveLength(0);
  });
});

describe("assertInstallable", () => {
  it("accepts the shipped preset", () => {
    expect(() => assertInstallable(LSE_PRESET)).not.toThrow();
  });

  it("rejects a non-https base URL", () => {
    expect(() => assertInstallable({ ...LSE_PRESET, baseUrl: "http://example.com" })).toThrow(PresetInstallError);
  });

  it("rejects a capability outside the enum", () => {
    expect(() =>
      assertInstallable({ ...LSE_PRESET, capabilities: ["NOT_A_CAPABILITY" as never] })
    ).toThrow(/unknown capabilities/i);
  });

  it("rejects api_key auth with no header", () => {
    expect(() => assertInstallable({ ...LSE_PRESET, auth: { scheme: "api_key" } })).toThrow(/header/i);
  });
});
