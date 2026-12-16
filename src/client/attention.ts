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

/** What a dot's tooltip says of a tone the status label does not cover. */
export const TONE_LABEL: Partial<Record<RowTone, string>> = {
  asks: "Asks you something",
  unread: "Unread",
};
