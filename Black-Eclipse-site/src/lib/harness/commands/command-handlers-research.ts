// Research Mode control subcommands under the existing `/research` command.
// `/research <question>` and `/deep-research` keep using `research.run` for
// cited web research; `start|status|pause|resume|stop` are intercepted by
// `command-handlers.ts` and call the Research Mode front-door routes only.

import { fail, frontDoorError, invalid, type Handler } from "./command-handler-kit";
import { notifyResearchChanged } from "../research-events";

export const researchModeHandler: Handler = async (ctx, _spec, args, deps) => {
  if (!ctx.chatId) return invalid("NO_SESSION", "Research Mode needs an open chat session.");
  const words = (
    Array.isArray(args.positionals.question)
      ? (args.positionals.question as string[])
      : Array.isArray(args.positionals.action)
        ? (args.positionals.action as string[])
        : []
  ).map((item) => String(item));
  const verb = (words[0] ?? "").toLowerCase();
  const base = `/api/autonomy/research/sessions/${encodeURIComponent(ctx.chatId)}`;
  const actionError = (data: unknown, status: number, fallback: string) => {
    const raw = (data ?? {}) as { error?: unknown; detail?: unknown };
    const detail = (raw.detail ?? {}) as { code?: unknown; message?: unknown };
    const code = typeof detail.code === "string" ? detail.code : "RESEARCH_FAILED";
    const message = typeof detail.message === "string"
      ? detail.message
      : frontDoorError(data, status);
    if (/disabled|HARNESS_RESEARCH_LOOP/i.test(message)) {
      return invalid(
        "RESEARCH_DISABLED",
        `${message} Enable \`HARNESS_RESEARCH_LOOP=on\` (or \`shadow\`) and restart the runtime.`,
      );
    }
    return fail(code || fallback, message);
  };

  if (verb === "status") {
    const res = await deps.frontDoor.request(base, { method: "GET" });
    if (!res.ok) return actionError(res.data, res.status, "RESEARCH_STATUS_FAILED");
    const data = (res.data ?? {}) as Record<string, unknown>;
    const mode = String(data.mode ?? "off");
    const session = (data.session ?? null) as Record<string, unknown> | null;
    if (!session) {
      return {
        status: "completed" as const,
        markdownText: mode === "off"
          ? "Research Mode is off. Enable `HARNESS_RESEARCH_LOOP=on` (or `shadow`) and restart the runtime."
          : "No Research Mode session for this chat. Start one with `/research start \"<goal>\"`.",
      };
    }
    const budget = (data.budgetView ?? {}) as Record<string, unknown>;
    const grant = (data.grant ?? null) as Record<string, unknown> | null;
    const latest = (data.latestReview ?? null) as Record<string, unknown> | null;
    const state = [
      `${String(session.status ?? "-")}/${String(session.phase ?? "-")}`,
      `work ${String(budget.workTurns ?? session.workTurns ?? 0)}/${String(budget.maxWorkTurns ?? "-")}`,
      `reviews ${String(budget.reviewTurns ?? session.reviewTurns ?? 0)}/${String(budget.maxReviews ?? "-")}`,
      `quiet ${String(session.quietWakes ?? 0)}/${String(budget.maxQuietWakes ?? "-")}`,
    ].join(" ? ");
    const lines = [`**Research ${state}** ? ${String(session.goal ?? "").slice(0, 180)}`];
    if (latest) {
      lines.push(
        `Reviewer: **${String(latest.verdict ?? "-")} / ${String(latest.recommendedMove ?? "-")}** ? ${String(latest.summary ?? "").slice(0, 220)}`,
      );
    }
    if (grant) {
      const tools = Array.isArray(grant.tools) ? grant.tools.map(String).join(", ") : "";
      lines.push(`Grant: ${String(grant.status ?? "-")} (uses ${String(grant.uses ?? 0)})${tools ? ` ? ${tools}` : ""}`);
    }
    if (session.stopReason) lines.push(`Reason: ${String(session.stopReason).slice(0, 220)}`);
    return {
      status: "completed" as const,
      markdownText: lines.join("\n"),
      meta: { researchId: String(session.id ?? "") },
    };
  }

  if (verb === "start") {
    const goal = words.slice(1).join(" ").trim();
    if (!goal) {
      return invalid(
        "MISSING_ARG",
        "Usage: `/research start \"<goal>\" [--turns N] [--minutes N] [--workspace id]`.",
      );
    }
    const budget: Record<string, number> = {};
    const numeric: Array<[string, string]> = [
      ["turns", "maxWorkTurns"], ["reviews", "maxReviews"],
      ["minutes", "maxWallMinutes"], ["quiet", "maxQuietWakes"],
      ["tokens", "maxTokens"], ["cost", "maxCostUsd"],
    ];
    for (const [flag, key] of numeric) {
      const value = args.flags[flag];
      if (value === undefined || value === true) continue;
      const number = Number(value);
      if (Number.isFinite(number)) budget[key] = number;
    }
    const workspaceId = typeof args.flags.workspace === "string" && args.flags.workspace.trim()
      ? args.flags.workspace.trim()
      : undefined;
    const reviewerModel = typeof args.flags.reviewer === "string" && args.flags.reviewer.trim()
      ? args.flags.reviewer.trim()
      : undefined;
    const res = await deps.frontDoor.request(`${base}/start`, {
      method: "POST",
      body: { goal, budget, ...(workspaceId ? { workspaceId } : {}), ...(reviewerModel ? { reviewerModel } : {}) },
      timeoutMs: 60_000,
    });
    if (!res.ok) {
      if (/already has|already active|active goal|active loop/i.test(frontDoorError(res.data, res.status))) {
        return invalid("RESEARCH_ALREADY_ACTIVE", "This chat already has an autonomous driver. Finish or stop it first.");
      }
      return actionError(res.data, res.status, "RESEARCH_START_FAILED");
    }
    const body = (res.data ?? {}) as { session?: Record<string, unknown> };
    notifyResearchChanged();
    return {
      status: "completed" as const,
      markdownText: `**Research Mode running** ? ${goal}`,
      meta: body.session?.id ? { researchId: String(body.session.id) } : undefined,
    };
  }

  if (verb === "pause" || verb === "resume" || verb === "stop") {
    const reason = verb === "stop" ? words.slice(1).join(" ").trim() || "chat command" : "chat command";
    const res = await deps.frontDoor.request(`${base}/${verb}`, {
      method: "POST",
      body: verb === "resume" ? {} : { reason },
      timeoutMs: 30_000,
    });
    if (!res.ok) return actionError(res.data, res.status, `RESEARCH_${verb.toUpperCase()}_FAILED`);
    notifyResearchChanged();
    const session = ((res.data as { session?: Record<string, unknown> }).session ?? {});
    return {
      status: "completed" as const,
      markdownText: verb === "stop"
        ? `**Research Mode stopped** ? ${reason}`
        : `**Research Mode ${verb}d** ? ${String(session.id ?? "")} (${String(session.status ?? "-")})`,
    };
  }

  return invalid(
    "MISSING_ARG",
    "Usage: `/research start \"<goal>\" [--turns N] [--minutes N]`, `/research status`, `/research pause`, `/research resume`, `/research stop [reason]`, or `/research <question>` for cited web research.",
  );
};
