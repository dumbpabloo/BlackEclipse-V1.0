// Policy for the production-build stall watchdog.
//
// `next build` fails in two very different ways. The cheap one is an error: it
// exits non-zero and says why. The expensive one is a WEDGE — on 2026-12-11 a
// Turbopack compile sat at 0% CPU with a frozen 4 GB heap for 30 minutes, wrote
// nothing under `.next`, printed nothing, and simply never exited. Every caller
// was blocked on `.next-build.lock`, whose only backstop is 45 minutes, so a
// dead compile looked exactly like a slow one for most of an hour.
//
// This module is the decision half of the watchdog: pure functions, no child
// processes, so the policy can be tested without spawning a compiler.

/** Silence after which a compile is wedged rather than busy. */
const DEFAULT_STALL_MS = 8 * 60 * 1000;

/** How much recent output a stall report keeps for the failure message. */
const TAIL_LINES = 12;

/** `BE_BUILD_STALL_MS` override, falling back to the default when unusable. */
function stallMsFromEnv(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_STALL_MS;
}

/** Whether a build that has been quiet this long should be killed. */
function isStalled(silentForMs, stallMs = DEFAULT_STALL_MS) {
  return silentForMs >= stallMs;
}

/**
 * Append a stream chunk to the bounded tail buffer.
 *
 * Mutates and returns `tail` so the caller can keep one array for the life of
 * the build; the limit is what stops a chatty build from pinning megabytes of
 * progress output just to report the last lines on failure.
 */
function pushTail(tail, chunk, limit = TAIL_LINES) {
  for (const raw of String(chunk).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    tail.push(line);
    while (tail.length > limit) tail.shift();
  }
  return tail;
}

/** The operator-facing message when the watchdog kills a build. */
function describeStall({ silentForMs, tail = [] }) {
  const minutes = Math.max(1, Math.round(silentForMs / 60000));
  const last = tail.length
    ? `\n  last output:\n    ${tail.join("\n    ")}`
    : "\n  (the build printed nothing at all)";
  return (
    `[build] stalled — no output and no writes under the build directory for ${minutes} min, ` +
    `so the compile is wedged, not slow. Killing it.${last}`
  );
}

module.exports = {
  DEFAULT_STALL_MS,
  TAIL_LINES,
  stallMsFromEnv,
  isStalled,
  pushTail,
  describeStall,
};
