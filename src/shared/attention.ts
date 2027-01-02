/**
 * Pure attention predicates shared by the host (indicator, needs counts) and
 * the page, with zero DOM or UI library dependencies.
 */

import type { SessionRecord } from "../host/types.ts";

/**
 * Whether a session is quiet: parked by the user ("not now", see
 * docs/parking.md), or waiting on something of its own that is not the
 * user (docs/self-park.md). It stays in its group, dimmed, out of Needs
 * you, the tab's count and the chime.
 */
export function quiet(
  session: { parked?: boolean; wait?: { user: boolean } },
): boolean {
  return !!session.parked || (!!session.wait && !session.wait.user);
}

/**
 * Whether a change's notice waits on the human: a failure does, as a card
 * on the session's overview with Done; good news is a line on its row only.
 * Needs you and the overview both ask this, so neither lists what the
 * other does not.
 */
export function lifecycleNeedsYou(
  notice: { failed: boolean } | undefined,
): boolean {
  return notice?.failed === true;
}

/** What of a session's asks `asksOfYou` reads. */
export interface Asking {
  asks: boolean;
  answering?: number;
  approvals?: readonly {
    seq: number;
    approve: { act: string; options?: unknown };
  }[];
  awaits?: { kind: string; mark?: number; approve?: { act: string } };
}

/**
 * A session's asks as Needs you counts them. While the ball is in its
 * agent's court (`answering`: the user wrote to it since its newest
 * settled turn end), a pitch or plan or a decision card it asked before
 * that message waits on the answer, not on the user: it does not count,
 * in Needs you, the tab's count, the dashboard or the indicator. Its page
 * still shows it, fully answerable. Once its next turn ends, what still
 * stands counts again, amended or not. What it asks after their message
 * (a new card, a step outside helm) counts at once; a question its words
 * end on is always after it, as any prompt answers an older one.
 *
 * A standing Approve card still counts: a go on an act may be what the
 * agent waits on to answer, and a message about something else leaves it
 * standing. So do held acts (an AskUserQuestion holds the very turn that
 * would answer), usage credits, messages held for the user's yes and a
 * broken CI: `waitsOnYou` counts those apart from `asks`.
 */
export function asksOfYou<S extends Asking>(session: S): S {
  const since = session.answering;
  if (since === undefined || !session.asks) return session;
  const approvals = (session.approvals ?? []).filter((each) =>
    !each.approve.options || each.seq > since
  );
  const awaits = session.awaits;
  const mark = awaits?.kind === "pitch" || awaits?.kind === "plan"
    ? awaits.mark ?? 0
    : null;
  // What its newest ask is, beside the cards: a pitch or plan from before
  // the user's message waits on the answer; anything else is newer.
  // Its newest card stands for it when nothing else does.
  const newestCard = session.approvals?.at(-1);
  const card = !!newestCard && awaits?.kind === "action" &&
    awaits.approve?.act === newestCard.approve.act;
  const beside = mark === null ? !card : mark > since;
  if (beside && approvals.length === (session.approvals?.length ?? 0)) {
    return session;
  }
  if (beside) return { ...session, approvals };
  const newest = approvals.at(-1);
  if (!newest) return { ...session, asks: false, approvals };
  return {
    ...session,
    approvals,
    awaits: {
      kind: "action",
      action: `${
        newest.approve.options ? "Decide" : "Approve"
      }: ${newest.approve.act}`,
      approve: newest.approve,
    },
  };
}

/**
 * Whether a session waits on the human: a held act, usage credits, a
 * message held for their yes, a question its turn ended on, or a change
 * whose CI broke. An archived one does not, whatever it still holds: it is
 * out of "Needs you" and the tab's count, and what it holds shows again if
 * it is unarchived. Nor does a quiet one: parked, or waiting on something
 * else.
 */
export function waitsOnYou(
  session:
    & Pick<
      SessionRecord,
      "archived" | "asks" | "overage" | "busVets" | "burn" | "lifecycle"
    >
    & Partial<Pick<SessionRecord, "answering" | "approvals">>
    & { parked?: boolean; wait?: { user: boolean } },
  /** How many of its acts are held. */
  held: number,
): boolean {
  if (session.archived || quiet(session)) return false;
  return held > 0 || session.overage === "held" || asksOfYou(session).asks ||
    (session.busVets ?? 0) > 0 || session.burn !== undefined ||
    lifecycleNeedsYou(session.lifecycle);
}

/**
 * How many things wait on the human, for the tab's title and icon: held
 * acts, messages held for their yes, and questions. Archived and parked
 * sessions' are not counted.
 */
export function waitingCount(
  sessions: Iterable<
    & Pick<SessionRecord, "id" | "archived" | "asks" | "busVets">
    & {
      parked?: boolean;
      wait?: { user: boolean };
      lifecycle?: { failed: boolean };
      answering?: number;
      approvals?: Asking["approvals"];
      awaits?: Asking["awaits"];
    }
  >,
  /** How many of a session's acts are held. */
  heldOf: (id: string) => number,
): number {
  let count = 0;
  for (const each of sessions) {
    if (each.archived || quiet(each)) continue;
    const session = asksOfYou(each);
    // A change that shipped is good news, not a count; a CI failure is one.
    // Each standing Approve card counts: one answered leaves the others.
    count += heldOf(session.id) + (session.asks ? asksCount(session) : 0) +
      (session.busVets ?? 0) + (lifecycleNeedsYou(session.lifecycle) ? 1 : 0);
  }
  return count;
}

/**
 * How many things a session that asks waits on the user for: each of its
 * standing Approve cards, else one.
 */
export function asksCount(
  session: {
    approvals?: readonly unknown[];
    awaits?: { kind: string; approve?: unknown };
  },
): number {
  const cards = session.approvals?.length ?? 0;
  // Something else it waits on beside them (a draft to send, a step) is
  // one more; its newest card, shown as `awaits`, is not.
  const other = cards > 0 && session.awaits?.kind === "action" &&
    !session.awaits.approve;
  return Math.max(1, cards + (other ? 1 : 0));
}
