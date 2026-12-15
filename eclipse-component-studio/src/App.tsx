import React from 'react';
import { ArrowClockwise, Check, FolderOpen, Info, Warning } from '@phosphor-icons/react';
import { BrandMark } from './components/TopBar';
import { ChangesDrawer } from './components/ChangesDrawer';
import { DesignSystemPage } from './components/DesignSystemPage';
import { EditorView } from './components/EditorView';
import { LibraryPage } from './components/LibraryPage';
import { ScenariosPage } from './components/ScenariosPage';
import { Sidebar } from './components/Sidebar';
import { useStudio } from './store';
import { Spinner, cx } from './ui/primitives';

function Toast() {
  const toast = useStudio((s) => s.toast);
  if (!toast) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-[80] flex justify-center px-4">
      <div
        role="status"
        className={cx(
          'ecs-fade-up studio-popover flex max-w-[620px] items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-[11.5px] leading-relaxed',
          toast.tone === 'error' ? 'text-[#ffd0d0]' : toast.tone === 'success' ? 'text-[#d8ffb5]' : 'text-studio-text',
        )}
      >
        {toast.tone === 'error' ? <Warning size={15} className="mt-0.5 shrink-0 text-studio-red" /> : toast.tone === 'success' ? <Check size={15} className="mt-0.5 shrink-0 text-studio-accent" /> : <Info size={15} className="mt-0.5 shrink-0 text-studio-blue" />}
        <span>{toast.message}</span>
      </div>
    </div>
  );
}

function BootScreen({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  return (
    <div className="flex h-full items-center justify-center bg-studio-bg p-6">
      <div className="w-full max-w-[390px] rounded-2xl border border-studio-border bg-studio-panel p-6 text-center shadow-2xl">
        <div className="mb-3 flex justify-center">
          <BrandMark spin />
        </div>
        <h1 className="text-[15px] font-semibold text-studio-text">Eclipse Component Studio</h1>
        {failed ? (
          <>
            <p className="mt-2 text-[11.5px] leading-relaxed text-studio-muted">
              The local Studio engine did not answer. Start it with <span className="font-mono-ui text-studio-text">pnpm dev</span> from the Studio folder, then retry.
            </p>
            <button type="button" onClick={onRetry} className="mt-4 inline-flex h-9 items-center gap-2 rounded-lg bg-studio-accent px-4 text-[12px] font-semibold text-[#0a1300]">
              <ArrowClockwise size={14} />
              Retry connection
            </button>
          </>
        ) : (
          <p className="mt-2 text-[11.5px] leading-relaxed text-studio-muted">Indexing Eclipse UI and starting the real-component preview...</p>
        )}
      </div>
    </div>
  );
}

function ConfirmSwitchDialog() {
  const pending = useStudio((s) => s.pendingScenario);
  const pendingComponent = useStudio((s) => s.pendingComponent);
  const scenarios = useStudio((s) => s.scenarios);
  const session = useStudio((s) => s.session);
  const confirm = useStudio((s) => s.confirmScenarioSwitch);
  const cancel = useStudio((s) => s.cancelScenarioSwitch);
  if (!pending && !pendingComponent) return null;
  const nextTitle = pendingComponent ? pendingComponent.name : scenarios.find((s) => s.id === pending)?.title ?? pending;
  const count = session?.totalEdits ?? 0;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-5">
      <button type="button" aria-label="Cancel scenario switch" onClick={cancel} className="absolute inset-0 cursor-default bg-black/60 backdrop-blur-[2px]" />
      <div role="alertdialog" aria-modal="true" aria-label="Switch preview scenario" className="studio-popover ecs-fade-up relative z-10 w-full max-w-[420px] rounded-2xl p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[rgba(255,200,87,0.28)] bg-[rgba(255,200,87,0.08)] text-studio-amber">
            <Warning size={17} />
          </span>
          <div>
            <h2 className="text-[14px] font-semibold text-studio-text">Switch preview and discard {count} edit{count === 1 ? '' : 's'}?</h2>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-studio-muted">
              Pending changes belong to the current preview. Switching to <span className="text-studio-text">{nextTitle}</span> starts a fresh session, so copy or finish your current handoff first.
            </p>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={cancel} className="h-8 rounded-lg border border-studio-border bg-studio-panel px-3 text-[11.5px] font-medium text-studio-text transition-colors hover:bg-studio-hover">
            Keep editing
          </button>
          <button type="button" onClick={confirm} className="h-8 rounded-lg bg-studio-amber px-3 text-[11.5px] font-semibold text-[#1a1300] transition-colors hover:bg-[#ffd57a]">
            Discard &amp; switch
          </button>
        </div>
      </div>
    </div>
  );
}

