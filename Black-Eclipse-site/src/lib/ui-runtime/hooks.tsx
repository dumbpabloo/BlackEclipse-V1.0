'use client';

/**
 * React hooks for Black Eclipse's Intelligent UI runtime.
 *
 * Modeled on CopilotKit v2 (`@copilotkit/react-core/v2`):
 *  - `useEclipseContext`: binds live React UI state into `eclipseContextStore`
 *    so every agent turn sees current tab, symbol, timeframe, and filters.
 *  - `useFrontendTool`: registers a local browser/desktop tool + optional
 *    renderer (retaining the renderer on unmount for historical turns).
 *  - `useHumanInTheLoop`: Promise-backed HITL tool exposing `respond(result)`
 *    to the inline renderer only while `status === 'executing'`, wired to
 *    `AbortSignal` for instant cancellation on Stop.
 */

import React, { useId, useLayoutEffect, useRef, type DependencyList } from 'react';
import {
  eclipseContextStore,
  eclipseFrontendTools,
  eclipseToolRenderers,
  type FrontendToolDefinition,
  type ToolCallStatus,
  type ToolRendererComponent,
} from './registry';

export function useEclipseContext(description: string, value: unknown): void {
  const id = useId();

  useLayoutEffect(() => {
    eclipseContextStore.upsertContext(id, description, value);
  }, [id, description, value]);

  useLayoutEffect(() => {
    return () => {
      eclipseContextStore.removeContext(id);
    };
  }, [id]);
}

export interface ReactFrontendTool<TArgs = Record<string, unknown>, TResult = unknown>
  extends FrontendToolDefinition<TArgs> {
  render?: ToolRendererComponent<TArgs, TResult>;
}

export function useFrontendTool<TArgs = Record<string, unknown>, TResult = unknown>(
  tool: ReactFrontendTool<TArgs, TResult>,
  deps: DependencyList = [],
): void {
  const toolRef = useRef(tool);
  toolRef.current = tool;

  useLayoutEffect(() => {
    const current = toolRef.current;
    const removeTool = eclipseFrontendTools.addHookTool(current);
    if (current.render) {
      eclipseToolRenderers.register(current.name, current.render);
    }
    return () => {
      removeTool();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool.name, ...deps]);
}

/**
 * Zero-handler convenience hook (CopilotKit `useComponent` pattern) to expose
 * any React component directly to the LLM as a generative UI surface.
 */
export function useComponent<TProps extends Record<string, unknown>>(
  config: {
    name: string;
    description: string;
    parameters?: Record<string, unknown>;
    render: React.ComponentType<Partial<TProps>>;
  },
  deps: DependencyList = [],
): void {
  const ComponentRef = useRef(config.render);
  ComponentRef.current = config.render;

  useFrontendTool<TProps>(
    {
      name: config.name,
      description: config.description,
      parameters: config.parameters,
      render: ({ args }) => {
        const Comp = ComponentRef.current;
        return <Comp {...args} />;
      },
    },
    deps,
  );
}

export interface HumanInTheLoopRenderProps<TArgs = Record<string, unknown>> {
  toolCallId: string;
  name: string;
  status: ToolCallStatus;
  args: Partial<TArgs>;
  result?: unknown;
  /** Defined only while `status === 'executing'`; calling it resolves the HITL pause. */
  respond?: (response: unknown) => void;
}

export interface ReactHumanInTheLoop<TArgs = Record<string, unknown>> {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
  render: React.ComponentType<HumanInTheLoopRenderProps<TArgs>>;
}

export function useHumanInTheLoop<TArgs = Record<string, unknown>>(
  tool: ReactHumanInTheLoop<TArgs>,
  deps: DependencyList = [],
): void {
  const resolversRef = useRef(new Map<string, (value: unknown) => void>());
  const renderRef = useRef(tool.render);
  renderRef.current = tool.render;

  useLayoutEffect(() => {
    const resolvers = resolversRef.current;

    const removeTool = eclipseFrontendTools.addHookTool<TArgs>({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      handler: (_args, signal) =>
        new Promise((resolve, reject) => {
          const key = `active`;
          if (signal?.aborted) {
            reject(new Error('Human-in-the-loop interaction aborted'));
            return;
          }
          const onAbort = () => {
            resolvers.delete(key);
            reject(new Error('Human-in-the-loop interaction aborted'));
          };
          signal?.addEventListener('abort', onAbort, { once: true });
          resolvers.set(key, (value: unknown) => {
            signal?.removeEventListener('abort', onAbort);
            resolvers.delete(key);
            resolve(value);
          });
        }),
    });

    eclipseToolRenderers.register<TArgs>(tool.name, function HitlWrapper(props) {
      const Render = renderRef.current;
      const respond =
        props.status === 'executing'
          ? (value: unknown) => {
              const fn = resolvers.get('active');
              if (fn) fn(value);
            }
          : undefined;
      return (
        <Render
          toolCallId={props.toolCallId}
          name={props.name}
          status={props.status}
          args={props.args}
          result={props.result}
          respond={respond}
        />
      );
    });

    return () => {
      removeTool();
      eclipseToolRenderers.unregister(tool.name);
      resolvers.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool.name, tool.description, ...deps]);
}
