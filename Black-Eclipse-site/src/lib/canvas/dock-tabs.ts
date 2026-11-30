// ─── Canvas dock tabs (W15) ──────────────────────────────────────────────────
// The right-hand dock is a sibling column with four surfaces: the Canvas itself,
// the project's working files, the current run's transcript, and the status of
// automations/watches. Pure tab/format logic lives here so the dock shell can be
// tested without a DOM.

export const DOCK_TABS = ["canvas", "files", "runs", "browser", "status"] as const;
export type DockTab = (typeof DOCK_TABS)[number];

export const DOCK_TAB_KEY = "be_canvas_dock_tab";

export interface DockTabSpec {
  id: DockTab;
  label: string;
  /** One line for the empty state, so the surface explains itself. */
  hint: string;
}

export const DOCK_TAB_SPECS: readonly DockTabSpec[] = [
  { id: "canvas", label: "Canvas", hint: "Open a chat response in Canvas to read or edit it here." },
  { id: "files", label: "Files", hint: "Bind a project in chat to see its agent.md, data, notes and tasks." },
  { id: "runs", label: "Runs", hint: "Recent runs and their transcript appear here after the next run." },
  { id: "browser", label: "Browser", hint: "Preview a loopback app when a code preview or dev server is running." },
  { id: "status", label: "Status", hint: "Automations and watches you create will show their next run here." },
];

export function isDockTab(value: unknown): value is DockTab {
  return typeof value === "string" && (DOCK_TABS as readonly string[]).includes(value);
}

export function tabSpec(tab: DockTab): DockTabSpec {
  return DOCK_TAB_SPECS.find((spec) => spec.id === tab) ?? DOCK_TAB_SPECS[0];
}

/** Read the remembered tab, falling back to Canvas for anything unknown. */
export function loadDockTab(storage: Pick<Storage, "getItem"> | null | undefined): DockTab {
  if (!storage) return "canvas";
  try {
    const raw = storage.getItem(DOCK_TAB_KEY);
    return isDockTab(raw) ? raw : "canvas";
  } catch {
    return "canvas";
  }
}

export function saveDockTab(storage: Pick<Storage, "setItem"> | null | undefined, tab: DockTab): void {
  if (!storage) return;
  try {
    storage.setItem(DOCK_TAB_KEY, tab);
  } catch {
    // A full/quota-blocked storage only means the tab is not remembered.
  }
}

/** The next/previous tab for keyboard arrowing, wrapping at both ends. */
export function moveDockTab(tab: DockTab, delta: number): DockTab {
  const index = DOCK_TABS.indexOf(tab);
  const count = DOCK_TABS.length;
  return DOCK_TABS[(((index + delta) % count) + count) % count] ?? "canvas";
}

export function tabIndex(tab: DockTab): number {
  return Math.max(0, DOCK_TABS.indexOf(tab));
}

/** A compact status label; unknown states stay honest rather than guessed. */
export function runStatusLabel(status: string): string {
  const value = String(status || "").toLowerCase();
  if (value === "completed") return "Completed";
  if (value === "failed") return "Failed";
  if (value === "cancelled") return "Cancelled";
  if (value === "running") return "Running";
  if (value === "created") return "Created";
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : "Unknown";
}

export function automationStateLabel(state: string): string {
  const value = String(state || "").toLowerCase();
  if (value === "active") return "Active";
  if (value === "paused") return "Paused";
  if (value === "done") return "Done";
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : "Unknown";
}

/** Bytes → a short, non-precise label for the file list. */
export function formatFileSize(size: number): string {
  const value = Number(size);
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}
