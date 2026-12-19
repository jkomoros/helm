/**
 * The quick router's pure part (quick-route.ts draws it): the key that opens
 * it, the sessions that match what is typed before anyone asks the router,
 * and what ↵ can do with the router's answer.
 */

import type { SessionRecord } from "../host/types.ts";
import { routeCandidates } from "../shared/session-match.ts";
import { type ChordPress, rankSessions } from "./switch-rank.ts";

/** The most sessions matched locally while typing. */
export const LOCAL_LIMIT = 5;

/** How long typing pauses before the local matches follow it. */
export const LOCAL_PAUSE_MS = 120;

/**
 * The sessions that match what is typed, on the page alone: no server, no
 * model. First the ⌘K switcher's match (every word in a session's title,
 * directory, repository, goal or id), which finds a session named by a few
 * words; if that finds none, as a sentence of news usually does, the word
 * overlap the router itself starts from (`routeCandidates`), the sessions
 * sharing a word with it. Links are left out: a pasted link alone matches
 * nothing, and ↵ asks the router as ever.
 */
export function localMatches(
  text: string,
  sessions: Iterable<SessionRecord>,
  now = Date.now(),
  limit = LOCAL_LIMIT,
): SessionRecord[] {
  const words = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ").trim();
  if (!words) return [];
  const all = [...sessions].filter((session) => session.role !== "claims");
  const named = rankSessions(all, words, true, limit);
  if (named.length > 0) return named.map((hit) => hit.session);
  return routeCandidates(words, all, now, limit)
    .filter((each) => each.score > 0)
    .map((each) => each.session);
}

/** The router's answer (route.ts), as the page reads it. */
export interface Routed {
  /** The news it was asked about, so an edit since shows it is stale. */
  text: string;
  /** "agent", or "words" when the word match stood in, and why. */
  via: string;
  why: string | null;
  picks: { sessionId: string; reason: string }[];
  proposed: { cwd: string | null; title: string; reason: string } | null;
}

/** One thing ↵ can do once the router has answered. */
export type RouteChoice =
  | { kind: "send"; sessionId: string; reason: string }
  | { kind: "new" }
  | { kind: "start" }
  | { kind: "edit" };

/**
 * What the answer offers, best first: each session to send to, then a new
 * session instead; or, when no session owns it, to start one or to put it
 * in the form to change first.
 */
export function routeChoices(routed: Routed): RouteChoice[] {
  if (routed.picks.length === 0) return [{ kind: "start" }, { kind: "edit" }];
  return [
    ...routed.picks.map((pick): RouteChoice => ({ kind: "send", ...pick })),
    { kind: "new" },
  ];
}

/**
 * Whether a key opens the quick router: ⌘J or ⌘N on a Mac, Ctrl-J off one.
 * A browser keeps ⌘N for a new window and never gives it to the page; the
 * Mac app's window does, so there it is the key.
 */
export function isRouteKey(press: ChordPress, mac: boolean): boolean {
  const mod = mac ? press.metaKey && !press.ctrlKey : press.ctrlKey &&
    !press.metaKey;
  if (!mod || press.altKey || press.shiftKey) return false;
  const key = press.key.toLowerCase();
  return key === "j" || press.code === "KeyJ" ||
    (mac && (key === "n" || press.code === "KeyN"));
}
