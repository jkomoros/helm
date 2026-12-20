/**
 * Brings what landed on origin's main into helm's checkout, on an install
 * where nothing else does.
 *
 * helm updates itself when its checkout's main moves (`watchHead` in
 * `deploy.ts`). On the install where sessions land helm's pull requests, they
 * move it: each landing ends in `git pull --ff-only origin main`. A second
 * install, on another Mac where no session lands anything, never moved, so it
 * never saw an update. This fetches origin's main now and then (plain git over
 * the network, no GitHub API) and, when the checkout is clean, on main and only
 * behind, fast-forwards it. The usual check and offer take over from there.
 *
 * It only ever fast-forwards, which is how CLAUDE.md says main may move. A
 * checkout with changes, on another branch, or with commits origin lacks is
 * left alone, and why is said in `helm_status` and the checkout's banner.
 *
 * Racing a session's own `pull --ff-only` is safe: git locks the ref and the
 * index, so one of the two wins and the other finds nothing to do or fails on
 * the lock; a failure is reported and the next look tries again.
 */

import { HOME_BRANCH, inspectCheckout } from "./host/checkout.ts";

/** What the last look at origin found. */
export interface UpstreamStatus {
  /** When origin was last fetched successfully, in ms; null if never. */
  fetchedAt: number | null;
  /** Why the last fetch failed, or null. */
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

interface Run {
  ok: boolean;
  out: string;
  err: string;
}

async function git(dir: string, args: string[]): Promise<Run> {
  const { success, stdout, stderr } = await new Deno.Command("git", {
    args: ["-C", dir, ...args],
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
    fetchedAt: null,
    error: null,
    behind: 0,
    blocked: null,
    moved: null,
  };
  #looking: Promise<void> | null = null;
  #timer: ReturnType<typeof setInterval> | undefined;
  #listeners = new Set<() => void>();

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

  /** Looks now and every `intervalMs` after. Returns how to stop. */
  start(intervalMs: number): () => void {
    void this.look();
    this.#timer = setInterval(() => void this.look(), intervalMs);
    Deno.unrefTimer(this.#timer);
    return () => clearInterval(this.#timer);
  }

  /** Fetches origin and fast-forwards if it can. One look at a time. */
  look(): Promise<void> {
    if (this.#options.held?.()) return Promise.resolve();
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
    const before = JSON.stringify(this.#status);
    const status = { ...this.#status };
    // Only main, and no tags: the least there is to fetch.
    const fetched = await git(dir, [
      "fetch",
      "--quiet",
      "--no-tags",
      remote,
      branch,
    ]);
    if (fetched.ok) {
      status.fetchedAt = now();
      status.error = null;
    } else {
      status.error = firstLine(fetched.err);
    }
    const upstream = `refs/remotes/${remote}/${branch}`;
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
      status.blocked = this.#obstacle(branch, ahead);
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
    this.#status = status;
    if (JSON.stringify(status) !== before) {
      for (const listener of this.#listeners) listener();
    }
  }

  /** Why the checkout cannot be fast-forwarded, or null when it can. */
  #obstacle(branch: string, ahead: number): string | null {
    const dirt = inspectCheckout(this.#options.dir, branch);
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
  const minutes = (ms: number) => Math.max(0, Math.round((now - ms) / 60_000));
  out.push(
    status.fetchedAt === null
      ? "origin has not been fetched yet."
      : `origin was last fetched ${minutes(status.fetchedAt)} min ago.`,
  );
  if (status.error) out.push(`The last fetch failed: ${status.error}`);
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
      } ${minutes(status.moved.at)} min ago.`,
    );
  }
  return out;
}
