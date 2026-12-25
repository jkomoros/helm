/**
 * "Pause at reset" on the page (docs/session-groups.md §2): the resets a
 * session's account would hold it at, the menu items that set or clear it,
 * and the words its row shows while it stands or once it held. Pure.
 */

import type {
  ProfileLimit,
  ResetWindow,
  SessionDeadline,
} from "../host/types.ts";
import { nextReset, RESET_WINDOWS } from "../shared/reset-deadline.ts";
import type { MenuItem } from "./menu.ts";

/** A reset a session could be held at. */
export interface ResetChoice {
  window: ResetWindow;
  at: number;
}

interface Marked {
  parentId: string | null;
  archived: boolean;
  role: string | null;
  teamId?: string | null;
  deadline?: SessionDeadline | null;
}

const WINDOW_NAME: Record<ResetWindow, string> = {
  five_hour: "5-hour",
  seven_day: "Weekly",
};

/** The next reset of each window on `profile`, soonest first. */
export function resetChoices(
  limits: readonly ProfileLimit[],
  profile: string,
  now: number,
): ResetChoice[] {
  return RESET_WINDOWS.flatMap((window) => {
    const at = nextReset(limits, profile, window, now);
    return at === null ? [] : [{ window, at }];
  }).sort((a, b) => a.at - b.at);
}

/** How long until `at`, in a few characters: "40 m", "3 h 5 m". */
export function untilLabel(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  if (minutes < 60) return `${minutes} m`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${Math.round(hours / 24)} d`;
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} m`;
}

/**
 * What a root's row says of its reset deadline: while it stands, "until
 * reset" and how long; once it held, "paused at reset". Null for none, a
 * fixed deadline, or a team member, whose team row says it.
 */
export function resetMark(
  session: Marked,
  now: number,
  clock: (ms: number) => string,
): { text: string; title: string; held: boolean } | null {
  const deadline = session.deadline;
  if (!deadline?.reset || session.parentId !== null || session.teamId) {
    return null;
  }
  const name = WINDOW_NAME[deadline.reset.window].toLowerCase();
  if (deadline.firedAt !== undefined) {
    return {
      text: "paused at reset",
      title: `Held at ${clock(deadline.at)}, when its account's ${name} ` +
        `quota reset. Write to it to carry on.`,
      held: true,
    };
  }
  return {
    text: `until reset · ${untilLabel(deadline.at, now)}`,
    title: `Works on what is left of its account's ${name} window: told ` +
      `to wrap up before it resets, and held at ${clock(deadline.at)}.`,
    held: false,
  };
}

/**
 * A root's "Pause at reset" items: a choice of its account's resets, or,
 * while one stands, "Keep going after the reset". `set(null)` clears it.
 */
export function pauseAtResetItems(
  session: Marked,
  choices: readonly ResetChoice[],
  clock: (ms: number) => string,
  set: (window: ResetWindow | null) => void,
): MenuItem[] {
  if (
    session.parentId !== null || session.archived || session.teamId ||
    session.role === "claims"
  ) {
    return [];
  }
  const deadline = session.deadline;
  if (deadline && deadline.firedAt === undefined) {
    if (!deadline.reset) return [];
    return [{
      kind: "action",
      label: "Keep going after the reset",
      title: `It would be held at ${clock(deadline.at)}, when its ` +
        `account's quota resets. It carries on as usual instead.`,
      run: () => set(null),
    }];
  }
  if (choices.length === 0) {
    return [{
      kind: "action",
      label: "Pause when quota resets",
      disabled: true,
      title: "Its account has said nothing yet of when its quota resets.",
      run: () => {},
    }];
  }
  return [{
    kind: "submenu",
    label: "Pause when quota resets",
    items: choices.map(({ window, at }) => ({
      kind: "action",
      label: `${WINDOW_NAME[window]} reset · ${clock(at)}`,
      title: "It works on what is left of this window: helm tells it to " +
        "wrap up 15 minutes before the reset, and holds it and what it " +
        "started at the reset, until you write to it. It follows the " +
        "session to another account.",
      run: () => set(window),
    })),
  }];
}
