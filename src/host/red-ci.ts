/**
 * The red CI watch: notices that the default branch of a repository the
 * user's sessions are landing into is red on GitHub Actions, offers the user
 * one card per break, and on their "Fix it" starts one fixer session. See
 * docs/red-ci.md.
 *
 * helm itself only reads `gh run list` here. The tracker, reruns, the pull
 * request and its merge are the fixer's, under the user's click.
 *
 * Its state is per repository, in its own table in the store's file, like
 * claims: what the watcher last saw, the failure's key, whether the user
 * turned it off, and the fixer session that is the lock.
 */

import type { DatabaseSync } from "node:sqlite";
import { githubName } from "./lifecycle.ts";
import type { CheckOutcome } from "./lifecycle.ts";
import type { Runner, RunResult } from "./pulls.ts";
import type {
  RedCiCard,
  RedCiOwner,
  RedCiStatus,
  RedCiWorkflow,
  StoredSession,
} from "./types.ts";

export interface RedCiConfig {
  /** False turns the whole watch off. */
  enabled: boolean;
  /** How often each active repository's runs are read. */
  pollMinutes: number;
  /** `owner/name`s never watched, whatever the card says. */
  off: string[];
  /**
   * Where the fixer looks for, claims and reports a break: how to search,
   * comment on and file a ticket there, in words for an agent. Left out,
   * the repository's GitHub issues.
   */
  tracker?: string;
  /**
   * A command that asks the tracker whether someone has claimed a break, so
   * the card can say who is on it before anyone presses Fix it. Its words
   * may name `{repo}`, `{sha}`, `{workflows}` (comma-separated) and
   * `{since}`. Exit 0 with a line `claimed <who> <url>`: claimed; exit 1:
   * not; anything else is a problem, and the card goes on without it. The
   * matching is the command's, not helm's. Left out, helm asks no tracker.
   */
  claimCheck?: ClaimCheck;
}

/** `redCi.claimCheck`: a program and its words, and where it runs. */
export interface ClaimCheck {
  command: string[];
  /** `~` is home. Left out, the repository's primary checkout. */
  cwd?: string;
}

export const DEFAULT_RED_CI_CONFIG: RedCiConfig = {
  enabled: true,
  pollMinutes: 5,
  off: [],
};

/** The tracker when none is configured. */
export const DEFAULT_TRACKER = "the repository's GitHub issues: search them " +
  "with `gh issue list --search`, comment with `gh issue comment`, file " +
  "one with `gh issue create`, and close one you filed when the fix lands.";

/** A session counts its repository active this long after its last change. */
export const ACTIVE_MS = 24 * 60 * 60 * 1000;
/** A failure someone else claimed is offered again after this long. */
export const CLAIMED_MS = 2 * 60 * 60 * 1000;

/**
 * An owner with no new commit on their pull request (or, a session with
 * none yet, since the break) for this long, main still red, is no longer
 * taken to be on it.
 */
export const OWNER_STALE_MS = 30 * 60 * 1000;

/** The tracker is asked about a break at most this often. */
export const CLAIM_CHECK_MS = 10 * 60 * 1000;
/** And given this long to answer. */
export const CLAIM_CHECK_TIMEOUT_MS = 30_000;

/** A claim the tracker reported. */
export interface TrackerClaim {
  who: string;
  url: string;
}

/** `claimCheck`'s words, with a break's placeholders filled in. */
export function claimCommand(command: string[], repo: string, info: Info) {
  const values: Record<string, string> = {
    "{repo}": repo,
    "{sha}": info.sha ?? "",
    "{workflows}": info.workflows.map((w) => w.name).join(","),
    "{since}": info.since ?? "",
  };
  return command.map((word) =>
    word.replace(/\{(repo|sha|workflows|since)\}/g, (name) => values[name])
  );
}

/**
 * What `claimCheck` said: a claim, `null` for none, or a problem in words.
 * Exit 0 needs a line `claimed <who> <url>` (`who` may be several words);
 * exit 1 is no claim.
 */
export function readClaim(
  outcome: CheckOutcome,
): TrackerClaim | null | { problem: string } {
  if (outcome.code === 1) return null;
  if (outcome.code === 0) {
    const line = /^\s*claimed\s+(\S.*?)\s+(https?:\/\/\S+)\s*$/im.exec(
      outcome.stdout,
    );
    if (line) return { who: line[1].slice(0, 100), url: line[2].slice(0, 500) };
    return { problem: "exit 0 without a line `claimed <who> <url>`" };
  }
  const said = (outcome.error ?? outcome.stderr ?? "").trim().split("\n")
    .at(-1)?.slice(0, 200);
  return {
    problem: outcome.timedOut
      ? "timed out"
      : `exit ${outcome.code ?? "killed"}${said ? `: ${said}` : ""}`,
  };
}

/** One run, as `gh run list --json` gives it. */
export interface RunRow {
  databaseId: number;
  workflowName: string;
  headSha: string;
  status: string;
  conclusion: string;
  createdAt: string;
  url: string;
}

export const RUN_FIELDS =
  "databaseId,workflowName,headSha,status,conclusion,createdAt,url";

export const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const IGNORED = new Set(["cancelled", "skipped", "neutral", "stale"]);

/** One open pull request, as `gh pr list --json` gives it. */
export interface PullRow {
  number: number;
  title: string;
  body?: string;
  headRefName: string;
  headRefOid: string;
  createdAt: string;
  /** Its last change of any kind: a push, a comment, a label. */
  updatedAt?: string;
  url: string;
  author?: { login?: string };
  /** Set for a merged one. */
  mergedAt?: string;
}

