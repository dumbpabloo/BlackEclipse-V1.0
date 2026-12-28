import { describe, it, expect, vi, afterEach } from "vitest";
import { statusFromEvent, unwrapEventPayload, getAgentProvider } from "./registry";

// Regression: the runtime wraps events in a full envelope
// (`{ type, data: { text } }`). Reading `data.text` off the envelope silently
// yielded "" for every token, so the answer never streamed — it appeared whole
// at the end. These tests pin the unwrap that fixed it.

describe("unwrapEventPayload", () => {
  it("unwraps a runtime event envelope to its inner data", () => {
    const envelope = {
      id: "evt_1",
      runId: "run_1",
      type: "model.delta",
      seq: 4,
      data: { text: "I'll pull the latest", finalizing: false },
      transient: true,
    };
    const payload = unwrapEventPayload(envelope);
    expect(payload.text).toBe("I'll pull the latest");
  });

  it("leaves a front-door client.* event untouched", () => {
    const payload = unwrapEventPayload({ output: "final answer", status: "completed" });
    expect(payload.output).toBe("final answer");
  });

  it("carries the event type through for envelope payloads", () => {
    const payload = unwrapEventPayload({ type: "tool.requested", data: { name: "market_get_quote" } });
    expect(payload.name).toBe("market_get_quote");
    expect(payload.eventType).toBe("tool.requested");
  });

  it("does not mistake an array data field for an envelope", () => {
    const payload = unwrapEventPayload({ data: [1, 2, 3], text: "keep" });
    expect(payload.text).toBe("keep");
  });
});

describe("statusFromEvent", () => {
  it("maps tool events to a labelled status with the tool name", () => {
    const status = statusFromEvent("tool.requested", { name: "market_get_quote" });
    expect(status?.phase).toBe("tool");
    expect(status?.label).toContain("market_get_quote");
  });

  it("maps model.delta to writing", () => {
    expect(statusFromEvent("model.delta", { text: "x" })?.phase).toBe("writing");
  });

  it("returns null for an unknown event", () => {
    expect(statusFromEvent("something.else", {})).toBeNull();
  });
});

