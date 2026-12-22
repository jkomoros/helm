/**
 * The pull requests a session has to do with, for the page's details rail:
 * those whose head is the branch checked out in its directory, and those the
 * agent itself names or a `gh pr create` it ran printed (`sessionPullLinks`).
 *
 * GitHub is asked through the `gh` CLI, on the GitHub login already on this
 * Mac, in the session's directory. That is the user's own tool and login,
 * not a provider's: nothing here touches Claude's or Codex's. Nothing polls:
 * a page asks when it shows the rail, when the session's turn ends, and when
 * the human refreshes, and an answer is reused for `MAX_AGE_MS`.
 */

import type {
  ChecksState,
  EventRecord,
  PullState,
  PullSummary,
  ReviewState,
  SessionDetails,
} from "./types.ts";

/** How long an answer is reused for a page that did not ask for a fresh one. */
export const MAX_AGE_MS = 30_000;
/** Linked pull requests looked up, the most recently mentioned first. */
export const MAX_LINKED = 8;
const RUN_TIMEOUT_MS = 20_000;
/** Where `gh` is usually installed, searched after PATH, as for git-lfs. */
const EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin"];
const FIELDS = [
  "number",
  "title",
  "url",
  "state",
  "isDraft",
  "reviewDecision",
  "mergeable",
  "statusCheckRollup",
  "headRefName",
  "updatedAt",
  "mergeCommit",
].join(",");

/** A pull request's address on GitHub, as a session's log may hold it. */
export const PULL_URL =
  /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;

export interface RunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/** Runs a program in a directory; `gh` and `git` are the only ones asked for. */
export type Runner = (
  program: "gh" | "git",
  args: string[],
  cwd: string,
) => Promise<RunResult>;

/** What a session's details are found from. */
export interface DetailsSource {
  sessionId: string;
  cwd: string;
  /** Links to its pull requests, the most recently mentioned first. */
  linked: () => string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The distinct pull request links in some texts, in the order given. */
export function pullLinks(texts: string[], limit = MAX_LINKED): string[] {
  const seen = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(PULL_URL)) {
      seen.add(`https://github.com/${match[1]}/pull/${match[2]}`);
      if (seen.size >= limit) return [...seen];
    }
  }
  return [...seen];
}

/**
 * A command whose output names the pull request it made, pushed to or
 * showed: `gh pr create`, `gh pr view`, `git push`. Matched only where a
 * command starts (a line's start, after `&&`, `||`, `;` or `|`, or after the
 * quote of Codex's `zsh -lc '…'`), so a script that merely mentions one, such
 * as a heredoc or a test, does not count.
 */
