/**
 * A change's lifecycle, for the overview: one line of stages read left to
 * right, PR → CI → landed → deployed → active, each done, pending or failed,
 * and left out where it does not apply.
 *
 * PR, CI and landed come from what landing and pull requests already look up
 * (`landing.ts`, `pulls.ts`). The stages after landing are per repository, and
 * are checks the user writes in helm.config.json (`lifecycle`), never in a
 * file inside the repository: helm runs them itself, outside any session, and
 * a repository's own file could make helm run anything. helm's own repository
 * needs none: its "deployed" is built in (`helmDeployed`).
 *
 * A check runs with no shell, with the landed commit in `HELM_COMMIT` and the
 * repository's primary checkout in `HELM_REPO`, and an environment stripped as
 * a session's is (`childEnv`). Exit 0 is done, 1 is pending, anything else or
 * a timeout is failed; the first line of its output is the detail. Checks run
 * only once the change has landed, when a page asks for landing, and each at
 * most once per (repository, commit) every `CHECK_REUSE_MS`. Nothing polls.
 */

import { isAbsolute, resolve } from "node:path";
import { childEnv } from "./child-env.ts";
import type { Runner } from "./pulls.ts";
import type {
  LifecycleStage,
  MemberLanding,
  PullSummary,
  StageState,
} from "./types.ts";

/** How long a check's answer is reused, refresh or not. */
export const CHECK_REUSE_MS = 60_000;
const DEFAULT_TIMEOUT_SECONDS = 20;
/** Landing waits on its checks, so none may hold it long. */
const MAX_TIMEOUT_SECONDS = 60;
/** A stage's name is a short label on a strip. */
const MAX_NAME = 24;
const MAX_DETAIL = 120;
/** What is read of a check's output; the rest is drained and dropped. */
const MAX_OUTPUT = 16_384;
/** After a timeout, how long helm waits for the killed check to go. */
const KILL_GRACE_MS = 2000;

export interface StageCheck {
  /** "deployed", "active", or a short label of the user's. */
  name: string;
  /** The program and its arguments, run with no shell. */
  command: string[];
  /** Where it runs: relative to the repository's root. Left out, the root. */
  cwd?: string;
  timeoutSeconds?: number;
}

/**
 * By the repository's primary checkout (`~` allowed), or its GitHub
 * `owner/name` as its `origin` remote names it.
 */
export type LifecycleConfig = Record<string, { stages: StageCheck[] }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The `lifecycle` part of the config, refused whole if any of it is wrong. */
export function lifecycleConfig(raw: unknown): LifecycleConfig {
  if (raw === undefined || raw === null) return {};
  const fail = (what: string): never => {
    throw new Error(`helm config: lifecycle${what}`);
  };
  if (!isRecord(raw)) fail(" must be an object of repositories");
  const config: LifecycleConfig = {};
  for (const [repo, entry] of Object.entries(raw as Record<string, unknown>)) {
    const at = `["${repo}"]`;
    if (!repo.trim()) fail(" has an empty repository name");
    if (!isRecord(entry) || !Array.isArray(entry.stages)) {
      fail(`${at} must be { "stages": [...] }`);
    }
    const given = entry as Record<string, unknown>;
    for (const key of Object.keys(given)) {
      if (key !== "stages") fail(`${at} has unknown key ${key}`);
    }
    const stages = (given.stages as unknown[]).map((stage, index) => {
      const where = `${at}.stages[${index}]`;
      if (!isRecord(stage)) return fail(`${where} must be an object`);
      for (const key of Object.keys(stage)) {
        if (!["name", "command", "cwd", "timeoutSeconds"].includes(key)) {
          fail(`${where} has unknown key ${key}`);
        }
      }
      const { name, command, cwd, timeoutSeconds } = stage;
      if (
        typeof name !== "string" || !name.trim() || name.length > MAX_NAME
      ) fail(`${where}.name must be a label of 1 to ${MAX_NAME} characters`);
      if (
        !Array.isArray(command) || command.length === 0 ||
        command.some((part) => typeof part !== "string") ||
        !(command[0] as string).trim()
      ) fail(`${where}.command must be a non-empty list of strings`);
      // A relative path would be found in whatever directory the check runs
      // in: a program is a bare name on PATH, or absolute, or under `~`.
      const program = (command as string[])[0];
      if (
        program.includes("/") && !program.startsWith("/") &&
        !program.startsWith("~/")
      ) fail(`${where}.command's program must be a bare name or a full path`);
      if (cwd !== undefined && (typeof cwd !== "string" || !cwd.trim())) {
        fail(`${where}.cwd must be a path`);
      }
      if (
        timeoutSeconds !== undefined &&
        (typeof timeoutSeconds !== "number" || !(timeoutSeconds > 0) ||
          timeoutSeconds > MAX_TIMEOUT_SECONDS)
      ) {
        fail(
          `${where}.timeoutSeconds must be from 1 to ${MAX_TIMEOUT_SECONDS}`,
        );
      }
      return {
        name: (name as string).trim(),
        command: command as string[],
        ...(cwd !== undefined ? { cwd: cwd as string } : {}),
        ...(timeoutSeconds !== undefined
          ? { timeoutSeconds: timeoutSeconds as number }
          : {}),
      };
    });
    config[repo] = { stages };
  }
  return config;
}

