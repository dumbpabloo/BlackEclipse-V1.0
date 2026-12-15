import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getYoloMode,
  nextYoloMode,
  setYoloMode,
  subscribeYoloMode,
  yoloModeLabel,
  yoloModeTitle,
} from "./yolo-mode";

let store: Map<string, string>;
let listeners: Map<string, Set<(event: { type: string; detail?: unknown }) => void>>;

beforeEach(() => {
  store = new Map();
  listeners = new Map();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
    addEventListener: (type: string, fn: (event: { type: string; detail?: unknown }) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (event: { type: string; detail?: unknown }) => void) => {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent: (event: { type: string; detail?: unknown }) => {
      listeners.get(event.type)?.forEach((fn) => fn(event));
      return true;
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("YOLO mode", () => {
  it("defaults to off", () => {
    expect(getYoloMode()).toBe("off");
  });

  it("persists per chat and notifies subscribers", () => {
    setYoloMode("on", "chat-a");
    expect(getYoloMode("chat-a")).toBe("on");
    expect(getYoloMode("chat-b")).toBe("off");

    const seen: string[] = [];
    const unsubscribe = subscribeYoloMode((mode) => seen.push(mode), "chat-a");
    setYoloMode("off", "chat-a");
    expect(getYoloMode("chat-a")).toBe("off");
    unsubscribe();
    expect(seen).toEqual(["off"]);

    setYoloMode("on");
    expect(getYoloMode()).toBe("on");
  });

  it("toggles and labels honestly", () => {
    expect(nextYoloMode("off")).toBe("on");
    expect(nextYoloMode("on")).toBe("off");
    expect(yoloModeLabel("on")).toBe("YOLO");
    expect(yoloModeLabel("off")).toBe("YOLO off");
    expect(yoloModeTitle("on")).toContain("auto-approves");
    expect(yoloModeTitle("on")).toContain("still require you");
    expect(yoloModeTitle("off")).toContain("asks before");
  });
});
