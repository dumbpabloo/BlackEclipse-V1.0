// ─── `/plan`, `/quant`, `/choices`, `/yolo` — the slash-command entry points ──
//
// The composer preferences live in localStorage, scoped per conversation
// (`scoped-mode.ts`). A slash command is therefore applied HERE, on the client,
// before the composer sends anything to the runtime. The registry entry marks the
// handler `client`, and `isRoutedCommand` leaves it out of the server router.
//
// Grammar: `/plan|quant|choices [-mode] [on|off|auto]` and `/yolo [-mode] [on|off]`.
// A bare command turns the mode ON (the common intent when someone types `/plan`).

import { planModeLabel, setPlanMode, type PlanMode } from './plan-mode';
import { quantModeLabel, setQuantMode } from './quant-mode';
import { choicesModeLabel, setChoicesMode } from './choices-mode';
import { setYoloMode, yoloModeLabel, type YoloMode } from './yolo-mode';

export type ModeCommandName = 'plan' | 'quant' | 'choices' | 'yolo';
export type ModeCommandState = PlanMode;

export interface ParsedModeCommand {
  mode: ModeCommandName;
  state: ModeCommandState;
}

const MODE_COMMAND = /^\s*\/(plan|quant|choices)(?:-mode)?(?:\s+(on|off|auto))?\s*$/i;
const YOLO_COMMAND = /^\s*\/yolo(?:-mode)?(?:\s+(on|off))?\s*$/i;

export function parseModeCommand(text: string | null | undefined): ParsedModeCommand | null {
  const raw = text ?? '';
  const match = MODE_COMMAND.exec(raw);
  if (match) {
    return {
      mode: match[1].toLowerCase() as ModeCommandName,
      state: ((match[2] ?? 'on').toLowerCase()) as ModeCommandState,
    };
  }
  const yolo = YOLO_COMMAND.exec(raw);
  if (yolo) {
    return {
      mode: 'yolo',
      state: ((yolo[1] ?? 'on').toLowerCase()) as YoloMode,
    };
  }
  return null;
}

const LABELS: Record<ModeCommandName, (mode: ModeCommandState) => string> = {
  plan: planModeLabel,
  quant: quantModeLabel,
  choices: choicesModeLabel,
  yolo: (state) => yoloModeLabel(state as YoloMode),
};

const SETTERS: Record<ModeCommandName, (mode: ModeCommandState, scope?: string | null) => void> = {
  plan: setPlanMode,
  quant: setQuantMode,
  choices: setChoicesMode,
  yolo: (state, scope) => setYoloMode(state as YoloMode, scope),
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
  yolo: {
    on: 'Routine single-use approvals are auto-approved in this chat — hard denials, the security floor and money confirmations still require you.',
    off: 'Eclipse asks before effectful actions again.',
    auto: 'Eclipse asks before effectful actions again.',
  },
};

/** Apply the command to this chat and return the confirmation shown by the composer. */
export function applyModeCommand(command: ParsedModeCommand, scope?: string | null): string {
  SETTERS[command.mode](command.state, scope);
  return `${LABELS[command.mode](command.state)} — ${DETAIL[command.mode][command.state]}`;
}
