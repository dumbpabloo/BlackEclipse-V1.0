"use client";

// ── Settings › Updates ──────────────────────────────────────────────────────
// The full update surface INSIDE Settings: check, stage, restart, skip, and the
// local-only auto-check preference. Both the title-bar button and the bottom
// banner already share `useUpdateStatus` + `useUpdateApply`; this pane uses the
// same hooks so the three surfaces can never disagree about the current build,
// the available release, or an in-flight job.
//
// Honest states only: a failed check says so, a download-only window links the
// signed installer instead of pretending it can apply in place, and a staged
// build is never described as installed until the window restarts.

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Download,
  ExternalLink,
  Loader2,
  RefreshCcw,
  ShieldCheck,
} from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { externalLinkProps } from "@/lib/desktop/external";
import { canRestartFromShell } from "@/lib/desktop/update-bridge";
import { saveUpdatePrefs } from "@/lib/updates/prefs";
import { useUpdateApply } from "@/lib/updates/use-update-apply";
import { useUpdateStatus } from "@/lib/updates/use-update-status";
import type { UpdateJobPhase } from "@/lib/updates/types";
import { Panel, SubSection, Toggle } from "./settings-ui";

const PHASE_PERCENT: Record<UpdateJobPhase, number> = {
  starting: 6,
  verifying: 15,
  "backing-up": 25,
  checkout: 38,
  installing: 52,
  building: 74,
  downloading: 60,
  unpacking: 68,
  promoting: 90,
  stopping: 60,
  ready: 100,
  failed: 100,
};

function formatDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function StatusRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-white/5 py-2 last:border-0">
      <span className="text-[10px] tracking-wide text-muted-foreground/70">{label}</span>
      <span className="truncate font-mono text-[11px] tabular-nums text-foreground/90">{value}</span>
    </div>
  );
}

