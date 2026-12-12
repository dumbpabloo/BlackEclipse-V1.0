import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHAT_MODEL_CHOICE_KEY,
  LLM_CONFIG_CHANGED_EVENT,
  notifyLlmConfigChanged,
} from "./llm-config-events";

// `notifyLlmConfigChanged` is inert without a window (SSR / node), so the test
// installs the smallest window the function actually uses.

type Stored = Record<string, string>;

function fakeWindow() {
  const stored: Stored = {};
  const events: string[] = [];
  return {
    stored,
    events,
    localStorage: {
      getItem: (k: string) => (k in stored ? stored[k] : null),
      setItem: (k: string, v: string) => {
        stored[k] = v;
      },
      removeItem: (k: string) => {
        delete stored[k];
      },
    },
    addEventListener: (..._args: unknown[]) => {},
    removeEventListener: (..._args: unknown[]) => {},
    dispatchEvent: (e: Event) => {
      events.push(e.type);
      return true;
    },
  };
}

type FakeWindow = ReturnType<typeof fakeWindow>;

const globals = globalThis as unknown as { window?: FakeWindow };
let fake: FakeWindow;
let previous: FakeWindow | undefined;

beforeEach(() => {
  fake = fakeWindow();
  previous = globals.window;
  globals.window = fake;
});

afterEach(() => {
  globals.window = previous;
});

describe("notifyLlmConfigChanged", () => {
  it("drops a stored composer pick even when no composer is mounted", () => {
    fake.localStorage.setItem(
      CHAT_MODEL_CHOICE_KEY,
      JSON.stringify({ provider: "openrouter", model: "nvidia/nemotron-3-ultra-55b:free" }),
    );

    notifyLlmConfigChanged({ resetChoice: true });

    expect(fake.localStorage.getItem(CHAT_MODEL_CHOICE_KEY)).toBeNull();
  });

  it("keeps the pick on a plain refresh", () => {
    fake.localStorage.setItem(CHAT_MODEL_CHOICE_KEY, JSON.stringify({ provider: "opencode-go", model: "kimi-k3" }));

    notifyLlmConfigChanged();

    expect(fake.localStorage.getItem(CHAT_MODEL_CHOICE_KEY)).not.toBeNull();
  });

  it("still broadcasts the change for mounted composers", () => {
    notifyLlmConfigChanged({ resetChoice: true });

    expect(fake.events).toContain(LLM_CONFIG_CHANGED_EVENT);
  });
});
