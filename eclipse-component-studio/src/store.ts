import { create } from 'zustand';
import type { ComponentSummary, EditSpec, IndexSummary, ScenarioSummary, SessionState, TargetState } from '../shared/types';
import type { AppView, CanvasMode, CanvasTheme, ComputedStyle, InspectorTab, LayerNode, LeftTab, LibrarySort, LibrarySource, ThumbnailMode } from './types';
import { editsToInlineStyle } from './styles-css';

// Browser/Vite dev uses the same-origin proxy. Inside a Tauri window the UI is
// served from the embedded dist (tauri://localhost / http://tauri.localhost), so
// API calls go straight to the loopback engine (CORS allowlists Tauri origins).
const IS_TAURI_RUNTIME =
  typeof window !== 'undefined' &&
  (window.location.protocol === 'tauri:' || window.location.hostname === 'tauri.localhost' || '__TAURI_INTERNALS__' in window);
const API = IS_TAURI_RUNTIME ? 'http://127.0.0.1:4317/api' : '/api';

export function apiUrl(path: string): string {
  return `${API}${path}`;
}

/** Fire-and-forget transform-cache warm for a component card (hover/focus/click). */
export function prefetchComponentFile(file: string): void {
  void fetch(`${API}/prefetch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file }),
  }).catch(() => undefined);
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // non-JSON error body; fall through to status message
  }
  if (!response.ok) {
    const message = payload && typeof payload === 'object' && 'error' in payload ? String((payload as { error: unknown }).error) : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return payload as T;
}

interface CatalogResponse {
  open: boolean;
  summary: IndexSummary | null;
  components: ComponentSummary[];
  scenarios: ScenarioSummary[];
}

interface ProjectResponse {
  open: boolean;
  summary: IndexSummary | null;
}

interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
}

export interface StudioState {
  booted: boolean;
  booting: boolean;
  projectOpen: boolean;
  index: IndexSummary | null;
  components: ComponentSummary[];
  scenarios: ScenarioSummary[];
  view: AppView;
  editorReturnView: 'library' | 'scenarios';
  libraryQuery: string;
  librarySection: string;
  librarySource: LibrarySource;
  librarySort: LibrarySort;
  libraryLimit: number;
  thumbnailMode: ThumbnailMode;
  layersOpen: boolean;
  scenarioId: string;
  componentName: string | null;
  componentFile: string | null;
  previewBase: string;
  session: SessionState | null;
  sessionLoading: boolean;
  previewUrl: string;
  previewReady: boolean;
  previewWindow: Window | null;
  layers: LayerNode[];
  computed: Record<string, ComputedStyle>;
  leftTab: LeftTab;
  inspectorTab: InspectorTab;
  variant: string;
  theme: CanvasTheme;
  width: number;
  fit: boolean;
  mode: CanvasMode;
  checkerboard: boolean;
  changesOpen: boolean;
  copied: boolean;
  pendingScenario: string | null;
  pendingComponent: ComponentSummary | null;
  toast: Toast | null;
  lastCss: string;

  bootstrap: () => Promise<void>;
  refreshCatalog: () => Promise<void>;
  openProject: (root?: string) => Promise<void>;
  loadScenario: (scenarioId: string) => Promise<void>;
  loadComponent: (component: ComponentSummary) => Promise<void>;
  reloadActive: () => void;
  openComponent: (component: ComponentSummary) => void;
  requestScenario: (scenarioId: string) => void;
  requestComponent: (component: ComponentSummary) => void;
  openRandomComponent: () => void;
  confirmScenarioSwitch: () => void;
  cancelScenarioSwitch: () => void;
  setView: (view: 'library' | 'scenarios' | 'design-system') => void;
  backToView: (view: 'library' | 'scenarios') => void;
  updateLibrary: (patch: Partial<Pick<StudioState, 'libraryQuery' | 'librarySection' | 'librarySource' | 'librarySort' | 'libraryLimit'>>) => void;
  setLayersOpen: (open: boolean) => void;
  attachPreviewWindow: (win: Window | null) => void;
  handlePreviewReady: (layers: LayerNode[]) => void;
  handlePreviewMessage: (data: { type: string; [key: string]: unknown }) => Promise<void>;
  syncPreview: () => void;
  selectTarget: (target: Record<string, unknown>, computed?: ComputedStyle) => Promise<void>;
  editActive: (property: string, value: string, variant?: string) => Promise<void>;
  applyStyleEdits: (edits: EditSpec[]) => Promise<boolean>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  resetActive: () => Promise<void>;
  resetAllEdits: () => Promise<void>;
  setLeftTab: (tab: LeftTab) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setVariant: (variant: string) => void;
  setTheme: (theme: CanvasTheme) => void;
  setWidth: (width: number) => void;
  setFit: (fit: boolean) => void;
  setMode: (mode: CanvasMode) => void;
  toggleCheckerboard: () => void;
  setChangesOpen: (open: boolean) => void;
  selectLayer: (instanceId: string) => void;
  copyHandoff: (text: string) => Promise<void>;
  notify: (message: string, tone?: Toast['tone']) => void;
}

function postToPreview(win: Window | null, previewUrl: string, type: string, payload: Record<string, unknown> = {}): void {
  if (!win) return;
  let targetOrigin = '*';
  try {
    targetOrigin = new URL(previewUrl).origin;
  } catch {
    // keep wildcard for a malformed dev URL; never used in production
  }
  win.postMessage({ source: 'ecs-studio', type, ...payload }, targetOrigin);
}

let toastSeq = 0;
let copyTimer: ReturnType<typeof setTimeout> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
// Serialize session mutations (select/edit/paste/undo/redo) so two fast interactions cannot
// resolve out of order and leave the preview showing an older session response.
let editChain: Promise<unknown> = Promise.resolve();
function enqueueSessionTask<T>(task: () => Promise<T>): Promise<T> {
  const run = editChain.then(task, task);
  editChain = run.then(() => undefined, () => undefined);
  return run;
}

export const useStudio = create<StudioState>((set, get) => ({
  booted: false,
  booting: false,
  projectOpen: false,
  index: null,
  components: [],
  scenarios: [],
  view: 'library',
  editorReturnView: 'library',
  libraryQuery: '',
  librarySection: 'All',
  librarySource: 'all',
  librarySort: 'popular',
  libraryLimit: 24,
  thumbnailMode: 'unknown',
  layersOpen: false,
  scenarioId: '',
  componentName: null,
  componentFile: null,
  previewBase: 'http://127.0.0.1:4319',
  session: null,
  sessionLoading: false,
  previewUrl: '',
  previewReady: false,
  previewWindow: null,
  layers: [],
  computed: {},
  leftTab: 'scenarios',
  inspectorTab: 'design',
  variant: '',
  theme: 'dark',
  width: 1180,
  fit: true,
  mode: 'inspect',
  checkerboard: false,
  changesOpen: false,
  copied: false,
  pendingScenario: null,
  pendingComponent: null,
  toast: null,
  lastCss: '',

  notify(message, tone = 'info') {
    toastSeq += 1;
    const id = toastSeq;
    set({ toast: { id, message, tone } });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 4200);
  },

  async bootstrap() {
    if (get().booting) return;
    set({ booting: true, booted: false });
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    let lastError = '';
    // The desktop launcher opens its window immediately while the loopback engine is still
    // indexing, so retry briefly on connection failures instead of flashing an error screen.
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try {
        let previewBase = get().previewBase;
        try {
          const health = await api<{ previewUrl?: string; thumbnailMode?: ThumbnailMode }>('/health');
          if (health.previewUrl) previewBase = health.previewUrl.replace(/\/$/, '');
          set({ previewBase, thumbnailMode: health.thumbnailMode === 'playwright' ? 'playwright' : 'unavailable' });
        } catch {
          // health is best-effort; catalog below is the real readiness check
        }
        let catalog = await api<CatalogResponse>('/catalog');
        if (!catalog.open) {
          await api('/project/open', { method: 'POST', body: JSON.stringify({}) });
          catalog = await api<CatalogResponse>('/catalog');
        }
        if (!catalog.open) throw new Error('Eclipse project is not ready yet.');
        set({
          projectOpen: catalog.open,
          index: catalog.summary,
          components: catalog.components,
          scenarios: catalog.scenarios,
          booted: true,
          booting: false,
          view: 'library',
        });
        return;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        const transient = /fetch|network|load failed|econnrefused|connection|failed to connect|not ready/i.test(lastError);
        if (!transient) break;
        await sleep(300);
      }
    }
    set({ booted: true, booting: false, projectOpen: false });
    get().notify(lastError || 'The local Studio engine did not answer.', 'error');
  },

  async refreshCatalog() {
    const state = get();
    if (!state.booted || state.booting || !state.projectOpen) return;
    try {
      const project = await api<{ open: boolean; summary: IndexSummary | null }>('/project');
      if (!project.open || !project.summary) return;
      if (state.index && project.summary.fingerprint === state.index.fingerprint) return;
      const catalog = await api<CatalogResponse>('/catalog');
      if (catalog.open) set({ index: catalog.summary, components: catalog.components, scenarios: catalog.scenarios });
    } catch {
      // polling is best-effort
    }
  },

  async openProject(root) {
    set({ booting: true });
    try {
      await api('/project/open', { method: 'POST', body: JSON.stringify({ root: root?.trim() || undefined }) });
      set({
        session: null,
        sessionLoading: false,
        previewReady: false,
        layers: [],
        computed: {},
        scenarioId: '',
        componentName: null,
        componentFile: null,
        view: 'library',
        pendingScenario: null,
        pendingComponent: null,
        layersOpen: false,
        libraryQuery: '',
        librarySection: 'All',
        librarySource: 'all',
        libraryLimit: 24,
      });
      set({ booting: false });
      await get().bootstrap();
      get().notify('Eclipse project indexed read-only.', 'success');
    } catch (error) {
      set({ booting: false });
      get().notify(error instanceof Error ? error.message : String(error), 'error');
    }
  },

  setView(view) {
    set({ view, changesOpen: false, layersOpen: false, pendingScenario: null, pendingComponent: null });
  },

  backToView(view) {
    set({ view, changesOpen: false, layersOpen: false, pendingScenario: null, pendingComponent: null });
  },

  updateLibrary(patch) {
    set(patch);
  },

  setLayersOpen(open) {
    set({ layersOpen: open });
    if (open) {
      const { previewWindow, previewUrl } = get();
      postToPreview(previewWindow, previewUrl, 'ecs:refresh-layers');
    }
  },

  openComponent(component) {
    const state = get();
    if (component.mlFigure) {
      const scenarioId = component.mlScenarioId ?? `ml/charts/${component.mlFigure}`;
      const same = state.session && state.scenarioId === scenarioId && !state.componentName;
      if (same) {
        set({ view: 'editor', editorReturnView: 'library', layersOpen: false, inspectorTab: 'design' });
        return;
      }
      if (state.session && state.session.totalEdits > 0) {
        set({ pendingScenario: scenarioId, pendingComponent: null });
        return;
      }
      void state.loadScenario(scenarioId);
      return;
    }
    const same = state.session && state.componentName === component.name && state.componentFile === component.file;
    if (same) {
      set({ view: 'editor', editorReturnView: 'library', layersOpen: false, inspectorTab: 'design' });
      return;
    }
    if (state.session && state.session.totalEdits > 0) {
      set({ pendingComponent: component, pendingScenario: null });
      return;
    }
    void state.loadComponent(component);
  },

  requestComponent(component) {
    get().openComponent(component);
  },

  openRandomComponent() {
    const state = get();
    const seen = new Set<string>();
    const pool: ComponentSummary[] = [];
    for (const component of state.components) {
      const key = `${component.file}::${component.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (state.componentName === component.name && state.componentFile === component.file) continue;
      pool.push(component);
    }
    if (pool.length === 0) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (!pick) return;
    get().notify(`Opening random component: ${pick.name}`, 'info');
    get().openComponent(pick);
  },

  requestScenario(scenarioId) {
    const state = get();
    const same = state.session && state.scenarioId === scenarioId && !state.componentName;
    if (same) {
      set({ view: 'editor', editorReturnView: 'scenarios', layersOpen: false, inspectorTab: 'design' });
      return;
    }
    if (state.session && state.session.totalEdits > 0) {
      set({ pendingScenario: scenarioId, pendingComponent: null });
      return;
    }
    void state.loadScenario(scenarioId);
  },

  confirmScenarioSwitch() {
    const { pendingScenario, pendingComponent } = get();
    set({ pendingScenario: null, pendingComponent: null });
    if (pendingScenario) void get().loadScenario(pendingScenario);
    else if (pendingComponent) void get().loadComponent(pendingComponent);
  },

  cancelScenarioSwitch() {
    set({ pendingScenario: null, pendingComponent: null });
  },

  async loadComponent(component) {
    const index = get().index;
    if (!index) {
      get().notify('Open an Eclipse project first.', 'error');
      return;
    }
    const scenarioId = `component:${component.file}#${component.name}`;
    // Start warming the module graph immediately; the iframe boot + session API run in
    // parallel and usually land on already-transformed source.
    prefetchComponentFile(component.file);
    // Vite's /@fs/ URL imports the real source module. It is same-origin to the preview
    // server, so the browser resolves it directly while lib imports go through Vite.
    const moduleUrl = `/@fs/${index.root.replace(/\\/g, '/')}/${component.file}`;
    const query = new URLSearchParams({
      component: component.name,
      file: component.file,
      module: moduleUrl,
      props: JSON.stringify(component.props ?? []),
      propsInferred: component.propsInferred ? '1' : '0',
      t: String(Date.now()),
    });
    const currentView = get().view;
    set({
      scenarioId,
      view: 'editor',
      editorReturnView: currentView === 'scenarios' ? 'scenarios' : currentView === 'library' ? 'library' : get().editorReturnView,
      layersOpen: false,
      componentName: component.name,
      componentFile: component.file,
      pendingScenario: null,
      pendingComponent: null,
      sessionLoading: true,
      previewReady: false,
      layers: [],
      computed: {},
      variant: '',
      copied: false,
    });
    try {
      const started = await api<{ id: string; scenarioId: string }>('/session', { method: 'POST', body: JSON.stringify({ scenarioId }) });
      set((state) => ({
        session: {
          id: started.id,
          scenarioId,
          activeKey: null,
          targets: [],
          preview: [],
          previewCss: '',
          handoff: { markdown: '', changeSet: { status: 'clean', targetCount: 0, fileCount: 0, errors: 0, warnings: 0, files: [] } },
          canUndo: false,
          canRedo: false,
          totalEdits: 0,
          undoLabel: null,
          redoLabel: null,
        },
        sessionLoading: false,
        previewUrl: `${get().previewBase}/?${query.toString()}`,
        lastCss: '',
      }));
      get().syncPreview();
    } catch (error) {
      set({ sessionLoading: false });
      get().notify(error instanceof Error ? error.message : String(error), 'error');
    }
  },

  reloadActive() {
    const state = get();
    if (state.sessionLoading) return;
    if (state.componentName && state.componentFile) {
      const component = state.components.find((c) => c.name === state.componentName && c.file === state.componentFile);
      if (component) {
        void get().loadComponent(component);
        return;
      }
    }
    if (state.scenarioId) void get().loadScenario(state.scenarioId);
  },

  async loadScenario(scenarioId) {
    const currentView = get().view;
    set({
      scenarioId,
      view: 'editor',
      editorReturnView: currentView === 'library' ? 'library' : currentView === 'scenarios' ? 'scenarios' : get().editorReturnView,
      layersOpen: false,
      componentName: null,
      componentFile: null,
      pendingScenario: null,
      pendingComponent: null,
      sessionLoading: true,
      previewReady: false,
      layers: [],
      computed: {},
      variant: '',
      copied: false,
    });
    try {
      const started = await api<{ id: string; scenarioId: string }>('/session', { method: 'POST', body: JSON.stringify({ scenarioId }) });
      set((state) => ({
        session: {
          id: started.id,
          scenarioId,
          activeKey: null,
          targets: [],
          preview: [],
          previewCss: '',
          handoff: { markdown: '', changeSet: { status: 'clean', targetCount: 0, fileCount: 0, errors: 0, warnings: 0, files: [] } },
          canUndo: false,
          canRedo: false,
          totalEdits: 0,
          undoLabel: null,
          redoLabel: null,
        },
        sessionLoading: false,
        // Reload the iframe even when the same scenario is chosen again so runtime instance ids reset with the session.
        previewUrl: `${get().previewBase}/?scenario=${encodeURIComponent(scenarioId)}&t=${Date.now()}`,
        lastCss: '',
      }));
      get().syncPreview();
    } catch (error) {
      set({ sessionLoading: false });
      get().notify(error instanceof Error ? error.message : String(error), 'error');
    }
  },

  attachPreviewWindow(win) {
    // A new iframe document has no injected preview CSS yet; force the next sync to send it.
    set({ previewWindow: win, previewReady: false, lastCss: '' });
    // The runtime's `ready` message can arrive before the iframe's load event, in which case
    // syncPreview ran against the previous window. Sync again now that the new window exists;
    // handlePreviewReady() also syncs when ready arrives after load.
    if (win && get().session) get().syncPreview();
  },

  handlePreviewReady(layers) {
    // Always resend the generated CSS to a freshly loaded preview document. Without the
    // reset, returning to a cached editor session would apply classes whose utilities
    // are missing from the baseline stylesheet.
    set({ previewReady: true, layers, lastCss: '' });
    get().syncPreview();
  },

  async handlePreviewMessage(data) {
    if (data.type === 'ecs:ready') {
      get().handlePreviewReady(Array.isArray(data.layers) ? (data.layers as LayerNode[]) : []);
      return;
    }
    if (data.type === 'ecs:layers') {
      set({ layers: Array.isArray(data.layers) ? (data.layers as LayerNode[]) : [] });
      return;
    }
    if (data.type === 'ecs:recomputed') {
      const instanceId = String(data.instanceId ?? '');
      if (instanceId && data.computed) set((state) => ({ computed: { ...state.computed, [instanceId]: data.computed as ComputedStyle } }));
      return;
    }
    if (data.type === 'ecs:select') {
      await get().selectTarget(data.target as Record<string, unknown>, data.computed as ComputedStyle | undefined);
    }
  },

  syncPreview() {
    const { previewWindow, previewUrl, session, theme, checkerboard, mode, lastCss } = get();
    if (!previewWindow || !session) return;
    postToPreview(previewWindow, previewUrl, 'ecs:configure', { theme, checkerboard, mode });
    // The preview CSS is the exact Tailwind compile of every target's current classes.
    // Compare the whole string: a tail/length key could miss same-shape edits.
    if (session.previewCss !== lastCss) {
      postToPreview(previewWindow, previewUrl, 'ecs:apply-css', { css: session.previewCss });
      set({ lastCss: session.previewCss });
    }
    if (session.preview.length > 0) {
      const targetsByInstance = new Map<string, TargetState>();
      for (const target of session.targets) {
        if (target.edits.length > 0) targetsByInstance.set(target.info.instanceId, target);
      }
      const instructions = session.preview.map((instruction) => {
        const target = targetsByInstance.get(instruction.instanceId)
          ?? session.targets.find((item) => item.info.anchor === instruction.anchor);
        if (!target) return instruction;
        const style = editsToInlineStyle(target.edits);
        // `classes` lets the preview rematch by source anchor + original class set after an
        // HMR/reload reset the runtime's transient instance ids.
        return {
          ...instruction,
          classes: target.info.sourceClasses,
          ...(Object.keys(style).length > 0 ? { style } : {}),
        };
      });
      postToPreview(previewWindow, previewUrl, 'ecs:apply-classes', { instructions });
    }
  },

  async selectTarget(target, computed) {
    const state = get();
    if (!state.session) return;
    const sessionId = state.session.id;
    const instanceId = String(target.instanceId ?? '');
    if (instanceId && computed) set((current) => ({ computed: { ...current.computed, [instanceId]: computed } }));
    await enqueueSessionTask(async () => {
      if (get().session?.id !== sessionId) return;
      try {
        const next = await api<SessionState>(`/session/${sessionId}/select`, { method: 'POST', body: JSON.stringify({ target }) });
        if (get().session?.id !== sessionId) return;
        set({ session: next, inspectorTab: 'design' });
        get().syncPreview();
      } catch (error) {
        get().notify(error instanceof Error ? error.message : String(error), 'error');
      }
    });
  },

  async editActive(property, value, variant) {
    const state = get();
    if (!state.session || !state.session.activeKey) {
      state.notify('Select an element in the preview first.', 'info');
      return;
    }
    const sessionId = state.session.id;
    await enqueueSessionTask(async () => {
      if (get().session?.id !== sessionId) return;
      try {
        const next = await api<SessionState>(`/session/${sessionId}/edit`, {
          method: 'POST',
          body: JSON.stringify({ property, value, variant: variant || undefined }),
        });
        if (get().session?.id !== sessionId) return;
        set({ session: next });
        get().syncPreview();
        const label = property.replace(/([A-Z])/g, ' $1').toLowerCase();
        const shown = value.length > 28 ? `${value.slice(0, 28)}…` : value;
        get().notify(`Applied ${variant ? `${variant} ` : ''}${label}${shown ? ` → ${shown}` : ' (cleared)'}`, 'success');
      } catch (error) {
        get().notify(error instanceof Error ? error.message : String(error), 'error');
      }
    });
  },

  async applyStyleEdits(edits) {
    const state = get();
    if (!state.session || !state.session.activeKey) {
      state.notify('Select an element in the preview first.', 'info');
      return false;
    }
    if (edits.length === 0) return false;
    const sessionId = state.session.id;
    return enqueueSessionTask(async () => {
      if (get().session?.id !== sessionId) return false;
      try {
        const next = await api<SessionState>(`/session/${sessionId}/edits`, {
          method: 'POST',
          body: JSON.stringify({ edits }),
        });
        if (get().session?.id !== sessionId) return false;
        set({ session: next });
        get().syncPreview();
        return true;
      } catch (error) {
        get().notify(error instanceof Error ? error.message : String(error), 'error');
        return false;
      }
    });
  },

  async undo() {
    const state = get();
    if (!state.session || !state.session.canUndo) return;
    const sessionId = state.session.id;
    await enqueueSessionTask(async () => {
      const current = get();
      if (!current.session || current.session.id !== sessionId || !current.session.canUndo) return;
      try {
        const next = await api<SessionState>(`/session/${sessionId}/undo`, { method: 'POST' });
        if (get().session?.id !== sessionId) return;
        set({ session: next });
        get().syncPreview();
      } catch (error) {
        get().notify(error instanceof Error ? error.message : String(error), 'error');
      }
    });
  },

  async redo() {
    const state = get();
    if (!state.session || !state.session.canRedo) return;
    const sessionId = state.session.id;
    await enqueueSessionTask(async () => {
      const current = get();
      if (!current.session || current.session.id !== sessionId || !current.session.canRedo) return;
      try {
        const next = await api<SessionState>(`/session/${sessionId}/redo`, { method: 'POST' });
        if (get().session?.id !== sessionId) return;
        set({ session: next });
        get().syncPreview();
      } catch (error) {
        get().notify(error instanceof Error ? error.message : String(error), 'error');
      }
    });
  },

  async resetActive() {
    const state = get();
    if (!state.session || !state.session.activeKey) return;
    const sessionId = state.session.id;
    await enqueueSessionTask(async () => {
      if (get().session?.id !== sessionId) return;
      try {
        const next = await api<SessionState>(`/session/${sessionId}/reset`, { method: 'POST' });
        if (get().session?.id !== sessionId) return;
        set({ session: next });
        get().syncPreview();
      } catch (error) {
        get().notify(error instanceof Error ? error.message : String(error), 'error');
      }
    });
  },

  async resetAllEdits() {
    const state = get();
    if (!state.session || state.session.totalEdits === 0) return;
    const sessionId = state.session.id;
    await enqueueSessionTask(async () => {
      const current = get();
      if (!current.session || current.session.id !== sessionId || current.session.totalEdits === 0) return;
      try {
        const next = await api<SessionState>(`/session/${sessionId}/resetall`, { method: 'POST' });
        if (get().session?.id !== sessionId) return;
        set({ session: next });
        get().syncPreview();
        get().notify('Reset all edits in this preview.', 'success');
      } catch (error) {
        get().notify(error instanceof Error ? error.message : String(error), 'error');
      }
    });
  },

  setLeftTab(tab) {
    set({ leftTab: tab });
  },
  setInspectorTab(tab) {
    set({ inspectorTab: tab });
  },
  setVariant(variant) {
    set({ variant });
  },
  setTheme(theme) {
    set({ theme });
    const { previewWindow, previewUrl, checkerboard, mode } = get();
    postToPreview(previewWindow, previewUrl, 'ecs:configure', { theme, checkerboard, mode });
  },
  setWidth(width) {
    set({ width });
  },
  setFit(fit) {
    set({ fit });
  },
  setMode(mode) {
    set({ mode });
    const { previewWindow, previewUrl } = get();
    postToPreview(previewWindow, previewUrl, 'ecs:mode', { mode });
  },
  toggleCheckerboard() {
    const checkerboard = !get().checkerboard;
    set({ checkerboard });
    const { previewWindow, previewUrl, theme, mode } = get();
    postToPreview(previewWindow, previewUrl, 'ecs:configure', { theme, checkerboard, mode });
  },
  setChangesOpen(open) {
    set({ changesOpen: open });
  },
  selectLayer(instanceId) {
    const { previewWindow, previewUrl } = get();
    postToPreview(previewWindow, previewUrl, 'ecs:select-layer', { instanceId });
  },
  async copyHandoff(text) {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else throw new Error('Clipboard API unavailable');
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (!ok) {
        get().notify('Clipboard access was blocked. Select the handoff text and copy it manually.', 'error');
        return;
      }
    }
    set({ copied: true });
    get().notify('OpenCode handoff copied to clipboard.', 'success');
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => set({ copied: false }), 2400);
  },
}));

export function activeTarget(session: SessionState | null): TargetState | null {
  if (!session || !session.activeKey) return null;
  return session.targets.find((target) => target.key === session.activeKey) ?? null;
}

export function targetForInstance(session: SessionState | null, instanceId: string | null): TargetState | null {
  if (!session || !instanceId) return null;
  return session.targets.find((target) => target.info.instanceId === instanceId) ?? null;
}