export const PULL_FIELDS =
  "number,title,body,headRefName,headRefOid,createdAt,updatedAt,url,author";

/**
 * Whether a pull request says it fixes this break. Anywhere in it (title,
 * body or branch): the first red commit, or the PR that merged it by number.
 * In its title or branch only, as a whole phrase: main or CI is red or
 * broken, "fix CI", "fix main", "unbreak", or "fix <red workflow>". Kept
 * narrow, since a PR template's body or a branch such as fix/main-nav says
 * little: a miss shows "no one on it", as before.
 */
export function fixesBreak(pr: PullRow, info: Info): boolean {
  const all = `${pr.title}\n${pr.body ?? ""}\n${pr.headRefName}`
    .toLowerCase();
  const sha7 = (info.sha ?? "").slice(0, 7).toLowerCase();
  if (sha7.length === 7 && all.includes(sha7)) return true;
  const merged = /\/pull\/(\d+)$/.exec(info.breaking ?? "")?.[1];
  if (merged && new RegExp(`(#|/pull/)${merged}\\b`).test(all)) return true;
  // Title and branch, each a phrase of words.
  for (const line of [pr.title, pr.headRefName]) {
    const text = line.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();
    if (
      /\b(red|broken|failing) (main|ci|build)\b|\bmain is (red|broken)\b/
        .test(text) || /\bunbreak/.test(text)
    ) {
      return true;
    }
    const fix = "(fix|fixes|fixing|repair|repairs)( the)?( red| broken)?";
    if (new RegExp(`\\b${fix} (main|ci|build)$`).test(text)) return true;
    for (const w of info.workflows) {
      const name = w.name.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();
      if (!name) continue;
      const at = new RegExp(`\\b${fix} ${name.replace(/\./g, "\\.")}\\b`);
      if (at.test(text)) return true;
    }
  }
  return false;
}

/** Someone helm takes to be on a break, before the staleness check. */
interface Candidate {
  /** The pull request's URL, or `session:<id>` for a session with none. */
  key: string;
  sessionId?: string;
  login?: string;
  /** `seen`: when it last changed as gh says (its updatedAt). */
  pr?: { number: number; url: string; head: string; seen: string };
  /**
   * When its PR merged into main, since the break: its fix landed and the
   * break waits on CI, not on anyone.
   */
  landed?: string;
  /** A claim on the tracker, as `claimCheck` reported it: its link. */
  claim?: string;
}

/** The owner kept in the table, with when it last moved. */
interface StoredOwner extends Candidate {
  /**
   * When it last moved (ms): its PR's last change when first found (gh
   * gives no cheaper time of its last commit), then each new head helm sees.
   */
  moved: number;
}

/**
 * Who is on a break, best first: one of the user's live sessions with an
 * open PR opened since the break that fixes it (or any such PR of the
 * session whose PR merged the break); that session itself, with no PR yet;
 * else someone else's open PR since the break that fixes it.
 */
export function ownerCandidates(
  info: Info,
  pulls: PullRow[],
  sessions: StoredSession[],
  pullsOf: (sessionId: string) => string[],
): Candidate[] {
  const since = info.since ?? "";
  const live = sessions.filter((s) => !s.archived);
  const sessionOf = new Map<string, string>();
  for (const session of live) {
    for (const url of pullsOf(session.id)) {
      if (!sessionOf.has(url)) sessionOf.set(url, session.id);
    }
  }
  const breaker = info.breaking ? sessionOf.get(info.breaking) : undefined;
  const ours: Candidate[] = [];
  const theirs: Candidate[] = [];
  const fresh = pulls.filter((pr) => pr.createdAt >= since)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const pr of fresh) {
    const sessionId = sessionOf.get(pr.url);
    const fixes = fixesBreak(pr, info);
    const ref = {
      key: pr.url,
      pr: {
        number: pr.number,
        url: pr.url,
        head: pr.headRefOid,
        seen: pr.updatedAt ?? pr.createdAt,
      },
    };
    if (sessionId && (fixes || sessionId === breaker)) {
      ours.push({ ...ref, sessionId });
    } else if (!sessionId && fixes && pr.author?.login) {
      theirs.push({ ...ref, login: pr.author.login });
    }
  }
  if (breaker && !ours.some((c) => c.sessionId === breaker)) {
    ours.push({ key: `session:${breaker}`, sessionId: breaker });
  }
  return [...ours, ...theirs];
}

/**
 * A pull request merged since the break that says it fixes it, newest
 * first, unless a red run started after it merged: then it did not.
 */
export function landedFix(
  info: Info,
  merged: PullRow[],
  latestRed: string | null | undefined,
  sessions: StoredSession[],
  pullsOf: (sessionId: string) => string[],
): Candidate | undefined {
  const since = info.since ?? "";
  const pr = merged
    .filter((pr) => pr.mergedAt && pr.mergedAt >= since && fixesBreak(pr, info))
    .sort((a, b) => b.mergedAt!.localeCompare(a.mergedAt!))[0];
  if (!pr || (latestRed && latestRed >= pr.mergedAt!)) return undefined;
  const session = sessions.find((s) => pullsOf(s.id).includes(pr.url));
  return {
    key: pr.url,
    ...(session ? { sessionId: session.id } : {}),
    ...(pr.author?.login ? { login: pr.author.login } : {}),
    pr: {
      number: pr.number,
      url: pr.url,
      head: pr.headRefOid,
      seen: pr.updatedAt ?? pr.createdAt,
    },
    landed: pr.mergedAt,
  };
}

