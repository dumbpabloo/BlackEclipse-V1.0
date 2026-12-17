'use client';

// React host hook for sandboxed Chart Tools. Keeps one hidden iframe per
// attached sandbox tool, runs it on the current snapshot, and drops stale
// results when the chart moved on.

import { useEffect, useRef, useState } from 'react';
import { SandboxChartToolRuntime } from './sandbox';
import type {
  ChartToolAttachment, ChartToolRecord, ChartToolSnapshot, ToolRenderOutput,
} from './types';

export function useSandboxChartToolOutputs(
  records: ChartToolRecord[],
  attachments: ChartToolAttachment[],
  snapshot: ChartToolSnapshot,
  enabled = true,
): Record<string, ToolRenderOutput> {
  const [outputs, setOutputs] = useState<Record<string, ToolRenderOutput>>({});
  const runtimeRef = useRef<SandboxChartToolRuntime | null>(null);
  const bySlug = useRef(new Map<string, ChartToolRecord>());

  useEffect(() => {
    const map = new Map<string, ChartToolRecord>();
    for (const record of records) map.set(record.slug, record);
    bySlug.current = map;
  }, [records]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    if (!runtimeRef.current) runtimeRef.current = new SandboxChartToolRuntime();
    return () => {
      runtimeRef.current?.destroy();
      runtimeRef.current = null;
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const wanted = new Set<string>();
    let cancelled = false;
    for (const attachment of attachments) {
      const record = bySlug.current.get(attachment.slug);
      if (!record || record.manifest.render.mode !== 'sandbox') continue;
      wanted.add(attachment.instanceId);
      void runtime.run(attachment, record, snapshot).then((output) => {
        if (cancelled) return;
        setOutputs((prev) => {
          const prevOut = prev[attachment.instanceId];
          if (prevOut && JSON.stringify(prevOut.display) === JSON.stringify(output.display)
            && prevOut.unavailable === output.unavailable) return prev;
          return { ...prev, [attachment.instanceId]: output };
        });
      });
    }
    // Drop frames for tools that were detached since the last run.
    for (const instanceId of Object.keys(outputs)) {
      if (!wanted.has(instanceId)) runtime.drop(instanceId);
    }
    return () => { cancelled = true; };
    // `outputs` intentionally omitted: only attachment/snapshot changes drive runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, attachments, snapshot, records]);

  return outputs;
}
