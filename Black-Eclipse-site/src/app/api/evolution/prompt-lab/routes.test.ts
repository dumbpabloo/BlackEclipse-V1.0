// Prompt Lab operator proxies: typed runtime calls, no activation in the front
// door, and an honest 503 when the runtime is unavailable.

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class Unavailable extends Error {}
  return {
    Unavailable,
    opportunities: vi.fn(async (_input?: unknown) => [{ id: "opp-1", targetId: "agent.one" }]),
    createOpportunity: vi.fn(async (input: unknown) => ({ id: "opp-1", input })),
    sessions: vi.fn(async (_limit?: unknown) => [{ id: "session-1" }]),
    session: vi.fn(async (id: string) => ({ id, bestScore: 0.8 })),
    startSession: vi.fn(async (input: unknown) => ({ success: true, session: { id: "s", input } })),
    stageSession: vi.fn(async (id: string, input: unknown) => ({
      success: true, staged: { candidateId: `cand-${id}`, input },
    })),
    bindings: vi.fn(async (_targetId?: string) => [{ targetId: "agent.one" }]),
    saveBinding: vi.fn(async (input: unknown) => input),
  };
});

const {
  Unavailable, opportunities, createOpportunity, sessions, session,
  startSession, stageSession, bindings, saveBinding,
} = mocks;

vi.mock("@/lib/harness/clients/prompt-lab-client", () => ({
  listPromptLabOpportunities: (input: unknown) => mocks.opportunities(input),
  createPromptLabOpportunity: (input: unknown) => mocks.createOpportunity(input),
  listPromptLabSessions: (limit: unknown) => mocks.sessions(limit),
  getPromptLabSession: (id: string) => mocks.session(id),
  startPromptLabSession: (input: unknown) => mocks.startSession(input),
  stagePromptLabSession: (id: string, input: unknown) => mocks.stageSession(id, input),
  listPromptLabBindings: (targetId?: string) => mocks.bindings(targetId),
  savePromptLabBinding: (input: unknown) => mocks.saveBinding(input),
}));

vi.mock("@/lib/harness", () => ({ HarnessRuntimeUnavailable: mocks.Unavailable }));

import { GET as opportunitiesGET, POST as opportunitiesPOST } from
  "@/app/api/evolution/prompt-lab/opportunities/route";
import { GET as sessionsGET, POST as sessionsPOST } from
  "@/app/api/evolution/prompt-lab/sessions/route";
import { GET as sessionGET } from
  "@/app/api/evolution/prompt-lab/sessions/[id]/route";
import { POST as stagePOST } from
  "@/app/api/evolution/prompt-lab/sessions/[id]/stage/route";
import { GET as bindingsGET, POST as bindingsPOST } from
  "@/app/api/evolution/prompt-lab/bindings/route";

function req(path: string, body?: unknown): Request {
  return new Request(`http://localhost:3000${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("prompt lab operator proxies", () => {
  it("lists and creates opportunities", async () => {
    const list = await opportunitiesGET(req("/api/evolution/prompt-lab/opportunities?limit=4"));
    expect(list.status).toBe(200);
    expect((await list.json()).opportunities[0].id).toBe("opp-1");
    expect(opportunities).toHaveBeenCalledWith({ status: undefined, limit: 4 });

    const created = await opportunitiesPOST(req("/opportunities", { triggerKind: "drift" }));
    expect(created.status).toBe(200);
    expect(createOpportunity).toHaveBeenCalledWith({ triggerKind: "drift" });
  });

  it("lists, reads and starts sessions", async () => {
    const list = await sessionsGET(req("/sessions?limit=2"));
    expect((await list.json()).sessions[0].id).toBe("session-1");

    const one = await sessionGET(req("/sessions/session-1"), {
      params: Promise.resolve({ id: "session-1" }),
    });
    expect((await one.json()).session.id).toBe("session-1");
    expect(session).toHaveBeenCalledWith("session-1");

    const started = await sessionsPOST(req("/sessions", { target: { id: "t" } }));
    expect((await started.json()).success).toBe(true);
  });

  it("stages a persisted winner and never activates it", async () => {
    const res = await stagePOST(req("/stage", {}), {
      params: Promise.resolve({ id: "session-1" }),
    });
    expect(res.status).toBe(200);
    expect(stageSession).toHaveBeenCalledWith("session-1", {});
    expect((await res.json()).staged.candidateId).toBe("cand-session-1");
  });

  it("lists and saves bindings", async () => {
    const list = await bindingsGET(req("/bindings?targetId=agent.one"));
    expect((await list.json()).bindings[0].targetId).toBe("agent.one");
    expect(bindings).toHaveBeenCalledWith("agent.one");

    const saved = await bindingsPOST(req("/bindings", { targetId: "agent.one" }));
    expect((await saved.json()).binding.targetId).toBe("agent.one");
  });

  it("maps a missing runtime to 503", async () => {
    opportunities.mockRejectedValueOnce(new Unavailable("runtime down"));
    const res = await opportunitiesGET(req("/opportunities"));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("runtime down");
  });
});