export function UpdatesSettingsPanel() {
  const { status, checking, prefs, refresh } = useUpdateStatus();
  const { job, starting, error, running, apply, restart, reload } = useUpdateApply();
  const [mounted, setMounted] = useState(false);
  const [copied, setCopied] = useState(false);

  // localStorage prefs are read in an effect inside the hook; render a stable
  // first pass so the server and client markup agree.
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const shell = mounted && canRestartFromShell();
  const latest = status?.latestVersion ?? null;
  const current = status?.currentVersion ?? null;
  const available = Boolean(
    status?.ok && status.available && latest && latest !== prefs.skippedVersion,
  );
  // A packaged install has no checkout. It can update in place only when the
  // manifest carries a signed installer for this platform and the shell can run
  // it; otherwise the honest action is a download link (macOS had no
  // darwin-arm64 entry, so the old check offered a button that always failed).
  const inAppUpdate = Boolean(
    available && status && (status.canSelfUpdate || (shell && status.installer)),
  );
  const downloadOnly = Boolean(available && status && !inAppUpdate);
  const downloadHref = status?.installer?.url ?? status?.notesUrl ?? status?.downloadUrl ?? null;
  const ready =
    job?.status === "ready" && Boolean(job.toVersion) && job.toVersion !== status?.currentVersion;
  const failed = job?.status === "failed" && !ready;
  const stagedVersion = ready ? job?.toVersion ?? latest : null;
  const installerMode = job?.mode === "installer";
  const buildMode = job?.mode === "build";
  const percent = job ? PHASE_PERCENT[job.phase] ?? 50 : 0;
  const published = formatDate(status?.publishedAt);

  const skip = () => {
    if (!latest) return;
    saveUpdatePrefs({ ...prefs, skippedVersion: latest });
  };

  const copyCommand = () => {
    try {
      void navigator.clipboard.writeText("black update");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard unavailable — the command is visible next to the button */
    }
  };

  return (
    <div className="space-y-6">
      <section
        className={cn(
          "rounded-2xl border p-5",
          failed
            ? "border-red-500/25 bg-red-500/[0.04]"
            : available
              ? "border-primary/25 bg-primary/[0.04]"
              : "border-white/10 glass-card",
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span
              className={cn(
                "mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
                failed ? "bg-red-500/15 text-red-300" : "bg-primary/15 text-primary",
              )}
            >
              {running ? (
                <Loader2 size={17} className="animate-spin" />
              ) : failed ? (
                <AlertTriangle size={17} />
              ) : (
                <Download size={17} />
              )}
            </span>
            <div className="min-w-0">
              <p className="text-[10px] font-medium tracking-normal text-primary">
                Eclipse updates
              </p>
              <p className="mt-0.5 text-sm font-semibold tracking-tight text-foreground">
                {!mounted
                  ? "Loading update status…"
                  : running
                    ? "Updating Eclipse"
                    : ready
                      ? `v${stagedVersion} is staged and ready`
                      : failed
                        ? "The update did not finish"
                        : available
                          ? `Eclipse v${latest} is available`
                          : checking
                            ? "Checking for a newer signed release…"
                            : status?.ok
                              ? "You're up to date"
                              : "Update status unavailable"}
              </p>
              <p className="mt-1 max-w-lg text-[11px] leading-relaxed text-muted-foreground">
                {!mounted
                  ? "Reading the current build and the last signed release check."
                  : running
                    ? job?.message ?? "Working through the verified update steps."
                    : ready
                      ? installerMode
                        ? "Downloaded and verified. The installer is opening — follow its steps."
                        : buildMode
                          ? "The signed build was downloaded and verified. Restart Eclipse (or quit and reopen) to switch to it."
                          : "Built and published. Restart Eclipse (or quit and reopen) to switch to it."
                      : failed
                        ? job?.error || "The updater stopped. Your current build is untouched."
                        : available
                          ? downloadOnly
                            ? `You're on v${current}. This window cannot apply updates itself — download the signed installer below.`
                            : status?.canSelfUpdate
                              ? `You're on v${current}. The release manifest was signature-checked.`
                              : `You're on v${current}. Update now downloads the signed installer and verifies its SHA-256 before it runs.`
                          : status?.error
                            ? status.error
                            : !prefs.enabled
                              ? "Update checks are off. Turn them on to ask the public release feed for a newer signed version."
                              : status?.ok
                                ? `You're on the newest signed release (v${current}).`
                                : "No check has completed yet. Press Check now."}
              </p>
            </div>
          </div>
          {mounted && (
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-medium",
                available || ready
                  ? "border-primary/25 bg-primary/10 text-primary"
                  : failed
                    ? "border-red-500/25 bg-red-500/10 text-red-300"
                    : "border-white/12 bg-white/[0.04] text-muted-foreground",
              )}
            >
              {failed ? <AlertTriangle size={10} /> : available || ready ? <Download size={10} /> : <Check size={10} />}
              {ready ? "Ready to restart" : available ? "Update available" : failed ? "Needs attention" : "Stable"}
            </span>
          )}
        </div>

        {(current || status) && (
          <div className="mt-4 rounded-xl border border-white/10 bg-black/15 px-3 py-1.5">
            <StatusRow label="Current version" value={current ? `v${current}` : "—"} />
            <StatusRow label="Channel" value={status?.channel ?? "stable"} />
            <StatusRow
              label="Latest version"
              value={latest ? `v${latest}${published ? ` · ${published}` : ""}` : "—"}
            />
            <StatusRow
              label="Last checked"
              value={formatDate(status?.checkedAt) ?? "Not yet"}
            />
          </div>
        )}

        {running && (
          <div className="mt-4 space-y-2">
            <div className="h-1 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-500"
                style={{ width: `${percent}%` }}
              />
            </div>
            <p className="text-[10px] text-muted-foreground/80">
              {installerMode
                ? "The signed installer keeps your data directory untouched."
                : buildMode
                  ? "Checking the signed checksum before anything is installed."
                  : "Your database was backed up first. Keep the application open."}
            </p>
          </div>
        )}

        {error && <p className="mt-3 text-[10px] text-red-300">{error}</p>}

        {failed && job?.log?.length ? (
          <pre className="mt-3 max-h-28 overflow-auto rounded-lg border border-white/10 bg-black/30 p-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
            {job.log.slice(-8).join("\n")}
          </pre>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {ready && !installerMode && (
            <Button
              size="sm"
              className="cursor-pointer rounded-xl"
              onClick={() => restart(status?.channel ?? "stable")}
            >
              <RefreshCcw size={13} className="mr-1.5" />
              Restart Eclipse
            </Button>
          )}
          {ready && installerMode && (
            <p className="text-[10px] leading-relaxed text-muted-foreground">
              Eclipse closes while the installer runs and reopens from the installer&apos;s last page.
            </p>
          )}

          {downloadOnly && downloadHref && (
            <a
              {...externalLinkProps(downloadHref)}
              className="inline-flex items-center gap-1 rounded-xl bg-primary px-3 py-1.5 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              <Download size={12} />
              Download v{latest}
            </a>
          )}
          {available && inAppUpdate && !ready && (
            <Button
              size="sm"
              className="cursor-pointer rounded-xl"
              disabled={checking || starting || running}
              onClick={() => void apply(status?.channel ?? "stable", status?.currentVersion)}
            >
              {starting || running ? (
                <Loader2 size={12} className="mr-1.5 animate-spin" />
              ) : (
                <Download size={12} className="mr-1.5" />
              )}
              {failed ? "Try again" : "Update now"}
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            className="cursor-pointer rounded-xl"
            disabled={!prefs.enabled || checking || running}
            onClick={() => void refresh()}
          >
            <RefreshCcw size={12} className={cn("mr-1.5", checking && "animate-spin")} />
            {checking ? "Checking…" : "Check now"}
          </Button>

          {status?.notesUrl && (
            <a
              {...externalLinkProps(status.notesUrl)}
              className="inline-flex items-center gap-1 rounded-xl border border-white/10 px-2.5 py-1.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
            >
              What&apos;s new
              <ExternalLink size={11} />
            </a>
          )}

          {ready && (
            <Button
              variant="outline"
              size="sm"
              className="cursor-pointer rounded-xl"
              onClick={() => window.location.reload()}
            >
              Reload now
            </Button>
          )}

          {available && !ready && (
            <button
              type="button"
              onClick={skip}
              className="ml-auto cursor-pointer text-[10px] text-muted-foreground/70 underline-offset-2 hover:text-muted-foreground hover:underline"
            >
              Skip this version
            </button>
          )}
        </div>
      </section>

      <SubSection icon={RefreshCcw} title="Automatic checks">
        <Panel className="space-y-4 p-5 md:p-6">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs font-medium text-muted-foreground">Check for updates</p>
              <p className="mt-0.5 text-[10px] leading-relaxed text-muted-foreground/70">
                Eclipse asks a public GitHub release for a signed version file — no account, install
                ID or local data is sent. Turning this off also hides the update notice.
              </p>
            </div>
            <Toggle
              checked={prefs.enabled}
              onChange={(enabled) => saveUpdatePrefs({ ...prefs, enabled })}
            />
          </div>
          <p className="border-t border-white/10 pt-3 text-[10px] leading-relaxed text-muted-foreground/70">
            Checks run shortly after launch, every ~2 minutes while the window is visible, and when the window regains focus.
            Releases are signature-checked before the app offers them.
          </p>
        </Panel>
      </SubSection>

      <SubSection icon={ShieldCheck} title="How updates are applied">
        <Panel className="space-y-3 p-5 md:p-6">
          <div className="flex items-start gap-2.5">
            <ShieldCheck size={14} className="mt-0.5 shrink-0 text-primary" />
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Every update is staged first: the signed manifest is verified, your database is backed
              up, then the build is downloaded and checked. Nothing the running window uses is
              touched until you restart. If any step fails, the current build stays in place.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
            <code className="rounded-lg border border-white/10 bg-black/25 px-2.5 py-1.5 font-mono text-[11px] text-foreground/90">
              black update
            </code>
            <Button
              variant="outline"
              size="sm"
              className="cursor-pointer rounded-xl"
              onClick={copyCommand}
            >
              {copied ? (
                <span className="inline-flex items-center gap-1">
                  <Check size={12} /> Copied
                </span>
              ) : (
                "Copy command"
              )}
            </Button>
            <p className="text-[10px] text-muted-foreground/70">
              The same verified update from a terminal.
            </p>
          </div>
        </Panel>
      </SubSection>
    </div>
  );
}
