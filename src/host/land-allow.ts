/**
 * The user's go, given ahead, for merging one pull request: "Allow to land"
 * on a session's pull request row. It is the same go as an Approve card's,
 * given earlier and in another place, and covers that one merge and nothing
 * else: no other act, no other pull request.
 *
 * Only the user gives it, by a tap on the page (`allow-land`, refused from
 * any session, token or helm itself). It is recorded as a
 * `helm.land-allowed` event on the session, newest per pull request wins,
 * so taking it back is another event. With it standing:
 *
 * - a standing Approve card for that merge is answered, as its own Approve;
 * - else the agent is given "Approved: merge PR <repo>#<n>";
 * - a later `request_approval` for that same merge is approved at once.
 *
 * Matching an act to a pull request is strict (`mergeTarget`): an act that
 * says more than the merge ("merge #12 and deploy") is never matched, so
 * the go never covers what the user did not see.
 */

import type { EventRecord } from "./types.ts";

export const LAND_ALLOWED_KIND = "helm.land-allowed";

/** The `native` of a `helm.land-allowed` event. */
export interface LandAllowedEvent {
  /** `owner/name`. */
  repo: string;
  number: number;
  /** False: the user took the go back. */
  allowed: boolean;
}

/** `owner/name#n`, the key of a pull request. */
export function pullKey(repo: string, number: number): string {
  return `${repo.toLowerCase()}#${number}`;
}

/** The pull requests whose landing the user allowed, by `pullKey`. */
export function allowedPulls(
  events: readonly Pick<EventRecord, "kind" | "native">[],
): Set<string> {
  const allowed = new Set<string>();
  for (const event of events) {
    if (event.kind !== LAND_ALLOWED_KIND) continue;
    const native = event.native as Partial<LandAllowedEvent> | null;
    if (
      typeof native?.repo !== "string" || typeof native.number !== "number"
    ) continue;
    const key = pullKey(native.repo, native.number);
    if (native.allowed) allowed.add(key);
    else allowed.delete(key);
  }
  return allowed;
}

const REPO = String.raw`([\w.-]+\/[\w.-]+)`;
const HOW = String.raw`(?:\s*\((?:squash|merge|rebase)[^)]*\))?`;
/**
 * An act that is a merge of one pull request and nothing more: "Merge PR
 * #12", "Merge PR #12 (squash) in acme/app", "Squash-merge pull request
 * acme/app#12.".
 */
const MERGE_ACT = new RegExp(
  String.raw`^\s*(?:squash[- ]?)?merge\s+(?:the\s+)?(?:PR|pull request)\s+` +
    String.raw`(?:${REPO})?#(\d+)${HOW}(?:\s+(?:in|on|of|into)\s+` +
    String.raw`${REPO}(?:'s\s+\w+)?)?${HOW}\s*\.?\s*$`,
  "i",
);
const PULL_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/i;

/**
 * The pull request an act merges, when it is a merge of one and nothing
 * more; null otherwise. `repo` is null when the act does not name it.
 * A link to a pull request names it, but only for an act that is a merge.
 */
export function mergeTarget(
  act: string,
  link?: string,
): { repo: string | null; number: number } | null {
  const match = MERGE_ACT.exec(act);
  if (!match) return null;
  const number = Number(match[2]);
  const named = match[1] ?? match[3] ?? null;
  const url = link ? PULL_URL.exec(link) : null;
  if (url) {
    // A link to another pull request than the act names: not this merge.
    if (Number(url[2]) !== number) return null;
    if (named && named.toLowerCase() !== url[1].toLowerCase()) return null;
    return { repo: url[1], number };
  }
  return { repo: named, number };
}

/**
 * Whether an act merges this pull request. An act that does not name its
 * repository matches only when `sole` says no other pull request of the
 * session has that number.
 */
export function mergesPull(
  act: string,
  link: string | undefined,
  repo: string,
  number: number,
  sole: boolean,
): boolean {
  const target = mergeTarget(act, link);
  if (!target || target.number !== number) return false;
  return target.repo === null
    ? sole
    : target.repo.toLowerCase() === repo.toLowerCase();
}
