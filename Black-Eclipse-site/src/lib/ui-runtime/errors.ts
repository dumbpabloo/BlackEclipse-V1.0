/**
 * Typed Error Taxonomy for Eclipse Intelligent UI (modeled on
 * `CopilotKitCoreErrorCode`).
 */

export type EclipseUiErrorCode =
  | 'THREAD_LOCKED'
  | 'INCOMPLETE_STREAM'
  | 'ABORTED'
  | 'TOOL_UNREGISTERED'
  | 'PROVIDER_OFFLINE'
  | 'UNKNOWN';

export interface UiErrorDescriptor {
  code: EclipseUiErrorCode;
  title: string;
  retryable: boolean;
}

const DESCRIPTORS: Record<EclipseUiErrorCode, UiErrorDescriptor> = {
  THREAD_LOCKED: {
    code: 'THREAD_LOCKED',
    title: 'Another run is already active in this conversation.',
    retryable: true,
  },
  INCOMPLETE_STREAM: {
    code: 'INCOMPLETE_STREAM',
    title: 'The response stream ended early.',
    retryable: true,
  },
  ABORTED: {
    code: 'ABORTED',
    title: 'Stopped by user.',
    retryable: false,
  },
  TOOL_UNREGISTERED: {
    code: 'TOOL_UNREGISTERED',
    title: 'The requested UI action is no longer available on this screen.',
    retryable: false,
  },
  PROVIDER_OFFLINE: {
    code: 'PROVIDER_OFFLINE',
    title: 'Model provider or local runtime is unreachable.',
    retryable: true,
  },
  UNKNOWN: {
    code: 'UNKNOWN',
    title: 'An unexpected error occurred.',
    retryable: true,
  },
};

export function describeUiError(code?: string): UiErrorDescriptor {
  if (code && code in DESCRIPTORS) {
    return DESCRIPTORS[code as EclipseUiErrorCode];
  }
  return DESCRIPTORS.UNKNOWN;
}
