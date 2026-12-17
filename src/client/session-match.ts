/**
 * Sessions that seem to own the work being typed into the new-session form
 * already, so the human can carry on there instead of starting it twice.
 *
 * The same word overlap as `template-match.ts` (its words, folded into the
 * same shared meanings), against each session's title and goal, and only
 * among sessions of the form's own repository: work in another one is other
 * work, however alike it sounds. A word counts for more the rarer it is
 * among all the sessions, and a word of the title twice a word of the goal.
 * At least two of the prompt's words must be in the title, or one there and
 * two more in the goal: one stray word in common is no fit. An archived session is offered only while recent.
 *
 * It is a hint: the form still starts a new session as ever. A session whose
 * title the prompt hits at three words or more, or at most of the title's
 * words, and well ahead of the rest, is a strong match: offered louder.
 */

import type { SessionRecord } from "../host/types.ts";
import { MIN_WORDS, words } from "./template-match.ts";

/** The most sessions offered at once. */
export const MAX_SESSION_MATCHES = 2;
/** The least score that is offered. */
export const SESSION_THRESHOLD = 0.6;
/** How long after its last activity an archived session is still offered. */
export const ARCHIVED_DAYS = 14;

/** A session that fits, and whether it fits strongly. */
export interface SessionMatch {
  session: SessionRecord;
  strong: boolean;
}

/**
 * Whether `session` works in the same repository as the form's folder
 * `cwd`: the same directory, inside one or the other, or in a checkout of
 * the repository `cwd` is in.
 */
export function sameRepo(cwd: string, session: SessionRecord): boolean {
  const dir = cwd.replace(/\/+$/, "");
  if (!dir) return false;
  const within = (path: string, root: string) =>
    path === root || path.startsWith(`${root}/`);
  return within(dir, session.repoRoot) || within(session.cwd, dir) ||
    within(dir, session.cwd) ||
    (session.groupRoot !== null && within(dir, session.groupRoot));
}

/** The goal the session's row knows, if any. */
function goalOf(session: SessionRecord): string {
  return session.phase?.goal ?? "";
}

/**
 * The sessions of `cwd`'s repository that fit `prompt`, best first. `now`
 * is the time recent archived sessions are measured from.
 */
export function rankSessions(
  prompt: string,
  sessions: Iterable<SessionRecord>,
  cwd: string,
  now = Date.now(),
): SessionMatch[] {
  const asked = new Set(words(prompt));
  if (asked.size < MIN_WORDS || !cwd.trim()) return [];
  const all = [...sessions].filter((each) => each.role !== "claims");
  const docs = all.map((session) => {
    const title = new Set(words(session.title));
    return {
      session,
      title,
      all: new Set([...title, ...words(goalOf(session))]),
    };
  });
  // Rarity is counted over every session, so a word all of a repository's
  // titles share (its own name, say) weighs little.
  const n = docs.length;
  const df = new Map<string, number>();
  for (const doc of docs) {
    for (const word of doc.all) df.set(word, (df.get(word) ?? 0) + 1);
  }
  const oldest = now - ARCHIVED_DAYS * 24 * 3600_000;
  const scored = docs
    .filter(({ session }) =>
      sameRepo(cwd, session) &&
      // One that asks to hand its work off owns it no longer.
      !(session.awaits?.kind === "action" && session.awaits.approve?.handoff) &&
      (!session.archived || Date.parse(session.updatedAt) >= oldest)
    )
    .map((doc) => {
      let score = 0;
      let titled = 0;
      let hits = 0;
      for (const word of asked) {
        if (!doc.all.has(word)) continue;
        const weight = Math.log(1 + n / df.get(word)!);
        hits++;
        if (doc.title.has(word)) {
          titled++;
          score += 2 * weight;
        } else score += weight;
      }
      if (titled < 2 && !(titled === 1 && hits >= 3)) {
        return { doc, score: 0, titled };
      }
      return { doc, score: score / Math.sqrt(asked.size), titled };
    });
  const kept = scored
    .filter((each) => each.score >= SESSION_THRESHOLD)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_SESSION_MATCHES);
  return kept.map(({ doc, score, titled }, i) => ({
    session: doc.session,
    strong: i === 0 &&
      (titled >= 3 || titled * 2 > doc.title.size) &&
      (kept.length === 1 || score >= 1.5 * kept[1].score),
  }));
}
