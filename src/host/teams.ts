/**
 * Pins, deadlines and teams (docs/session-groups.md): small primitives that
 * let a set of sessions run together on one account, until a time, listed
 * and acted on as one. All three live on root sessions and are read through
 * the root, so a family follows its root. A pin keeps a family's new
 * sessions on one account until a time, then is cleared. A deadline wraps a
 * family up and holds it, once. A team is sessions the user started in one
 * tap: one folded row, and a queue of starts helm makes as room allows,
 * never while the user holds it. Pure, but for the table.
 */

import type { DatabaseSync } from "node:sqlite";
import type { ProfileLimit, ResetWindow, SessionDeadline } from "./types.ts";

const MINUTE = 60_000;

/** A deadline's family is told to wrap up this long before it. */
export const WRAP_MS = 15 * MINUTE;
/** A queued start whose deadline is nearer than this is dropped. */
export const QUEUE_LEAST_MS = 60 * MINUTE;
/** At most this many sessions in one team. */
export const MAX_TEAM = 12;

/** One session a team starts: a start, as the user saw it. */
export interface TeamStart {
  cwd: string;
  prompt: string;
  title: string;
  /** A new branch for a worktree; blank, helm names it. */
  worktree?: string;
  provider: string;
  profile: string;
  /** Kept on `profile` until then (ms); null: placed as usual. */
  pinUntil: number | null;
  /** Wrapped up and held then (ms); null: it carries on. */
  deadline: number | null;
  /**
   * Held at its account's reset instead, kept on it as it moves (the
   * start's own `untilReset`); `deadline` is then the reset as it stood.
   */
  untilReset?: { window: ResetWindow; leadMs?: number; wrapMs?: number };
  /** What the start is for, for the layer that made it (a dream's id). */
  tag?: string;
}

/** A queued start that was dropped, or failed, and why. */
export interface TeamMiss {
  start: TeamStart;
  why: string;
  at: number;
}

export interface Team {
  id: string;
  title: string;
  createdAt: number;
  createdBy: string;
  /** At most this many of its sessions work at once. */
  concurrent: number;
  /** Starts not made yet, in order. */
  queue: TeamStart[];
  /** Starts that could not be made. */
  missed: TeamMiss[];
  /**
   * Nothing more starts from the queue: the user stopped it, or a layer
   * above (a spare run's end) did. Only the user lifts it.
   */
  held?: boolean;
  /** The user broke it up: its sessions are listed as before. */
  ended?: boolean;
  /** Use an account to a share by a time, together (§4). */
  target?: QuotaTarget;
}

/** Where a team stands against its quota target. */
export type Pace = "ahead" | "behind" | "on";

/**
 * A team's quota target (docs/session-groups.md §4): use `profile`'s
 * `window` to `goal` by `by`, from `startUsed` at `startedAt`.
 */
export interface QuotaTarget {
  profile: string;
  window: string;
  /** 0 to 1. */
  goal: number;
  /** Milliseconds. */
  by: number;
  startUsed: number;
  startedAt: number;
  /** The pace last told to the members. */
  told?: Pace;
  toldAt?: number;
}

/** How far off the line a figure must be to read ahead or behind. */
export const PACE_BAND = 0.05;
/** A change of pace is told at most this often. */
export const PACE_TELL_MS = 30 * MINUTE;

/** Where the window's use should be by now, on a straight line to the goal. */
export function expectedUse(target: QuotaTarget, now: number): number {
  const span = target.by - target.startedAt;
  const done = span <= 0
    ? 1
    : Math.min(1, Math.max(0, (now - target.startedAt) / span));
  return target.startUsed + (target.goal - target.startUsed) * done;
}

/** The team's pace: ahead or behind past the band, else on pace. */
export function paceOf(target: QuotaTarget, used: number, now: number): Pace {
  const expected = expectedUse(target, now);
  if (used > expected + PACE_BAND) return "ahead";
  if (used < expected - PACE_BAND) return "behind";
  return "on";
}