/**
 * The fixer helm started for a break and the user has not archived: the
 * one the table names, else one working in the break's worktree
 * (`red-ci-<sha7>`, or a later `-2`), found after the table forgot it.
 */
export function liveFixer(
  repoRoot: string,
  sha: string | null,
  fixer: string | null,
  sessions: StoredSession[],
): StoredSession | undefined {
  const named = fixer
    ? sessions.find((s) => s.id === fixer && !s.archived)
    : undefined;
  if (named || !sha) return named;
  const leaf = new RegExp(`[/\\\\]red-ci-${sha.slice(0, 7)}(-\\d+)?$`);
  return sessions.find((s) =>
    !s.archived && s.repoRoot === repoRoot && leaf.test(s.cwd)
  );
}

export interface Verdict {
  /** `pending`: nothing is red now, but a workflow whose last run failed is
   * running again. The watch waits for it. */
  state: "green" | "red" | "pending";
  workflows: RedCiWorkflow[];
  /** The oldest head of the red streaks: the break, as far as CI can tell. */
  sha: string | null;
  since: string | null;
  /**
   * The newest failed run of the red workflows: a fix that merged before it
   * did not make main green.
   */
  latest?: string | null;
}

/**
 * Whether the runs of one branch say it is red. Per workflow: red if its
 * newest finished run (cancelled and skipped ones aside) failed and no newer
 * run of it is still going; pending if one is. The break is the oldest run
 * of the newest unbroken streak of failures, over the red workflows.
 */
export function assessRuns(runs: RunRow[]): Verdict {
  const byWorkflow = new Map<string, RunRow[]>();
  for (const run of runs) {
    const list = byWorkflow.get(run.workflowName) ?? [];
    list.push(run);
    byWorkflow.set(run.workflowName, list);
  }
  const workflows: RedCiWorkflow[] = [];
  let pending = false;
  let first: RunRow | null = null;
  let latest: string | null = null;
  for (const [name, list] of byWorkflow) {
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const finished = list.filter((run) =>
      run.status === "completed" && !IGNORED.has(run.conclusion)
    );
    const newest = finished[0];
    if (!newest || !FAILED.has(newest.conclusion)) continue;
    const going = list.some((run) =>
      run.status !== "completed" && run.createdAt > newest.createdAt
    );
    if (going) {
      pending = true;
      continue;
    }
    let oldest = newest;
    for (const run of finished) {
      if (!FAILED.has(run.conclusion)) break;
      oldest = run;
    }
    workflows.push({ name, url: newest.url });
    if (!latest || newest.createdAt > latest) latest = newest.createdAt;
    if (!first || oldest.createdAt < first.createdAt) first = oldest;
  }
  workflows.sort((a, b) => a.name.localeCompare(b.name));
  if (first) {
    return {
      state: "red",
      workflows,
      sha: first.headSha,
      since: first.createdAt,
      latest,
    };
  }
  return {
    state: pending ? "pending" : "green",
    workflows: [],
    sha: null,
    since: null,
  };
}

/**
 * The primary checkouts the user's sessions are landing into: those of
 * non-archived sessions changed in the last day that work in a linked
 * worktree of it. Working in a worktree is how work here lands.
 */
export function activeRoots(
  sessions: StoredSession[],
  now: number,
): string[] {
  const roots = new Set<string>();
  for (const session of sessions) {
    if (session.archived || session.cwd === session.repoRoot) continue;
    if (now - Date.parse(session.updatedAt) > ACTIVE_MS) continue;
    roots.add(session.repoRoot);
  }
  return [...roots];
}

/** What the fixer is told. The user's click is its approval, for this break. */
export function fixerBrief(
  repo: string,
  info: Info,
  tracker: string = DEFAULT_TRACKER,
): string {
  const reds = info.workflows.map((w) => `${w.name} (${w.url})`).join(", ");
  const sha = (info.sha ?? "").slice(0, 7);
  return `main of ${repo} is red. Red workflows: ${reds}. The first red ` +
    `commit is ${sha} (red since ${info.since}). The user approved this, ` +
    `for this break only: claim it on the tracker, fix it, and land the ` +
    `fix. Landing quickly is the priority.

The tracker is ${tracker}

1. Read the repo's AGENTS.md or CLAUDE.md, and follow its landing rules.
2. Check the tracker and open PRs for someone already on this: search the ` +
    `tracker for ${repo} red, the workflow and test names, and the failure ` +
    `text, and \`gh pr list --search\` for open PRs touching the ` +
    `failing files. If an open ticket or PR has someone fixing it, with a ` +
    `claim or PR less than 2 hours old, write nothing, and end your turn ` +
    `with one line: "already claimed: <link> by <who>".
3. Claim it. If an open ticket about this failure is unclaimed, comment on ` +
    `it: "Claiming: a helm session is fixing this (main red since ${sha}: ` +
    `${info.workflows.map((w) => w.name).join(", ")}). PR to follow." If ` +
    `there is none, file "[RED] ${repo} main: <workflows> failing since ` +
    `${sha}" with the run URLs, the first failing commit and its PR, and ` +
    `the failing step's last lines, then add the claim comment.
4. Read the failing logs (\`gh run view --log-failed\`). If the failure ` +
    `looks flaky (unrelated to the diff, or it passes locally), rerun the ` +
    `failed jobs once with \`gh run rerun --failed\`. If that passes, note ` +
    `the flake on the ticket and end.
5. Fix the cause, not the symptom: no skipped tests, no loosened ` +
    `assertions, no retries added to hide it. The smallest change that is ` +
    `right. If within about 30 minutes the right fix is not clear, or it ` +
    `would be large, revert the breaking commit instead: the user allows ` +
    `that. Say why in the PR and on the ticket, and mention the author.
6. Before you open the PR, fetch main. If main is green already, stop.
7. Open the PR, and merge it yourself as soon as its required checks ` +
    `pass and its open review threads are addressed: the user ` +
    `pre-authorized that wherever the repo's own rules let an agent merge. ` +
    `Do not call request_approval for it, and do not wait on the user. If ` +
    `the repo requires a review, request one and end your turn saying so. ` +
    `Then watch main until it is green behind your fix.
8. Comment on the ticket with the PR; when it lands, "Landed in #N, main ` +
    `green at <sha>", and mark a ticket you filed resolved. End with a ` +
    `short report.

Give up, say why on the ticket, and release the claim ("Releasing the ` +
    `claim.") if the fix needs a human decision (which revert, a product ` +
    `call), your PR's CI has been red twice for reasons of its own, or 2 ` +
    `hours have passed. This approval covers this break only.`;
}

