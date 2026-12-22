/**
 * A live panel's page that refreshes itself (`docs/agent-panels.md`, step
 * 12). A panel read from a file shows what the file held when its page was
 * loaded. While such a page is in front, helm's own page asks the server,
 * every `PANEL_CHECK_MS` and when the tab is looked at again, what it would
 * serve now (`panel-check`), and compares the answer's tag with the tag of
 * what the frame loaded (`pageTag` in `src/web/panel-page.ts`). Nothing
 * watches a file, and nothing is asked while no page shows the panel.
 *
 * What is decided here, apart from the asking, so it can be tested: whether
 * a page that is no longer current is loaded again at once, or left as it
 * is with helm's own "Reload" beside it (`refreshPlan`). A reload never
 * takes the user's work: not while they have an answer they have not sent,
 * words in helm's box, or the page says they are busy in it.
 */

import type { ShownOffer } from "./panel-offer.ts";

/** How often a page in front asks whether its panel's file changed. */
export const PANEL_CHECK_MS = 4000;

/** A tag is a short word of the server's; anything else is not one. */
export function readTag(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w-]{1,64}$/.test(value)
    ? value
    : undefined;
}

/** What tells one page of one panel from another, for what is kept of it. */
export const refreshKey = (panelId: string, page: string | undefined) =>
  `${panelId}\n${page ?? ""}`;

export interface RefreshFacts {
  /** The tag of what the frame loaded, if its page said. */
  loaded: string | undefined;
  /** The tag of what the server would serve now; none if it serves none. */
  current: string | undefined;
  /** The page says the user is busy in it: typing, playing, or its own word. */
  busy: boolean;
  /** What the page offers to send, as helm shows it. */
  offer: ShownOffer | null;
  /** The words in helm's own box beside the panel. */
  words: string;
  /** The tag helm last reloaded this page for by itself. */
  reloadedFor: string | undefined;
}

/**
 * What to do with a frame, given what the server would serve now:
 * "current" when it shows that already (or nothing can be told), "reload"
 * to load it again now, "ask" to leave it and offer helm's Reload.
 *
 * An answer ready to send and not yet sent is the user's, and a new page
 * under it would change what their Send means; one that is not ready yet
 * is held for by the page's own word that it was edited (`busy`). A page
 * that still names
 * an older tag after helm reloaded it for this one is not reloaded again,
 * so no page can keep its frame loading for ever.
 */
export function refreshPlan(facts: RefreshFacts): "current" | "reload" | "ask" {
  const { loaded, current } = facts;
  if (loaded === undefined || current === undefined || loaded === current) {
    return "current";
  }
  const offer = facts.offer;
  // An auto page's value is unsent until it has gone, or is the agent's own.
  const unsent = offer === null
    ? false
    : offer.auto
    ? offer.auto !== "sent" && offer.auto !== "agent"
    : !offer.sent && offer.offer.data !== undefined && !offer.offer.missing;
  if (facts.busy || unsent || facts.words.trim() !== "") return "ask";
  return facts.reloadedFor === current ? "ask" : "reload";
}
