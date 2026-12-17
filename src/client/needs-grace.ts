/**
 * A grace period before a session counts as needing the human on the
 * surfaces that gather them: the sidebar's Needs you, the tab's count and
 * the Dock badge it drives, and the chime. A session counts there once it
 * has waited on the human for `NEEDS_GRACE_MS` without a break, and stops
 * counting the moment it does not. Its own page and its row's dot show
 * what it waits on at once.
 *
 * Why: a turn can end on a question and the next one start seconds later
 * (a queued message, a wake, a held act settled on its own), and a session
 * that came and went before the human could click it was noise. Of what
 * needed the human and cleared by itself within a minute, nearly all
 * cleared within 8 s.
 */

export const NEEDS_GRACE_MS = 8000;

/** A timer, as `setTimeout` makes one; injected for the tests. */
export interface Timers {
  set(run: () => void, ms: number): number;
  clear(id: number): void;
}

const REAL_TIMERS: Timers = {
  set: (run, ms) => setTimeout(run, ms) as unknown as number,
  clear: (id) => clearTimeout(id),
};

export class NeedsGrace {
  /** Since when each session has needed the human, without a break. */
  #since = new Map<string, number>();
  /** The sessions already told to `onSettled`. */
  #told = new Set<string>();
  #timer: number | null = null;
  #onSettled: (ids: string[]) => void;
  #timers: Timers;
  #now: () => number;

  /**
   * `onSettled` hears the sessions that have just come to count, once each
   * time they do: for the chime, and to draw the page again.
   */
  constructor(
    onSettled: (ids: string[]) => void,
    timers: Timers = REAL_TIMERS,
    now: () => number = Date.now,
  ) {
    this.#onSettled = onSettled;
    this.#timers = timers;
    this.#now = now;
  }

  /**
   * Who needs the human now. A session new to the set starts its grace; one
   * gone from it is forgotten. `settled`: what the page was handed when it
   * connected, which has waited a while already and counts at once, unheard.
   */
  observe(needing: Iterable<string>, settled = false): void {
    const now = this.#now();
    const ids = new Set(needing);
    for (const id of [...this.#since.keys()]) {
      if (!ids.has(id)) {
        this.#since.delete(id);
        this.#told.delete(id);
      }
    }
    for (const id of ids) {
      if (this.#since.has(id)) continue;
      this.#since.set(id, settled ? now - NEEDS_GRACE_MS : now);
      if (settled) this.#told.add(id);
    }
    this.#schedule();
  }

  /** Whether a session counts on the gathering surfaces now. */
  settled(id: string): boolean {
    const since = this.#since.get(id);
    return since !== undefined && this.#now() - since >= NEEDS_GRACE_MS;
  }

  #schedule(): void {
    if (this.#timer !== null) this.#timers.clear(this.#timer);
    this.#timer = null;
    const now = this.#now();
    const fresh: string[] = [];
    let next = Infinity;
    for (const [id, since] of this.#since) {
      if (this.#told.has(id)) continue;
      const due = since + NEEDS_GRACE_MS;
      if (due <= now) fresh.push(id);
      else next = Math.min(next, due);
    }
    if (next !== Infinity) {
      this.#timer = this.#timers.set(() => {
        this.#timer = null;
        this.#schedule();
      }, next - now);
    }
    if (fresh.length > 0) {
      for (const id of fresh) this.#told.add(id);
      this.#onSettled(fresh);
    }
  }
}
