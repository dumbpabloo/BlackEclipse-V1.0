'use client';

// ── Auto-open generated reports inside the Workbench sidebar ─────────────────
// A run can create its report mid-turn (eclipse_report) or during a background
// / research flow; this module is the ONE place that classifies report
// artifacts and asks the Workbench store to open the newest one as a tab in the
// right sidebar. It is client presentation only: the Artifact Center remains
// the authority, a missing/failed listing never interrupts a run, and the same
// artifact is never auto-opened twice in one session.

import { listArtifacts, type Artifact } from '@/lib/harness/clients/artifacts-browser';
import { useWorkbenchStore } from '@/lib/workbench/store';

/** Producers whose artifacts are reports even when the category is document/office. */
const REPORT_SOURCE_TOOLS = new Set([
  'eclipse_report',
  'research',
  'research_mode',
  'goal_report',
  'edge_report',
  'experiments',
]);

const openedReports = new Set<string>();
const inFlightRuns = new Set<string>();

/** True when an artifact is an active report (category, tag, source or metadata). */
export function isReportArtifact(artifact: Artifact): boolean {
  if (!artifact || artifact.status !== 'ACTIVE') return false;
  if (artifact.category === 'report') return true;
  const tags = Array.isArray(artifact.tags) ? artifact.tags : [];
  if (tags.some((tag) => /report|brief|memo/i.test(tag))) return true;
  const tool = (artifact.sourceTool ?? '').toLowerCase();
  if (REPORT_SOURCE_TOOLS.has(tool)) return true;
  const meta = (artifact.metadata ?? {}) as Record<string, unknown>;
  return typeof meta.reportId === 'string' && meta.reportId.length > 0;
}

/** Newest-first report artifacts from one listing page. */
export function reportArtifactsFor(artifacts: readonly Artifact[]): Artifact[] {
  return artifacts
    .filter(isReportArtifact)
    .sort((a, b) => {
      const at = Date.parse(a.createdAt || '');
      const bt = Date.parse(b.createdAt || '');
      return (Number.isFinite(bt) ? bt : 0) - (Number.isFinite(at) ? at : 0);
    });
}

/** Open one report artifact as a Workbench tab (deduped across auto-open calls). */
export function openReportArtifact(artifactId: string, title?: string): void {
  const id = (artifactId ?? '').trim();
  if (!id || openedReports.has(id)) return;
  openedReports.add(id);
  useWorkbenchStore.getState().openReport(id, title);
}

/** Open one report artifact on an explicit user click (always reopens after close). */
export function viewReportArtifact(artifactId: string, title?: string): void {
  const id = (artifactId ?? '').trim();
  if (!id) return;
  useWorkbenchStore.getState().openReport(id, title);
}

/** Look up report artifacts created by one run and open the newest unseen one. */
export async function openReportsForRun(runId: string | null | undefined): Promise<void> {
  const id = (runId ?? '').trim();
  if (!id || inFlightRuns.has(id)) return;
  inFlightRuns.add(id);
  try {
    const page = await listArtifacts({ runId: id, limit: 50 });
    const next = reportArtifactsFor(page.artifacts).find((artifact) => !openedReports.has(artifact.id));
    if (next) openReportArtifact(next.id, next.name);
  } catch {
    // A listing failure never interrupts the run; the artifact stays in the Center.
  } finally {
    inFlightRuns.delete(id);
  }
}

/** Test seam: clear in-session dedupe so cases are independent. */
export function resetReportAutoOpenForTests(): void {
  openedReports.clear();
  inFlightRuns.clear();
}