/**
 * Whether a pace should be told to the members now: it changed from what
 * they were last told (starting from "on pace", which the brief covers),
 * and nothing was told in the last `PACE_TELL_MS`.
 */
export function paceToTell(
  target: QuotaTarget,
  pace: Pace,
  now: number,
): boolean {
  if (pace === (target.told ?? "on")) return false;
  return target.toldAt === undefined || now - target.toldAt >= PACE_TELL_MS;
}

/** The line helm puts into the members' working turns for a pace. */
export function paceText(
  target: QuotaTarget,
  pace: Pace,
  used: number,
  now: number,
  name: string,
  clock: string,
): string {
  const figures =
    `${Math.round(used * 100)}% of ${name}'s ${
      target.window === "five_hour" ? "5-hour window" : "week"
    } used, ${Math.round(expectedUse(target, now) * 100)}% expected by now, ` +
    `${Math.round(target.goal * 100)}% by ${clock}`;
  if (pace === "ahead") {
    return `helm: your team is ahead of its quota target (${figures}). ` +
      `Finish what you have, skip optional extras, start nothing new.`;
  }
  if (pace === "behind") {
    return `helm: your team is behind its quota target (${figures}): ` +
      `there is room. Finish your item properly (tests, a review), and ` +
      `don't cut corners.`;
  }
  return `helm: your team is back on pace with its quota target ` +
    `(${figures}). Carry on as you were.`;
}

/** What a deadline does at `now`, once each: wrap up, then hold. */
export function deadlineStep(
  deadline: SessionDeadline,
  now: number,
): "wrap" | "hold" | null {
  if (deadline.firedAt !== undefined) return null;
  if (now >= deadline.at) return "hold";
  if (
    deadline.wrappedAt === undefined &&
    now >= deadline.at - (deadline.wrapMs ?? WRAP_MS)
  ) {
    return "wrap";
  }
  return null;
}

/** The windows a family may be held at the reset of, soonest first. */
export const RESET_WINDOWS: readonly ResetWindow[] = ["five_hour", "seven_day"];

const WINDOW_MS: Record<ResetWindow, number> = {
  five_hour: 5 * 60 * MINUTE,
  seven_day: 7 * 24 * 60 * MINUTE,
};

export function isResetWindow(window: unknown): window is ResetWindow {
  return (RESET_WINDOWS as readonly unknown[]).includes(window);
}

/**
 * The next reset of `window` on `profile`, ms, by its usage figures. A
 * window whose reset has passed starts afresh at its next use, so its next
 * reset is a whole window from now at the soonest: that, until a figure
 * says. Null when the account has said nothing of that window.
 */
export function nextReset(
  limits: readonly ProfileLimit[],
  profile: string,
  window: ResetWindow,
  now: number,
): number | null {
  const limit = limits.find((each) =>
    each.profile === profile && each.window === window
  );
  if (!limit) return null;
  if (limit.resetsAt !== null && limit.resetsAt * 1000 > now) {
    return limit.resetsAt * 1000;
  }
  return now + WINDOW_MS[window];
}

/**
 * A deadline at the next reset of `window` on `profile` (null: the window
 * that resets soonest), `leadMs` before it. Null when no such reset is
 * known, or it is too near to hold before.
 */
export function resetDeadline(
  limits: readonly ProfileLimit[],
  profile: string,
  window: ResetWindow | null,
  now: number,
  options: {
    leadMs?: number;
    wrapMs?: number;
    setBy?: SessionDeadline["setBy"];
  } = {},
): SessionDeadline | null {
  const leadMs = options.leadMs ?? 0;
  const resets = (window ? [window] : RESET_WINDOWS).flatMap((each) => {
    const at = nextReset(limits, profile, each, now);
    return at === null ? [] : [{ window: each, at }];
  }).sort((a, b) => a.at - b.at);
  const soonest = resets[0];
  if (!soonest || soonest.at - leadMs <= now) return null;
  return {
    at: soonest.at - leadMs,
    reset: { window: soonest.window, leadMs },
    ...(options.wrapMs !== undefined ? { wrapMs: options.wrapMs } : {}),
    ...(options.setBy ? { setBy: options.setBy } : {}),
  };
}

