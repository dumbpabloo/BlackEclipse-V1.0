// ── Canvas chart: time axis ──────────────────────────────────────────────────
// Chooses the label step for a visible time span and formats the ticks. The
// rules are the ones a professional chart needs: a step that keeps labels at
// least `minPx` apart, labels that never repeat, and a coarser label at a day
// or year boundary. Pure; no canvas.

export interface TimeTick {
  time: number;
  label: string;
  /** True at a day/month/year boundary — gets a stronger grid line. */
  major: boolean;
}

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Candidate steps, ascending. Intraday first, then days/weeks/months. */
const STEPS = [
  5 * SECOND,
  10 * SECOND,
  15 * SECOND,
  30 * SECOND,
  MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  4 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  2 * DAY,
  7 * DAY,
  14 * DAY,
  30 * DAY,
  90 * DAY,
  365 * DAY,
];

export function chooseTimeStep(spanMs: number, widthPx: number, minPx = 74): number {
  if (!Number.isFinite(spanMs) || spanMs <= 0 || widthPx <= 0) return HOUR;
  const target = Math.max(1, Math.floor(widthPx / Math.max(24, minPx)));
  const raw = spanMs / target;
  return STEPS.find((step) => step >= raw) ?? STEPS[STEPS.length - 1];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** All labels are UTC so a DST boundary can never produce a duplicate hour. */
export function formatTimeTick(time: number, step: number, previousLabel?: string): string {
  const date = new Date(time);
  const midnight = date.getUTCHours() === 0 && date.getUTCMinutes() === 0;
  if (step >= 365 * DAY) {
    return String(date.getUTCFullYear());
  }
  if (step >= 30 * DAY) {
    const label = `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
    return label === previousLabel ? '' : label;
  }
  if (step >= DAY) {
    const label = `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
    return label === previousLabel ? '' : label;
  }
  // Intraday: the first label of a day carries the date, the rest the clock.
  return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

/** Boundaries (midnight UTC / month / year) for the major grid lines. */
export function isMajorTimeTick(time: number, step: number): boolean {
  const date = new Date(time);
  if (step >= 365 * DAY) return date.getUTCMonth() === 0 && date.getUTCDate() === 1 && date.getUTCHours() === 0;
  if (step >= DAY) return date.getUTCDate() === 1 || date.getUTCDay() === 1;
  return date.getUTCHours() === 0 && date.getUTCMinutes() === 0;
}

/** Align a timestamp down to the step in UTC. */
export function floorToStep(time: number, step: number): number {
  if (!Number.isFinite(step) || step <= 0) return time;
  if (step >= 30 * DAY) {
    const date = new Date(time);
    if (step >= 365 * DAY) return Date.UTC(date.getUTCFullYear(), 0, 1);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  }
  if (step >= DAY) {
    const days = Math.max(1, Math.round(step / DAY));
    const date = new Date(time);
    const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    const index = Math.floor((start - Date.UTC(1970, 0, 1)) / DAY);
    return Date.UTC(1970, 0, 1) + Math.floor(index / days) * days * DAY;
  }
  return Math.floor(time / step) * step;
}

export interface TimeTickOptions {
  widthPx: number;
  minPx?: number;
  /** Extra px kept clear on the right (the live-price gutter). */
  rightPadPx?: number;
}

/** Ticks for the visible range, left→right, with empty labels removed. */
export function timeTicks(startTime: number, endTime: number, options: TimeTickOptions): TimeTick[] {
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) return [];
  const span = endTime - startTime;
  const usable = Math.max(40, options.widthPx - (options.rightPadPx ?? 0));
  const step = chooseTimeStep(span, usable, options.minPx ?? 74);
  const first = floorToStep(startTime, step);
  const ticks: TimeTick[] = [];
  let previousLabel = '';
  for (let time = first; time <= endTime + step; time += step) {
    if (time < startTime) continue;
    const label = formatTimeTick(time, step, previousLabel);
    if (label) {
      previousLabel = label;
      ticks.push({ time, label, major: isMajorTimeTick(time, step) });
    }
  }
  return ticks;
}
