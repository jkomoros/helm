/**
 * A session's family, for the strip at the top of its overview: where it
 * sits (the sessions above it, root first), who else its parent started, and
 * whom it started. The user loses track of whether a session is a sub-agent
 * and how to reach its parent and siblings; Needs you names only the root,
 * and the tree is folded. The strip answers that on every overview, one tap
 * from each relative.
 *
 * Pure: it reads the sessions the page has and nothing else, so the page can
 * draw it on every render.
 */

/** What the strip needs of a session. */
export interface FamilySession {
  id: string;
  title: string;
  parentId: string | null;
  archived: boolean;
  /** ISO time: sorts as text. */
  createdAt: string;
  teamId?: string | null;
  /**
   * A session of the user's own that another started (a top-level
   * proposal) or that the user took over from one.
   */
  startedFrom?: { sessionId: string; title: string };
}

/** The team a root session is in, drawn as a pseudo-parent. */
export interface FamilyTeam {
  id: string;
  title: string;
}

export interface Family<S extends FamilySession = FamilySession> {
  /** The sessions above, root first, archived ones too: the real lineage. */
  ancestors: S[];
  /**
   * The team the family's root is in (docs/session-groups.md), above the
   * root: a team's roots are listed under one row in the sidebar.
   */
  team: FamilyTeam | null;
  /**
   * The others its parent started (or, for a team's root, the team's other
   * roots), oldest first, live ones only.
   */
  siblings: S[];
  /** Siblings the user archived: folded behind "N archived". */
  archivedSiblings: S[];
  /** The sessions it started, oldest first, live ones only. */
  children: S[];
  archivedChildren: S[];
}

/** How far up the strip walks: a cycle in bad data must not hang the page. */
const MAX_DEPTH = 16;

/**
 * The family of `id`, or null when there is none to show: a root the user
 * started, in no team, with no live session under it.
 */
export function familyOf<S extends FamilySession>(
  id: string,
  sessions: ReadonlyMap<string, S>,
  teams: readonly FamilyTeam[] = [],
): Family<S> | null {
  const self = sessions.get(id);
  if (!self) return null;
  const ancestors: S[] = [];
  const seen = new Set([id]);
  for (
    let at = self.parentId;
    at && !seen.has(at) && ancestors.length < MAX_DEPTH;
  ) {
    const parent = sessions.get(at);
    if (!parent) break;
    seen.add(at);
    ancestors.unshift(parent);
    at = parent.parentId;
  }
  const root = ancestors[0] ?? self;
  const team = (root.teamId && teams.find((one) => one.id === root.teamId)) ||
    null;
  const byAge = (a: S, b: S) => a.createdAt.localeCompare(b.createdAt);
  const all = [...sessions.values()];
  // A child of a parent the page does not have is a root for the strip:
  // its siblings cannot be known.
  const parentKnown = !!self.parentId && sessions.has(self.parentId);
  const kin = parentKnown
    ? all.filter((one) => one.id !== id && one.parentId === self.parentId)
    : !self.parentId && team
    ? all.filter((one) =>
      one.id !== id && !one.parentId && one.teamId === team.id
    )
    : [];
  const started = all.filter((one) => one.parentId === id);
  const family: Family<S> = {
    ancestors,
    team: team ? { id: team.id, title: team.title } : null,
    siblings: kin.filter((one) => !one.archived).sort(byAge),
    archivedSiblings: kin.filter((one) => one.archived).sort(byAge),
    children: started.filter((one) => !one.archived).sort(byAge),
    archivedChildren: started.filter((one) => one.archived).sort(byAge),
  };
  // Archived children alone are no reason for a strip: they are history.
  const empty = ancestors.length === 0 && !family.team &&
    !self.startedFrom && family.siblings.length === 0 &&
    family.children.length === 0;
  return empty ? null : family;
}

/** Past this many, a row of chips folds the rest to "+N more". */
export const CHIPS_SHOWN = 6;
