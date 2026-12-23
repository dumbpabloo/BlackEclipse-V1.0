'use client';

// Quick reason chips for a thumbs-down rating. Kept out of chat-history.tsx so
// the transcript stays under its line budget; selecting a chip updates the same
// explicit feedback row on the backend with the reason.

export const FEEDBACK_REASONS = [
  'wrong data',
  'stale source',
  'missed risk',
  'wrong tool',
  'too verbose',
] as const;

export function FeedbackReasonChips({
  onPick,
}: {
  onPick: (reason: string) => void;
}) {
  return (
    <span className="flex flex-wrap items-center gap-1 border-l border-border/40 pl-1.5 text-[10px] text-muted-foreground">
      <span className="mr-0.5">Why?</span>
      {FEEDBACK_REASONS.map((reason) => (
        <button
          key={reason}
          type="button"
          onClick={() => onPick(reason)}
          className="rounded-full border border-border/40 px-1.5 py-0.5 transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
        >
          {reason}
        </button>
      ))}
    </span>
  );
}