function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? `${home}/${path.slice(2)}` : path;
}

/**
 * The checks configured for a repository: by its primary checkout's path,
 * else by the GitHub `owner/name` its `origin` remote names. Never by a
 * folder's name alone, which any directory an agent makes could share.
 * Null when none are.
 */
export function checksFor(
  config: LifecycleConfig,
  repoRoot: string,
  origin: string | null,
  home = Deno.env.get("HOME") ?? "",
): StageCheck[] | null {
  const root = resolve(repoRoot);
  const keys = Object.keys(config);
  const byPath = keys.find((key) => {
    const path = expandHome(key, home);
    return isAbsolute(path) && resolve(path) === root;
  });
  const github = origin ? githubName(origin) : null;
  const byGithub = github
    ? keys.find((key) => key.toLowerCase() === github.toLowerCase())
    : undefined;
  const key = byPath ?? byGithub;
  return key === undefined ? null : config[key].stages;
}

/** `owner/name` from a GitHub remote URL, ssh or https; else null. */
export function githubName(url: string): string | null {
  const match = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(
    url.trim(),
  );
  return match?.[1] ?? null;
}

/**
 * The pull request that is this change: the newest-first one whose head is
 * the session's branch. Not one its log merely links, which an agent could
 * name to make the change read as landed.
 */
export function changePull(
  member: Pick<MemberLanding, "branch" | "pulls">,
): PullSummary | null {
  if (member.branch === null) return null;
  return member.pulls.find((pull) => pull.branch === member.branch) ?? null;
}

const PULL_STAGE: Record<PullSummary["state"], StageState> = {
  open: "pending",
  draft: "pending",
  merged: "done",
  closed: "failed",
};

/**
 * The stages up to and including landing, and whether it has landed and on
 * which commit. Nothing when there is no change to follow: no pull request
 * and nothing committed or uncommitted of its own.
 */
