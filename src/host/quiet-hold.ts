/**
 * Quiet's backstop (docs/quiet.md, "Builds already running"): while a demo
 * holds a session, a build or test run among its agent's descendants is
 * suspended (SIGSTOP), and continued (SIGCONT) when the demo ends or the
 * user takes up the family. The command check stops what it can read before
 * it runs; this catches what it could not: a command that was let through,
 * a script that builds, a turn that began before the demo.
 *
 * Only processes descended from a helm-run agent are ever signalled, and
 * never an agent process itself. Which pids are held is kept in a table, so
 * a helm that stops or crashes mid-demo continues them on its next start.
 */

import type { DatabaseSync } from "node:sqlite";
import { basename } from "node:path";
import {
  type AgentProcess,
  commandLabel,
  type Proc,
  processTree,
} from "./load.ts";

export type HoldSignal = "SIGSTOP" | "SIGCONT";

/** Executables that are a build or a test run, whatever their arguments. */
const HEAVY_EXES = new Set([
  "xcodebuild",
  "swift-frontend",
  "swift-build",
  "swift-test",
  "swiftc",
  "xctest",
  "clang",
  "clang++",
  "rustc",
  "cargo",
  "gradle",
  "gradlew",
  "mvn",
  "make",
  "gmake",
  "ninja",
  "bazel",
  "pytest",
  "jest",
  "vitest",
  "mocha",
  "playwright",
  "webpack",
]);

/** Short names (`commandLabel`) of builds and test runs under a runner. */
const HEAVY_LABELS =
  /^(pytest|jest|vitest|mocha|playwright|webpack|deno (test|bench|compile)|go (build|test)|swift (build|test)|(npm|pnpm|yarn|bun) (test|run (build|test)\S*))$/;

/** What a process is, as a build or test run ("xcodebuild"), or null. */
export function heavyProcess(args: string): string | null {
  const first = args.trim().split(/\s+/)[0] ?? "";
  const exe = basename(first).replace(/^-/, "");
  if (HEAVY_EXES.has(exe)) return exe;
  const label = commandLabel(args);
  return label !== null && HEAVY_LABELS.test(label) ? label : null;
}

/** A build to hold: its topmost heavy process and all under it. */
export interface HeavyGroup {
  sessionId: string;
  what: string;
  /** Top-down: the group's root first. */
  pids: number[];
}

/**
 * The builds and test runs under each session's agent process. A nested
 * agent process (a session's sub-agent run as its own) is its own session's,
 * and is never in a group.
 */
