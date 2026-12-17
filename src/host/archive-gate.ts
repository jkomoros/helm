/**
 * The user's rule for a session asking to be archived: not while a pull
 * request it works on has yet to land and show green CI on the base branch.
 *
 * The pull requests are those the details rail shows (`pulls.ts`): from the
 * session's branch, and those its log links. One blocks while it is open or a
 * draft, or merged with its merge commit's checks pending or failing. A closed
 * one does not block, nor does a merged one last touched more than
 * `SETTLED_MS` ago, whose CI is long settled one way or the other. Where gh
 * cannot say, nothing blocks: the gate falls back to asking nothing, and says
 * so.
 */

import { type Runner, summarizeChecks } from "./pulls.ts";
import type { ChecksState, PullSummary, SessionDetails } from "./types.ts";

/** A merged pull request older than this is not looked at again. */
export const SETTLED_MS = 24 * 60 * 60 * 1000;
/** How long a merge commit's pending or failing checks are reused. */
const CHECKS_REUSE_MS = 30_000;

export interface Unfinished {
  pull: PullSummary;
  /** Why it blocks, in a few words: "is open", "merged; CI on main pending". */
  why: string;
}

export interface ArchiveGate {
  unfinished: Unfinished[];
  /** Why PR state could not all be read, when it could not. */
  unknown: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads the CI of merge commits, keeping a passing answer for good. */
export class MergeChecks {
  #run: Runner;
  #now: () => number;
  #cache = new Map<string, { at: number; checks: ChecksState }>();

  constructor(run: Runner, now: () => number = Date.now) {
    this.#run = run;
    this.#now = now;
  }

  /** A commit's checks in a word; null when gh could not say. */
  async of(
    repo: string,
    sha: string,
    cwd: string,
  ): Promise<ChecksState | null> {
    const key = `${repo}@${sha}`;
    const known = this.#cache.get(key);
    if (
      known &&
      (known.checks === "passing" || known.checks === "failing" ||
        this.#now() - known.at < CHECKS_REUSE_MS)
    ) return known.checks;
    const result = await this.#run("gh", [
      "api",
      `repos/${repo}/commits/${sha}/check-runs?per_page=100`,
    ], cwd);
    if (!result.ok) return null;
    let runs: unknown;
    try {
      runs = JSON.parse(result.stdout)?.check_runs;
    } catch {
      return null;
    }
    if (!Array.isArray(runs)) return null;
    // The REST API speaks lower case; the rollup summarizeChecks reads, upper.
    const { checks } = summarizeChecks(
      runs.filter(isRecord).map((run) => ({
        name: run.name,
        status: String(run.status ?? "").toUpperCase(),
        conclusion: run.conclusion == null
          ? null
          : String(run.conclusion).toUpperCase(),
      })),
    );
    this.#cache.set(key, { at: this.#now(), checks });
    return checks;
  }
}

/** Which of a session's pull requests keep it from asking to be archived. */
export async function archiveGate(
  details: SessionDetails,
  checks: MergeChecks,
  cwd: string,
  now: number,
): Promise<ArchiveGate> {
  const unfinished: Unfinished[] = [];
  let unknown = details.pullsError;
  for (const pull of details.pulls) {
    if (pull.state === "open" || pull.state === "draft") {
      unfinished.push({ pull, why: `is ${pull.state}, not merged` });
      continue;
    }
    if (pull.state !== "merged") continue;
    const touched = pull.updatedAt ? Date.parse(pull.updatedAt) : NaN;
    if (Number.isFinite(touched) && now - touched > SETTLED_MS) continue;
    if (!pull.mergeCommit || !pull.repo) {
      unknown ??= `#${pull.number}'s merge commit could not be read`;
      continue;
    }
    const state = await checks.of(pull.repo, pull.mergeCommit, cwd);
    if (state === null) {
      unknown ??= `CI of #${pull.number}'s merge commit could not be read`;
      continue;
    }
    // No checks on the merge commit, where the pull request had some: its
    // workflows have yet to start.
    const ci = state === "none" && pull.checks !== "none" ? "pending" : state;
    if (ci === "pending" || ci === "failing") {
      unfinished.push({
        pull,
        why: `is merged, but CI on its merge commit ${
          pull.mergeCommit.slice(0, 7)
        } is ${ci}`,
      });
    }
  }
  return { unfinished, unknown };
}

/** The gate's refusal, for the agent: what blocks, and what to do instead. */
export function gateRefusal(gate: ArchiveGate): string {
  const listed = gate.unfinished.map(({ pull, why }) =>
    `${pull.repo}#${pull.number} ${why}`
  ).join("; ");
  const first = gate.unfinished[0].pull;
  return `the user's rule: a session asks to be archived only once the pull ` +
    `requests it works on are merged and green on CI on the base branch. ` +
    `Not yet: ${listed}. Instead, park_until with {"kind": "pr", "repo": ` +
    `"${first.repo}", "number": ${first.number}, "state": "merged"} (or ` +
    `{"kind": "landed", "ref": "<commit or branch>"}), then with {"kind": ` +
    `"ci-green", "repo": "${first.repo}"}, and ask again. A pull request ` +
    `closed without merging does not count.`;
}

/** One line on what blocks, for the session's log when helm holds a request. */
export function gateWhy(gate: ArchiveGate): string {
  return gate.unfinished.map(({ pull, why }) => `#${pull.number} ${why}`)
    .join("; ");
}
