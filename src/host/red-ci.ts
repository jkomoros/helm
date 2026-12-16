/**
 * The red CI watch: notices that the default branch of a repository the
 * user's sessions are landing into is red on GitHub Actions, offers the user
 * one card per break, and on their "Fix it" starts one fixer session. See
 * docs/red-ci.md.
 *
 * helm itself only reads `gh run list` here. Tickets, reruns, the pull
 * request and its merge are the fixer's, under the user's click.
 *
 * Its state is per repository, in its own table in the store's file, like
 * claims: what the watcher last saw, the failure's key, whether the user
 * turned it off, and the fixer session that is the lock.
 */

import type { DatabaseSync } from "node:sqlite";
import { githubName } from "./lifecycle.ts";
import type { Runner, RunResult } from "./pulls.ts";
import type {
  RedCiCard,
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
}

export const DEFAULT_RED_CI_CONFIG: RedCiConfig = {
  enabled: true,
  pollMinutes: 5,
  off: [],
};

/** A session counts its repository active this long after its last change. */
export const ACTIVE_MS = 24 * 60 * 60 * 1000;
/** A failure someone else claimed is offered again after this long. */
export const CLAIMED_MS = 2 * 60 * 60 * 1000;
/** A session's wait for a green main lapses after this long. */
export const WAIT_MS = 24 * 60 * 60 * 1000;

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

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const IGNORED = new Set(["cancelled", "skipped", "neutral", "stale"]);