const PULL_COMMAND =
  /(?:^|&&|\|\||[;|\n'"])\s*(?:\w+=\S*\s+)*(?:gh\s+pr\s+(?:create|view)|git\s+(?:-C\s+\S+\s+)?push)\b/;

/** The text blocks of a Claude message, leaving out tool calls and thinking. */
function textBlocks(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.filter(isRecord)
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string);
}

/** A Codex item, from an `item/started` or `item/completed` notification. */
function codexItem(native: unknown): Record<string, unknown> | null {
  if (!isRecord(native) || !isRecord(native.params)) return null;
  return isRecord(native.params.item) ? native.params.item : null;
}

/** The shell command a tool call ran, from Claude's Bash or Codex's shell. */
function commandOf(call: EventRecord): string | null {
  const item = codexItem(call.native);
  if (typeof item?.command === "string") return item.command;
  const message = isRecord(call.native) ? call.native.message : null;
  const content = isRecord(message) ? message.content : null;
  for (const block of Array.isArray(content) ? content.filter(isRecord) : []) {
    if (
      block.type === "tool_use" && block.id === call.toolUseId &&
      isRecord(block.input) && typeof block.input.command === "string"
    ) return block.input.command;
  }
  return null;
}

/**
 * The texts of an event that may name a pull request the session works on.
 *
 * A session's log holds every link anything printed: files the agent read
 * (test fixtures, changelogs), pages it fetched, search results, the human's
 * prompts. Only two kinds count:
 * - the agent's own words (an assistant message's text, not its tool calls
 *   or thinking), which is how it names the pull requests it works on;
 * - the output of a `PULL_COMMAND` it ran, which is where a `gh pr create`
 *   prints the link to what it made.
 * The human's prompts do not count: one that links a pull request to work on
 * is answered by the agent, which names it; one that links it in passing
 * (a brief, an example) should not put it in the rail.
 *
 * `calls` holds the tool calls that tool results answer, by id.
 */
export function pullTexts(
  event: EventRecord,
  calls: ReadonlyMap<string, EventRecord>,
): string[] {
  const native = isRecord(event.native) ? event.native : {};
  const item = codexItem(native);
  if (event.kind === "assistant") {
    if (item) return item.type === "agentMessage" ? textBlocks(item.text) : [];
    return textBlocks(isRecord(native.message) ? native.message.content : null);
  }
  if (event.kind !== "tool_result" || !event.toolUseId) return [];
  if (item) {
    const command = typeof item.command === "string" ? item.command : "";
    return PULL_COMMAND.test(command) && typeof item.aggregatedOutput ===
        "string"
      ? [item.aggregatedOutput]
      : [];
  }
  const call = calls.get(event.toolUseId);
  const command = call ? commandOf(call) : null;
  if (!command || !PULL_COMMAND.test(command)) return [];
  const message = isRecord(native.message) ? native.message : {};
  const content = Array.isArray(message.content) ? message.content : [];
  return content.filter(isRecord)
    .filter((block) =>
      block.type === "tool_result" && block.tool_use_id === event.toolUseId
    )
    .flatMap((block) => textBlocks(block.content));
}

/**
 * The links to pull requests a session has to do with, from its events
 * newest first: see `pullTexts`.
 */
export function sessionPullLinks(
  events: EventRecord[],
  calls: ReadonlyMap<string, EventRecord>,
  limit = MAX_LINKED,
): string[] {
  return pullLinks(events.flatMap((event) => pullTexts(event, calls)), limit);
}

const FAILED = new Set([
  "FAILURE",
  "ERROR",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);

/** The one word for a pull request's checks, and the counts behind it. */
export function summarizeChecks(
  rollup: unknown,
): {
  checks: ChecksState;
  passed: number;
  failed: number;
  pending: number;
  failing: string[];
} {
  let passed = 0, failed = 0, pending = 0;
  const failing: string[] = [];
  for (const item of Array.isArray(rollup) ? rollup : []) {
    if (!isRecord(item)) continue;
    // A check run has a status and, once completed, a conclusion; a commit
    // status has a state.
    const status = String(item.status ?? "COMPLETED");
    const outcome = String(item.conclusion ?? item.state ?? "");
    if (FAILED.has(outcome)) {
      failed++;
      // A check run has a name; a commit status, a context.
      const name = item.name ?? item.context;
      if (typeof name === "string" && name) failing.push(name);
    } else if (
      status !== "COMPLETED" || outcome === "PENDING" ||
      outcome === "EXPECTED" || outcome === ""
    ) pending++;
    else passed++;
  }
  const checks: ChecksState = failed > 0
    ? "failing"
    : pending > 0
    ? "pending"
    : passed > 0
    ? "passing"
    : "none";
  return { checks, passed, failed, pending, failing };
}

/** A pull request as `gh --json` describes it, made small. */
export function pullFrom(raw: unknown): PullSummary | null {
  if (!isRecord(raw) || typeof raw.url !== "string") return null;
  const repo = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\//.exec(raw.url)?.[1] ??
    "";
  const merged = raw.state === "MERGED";
  const state: PullState = merged
    ? "merged"
    : raw.state === "CLOSED"
    ? "closed"
    : raw.isDraft === true
    ? "draft"
    : "open";
  const review: ReviewState | null = raw.reviewDecision === "APPROVED"
    ? "approved"
    : raw.reviewDecision === "CHANGES_REQUESTED"
    ? "changes-requested"
    : raw.reviewDecision === "REVIEW_REQUIRED"
    ? "review-required"
    : null;
  return {
    number: typeof raw.number === "number" ? raw.number : 0,
    title: typeof raw.title === "string" ? raw.title : "",
    url: raw.url,
    repo,
    branch: typeof raw.headRefName === "string" ? raw.headRefName : null,
    state,
    review,
    conflicting: raw.mergeable === "CONFLICTING",
    ...summarizeChecks(raw.statusCheckRollup),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
    mergeCommit: isRecord(raw.mergeCommit) &&
        typeof raw.mergeCommit.oid === "string" &&
        /^[0-9a-f]{7,64}$/.test(raw.mergeCommit.oid)
      ? raw.mergeCommit.oid
      : null,
  };
}

const STATE_ORDER: Record<PullState, number> = {
  open: 0,
  draft: 1,
  merged: 2,
  closed: 3,
};

/** Open ones first, then the most recently updated. */
function byInterest(a: PullSummary, b: PullSummary): number {
  return STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
    (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
}

function executable(name: string): string {
  const path = [Deno.env.get("PATH"), ...EXTRA_PATH].filter(Boolean).join(":");
  for (const dir of path.split(":")) {
    if (!dir) continue;
    try {
      const candidate = `${dir}/${name}`;
      if (Deno.statSync(candidate).isFile) return candidate;
    } catch {
      // Not here.
    }
  }
  return name;
}

/** Runs `gh` or `git` for real, with a time limit and no input. */
export const runCommand: Runner = async (program, args, cwd) => {
  try {
    const { success, stdout, stderr } = await new Deno.Command(
      executable(program),
      {
        args,
        cwd,
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout(RUN_TIMEOUT_MS),
        // gh must not stop to ask anything, or open a pager.
        env: { GH_PROMPT_DISABLED: "1", GH_PAGER: "cat", NO_COLOR: "1" },
      },
    ).output();
    const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
    return { ok: success, stdout: decode(stdout), stderr: decode(stderr) };
  } catch (error) {
    return {
      ok: false,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
};

/** What the rail says when `gh` itself cannot be used. */
const NOT_INSTALLED =
  "The gh CLI is not installed, so pull requests are not shown.";
const NOT_LOGGED_IN =
  "gh is not logged in to GitHub. Run gh auth login on this Mac.";

/** Why `gh` itself cannot be used, or null when it ran and said no. */
function ghUnusable(result: RunResult): string | null {
  const line = result.stderr.trim().split("\n")[0] ?? "";
  if (
    /No such file|ENOENT|command not found|Failed to spawn|entity not found/i
      .test(line)
  ) return NOT_INSTALLED;
  if (/auth login|not logged/i.test(result.stderr)) return NOT_LOGGED_IN;
  return null;
}

/**
 * Whether gh said there is nothing there: no such repository (or none this
 * login can see), no such pull request, or a directory that is not a GitHub
 * repository. Said of the branch's pull requests or of one link, that is no
 * problem worth showing.
 */
function nothingThere(result: RunResult): boolean {
  return /Could not resolve|not found|HTTP 40[34]|not accessible|no pull requests found|not a git repository|no git remotes|none of the git remotes/i
    .test(result.stderr);
}

/** The first line of what a failed `gh` said, for the rail. */
function problem(result: RunResult): string {
  return ghUnusable(result) ?? (result.stderr.trim().split("\n")[0] ||
    "gh failed without saying why.");
}

export class PullFinder {
  #run: Runner;
  #now: () => number;
  #cache = new Map<string, { at: number; details: SessionDetails }>();
  #inFlight = new Map<string, Promise<SessionDetails>>();

  constructor(run: Runner = runCommand, now: () => number = Date.now) {
    this.#run = run;
    this.#now = now;
  }

  /**
   * The newest summary of a pull request any lookup has already brought,
   * of any age: for a status board's linked item. Never looks one up.
   */
  known(repo: string, number: number): PullSummary | null {
    let best: { at: number; pull: PullSummary } | null = null;
    for (const { at, details } of this.#cache.values()) {
      const pull = details.pulls?.find((each) =>
        each.number === number && each.repo.toLowerCase() === repo.toLowerCase()
      );
      if (pull && (!best || at > best.at)) best = { at, pull };
    }
    return best?.pull ?? null;
  }

  /**
   * The session's details, reused if recent unless `fresh`. Two asks at
   * once share one lookup.
   */
  details(source: DetailsSource, fresh = false): Promise<SessionDetails> {
    const cached = this.#cache.get(source.sessionId);
    if (!fresh && cached && this.#now() - cached.at < MAX_AGE_MS) {
      return Promise.resolve(cached.details);
    }
    const running = this.#inFlight.get(source.sessionId);
    if (running) return running;
    const lookup = this.#lookUp(source).then((details) => {
      this.#cache.set(source.sessionId, { at: this.#now(), details });
      return details;
    }).finally(() => this.#inFlight.delete(source.sessionId));
    this.#inFlight.set(source.sessionId, lookup);
    return lookup;
  }

  async #lookUp(source: DetailsSource): Promise<SessionDetails> {
    const { cwd, sessionId } = source;
    const branch = await this.#branch(cwd);
    const pulls = new Map<string, PullSummary>();
    let pullsError: string | null = null;
    const add = (raw: unknown) => {
      const pull = pullFrom(raw);
      if (pull) pulls.set(pull.url, pull);
    };
    if (branch && !(await this.#isDefault(cwd, branch))) {
      const result = await this.#run("gh", [
        "pr",
        "list",
        "--head",
        branch,
        "--state",
        "all",
        "--limit",
        "5",
        "--json",
        FIELDS,
      ], cwd);
      if (result.ok) {
        try {
          const list = JSON.parse(result.stdout);
          if (Array.isArray(list)) list.forEach(add);
        } catch {
          pullsError = "gh's answer could not be read.";
        }
      } else if (ghUnusable(result) || !nothingThere(result)) {
        pullsError = problem(result);
      }
    }
    const linked = source.linked().filter((url) => !pulls.has(url));
    if (pullsError !== NOT_INSTALLED && pullsError !== NOT_LOGGED_IN) {
      const answers = await Promise.all(
        linked.map((url) =>
          this.#run("gh", ["pr", "view", url, "--json", FIELDS], cwd)
        ),
      );
      for (const result of answers) {
        if (!result.ok) {
          // A link that leads nowhere (a placeholder, a private repository,
          // a pull request since deleted) is left out quietly; only gh being
          // unusable is worth a word, and once.
          pullsError ??= ghUnusable(result);
          continue;
        }
        try {
          add(JSON.parse(result.stdout));
        } catch {
          // One unreadable answer leaves the others.
        }
      }
    }
    return {
      sessionId,
      branch,
      pulls: [...pulls.values()].sort(byInterest),
      pullsError,
      checkedAt: new Date(this.#now()).toISOString(),
    };
  }

  /** The branch checked out in a directory; null when detached or not git. */
  async #branch(cwd: string): Promise<string | null> {
    const result = await this.#run(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      cwd,
    );
    const branch = result.stdout.trim();
    return result.ok && branch && branch !== "HEAD" ? branch : null;
  }

  /**
   * Whether a branch is the repository's default, whose pull requests (if
   * any) are not this session's work.
   */
  async #isDefault(cwd: string, branch: string): Promise<boolean> {
    const result = await this.#run(
      "git",
      ["rev-parse", "--abbrev-ref", "origin/HEAD"],
      cwd,
    );
    const remote = result.ok
      ? result.stdout.trim().replace(/^origin\//, "")
      : "";
    return remote
      ? remote === branch
      : branch === "main" || branch === "master";
  }
}
