import React from 'react';

type Loader<T> = () => Promise<T | { default: T }>;

/** Preview shim: resolves nothing asynchronously; it simply renders the lazy component once loaded by the host. */
export default function dynamic<T extends React.ComponentType<Record<string, unknown>>>(loader: Loader<T>, _options?: unknown) {
  let Resolved: T | null = null;
  let pending: Promise<unknown> | null = null;
  function DynamicComponent(props: React.ComponentProps<T>) {
    const [, force] = React.useReducer((n: number) => n + 1, 0);
    React.useEffect(() => {
      if (Resolved || pending) return;
      pending = loader().then((mod) => {
        Resolved = (typeof mod === 'function' ? mod : (mod as { default: T }).default) as T;
        force();
      });
    }, []);
    if (!Resolved) return <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">Loading preview component…</div>;
    const Component = Resolved;
    return <Component {...(props as React.ComponentProps<T>)} />;
  }
  DynamicComponent.displayName = 'EcsDynamicPreview';
  return DynamicComponent;
}
