/**
 * Answers the user has not yet acknowledged. When a turn ends that follows a
 * message the user typed, its final message is that message's answer, and
 * the overview keeps it as a card ("Answer to: …") until the user says they
 * have it: ✓ or ✕ on the card, which acknowledges that answer alone, or Got
 * all, every answer up to the newest (a `helm.answer.ack` event, appended
 * here). Answers accumulate: a new message of theirs acknowledges none.
 * The page also acks an answer the user has seen for a few seconds
 * (`src/client/seen.ts`), and one older than `ANSWER_MAX_AGE_MS` is no
 * longer open at all (`overview.ts`).
 *
 * Why: a session that also wakes on its own (a PR watcher, a bus message)
 * goes on to say other things, and the overview's latest reply then shows
 * those. The user came back to find their answer gone. The fold of this
 * lives in `OverviewFold` (`overview.ts`); this is only the event.
 */

import { fromHuman } from "./bus.ts";
import type { NewEvent } from "./store.ts";

export const ANSWER_ACK_KIND = "helm.answer.ack";

/** `native` of a `helm.answer.ack` event. */
export interface AnswerAck {
  /** The turn end whose final message answered the user. */
  answer: number;
  /**
   * This answer alone. Left out, every answer up to it: Got all, and every
   * ack from before answers accumulated.
   */
  only?: boolean;
  issuedBy: string;
  origin: { kind: "human"; issuedBy: string };
}

export class AnswerAckError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** The user says they have the answer the turn ending at `answer` gave. */
export function ackOf(
  answer: number,
  issuedBy: string,
  all = false,
): AnswerAck {
  if (!fromHuman(issuedBy)) {
    throw new AnswerAckError(
      "not-the-user",
      "Only the user acknowledges an answer.",
    );
  }
  return {
    answer,
    ...(all ? {} : { only: true }),
    issuedBy,
    origin: { kind: "human", issuedBy },
  };
}

export function answerAckEvent(native: AnswerAck): NewEvent {
  return {
    source: "helm",
    kind: ANSWER_ACK_KIND,
    role: "system",
    text: "Answer acknowledged",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}
