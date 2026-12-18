/**
 * A pitch or plan asked twice: marked by a session, then passed on by an
 * ancestor of it, which summed it up in its own report and ended asking the
 * same thing ("should slices 1 and 2 go ahead?"). Agents are told not to
 * relay a child's pitch, and still do. Two rows in Needs you for one
 * decision is noise, and the ancestor's goes stale the moment the child
 * marks a new version.
 *
 * So while a session below has a pitch or plan open, an ancestor's ask by
 * its turn's end (a question, its own pitch or plan, a guessed go) is taken
 * to be that one, and folds into it: Needs you lists the descendant's row
 * alone, "also asked by" the ancestor. Its timing is not checked: open at
 * once is the rule, so a pitch marked after the ancestor asked folds it too.
 * A wrong fold costs the ancestor its row, not its card: its overview still
 * shows what it asked, and the user's answer to either resolves both
 * (`AgentHost`'s relays).
 *
 * What an ancestor asks by a tool (a held question, an approval, a message
 * to send) is its own, and never folds.
 *
 * Pure, for the host and the page alike.
 */

export interface AskingMember {
  id: string;
  parentId: string | null;
  archived: boolean;
  asks: boolean;
  awaits?: { kind: string; approve?: { guessed?: boolean } };
  parked?: boolean;
  wait?: { user: boolean };
}

/** An open pitch or plan the user is to decide on, in view. */
export function decides(member: AskingMember): boolean {
  return !member.archived && !member.parked &&
    !(member.wait && !member.wait.user) && member.asks &&
    (member.awaits?.kind === "pitch" || member.awaits?.kind === "plan");
}

/** An ask by a turn's end that could be one passed on from below. */
function relays(member: AskingMember): boolean {
  if (member.archived || !member.asks) return false;
  const awaits = member.awaits;
  return awaits === undefined || awaits.kind === "pitch" ||
    awaits.kind === "plan" ||
    (awaits.kind === "action" && awaits.approve?.guessed === true);
}

/**
 * Each session whose ask folds into a descendant's open pitch or plan, with
 * that descendant: the deepest one deciding, so a chain of relays folds
 * into the one that marked it first.
 */
export function foldedAsks(
  members: Iterable<AskingMember>,
): Map<string, string> {
  const all = [...members];
  const children = new Map<string, AskingMember[]>();
  for (const member of all) {
    if (member.parentId === null) continue;
    children.set(member.parentId, [
      ...(children.get(member.parentId) ?? []),
      member,
    ]);
  }
  // The deepest deciding session at or below `id`, if any.
  const seen = new Set<string>();
  const deepest = (member: AskingMember): string | null => {
    if (seen.has(member.id)) return null;
    seen.add(member.id);
    try {
      for (const child of children.get(member.id) ?? []) {
        const below = deepest(child);
        if (below) return below;
      }
      return decides(member) ? member.id : null;
    } finally {
      seen.delete(member.id);
    }
  };
  const folds = new Map<string, string>();
  for (const member of all) {
    if (!relays(member)) continue;
    for (const child of children.get(member.id) ?? []) {
      const into = deepest(child);
      if (into) {
        folds.set(member.id, into);
        break;
      }
    }
  }
  return folds;
}
