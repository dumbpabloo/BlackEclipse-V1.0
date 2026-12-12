/**
 * Eclipse Intelligent UI Runtime — Tool Renderer Registry, Frontend Tool
 * Registry (two-bucket), and ContextStore.
 *
 * Architecture derived from CopilotKit v2 (`@copilotkit/core` +
 * `@copilotkit/react-core/v2`):
 *  - Tool renderers are retained on unmount so historical chat tool calls keep
 *    rendering.
 *  - Frontend tools use a two-bucket registry (static/prop tools + hook tools)
 *    and filter the `"*"` wildcard before advertising tools to the LLM.
 *  - ContextStore uses a null-prototype map with JSON-equality no-op gating.
 */

import type { ComponentType } from 'react';

export const WILDCARD_TOOL_NAME = '*';

export type ToolCallStatus = 'inProgress' | 'executing' | 'complete';

export interface ToolRenderProps<TArgs = Record<string, unknown>, TResult = unknown> {
  toolCallId: string;
  name: string;
  status: ToolCallStatus;
  args: Partial<TArgs>;
  result?: TResult;
  compact?: boolean;
  onFollowup?: (prompt: string) => void;
}

export type ToolRendererComponent<TArgs = Record<string, unknown>, TResult = unknown> =
  ComponentType<ToolRenderProps<TArgs, TResult>>;

export interface FrontendToolDefinition<TArgs = Record<string, unknown>> {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
  handler?: (args: TArgs, signal?: AbortSignal) => Promise<unknown> | unknown;
  followUp?: boolean;
}

export interface ScopedContextItem {
  description: string;
  value: string;
}

type Listener = () => void;

type StoredToolRenderer = ToolRendererComponent<Record<string, unknown>, unknown>;
type StoredFrontendTool = FrontendToolDefinition<Record<string, unknown>>;

export class ToolRendererRegistry {
  private readonly renderers = new Map<string, StoredToolRenderer>();
  private readonly listeners = new Set<Listener>();
  private version = 0;

  register<TArgs = Record<string, unknown>, TResult = unknown>(
    name: string,
    component: ToolRendererComponent<TArgs, TResult>,
  ): () => void {
    this.renderers.set(name, component as unknown as StoredToolRenderer);
    this.notify();
    // Intentionally return a no-op unregister by default so historical chat
    // turns keep rendering even after a screen unmounts (CopilotKit invariant).
    return () => {};
  }

  unregister(name: string): void {
    if (this.renderers.delete(name)) {
      this.notify();
    }
  }

  resolve(name: string): StoredToolRenderer | undefined {
    return this.renderers.get(name) ?? this.renderers.get(WILDCARD_TOOL_NAME);
  }

  listNames(): string[] {
    return Array.from(this.renderers.keys());
  }

  getVersion(): number {
    return this.version;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    this.version += 1;
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export class FrontendToolRegistry {
  private staticTools: StoredFrontendTool[] = [];
  private readonly hookTools = new Map<string, StoredFrontendTool>();

  setStaticTools(tools: StoredFrontendTool[]): void {
    this.staticTools = [...tools];
  }

  addHookTool<TArgs = Record<string, unknown>>(tool: FrontendToolDefinition<TArgs>): () => void {
    this.hookTools.set(tool.name, tool as unknown as StoredFrontendTool);
    return () => {
      if (this.hookTools.get(tool.name) === tool) {
        this.hookTools.delete(tool.name);
      }
    };
  }

  getTool(name: string): StoredFrontendTool | undefined {
    return (
      this.hookTools.get(name) ??
      this.staticTools.find((t) => t.name === name) ??
      this.hookTools.get(WILDCARD_TOOL_NAME) ??
      this.staticTools.find((t) => t.name === WILDCARD_TOOL_NAME)
    );
  }

  listAdvertisedTools(): Array<{
    name: string;
    description: string;
    parameters?: Record<string, unknown>;
  }> {
    const merged = new Map<string, StoredFrontendTool>();
    for (const tool of this.staticTools) {
      if (tool.name !== WILDCARD_TOOL_NAME) merged.set(tool.name, tool);
    }
    for (const [name, tool] of this.hookTools.entries()) {
      if (name !== WILDCARD_TOOL_NAME) merged.set(name, tool);
    }
    return Array.from(merged.values()).map(({ name, description, parameters }) => ({
      name,
      description,
      ...(parameters ? { parameters } : {}),
    }));
  }
}

export class ContextStore {
  private readonly entries: Record<string, ScopedContextItem> = Object.create(null);
  private seq = 0;

  addContext(description: string, value: unknown): string {
    const id = `ctx_${++this.seq}`;
    this.upsertContext(id, description, value);
    return id;
  }

  upsertContext(id: string, description: string, value: unknown): boolean {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    const existing = this.entries[id];
    if (existing && existing.description === description && existing.value === serialized) {
      return false;
    }
    this.entries[id] = { description, value: serialized };
    return true;
  }

  removeContext(id: string): void {
    delete this.entries[id];
  }

  getSnapshot(): ScopedContextItem[] {
    return Object.values(this.entries);
  }
}

/** Singleton registries shared across the desktop app's chat surfaces. */
export const eclipseToolRenderers = new ToolRendererRegistry();
export const eclipseFrontendTools = new FrontendToolRegistry();
export const eclipseContextStore = new ContextStore();
