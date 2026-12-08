// ─── `/plan`, `/quant`, `/choices` — the slash-command entry points ───────────
//
// The three composer preferences live in localStorage, scoped per conversation
// (`scoped-mode.ts`). A slash command is therefore applied HERE, on the client,
// before the composer sends anything to the runtime. The registry entry marks the
// handler `client`, and `isRoutedCommand` leaves it out of the server router.
//
// Grammar: `/plan|quant|choices [-mode] [on|off|auto]`. A bare command turns the
// mode ON (the common intent when someone types `/plan`).

import { planModeLabel, setPlanMode, type PlanMode } from './plan-mode';
import { quantModeLabel, setQuantMode } from './quant-mode';
import { choicesModeLabel, setChoicesMode } from './choices-mode';

export type ModeCommandName = 'plan' | 'quant' | 'choices';
export type ModeCommandState = PlanMode;

export interface ParsedModeCommand {
  mode: ModeCommandName;
  state: ModeCommandState;
}

const MODE_COMMAND = /^\s*\/(plan|quant|choices)(?:-mode)?(?:\s+(on|off|auto))?\s*$/i;

export function parseModeCommand(text: string | null | undefined): ParsedModeCommand | null {
  const match = MODE_COMMAND.exec(text ?? '');
  if (!match) return null;
  return {
    mode: match[1].toLowerCase() as ModeCommandName,
    state: ((match[2] ?? 'on').toLowerCase()) as ModeCommandState,
  };
}

const LABELS: Record<ModeCommandName, (mode: ModeCommandState) => string> = {
  plan: planModeLabel,
  quant: quantModeLabel,
  choices: choicesModeLabel,
};

const SETTERS: Record<ModeCommandName, (mode: ModeCommandState, scope?: string | null) => void> = {
  plan: setPlanMode,
  quant: setQuantMode,
  choices: setChoicesMode,
};

const DETAIL: Record<ModeCommandName, Record<ModeCommandState, string>> = {
  plan: {
    on: 'Eclipse lays out a plan and waits for your approval before starting the work.',
    off: 'Eclipse acts without presenting a plan first.',
    auto: 'Eclipse plans first when the work is complex enough to need it.',
  },
  quant: {
    on: 'Every run gets the quantitative research protocol.',
    off: 'The quant protocol is never added.',
    auto: 'The runtime classifier decides when quant methods help.',
  },
  choices: {
    on: 'Eclipse asks one short question with clickable options when a request is ambiguous.',
    off: 'Eclipse acts on its best interpretation.',
    auto: 'Eclipse asks only when the choice genuinely changes the result.',
  },
};

/** Apply the command to this chat and return the confirmation shown by the composer. */
export function applyModeCommand(command: ParsedModeCommand, scope?: string | null): string {
  SETTERS[command.mode](command.state, scope);
  return `${LABELS[command.mode](command.state)} — ${DETAIL[command.mode][command.state]}`;
}
