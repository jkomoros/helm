/**
 * A question asked twice: by a session of a family to the user, and again by
 * an ancestor of it that passed it on. Once the user answers either, the
 * other is stale, and helm resolves it with that answer, so no session goes
 * on showing a question the user already answered.
 *
 * helm links them when the ancestor asks, while the one below has a question
 * of its own open for the user: an `AskUserQuestion` (or panel) the ancestor
 * holds, or the turn it ended asking. It cannot tell whether the two are the
 * same question, so it takes them to be: a wrong link costs the ancestor one
 * withdrawn question, which helm tells it to ask again if it was another.
 *
 * - The user answers the one below: the ancestor's held question is
 *   withdrawn, its agent told the answer, and the question its turn ended
 *   on is done.
 * - The user answers the ancestor's held question: the one below has its
 *   held questions withdrawn with the answer, its pitch or plan taken off
 *   the overview, and its question done.
 *
 * Links live in memory only: a held act does not outlast helm, and a turn's
 * question left open by a restart is the one case it does not heal.
 */

export interface RelayLink {
  /** The ancestor that asked again. */
  parentId: string;
  /** The session below whose question was open when it did. */
  childId: string;
  /** The ancestor's held act that asked, or null for its turn's last words. */
  actId: string | null;
}

export class Relays {
  #links: RelayLink[] = [];

  /**
   * `parentId` asked, with the held act `actId` or by ending its turn, while
   * each of `childIds` had a question open. A turn's link replaces the one
   * its turn before made: only its newest words ask.
   */
  link(parentId: string, childIds: string[], actId: string | null): void {
    if (actId === null) {
      this.#links = this.#links.filter((each) =>
        each.parentId !== parentId || each.actId !== null
      );
    }
    for (const childId of childIds) {
      this.#links.push({ parentId, childId, actId });
    }
  }

  /** The links resolved by the user answering `sessionId`, now forgotten. */
  answeredBelow(sessionId: string): RelayLink[] {
    return this.#take((each) => each.childId === sessionId);
  }

  /** The links resolved by the user answering the held act `actId`. */
  answeredAct(actId: string): RelayLink[] {
    return this.#take((each) => each.actId === actId);
  }

  #take(match: (link: RelayLink) => boolean): RelayLink[] {
    const taken = this.#links.filter(match);
    this.#links = this.#links.filter((each) => !match(each));
    return taken;
  }
}

/** What the user answered, in a line to quote to an agent. */
export function quoteAnswer(text: string, length = 600): string {
  const one = text.trim().replace(/\s+/g, " ");
  return one.length > length ? `${one.slice(0, length - 1)}…` : one;
}
