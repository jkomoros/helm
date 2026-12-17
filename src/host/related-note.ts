/**
 * helm's note on a new session's first prompt, naming sessions the
 * new-session form thought may own the same work (`rankSessions` in
 * `src/client/session-match.ts`), when the human started a new one anyway:
 * so its agent checks with them before doing the work twice.
 */

import type { StoredSession } from "./types.ts";

/** The most related sessions a start may name. */
export const MAX_RELATED = 3;

type Related = Pick<
  StoredSession,
  "id" | "title" | "status" | "cwd" | "updatedAt" | "archived"
>;

/**
 * The note, or "" when there is no session to name. `withTools` is whether
 * the new session has helm's bus tools; without them it can only be told.
 */
export function relatedNote(related: Related[], withTools: boolean): string {
  if (related.length === 0) return "";
  const lines = related.map((each) =>
    `- "${each.title}" (${each.id}; ${
      each.archived ? "archived" : each.status
    }; in ${each.cwd}; last active ${each.updatedAt})`
  );
  const archived = related.some((each) => each.archived);
  const advice = withTools
    ? "Before doing work that overlaps, read_session it to see what it " +
      "did; send_message it if you need what it knows; and if it owns this " +
      "task, propose_handoff to it rather than doing the work twice." +
      (archived
        ? " An archived session can still be read with read_session; " +
          "bringing it back is the user's call."
        : "")
    : "Before doing work that overlaps, tell the user, so they can say " +
      "which session should do it.";
  return `[helm's note, not the user's words: when the user started this ` +
    `session, helm noticed ${
      related.length === 1 ? "this session" : "these sessions"
    } may cover related work:\n${lines.join("\n")}\n${advice}]`;
}
