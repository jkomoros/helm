/**
 * When a mark has gone stale: what it says may no longer hold, so nothing in
 * it may read as something the user still owes. A stale mark folds to one
 * quiet line on the overview, and a descendant's stale pitch is not listed
 * in Needs you. A leaf, read by the host and the page alike.
 */

import type { OverviewMark } from "./types.ts";

/** Turns after its own that age any mark out. */
export const STALE_TURNS = 10;
/** Hours that age a mark out, once the session has moved past its turn. */
export const STALE_HOURS = 24;

/**
 * Why a mark the agent made is stale, or null while it is live. One the
 * user made is theirs to keep, and never goes stale.
 * - "replied": a report (any label but pitch or plan), and the user has
 *   typed to the session since its turn ended.
 * - "old": it is `STALE_TURNS` turns back, or the session has had a turn
 *   since and it is over `STALE_HOURS` old. The newest turn's mark never ages
 *   out by the clock alone: it is where the session stands. A pitch or plan
 *   waits on a decision, so it ages out only once the user has typed since:
 *   until then it still waits on them, as the sidebar says
 *   (`attention.ts`).
 */
export function markStale(
  mark: Pick<OverviewMark, "label" | "origin" | "turnsAgo" | "at"> & {
    repliedSince?: boolean;
  },
  now: number = Date.now(),
): "replied" | "old" | null {
  if (mark.origin !== "agent") return null;
  const decides = mark.label === "pitch" || mark.label === "plan";
  if (decides && !mark.repliedSince) return null;
  if (mark.turnsAgo >= STALE_TURNS) return "old";
  const age = now - Date.parse(mark.at);
  if (mark.turnsAgo >= 1 && age >= STALE_HOURS * 3_600_000) return "old";
  return !decides && mark.repliedSince ? "replied" : null;
}
