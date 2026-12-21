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

type Loader<P> = () => Promise<
  ComponentType<P> | { default: ComponentType<P> }
>;

/**
 * Drop-in `next/dynamic` compatibility shim for the Vite SPA build.
 * Aliased from `next/dynamic` in `vite.config.ts` so all 17 existing
 * components continue working identically under both Next.js and Vite
 * without duplicating or modifying them during the incremental migration.
 */
export default function dynamic<P extends object = Record<string, never>>(
  loader: Loader<P>,
  options?: DynamicOptions,
): ComponentType<P> {
  const LazyComponent = React.lazy(async () => {
    const mod = await loader();
    if (typeof mod === 'function') {
      return { default: mod };
    }
    return mod;
  });

  const Loading = options?.loading;

  function DynamicWrapper(props: P) {
    const fallback = Loading ? Loading({ isLoading: true }) : null;
    return (
      <Suspense fallback={fallback}>
        <LazyComponent {...props} />
      </Suspense>
    );
  }

  DynamicWrapper.displayName = 'NextDynamicCompat';
  return DynamicWrapper;
}
