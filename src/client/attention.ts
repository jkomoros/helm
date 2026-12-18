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
import { plainInline } from "./inline-markdown.ts";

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
      if (session.awaits.send) {
        const { to, via } = session.awaits.send;
        return `Send to ${plainInline(to)} · ${plainInline(via)}`;
      }
      if (session.awaits.approve) {
        return session.awaits.approve.handoff
          ? `Hand off to ${
            clip(plainInline(session.awaits.approve.handoff.toTitle))
          }?`
          : session.awaits.approve.model
          ? `Switch to ${
            clip(plainInline(session.awaits.approve.model.label))
          }?`
          : session.awaits.approve.step
          ? `Waiting on you: ${clip(plainInline(session.awaits.approve.act))}`
          : session.awaits.approve.guessed
          ? "Waiting for your go"
          : `Approve: ${clip(plainInline(session.awaits.approve.act))}`;
      }
      return `Waiting on you: ${plainInline(session.awaits.action)}`;
    case "pitch":
      return "Pitch to approve";
    case "plan":
      return "Plan to approve";
    case "deadline":
      return `Nothing it waited on happened in ${session.awaits.days}d: ` +
        plainInline(session.awaits.summary);
    default:
      return session.question
        ? `Asks you: “${clip(plainInline(session.question))}”`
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
    & { parked?: boolean; wait?: { user: boolean } },
  /** How many of its acts are held. */
  held: number,
): boolean {
  if (session.archived || quiet(session)) return false;
  return held > 0 || session.overage === "held" || session.asks ||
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
    }
  >,
  /** How many of a session's acts are held. */
  heldOf: (id: string) => number,
): number {
  let count = 0;
  for (const session of sessions) {
    if (session.archived || quiet(session)) continue;
    // A change that shipped is good news, not a count; a CI failure is one.
    count += heldOf(session.id) + (session.asks ? 1 : 0) +
      (session.busVets ?? 0) + (lifecycleNeedsYou(session.lifecycle) ? 1 : 0);
  }
  return count;
}

/**
 * A group's rows with the parked ones moved to the bottom, each part in the
 * order it had. A session waiting on its own stays where it is.
 */
export function parkedLast<T extends { parked?: boolean }>(
  rows: readonly T[],
): T[] {
  return [
    ...rows.filter((row) => !row.parked),
    ...rows.filter((row) => row.parked),
  ];
}

/**
 * A waiting session's line on its row: "waiting: PR #812 merged · next
 * check 6p", or "· watching" when everything it waits on is seen at once.
 * While sessions or sub-agents under it work, that is what it says instead:
 * "waiting: PR #812 merged · 2 working below".
 */
export function waitLine(
  wait: {
    summary: string;
    next: string | null;
    owed?: string;
    problem?: string;
    limit?: {
      resumesAt: string;
      queued?: { position: number; held: string | null };
    };
  },
  now = Date.now(),
  /** How many under it are working. */
  working = 0,
): string {
  if (wait.limit) {
    const queued = wait.limit.queued;
    if (queued) {
      return `Paused by usage limit · queued #${queued.position}${
        queued.held ? " · held" : ""
      }`;
    }
    return wait.owed
      ? "Paused by usage limit · resuming"
      : `Paused by usage limit · resumes ~${
        clockShort(wait.limit.resumesAt, now)
      }`;
  }
  const summary = plainInline(wait.summary);
  if (wait.owed) return `waiting: ${summary} · woke, held`;
  if (working > 0) return `waiting: ${summary} · ${working} working below`;
  // What keeps helm from seeing it, such as a check failing: not silence.
  if (wait.problem) return `waiting: ${summary} · ${wait.problem}`;
  if (!wait.next) return `waiting: ${summary} · watching`;
  return `waiting: ${summary} · next check ${clockShort(wait.next, now)}`;
}

/** "6p", "6:30a", or "Thu 6p" beyond today. */
export function clockShort(iso: string, now = Date.now()): string {
  const date = new Date(iso);
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const time = `${hours % 12 === 0 ? 12 : hours % 12}${
    minutes ? `:${String(minutes).padStart(2, "0")}` : ""
  }${hours < 12 ? "a" : "p"}`;
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return time;
  const day = date.toLocaleDateString("en-US", { weekday: "short" });
  return `${day} ${time}`;
}
