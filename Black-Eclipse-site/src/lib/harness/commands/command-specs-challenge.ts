// ─── Challenge command spec (`/challenge`, alias `/redteam`) ─────────────────
// Rewrites the turn into an agent instruction that red-teams the user's thesis:
// verify every claim with tools, present the strongest counter-case first, and
// state the falsification condition. Pure agent turn — preserves streaming and
// conversation history, and grants no capability.

import type { CommandSpec } from "./command-registry";

export function challengeCommandSpecs(V: string): CommandSpec[] {
  return [
    {
      id: "runtime.challenge",
      name: "challenge",
      aliases: ["redteam"],
      summary: "Red-team a thesis: verify claims, argue the counter-case, name what would change your mind.",
      description:
        "Run this turn in Red-team challenge mode. Eclipse verifies every embedded claim, number and " +
        "assumption with its tools, presents the strongest counter-case and tail risks first, states the " +
        "falsification condition, and only then says what still holds. If you want the requested output " +
        "anyway, it delivers it and names the specific parts that are wrong or risky. Guidance only; it " +
        "grants no capability and never overrides a safety or trading guardrail.",
      category: "runtime",
      tags: ["mode", "challenge", "red-team", "reasoning"],
      version: V,
      status: "available",
      args: [
        {
          name: "thesis",
          description: "The thesis, plan or claim to challenge.",
          required: false,
          variadic: true,
        },
      ],
      flags: [],
      handler: { type: "agent", target: "agent.challenge" },
      permissions: { approval: "none" },
      risk: "none",
      executionMode: "sync",
      output: {
        type: "markdown",
        summary: "A red-team assessment: where Eclipse disagrees, premise vs verified evidence, and what would change its mind.",
      },
      examples: [
        "/challenge NVDA will keep rallying because AI demand is unlimited",
        "/redteam my 20-parameter strategy has a 3.5 Sharpe",
      ],
    },
  ];
}
