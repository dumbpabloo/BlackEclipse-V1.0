import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/lib/harness", () => ({
  listRunsFromRuntime: vi.fn(),
  getRunFromRuntime: vi.fn(),
}));

vi.mock("./session-store", () => ({
  writeTranscript: vi.fn(async () => ({})),
}));

import { listRunsFromRuntime } from "@/lib/harness";
import { writeTranscript } from "./session-store";
import type { RunRecord } from "@/lib/harness/types";
import type { Message } from "@/types/chat";
import {
  indexOfStuckTurn,
  lastUserEpochMs,
  messagesFromRuns,
  reconcileStuckTranscripts,
  resetReconcileThrottle,
  runAnswersTurn,
  runSettlesTurn,
  withRunApplied,
  withTerminalRunApplied,
} from "./transcript-reconcile";

const NOW = Date.parse("2026-11-12T12:00:00.000Z");

function run(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: "run_1",
    agentId: "eclipse-agent",
    userId: null,
    sessionId: "chat_1",
    status: "completed",
    input: { query: "q" },
    output: "The answer.",
    error: null,
    modelSteps: 3,
    toolCalls: 2,
    toolErrors: 0,
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
    provider: "ollama",
    model: "deepseek-v4.1-flash:cloud",
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    startedAt: new Date(NOW).toISOString(),
    finishedAt: new Date(NOW + 30_000).toISOString(),
    ...overrides,
  } as RunRecord;
}

function user(id = String(NOW - 1_000)): Message {
  return { id, role: "user", content: "question" };
}

function placeholder(status: Message["status"] = "queued"): Message {
  return { id: "placeholder", role: "assistant", content: "", status };
}

function transcript(id: string, messages: Message[]) {
  return { id, title: "t", messages, timestamp: NOW, createdAt: NOW, updatedAt: NOW };
}

describe("indexOfStuckTurn", () => {
  it("flags an empty queued/streaming placeholder", () => {
    expect(indexOfStuckTurn([user(), placeholder("queued")])).toBe(1);
    expect(indexOfStuckTurn([user(), placeholder("streaming")])).toBe(1);
    expect(indexOfStuckTurn([user(), { id: "p", role: "assistant", content: "" }])).toBe(1);
  });

  it("never touches a finished, failed, or non-empty turn", () => {
    expect(indexOfStuckTurn([user(), placeholder("completed")])).toBeNull();
    expect(indexOfStuckTurn([user(), placeholder("error")])).toBeNull();
    expect(indexOfStuckTurn([user(), { id: "p", role: "assistant", content: "real" }])).toBeNull();
  });

  it("appends a missing assistant turn when the prompt is last", () => {
    expect(indexOfStuckTurn([user()])).toBe(1);
  });
});

describe("runAnswersTurn", () => {
  it("accepts a completed run that started after the prompt", () => {
    expect(runAnswersTurn(run(), NOW - 5_000)).toBe(true);
  });

  it("refuses a failed run, an empty answer, or an earlier turn's run", () => {
    expect(runAnswersTurn(run({ status: "failed" }), NOW - 5_000)).toBe(false);
    expect(runAnswersTurn(run({ output: "   " }), NOW - 5_000)).toBe(false);
    expect(runAnswersTurn(run({ createdAt: new Date(NOW - 3_600_000).toISOString() }), NOW - 5_000)).toBe(false);
  });
});

describe("runSettlesTurn", () => {
  it("accepts completed, failed, cancelled and interrupted terminal runs only", () => {
    expect(runSettlesTurn(run(), NOW - 5_000)).toBe(true);
    expect(runSettlesTurn(run({ status: "failed", output: null }), NOW - 5_000)).toBe(true);
    expect(runSettlesTurn(run({ status: "cancelled", output: null }), NOW - 5_000)).toBe(true);
    expect(runSettlesTurn(run({ status: "interrupted" as RunRecord["status"], output: null }), NOW - 5_000)).toBe(true);
    expect(runSettlesTurn(run({ status: "running", output: null }), NOW - 5_000)).toBe(false);
  });
});

