/**
 * Going from page to page in a live panel (`docs/agent-panels.md`, step
 * 11): a panel whose page is read from a file may show other .html files
 * under that file's directory, its root. The page only asks
 * (`helm.go(to)`, or a click on a relative link, which the bridge turns
 * into the same ask); helm's own page decides, and loads the next document
 * into the frame itself. The host checks every file again when it is asked
 * for (`panelPage` in `src/host/host.ts`): nothing here is the guard.
 *
 * A page is named by its path from the root, then any query and fragment:
 * `docs/part-2.html?v=3#totals`. Where the human has been is kept by the
 * tab, like any unsent input (`drafts.ts`), so a reload, or a restart of
 * helm, shows the page they were on.
 */

import type { OpenPanel } from "../host/types.ts";

/** How many pages back a panel remembers. */
export const PANEL_NAV_MAX = 50;
const PAGE_MAX = 2000;

/** The draft key of where the human has gone in a panel: a JSON list. */
export const panelNav = (panelId: string) => `panel:${panelId}:nav`;

/** The pages gone to from the entry page, oldest first; the last is shown. */
export function navStack(draft: string | boolean | undefined): string[] {
  if (typeof draft !== "string") return [];
  try {
    const stack: unknown = JSON.parse(draft);
    return Array.isArray(stack) &&
        stack.every((page) => typeof page === "string")
      ? stack
      : [];
  } catch {
    return [];
  }
}

/** A control character or a backslash: in no page's name. */
const unsafe = (text: string) =>
  [...text].some((char) => char < " " || char === "\\");

const PARTS = /^([^?#]*)(\?[^#]*)?(#.*)?$/s;

/** A page's path from the root, less its query and fragment. */
export function pagePath(page: string): string {
  return PARTS.exec(page)![1];
}

/**
 * The page `to` names, asked for from the page `current`: a path taken
 * from the current page's directory, or from the root when it starts with
 * `/`, with a query and a fragment of its own. Undefined for anything that
 * is not an .html page under the root: another site, a way out by `..`.
 * `entry` is the panel's own page, which may be gone back to by name
 * whatever it is called.
 */
export function resolvePanelPage(
  current: string,
  to: string,
  entry: string,
): string | undefined {
  if (to.length > PAGE_MAX || unsafe(to)) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(to) || to.startsWith("//")) return undefined;
  const [, path, query = "", hash = ""] = PARTS.exec(to)!;
  const [, here, hereQuery = ""] = PARTS.exec(current)!;
  // A fragment alone, or a query alone, stays on the page.
  if (path === "") return here + (query || (hash ? hereQuery : "")) + hash;
  const segments = path.startsWith("/") ? [] : here.split("/").slice(0, -1);
  for (const raw of path.split("/")) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return undefined;
    }
    if (segment === "" || segment === ".") continue;
    if (unsafe(segment) || /[/?#]/.test(segment)) return undefined;
    if (segment === "..") {
      if (segments.length === 0) return undefined;
      segments.pop();
    } else segments.push(segment);
  }
  const next = segments.join("/");
  if (next !== entry && !next.endsWith(".html")) return undefined;
  const page = next + query + hash;
  return page.length > PAGE_MAX ? undefined : page;
}

/** The page a panel's frame shows: the last gone to, else its entry page. */
export function currentPage(
  panel: OpenPanel,
  stack: string[],
): string | undefined {
  return panel.live?.entry === undefined
    ? undefined
    : stack.at(-1) ?? panel.live.entry;
}

/**
 * The address of a panel's frame. A live panel's page is asked for by its
 * path, so that its own query and fragment are the address's, for its
 * script to read (`location.search`); any other panel has one page.
 * `reloads` counts the times helm's page loaded the frame again, and makes
 * the address new each time: the same address set again is no load at all
 * when it ends in a fragment. The server reads neither it nor the revision.
 */
export function panelFrameSrc(
  panel: OpenPanel,
  page?: string,
  reloads = 0,
): string {
  const id = encodeURIComponent(panel.id);
  const turn = reloads > 0 ? `${panel.revision}.${reloads}` : panel.revision;
  if (page === undefined) return `/panel/${id}?r=${turn}`;
  const [, path, query = "", hash = ""] = PARTS.exec(page)!;
  return `/panel/${id}/${turn}/${
    path.split("/").map(encodeURIComponent).join("/")
  }${query}${hash}`;
}

/**
 * What tells one page's saved state (`helm.save`) from another's: nothing
 * for the entry page as first shown, so its state is the panel's as before;
 * else the page and its query, since one generated page shows many things.
 */
export function pageStateKey(panel: OpenPanel, page?: string): string {
  if (page === undefined) return "";
  const [, path, query = ""] = PARTS.exec(page)!;
  return path + query === panel.live?.entry ? "" : path + query;
}
