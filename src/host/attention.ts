/**
 * Whether a session has something for the human: new words since they last
 * looked (unread, the blue dot), or a question to them they have not answered
 * (the amber dot, the colour of everything else that waits on them).
 *
 * - Unread: its turn has ended and its own agent has written something after
 *   the point the human last had it open. Opening it on a visible page
 *   clears it; "Mark as unread" puts it back.
 * - Asks: its turn has ended on a question, and nobody has given it anything
 *   since. Seeing it does not clear it, as an answer is the task; replying
 *   does, and so does "Mark as done". A session another one started asks
 *   that one, not the human, so it never asks.
 *
 * Neither shows while it works, nor for an archived session or a claims
 * call.
 */

import type { AttentionState } from "./store.ts";
import type { StoredSession } from "./types.ts";

export interface Attention {
  unread: boolean;
  asks: boolean;
}

export function attentionOf(
  session: Pick<StoredSession, "status" | "archived" | "role" | "parentId">,
  state: AttentionState | undefined,
): Attention {
  const words = state?.lastWords;
  if (
    !state || !words || session.archived || session.role === "claims" ||
    session.status === "working"
  ) return { unread: false, asks: false };
  return {
    unread: words.seq > state.seenSeq,
    asks: session.parentId === null && words.seq > state.doneSeq &&
      state.lastPromptSeq < words.seq && asksUser(words.text),
  };
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;

/**
 * Whether an agent's message ends by asking something: its last paragraph
 * has a sentence that ends in a question mark. A closing list of choices
 * counts with the paragraph that leads into it. Code is not read.
 */
export function asksUser(text: string): boolean {
  const prose = text
    .replace(/```[\s\S]*?(?:```|$)/g, "\n\n")
    .replace(/`[^`\n]*`/g, "code");
  const paragraphs = prose.split(/\n\s*\n/).map((each) => each.trim())
    .filter((each) => each.length > 0);
  let last = paragraphs.at(-1);
  if (last === undefined) return false;
  const isList = (paragraph: string) =>
    paragraph.split("\n").every((line) => LIST_ITEM.test(line));
  if (isList(last) && paragraphs.length > 1) {
    last = `${paragraphs.at(-2)}\n${last}`;
  }
  return /\?+["'”’)\]*_]*(?:\s|$)/.test(last);
}
