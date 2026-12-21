/**
 * Words of a step in helm's browser that an agent hands to the user
 * (`browser_hand_over`, docs/browser.md), shared by the host, its API and the
 * page so each says it the same way.
 */

/** What the agent is told when the user declines to take the browser over. */
export const DECLINED_HAND_OVER_TEXT =
  "Not now: I won't take the browser over for that step. Go on without it, " +
  "or ask me another way.";

/** A site as the user knows it: the host of a scheme-and-host origin. */
export function siteOf(origin: string | null): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).host || null;
  } catch {
    return null;
  }
}

/** The one line Needs you shows for a hand-over. */
export function handOverAction(origin: string | null, why: string): string {
  const site = siteOf(origin);
  return `Take over the browser${site ? ` on ${site}` : ""}: ${why}`;
}
