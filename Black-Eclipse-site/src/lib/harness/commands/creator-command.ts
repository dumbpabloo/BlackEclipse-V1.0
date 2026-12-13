import type { CommandSpec } from "./command-registry";

export const CREATE_COMMAND: CommandSpec = {
  id: "code.create",
  name: "create",
  aliases: ["creator"],
  summary: "Creator Mode: inspect live Eclipse APIs and build tools, plugins, or UI.",
  description:
    "Enter Creator Mode (`edit_verify` + live kernel inspection + ephemeral dynamic prototyping) to extend or modify " +
    "Eclipse from inside Eclipse.",
  category: "dev",
  tags: ["code", "self-edit", "creator", "plugin"],
  version: "1.0.0",
  status: "available",
  args: [],
  flags: [],
  handler: { type: "profile", target: "profile.create" },
  permissions: { approval: "none" },
  risk: "medium",
  executionMode: "sync",
  output: { type: "markdown", summary: "A Creator Mode agent turn for live Eclipse authoring." },
  examples: ["/create add a workbench panel for my daily risk checklist"],
  profile: { autonomy: "edit_verify", analysisEnabled: true },
};