function Onboarding() {
  const openProject = useStudio((s) => s.openProject);
  const booting = useStudio((s) => s.booting);
  const [root, setRoot] = React.useState('');
  return (
    <div className="flex h-full items-center justify-center bg-studio-bg p-6">
      <div className="w-full max-w-[520px] rounded-2xl border border-studio-border bg-studio-panel p-6 shadow-2xl">
        <div className="flex items-center gap-3">
          <BrandMark />
          <div>
            <h1 className="text-[15px] font-semibold text-studio-text">Open an Eclipse checkout</h1>
            <p className="mt-0.5 text-[11.5px] text-studio-muted">Point Studio at the folder containing Black-Eclipse-site. It indexes source read-only and never writes to the checkout.</p>
          </div>
        </div>
        <div className="mt-5 flex items-center gap-2 rounded-xl border border-studio-border bg-studio-bg px-3 py-1.5 focus-within:border-studio-accent/50">
          <FolderOpen size={15} className="shrink-0 text-studio-dim" />
          <input
            value={root}
            onChange={(event) => setRoot(event.target.value)}
            placeholder="Leave empty for ..\Black-Eclipse-site, or paste a path"
            className="h-8 min-w-0 flex-1 bg-transparent font-mono-ui text-[11.5px] text-studio-text outline-none placeholder:text-studio-dim"
            aria-label="Eclipse checkout path"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !booting) void openProject(root);
            }}
          />
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <p className="text-[10.5px] leading-relaxed text-studio-dim">Requires an existing Eclipse install (node_modules) for the preview harness. Studio never runs npm install in your checkout.</p>
          <button
            type="button"
            disabled={booting}
            onClick={() => void openProject(root)}
            className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg bg-studio-accent px-4 text-[12px] font-semibold text-[#0a1300] transition-colors hover:bg-[#b6ff6a] disabled:opacity-60"
          >
            {booting ? <Spinner size={13} /> : <FolderOpen size={14} />}
            Open project
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const booted = useStudio((s) => s.booted);
  const booting = useStudio((s) => s.booting);
  const projectOpen = useStudio((s) => s.projectOpen);
  const scenarios = useStudio((s) => s.scenarios);
  const view = useStudio((s) => s.view);
  const bootstrap = useStudio((s) => s.bootstrap);

  const refreshCatalog = useStudio((s) => s.refreshCatalog);

  React.useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  React.useEffect(() => {
    const poll = () => void refreshCatalog();
    const timer = window.setInterval(poll, 2500);
    const onVisible = () => {
      if (document.visibilityState === 'visible') poll();
    };
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshCatalog]);

  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const state = useStudio.getState();
      try {
        const previewOrigin = new URL(state.previewBase).origin;
        if (event.origin !== previewOrigin) return;
      } catch {
        return;
      }
      const data = event.data as { source?: string; type?: string } | null;
      if (!data || data.source !== 'ecs-preview' || typeof data.type !== 'string') return;
      void state.handlePreviewMessage(data as { type: string; [key: string]: unknown });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if (event.key === 'Escape' && useStudio.getState().layersOpen) {
        useStudio.getState().setLayersOpen(false);
        return;
      }
      if (typing) return;
      if (useStudio.getState().view !== 'editor') return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) void useStudio.getState().redo();
        else void useStudio.getState().undo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!booted) return <BootScreen failed={false} onRetry={() => void bootstrap()} />;
  if (booted && !projectOpen) {
    if (scenarios.length > 0) return <Onboarding />;
    return <BootScreen failed onRetry={() => void bootstrap()} />;
  }

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-studio-bg text-studio-text">
      <Sidebar />
      <main className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {view === 'library' ? <LibraryPage /> : null}
        {view === 'scenarios' ? <ScenariosPage /> : null}
        {view === 'design-system' ? <DesignSystemPage /> : null}
        {view === 'editor' ? <EditorView /> : null}
      </main>
      <ChangesDrawer />
      <ConfirmSwitchDialog />
      <Toast />
    </div>
  );
}
