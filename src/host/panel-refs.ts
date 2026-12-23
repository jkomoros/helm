/**
 * The media a panel's page names by path where it can be read without
 * running it (`docs/agent-panels.md`, Step 6), so helm can check them as the
 * agent gives the page, and refuse it with what is wrong before the user
 * sees a broken picture.
 *
 * What is looked at: the `media` and `image` of a <helm-choices> or
 * <helm-rank> item (and `<img>` in its `preview`), a <helm-media>'s `src`, a
 * literal `helm.media("...")`, and a plain path in the `src` or `poster` of
 * an <img>, <video>, <audio> or <source> in the markup, which the page's
 * bridge loads as media (`panel-page.ts`). A path built at run time, a
 * <helm-live> feed (its file may not be written yet) and anything in a
 * script but a literal helm.media are not: the page shows those in words
 * if they fail, and the agent is told (`mediaMissing` in `host.ts`).
 */

import { isAbsolute, join } from "node:path";
import { mediaRefusalText, refusePanelMedia } from "./panel-media.ts";

/** A path the page names, and whether it is the page's own (plain src). */
export interface MediaRef {
  path: string;
  /**
   * A plain `src` in markup: a relative one is taken from the page's own
   * directory, as a browser would, where the page is a file.
   */
  plain: boolean;
}

/** At most this many are checked: a page names a handful. */
const MAX_REFS = 64;

/**
 * Whether a plain `src` is a path helm loads as media, not an address:
 * no scheme (`data:`, `https:`), not `//host`, `#`, a helm route a script
 * made (`/panel-media/...`), or text a template fills in later. The same
 * test as the bridge's (`isPath` in `panel-page.ts`).
 */
export function isMediaPath(value: string): boolean {
  const text = value.trim();
  return text !== "" && !/^[a-z][a-z0-9+.-]*:/i.test(text) &&
    !text.startsWith("//") && !text.startsWith("#") &&
    !/^\/panel-[a-z]+\//.test(text) && !/[\s'"`<>{}+$\\]/.test(text);
}

const ENTITIES: Record<string, string> = {
  quot: '"',
  amp: "&",
  apos: "'",
  lt: "<",
  gt: ">",
  "#39": "'",
  "#34": '"',
};

function unescape(text: string): string {
  return text.replace(
    /&(quot|amp|apos|lt|gt|#39|#34);/g,
    (_, name) => ENTITIES[name],
  );
}

/** The value of `name` among a tag's attributes, unescaped. */
function attribute(attrs: string, name: string): string | undefined {
  const match = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    "i",
  ).exec(attrs);
  if (!match) return undefined;
  return unescape(match[1] ?? match[2] ?? match[3] ?? "");
}

/** A tag's attributes, quoted values whole: a `>` in one does not end it. */
const ATTRS = `((?:[^>"']|"[^"]*"|'[^']*')*)`;
const tag = (names: string) => new RegExp(`<(${names})\\b${ATTRS}>`, "gi");

/** Plain media paths in markup, scripts and styles left out. */
function markupRefs(markup: string, refs: MediaRef[]): void {
  for (
    const match of markup.matchAll(tag("img|video|audio|source"))
  ) {
    for (const name of ["src", "poster"]) {
      const value = attribute(match[2], name);
      if (value !== undefined && isMediaPath(value)) {
        refs.push({ path: value.trim(), plain: true });
      }
    }
  }
}

/** The items of a kit part's JSON attribute, or none. */
function items(text: string | undefined): unknown[] {
  if (text === undefined) return [];
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/** The media paths a page names where they can be read without running it. */
export function panelMediaRefs(html: string): MediaRef[] {
  const refs: MediaRef[] = [];
  // helm.media("...") with a literal: the one thing read inside a script.
  for (
    const match of html.matchAll(
      /helm\.media\(\s*(?:"([^"\\$`]+)"|'([^'\\$`]+)')\s*\)/g,
    )
  ) {
    refs.push({ path: match[1] ?? match[2], plain: false });
  }
  const markup = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, "");
  for (const match of markup.matchAll(tag("helm-choices|helm-rank"))) {
    const attrs = match[2];
    for (
      const each of [
        ...items(attribute(attrs, "options")),
        ...items(attribute(attrs, "items")),
      ]
    ) {
      if (!each || typeof each !== "object") continue;
      const item = each as Record<string, unknown>;
      for (const field of ["media", "image"]) {
        const value = item[field];
        if (typeof value === "string" && value.trim()) {
          refs.push({ path: value.trim(), plain: false });
        }
      }
      if (typeof item.preview === "string") markupRefs(item.preview, refs);
    }
  }
  for (const match of markup.matchAll(tag("helm-media"))) {
    const value = attribute(match[2], "src");
    if (value?.trim()) refs.push({ path: value.trim(), plain: false });
  }
  // What a kit part's attributes hold was read above, as its items.
  markupRefs(markup.replace(tag("helm-choices|helm-rank"), ""), refs);
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = `${ref.plain}\0${ref.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, MAX_REFS);
}

/** Where the page is a file: its directory, whole. */
export interface MediaCheckPlace {
  cwd: string;
  roots: string[];
  pageDir?: string;
}

/**
 * What is wrong with the media a page names, one line each, or none. A
 * plain src is taken from the page's directory where it is a file, as the
 * bridge takes it; every other path from the session's cwd.
 */
export async function checkPanelMedia(
  html: string,
  place: MediaCheckPlace,
): Promise<string[]> {
  const problems: string[] = [];
  for (const ref of panelMediaRefs(html)) {
    const path = ref.plain && place.pageDir && !isAbsolute(ref.path)
      ? join(place.pageDir, ref.path)
      : ref.path;
    const refusal = await refusePanelMedia(path, place.cwd, place.roots);
    if (refusal) {
      const named = ref.path === refusal.path ? "" : ` (named "${ref.path}")`;
      problems.push(`${mediaRefusalText(refusal)}${named}`);
    }
  }
  return problems;
}

/** The agent's refusal, for a page whose media would not load. */
export function mediaProblemsText(problems: string[], cwd: string): string {
  return `Not shown: ${
    problems.length === 1 ? "a file" : `${problems.length} files`
  } this page shows by path would not load, so the user would see a ` +
    `broken picture:\n${problems.map((line) => `- ${line}`).join("\n")}\n` +
    `A relative path is taken from your session's directory, ${cwd} ` +
    "(a plain <img src> in a page given by html_path, from that page's " +
    "own directory), not from where your shell has cd'd to: an absolute " +
    "path is surest. Only files under your session's directory or its " +
    "repository are served. Fix the paths and call again.";
}
