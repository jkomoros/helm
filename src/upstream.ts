/**
 * Brings what landed on origin's main into helm's checkout, on an install
 * where nothing else does.
 *
 * helm updates itself when its checkout's main moves (`watchHead` in
 * `deploy.ts`). On the install where sessions land helm's pull requests, they
 * move it: each landing ends in `git pull --ff-only origin main`. A second
 * install, on another Mac where no session lands anything, never moved, so it
 * never saw an update. This asks origin where its main is every minute or so
 * (`git ls-remote`: one small round trip, no objects, no GitHub API), and also
 * when a page of helm comes to the front; only when that differs from the
 * checkout's copy does it fetch. When the checkout is clean, on main and only
 * behind, it fast-forwards it. The usual check and offer take over from there.
 * A failed look backs off, doubling up to ten minutes, and a good one resets.
 *
 * It only ever fast-forwards, which is how CLAUDE.md says main may move. A
 * checkout with changes, on another branch, or with commits origin lacks is
 * left alone, and why is said in `helm_status` and the checkout's banner.
 *
 * Racing a session's own `pull --ff-only` is safe: git locks the ref and the
 * index, so one of the two wins and the other finds nothing to do or fails on
 * the lock; a failure is reported and the next look tries again.
 */

import { HOME_BRANCH, lookAtCheckout } from "./host/checkout.ts";

/** What the last look at origin found. */
export interface UpstreamStatus {
  /** When origin last answered where its main is, in ms; null if never. */
  checkedAt: number | null;
  /** When origin was last fetched successfully, in ms; null if never. */
  fetchedAt: number | null;
  /** How often it looks now, in ms, backing off included; 0: only on asking. */
  everyMs: number;
  /** Why the last look or fetch failed, or null. */
  error: string | null;
  /** Commits origin's main has that the checkout lacks. */
  behind: number;
  /** Why the checkout was not fast-forwarded to them, or null. */
  blocked: string | null;
  /** The last fast-forward this made: when, and to which commit. */
  moved: { at: number; to: string } | null;
}

export interface UpstreamOptions {
  /** helm's checkout. */
  dir: string;
  remote?: string;
  branch?: string;
  /** Whether quiet mode holds this look; it is skipped, not queued. */
  held?: () => boolean;
  now?: () => number;
}

/** The longest a failing look backs off to. */
export const MAX_BACKOFF_MS = 10 * 60_000;
/** A page coming to the front looks at most this often. */
export const NUDGE_MS = 15_000;

interface Run {
  ok: boolean;
  out: string;
  err: string;
}

/** How long a call to origin may take before it is given up on. */
const NETWORK_MS = 2 * 60_000;

async function git(
  dir: string,
  args: string[],
  timeoutMs?: number,
): Promise<Run> {
  const { success, stdout, stderr } = await new Deno.Command("git", {
    args: ["-C", dir, ...args],
    // A stalled network would otherwise hold the one look forever.
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    // Never wait on a prompt for a password nobody is there to type.
    env: { GIT_TERMINAL_PROMPT: "0" },
  }).output();
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim();
  return { ok: success, out: decode(stdout), err: decode(stderr) };
}

const firstLine = (text: string) =>
  text.split("\n").find((line) => line.trim())?.trim() ?? "no output";

