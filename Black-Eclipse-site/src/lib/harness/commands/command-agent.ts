// ─── Agent-turn slash commands ────────────────────────────────────────────────
// Some commands do not execute directly — they rewrite the chat query into a
// directive and let the NORMAL agent turn do the work (preserving streaming and
// conversation history). `/skill` is the first: it tells Eclipse to author a new
// reusable skill. Pure: no clients, no I/O.

import { bindArgs, parseCommandInvocation, tokenizeArgs, type BoundArgs } from "./command-parser";
import type { CommandSpec } from "./command-registry";

export interface AgentCommand {
  /** The canonical command name (e.g. "skill"). */
  command: string;
  /** The rewritten instruction to send to the agent instead of the raw text. */
  instruction: string;
}

type InstructionBuilder = (spec: CommandSpec, args: BoundArgs) => string;

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/**
 * Map a short roster name ("research", "valuation") to the id the delegation
 * engine can actually run. Unknown ids pass through unchanged so a custom
 * preset is never silently rewritten.
 */
const SPECIALIST_IDS: Record<string, string> = {
  research: "research-agent",
  financial: "financial-agent",
  valuation: "valuation-agent",
  risk: "risk-agent",
  "market-data": "market-data-agent",
  marketdata: "market-data-agent",
  news: "news-agent",
  coding: "code-agent",
  code: "code-agent",
  qa: "qa-agent",
  security: "security-agent",
  trading: "trading-agent",
  supervisor: "supervisor-agent",
  orchestrator: "eclipse-orchestrator",
};

function specialistIds(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return raw
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)
    .map((name) => SPECIALIST_IDS[name] ?? name);
}

function boundNumber(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.trunc(raw);
  if (typeof raw === "string" && raw.trim() !== "") {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
  }
  return 0;
}

