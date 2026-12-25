/**
 * The sessions this tab has viewed, in order, so `[` steps back to the one
 * before and `]` forward again: a browser's Back and Forward, for sessions
 * only. The browser's own Back also walks Overview/Chat switches, sub-agent
 * overlays and pages such as Claims; this walks sessions alone.
 *
 * Per tab (sessionStorage), so two tabs keep two trails, and a reload keeps
 * its own. Pure: the page stores and reads it.
 */

/** Where the trail is kept in sessionStorage. */
export const HISTORY_KEY = "helm.history";

/** At most this many sessions are kept; the oldest go first. */
export const HISTORY_CAP = 50;

export interface History {
  /** Viewed sessions, oldest first, no two neighbours the same. */
  ids: readonly string[];
  /** The index of the one shown now, or the one last shown. */
  at: number;
}

export const EMPTY_HISTORY: History = { ids: [], at: -1 };

/**
 * A session opened. Already where the trail stands (a step back or forward
 * that landed): nothing changes. Otherwise what lay ahead is dropped, as a
 * browser does, and it goes on the end.
 */
export function visit(history: History, id: string): History {
  if (history.ids[history.at] === id) return history;
  const ids = [...history.ids.slice(0, history.at + 1), id];
  const kept = ids.slice(-HISTORY_CAP);
  return { ids: kept, at: kept.length - 1 };
}

/**
 * One step back (or forward) from where the trail stands, past sessions
 * that cannot be opened now (gone, or archived) and past the one open now
 * (`current`), which can sit beside itself once a gone one between is
 * skipped. Back from a page that is no session (Claims, the list) returns
 * to the session last shown. Null when nothing is that way.
 */
export function stepHistory(
  history: History,
  forward: boolean,
  openable: (id: string) => boolean,
  current: string | null,
): { history: History; id: string } | null {
  const by = forward ? 1 : -1;
  for (
    let at = forward ? history.at + 1 : history.at;
    at >= 0 && at < history.ids.length;
    at += by
  ) {
    const id = history.ids[at];
    if (id !== current && openable(id)) {
      return { history: { ids: history.ids, at }, id };
    }
  }
  return null;
}

/** The trail as stored, or empty when nothing (or nonsense) is. */
export function parseHistory(stored: string | null): History {
  if (!stored) return EMPTY_HISTORY;
  try {
    const value = JSON.parse(stored);
    const ids = Array.isArray(value?.ids)
      ? value.ids.filter((id: unknown) => typeof id === "string").slice(
        -HISTORY_CAP,
      )
      : [];
    const at = Number.isInteger(value?.at)
      ? Math.min(Math.max(value.at, -1), ids.length - 1)
      : ids.length - 1;
    return { ids, at };
  } catch {
    return EMPTY_HISTORY;
  }
}

export function storeHistory(history: History): string {
  return JSON.stringify(history);
}
