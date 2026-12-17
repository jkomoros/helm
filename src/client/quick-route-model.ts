/**
 * The quick router's pure part (quick-route.ts draws it): the key that opens
 * it, and what ↵ can do with the router's answer.
 */

import type { ChordPress } from "./switch-rank.ts";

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
