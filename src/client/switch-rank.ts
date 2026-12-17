/**
 * What the quick switcher (⌘K) lists for what the user typed: the pure
 * part, so it can be tested without a page. Every session is already on the
 * page, archived ones too, so nothing here asks the server.
 *
 * Each word typed must appear somewhere in a session: its title, directory,
 * repository, goal or id. Live sessions come first; archived ones (and those
 * started under one) only once the user pauses, below every live one. Within
 * each, a title that is the query, then one that starts with it, then one
 * with a word starting with it, then any other match; ties go to the most
 * lately active.
 */

/** The fields of a session the switcher reads. */
export interface Switchable {
  id: string;
  title: string;
  cwd: string;
  repoRoot: string;
  updatedAt: string;
  archived: boolean;
  parentId?: string | null;
  phase?: { goal?: string };
}

export interface SwitchHit<T extends Switchable> {
  session: T;
  /** Archived, or started under an archived session. */
  archived: boolean;
}

/** The switcher lists at most this many. */
export const SWITCH_LIMIT = 50;

/** How long typing must pause before archived sessions are listed. */
export const ARCHIVED_PAUSE_MS = 300;

/**
 * How well `title` matches the query: 0 exact, 1 prefix, 2 a word of it
 * starts with the query, 3 the query is in it, 4 not in the title at all.
 */
function titleRank(title: string, query: string): number {
  const text = title.toLowerCase();
  if (text === query) return 0;
  if (text.startsWith(query)) return 1;
  const at = text.indexOf(query);
  if (at < 0) return 4;
  // A word boundary anywhere it occurs, not just the first.
  for (let i = at; i >= 0; i = text.indexOf(query, i + 1)) {
    if (i === 0 || /[^\p{L}\p{N}]/u.test(text[i - 1])) return 2;
  }
  return 3;
}

/**
 * The sessions to list for `query`, best first. `withArchived` adds the
 * archived ones below the live; with an empty query, the live ones are
 * listed by activity alone.
 */
export function rankSessions<T extends Switchable>(
  sessions: readonly T[],
  query: string,
  withArchived: boolean,
  limit = SWITCH_LIMIT,
): SwitchHit<T>[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const archivedMemo = new Map<string, boolean>();
  const isArchived = (session: T): boolean => {
    const known = archivedMemo.get(session.id);
    if (known !== undefined) return known;
    // Bounded, in case stored links ever formed a loop.
    let result = false;
    let at: T | undefined = session;
    for (let depth = 0; at && depth < 16; depth++) {
      if (at.archived) {
        result = true;
        break;
      }
      at = at.parentId ? byId.get(at.parentId) : undefined;
    }
    archivedMemo.set(session.id, result);
    return result;
  };
  const phrase = query.trim().toLowerCase().replace(/\s+/g, " ");
  const words = phrase ? phrase.split(" ") : [];
  const scored: { hit: SwitchHit<T>; rank: number }[] = [];
  for (const session of sessions) {
    const archived = isArchived(session);
    if (archived && !withArchived) continue;
    if (words.length > 0) {
      const hay = [
        session.title,
        session.cwd,
        session.repoRoot,
        session.phase?.goal ?? "",
        session.id,
      ].join("\n").toLowerCase();
      if (!words.every((word) => hay.includes(word))) continue;
    }
    const rank = words.length === 0 ? 0 : titleRank(session.title, phrase);
    scored.push({ hit: { session, archived }, rank });
  }
  scored.sort((a, b) =>
    Number(a.hit.archived) - Number(b.hit.archived) || a.rank - b.rank ||
    b.hit.session.updatedAt.localeCompare(a.hit.session.updatedAt)
  );
  return scored.slice(0, limit).map((each) => each.hit);
}

/** The fields of a keydown `isSwitchKey` reads. */
export interface ChordPress {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** Whether a key opens the switcher: ⌘K on a Mac, Ctrl-K elsewhere. */
export function isSwitchKey(press: ChordPress, mac: boolean): boolean {
  const mod = mac ? press.metaKey && !press.ctrlKey : press.ctrlKey &&
    !press.metaKey;
  return mod && !press.altKey && !press.shiftKey &&
    (press.key.toLowerCase() === "k" || press.code === "KeyK");
}

/** The next row to select, wrapping round; -1 for an empty list. */
export function moveSelection(at: number, by: number, count: number): number {
  if (count === 0) return -1;
  return ((at + by) % count + count) % count;
}
