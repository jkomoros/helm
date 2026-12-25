/**
 * Says when helm's event loop was held.
 *
 * helm is one process with one event loop: while anything holds it (a
 * program run and waited for, a long query, a big copy) no page is answered
 * and no session moves. A page that hears nothing for a few seconds takes
 * its socket for dead. On 2026-12-25 that took a `sample` of the process to
 * find (docs/perf.md); with this, helm's log names the stall as it happens.
 *
 * A timer that should fire every `TICK_MS` measures how late it fires. One
 * stall of `STALL_MS` or more is logged at once. Many short ones are as bad
 * for a page, so each `WINDOW_MS` in which the loop was held for more than
 * `BUSY_SHARE` of the time is logged too. `held` wraps a piece of work that
 * is known to hold the loop, so that the log says which it was.
 */

const TICK_MS = 100;
const STALL_MS = 1_000;
const WINDOW_MS = 60_000;
const BUSY_SHARE = 0.25;
/** Work that held the loop this long is named, if it was wrapped in `held`. */
const HELD_MS = 250;

export interface LoopWatchOptions {
  log?: (line: string) => void;
  now?: () => number;
  tickMs?: number;
  stallMs?: number;
  windowMs?: number;
}

/** What held the loop longest since the last tick, if `held` saw it. */
let culprit: { what: string; ms: number } | null = null;

/**
 * Runs `work`, which holds the event loop while it runs, and remembers what
 * it was if it took long: the next stall logged is put down to it.
 */
export function held<T>(what: string, work: () => T): T {
  const start = performance.now();
  try {
    return work();
  } finally {
    const ms = performance.now() - start;
    if (ms >= HELD_MS && ms > (culprit?.ms ?? 0)) culprit = { what, ms };
  }
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** Starts watching; returns how to stop. The timer keeps nothing alive. */
export function watchLoop(options: LoopWatchOptions = {}): () => void {
  const log = options.log ?? ((line) => console.warn(line));
  const now = options.now ?? (() => performance.now());
  const tickMs = options.tickMs ?? TICK_MS;
  const stallMs = options.stallMs ?? STALL_MS;
  const windowMs = options.windowMs ?? WINDOW_MS;
  let last = now();
  let windowStart = last;
  let heldMs = 0;
  let worst = 0;
  const timer = setInterval(() => {
    const at = now();
    const late = Math.max(0, at - last - tickMs);
    last = at;
    const by = culprit;
    culprit = null;
    heldMs += late;
    worst = Math.max(worst, late);
    if (late >= stallMs) {
      log(
        `helm: the event loop was held for ${seconds(late)}` +
          (by ? ` (${by.what} took ${seconds(by.ms)})` : "") +
          "; no page was answered meanwhile.",
      );
    } else if (by) {
      log(`helm: ${by.what} held the event loop for ${seconds(by.ms)}.`);
    }
    if (at - windowStart >= windowMs) {
      if (heldMs >= BUSY_SHARE * (at - windowStart)) {
        log(
          `helm: the event loop was held for ${seconds(heldMs)} of the last ` +
            `${seconds(at - windowStart)} (longest ${seconds(worst)}).`,
        );
      }
      windowStart = at;
      heldMs = 0;
      worst = 0;
    }
  }, tickMs);
  Deno.unrefTimer(timer);
  return () => clearInterval(timer);
}