export class Upstream {
  #options: UpstreamOptions;
  #status: UpstreamStatus = {
    checkedAt: null,
    fetchedAt: null,
    everyMs: 0,
    error: null,
    behind: 0,
    blocked: null,
    moved: null,
  };
  #looking: Promise<void> | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #listeners = new Set<() => void>();
  /** The interval `start` was given; 0 until then. */
  #intervalMs = 0;
  /** Looks that failed in a row, for the backoff. */
  #failures = 0;
  /** When the last look began, for `nudge`'s throttle. */
  #lastLook = -Infinity;
  /** Whether a look has counted the checkout against origin yet. */
  #counted = false;

  constructor(options: UpstreamOptions) {
    this.#options = options;
  }

  status(): UpstreamStatus {
    return this.#status;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Looks now and every `intervalMs` after, longer while looks fail. Returns
   * how to stop.
   */
  start(intervalMs: number): () => void {
    this.#intervalMs = intervalMs;
    let stopped = false;
    const tick = async () => {
      await this.look();
      if (stopped) return;
      this.#timer = setTimeout(tick, this.#delay());
      Deno.unrefTimer(this.#timer);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(this.#timer);
    };
  }

  /** How long until the next scheduled look: doubled for each failure. */
  #delay(): number {
    const base = this.#intervalMs;
    if (base <= 0) return 0;
    return Math.min(
      base * 2 ** this.#failures,
      Math.max(base, MAX_BACKOFF_MS),
    );
  }

  /**
   * Looks now unless a look began in the last `NUDGE_MS`: a page of helm came
   * to the front, and what it shows should be fresh.
   */
  nudge(): Promise<void> {
    const now = this.#options.now ?? Date.now;
    if (now() - this.#lastLook < NUDGE_MS) {
      return this.#looking ?? Promise.resolve();
    }
    return this.look();
  }

  /**
   * Asks origin where its main is, fetches if that moved, and fast-forwards
   * if it can. One look at a time.
   */
  look(): Promise<void> {
    if (this.#options.held?.()) return Promise.resolve();
    if (!this.#looking) this.#lastLook = (this.#options.now ?? Date.now)();
    this.#looking ??= this.#look().catch((error) =>
      console.error("helm: looking for upstream updates failed", error)
    ).finally(() => this.#looking = null);
    return this.#looking;
  }

  async #look(): Promise<void> {
    const { dir } = this.#options;
    const remote = this.#options.remote ?? "origin";
    const branch = this.#options.branch ?? HOME_BRANCH;
    const now = this.#options.now ?? Date.now;
    const status = { ...this.#status };
    const upstream = `refs/remotes/${remote}/${branch}`;
    // Where origin's main is: one round trip, nothing downloaded.
    const asked = await git(dir, [
      "ls-remote",
      "--quiet",
      remote,
      `refs/heads/${branch}`,
    ], NETWORK_MS);
    if (!asked.ok) {
      this.#failures++;
      status.error = firstLine(asked.err);
      status.everyMs = this.#delay();
      this.#publish(status);
      return;
    }
    this.#failures = 0;
    status.checkedAt = now();
    status.error = null;
    status.everyMs = this.#delay();
    const there = asked.out.split(/\s+/)[0] ?? "";
    const here =
      (await git(dir, ["rev-parse", "--verify", "--quiet", upstream]))
        .out;
    if (there && there !== here) {
      // Only main, and no tags: the least there is to fetch.
      const fetched = await git(dir, [
        "fetch",
        "--quiet",
        "--no-tags",
        remote,
        branch,
      ], NETWORK_MS);
      if (fetched.ok) status.fetchedAt = now();
      else status.error = firstLine(fetched.err);
    } else if (this.#counted && status.behind === 0) {
      // Nothing new on origin and nothing waiting: nothing more to look at.
      this.#publish(status);
      return;
    }
    this.#counted = true;
    const counts = await git(dir, [
      "rev-list",
      "--left-right",
      "--count",
      `HEAD...${upstream}`,
    ]);
    const [ahead, behind] = counts.ok
      ? counts.out.split(/\s+/).map(Number)
      : [0, 0];
    status.behind = behind;
    status.blocked = null;
    if (behind > 0) {
      status.blocked = await this.#obstacle(branch, ahead);
      if (status.blocked === null) {
        const merged = await git(dir, [
          "merge",
          "--ff-only",
          "--quiet",
          upstream,
        ]);
        if (merged.ok) {
          const to = (await git(dir, ["rev-parse", "HEAD"])).out;
          status.behind = 0;
          status.moved = { at: now(), to };
        } else {
          status.blocked = `the fast-forward failed: ${firstLine(merged.err)}`;
        }
      }
    }
    this.#publish(status);
  }

  /**
   * Keeps `status`, and tells listeners if what it says changed: not merely
   * when it was checked or how often, which change on every look.
   */
  #publish(status: UpstreamStatus): void {
    const gist = ({ checkedAt: _c, everyMs: _e, ...rest }: UpstreamStatus) =>
      JSON.stringify(rest);
    const changed = gist(status) !== gist(this.#status);
    this.#status = status;
    if (changed) { for (const listener of this.#listeners) listener(); }
  }

  /** Why the checkout cannot be fast-forwarded, or null when it can. */
  async #obstacle(branch: string, ahead: number): Promise<string | null> {
    const dirt = await lookAtCheckout(this.#options.dir, branch);
    if (dirt && dirt.branch !== branch) {
      return `it is on ${dirt.branch ?? "a detached HEAD"}, not ${branch}`;
    }
    if (dirt && dirt.files.length > 0) {
      return `it has ${dirt.files.length} changed file(s) outside a worktree`;
    }
    if (ahead > 0) {
      return `it has ${ahead} commit(s) origin lacks, so it has diverged`;
    }
    return null;
  }
}

/** The lines `helm_status` gives for it. */
export function upstreamText(status: UpstreamStatus, now: number): string[] {
  const out: string[] = [];
  const ago = (ms: number) => {
    const seconds = Math.max(0, Math.round((now - ms) / 1000));
    return seconds < 90
      ? `${seconds} s ago`
      : `${Math.round(seconds / 60)} min ago`;
  };
  const every = status.everyMs >= 90_000
    ? `${Math.round(status.everyMs / 60_000)} min`
    : `${Math.round(status.everyMs / 1000)} s`;
  out.push(
    (status.everyMs > 0
      ? `helm asks origin where its main is every ${every}`
      : "helm asks origin where its main is only") +
      ", and when a page of helm comes to the front.",
  );
  out.push(
    status.checkedAt === null
      ? "origin has not answered yet."
      : `origin last answered ${ago(status.checkedAt)}` +
        (status.fetchedAt === null
          ? "."
          : `; helm last fetched from it ${ago(status.fetchedAt)}.`),
  );
  if (status.error) out.push(`The last look failed: ${status.error}`);
  if (status.behind > 0) {
    out.push(
      `origin's main has ${status.behind} commit(s) the checkout lacks` +
        (status.blocked
          ? `; it can't fast-forward because ${status.blocked}.`
          : "."),
    );
  } else {
    out.push("The checkout has everything on origin's main.");
  }
  if (status.moved) {
    out.push(
      `helm last fast-forwarded the checkout to ${
        status.moved.to.slice(0, 7)
      } ${ago(status.moved.at)}.`,
    );
  }
  return out;
}