describe("withTerminalRunApplied", () => {
  it("turns a stuck placeholder into an honest error for a failed run", () => {
    const filled = withTerminalRunApplied([user(), placeholder()], 1, run({
      status: "failed",
      output: null,
      error: { code: "RUN_ORPHANED", message: "runtime restarted" },
    }));
    expect(filled[1].status).toBe("error");
    expect(filled[1].error).toEqual({ code: "RUN_ORPHANED", message: "runtime restarted" });
  });
});

describe("withRunApplied", () => {
  it("fills the placeholder in place and clears a stale error", () => {
    const messages = [user(), { ...placeholder(), error: { message: "boom" } }];
    const filled = withRunApplied(messages, 1, run());
    expect(filled).toHaveLength(2);
    expect(filled[1].content).toBe("The answer.");
    expect(filled[1].status).toBe("completed");
    expect(filled[1].runId).toBe("run_1");
    expect(filled[1].error).toBeUndefined();
    expect(filled[1].durationMs).toBe(30_000);
  });

  it("appends when the answer was never even started", () => {
    const filled = withRunApplied([user()], 1, run());
    expect(filled).toHaveLength(2);
    expect(filled[1].role).toBe("assistant");
    expect(filled[1].content).toBe("The answer.");
  });
});

describe("reconcileStuckTranscripts", () => {
  beforeEach(() => {
    resetReconcileThrottle();
    vi.mocked(listRunsFromRuntime).mockReset();
    vi.mocked(writeTranscript).mockClear();
  });

  it("heals a stuck conversation from its completed run and persists it", async () => {
    vi.mocked(listRunsFromRuntime).mockResolvedValue([run()]);
    const conversations = [transcript("chat_1", [user(), placeholder()])];

    const healed = await reconcileStuckTranscripts(conversations);

    expect(healed[0].messages[1].content).toBe("The answer.");
    expect(healed[0].messages[1].status).toBe("completed");
    expect(writeTranscript).toHaveBeenCalledTimes(1);
  });

  it("uses a run stamped on the turn even when the session does not match", async () => {
    vi.mocked(listRunsFromRuntime).mockResolvedValue([]);
    const stamped = { ...placeholder(), runId: "run_stamped" };
    vi.mocked((await import("@/lib/harness")).getRunFromRuntime).mockResolvedValue(
      run({ id: "run_stamped", sessionId: "other" }),
    );

    const healed = await reconcileStuckTranscripts([transcript("chat_1", [user(), stamped])]);
    expect(healed[0].messages[1].content).toBe("The answer.");
  });

  it("heals an old pending turn from the session-scoped run list when the recent window misses it", async () => {
    vi.mocked(listRunsFromRuntime).mockImplementation(async (limit?: number, sessionId?: string) => {
      if (sessionId === "chat_old") return [run({ id: "run_old", sessionId: "chat_old" })];
      return limit === 50 ? [] : [];
    });
    const healed = await reconcileStuckTranscripts([
      transcript("chat_old", [user(String(NOW - 1_000))]),
    ]);
    expect(listRunsFromRuntime).toHaveBeenCalledWith(200, "chat_old");
    expect(healed[0].messages).toHaveLength(2);
    expect(healed[0].messages[1].content).toBe("The answer.");
    expect(writeTranscript).toHaveBeenCalledTimes(1);
  });

  it("settles a stuck turn from a failed run instead of leaving it spinning", async () => {
    vi.mocked(listRunsFromRuntime).mockResolvedValue([
      run({
        status: "failed",
        output: null,
        error: { code: "RUN_ORPHANED", message: "the runtime restarted while this run was in flight" },
      }),
    ]);
    const conversations = [transcript("chat_1", [user(), placeholder()])];

    const healed = await reconcileStuckTranscripts(conversations);

    expect(healed[0].messages[1].content).toBe("");
    expect(healed[0].messages[1].status).toBe("error");
    expect(healed[0].messages[1].error).toEqual({
      code: "RUN_ORPHANED",
      message: "the runtime restarted while this run was in flight",
    });
    expect(writeTranscript).toHaveBeenCalledTimes(1);
  });

  it("marks a cancelled run as stopped, not an error", async () => {
    vi.mocked(listRunsFromRuntime).mockResolvedValue([run({ status: "cancelled", output: null })]);
    const healed = await reconcileStuckTranscripts([transcript("chat_1", [user(), placeholder()])]);
    expect(healed[0].messages[1].status).toBe("cancelled");
    expect(healed[0].messages[1].error).toBeUndefined();
    expect(writeTranscript).toHaveBeenCalledTimes(1);
  });

  it("leaves a still-running run's placeholder for the live reattach path", async () => {
    vi.mocked(listRunsFromRuntime).mockResolvedValue([run({ status: "running", output: null })]);
    const conversations = [transcript("chat_1", [user(), placeholder()])];

    const healed = await reconcileStuckTranscripts(conversations);

    expect(healed[0].messages[1].content).toBe("");
    expect(writeTranscript).not.toHaveBeenCalled();
  });

  it("is a no-op when nothing is stuck (no runtime call)", async () => {
    const healed = await reconcileStuckTranscripts([transcript("chat_1", [user(), { id: "a", role: "assistant", content: "done", status: "completed" }])]);
    expect(healed).toHaveLength(1);
    expect(listRunsFromRuntime).not.toHaveBeenCalled();
  });

  it("rebuilds a conversation with zero messages from its session's runs", async () => {
    vi.mocked(listRunsFromRuntime).mockResolvedValue([
      run({ id: "run_old", input: { query: "first question" }, output: "first answer" }),
      run({ id: "run_new", sessionId: "chat_1", input: { query: "second question" }, output: "second answer" }),
    ]);
    const healed = await reconcileStuckTranscripts([transcript("chat_1", [])]);

    expect(listRunsFromRuntime).toHaveBeenCalledWith(200, "chat_1");
    expect(healed[0].messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(healed[0].messages.map((m) => m.content)).toEqual([
      "first question",
      "first answer",
      "second question",
      "second answer",
    ]);
    expect(writeTranscript).toHaveBeenCalledTimes(1);
  });

  it("leaves an empty conversation alone when the session has no runs", async () => {
    vi.mocked(listRunsFromRuntime).mockResolvedValue([]);
    const healed = await reconcileStuckTranscripts([transcript("chat_empty", [])]);
    expect(healed[0].messages).toEqual([]);
    expect(writeTranscript).not.toHaveBeenCalled();
  });
});

describe("messagesFromRuns", () => {
  it("rebuilds prompts in chronological order and records failed runs as errors", () => {
    const rebuilt = messagesFromRuns([
      run({
        id: "run_2",
        status: "failed",
        output: null,
        error: { code: "PROVIDER_ERROR", message: "provider down" },
        input: { query: "second" },
        createdAt: new Date(NOW + 60_000).toISOString(),
      }),
      run({ id: "run_1", status: "completed", output: "answer one", input: { query: "first" } }),
    ]);
    expect(rebuilt.map((m) => [m.role, m.content, m.status])).toEqual([
      ["user", "first", undefined],
      ["assistant", "answer one", "completed"],
      ["user", "second", undefined],
      ["assistant", "", "error"],
    ]);
    expect(rebuilt[3].error?.message).toBe("provider down");
    expect(rebuilt[3].runId).toBe("run_2");
  });

  it("ignores runs with no query text", () => {
    expect(messagesFromRuns([run({ input: { query: "   " } })])).toEqual([]);
  });
});