/** The line a fixer ends on when someone else has the break. */
const ALREADY = /already claimed:?\s*(\S[^\n]*)/i;

/** What the table keeps of a break, beside its state. */
export interface Info {
  workflows: RedCiWorkflow[];
  sha: string | null;
  since: string | null;
  claim?: string;
  /**
   * The pull request that merged the first red commit: its URL, "" when it
   * has none, left out until looked up (once a break).
   */
  breaking?: string;
  /** Who is on it now, as helm last found. */
  owner?: StoredOwner;
  /** Owners that went quiet, as `key@head`: not taken again. */
  stale?: string[];
  /**
   * What `claimCheck` last said of this break: `claim` while claimed, and
   * when it was asked (ms). A problem leaves the claim as it was.
   */
  tracker?: { claim?: TrackerClaim; checked: number };
}

type State = "green" | "red" | "not-now" | "fixing" | "claimed" | "spent";

interface Row {
  repo: string;
  root: string;
  off: boolean;
  state: State;
  info: Info | null;
  fixer: string | null;
  until: number | null;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS red_ci (
  repo TEXT PRIMARY KEY,
  root TEXT NOT NULL,
  off INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'green',
  info TEXT,
  fixer TEXT,
  until INTEGER,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS red_ci_waits (
  session_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  root TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (session_id, repo)
)`;

/** What a fixer is started with. */
export interface FixerStart {
  /** The new session's id. */
  id: string;
  cwd: string;
  prompt: string;
  title: string;
  worktree: string;
  issuedBy: string;
}

export interface RedCiOptions {
  db: DatabaseSync;
  run: Runner;
  config: RedCiConfig;
  now?: () => number;
  sessions: () => StoredSession[];
  /** Starts the fixer as a root session. */
  start: (start: FixerStart) => Promise<void>;
  /** Stops a fixer's turn, with a line in its log saying why. */
  interrupt: (sessionId: string, note: string) => Promise<void>;
  /** Whether a session's log shows it opened or pushed to a pull request. */
  hasPull: (sessionId: string) => boolean;
  /**
   * The pull requests a session's log links, by URL: how helm tells which
   * open PR is one of the user's sessions'. Left out, none is.
   */
  pullsOf?: (sessionId: string) => string[];
  /**
   * Runs `config.claimCheck`'s command (placeholders filled in), within
   * `CLAIM_CHECK_TIMEOUT_MS`. Left out, the tracker is never asked.
   */
  claimCheck?: (command: string[], cwd: string) => Promise<CheckOutcome>;
  /** The cards changed. */
  changed: (status: RedCiStatus) => void;
  /**
   * The repositories whose main sessions wait on to go green (their
   * `ci-green` waits, docs/self-park.md), each with a directory to read it
   * from. Read whatever else, off or not.
   */
  waited?: () => { repo: string; root: string }[];
  /** `repo`'s main was seen green: its waits fire. */
  green?: (repo: string) => void;
  /**
   * How CI on the newest commit of `repo`'s main stands
   * (`MergeChecks.head`, the archive gate's reading): what `ci-green` waits
   * and `ciOf` go by, since the runs' verdict is the last finished one's,
   * which right after a merge is the commit before's. Null when gh cannot
   * say. Left out, the runs' verdict is used.
   */
  head?: (
    repo: string,
    root: string,
  ) => Promise<{ sha: string; state: Verdict["state"] } | null>;
  /**
   * Quiet mode's demo holds the watch: no polling, no chime, no fixer
   * (docs/quiet.md). It looks again once the demo ends.
   */
  held?: () => boolean;
}

export class RedCiError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export class RedCiWatch {
  #options: RedCiOptions;
  #now: () => number;
  #timer: ReturnType<typeof setInterval> | undefined;
  #first: ReturnType<typeof setTimeout> | undefined;
  #names = new Map<string, string | null>();
  #branches = new Map<string, string>();
  /** The `owner/name`s the last tick found active. */
  #active = new Set<string>();
  #problem: string | null = null;
  /** The last problem `claimCheck` had, said once. */
  #claimProblem: string | null = null;
  #ticking: Promise<void> | null = null;

  constructor(options: RedCiOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    options.db.exec(SCHEMA);
  }

  start(): void {
    if (!this.#options.config.enabled) return;
    const every = this.#options.config.pollMinutes * 60_000;
    this.#timer = setInterval(() => this.tick(), every);
    // A first look soon after start, not at once: helm has much to do then.
    this.#first = setTimeout(() => this.tick(), 30_000);
  }

  stop(): void {
    clearInterval(this.#timer);
    clearTimeout(this.#first);
    this.#timer = undefined;
  }

  /** One look at every active repository. Never runs twice at once. */
  tick(): Promise<void> {
    if (!this.#options.config.enabled || this.#options.held?.()) {
      return Promise.resolve();
    }
    this.#ticking ??= this.#tick()
      .catch((error) => console.error("helm: the red CI watch failed", error))
      .finally(() => this.#ticking = null);
    return this.#ticking;
  }

  async #tick(): Promise<void> {
    const sessions = this.#options.sessions();
    const roots = activeRoots(sessions, this.#now());
    // A running fixer keeps its repository watched, whatever else.
    for (const row of this.#rows()) {
      if (row.state === "fixing") roots.push(row.root);
    }
    const watched = new Map<string, string>();
    for (const root of new Set(roots)) {
      const repo = await this.#name(root);
      if (repo && !watched.has(repo)) watched.set(repo, root);
    }
    // A repository a session waits on is read whatever else, off or not.
    const waited = new Map<string, string>();
    for (const wait of this.#options.waited?.() ?? []) {
      if (!waited.has(wait.repo)) waited.set(wait.repo, wait.root);
    }
    const active = new Set(watched.keys());
    // Each read once, even when both watched and waited on.
    const read = new Set<string>();
    for (const [repo, root] of [...watched, ...waited]) {
      if (read.has(repo)) continue;
      const shows = watched.has(repo) && !this.#off(repo) &&
        !this.#row(repo)?.off;
      if (!shows && !waited.has(repo)) continue;
      read.add(repo);
      let verdict: Verdict | null = null;
      if (shows || !this.#options.head) {
        const looked = await this.#look(repo, root);
        if (looked === "gh-unusable") break;
        verdict = looked;
      }
      if (shows && verdict) {
        await this.#apply(repo, root, verdict);
        // Pending too: a fix that landed is shown while its CI runs.
        if (verdict.state !== "green") {
          await this.#lookForOwner(repo, root, verdict);
        }
      }
      if (!waited.has(repo)) continue;
      // A wait goes by main's newest commit, not the last finished run.
      const state = this.#options.head
        ? (await this.#options.head(repo, waited.get(repo)!))?.state
        : verdict?.state;
      if (state === "green") this.#options.green?.(repo);
    }
    this.#active = active;
    this.#settleFixers();
    this.#options.changed(this.status());
  }

  /** The repository's runs on its default branch; null if gh said no. */
  async #look(
    repo: string,
    root: string,
  ): Promise<Verdict | null | "gh-unusable"> {
    const gh = (...args: string[]) => this.#options.run("gh", args, root);
    let branch = this.#branches.get(repo);
    if (!branch) {
      const view = await gh(
        "repo",
        "view",
        repo,
        "--json",
        "defaultBranchRef",
        "--jq",
        ".defaultBranchRef.name",
      );
      if (this.#unusable(view)) return "gh-unusable";
      branch = view.ok ? view.stdout.trim() : "";
      if (!branch) return null;
      this.#branches.set(repo, branch);
    }
    const list = await gh(
      "run",
      "list",
      "-R",
      repo,
      "--branch",
      branch,
      "--limit",
      "30",
      "--json",
      RUN_FIELDS,
    );
    if (this.#unusable(list)) return "gh-unusable";
    if (!list.ok) return null;
    try {
      const runs = JSON.parse(list.stdout);
      return Array.isArray(runs) ? assessRuns(runs as RunRow[]) : null;
    } catch {
      return null;
    }
  }

  /** gh is missing or logged out: said once, and tried again next time. */
  #unusable(result: RunResult): boolean {
    if (result.ok) {
      this.#problem = null;
      return false;
    }
    const why = /No such file|ENOENT|command not found|Failed to spawn/i
        .test(result.stderr)
      ? "the gh CLI is not installed"
      : /auth login|not logged/i.test(result.stderr)
      ? "gh is not logged in"
      : null;
    if (!why) return false;
    if (this.#problem !== why) {
      console.error(`helm: the red CI watch is idle: ${why}`);
    }
    this.#problem = why;
    return true;
  }

  async #apply(repo: string, root: string, verdict: Verdict): Promise<void> {
    const row = this.#row(repo);
    if (verdict.state === "pending") return;
    if (verdict.state === "green") {
      if (!row || row.state === "green") return;
      const fixer = row.state === "fixing" ? row.fixer : null;
      this.#write({
        ...row,
        root,
        state: "green",
        info: null,
        fixer: null,
        until: null,
      });
      const session = fixer
        ? this.#options.sessions().find((s) => s.id === fixer)
        : undefined;
      if (
        session && !session.archived && session.status === "working" &&
        !this.#options.hasPull(session.id)
      ) {
        await this.#options.interrupt(
          session.id,
          "main went green on its own; stopped by the red CI watch",
        ).catch((error) =>
          console.error("helm: stopping a red CI fixer failed", error)
        );
      }
      return;
    }
    const info: Info = {
      workflows: verdict.workflows,
      sha: verdict.sha,
      since: verdict.since,
    };
    if (!row || row.state === "green") {
      this.#write({
        repo,
        root,
        off: row?.off ?? false,
        state: "red",
        info,
        fixer: null,
        until: null,
      });
      return;
    }
    // The same break: its key stays, its red workflows are brought up to date.
    const kept = { ...(row.info ?? info), workflows: verdict.workflows };
    const back = row.state === "claimed" && (row.until ?? 0) <= this.#now();
    this.#write({
      ...row,
      root,
      info: back ? { ...kept, claim: undefined } : kept,
      state: back ? "red" : row.state,
      until: back ? null : row.until,
    });
  }

  /**
   * Who is on a break offered to the user, from its open pull requests and
   * the one that merged it. An owner whose PR closed, or that has not moved
   * in `OWNER_STALE_MS`, is dropped, and the break waits on the user again.
   * When gh says nothing, the owner found last stands until it goes stale.
   */
  async #lookForOwner(
    repo: string,
    root: string,
    verdict: Verdict,
  ): Promise<void> {
    const row = this.#row(repo);
    if (!row || row.state !== "red" || !row.info?.sha) return;
    const gh = (...args: string[]) => this.#options.run("gh", args, root);
    let info: Info = row.info;
    if (info.breaking === undefined) {
      const merged = await gh(
        "api",
        `repos/${repo}/commits/${info.sha}/pulls`,
        "--jq",
        ".[].html_url",
      );
      // Asked once: a commit GitHub knows no PR of counts as none.
      info = {
        ...info,
        breaking: merged.ok ? merged.stdout.trim().split("\n")[0] : "",
      };
    }
    const list = await gh(
      "pr",
      "list",
      "-R",
      repo,
      "--state",
      "open",
      "--limit",
      "30",
      "--json",
      PULL_FIELDS,
    );
    const pulls = pullRows(list);
    const mergedList = await gh(
      "pr",
      "list",
      "-R",
      repo,
      "--state",
      "merged",
      "--limit",
      "10",
      "--json",
      `${PULL_FIELDS},mergedAt`,
    );
    const merged = pullRows(mergedList);
    const now = this.#now();
    info = await this.#askTracker(repo, root, info, now);
    const stale = new Set(info.stale ?? []);
    const staleKey = (c: Candidate) => `${c.key}@${c.pr?.head ?? ""}`;
    const sessions = this.#options.sessions().filter((s) =>
      s.repoRoot === root
    );
    const pullsOf = this.#options.pullsOf ?? (() => []);
    let owner: StoredOwner | undefined;
    const landed = merged
      ? landedFix(info, merged, verdict.latest, sessions, pullsOf)
      : info.owner?.landed &&
          !(verdict.latest && verdict.latest >= info.owner.landed)
      ? info.owner
      : undefined;
    if (landed) {
      // Its CI decides now: no staleness, and no one else is asked.
      owner = { ...landed, moved: info.owner?.moved ?? now };
    } else if (pulls) {
      const candidates = ownerCandidates(
        info,
        pulls,
        sessions,
        pullsOf,
      );
      for (const candidate of candidates) {
        if (stale.has(staleKey(candidate))) continue;
        const before = info.owner?.key === candidate.key
          ? info.owner
          : undefined;
        const moved = before && before.pr?.head === candidate.pr?.head
          ? before.moved
          : before
          ? now
          : Date.parse(candidate.pr?.seen ?? info.since ?? "") || now;
        if (now - moved > OWNER_STALE_MS) {
          stale.add(staleKey(candidate));
          continue;
        }
        owner = { ...candidate, moved };
        break;
      }
    } else if (
      info.owner && !info.owner.landed && !info.owner.claim &&
      now - info.owner.moved <= OWNER_STALE_MS
    ) {
      owner = info.owner;
    }
    // A claim on the tracker ranks with someone else's fix PR: after the
    // user's own sessions, and after a PR, which says more. It stands while
    // the tracker says so; the command decides when a claim is too old.
    const claim = info.tracker?.claim;
    if (claim && (!owner || (!owner.landed && !owner.sessionId && !owner.pr))) {
      owner = {
        key: `claim:${claim.url}`,
        login: claim.who,
        claim: claim.url,
        moved: info.owner?.key === `claim:${claim.url}`
          ? info.owner.moved
          : now,
      };
    }
    const next: Info = { ...info, owner, stale: [...stale] };
    if (JSON.stringify(next) !== JSON.stringify(row.info)) {
      this.#write({ ...row, info: next });
    }
  }

  /**
   * Asks `claimCheck` whether someone claimed the break: when it is first
   * seen, then at most every `CLAIM_CHECK_MS`. A problem is logged once and
   * leaves what it said last.
   */
  async #askTracker(
    repo: string,
    root: string,
    info: Info,
    now: number,
  ): Promise<Info> {
    const check = this.#options.config.claimCheck;
    const exec = this.#options.claimCheck;
    if (!check || !exec) return info;
    if (info.tracker && now - info.tracker.checked < CLAIM_CHECK_MS) {
      return info;
    }
    const command = claimCommand(check.command, repo, info);
    const read = readClaim(
      await exec(command, check.cwd ?? root).catch((error) => ({
        code: null,
        stdout: "",
        timedOut: false,
        error: String(error),
      })),
    );
    if (read && "problem" in read) {
      if (this.#claimProblem !== read.problem) {
        console.error(
          `helm: the red CI claim check for ${repo} failed: ${read.problem}`,
        );
      }
      this.#claimProblem = read.problem;
      return { ...info, tracker: { ...info.tracker, checked: now } };
    }
    this.#claimProblem = null;
    return {
      ...info,
      tracker: { ...(read ? { claim: read } : {}), checked: now },
    };
  }

  /** A fixer archived lets go of its break, which is not offered again. */
  #settleFixers(): void {
    const sessions = new Map(this.#options.sessions().map((s) => [s.id, s]));
    for (const row of this.#rows()) {
      // A fixer still starting has no id yet.
      if (row.state !== "fixing" || !row.fixer) continue;
      const fixer = sessions.get(row.fixer);
      if (!fixer || fixer.archived) this.#write({ ...row, state: "spent" });
    }
  }

  /**
   * The repositories whose red main a session is on: it owns the break's
   * fix, or it is the fixer helm started for it. Its merge of the fix is
   * pre-authorized (`redMainFix` in bus.ts).
   */
  redMainsOf(sessionId: string): string[] {
    return this.status().cards.filter((card) =>
      (card.state === "owned" && card.owner?.session?.id === sessionId) ||
      (card.state === "fixing" && card.fixer?.id === sessionId)
    ).map((card) => card.repo);
  }

  /** A turn of some session ended on these words. */
  turnEnded(sessionId: string, spoken: () => string): void {
    const row = this.#rows().find((row) =>
      row.state === "fixing" && row.fixer === sessionId
    );
    if (!row) return;
    const claimed = ALREADY.exec(spoken());
    if (!claimed) return;
    this.#write({
      ...row,
      state: "claimed",
      info: { ...(row.info ?? emptyInfo()), claim: claimed[1].slice(0, 300) },
      until: this.#now() + CLAIMED_MS,
    });
    this.#options.changed(this.status());
  }

  /** The user's "Fix it": starts the fixer, the lock on this break. */
  async fix(repo: string, issuedBy: string, id: string): Promise<string> {
    const row = this.#row(repo);
    if (!row || row.state !== "red" || !row.info?.sha) {
      throw new RedCiError(
        "red-ci-gone",
        `${repo} has no break waiting to be fixed.`,
      );
    }
    const sha7 = row.info.sha.slice(0, 7);
    // A fixer of this break still there, idle or parked: Fix opens it.
    const existing = liveFixer(
      row.root,
      row.info.sha,
      row.fixer,
      this.#options.sessions(),
    );
    if (existing) {
      this.#write({ ...row, state: "fixing", fixer: existing.id });
      this.#options.changed(this.status());
      return existing.id;
    }
    // Held before the start is awaited, so a second click finds it taken.
    const info = { ...row.info, owner: undefined };
    this.#write({ ...row, info, state: "fixing", fixer: null });
    try {
      const worktree = await this.#freeBranch(row.root, `red-ci/${sha7}`);
      await this.#options.start({
        id,
        cwd: row.root,
        prompt: fixerBrief(repo, row.info, this.#options.config.tracker),
        title: `Fix red main: ${repo}`,
        worktree,
        issuedBy,
      });
      this.#write({ ...row, info, state: "fixing", fixer: id });
      return id;
    } catch (error) {
      this.#write(row);
      throw error;
    } finally {
      this.#options.changed(this.status());
    }
  }

  /** `branch`, or `branch-2` and on, the first not in `root` yet. */
  async #freeBranch(root: string, branch: string): Promise<string> {
    for (let n = 1; n < 10; n++) {
      const name = n === 1 ? branch : `${branch}-${n}`;
      const found = await this.#options.run(
        "git",
        ["show-ref", "--verify", "--quiet", `refs/heads/${name}`],
        root,
      );
      if (!found.ok) return name;
    }
    return `${branch}-${this.#now()}`;
  }

  /** The user's "Not now": this break is not offered again. */
  notNow(repo: string): void {
    const row = this.#row(repo);
    if (!row || row.state !== "red") return;
    this.#write({ ...row, state: "not-now" });
    this.#options.changed(this.status());
  }

  /** "Off for this repo", or back on. */
  setOff(repo: string, off: boolean): void {
    const row = this.#row(repo);
    if (!row) throw new RedCiError("red-ci-unknown", `${repo} is not watched.`);
    this.#write({ ...row, off });
    this.#options.changed(this.status());
  }

  /**
   * The repository a `ci-green` wait names, as `owner/name` (left out, the
   * one the session works in), the directory to read it from, and how its
   * main stands now. Throws `RedCiError` for one helm cannot watch.
   */
  async ciOf(
    session: StoredSession,
    repo?: string,
  ): Promise<{ repo: string; root: string; state: Verdict["state"] | null }> {
    if (!this.#options.config.enabled) {
      throw new RedCiError(
        "red-ci-off",
        "The red CI watch is off in this helm, so nothing would see CI go " +
          "green.",
      );
    }
    const own = await this.#name(session.repoRoot);
    const named = repo?.trim() || own;
    if (!named || !/^[\w.-]+\/[\w.-]+$/.test(named)) {
      throw new RedCiError(
        "red-ci-repo",
        repo?.trim()
          ? `"${repo}" is not a GitHub owner/name.`
          : "This session's repository has no GitHub origin; name one as " +
            "owner/name.",
      );
    }
    // gh -R names the repository; any directory of the session's will do.
    const root = named === own ? session.repoRoot : session.cwd;
    const head = await this.#options.head?.(named, root);
    if (head) return { repo: named, root, state: head.state };
    const verdict = await this.#look(named, root);
    if (verdict === "gh-unusable") {
      throw new RedCiError(
        "red-ci-gh",
        `helm cannot read CI: ${this.#problem ?? "gh failed"}.`,
      );
    }
    // Where the head could not be read, the runs only say why: their
    // verdict is not the newest commit's.
    const state = this.#options.head ? null : verdict?.state ?? null;
    return { repo: named, root, state };
  }

  /**
   * Waits `wait_for_green` registered before it became a `ci-green` wait,
   * taken out of the table once, at start, to be made waits.
   */
  takeLegacyWaits(): { sessionId: string; repo: string }[] {
    const rows = this.#options.db.prepare("SELECT * FROM red_ci_waits").all();
    this.#options.db.exec("DELETE FROM red_ci_waits");
    return rows.map((row) => ({
      sessionId: String(row.session_id),
      repo: String(row.repo),
    }));
  }

  /** The cards, and the repositories turned off, for the page. */
  status(): RedCiStatus {
    if (!this.#options.config.enabled) return { cards: [], off: [] };
    const sessions = new Map(this.#options.sessions().map((s) => [s.id, s]));
    const cards: RedCiCard[] = [];
    const off: RedCiStatus["off"] = [];
    for (const row of this.#rows()) {
      if (row.off) {
        off.push({ repo: row.repo, root: row.root });
        continue;
      }
      if (this.#off(row.repo) || !this.#active.has(row.repo)) continue;
      if (!row.info?.sha || !row.info.since) continue;
      const base = {
        repo: row.repo,
        workflows: row.info.workflows,
        sha: row.info.sha,
        since: row.info.since,
      };
      const fixer = row.fixer ? sessions.get(row.fixer) : undefined;
      // A fixer of this break not archived holds it, idle or parked too.
      const live = row.state === "red"
        ? liveFixer(row.root, row.info.sha, row.fixer, [...sessions.values()])
        : undefined;
      // A session owner archived since the last look is no owner; a fix
      // that landed stays, by its author.
      const stored = row.state === "red" ? row.info.owner : undefined;
      const gone = !stored?.landed && stored?.sessionId &&
        (sessions.get(stored.sessionId)?.archived ?? true);
      const owner = gone ? undefined : stored;
      // A fix that landed says the most; then the user's own fixer.
      if (live && !owner?.landed) {
        cards.push({
          ...base,
          state: "fixing",
          fixer: { id: live.id, title: live.title },
        });
      } else if (owner) {
        cards.push({
          ...base,
          state: "owned",
          owner: ownerFor(owner, sessions),
        });
      } else if (row.state === "red") cards.push({ ...base, state: "red" });
      else if (row.state === "fixing" && !fixer?.archived) {
        cards.push({
          ...base,
          state: "fixing",
          ...(fixer ? { fixer: { id: fixer.id, title: fixer.title } } : {}),
        });
      } else if (row.state === "claimed") {
        cards.push({ ...base, state: "claimed", claim: row.info.claim ?? "" });
      }
    }
    return { cards, off };
  }

  #off(repo: string): boolean {
    const named = this.#options.config.off.map((name) => name.toLowerCase());
    return named.includes(repo.toLowerCase());
  }

  async #name(root: string): Promise<string | null> {
    if (this.#names.has(root)) return this.#names.get(root)!;
    const origin = await this.#options.run(
      "git",
      ["remote", "get-url", "origin"],
      root,
    );
    const name = origin.ok ? githubName(origin.stdout) : null;
    this.#names.set(root, name);
    return name;
  }

  #rows(): Row[] {
    return this.#options.db.prepare("SELECT * FROM red_ci ORDER BY repo")
      .all().map(rowFrom);
  }

  #row(repo: string): Row | undefined {
    const row = this.#options.db.prepare("SELECT * FROM red_ci WHERE repo = ?")
      .get(repo);
    return row ? rowFrom(row) : undefined;
  }

