// `use-sync-external-store/shim` ships CommonJS, which Vite serves untransformed for
// /@fs/ imports inside Eclipse's node_modules. React 19 provides the same hook natively,
// so alias the shim to this ESM re-export for the preview harness.
import { useSyncExternalStore as reactUseSyncExternalStore } from 'react';

export function useSyncExternalStore<T>(
  subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => T,
  getServerSnapshot?: () => T,
): T {
  return reactUseSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export default useSyncExternalStore;
