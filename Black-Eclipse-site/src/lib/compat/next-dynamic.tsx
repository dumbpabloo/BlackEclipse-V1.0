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

/* eslint-disable @typescript-eslint/no-explicit-any -- React's `lazy` module
 * shape is intentionally loose here: loaders may return either a module
 * namespace (`{ default: Component }`) or a component value directly. */
type DynamicModule = { default: ComponentType<any> };

/**
 * Normalise whatever a dynamic loader resolved to into the module shape
 * `React.lazy` expects.
 *
 * Checking only `typeof mod === 'function'` is not enough: `React.memo` and
 * `React.forwardRef` components (e.g. `@monaco-editor/react`'s `Editor`) are
 * objects, not functions. Passing one through unchanged made `lazy` read its
 * missing `.default` and resolve to `undefined` (React error #306).
 */
export function normalizeDynamicModule<T>(mod: T): DynamicModule {
  if (mod && typeof mod === 'object' && 'default' in mod) {
    return mod as unknown as DynamicModule;
  }
  return { default: mod as unknown as ComponentType<any> };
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
    const mod = await loader();
    return normalizeDynamicModule(mod);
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
