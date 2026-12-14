import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyModeCommand, parseModeCommand } from "./mode-commands";
import { getChoicesMode } from "./choices-mode";
import { getPlanMode } from "./plan-mode";
import { getQuantMode } from "./quant-mode";
import { getYoloMode } from "./yolo-mode";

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

describe("mode slash commands", () => {
  it("parses the mode and state, defaulting a bare command to on", () => {
    expect(parseModeCommand("/plan")).toEqual({ mode: "plan", state: "on" });
    expect(parseModeCommand("/quant off")).toEqual({ mode: "quant", state: "off" });
    expect(parseModeCommand("/choices auto")).toEqual({ mode: "choices", state: "auto" });
    expect(parseModeCommand("  /plan-mode  OFF  ")).toEqual({ mode: "plan", state: "off" });
    expect(parseModeCommand("/yolo")).toEqual({ mode: "yolo", state: "on" });
    expect(parseModeCommand("  /yolo-mode OFF ")).toEqual({ mode: "yolo", state: "off" });
  });

  it("ignores prose, paths and other commands", () => {
    expect(parseModeCommand("plan the quarter")).toBeNull();
    expect(parseModeCommand("/plans")).toBeNull();
    expect(parseModeCommand("/plan maybe")).toBeNull();
    expect(parseModeCommand("/yolo maybe")).toBeNull();
    expect(parseModeCommand("/yolo auto")).toBeNull();
    expect(parseModeCommand("/usr/bin/python")).toBeNull();
    expect(parseModeCommand("")).toBeNull();
  });

  it("applies the state to ONE chat and returns a readable confirmation", () => {
    const notice = applyModeCommand({ mode: "plan", state: "on" }, "chat-a");
    expect(getPlanMode("chat-a")).toBe("on");
    expect(getPlanMode("chat-b")).toBe("auto");
    expect(notice).toContain("Plan");

    applyModeCommand({ mode: "quant", state: "off" }, "chat-a");
    applyModeCommand({ mode: "choices", state: "auto" }, "chat-a");
    expect(getQuantMode("chat-a")).toBe("off");
    expect(getChoicesMode("chat-a")).toBe("auto");

    const yoloNotice = applyModeCommand({ mode: "yolo", state: "on" }, "chat-a");
    expect(getYoloMode("chat-a")).toBe("on");
    expect(getYoloMode("chat-b")).toBe("off");
    expect(yoloNotice).toContain("YOLO");
    applyModeCommand({ mode: "yolo", state: "off" }, "chat-a");
    expect(getYoloMode("chat-a")).toBe("off");
  });
});
