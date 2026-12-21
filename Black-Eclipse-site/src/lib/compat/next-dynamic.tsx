import React, { Suspense, type ComponentType, type ReactNode } from 'react';

export interface DynamicOptions {
  /** Fallback rendered while the lazy chunk loads. */
  loading?: (props: {
    error?: Error | null;
    isLoading?: boolean;
    pastDelay?: boolean;
    retry?: () => void;
    timedOut?: boolean;
  }) => ReactNode;
  /** Ignored in the Vite SPA (every component is already client-rendered). */
  ssr?: boolean;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- Next's `dynamic()` is
 * generic over the loaded component's props; the shim mirrors that so a
 * `dynamic(() => import(...))` call is typed from the module's default export. */
type LoadedComponent<T> = T extends { default: infer C } ? C : T;
type PropsOfLoaded<T> = LoadedComponent<T> extends ComponentType<any>
  ? React.ComponentProps<LoadedComponent<T>>
  : Record<string, never>;

/**
 * Drop-in `next/dynamic` compatibility shim for the Vite SPA build.
 * Aliased from `next/dynamic` in `vite.config.ts` so all 17 existing
 * components continue working identically under both Next.js and Vite
 * without duplicating or modifying them during the incremental migration.
 */
export default function dynamic<T>(
  loader: () => Promise<T>,
  options?: DynamicOptions,
): ComponentType<PropsOfLoaded<T>> {
  const LazyComponent = React.lazy(async () => {
    const mod = (await loader()) as
      | ComponentType<any>
      | { default: ComponentType<any> };
    if (typeof mod === 'function') {
      return { default: mod };
    }
    return mod;
  });

  const Loading = options?.loading;

  function DynamicWrapper(props: PropsOfLoaded<T>) {
    const fallback = Loading ? Loading({ isLoading: true }) : null;
    return (
      <Suspense fallback={fallback}>
        <LazyComponent {...(props as any)} />
      </Suspense>
    );
  }

  DynamicWrapper.displayName = 'NextDynamicCompat';
  return DynamicWrapper as ComponentType<PropsOfLoaded<T>>;
}
