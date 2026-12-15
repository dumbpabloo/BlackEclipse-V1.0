// ─── Composer mode command specs ─────────────────────────────────────────────
// Plan / Quant / Choices / YOLO were only reachable from the composer's controls.
// They are now slash commands (`/plan`, `/quant`, `/choices`, `/yolo`) as well,
// so the mode is set by typing rather than hunting a submenu. The VALUE lives
// client-side (a per-chat localStorage preference), so the handler type is
// `client` and the composer applies it; the registry entry only makes the
// command discoverable and documentable (palette, `/help`, autocomplete).

import type { CommandSpec } from "./command-registry";

interface ModeCommandDef {
  id: string;
  name: "plan" | "quant" | "choices" | "yolo";
  tag: string;
  summary: string;
  description: string;
  values?: readonly string[];
  examples?: readonly string[];
}

const MODE_COMMANDS: readonly ModeCommandDef[] = [
  {
    id: "runtime.plan-mode",
    name: "plan",
    tag: "planning",
    summary: "Set this chat's Plan mode (on / off / auto).",
    description:
      "Set whether Eclipse lays out a plan before doing the work. `on` makes it present a concrete plan and " +
      "wait for your approval; `off` acts without a plan; `auto` plans only when the work is complex enough. " +
      "A per-chat presentation preference — it grants no extra capability. Bare `/plan` turns it on.",
  },
  {
    id: "runtime.quant-mode",
    name: "quant",
    tag: "quant",
    summary: "Set this chat's Quant mode (on / off / auto).",
    description:
      "Set whether this chat uses the quantitative research protocol. `on` opts every run in; `off` suppresses " +
      "it; `auto` lets the runtime's deterministic classifier decide. A per-chat presentation preference — the " +
      "protocol grants no capability it did not already have. Bare `/quant` turns it on.",
  },
  {
    id: "runtime.choices-mode",
    name: "choices",
    tag: "clarification",
    summary: "Set this chat's Choices mode (on / off / auto).",
    description:
      "Set whether Eclipse asks a short question with clickable options when a request is ambiguous. `on` asks " +
      "whenever the intent could go two ways; `off` acts on its best interpretation; `auto` asks only when the " +
      "choice genuinely changes the result. Bare `/choices` turns it on.",
  },
  {
    id: "runtime.yolo-mode",
    name: "yolo",
    tag: "approvals",
    summary: "Set this chat's YOLO mode (on / off).",
    description:
      "When `on`, Eclipse auto-approves routine single-use approval requests in this chat instead of pausing for " +
      "the operator. It never removes a hard denial, the security/hardline floor, deny-class commands, money " +
      "typed confirmations or critical-risk approvals — those still require you. A per-chat preference. Bare " +
      "`/yolo` turns it on.",
    values: ["on", "off"],
    examples: ["/yolo", "/yolo off"],
  },
];

export function modeCommandSpecs(version: string): CommandSpec[] {
  return MODE_COMMANDS.map((def): CommandSpec => ({
    id: def.id,
    name: def.name,
    aliases: [`${def.name}-mode`],
    summary: def.summary,
    description: def.description,
    category: "runtime",
    tags: ["mode", "composer", def.tag],
    version,
    status: "available",
    args: [
      {
        name: "state",
        description: `${(def.values ?? ["on", "off", "auto"]).join(", ")} (default: on).`,
        type: "enum",
        values: [...(def.values ?? ["on", "off", "auto"])],
        default: "on",
      },
    ],
    flags: [],
    handler: { type: "client", target: `client.${def.name}Mode` },
    permissions: { approval: "none" },
    risk: "none",
    executionMode: "sync",
    output: { type: "response", summary: `This chat's ${def.name} mode is updated.` },
    examples: [...(def.examples ?? [`/${def.name}`, `/${def.name} off`, `/${def.name} auto`])],
  }));
}