export function heavyGroups(
  procs: Proc[],
  helmPid: number,
  agents: AgentProcess[],
): HeavyGroup[] {
  const { children, owner } = processTree(procs, helmPid, agents);
  const groups: HeavyGroup[] = [];
  for (const [rootPid, sessionId] of owner) {
    const walk = [...(children.get(rootPid) ?? [])];
    while (walk.length) {
      const proc = walk.pop()!;
      if (owner.has(proc.pid)) continue;
      const what = heavyProcess(proc.args);
      if (what === null) {
        walk.push(...(children.get(proc.pid) ?? []));
        continue;
      }
      const pids: number[] = [];
      const under = [proc];
      while (under.length) {
        const next = under.shift()!;
        if (owner.has(next.pid) || next.pid === helmPid) continue;
        pids.push(next.pid);
        under.push(...(children.get(next.pid) ?? []));
      }
      groups.push({ sessionId, what, pids });
    }
  }
  return groups;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS quiet_held (
  pid INTEGER PRIMARY KEY,
  root INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  what TEXT NOT NULL
)`;

/** One build held, as the page shows it. */
export interface HeldBuild {
  sessionId: string;
  what: string;
}

export interface QuietHoldOptions {
  db: DatabaseSync;
  helmPid: number;
  /** Sends a signal; throws if the process is gone. Left out, `Deno.kill`. */
  signal?: (pid: number, signal: HoldSignal) => void;
  /** A build was held or let go: for the transcript. */
  logged(sessionId: string, held: boolean, what: string): void;
  /** What is held changed: tell the pages. */
  changed(): void;
}

interface Row {
  pid: number;
  root: number;
  session_id: string;
  what: string;
}

export class QuietHold {
  readonly #options: QuietHoldOptions;
  readonly #signal: (pid: number, signal: HoldSignal) => void;

  constructor(options: QuietHoldOptions) {
    this.#options = options;
    this.#signal = options.signal ??
      ((pid, signal) => Deno.kill(pid, signal));
    options.db.exec(SCHEMA);
  }

  #rows(): Row[] {
    return this.#options.db.prepare(
      "SELECT pid, root, session_id, what FROM quiet_held",
    ).all() as unknown as Row[];
  }

  /** The builds held now, one per group. */
  held(): HeldBuild[] {
    const seen = new Set<number>();
    const builds: HeldBuild[] = [];
    for (const row of this.#rows()) {
      if (seen.has(row.root)) continue;
      seen.add(row.root);
      builds.push({ sessionId: row.session_id, what: row.what });
    }
    return builds;
  }

  #send(pid: number, signal: HoldSignal): boolean {
    try {
      this.#signal(pid, signal);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Continues every pid a past run left held: on start, after a stop or a
   * crash mid-demo. A pid since reused by another process is only sent a
   * SIGCONT, which a running process ignores.
   */
  resumeLeftover(): void {
    const rows = this.#rows();
    if (rows.length === 0) return;
    for (const row of rows) this.#send(row.pid, "SIGCONT");
    this.#options.db.exec("DELETE FROM quiet_held");
    this.#options.changed();
  }

  /**
   * Continues what no longer should be held: its session is not held by the
   * demo now, or (with `under`, the pids of builds under sessions now) the
   * process has left its session's tree, as when its agent was stopped.
   */
  release(holds: (sessionId: string) => boolean, under?: Set<number>): void {
    const rows = this.#rows();
    const go = rows.filter((row) =>
      !holds(row.session_id) || (under !== undefined && !under.has(row.pid))
    );
    if (go.length === 0) return;
    // Bottom-up: the children run again before the parent that waits on them.
    for (const row of [...go].reverse()) this.#send(row.pid, "SIGCONT");
    const remove = this.#options.db.prepare(
      "DELETE FROM quiet_held WHERE pid = ?",
    );
    const told = new Set<number>();
    for (const row of go) {
      remove.run(row.pid);
      if (told.has(row.root)) continue;
      told.add(row.root);
      this.#options.logged(row.session_id, false, row.what);
    }
    this.#options.changed();
  }

  /**
   * One sample: continues what should not be held, then stops the builds
   * under every session the demo holds.
   */
  sweep(
    procs: Proc[],
    agents: AgentProcess[],
    holds: (sessionId: string) => boolean,
  ): void {
    const groups = heavyGroups(procs, this.#options.helmPid, agents);
    const under = new Set(groups.flatMap((group) => group.pids));
    this.release(holds, under);
    const held = new Set(this.#rows().map((row) => row.pid));
    const insert = this.#options.db.prepare(
      `INSERT OR REPLACE INTO quiet_held (pid, root, session_id, what)
       VALUES (?, ?, ?, ?)`,
    );
    let changed = false;
    for (const group of groups) {
      if (!holds(group.sessionId)) continue;
      const fresh = group.pids.filter((pid) => !held.has(pid));
      if (fresh.length === 0) continue;
      // The group's root, when already held, names the group.
      const root = group.pids[0];
      const isNew = !held.has(root);
      for (const pid of fresh) {
        // Top-down: a parent stopped first starts nothing more.
        if (this.#send(pid, "SIGSTOP")) {
          insert.run(pid, root, group.sessionId, group.what);
          changed = true;
        }
      }
      if (isNew) this.#options.logged(group.sessionId, true, group.what);
    }
    if (changed) this.#options.changed();
  }
}
