/**
 * The staggered resume of sessions a usage limit paused
 * (docs/limit-stop.md, "Resuming a few at a time"). When an account's limit
 * lifts, every session it stopped falls due at once; resuming them all
 * together spends the new window in a stampede. So each account resumes a
 * few at a time, in an order, and holds the rest while the account is
 * blocked again or on pace to be. Pure, so it is tested apart from the host.
 */

/** How many resume at once, and how far apart the next ones go. */
export interface LimitResumeConfig {
  /** At most this many resumed sessions of one account work at once. */
  concurrent: number;
  /** A next one is let go this long after the last, even if both still work. */
  spacingMinutes: number;
  /**
   * An agent ranks an account's queue once it holds more than this many
   * (resume-rank.ts).
   */
  rankAbove: number;
  /** The model the ranker runs on: a cheap one. */
  rankerModel: string;
}

export const DEFAULT_LIMIT_RESUME: LimitResumeConfig = {
  concurrent: 2,
  spacingMinutes: 3,
  rankAbove: 3,
  rankerModel: "haiku",
};

/** A due pause, waiting its turn. */
export interface QueuedResume {
  sessionId: string;
  profile: string;
  /** The user's own session, not a sub-agent. */
  topLevel: boolean;
  /** When it was paused, ms. */
  pausedAt: number;
}

/**
 * The order to resume in: the user's own order for the account first (ids
 * they put in order), then the user's own sessions before sub-agents, then
 * the oldest stop first.
 */
export function orderQueue<T extends QueuedResume>(
  queue: readonly T[],
  userOrder: readonly string[] = [],
): T[] {
  const rank = (id: string) => {
    const at = userOrder.indexOf(id);
    return at < 0 ? Infinity : at;
  };
  return [...queue].sort((a, b) =>
    rank(a.sessionId) - rank(b.sessionId) ||
    Number(b.topLevel) - Number(a.topLevel) ||
    a.pausedAt - b.pausedAt ||
    a.sessionId.localeCompare(b.sessionId)
  );
}

/**
 * How many of an account's queue may resume now: up to the free slots
 * (`concurrent` less those resumed still working), and at least one once
 * `spacingMinutes` have passed since the last let go. None while the
 * account is held (blocked again, or on pace to be).
 */
export function admitCount(
  waiting: number,
  state: { working: number; lastAt: number | null },
  held: boolean,
  now: number,
  config: LimitResumeConfig,
): number {
  if (held || waiting === 0) return 0;
  const free = Math.max(0, config.concurrent - state.working);
  const spaced = state.lastAt === null ||
    now - state.lastAt >= config.spacingMinutes * 60_000;
  return Math.min(waiting, Math.max(free, spaced ? 1 : 0));
}