/**
 * A reset deadline kept on the next reset of its window on `profile`, the
 * account its family runs on now: the deadline with `at` moved, or null
 * when it stands. Only before `at`: once that has come, a figure of the
 * next window is never taken for this one.
 */
export function trackReset(
  deadline: SessionDeadline,
  limits: readonly ProfileLimit[],
  profile: string,
  now: number,
): SessionDeadline | null {
  const reset = deadline.reset;
  if (!reset || deadline.firedAt !== undefined || now >= deadline.at) {
    return null;
  }
  const limit = limits.find((each) =>
    each.profile === profile && each.window === reset.window
  );
  if (!limit || limit.resetsAt === null || limit.resetsAt * 1000 <= now) {
    return null;
  }
  const at = limit.resetsAt * 1000 - reset.leadMs;
  if (Math.abs(at - deadline.at) < MINUTE) return null;
  const moved: SessionDeadline = { ...deadline, at };
  // Moved later than its wrap-up: told again when that comes.
  if (
    moved.wrappedAt !== undefined &&
    now < at - (deadline.wrapMs ?? WRAP_MS)
  ) {
    delete moved.wrappedAt;
  }
  return moved;
}

/** The words helm puts into a family's working turns before its deadline. */
export function wrapText(clock: string, atReset = false): string {
  return `helm: this session's time ends at ${clock}` +
    (atReset ? `, when its account's quota resets` : ``) +
    `, and helm stops it ` +
    `then. Wrap up now: commit what you have to its branch and push it, ` +
    `write down where you got to (update_dream, if this is a dream's ` +
    `work), start nothing new, and end with your report.`;
}

/**
 * What a team's queue does now: the starts to make (as many as room
 * allows), and those dropped because their deadline is too near to be
 * worth starting. `working`: its sessions at work now. `hold`: start
 * nothing now (quiet, an account that cannot take it, ahead of a target).
 */
export function pump(
  team: Team,
  working: number,
  now: number,
  hold = false,
): { start: TeamStart[]; drop: TeamStart[] } {
  const start: TeamStart[] = [];
  const drop: TeamStart[] = [];
  if (team.ended) return { start, drop: [...team.queue] };
  let room = hold || team.held ? 0 : Math.max(0, team.concurrent - working);
  for (const each of team.queue) {
    if (each.deadline !== null && each.deadline - now < QUEUE_LEAST_MS) {
      drop.push(each);
    } else if (room > 0) {
      start.push(each);
      room--;
    }
  }
  return { start, drop };
}

/** Kept in `session_teams`, one JSON row each. */
export class Teams {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS session_teams (
      id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      team TEXT NOT NULL
    )`);
  }

  put(team: Team): void {
    this.db.prepare(
      `INSERT INTO session_teams (id, created_at, team) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET team = excluded.team`,
    ).run(team.id, team.createdAt, JSON.stringify(team));
  }

  get(id: string): Team | undefined {
    const row = this.db.prepare("SELECT team FROM session_teams WHERE id = ?")
      .get(id);
    if (!row) return undefined;
    try {
      return JSON.parse(String(row.team)) as Team;
    } catch {
      return undefined;
    }
  }

  /** The newest first. */
  recent(limit = 50): Team[] {
    return this.db.prepare(
      "SELECT team FROM session_teams ORDER BY created_at DESC LIMIT ?",
    ).all(limit).flatMap((row) => {
      try {
        return [JSON.parse(String(row.team)) as Team];
      } catch {
        return [];
      }
    });
  }
}
