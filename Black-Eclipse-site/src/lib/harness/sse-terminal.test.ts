import { describe, expect, it } from "vitest";
import { createSseTerminalScanner, TERMINAL_RUN_STATUSES } from "./sse-terminal";

describe("createSseTerminalScanner", () => {
  it("finds a run.failed frame split across chunks and extracts the Python-wrapped error", () => {
    const scanner = createSseTerminalScanner();
    expect(scanner.push("id: 1\nevent: model.delta\ndata: {\"text\":\"hi\"}\n\nid: 2\nevent: run.fa")).toBeNull();
    const frame = scanner.push(
      "iled\ndata: {\"data\":{\"error\":{\"code\":\"PROVIDER_ERROR\",\"message\":\"circuit open\"}}}\n\n",
    );
    expect(frame).toEqual({
      status: "failed",
      error: { code: "PROVIDER_ERROR", message: "circuit open" },
    });
    expect(scanner.last?.status).toBe("failed");
  });

  it("maps run.completed and run.cancelled to their statuses without an error", () => {
    const scanner = createSseTerminalScanner();
    expect(scanner.push("event: run.completed\ndata: {\"output\":\"done\"}\n\n")).toEqual({ status: "completed" });
    expect(scanner.push("event: run.cancelled\ndata: {}\n\n")).toEqual({ status: "cancelled" });
    expect(scanner.last?.status).toBe("cancelled");
  });

  it("ignores non-terminal events and flushes a trailing frame without a blank line", () => {
    const scanner = createSseTerminalScanner();
    expect(scanner.push("event: tool.completed\ndata: {\"name\":\"x\"}\n\n")).toBeNull();
    expect(scanner.flush()).toBeNull();
    expect(scanner.push("event: run.failed\ndata: {\"error\":{\"message\":\"boom\"}}")).toBeNull();
    expect(scanner.flush()).toEqual({ status: "failed", error: { message: "boom" } });
  });

  it("treats settled run statuses as terminal", () => {
    expect(TERMINAL_RUN_STATUSES.has("failed")).toBe(true);
    expect(TERMINAL_RUN_STATUSES.has("completed")).toBe(true);
    expect(TERMINAL_RUN_STATUSES.has("running")).toBe(false);
  });
});