export interface Verdict {
  /** `pending`: nothing is red now, but a workflow whose last run failed is
   * running again. The watch waits for it. */
  state: "green" | "red" | "pending";
  workflows: RedCiWorkflow[];
  /** The oldest head of the red streaks: the break, as far as CI can tell. */
  sha: string | null;
  since: string | null;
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
    if (!first || oldest.createdAt < first.createdAt) first = oldest;
  }
  workflows.sort((a, b) => a.name.localeCompare(b.name));
  if (first) {
    return {
      state: "red",
      workflows,
      sha: first.headSha,
      since: first.createdAt,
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
export function fixerBrief(repo: string, info: Info): string {
  const reds = info.workflows.map((w) => `${w.name} (${w.url})`).join(", ");
  const sha = (info.sha ?? "").slice(0, 7);
  return `main of ${repo} is red. Red workflows: ${reds}. The first red ` +
    `commit is ${sha} (red since ${info.since}). The user approved this, ` +
    `for this break only: claim it on Tickets, fix it, and land the fix. ` +
    `Landing quickly is the priority.

1. Read the repo's AGENTS.md or CLAUDE.md, and follow its landing rules.
2. Check Tickets and open PRs for someone already on this: search Tickets ` +
    `(\`tickets search --exclude '^\\[RESOLVED' --exclude '^\\[OBSOLETE' ` +
    `${repo} red\`, the workflow and test names, and \`tickets similar\` with ` +
    `the failure text) and \`gh pr list --search\` for open PRs touching the ` +
    `failing files. If an open Topic or PR has someone fixing it, with a ` +
    `claim or PR less than 2 hours old, write nothing, and end your turn ` +
    `with one line: "already claimed: <link> by <who>".
3. Claim it. If an open Topic about this failure is unclaimed, comment on ` +
    `it: "Claiming: a helm session is fixing this (main red since ${sha}: ` +
    `${info.workflows.map((w) => w.name).join(", ")}). PR to follow." If ` +
    `there is none, file "[RED] ${repo} main: <workflows> failing since ` +
    `${sha}" with the run URLs, the first failing commit and its PR, and ` +
    `the failing step's last lines, then add the claim comment.
4. Read the failing logs (\`gh run view --log-failed\`). If the failure ` +
    `looks flaky (unrelated to the diff, or it passes locally), rerun the ` +
    `failed jobs once with \`gh run rerun --failed\`. If that passes, note ` +
    `the flake on the Topic and end.
5. Fix the cause, not the symptom: no skipped tests, no loosened ` +
    `assertions, no retries added to hide it. The smallest change that is ` +
    `right. If within about 30 minutes the right fix is not clear, or it ` +
    `would be large, revert the breaking commit instead: the user allows ` +
    `that. Say why in the PR and on the Topic, and mention the author.
6. Before you open the PR, fetch main. If main is green already, stop.
7. Open the PR, and merge it yourself as soon as its checks pass: the ` +
    `user allows that wherever the repo's own rules let an agent merge. If ` +
    `they require a review, request one and end your turn saying so.
8. Comment on the Topic with the PR; when it lands, "Landed in #N, main ` +
    `green at <sha>", and retitle a Topic you filed "[RESOLVED] …". End ` +
    `with a short report.

Give up, say why on the Topic, and release the claim ("Releasing the ` +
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
  /** The cards changed. */
  changed: (status: RedCiStatus) => void;
  /** Wakes a session that waited for `repo`'s main to go green. */
  wake?: (sessionId: string, repo: string) => void;
  /** A session's row changed: it began or stopped waiting. */
  sessionChanged?: (sessionId: string) => void;
}

interface Wait {
  sessionId: string;
  repo: string;
  root: string;
  at: number;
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
    if (!this.#options.config.enabled) return Promise.resolve();
    this.#ticking ??= this.#tick()
      .catch((error) => console.error("helm: the red CI watch failed", error))
      .finally(() => this.#ticking = null);
    return this.#ticking;
  }

  async #tick(): Promise<void> {
    const sessions = this.#options.sessions();
    this.#lapseWaits(sessions);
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
    for (const wait of this.#waits()) waited.set(wait.repo, wait.root);
    const active = new Set(watched.keys());
    // Each read once, even when both watched and waited on.
    const read = new Set<string>();
    for (const [repo, root] of [...watched, ...waited]) {
      if (read.has(repo)) continue;
      const shows = watched.has(repo) && !this.#off(repo) &&
        !this.#row(repo)?.off;
      if (!shows && !waited.has(repo)) continue;
      read.add(repo);
      const verdict = await this.#look(repo, root);
      if (verdict === "gh-unusable") break;
      if (!verdict) continue;
      if (shows) await this.#apply(repo, root, verdict);
      if (verdict.state === "green") this.#fireWaits(repo);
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
    // Held before the start is awaited, so a second click finds it taken.
    this.#write({ ...row, state: "fixing", fixer: null });
    try {
      await this.#options.start({
        id,
        cwd: row.root,
        prompt: fixerBrief(repo, row.info),
        title: `Fix red main: ${repo}`,
        worktree: `red-ci/${sha7}`,
        issuedBy,
      });
      this.#write({ ...row, state: "fixing", fixer: id });
      return id;
    } catch (error) {
      this.#write(row);
      throw error;
    } finally {
      this.#options.changed(this.status());
    }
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
   * A session asks to be woken when `repo`'s main goes green; left out, the
   * repository it works in. Says at once if it is green already. The wait
   * outlives a restart, fires once, and lapses after a day.
   */
  async waitForGreen(sessionId: string, repo?: string): Promise<string> {
    if (!this.#options.config.enabled) {
      throw new RedCiError(
        "red-ci-off",
        "The red CI watch is off in this helm, so nothing would wake you.",
      );
    }
    const session = this.#options.sessions().find((s) => s.id === sessionId);
    if (!session) throw new RedCiError("no-session", "No such session.");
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
    const verdict = await this.#look(named, root);
    if (verdict === "gh-unusable") {
      throw new RedCiError(
        "red-ci-gh",
        `helm cannot read CI: ${this.#problem ?? "gh failed"}.`,
      );
    }
    if (verdict?.state === "green") {
      return `main of ${named} is green now: go ahead and land.`;
    }
    this.#options.db.prepare(
      `INSERT INTO red_ci_waits (session_id, repo, root, at) VALUES (?, ?, ?, ?)
       ON CONFLICT (session_id, repo) DO UPDATE SET at = excluded.at,
         root = excluded.root`,
    ).run(sessionId, named, root, this.#now());
    this.#options.sessionChanged?.(sessionId);
    const now = verdict
      ? verdict.state === "red"
        ? `It is red now (${verdict.workflows.map((w) => w.name).join(", ")}).`
        : "A run on it is going now."
      : "helm could not read its runs just now, and will keep trying.";
    const minutes = this.#options.config.pollMinutes;
    return `${now} helm will wake you with a message when main of ${named} ` +
      `goes green; it looks every ${minutes} minute${
        minutes === 1 ? "" : "s"
      }, and the wait lapses after 24 hours. End your turn now; do not poll.`;
  }

  /** The repository a session waits on to go green, if any. */
  waitingFor(sessionId: string): string | null {
    const row = this.#options.db.prepare(
      "SELECT repo FROM red_ci_waits WHERE session_id = ? ORDER BY at LIMIT 1",
    ).get(sessionId);
    return row ? String(row.repo) : null;
  }

  #waits(): Wait[] {
    return this.#options.db.prepare("SELECT * FROM red_ci_waits").all()
      .map((row) => ({
        sessionId: String(row.session_id),
        repo: String(row.repo),
        root: String(row.root),
        at: Number(row.at),
      }));
  }

  #dropWait(wait: Wait): void {
    this.#options.db.prepare(
      "DELETE FROM red_ci_waits WHERE session_id = ? AND repo = ?",
    ).run(wait.sessionId, wait.repo);
    this.#options.sessionChanged?.(wait.sessionId);
  }

  /** Waits a day old, or of a session archived or gone, are dropped. */
  #lapseWaits(sessions: StoredSession[]): void {
    const live = new Set(sessions.filter((s) => !s.archived).map((s) => s.id));
    for (const wait of this.#waits()) {
      if (!live.has(wait.sessionId) || this.#now() - wait.at > WAIT_MS) {
        this.#dropWait(wait);
      }
    }
  }

  #fireWaits(repo: string): void {
    for (const wait of this.#waits()) {
      if (wait.repo !== repo) continue;
      this.#dropWait(wait);
      this.#options.wake?.(wait.sessionId, repo);
    }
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
      if (row.state === "red") cards.push({ ...base, state: "red" });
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