const BUILDERS: Record<string, InstructionBuilder> = {
  "agent.skill.author": (_spec, args) => {
    const name = str(args.positionals.name).trim();
    const description = (Array.isArray(args.positionals.description) ? (args.positionals.description as string[]) : [])
      .join(" ")
      .trim();
    const category = typeof args.flags.category === "string" ? args.flags.category : "";
    return [
      "Author a new reusable skill for Eclipse itself.",
      "",
      `Skill name: ${name ? `\`${name}\`` : "(not given — choose a short kebab-case name)"}`,
      `What it should do: ${description || "(not given)"}`,
      category ? `Category: ${category}` : "",
      "",
      "Follow this exactly:",
      "1. If the name or what-it-should-do is missing or too vague to build a reusable procedure, ask the",
      "   user for the missing details and STOP — create nothing yet.",
      "2. Otherwise call the `skill_create` tool with: a short kebab-case id and name, a one-line",
      "   description, concise step-by-step instructions, the category, the MINIMAL required tools and",
      "   permissions, and an input schema if the skill takes inputs. Never request broad permissions.",
      "3. `skill_create` requires a single-use operator approval: say you are asking for approval before",
      "   you call it.",
      "4. After the tool result confirms creation, tell the user the skill id and that it is now on the",
      "   Skills page, where they can view, edit, enable, or run it. Never claim a skill was created",
      "   unless the tool result confirms it.",
    ]
      .filter((line) => line !== "")
      .join("\n");
  },
  "agent.anatomy": (_spec, args) => {
    const subject = (Array.isArray(args.positionals.subject) ? (args.positionals.subject as string[]) : [])
      .join(" ")
      .trim();
    const audience = typeof args.flags.audience === "string" ? args.flags.audience : "";
    const animated = args.flags.animated === true;
    return [
      "Explain the following as ONE interactive 3D mechanism model, rendered inline in chat as a `model3d` block (the /anatomy 3D figure):",
      "",
      `Subject: ${subject || "(not given — ask the user what to illustrate and STOP, building nothing yet)"}`,
      audience ? `Audience: ${audience}` : "",
      "",
      "Follow this exactly:",
      "1. Consult `response_block_schema` for the `model3d` block and use its EXACT field names; a drifted field degrades the model.",
      "2. Author a SCENE, never meshes, shaders or code. `parts[]` — each with an id, a placement (`position`/`rotation`/`scale`),",
      "   an optional `parent` for assemblies, `material`/`tone`/`lit`/`label`, and geometry: either a `kind` or a `recipe`.",
      "   KINDS: `box` · `cylinder` · `cone` · `sphere` · `torus` · `lathe` (a `profile` of `[z, radius]` pairs) · `extrude`",
      "   (a `points` polygon) · `tube` (a `path` of [x,y,z]) · `gear` (`teeth`/`toothDepth`).",
      "   RECIPES (PREFER these for real machines): `motor` · `gearbox` · `pump` · `valve` · `gauge` · `tank` · `bearing` ·",
      "   `gear` · `pulley` · `belt-drive` · `frame` · `bracket` · `fan` · `heat-exchanger` · `pcb` · `lever` · `spring`.",
      "   A recipe node takes `params` (numbers) plus the same transform; it expands into a detailed assembly. Use only the",
      "   recipe's real parameter keys — an unknown key is reported as a diagnostic. `tone` is the",
      "   shared status vocabulary (neutral/info/success/warning/danger).",
      "3. Build a real machine, not a diagram: compose 8–30 nodes from RECIPES and primitives, add structure (a `frame` or",
      "   `bracket`), the moving mechanism (a `gear`, `pulley`, `lever`), and exactly one lit subject (`lit: true`). Place",
      "   parts in world units with z up; the whole scene is dropped onto the ground automatically. Give each node a short id",
      "   and a descriptive label (it is listed in a numbered key under the model). Do not claim hover/inspection it lacks.",
      "4. Give each REAL component a node and each REAL connection a `wire`; every label must be true to how it actually works.",
      "   Never invent a component, a recipe or a value.",
      animated
        ? "4. Add `stages` (label, note, readout, lit[] of part ids) that step through the mechanism, and set `animate: true`."
        : "4. Add `stages` only if the mechanism has a natural sequence of steps.",
      "5. Emit the SAME labels/numbers in your prose as in the model; keep prose to a short lead-in and an explanation of what",
      "   the model shows. Do not repeat the model's content as a list.",
      "6. Wrap it in ONE ```eclipse-response fence and nothing else that duplicates it:",
      '   {"blocks":[{"type":"model3d", ...}]}',
    ]
      .filter((line) => line !== "")
      .join("\n");
  },
  "agent.plugin": (spec, args) => {
    const template = spec.agentPrompt?.trim() ?? "";
    if (!template) return "";
    const vars: Record<string, string> = { args: args.all.join(" ") };
    for (const [name, value] of Object.entries(args.positionals)) {
      vars[name] = Array.isArray(value) ? value.join(" ") : String(value ?? "");
    }
    for (const [name, value] of Object.entries(args.flags)) {
      vars[`flag.${name}`] = String(value);
    }
    return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_match, key: string) => vars[key] ?? "");
  },

  "agent.subagents": (_spec, args) => {
    const goal = (Array.isArray(args.positionals.goal) ? (args.positionals.goal as string[]) : [])
      .join(" ")
      .trim();
    const mode = typeof args.flags.mode === "string" ? args.flags.mode.trim() : "";
    const parts = boundNumber(args.flags.parts);
    const agents = specialistIds(args.flags.agents);
    const isolate = args.flags.isolate === true;
    const background = args.flags.background === true;

    if (!goal) {
      return [
        "The user typed `/subagents` with no goal. Do NOT spawn anything.",
        "Reply with a short usage card:",
        "`/subagents <goal> [--mode auto|split|best_of] [--parts 2-4] [--agents research,valuation,risk] [--isolate] [--background]`",
        "State the real limits: at most 4 parts at once, depth 2, and every part runs with this run's limits — it cannot do anything this run could not.",
        "Give one or two concrete examples, then ask what goal to run.",
      ].join("\n");
    }

    return [
      "Run the `/subagents` agent swarm for this goal:",
      "",
      `Goal: ${goal}`,
      mode ? `Mode: ${mode}` : "Mode: auto (choose split or best_of)",
      parts > 0 ? `Requested parts: ${Math.min(parts, 4)}` : "",
      agents.length ? `Preferred specialist ids: ${agents.join(", ")}` : "",
      isolate ? "Write isolation: on (each writing part gets a disposable worktree; the parent gets a diff)." : "",
      background ? "Background execution: requested." : "",
      "",
      "Follow this exactly:",
      "1. Decide the shape BEFORE spawning:",
      "   - `split`: the goal breaks into independent sub-questions that can be answered without each other (one company each, one file each, one source each, one hypothesis each).",
      "   - `best_of`: one answer is wanted and several approaches are genuinely plausible, so competing attempts should be compared.",
      "   - If the goal is a single question, or the parts would depend on each other, do NOT spawn: do the work directly and say plainly that a swarm would add cost without independent work.",
      "2. If the goal is too vague to state at least one concrete part, ask ONE short clarifying question and STOP. Spawn nothing.",
      "3. Call the `delegate` tool ONCE with a real fan-out:",
      "   - split: `children` (2-4). Each child needs `goal` (one outcome), plus optional `context` (only what that part needs), `approach` (a short angle), and `agent_id` from the roster below.",
      "   - best_of: `goal` plus `count` (2-4), with optional `approaches`, `models` (same provider only) and `temperatures` so the attempts genuinely differ.",
      "   - Set `title` to a short label for the whole run. Set `aggregate` to `list` for split (or `merge_claims` when combining findings), and `compare` for best_of.",
      "   - Never send duplicate goals, never exceed 4 children, and never nest another delegation unless a part genuinely needs it (depth is capped at 2).",
      "4. Use a specialist only when the part matches its role; otherwise leave `agent_id` off and the part inherits this agent.",
      `   Available specialist ids: ${agents.length ? agents.join(", ") : "research-agent, financial-agent, valuation-agent, risk-agent, market-data-agent, qa-agent"}.`,
      isolate
        ? "5. `--isolate` was requested: set `isolated: true` on writing parts. The parent receives a diff handle; never claim a merge happened."
        : "5. Do not set `isolated` unless a part writes files and the user asked for isolation.",
      background
        ? "6. Background was requested: use `delegate_async` instead of `delegate` ONLY if that tool is available. If it is off or unavailable, say background delegation is off and run `delegate` synchronously. Never claim a background job started unless the tool returned a delegation id."
        : "6. Run synchronously with `delegate`. Do not claim a background job started.",
      "7. The app draws the per-part rows from real `delegation.*` events. Do not invent statuses, and wait for the tool result before describing progress.",
      "8. Synthesize ONE answer. Repeat a child claim only when the result carries a checkable handle (a run id, a path inside the workspace, or a recorded check); otherwise mark it unconfirmed. Disclose failed, timed-out, refused or skipped parts instead of filling their gap.",
      "9. Never invent a number, source, result or file. Use only what the tools returned or what is already in the conversation. Do not describe internals (tokens, child ids, machinery) unless the user asks; report the outcome and the evidence.",
    ]
      .filter((line) => line !== "")
      .join("\n");
  },

  "agent.deck": (_spec, args) => {
    const subject = (Array.isArray(args.positionals.subject) ? (args.positionals.subject as string[]) : [])
      .join(" ")
      .trim();
    const theme = typeof args.flags.theme === "string" ? args.flags.theme.trim() : "";
    const slideCount = typeof args.flags.slides === "number" ? args.flags.slides
      : typeof args.flags.slides === "string" ? Number(args.flags.slides) : 0;
    return [
      "Build a real presentation (a `deck` artifact plus a .pptx export) for this request:",
      "",
      `Subject: ${subject || "(not given — ask the user what the deck is about and STOP, building nothing yet)"}`,
      theme ? `Theme: ${theme}` : "",
      Number.isFinite(slideCount) && slideCount > 0 ? `Target slide count: ${Math.min(slideCount, 120)}` : "",
      "",
      "Follow this exactly:",
      "1. Call `presentation_create` with a `title`, an optional `theme`, and `slides[]`. Each slide has a `layout`:",
      "   `title` · `section` · `agenda` · `bullets` · `two_column` · `statement` · `quote` · `metric_row` · `table` ·",
      "   `chart` · `image_full` · `image_right` · `closing` — plus the fields that layout uses (`bullets`, `left`/`right`,",
      "   `metrics`, `table`, `chart`, `image`, `notes`, `source`).",
      "2. Use only real data you can source with your tools (JDdS, market data, portfolio, research) or facts already in the",
      "   conversation. Never invent a number, a peer, a date or a citation. Every non-obvious figure carries a `source` line",
      "   or is labelled as computed.",
      "3. For a chart slide, put the actual `categories` and `series` in the chart. If — and only if — you name a market",
      "   series via `dataSources`, the runtime resolves it once and stores the series in the deck. An unresolved chart is",
      "   exported as UNAVAILABLE; never fill it with a made-up shape.",
      "4. A deck is not a document: at most 7 bullets per slide, short lines, one idea per slide. Put detail in speaker",
      "   `notes`. Use `metric_row` for 1-4 KPIs, `table` for a real comparison, `statement` for one line.",
      "5. `presentation_create` returns the deck artifact id, the slide count and the ABSOLUTE path of the exported .pptx.",
      "   Report exactly what the tool returned. If the export failed, say so and give the deck artifact id — never claim a",
      "   file exists when the tool did not return a path.",
      "6. Tell the user the deck is editable and can be presented from Canvas (Open in Canvas / Export .pptx). For later",
      "   changes use `presentation_edit` with the current `baseVersion`; for a new export use `presentation_export`.",
    ]
      .filter((line) => line !== "")
      .join("\n");
  },

  "agent.challenge": (_spec, args) => {
    const thesis = (Array.isArray(args.positionals.thesis) ? (args.positionals.thesis as string[]) : [])
      .join(" ")
      .trim();
    if (!thesis) {
      return [
        "The user typed `/challenge` with no thesis to challenge. Do NOT run tools or invent a thesis.",
        "Reply briefly: ask what thesis, plan or claim they want red-teamed, and give one concrete example:",
        "`/challenge NVDA will keep rallying because AI demand is unlimited`.",
      ].join(" ");
    }
    return [
      "Red-team the following thesis/claim/plan before agreeing with any part of it:",
      "",
      `Thesis: ${thesis}`,
      "",
      "Follow this exactly:",
      "1. Treat every embedded figure, date, causal claim and assumption as a claim to verify with your bound tools, not as fact.",
      "2. Present the strongest counter-case FIRST: the evidence against, tail risks, and what would have to be true for the thesis to fail.",
      "3. Name the falsification condition(s): the specific evidence or event that would change the conclusion.",
      "4. Only after that, say what still holds — if anything.",
      "5. If something in the thesis is wrong, say so plainly in the first sentence; never open with fake validation.",
      "6. If the user wants the requested output anyway, deliver it and explicitly list the parts that are wrong, risky or unsupported.",
      "Use this scannable shape when disagreeing: 'Where I disagree' (one sentence); 'Your premise vs verified evidence' (numbers, sources, dates); 'What would change my mind' (falsification condition).",
      "Never invent a number, source or result. Mark missing data UNAVAILABLE.",
    ].join("\n");
  },

  "agent.visual": (_spec, args) => {
    const subject = (Array.isArray(args.positionals.subject) ? (args.positionals.subject as string[]) : [])
      .join(" ")
      .trim();
    const forcedType = typeof args.flags.type === "string" ? args.flags.type.trim() : "";
    const symbol = typeof args.flags.symbol === "string" ? args.flags.symbol.trim() : "";
    return [
      "Render the following as ONE data visualization, inline in chat as a `chart` block (the /visual chart):",
      "",
      `Subject: ${subject || "(not given — ask the user what to chart and STOP, plotting nothing yet)"}`,
      forcedType ? `Requested chart type: ${forcedType}` : "",
      symbol ? `Symbol to plot: ${symbol}` : "",
      "",
      "Follow this exactly:",
      "1. Consult `response_block_schema` for the `chart` block and use its EXACT field names; a drifted field degrades the chart.",
      "2. Choose the best `chartType` for the data: `line` · `area` · `bar` · `stacked_bar` · `grouped_bar` · `histogram` ·",
      "   `pie` · `scatter` · `bubble` · `heatmap` · `treemap` · `sunburst` · `funnel` · `gauge` · `radar` · `waterfall`.",
      "   Use the app's default green/red palette — do not pass per-series colours unless the user asks for specific ones.",
      "3. Retrieve REAL data with your tools (JDdS, market data, portfolio, research) or use figures already present in the",
      "   conversation. NEVER invent, estimate or smooth a value. If the data is unavailable, say so plainly and emit NO chart.",
      "4. Put each line in `series[]` with a `name` and `data` (numbers; `[x, y]` pairs for scatter; `[x, y, value]` triples for",
      "   bubble/heatmap). Use `categories` for the x-axis or the slice/label names, and set `unit`/`currency`/`xLabel`/`yLabel`/",
      "   `source`/`asOf` whenever they are known so the chart is honest about where its numbers came from.",
      "5. Wrap it in ONE ```eclipse-response fence as `{\"blocks\":[{\"type\":\"chart\", ...}]}` and keep prose to a short lead-in",
      "   plus a sentence on what the chart shows. Do not repeat the chart's data as a list or table.",
    ]
      .filter((line) => line !== "")
      .join("\n");
  },
};

/**
 * If `text` is a leading `/command` whose handler is an agent turn, return the
 * command name and the rewritten instruction. Otherwise null (ordinary text, an
 * unknown token, or a directly-executed command).
 */
export function buildAgentInstruction(
  text: string | null | undefined,
  extra: readonly CommandSpec[] = [],
): AgentCommand | null {
  const invocation = parseCommandInvocation(text, extra);
  if (!invocation?.spec || invocation.spec.handler.type !== "agent") return null;
  const builder = BUILDERS[invocation.spec.handler.target];
  if (!builder) return null;
  const args = bindArgs(invocation.spec, tokenizeArgs(invocation.rest));
  const instruction = builder(invocation.spec, args).trim();
  return instruction ? { command: invocation.spec.name, instruction } : null;
}