export function changeStages(
  member: Pick<
    MemberLanding,
    "branch" | "pulls" | "state" | "ahead" | "commit"
  >,
): { stages: LifecycleStage[]; landed: boolean; commit: string | null } {
  const pull = changePull(member);
  const stages: LifecycleStage[] = [];
  if (pull) {
    stages.push({
      name: "PR",
      state: PULL_STAGE[pull.state],
      detail: `#${pull.number} ${pull.state}`,
      url: pull.url,
    });
    // No checks at all: the repository has no CI, so no stage.
    if (pull.checks !== "none") {
      stages.push({
        name: "CI",
        state: pull.checks === "passing"
          ? "done"
          : pull.checks === "failing"
          ? "failed"
          : "pending",
        detail: pull.checks === "passing"
          ? `${pull.passed} passed`
          : pull.checks === "failing"
          ? `${pull.failed} failing`
          : `${pull.pending} pending`,
        url: pull.url,
      });
    }
  }
  const merged = pull?.state === "merged";
  const landed = merged || member.state === "landed";
  if (landed) {
    stages.push({ name: "landed", state: "done", detail: null });
  } else if (
    member.state === "committed" || member.state === "uncommitted" ||
    pull?.state === "open" || pull?.state === "draft"
  ) {
    stages.push({
      name: "landed",
      state: "pending",
      detail: member.state === "uncommitted"
        ? "uncommitted"
        : member.state === "committed" && member.ahead > 0
        ? `${member.ahead} commit${member.ahead === 1 ? "" : "s"} not landed`
        : null,
    });
  }
  const commit = merged
    ? pull?.mergeCommit ?? null
    : landed
    ? member.commit ?? null
    : null;
  return { stages, landed, commit };
}

/** What a check's exit says. */
export function stageOfExit(
  name: string,
  outcome: CheckOutcome,
): LifecycleStage {
  const line = outcome.stdout.split("\n").map((each) => each.trim())
    .find(Boolean) ?? "";
  const detail = outcome.timedOut
    ? `timed out${line ? `: ${line}` : ""}`
    : outcome.error
    ? outcome.error
    : line || (outcome.code === 0 || outcome.code === 1
      ? null
      : `exited ${outcome.code ?? "on a signal"}`);
  const state: StageState = outcome.timedOut || outcome.error
    ? "failed"
    : outcome.code === 0
    ? "done"
    : outcome.code === 1
    ? "pending"
    : "failed";
  return {
    name,
    state,
    detail: detail ? detail.slice(0, MAX_DETAIL) : null,
  };
}

/** What a check's environment holds: helm's, stripped, and the two given. */
export function checkEnv(
  base: Record<string, string>,
  commit: string,
  repo: string,
): Record<string, string> {
  return {
    ...childEnv(base),
    HELM_COMMIT: commit,
    HELM_REPO: repo,
  };
}

export interface CheckOutcome {
  /** The exit code; null when killed. */
  code: number | null;
  stdout: string;
  timedOut: boolean;
  /** Why it could not be run at all. */
  error?: string;
}

/** Runs a check's command, no shell, no input, within a time limit. */
export type CheckRunner = (
  command: string[],
  options: { cwd: string; env: Record<string, string>; timeoutMs: number },
) => Promise<CheckOutcome>;

/** Reads at most `MAX_OUTPUT` bytes of a stream, and drains the rest. */
async function readCapped(stream: ReadableStream<Uint8Array>): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    if (size < MAX_OUTPUT) {
      chunks.push(chunk.slice(0, MAX_OUTPUT - size));
      size += chunk.length;
    }
  }
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return new TextDecoder().decode(all);
}

