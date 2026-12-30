import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHALLENGE_STANCES,
  challengeStanceLabel,
  challengeStanceTitle,
  getChallengeStance,
  nextChallengeStance,
  setChallengeStance,
} from "./challenge-stance";

let store: Map<string, string>;

beforeEach(() => {
  store = new Map();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("challenge stance preference", () => {
  it("defaults to balanced and persists per chat", () => {
    expect(CHALLENGE_STANCES).toEqual(["balanced", "red_team", "direct"]);
    expect(getChallengeStance()).toBe("balanced");
    setChallengeStance("red_team", "chat-a");
    expect(getChallengeStance("chat-a")).toBe("red_team");
    expect(getChallengeStance("chat-b")).toBe("balanced");
  });

  it("cycles and labels all three stances", () => {
    expect(nextChallengeStance("balanced")).toBe("red_team");
    expect(nextChallengeStance("red_team")).toBe("direct");
    expect(nextChallengeStance("direct")).toBe("balanced");
    expect(challengeStanceLabel("balanced")).toBe("Balanced");
    expect(challengeStanceLabel("red_team")).toBe("Red team");
    expect(challengeStanceLabel("direct")).toBe("Direct");
    expect(challengeStanceTitle("red_team")).toContain("counter-case");
    expect(challengeStanceTitle("direct")).toContain("correction");
  });
});
