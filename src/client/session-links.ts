/**
 * Agents name other sessions in what they write: `the card in "Fix the
 * login form"`, `archive the "Docs pass" session`, a session's id. The user
 * expects each to open that session, as a link would. This finds those
 * references in a run of text, against the sessions the page knows, so
 * `markdown.ts` can make them links to the session's place (`#/s/<id>`),
 * which opens in the page, not a new tab. A pull request named in full
 * (`owner/repo#12`) links to GitHub as well.
 *
 * Only exact matches link: a quoted title that is some session's title
 * (whitespace aside, case kept), an id or an id's prefix of at least eight
 * characters that is one session's alone. An ordinary quoted phrase is left
 * as words. Agents are also told to link a session themselves
 * (`src/host/bus.ts`), which `sessionHref` reads.
 *
 * Pure, with no DOM, so it is tested on its own (`session_links_test.ts`).
 */

/** What the page knows of a session, to link it and say where it stands. */
export interface LinkedSession {
  id: string;
  title: string;
  status: string;
  archived?: boolean;
}

export interface SessionDirectory {
  byId: Map<string, LinkedSession>;
  /** Normalised title to the sessions with it. */
  byTitle: Map<string, LinkedSession[]>;
  /** Changes when an id or title does, so rendered markdown is redone. */
  signature: string;
}

const normalise = (text: string) => text.replace(/\s+/g, " ").trim();

export function sessionDirectory(
  sessions: Iterable<LinkedSession>,
): SessionDirectory {
  const byId = new Map<string, LinkedSession>();
  const byTitle = new Map<string, LinkedSession[]>();
  const parts: string[] = [];
  for (const session of sessions) {
    byId.set(session.id, session);
    const title = normalise(session.title);
    parts.push(`${session.id}\u0000${title}\u0000${session.archived ? 1 : 0}`);
    // Too short to be anything but an ordinary word in quotes.
    if (title.length < 3) continue;
    byTitle.set(title, [...byTitle.get(title) ?? [], session]);
  }
  return { byId, byTitle, signature: parts.sort().join("\u0001") };
}

/** A reference found: the text from `start` to `end` links to `href`. */
export interface SessionRef {
  start: number;
  end: number;
  href: string;
  /** The session it opens; left out for a pull request. */
  session?: string;
}

/** The page's place for a session. */
export const sessionPlace = (id: string) => `#/s/${id}`;

/**
 * The session a link's address opens, when it is helm's place for one:
 * `#/s/<id>`, `/#/s/<id>` or `/s/<id>`, on this page or another helm's.
 */
export function sessionHref(href: string): string | null {
  const match = href.trim().match(
    /^(?:https?:\/\/[^/#]+)?(?:\/?#\/s\/|\/s\/)([\w-]+)\/?$/,
  );
  return match?.[1] ?? null;
}

/** The one session a quoted title names, or null. */
function byTitle(dir: SessionDirectory, text: string): LinkedSession | null {
  const all = dir.byTitle.get(normalise(text));
  if (!all?.length) return null;
  if (all.length === 1) return all[0];
  // Of two with the same title, the live one is the one meant.
  const live = all.filter((session) => !session.archived);
  return live.length === 1 ? live[0] : null;
}

/** The one session an id or a prefix of one names, or null. */
function byId(dir: SessionDirectory, token: string): LinkedSession | null {
  const exact = dir.byId.get(token);
  if (exact) return exact;
  const lower = token.toLowerCase();
  let found: LinkedSession | null = null;
  for (const [id, session] of dir.byId) {
    if (!id.toLowerCase().startsWith(lower)) continue;
    if (found) return null;
    found = session;
  }
  return found;
}

// A title in double quotes, straight or curly, or in curly single quotes
// (straight single quotes are too often apostrophes).
const QUOTED = /["“]([^"“”\n]+)["”]|‘([^‘’\n]+)’/g;
// An id, whole or cut short: eight hex digits at least, then any more of the
// id's dashed groups, standing alone.
const ID = /(?<![\w-])[0-9a-f]{8}(?:-[0-9a-f]{1,12}){0,4}(?![\w-])/gi;
// `owner/repo#12`, not inside a path or an address.
const PULL = /(?<![\w./#-])([A-Za-z0-9][\w-]*)\/([\w.-]+)#(\d+)(?!\w)/g;

/** The references in `text`, in order, none overlapping. */
export function sessionRefs(text: string, dir: SessionDirectory): SessionRef[] {
  const found: SessionRef[] = [];
  if (dir.byId.size) {
    for (const match of text.matchAll(QUOTED)) {
      const inner = match[1] ?? match[2];
      const session = byTitle(dir, inner);
      if (!session) continue;
      // The title links; its quotes stay words around it.
      const start = match.index! + 1;
      found.push({
        start,
        end: start + inner.length,
        href: sessionPlace(session.id),
        session: session.id,
      });
    }
    for (const match of text.matchAll(ID)) {
      const session = byId(dir, match[0]);
      if (!session) continue;
      found.push({
        start: match.index!,
        end: match.index! + match[0].length,
        href: sessionPlace(session.id),
        session: session.id,
      });
    }
  }
  for (const match of text.matchAll(PULL)) {
    const [whole, owner, repo, number] = match;
    found.push({
      start: match.index!,
      end: match.index! + whole.length,
      href: `https://github.com/${owner}/${repo}/pull/${number}`,
    });
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: SessionRef[] = [];
  for (const ref of found) {
    const last = kept.at(-1);
    if (last && ref.start < last.end) continue;
    kept.push(ref);
  }
  return kept;
}

/** The tooltip of a link to a session: its title and where it stands. */
export function sessionTooltip(session: LinkedSession): string {
  return `${session.title} · ${session.archived ? "archived" : session.status}`;
}
