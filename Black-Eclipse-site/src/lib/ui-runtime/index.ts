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
  useComponent,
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
export { McpAppFrame, type McpAppFrameProps } from './mcp-app-frame';
export {
  MAX_FOLLOW_UP_DEPTH,
  executeFrontendTools,
  runTool,
  waitForPendingFrameworkUpdates,
  type ExecutedFrontendToolResult,
  type PendingFrontendToolCall,
} from './executor';
export { UiRuntimeInspector } from './inspector';
export { repairToolCallPairs, type WireMessage, type WireToolCall } from './pair-repair';
export { describeUiError, type EclipseUiErrorCode, type UiErrorDescriptor } from './errors';
export {
  getExecutingToolCallIds,
  reduceUiTurnEvent,
  type UiTurnActivity,
  type UiTurnSlice,
} from './turn-reducer';
