/**
 * What the Mac app asks before it lets macOS quit it for a restart, logout or
 * shutdown (or an ordinary ⌘Q): how many agents a quit would cut off mid-turn,
 * so it can hold the restart and ask, as the Claude desktop app does.
 *
 * A session counts if it is working or listening (left waiting on work it
 * started), whatever its provider: a restart of the Mac ends either. One
 * waiting on the user's answer does not; nothing of it runs.
 */

import type { SessionRecord } from "../host/types.ts";

export interface WorkingReport {
  /** Sessions a restart would cut off. */
  count: number;
  /** A few of their titles, newest first, for the alert to name. */
  titles: string[];
}

/** How many titles the report names at most. */
export const WORKING_TITLES = 3;

export function workingReport(
  sessions: readonly Pick<
    SessionRecord,
    "archived" | "status" | "title" | "updatedAt"
  >[],
): WorkingReport {
  const working = sessions
    .filter((session) =>
      !session.archived &&
      (session.status === "working" || session.status === "listening")
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    count: working.length,
    titles: working.slice(0, WORKING_TITLES).map((session) => session.title),
  };
}
