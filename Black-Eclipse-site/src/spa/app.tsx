import React, { Suspense, useEffect, useState } from 'react';
import { ThemeHydrator } from '@/components/layout/theme-hydrator';
import { GlobalLoader } from '@/components/ui/global-loader';
import { AppActivity } from '@/components/layout/app-activity';
import { OnboardingGate } from '@/components/setup/onboarding-gate';
import { GlobalSearchMount } from '@/components/layout/global-search-mount';
import { KeyboardShortcuts } from '@/components/layout/keyboard-shortcuts';
import { AlertNotificationProvider } from '@/components/layout/alert-notification-provider';
import { DeferredRootChrome } from '@/components/layout/deferred-root-chrome';
import { BrowserTabIndicator } from '@/lib/notifications/tab-indicator';
import { DesktopTaskbarBadge } from '@/lib/notifications/desktop-taskbar-badge';
import { OfflineBanner } from '@/components/layout/offline-banner';
import { DesktopSession } from '@/components/layout/desktop-session';
import { DesktopShellGuards } from '@/components/layout/desktop-shell-guards';
import { SoundProvider } from '@/lib/sounds';
import { TtsProvider } from '@/lib/tts';
import { TerminalKeybind } from '@/components/layout/terminal-keybind';
import { WorkspaceKeybind } from '@/components/agent-workspace/workspace-keybind';
import { AgentationMount } from '@/components/layout/agentation-mount';
import { StockChat } from '@/components/screens/stock-chat';
import { ErrorBoundary } from '@/components/ui/error-boundary';
import { UiCatalogSync } from '@/components/layout/ui-catalog-sync';
import { ChunkReloadGuard } from '@/components/layout/chunk-reload-guard';
import { GraphScreenPrefetch } from '@/components/layout/graph-prefetch';
import { fetchSetupState } from '@/lib/setup/client';
import type { SetupState } from '@/components/setup/types';

// Lazy-loaded standalone routes mirroring the 9 secondary Next.js pages.
const AlertsRoute = React.lazy(() =>
  import('@/app/alerts/page').then((m) => ({ default: m.default })),
);
const AppViewRoute = React.lazy(() =>
  import('@/app/app-view/page').then((m) => ({ default: m.default })),
);
const EventsRoute = React.lazy(() =>
  import('@/app/events/page').then((m) => ({ default: m.default })),
);
const FabricRoute = React.lazy(() =>
  import('@/app/fabric/page').then((m) => ({ default: m.default })),
);
const FigureRoute = React.lazy(() =>
  import('@/app/figure/page').then((m) => ({ default: m.default })),
);
const LoginRoute = React.lazy(() =>
  import('@/app/login/page').then((m) => ({ default: m.default })),
);
const RecoveryRoute = React.lazy(() =>
  import('@/app/recovery/page').then((m) => ({ default: m.default })),
);
const ThesesRoute = React.lazy(() =>
  import('@/app/theses/page').then((m) => ({ default: m.default })),
);
const TerminalWindowRoute = React.lazy(() =>
  import('@/components/terminal/terminal-window').then((m) => ({ default: m.TerminalWindow })),
);

function SetupPlaceholder() {
  return (
    <div className="fixed inset-0 flex items-center justify-center bg-background">
      <p className="text-[12px] text-muted-foreground">Starting Eclipse…</p>
    </div>
  );
}

function renderStandaloneRoute(pathname: string): React.ReactNode | null {
  switch (pathname) {
    case '/alerts':
      return <AlertsRoute />;
    case '/app-view':
      return <AppViewRoute />;
    case '/events':
      return <EventsRoute />;
    case '/fabric':
      return <FabricRoute />;
    case '/figure':
      return <FigureRoute />;
    case '/login':
      return <LoginRoute />;
    case '/recovery':
      return <RecoveryRoute />;
    case '/theses':
      return <ThesesRoute />;
    case '/terminal': {
      const params = new URLSearchParams(window.location.search);
      return (
        <TerminalWindowRoute
          sessionId={params.get('session')}
          shell={params.get('shell')}
        />
      );
    }
    default:
      return null;
  }
}

/**
 * Vite SPA root shell — mirrors `src/app/layout.tsx`, `src/app/page.tsx`,
 * and all 9 secondary standalone pages without SSR or Server Components.
 * Checks `/api/setup` once before mounting `StockChat` so a first-run wizard
 * keeps the same HTTP/1.1 connection headroom.
 */
export function SpaApp() {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [setupState, setSetupState] = useState<'loading' | 'incomplete' | 'complete'>('loading');

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchSetupState<SetupState>()
      .then((data) => {
        if (cancelled) return;
        if (data.completed === false) {
          setSetupState('incomplete');
        } else {
          setSetupState('complete');
        }
      })
      .catch(() => {
        if (!cancelled) setSetupState('complete');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Tell the inline boot screen (`index.html` / `src/spa/main.tsx`) to fade
  // out once the shell decision is made and the first screen can render.
  useEffect(() => {
    if (setupState === 'loading') return;
    document.documentElement.dataset.beAppReady = '1';
    window.dispatchEvent(new Event('be:app-ready'));
  }, [setupState]);

  const standalone = renderStandaloneRoute(pathname);
  const setupPending = setupState === 'incomplete';

  return (
    <>
      <ThemeHydrator />
      <AppActivity pending={setupPending || setupState === 'loading'}>
        <GlobalLoader />
        <AgentationMount />
        <GlobalSearchMount />
        <KeyboardShortcuts />
        <TerminalKeybind />
        <WorkspaceKeybind />
        <SoundProvider />
        <TtsProvider />
        <AlertNotificationProvider />
        <BrowserTabIndicator />
        <DesktopTaskbarBadge />
        <DesktopSession />
        <DesktopShellGuards />
        <DeferredRootChrome />
      </AppActivity>
      <OfflineBanner />
      <OnboardingGate setupPending={setupPending} />
      {standalone ? (
        <ErrorBoundary>
          <Suspense fallback={<SetupPlaceholder />}>{standalone}</Suspense>
        </ErrorBoundary>
      ) : setupState !== 'complete' ? (
        <SetupPlaceholder />
      ) : (
        <ErrorBoundary>
          <ChunkReloadGuard />
          <GraphScreenPrefetch />
          <UiCatalogSync />
          <StockChat />
        </ErrorBoundary>
      )}
    </>
  );
}
