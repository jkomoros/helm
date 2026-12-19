/**
 * "Waiting on others": the messages an agent drafted for the user to send
 * (`ask_user_to_send`) that the user marked Sent, whose reply has not come
 * back yet. Once Sent took the draft out of Needs you, nothing said which
 * session waits on, say, alice's reply, so the user could not find where to
 * pass it on.
 *
 * Read from the append-only log alone, so drafts sent before this existed
 * list too:
 *
 * - `helm.waiting-on-user` with `send` is the draft. Its `helm.wait`
 *   follows it.
 * - That wait ending `cleared` by the user (Sent, or Mark as done, on its
 *   card) is the send. Any other end (the user spoke to it, a newer wait
 *   replaced it, the session was archived) is not: the draft was answered
 *   or dropped unsent.
 *
 * A sent one leaves the list when:
 * - `helm.awaiting-reply-end` names it: the user passed the reply on, or
 *   said none is needed;
 * - a newer one to the same person is sent from the same session;
 * - a wait the session parked after it, whose summary names the person
 *   ("apply by alice"), fires: the reply came another way.
 * An archived session lists none (the caller leaves it out).
 */

import {
  AWAITING_REPLY_END_KIND,
  type AwaitingReply,
  type AwaitingReplyEnd,
  type EventRecord,
  HELM_ISSUER,
  type SendDraft,
  WAIT_END_KIND,
  WAIT_KIND,
  type WaitEndEvent,
  type WaitEvent,
  WAITING_ON_USER_KIND,
  type WaitingOnUserEvent,
} from "./types.ts";

/** The kinds of event the list is read from. */
export const AWAITING_KINDS = [
  WAITING_ON_USER_KIND,
  WAIT_KIND,
  WAIT_END_KIND,
  AWAITING_REPLY_END_KIND,
];

/** Ended by the user's own press, not by helm or an agent. */
function byUser(issuedBy: string | undefined): boolean {
  return !!issuedBy && issuedBy !== HELM_ISSUER &&
    !issuedBy.startsWith("session:");
}

/** The words of a name a wait's summary may mention: "Alice B." → alice. */
function nameWords(to: string): string[] {
  return to.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) =>
    word.length >= 3
  );
}

function mentions(summary: string, to: string): boolean {
  const words = new Set(
    summary.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean),
  );
  return nameWords(to).some((word) => words.has(word));
}

/** The list, from a session's events of `AWAITING_KINDS`, oldest first. */
export function awaitingReplies(events: EventRecord[]): AwaitingReply[] {
  let pending: { seq: number; send: SendDraft; waitId?: string } | null = null;
  const sent: (AwaitingReply & { follow?: string })[] = [];
  const drop = (seq: number) => {
    const at = sent.findIndex((each) => each.seq === seq);
    if (at >= 0) sent.splice(at, 1);
  };
  for (const event of events) {
    const native = (event.native ?? {}) as Record<string, unknown>;
    switch (event.kind) {
      case WAITING_ON_USER_KIND: {
        const send = (native as unknown as WaitingOnUserEvent).send;
        pending = send ? { seq: event.seq, send } : null;
        break;
      }
      case WAIT_KIND: {
        const wait = native as unknown as WaitEvent;
        if (pending && !pending.waitId) pending.waitId = wait.id;
        else pending = null;
        for (const each of sent) {
          if (mentions(wait.summary ?? "", each.to)) each.follow = wait.id;
        }
        break;
      }
      case WAIT_END_KIND: {
        const end = native as unknown as WaitEndEvent;
        if (pending && pending.waitId === end.id) {
          if (end.why === "cleared" && byUser(end.issuedBy)) {
            const to = pending.send.to.toLowerCase();
            for (const each of [...sent]) {
              if (each.to.toLowerCase() === to) drop(each.seq);
            }
            sent.push({
              seq: pending.seq,
              to: pending.send.to,
              via: pending.send.via,
              message: pending.send.message,
              sentAt: event.ts,
            });
          }
          pending = null;
        }
        if (end.why === "fired") {
          for (const each of [...sent]) {
            if (each.follow === end.id) drop(each.seq);
          }
        }
        break;
      }
      case AWAITING_REPLY_END_KIND:
        drop((native as unknown as AwaitingReplyEnd).seq);
        break;
    }
  }
  return sent.map(({ follow: _, ...each }) => each);
}
