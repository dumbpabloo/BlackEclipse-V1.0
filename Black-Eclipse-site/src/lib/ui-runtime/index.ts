export { partialJSONParse } from './partial-json';
export { applyJsonPatch, type JsonPatchOp } from './json-patch';
export {
  ContextStore,
  FrontendToolRegistry,
  ToolRendererRegistry,
  WILDCARD_TOOL_NAME,
  eclipseContextStore,
  eclipseFrontendTools,
  eclipseToolRenderers,
  type FrontendToolDefinition,
  type ScopedContextItem,
  type ToolCallStatus,
  type ToolRenderProps,
  type ToolRendererComponent,
} from './registry';
export { ToolCallRenderer, type StreamedToolCall } from './tool-call-renderer';
export {
  useEclipseContext,
  useFrontendTool,
  useHumanInTheLoop,
  type HumanInTheLoopRenderProps,
  type ReactFrontendTool,
  type ReactHumanInTheLoop,
} from './hooks';
export {
  ActivityRendererRegistry,
  ActivitySurfaceRenderer,
  DeferredChild,
  eclipseActivityRenderers,
  type ActivityRenderProps,
  type ActivityRendererComponent,
} from './activity-surface';
export {
  MCP_SANDBOX_FLAGS,
  buildMcpSandboxHTML,
  denyDangerousSchemes,
  sanitizeCspDomains,
} from './mcp-sandbox';
