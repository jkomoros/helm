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
 *   ("apply by alice"), fires: the reply came another way;
 * - the user types the session a message that names the person ("alice
 *   says yes"): the reply, passed on in its own composer.
 *
 * Mark as done or Stop waiting on the draft's card end its wait as Sent
 * does, so they list it too; No reply needed takes it off.
 * An archived session lists none (the caller leaves it out).
 */

import { fromHuman, humanTyped, typedWords } from "./bus.ts";
import {
  AWAITING_REPLY_END_KIND,
  type AwaitingReply,
  type AwaitingReplyEnd,
  type EventRecord,
  type SendDraft,
  WAIT_END_KIND,
  WAIT_KIND,
  type WaitEndEvent,
  type WaitEvent,
  WAITING_ON_USER_KIND,
  type WaitingOnUserEvent,
} from "./types.ts";

/** A prompt to the session, the user's or anyone's. */
const PROMPT_KIND = "helm.prompt";

/** The kinds of event the list is read from. */
export const AWAITING_KINDS = [
  WAITING_ON_USER_KIND,
  WAIT_KIND,
  WAIT_END_KIND,
  AWAITING_REPLY_END_KIND,
  PROMPT_KIND,
];

/** Words that name no one: "the platform team" is named by "platform". */
const NOT_NAMES = new Set(["the", "and", "team", "folks", "via", "from"]);

/**
 * The word a summary or message names the person by: the first of their
 * name's ("William Wilk" by "william"), so "Slack" in "William (Slack)"
 * does not count.
 */
export function nameWord(to: string): string | null {
  return to.toLowerCase().split(/[^\p{L}\p{N}]+/u).find((word) =>
    word.length >= 3 && !NOT_NAMES.has(word)
  ) ?? null;
}

function mentions(text: string, to: string): boolean {
  const name = nameWord(to);
  return !!name &&
    text.toLowerCase().split(/[^\p{L}\p{N}]+/u).includes(name);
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
          if (end.why === "cleared" && fromHuman(end.issuedBy)) {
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
      case PROMPT_KIND: {
        if (!humanTyped(event)) break;
        const typed = typedWords(native);
        for (const each of [...sent]) {
          if (mentions(typed, each.to)) drop(each.seq);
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
