/**
 * The user's rule for a session asking to be archived: not while a pull
 * request it works on has yet to land and show green CI on the base branch.
 *
 * The pull requests are those the details rail shows (`pulls.ts`): from the
 * session's branch, and those its log links. One blocks while it is open or a
 * draft, or merged with its merge commit's checks pending or failing. A
 * merge commit whose checks failed does not block once main has gone green
 * past it: every workflow that failed on it has run again on a later commit
 * of main and passed, and main is green now as the red CI watch reads it
 * (`assessRuns`). That red was another change's, fixed after. A closed
 * one does not block, nor does a merged one last touched more than
 * `SETTLED_MS` ago, whose CI is long settled one way or the other. Where gh
 * cannot say, nothing blocks: the gate falls back to asking nothing, and says
 * so.
 */

import { type Runner, summarizeChecks } from "./pulls.ts";
import { assessRuns, FAILED, RUN_FIELDS, type RunRow } from "./red-ci.ts";
import type { ChecksState, PullSummary, SessionDetails } from "./types.ts";

/** A merged pull request older than this is not looked at again. */
export const SETTLED_MS = 24 * 60 * 60 * 1000;
/** How long a merge commit's pending or failing checks are reused. */
const CHECKS_REUSE_MS = 30_000;

export interface Unfinished {
  pull: PullSummary;
  /** Why it blocks, in a few words: "is open", "merged; CI on main pending". */
  why: string;
  /** Merged, with CI on its merge commit not green: how it stands. */
  ci?: "pending" | "failing";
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
  #past = new Map<string, { at: number; green: boolean }>();
  #branches = new Map<string, string>();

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

  /**
   * Whether main went green past a merge commit whose checks failed: each
   * workflow that failed on it ran again later on main and passed, and
   * main is green now. A yes is kept for good; false when gh cannot say.
   */
  async greenPast(repo: string, sha: string, cwd: string): Promise<boolean> {
    const key = `${repo}@${sha}`;
    const known = this.#past.get(key);
    if (known && (known.green || this.#now() - known.at < CHECKS_REUSE_MS)) {
      return known.green;
    }
    const green = await this.#greenPast(repo, sha, cwd);
    this.#past.set(key, { at: this.#now(), green });
    return green;
  }

  async #greenPast(repo: string, sha: string, cwd: string): Promise<boolean> {
    let branch = this.#branches.get(repo);
    if (!branch) {
      const view = await this.#run("gh", [
        "repo",
        "view",
        repo,
        "--json",
        "defaultBranchRef",
        "--jq",
        ".defaultBranchRef.name",
      ], cwd);
      branch = view.ok ? view.stdout.trim() : "";
      if (!branch) return false;
      this.#branches.set(repo, branch);
    }
    const list = await this.#run("gh", [
      "run",
      "list",
      "-R",
      repo,
      "--branch",
      branch,
      "--limit",
      "50",
      "--json",
      RUN_FIELDS,
    ], cwd);
    if (!list.ok) return false;
    let runs: RunRow[];
    try {
      const parsed = JSON.parse(list.stdout);
      if (!Array.isArray(parsed)) return false;
      runs = parsed as RunRow[];
    } catch {
      return false;
    }
    // Its own failed runs must be in sight: a failure from a check that is
    // not a workflow, or one too far back, is not judged here.
    const failed = runs.filter((run) =>
      run.headSha === sha && run.status === "completed" &&
      FAILED.has(run.conclusion)
    );
    if (failed.length === 0) return false;
    // Green now means each workflow's newest finished run passed; each that
    // failed on the merge commit therefore passed on a later run.
    return assessRuns(runs).state === "green";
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
    if (
      ci === "failing" &&
      await checks.greenPast(pull.repo, pull.mergeCommit, cwd)
    ) continue;
    if (ci === "pending" || ci === "failing") {
      unfinished.push({
        pull,
        ci,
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
