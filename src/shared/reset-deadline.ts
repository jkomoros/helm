/**
 * A deadline at an account's quota reset ("pause at reset",
 * docs/session-groups.md §2): when a window of an account next resets, by
 * its usage figures, and a deadline kept on that reset as the figures move.
 * Pure, and shared: the host keeps deadlines with it, the page offers the
 * resets it would hold at.
 */

import type {
  ProfileLimit,
  ResetWindow,
  SessionDeadline,
} from "../host/types.ts";

const MINUTE = 60_000;

/** A deadline's family is told to wrap up this long before it. */
export const WRAP_MS = 15 * MINUTE;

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
