/**
 * Reading a session's own turns out of its log: where each ends, and what the
 * agent said last in one. The bus reports a child's turn from here, and a
 * mark copies a turn's final message from here, so both mean the same thing
 * by "the final message".
 *
 * A session's own: a provider's sub-agent (a Codex thread a session started,
 * say) logs into the session with `parentToolUseId` set, and its turn ends
 * and words are not the session's.
 */

import { spokenText } from "./dialect.ts";
import type { Store } from "./store.ts";
import type { EventRecord } from "./types.ts";

/** Kinds that end a turn: the provider's result, or helm's record of a failure. */
export const TURN_END_KINDS = ["result", "helm.error"];

/**
 * A session's own events of the kinds given, newest first, from before
 * `before` back to after `after`, read a page at a time.
 */
export function* ownNewest(
  store: Pick<Store, "newestOfKinds">,
  sessionId: string,
  kinds: string[],
  before = Number.MAX_SAFE_INTEGER,
  after = 0,
): Generator<EventRecord> {
  // Most reads want the newest one; a page grows only as a read goes on.
  for (let below = before, size = 4;; size = Math.min(size * 4, 256)) {
    const page = store.newestOfKinds(sessionId, kinds, below, size);
    for (const event of page) {
      if (event.seq <= after) return;
      if (!event.parentToolUseId) yield event;
    }
    if (page.length < size) return;
    below = page.at(-1)!.seq;
  }
}

/** The seq of a session's own newest turn end before `before`, or 0. */
export function ownTurnEnd(
  store: Pick<Store, "newestOfKinds">,
  sessionId: string,
  before?: number,
): number {
  return ownNewest(store, sessionId, TURN_END_KINDS, before).next().value
    ?.seq ?? 0;
}

/** A message the agent said, as helm copied it, and where in the log it is. */
export interface SpokenMessage {
  text: string;
  /** The events it was read from: one, or the turn end that carries it. */
  from: number;
  to: number;
}

/**
 * The final message of the turn that ended at `ended`: what the turn end
 * itself carries (Claude's result), else the last whole message the agent
 * said in that turn, back to the turn end before it. Never a delta, a
 * thought or a sub-agent's words. Null for a turn that said nothing.
 */
export function turnSpoken(
  store: Pick<Store, "newestOfKinds" | "event">,
  sessionId: string,
  ended: number,
): SpokenMessage | null {
  const end = store.event(sessionId, ended);
  const carried = end ? spokenText(end.native)?.trim() : null;
  if (carried) return { text: carried, from: ended, to: ended };
  const began = ownTurnEnd(store, sessionId, ended);
  for (
    const event of ownNewest(store, sessionId, ["assistant"], ended, began)
  ) {
    const text = spokenText(event.native)?.trim();
    if (text) return { text, from: event.seq, to: event.seq };
  }
  return null;
}

/** The most messages of one turn the overview carries: its newest. */
export const TURN_SAID_MAX = 12;

/**
 * Everything the agent said in the turn that ended at `ended`, oldest first:
 * each whole message, the final one last (as `turnSpoken` gives it, so both
 * name the same event). With `ended` left out, the turn still running: what
 * it has said since the newest turn end. Never a delta, a thought or a
 * sub-agent's words. Empty for a turn that said nothing.
 *
 * Why not the final message alone: an agent often gives its answer, calls a
 * tool, and ends on a line about the tool. The answer is then not the final
 * message, and a reader shown only that never sees it.
 */
export function turnSaid(
  store: Pick<Store, "newestOfKinds" | "event">,
  sessionId: string,
  ended?: number,
): SpokenMessage[] {
  const began = ownTurnEnd(store, sessionId, ended);
  const said: SpokenMessage[] = [];
  for (
    const event of ownNewest(store, sessionId, ["assistant"], ended, began)
  ) {
    const text = spokenText(event.native)?.trim();
    if (text) said.unshift({ text, from: event.seq, to: event.seq });
    if (said.length >= TURN_SAID_MAX) break;
  }
  if (ended === undefined) return said;
  const final = turnSpoken(store, sessionId, ended);
  if (!final) return said;
  // The turn end carries the final message again: one of them, not both.
  if (final.to === ended && said.at(-1)?.text === final.text) said.pop();
  if (said.at(-1)?.to !== final.to) said.push(final);
  return said;
}
