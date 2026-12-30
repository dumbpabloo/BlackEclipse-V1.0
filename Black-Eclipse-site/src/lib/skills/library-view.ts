// ── Skills Library view state in the URL ───────────────────────────────────
// The Skills screen is a keep-alive SPA, so local component state survives tab
// switches but not a reload, a shared link or Ctrl/Cmd-click. This module owns
// the pure parse/serialize pair for the Library's search, filters and sort, and
// for the `skills.detail` drill-down.
//
// URL shape: `/?tab=skills&sub=skills.library&q=…&cat=…&status=…&risk=…&sort=…`
// Detail:    `/?tab=skills&sub=skills.detail&focus=<skillId>&…filters`
//
// The shell strips the `skills.` prefix before dispatching a subroute, and
// passes `focus` through the command store, so `detail` + `focus` is the
// existing, tested route for "open this record".

import { destinationToQuery } from "@/lib/search/deep-link";

export const LIBRARY_SORTS = ["name", "status", "risk", "updated"] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

export const LIBRARY_ORIGINS = ["all", "learned", "yours", "builtin", "project"] as const;
export type LibraryOrigin = (typeof LIBRARY_ORIGINS)[number];

export const LIBRARY_VIEW_MODES = ["grid", "table"] as const;
export type LibraryViewMode = (typeof LIBRARY_VIEW_MODES)[number];

export interface LibraryViewState {
  query: string;
  category: string;
  status: string;
  risk: string;
  origin: LibraryOrigin;
  sort: LibrarySort;
  view: LibraryViewMode;
}

export const DEFAULT_LIBRARY_VIEW: LibraryViewState = {
  query: "",
  category: "all",
  status: "all",
  risk: "all",
  origin: "all",
  sort: "name",
  view: "grid",
};

function isSort(value: string | null): value is LibrarySort {
  return value !== null && (LIBRARY_SORTS as readonly string[]).includes(value);
}

function isOrigin(value: string | null): value is LibraryOrigin {
  return value !== null && (LIBRARY_ORIGINS as readonly string[]).includes(value);
}

function isViewMode(value: string | null): value is LibraryViewMode {
  return value !== null && (LIBRARY_VIEW_MODES as readonly string[]).includes(value);
}

export type SkillOriginBucket = Exclude<LibraryOrigin, "all">;

/** Bucket a skill into the same origin groups the Library pills filter by. */
export function skillOriginBucket(skill: {
  origin?: string;
  provenance?: string;
}): SkillOriginBucket {
  if (skill.provenance === "project") return "project";
  if (skill.provenance === "generated" || skill.origin === "learning") return "learned";
  if (skill.provenance === "profile" || skill.origin === "author") return "yours";
  return "builtin";
}

/** Read the Library view state out of a URL search string. */
export function parseLibraryView(search: string): LibraryViewState {
  const raw = search.startsWith("?") ? search.slice(1) : search;
  let sp: URLSearchParams;
  try {
    sp = new URLSearchParams(raw);
  } catch {
    return { ...DEFAULT_LIBRARY_VIEW };
  }
  const sort = sp.get("sort");
  const origin = sp.get("origin");
  const view = sp.get("view");
  return {
    query: sp.get("q") ?? "",
    category: sp.get("cat") ?? "all",
    status: sp.get("status") ?? "all",
    risk: sp.get("risk") ?? "all",
    origin: isOrigin(origin) ? origin : "all",
    sort: isSort(sort) ? sort : "name",
    view: isViewMode(view) ? view : "grid",
  };
}

/** Serialize the Library view state into a query string (no leading `?`). */
export function libraryViewQuery(
  view: LibraryViewState,
  opts: { subroute?: string; focus?: string } = {},
): string {
  const params: Record<string, string> = {};
  if (view.query) params.q = view.query;
  if (view.category !== "all") params.cat = view.category;
  if (view.status !== "all") params.status = view.status;
  if (view.risk !== "all") params.risk = view.risk;
  if (view.origin !== "all") params.origin = view.origin;
  if (view.sort !== "name") params.sort = view.sort;
  if (view.view !== "grid") params.view = view.view;
  if (opts.focus) params.focus = opts.focus;

  return destinationToQuery({
    tab: "skills",
    subroute: opts.subroute ?? "skills.library",
    ...(Object.keys(params).length ? { params } : {}),
  });
}

/** Full href for the Library (or a drill-down) carrying the current filters. */
export function libraryHref(
  view: LibraryViewState,
  opts: { subroute?: string; focus?: string } = {},
  base = "/",
): string {
  return `${base}?${libraryViewQuery(view, opts)}`;
}
