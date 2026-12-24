/** Shared state shape for the chat attachment preview (kept in lib so
 * `use-session` never imports a component). */
export interface AttachmentPreviewState {
  name: string;
  /** In-memory text for a pasted document. */
  text?: string;
  /** Direct inline URL for an uploaded/session file. */
  url?: string;
  bytes?: number | null;
}
