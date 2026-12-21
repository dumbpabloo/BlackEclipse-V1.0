'use client';

// ── InteractiveSourceEditor — edit a model-authored app's own parts ──────────
//
// The panel is an AUTHORING surface, not a second runtime: whatever is applied
// still goes through `composeInteractiveDocument` and the same sandboxed frame
// (opaque origin, immutable CSP), so an edit can never reach the host DOM or
// the network. Monaco is lazy-loaded the first time the panel is opened — the
// chat already ships it for notebook cells — so an unopened editor costs
// nothing.

import dynamic from '@/lib/compat/next-dynamic';
import { useRef, type ComponentType } from 'react';

const MonacoEditor = dynamic(() => import('@monaco-editor/react').then((mod) => mod.Editor), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center text-[11px] text-muted-foreground">
      Loading editor…
    </div>
  ),
}) as unknown as ComponentType<{
  value: string;
  language?: string;
  theme?: string;
  height?: string | number;
  onChange?: (value: string | undefined) => void;
  onMount?: (editor: { addCommand: (keybinding: number, handler: () => void) => void }) => void;
  options?: Record<string, unknown>;
}>;

export type InteractiveSourcePart = 'html' | 'css' | 'js';

export const INTERACTIVE_SOURCE_PARTS: InteractiveSourcePart[] = ['html', 'css', 'js'];

const LANGUAGE: Record<InteractiveSourcePart, string> = {
  html: 'html',
  css: 'css',
  js: 'javascript',
};

export function InteractiveSourceEditor({
  part,
  value,
  onChange,
  onRun,
}: {
  part: InteractiveSourcePart;
  value: string;
  onChange: (next: string) => void;
  /** Cmd/Ctrl+Enter applies the draft. */
  onRun?: () => void;
}) {
  // Monaco registers the shortcut once, so read the latest handler through a
  // ref — otherwise Ctrl+Enter would apply the draft as it was at mount.
  const runRef = useRef(onRun);
  runRef.current = onRun;

  return (
    <div className="h-72 w-full overflow-hidden rounded-lg border border-border/40 bg-black/40">
      <MonacoEditor
        language={LANGUAGE[part]}
        theme="vs-dark"
        height="100%"
        value={value}
        onChange={(next) => onChange(next ?? '')}
        onMount={(editor) => {
          // Monaco's own enum values: KeyMod.CtrlCmd (2048) | KeyCode.Enter (3).
          editor.addCommand(2048 | 3, () => runRef.current?.());
        }}
        options={{
          fontSize: 12,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          smoothScrolling: true,
          wordWrap: 'on',
          automaticLayout: true,
          tabSize: 2,
          renderLineHighlight: 'none',
          overviewRulerLanes: 0,
          padding: { top: 10, bottom: 10 },
        }}
      />
    </div>
  );
}
