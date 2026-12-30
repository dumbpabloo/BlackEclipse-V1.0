import { describe, it, expect } from "vitest";

import { buildAgentInstruction } from "./command-agent";
import { resolveCommand, type CommandSpec } from "./command-registry";

const projectBrief: CommandSpec = {
  ...resolveCommand("skill")!,
  id: "project.brief",
  name: "brief",
  aliases: [],
  summary: "Morning brief",
  description: "Produce a morning brief.",
  handler: { type: "agent", target: "agent.plugin" },
  source: "project",
  agentPrompt: "Brief {{focus}} short={{flag.short}} args={{args}}",
  args: [{ name: "focus", description: "Focus", variadic: true }],
  flags: [{ name: "short", description: "Short", type: "boolean" }],
};

describe("buildAgentInstruction /challenge", () => {
  it("rewrites /challenge and /redteam into a red-team directive", () => {
    const cmd = buildAgentInstruction("/challenge NVDA will keep rallying");
    expect(cmd?.command).toBe("challenge");
    expect(cmd?.instruction).toContain("NVDA will keep rallying");
    expect(cmd?.instruction.toLowerCase()).toContain("counter-case");
    expect(cmd?.instruction.toLowerCase()).toContain("falsification");

    const alias = buildAgentInstruction("/redteam my strategy has a 3.5 Sharpe");
    expect(alias?.command).toBe("challenge");
    expect(alias?.instruction).toContain("my strategy has a 3.5 Sharpe");
  });

  it("asks for a thesis when /challenge has no argument", () => {
    const cmd = buildAgentInstruction("/challenge");
    expect(cmd?.command).toBe("challenge");
    expect(cmd?.instruction.toLowerCase()).toContain("ask");
  });
});

describe("buildAgentInstruction", () => {
  it("rewrites /skill into a skill-authoring directive", () => {
    const cmd = buildAgentInstruction("/skill crypto-onchain-research Research tokenomics for a token")!;
    expect(cmd.command).toBe("skill");
    expect(cmd.instruction).toContain("crypto-onchain-research");
    expect(cmd.instruction).toContain("Research tokenomics for a token");
    expect(cmd.instruction).toContain("skill_create");
    expect(cmd.instruction).toContain("Skills page");
  });

  it("interpolates a project command prompt and requires the pack to be supplied", () => {
    const cmd = buildAgentInstruction("/brief rates --short", [projectBrief])!;
    expect(cmd.command).toBe("brief");
    expect(cmd.instruction).toBe("Brief rates short=true args=rates");
    expect(buildAgentInstruction("/brief rates")).toBeNull();
  });

  it("asks for details when only a name is given", () => {
    const cmd = buildAgentInstruction("/skill my-skill")!;
    expect(cmd.command).toBe("skill");
    expect(cmd.instruction).toMatch(/ask the\s+user|not given/i);
  });

  it("passes the category flag through", () => {
    const cmd = buildAgentInstruction("/skill r-review Review risk --category finance")!;
    expect(cmd.instruction).toContain("finance");
  });

  it("returns null for non-agent commands and ordinary text", () => {
    expect(buildAgentInstruction("/skills run foo")).toBeNull();
    expect(buildAgentInstruction("/eclipsesdk build a page")).toBeNull();
    expect(buildAgentInstruction("hello there")).toBeNull();
    expect(buildAgentInstruction(null)).toBeNull();
  });

  it("rewrites /anatomy into an isometric-figure directive", () => {
    const cmd = buildAgentInstruction("/anatomy how a cache works")!;
    expect(cmd.command).toBe("anatomy");
    expect(cmd.instruction).toContain("how a cache works");
    expect(cmd.instruction).toContain("anatomy");
    expect(cmd.instruction).toContain("response_block_schema");
    expect(cmd.instruction).toContain("eclipse-response");
  });

  it("asks what to illustrate when no subject is given", () => {
    const cmd = buildAgentInstruction("/anatomy")!;
    expect(cmd.command).toBe("anatomy");
    expect(cmd.instruction).toMatch(/ask the user/i);
  });

  it("honours --animated by asking for step-through stages", () => {
    const cmd = buildAgentInstruction("/anatomy a data pipeline --animated")!;
    expect(cmd.instruction).toContain("stages");
    expect(cmd.instruction).toContain("animate");
  });

  it("rewrites /visual into a chart directive with the full chart-type set", () => {
    const cmd = buildAgentInstruction("/visual quarterly revenue by segment")!;
    expect(cmd.command).toBe("visual");
    expect(cmd.instruction).toContain("quarterly revenue by segment");
    expect(cmd.instruction).toContain("chart");
    expect(cmd.instruction).toContain("response_block_schema");
    expect(cmd.instruction).toContain("eclipse-response");
    expect(cmd.instruction).toContain("waterfall");
  });

  it("passes /visual flags through and asks for a subject when none is given", () => {
    const forced = buildAgentInstruction("/visual --type waterfall --symbol BTC how it moved")!;
    expect(forced.instruction).toContain("waterfall");
    expect(forced.instruction).toContain("BTC");
    const bare = buildAgentInstruction("/visual")!;
    expect(bare.command).toBe("visual");
    expect(bare.instruction).toMatch(/ask the user/i);
  });

  it("rewrites /subagents into a bounded swarm directive", () => {
    const cmd = buildAgentInstruction("/subagents review NVDA across fundamentals, valuation and risk")!;
    expect(cmd.command).toBe("subagents");
    expect(cmd.instruction).toContain("review NVDA across fundamentals, valuation and risk");
    expect(cmd.instruction).toContain("delegate");
    expect(cmd.instruction).toContain("split");
    expect(cmd.instruction).toContain("best_of");
    expect(cmd.instruction).toContain("aggregate");
    expect(cmd.instruction).toContain("4 children");
    expect(cmd.instruction).toMatch(/unconfirmed/i);
  });

  it("asks for a goal and spawns nothing when /subagents is bare", () => {
    const cmd = buildAgentInstruction("/subagents")!;
    expect(cmd.command).toBe("subagents");
    expect(cmd.instruction).toMatch(/do not spawn anything/i);
    expect(cmd.instruction).toContain("--mode");
    expect(cmd.instruction).toContain("depth 2");
  });

  it("honours /subagents mode, parts, specialists and isolation", () => {
    const cmd = buildAgentInstruction(
      "/subagents --mode best_of --parts 9 --agents research,valuation --isolate pick the best cache",
    )!;
    expect(cmd.instruction).toContain("Mode: best_of");
    expect(cmd.instruction).toContain("Requested parts: 4");
    expect(cmd.instruction).toContain("research-agent, valuation-agent");
    expect(cmd.instruction).toContain("isolated: true");
    expect(cmd.instruction).toMatch(/never claim a merge/i);
  });

  it("warns that background is conditional on the async tool", () => {
    const cmd = buildAgentInstruction("/subagents --background mine the filings")!;
    expect(cmd.instruction).toContain("delegate_async");
    expect(cmd.instruction).toMatch(/never claim a background job started/i);
  });

  it("resolves the swarm alias", () => {
    expect(resolveCommand("swarm")?.id).toBe("runtime.subagents");
    expect(buildAgentInstruction("/swarm compare two suppliers")!.command).toBe("subagents");
  });
});