/** Runs a check for real. */
export const runCheck: CheckRunner = async (command, options) => {
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command(command[0], {
      args: command.slice(1),
      cwd: options.cwd,
      env: options.env,
      clearEnv: true,
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).spawn();
  } catch (error) {
    return {
      code: null,
      stdout: "",
      timedOut: false,
      error:
        `could not run ${command[0]}: ${
          error instanceof Error ? error.message : String(error)
        }`.split("\n")[0],
    };
  }
  let timedOut = false;
  const output = readCapped(child.stdout);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((done) => {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Gone already.
      }
      // A grandchild may hold the output open: do not wait on it for long.
      setTimeout(() => done("late"), KILL_GRACE_MS);
    }, options.timeoutMs);
  });
  try {
    const status = await Promise.race([child.status, late]);
    if (status === "late") return { code: null, stdout: "", timedOut: true };
    // Exited: a grandchild holding the output open is not waited on long.
    const grace = new Promise<"late">((done) =>
      setTimeout(() => done("late"), KILL_GRACE_MS)
    );
    const stdout = await Promise.race([output, late, grace]);
    return {
      code: status.signal ? null : status.code,
      stdout: stdout === "late" ? "" : stdout,
      timedOut,
    };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Runs the configured checks of a landed commit, at most once per
 * (repository, commit, check) every `CHECK_REUSE_MS`: a refresh does not
 * run them again sooner. Two asks at once share one run.
 */
export class LifecycleChecker {
  #run: CheckRunner;
  #now: () => number;
  #env: () => Record<string, string>;
  #cache = new Map<string, { at: number; stage: LifecycleStage }>();
  #inFlight = new Map<string, Promise<LifecycleStage>>();

  constructor(
    run: CheckRunner = runCheck,
    now: () => number = Date.now,
    env: () => Record<string, string> = () => Deno.env.toObject(),
  ) {
    this.#run = run;
    this.#now = now;
    this.#env = env;
  }

  /**
   * The stages after landing. Before it has landed, or with its commit not
   * known, each is pending and nothing runs.
   */
  stages(
    checks: StageCheck[],
    repo: string,
    commit: string | null,
  ): Promise<LifecycleStage[]> {
    return Promise.all(checks.map((check) => {
      if (!commit) {
        return Promise.resolve({
          name: check.name,
          state: "pending" as const,
          detail: null,
        });
      }
      return this.#check(check, repo, commit);
    }));
  }

  #check(
    check: StageCheck,
    repo: string,
    commit: string,
  ): Promise<LifecycleStage> {
    const key = JSON.stringify([repo, commit, check]);
    const cached = this.#cache.get(key);
    if (cached && this.#now() - cached.at < CHECK_REUSE_MS) {
      return Promise.resolve(cached.stage);
    }
    const running = this.#inFlight.get(key);
    if (running) return running;
    // `~` is the user's home, as elsewhere in the config; nothing else of
    // a shell's is.
    const home = this.#env().HOME ?? "";
    const cwd = check.cwd ? resolve(repo, expandHome(check.cwd, home)) : repo;
    const command = [
      expandHome(check.command[0], home),
      ...check.command.slice(1),
    ];
    const timeoutMs = (check.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) *
      1000;
    const run = this.#run(command, {
      cwd,
      env: checkEnv(this.#env(), commit, repo),
      timeoutMs,
    }).catch((error): CheckOutcome => ({
      code: null,
      stdout: "",
      timedOut: false,
      error: error instanceof Error ? error.message : String(error),
    })).then((outcome) => {
      const stage = stageOfExit(check.name, outcome);
      const at = this.#now();
      // Old commits' answers go, so the cache stays small.
      for (const [old, entry] of this.#cache) {
        if (at - entry.at >= CHECK_REUSE_MS) this.#cache.delete(old);
      }
      this.#cache.set(key, { at, stage });
      return stage;
    }).finally(() => this.#inFlight.delete(key));
    this.#inFlight.set(key, run);
    return run;
  }
}

/**
 * helm's own "deployed", built in: whether the running helm's live commit
 * has the landed one. Before landing, or with either commit unknown, pending.
 * "Active" is left out: every open page reloads onto a new version by itself
 * (`deploy.ts`), and which have not yet is not known here.
 */
export async function helmDeployed(
  git: Runner,
  helmDir: string,
  commit: string | null,
  live: string | null,
): Promise<LifecycleStage> {
  const name = "deployed";
  if (!commit) return { name, state: "pending", detail: null };
  if (!live) {
    return { name, state: "pending", detail: "running commit unknown" };
  }
  if (live === commit) {
    return { name, state: "done", detail: `running ${live.slice(0, 7)}` };
  }
  const result = await git(
    "git",
    ["merge-base", "--is-ancestor", commit, live],
    helmDir,
  );
  return result.ok
    ? { name, state: "done", detail: `running ${live.slice(0, 7)}` }
    : { name, state: "pending", detail: `running ${live.slice(0, 7)}` };
}