  #write(row: Row): void {
    this.#options.db.prepare(
      `INSERT INTO red_ci (repo, root, off, state, info, fixer, until,
         updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (repo) DO UPDATE SET root = excluded.root,
         off = excluded.off, state = excluded.state, info = excluded.info,
         fixer = excluded.fixer, until = excluded.until,
         updated_at = excluded.updated_at`,
    ).run(
      row.repo,
      row.root,
      row.off ? 1 : 0,
      row.state,
      row.info ? JSON.stringify(row.info) : null,
      row.fixer,
      row.until,
      new Date(this.#now()).toISOString(),
    );
  }
}

/** An owner as the page shows it. */
function ownerFor(
  owner: StoredOwner,
  sessions: Map<string, StoredSession>,
): RedCiOwner {
  const session = owner.sessionId ? sessions.get(owner.sessionId) : undefined;
  const live = session && !session.archived ? session : undefined;
  return {
    ...(live ? { session: { id: live.id, title: live.title } } : {}),
    ...(owner.login ? { login: owner.login } : {}),
    ...(owner.pr ? { pr: { number: owner.pr.number, url: owner.pr.url } } : {}),
    ...(owner.landed ? { landed: true } : {}),
    ...(owner.claim ? { claim: owner.claim } : {}),
  };
}

/** The pull requests gh listed; null when it said nothing readable. */
function pullRows(result: RunResult): PullRow[] | null {
  if (!result.ok) return null;
  try {
    const parsed = JSON.parse(result.stdout);
    if (!Array.isArray(parsed)) return null;
    return (parsed as PullRow[]).filter((pr) =>
      typeof pr?.url === "string" && typeof pr.title === "string" &&
      typeof pr.createdAt === "string"
    );
  } catch {
    return null;
  }
}

function emptyInfo(): Info {
  return { workflows: [], sha: null, since: null };
}

function rowFrom(row: Record<string, unknown>): Row {
  return {
    repo: String(row.repo),
    root: String(row.root),
    off: row.off === 1,
    state: String(row.state) as State,
    info: typeof row.info === "string" ? JSON.parse(row.info) as Info : null,
    fixer: typeof row.fixer === "string" ? row.fixer : null,
    until: typeof row.until === "number" ? row.until : null,
  };
}
