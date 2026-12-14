import { create } from 'zustand';
import type { ComponentSummary, IndexSummary, ScenarioSummary, SessionState, TargetState } from '../shared/types';
import type { CanvasMode, CanvasTheme, ComputedStyle, InspectorTab, LayerNode, LeftTab } from './types';

const API = '/api';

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
  scenarioId: string;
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
  toast: Toast | null;
  lastCss: string;
  lastCssKey: string;

  bootstrap: () => Promise<void>;
  openProject: (root?: string) => Promise<void>;
  loadScenario: (scenarioId: string) => Promise<void>;
  attachPreviewWindow: (win: Window | null) => void;
  handlePreviewReady: (layers: LayerNode[]) => void;
  handlePreviewMessage: (data: { type: string; [key: string]: unknown }) => Promise<void>;
  syncPreview: () => void;
  selectTarget: (target: Record<string, unknown>, computed?: ComputedStyle) => Promise<void>;
  editActive: (property: string, value: string, variant?: string) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  resetActive: () => Promise<void>;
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
  setCssKey: (key: string) => void;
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

export const useStudio = create<StudioState>((set, get) => ({
  booted: false,
  booting: false,
  projectOpen: false,
  index: null,
  components: [],
  scenarios: [],
  scenarioId: '',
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
  toast: null,
  lastCss: '',
  lastCssKey: '',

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
    set({ booting: true });
    try {
      let previewBase = get().previewBase;
      try {
        const health = await api<{ previewUrl?: string }>('/health');
        if (health.previewUrl) previewBase = health.previewUrl.replace(/\/$/, '');
        set({ previewBase });
      } catch {
        // health is best-effort; default preview origin is still tried
      }
      let catalog = await api<CatalogResponse>('/catalog');
      if (!catalog.open) {
        try {
          await api('/project/open', { method: 'POST', body: JSON.stringify({}) });
          catalog = await api<CatalogResponse>('/catalog');
        } catch (error) {
          set({ booted: true, booting: false, projectOpen: false, scenarios: catalog.scenarios });
          get().notify(error instanceof Error ? error.message : String(error), 'error');
          return;
        }
      }
      set({
        projectOpen: catalog.open,
        index: catalog.summary,
        components: catalog.components,
        scenarios: catalog.scenarios,
        booted: true,
        booting: false,
      });
      if (catalog.scenarios.length > 0 && !get().session) {
        await get().loadScenario(catalog.scenarios[0].id);
      }
    } catch (error) {
      set({ booted: true, booting: false });
      get().notify(error instanceof Error ? error.message : String(error), 'error');
    }
  },

  async openProject(root) {
    set({ booting: true });
    try {
      await api('/project/open', { method: 'POST', body: JSON.stringify({ root: root?.trim() || undefined }) });
      set({ session: null, sessionLoading: false, previewReady: false, layers: [], computed: {}, scenarioId: '' });
      set({ booting: false });
      await get().bootstrap();
      get().notify('Eclipse project indexed read-only.', 'success');
    } catch (error) {
      set({ booting: false });
      get().notify(error instanceof Error ? error.message : String(error), 'error');
    }
  },

  async loadScenario(scenarioId) {
    set({
      scenarioId,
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
        lastCssKey: '',
      }));
      get().syncPreview();
    } catch (error) {
      set({ sessionLoading: false });
      get().notify(error instanceof Error ? error.message : String(error), 'error');
    }
  },

  attachPreviewWindow(win) {
    set({ previewWindow: win });
  },

  handlePreviewReady(layers) {
    set({ previewReady: true, layers });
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
    const { previewWindow, previewUrl, session, theme, checkerboard, mode, lastCssKey } = get();
    if (!previewWindow || !session) return;
    postToPreview(previewWindow, previewUrl, 'ecs:configure', { theme, checkerboard, mode });
    const cssKey = `${session.id}:${session.previewCss.length}:${session.totalEdits}:${session.previewCss.slice(-200)}`;
    if (session.previewCss && cssKey !== lastCssKey) {
      postToPreview(previewWindow, previewUrl, 'ecs:apply-css', { css: session.previewCss });
      set({ lastCss: session.previewCss, lastCssKey: cssKey });
    } else if (!session.previewCss && lastCssKey) {
      postToPreview(previewWindow, previewUrl, 'ecs:apply-css', { css: '' });
      set({ lastCss: '', lastCssKey: '' });
    }
    if (session.preview.length > 0) {
      postToPreview(previewWindow, previewUrl, 'ecs:apply-classes', { instructions: session.preview });
    }
  },

  async selectTarget(target, computed) {
    const state = get();
    if (!state.session) return;
    const instanceId = String(target.instanceId ?? '');
    if (instanceId && computed) set((current) => ({ computed: { ...current.computed, [instanceId]: computed } }));
    try {
      const next = await api<SessionState>(`/session/${state.session.id}/select`, { method: 'POST', body: JSON.stringify({ target }) });
      set({ session: next, inspectorTab: 'design' });
      get().syncPreview();
    } catch (error) {
      get().notify(error instanceof Error ? error.message : String(error), 'error');
    }
  },

  async editActive(property, value, variant) {
    const state = get();
    if (!state.session || !state.session.activeKey) {
      state.notify('Select an element in the preview first.', 'info');
      return;
    }
    try {
      const next = await api<SessionState>(`/session/${state.session.id}/edit`, {
        method: 'POST',
        body: JSON.stringify({ property, value, variant: variant || undefined }),
      });
      set({ session: next });
      get().syncPreview();
    } catch (error) {
      get().notify(error instanceof Error ? error.message : String(error), 'error');
    }
  },

  async undo() {
    const state = get();
    if (!state.session || !state.session.canUndo) return;
    try {
      const next = await api<SessionState>(`/session/${state.session.id}/undo`, { method: 'POST' });
      set({ session: next });
      get().syncPreview();
    } catch (error) {
      get().notify(error instanceof Error ? error.message : String(error), 'error');
    }
  },

  async redo() {
    const state = get();
    if (!state.session || !state.session.canRedo) return;
    try {
      const next = await api<SessionState>(`/session/${state.session.id}/redo`, { method: 'POST' });
      set({ session: next });
      get().syncPreview();
    } catch (error) {
      get().notify(error instanceof Error ? error.message : String(error), 'error');
    }
  },

  async resetActive() {
    const state = get();
    if (!state.session || !state.session.activeKey) return;
    try {
      const next = await api<SessionState>(`/session/${state.session.id}/reset`, { method: 'POST' });
      set({ session: next });
      get().syncPreview();
    } catch (error) {
      get().notify(error instanceof Error ? error.message : String(error), 'error');
    }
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
  setCssKey(key) {
    set({ lastCssKey: key });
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
