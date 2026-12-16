/**
 * The colour of a session's dot in the sidebar. What waits on the human
 * comes first, in amber: a held act, usage credits, or a question its turn
 * ended on (`asks`). Then an error, in red. Then new words since they last
 * looked (`unread`), in blue. Then what it is doing: working, listening,
 * idle.
 *
 * The session open on a visible page is being read, so it shows no blue;
 * an unanswered question stays amber there too, as answering is the task.
 */

import type { SessionRecord, SessionStatus } from "../host/types.ts";

export type RowTone = SessionStatus | "asks" | "unread";

export function rowTone(
  session: Pick<SessionRecord, "status" | "unread" | "asks">,
  /** It waits on the human for a held act or usage credits. */
  needs: boolean,
  /** It is open on a page that can be seen. */
  looking = false,
): RowTone {
  if (needs || session.status === "waiting") return "waiting";
  if (session.asks) return "asks";
  if (session.status === "error") return "error";
  if (session.unread && !looking) return "unread";
  return session.status;
}

/**
 * What a session that waits on the human waits on, in a few words, for its
 * row and tooltip: a question, an action outside helm, or a pitch or plan
 * to decide on. Null when it waits on nothing of the kind.
 */
export function asksLabel(
  session: Pick<SessionRecord, "asks" | "awaits" | "question">,
): string | null {
  if (!session.asks) return null;
  switch (session.awaits?.kind) {
    case "action":
      return `Waiting on you: ${session.awaits.action.replaceAll("`", "")}`;
    case "pitch":
      return "Pitch to approve";
    case "plan":
      return "Plan to approve";
    default:
      return session.question
        ? `Asks you: “${clip(session.question)}”`
        : "Asks you something";
  }
}

function clip(text: string, length = 140): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/** What a dot's tooltip says of a tone the status label does not cover. */
export const TONE_LABEL: Partial<Record<RowTone, string>> = {
  asks: "Asks you something",
  unread: "Unread",
};

/**
 * Whether a session waits on the human: a held act, usage credits, a
 * message held for their yes, or a question its turn ended on. An archived
 * one does not, whatever it still holds: it is out of "Needs you" and the
 * tab's count, and what it holds shows again if it is unarchived. Nor does
 * a parked one: the user said "not now" (see docs/parking.md).
 */
export function waitsOnYou(
  session:
    & Pick<
      SessionRecord,
      "archived" | "asks" | "overage" | "busVets" | "burn" | "lifecycle"
    >
    & { parked?: boolean },
  /** How many of its acts are held. */
  held: number,
): boolean {
  if (session.archived || session.parked) return false;
  return held > 0 || session.overage === "held" || session.asks ||
    (session.busVets ?? 0) > 0 || session.burn !== undefined ||
    session.lifecycle !== undefined;
}

/**
 * How many things wait on the human, for the tab's title and icon: held
 * acts, messages held for their yes, and questions. Archived and parked
 * sessions' are not counted.
 */
export function waitingCount(
  sessions: Iterable<
    & Pick<SessionRecord, "id" | "archived" | "asks" | "busVets">
    & { parked?: boolean; lifecycle?: { failed: boolean } }
  >,
  /** How many of a session's acts are held. */
  heldOf: (id: string) => number,
): number {
  let count = 0;
  for (const session of sessions) {
    if (session.archived || session.parked) continue;
    // A change that shipped is good news, not a count; a CI failure is one.
    count += heldOf(session.id) + (session.asks ? 1 : 0) +
      (session.busVets ?? 0) + (session.lifecycle?.failed ? 1 : 0);
  }
  return count;
}

/**
 * A group's rows with the parked ones moved to the bottom, each part in the
 * order it had.
 */
export function parkedLast<T extends { parked?: boolean }>(
  rows: readonly T[],
): T[] {
  return [
    ...rows.filter((row) => !row.parked),
    ...rows.filter((row) => row.parked),
  ];
}