describe("eclipseAgent chat — a refused request", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not repeat a request the front door refused, and keeps the code", async () => {
    // The old 4 000-char cap made a long message fail with a bare
    // "Something went wrong". A refused request must fail ONCE, with the
    // front door's code, instead of being sent again down the fallback path.
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: "message is too long", code: "INVALID_INPUT" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      getAgentProvider().chat([{ role: "user", content: "a long message" }], undefined, {
        onEvent: () => {},
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT", status: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rides out RUNTIME_UNAVAILABLE while the runtime is still booting", async () => {
    const encoder = new TextEncoder();
    const fetchMock = vi.fn(async () => {
      if (fetchMock.mock.calls.length === 1) {
        return new Response(JSON.stringify({ error: "runtime unavailable", code: "RUNTIME_UNAVAILABLE" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('event: client.final\ndata: {"output":"ready now","status":"completed"}\n\n'),
          );
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const reply = await getAgentProvider().chat([{ role: "user", content: "hello" }], undefined, {
      onEvent: () => {},
    });

    expect(reply).toBe("ready now");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not repeat a non-boot server failure", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: "runtime failed", code: "RUNTIME_FAILED" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      getAgentProvider().chat([{ role: "user", content: "hello" }], undefined, {
        onEvent: () => {},
      }),
    ).rejects.toMatchObject({ code: "RUNTIME_FAILED", status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rides out a cold runtime boot instead of failing the first message", async () => {
    // A cold Python start answers 503 RUNTIME_STARTING for a few seconds after
    // a restart. That is a boot, not a failure: the turn must be retried and
    // sent once the runtime is ready, with a visible "starting" status.
    const encoder = new TextEncoder();
    const fetchMock = vi.fn(async () => {
      if (fetchMock.mock.calls.length === 1) {
        return new Response(JSON.stringify({ error: "starting", code: "RUNTIME_STARTING" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('event: client.final\ndata: {"output":"ready now","status":"completed"}\n\n'),
          );
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const statuses: string[] = [];
    const reply = await getAgentProvider().chat([{ role: "user", content: "hello" }], undefined, {
      onEvent: () => {},
      onStatus: (status) => statuses.push(status.label),
    });

    expect(reply).toBe("ready now");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(statuses.some((label) => label.includes("Starting Eclipse"))).toBe(true);
  });

  it("falls back to the one-shot path when the streaming endpoint is missing", async () => {
    // An older front door has no /stream route: the one-shot path still works.
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/stream")) {
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      }
      return new Response(JSON.stringify({ content: "the answer" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const reply = await getAgentProvider().chat([{ role: "user", content: "hello" }], undefined, {
      onEvent: () => {},
    });
    expect(reply).toBe("the answer");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("follows a run that outlives the one-shot endpoint instead of returning its notice", async () => {
    // The one-shot route stops WAITING at its soft deadline and answers 202
    // `running` with a notice + run id while the runtime keeps working. That
    // notice is not the agent's reply: the caller must follow the run.
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/stream")) {
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      }
      if (url.includes("/api/harness/runs/run_long")) {
        return new Response(JSON.stringify({ run: { status: "completed", output: "the real answer" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          success: true,
          status: "running",
          runId: "run_long",
          content: "This run is still working and has outlived the one-shot chat endpoint.",
        }),
        { status: 202, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const reply = await getAgentProvider().chat([{ role: "user", content: "hello" }], undefined, {
      onEvent: () => {},
    });

    expect(reply).toBe("the real answer");
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes("/api/harness/runs/run_long")),
    ).toBe(true);
  });

  it("forwards the active app chart theme and palette", async () => {
    const encoder = new TextEncoder();
    const fetchMock = vi.fn(async () => new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('event: client.final\ndata: {"output":"ok","status":"completed"}\n\n'),
          );
          controller.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    ));
    vi.stubGlobal("fetch", fetchMock);
    await getAgentProvider().chat([{ role: "user", content: "draw a chart" }], undefined, {
      onEvent: () => {},
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as {
      chartTheme?: string;
      chartPalette?: { series?: string[]; up?: string; down?: string };
    };
    expect(body.chartTheme).toMatch(/^eclipse-(dark|light)$/);
    expect(Array.isArray(body.chartPalette?.series)).toBe(true);
    expect(body.chartPalette?.up).toMatch(/^#[0-9a-f]{6}$/i);
    expect(body.chartPalette?.down).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("forwards a bot's own brain, private memory, model pin and images", async () => {
    // A bot turn is not a second, narrower chat: the same request carries the
    // bot's preset, its private conversation bucket, its pinned model and the
    // reference images. Dropping any of these silently demotes the bot.
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response('event: client.final\ndata: {"output":"ok"}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const images = [
      { dataUrl: "data:image/png;base64," + "A".repeat(64), caption: "pattern", mime: "image/png" },
    ];
    await getAgentProvider().chat([{ role: "user", content: "hi" }], undefined, {
      agentId: "code-agent",
      chatId: "bot-b1",
      memoryScope: "conversation",
      model: "pinned-model",
      modelProvider: "ollama",
      images,
      onEvent: () => {},
    });

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      agentId: "code-agent",
      chatId: "bot-b1",
      memoryScope: "conversation",
      model: "pinned-model",
      modelProvider: "ollama",
      images,
    });
  });

  it("recovers a run whose stream goes quiet instead of hanging", async () => {
    // A runtime restart (or a dead socket) stops the frames without closing the
    // response. Before the idle watchdog the bubble sat on "working" until the
    // stall watchdog failed the run minutes later.
    (globalThis as { __BE_STREAM_IDLE_MS__?: number }).__BE_STREAM_IDLE_MS__ = 25;
    const encoder = new TextEncoder();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/harness/runs/run_stall")) {
        return new Response(JSON.stringify({ run: { status: "completed", output: "recovered" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      // Send the run id, then never send another frame and never close.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('event: client.run\ndata: {"runId":"run_stall","documentsUsed":[]}\n\n'),
          );
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const reply = await getAgentProvider().chat([{ role: "user", content: "hello" }], undefined, {
        onEvent: () => {},
      });
      expect(reply).toBe("recovered");
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes("run_stall"))).toBe(true);
    } finally {
      delete (globalThis as { __BE_STREAM_IDLE_MS__?: number }).__BE_STREAM_IDLE_MS__;
    }
  });

  it("recovers when the stream dies before the first frame", async () => {
    // The client mints the run id, so recovery must not depend on the server
    // echoing it. A socket that dies immediately used to throw even though the
    // run existed and its id was already known.
    (globalThis as { __BE_STREAM_IDLE_MS__?: number }).__BE_STREAM_IDLE_MS__ = 25;
    let minted = "";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/harness/runs/")) {
        return new Response(JSON.stringify({ run: { status: "completed", output: "recovered-early" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      // Accept the POST, then never send a frame and never close.
      return new Response(new ReadableStream<Uint8Array>({ start() {} }), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const reply = await getAgentProvider().chat([{ role: "user", content: "hello" }], undefined, {
        onEvent: () => {},
        onRunId: (id) => {
          minted = id;
        },
      });
      expect(reply).toBe("recovered-early");
      expect(minted).toMatch(/^run_/);
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes(`/api/harness/runs/${minted}`)),
      ).toBe(true);
    } finally {
      delete (globalThis as { __BE_STREAM_IDLE_MS__?: number }).__BE_STREAM_IDLE_MS__;
    }
  });

  it("retries a transient failure while recovering the run", async () => {
    (globalThis as { __BE_STREAM_IDLE_MS__?: number }).__BE_STREAM_IDLE_MS__ = 25;
    let runReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/harness/runs/")) {
        runReads += 1;
        if (runReads === 1) throw new TypeError("Failed to fetch");
        return new Response(JSON.stringify({ run: { status: "completed", output: "recovered-after-blip" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(new ReadableStream<Uint8Array>({ start() {} }), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const reply = await getAgentProvider().chat([{ role: "user", content: "hello" }], undefined, {
        onEvent: () => {},
      });
      expect(reply).toBe("recovered-after-blip");
      expect(runReads).toBeGreaterThanOrEqual(2);
    } finally {
      delete (globalThis as { __BE_STREAM_IDLE_MS__?: number }).__BE_STREAM_IDLE_MS__;
    }
  });
});
