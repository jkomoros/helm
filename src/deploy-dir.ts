/**
 * The deploy directory: copies of commits, apart from the checkout agents land
 * in, that helm checks and runs. See docs/deploy-dir.md.
 *
 *   <checkout>/.deploy/<commit>/   one commit's files, exported by git
 *   <checkout>/.deploy/current     a symbolic link to the one launchd starts
 *   <checkout>/.deploy/good        a symbolic link to the last that ran healthy
 *   <checkout>/.deploy/boot.sh     launchd's start, the last good commit's own
 *   <checkout>/.deploy/rolled-back what boot.sh wrote when it went back to good
 *
 * It sits inside the checkout, ignored by git, so the guard that keeps
 * sessions out of the checkout keeps them out of it too. helm alone writes it.
 */

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { headCommit } from "./version.ts";

export const DEPLOY_DIR = ".deploy";
const CURRENT = "current";
const GOOD = "good";
/** Each start of a commit, `<commit> <seconds>`, written by boot.sh. */
const BOOTS = "boots";
export const ROLLED_BACK = "rolled-back";
const BOOT_SCRIPT = "boot.sh";
/** The commit boot.sh last posted a notification for. */
const NOTIFIED = "notified";

function parses(script: string): boolean {
  return new Deno.Command("/bin/sh", { args: ["-n", script], stderr: "null" })
    .outputSync().success;
}
/** Copies kept besides the one running and the one launchd would start. */
const KEPT = 4;

/** The checkout a directory of code belongs to: itself, unless a copy. */
export function checkoutOf(codeDir: string): string {
  const real = realpathSync(codeDir);
  return basename(dirname(real)) === DEPLOY_DIR ? dirname(dirname(real)) : real;
}

/** The commit a copy holds, or null for a checkout. */
export function deployedCommit(codeDir: string): string | null {
  const real = realpathSync(codeDir);
  return basename(dirname(real)) === DEPLOY_DIR ? basename(real) : null;
}

/**
 * The commit the code in a directory is: a copy's own, else its checkout's
 * HEAD. Ask git in the checkout, never in the copy: inside `.deploy` git finds
 * the checkout but sees only the ignored subdirectory, so it yields nothing.
 */
export function runningCommit(codeDir: string): string | null {
  return deployedCommit(codeDir) ?? headCommit(checkoutOf(codeDir));
}

export function deployPath(checkout: string, commit: string): string {
  return join(checkout, DEPLOY_DIR, commit);
}

/** The commit `current` points at, or null. */
export function currentDeploy(checkout: string): string | null {
  try {
    return basename(realpathSync(join(checkout, DEPLOY_DIR, CURRENT)));
  } catch {
    return null;
  }
}

/** The commit `good` points at, or null. */
export function goodDeploy(checkout: string): string | null {
  try {
    return basename(realpathSync(join(checkout, DEPLOY_DIR, GOOD)));
  } catch {
    return null;
  }
}

/** What boot.sh wrote when it went back to the last good commit. */
export interface RolledBack {
  /** The commit that would not stay up. */
  bad: string;
  /** The commit it went back to. */
  good: string;
  /** How often the bad one was started. */
  boots: number;
  /** When, in ms. */
  at: number;
  /** The tail of helm's log then. */
  log: string;
}

/** The rollback boot.sh last made, or null. */
export function readRolledBack(checkout: string): RolledBack | null {
  let text: string;
  try {
    text = Deno.readTextFileSync(join(checkout, DEPLOY_DIR, ROLLED_BACK));
  } catch {
    return null;
  }
  const [first, ...rest] = text.split("\n");
  const fields = new Map(
    first.split(" ").map((pair) => pair.split("=") as [string, string]),
  );
  const bad = fields.get("bad");
  const good = fields.get("good");
  if (!bad || !good) return null;
  return {
    bad,
    good,
    boots: Number(fields.get("boots") ?? 0),
    at: Number(fields.get("at") ?? 0) * 1000,
    log: rest.join("\n").trim(),
  };
}

/**
 * The commit has run healthy (docs/design/update-rollback.md): `good` points
 * at it, its boot.sh becomes launchd's start, and its starts are forgotten. A
 * rollback's note goes once another commit is good: the one it went back to
 * keeps it, so the banner still says why.
 */
export function markGood(
  checkout: string,
  commit: string,
  options: { script?: boolean } = {},
): void {
  const root = join(checkout, DEPLOY_DIR);
  const link = join(root, `.${GOOD}-${crypto.randomUUID()}`);
  Deno.symlinkSync(commit, link);
  Deno.renameSync(link, join(root, GOOD));
  const script = join(root, commit, "scripts", BOOT_SCRIPT);
  // Only a script that parses: launchd falls back only when there is none.
  if ((options.script ?? true) && existsSync(script) && parses(script)) {
    const scratch = join(root, `.${BOOT_SCRIPT}-${crypto.randomUUID()}`);
    Deno.copyFileSync(script, scratch);
    Deno.renameSync(scratch, join(root, BOOT_SCRIPT));
  }
  const gone = [BOOTS, NOTIFIED];
  if (readRolledBack(checkout)?.good !== commit) gone.push(ROLLED_BACK);
  for (const name of gone) {
    try {
      Deno.removeSync(join(root, name));
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }
}

/**
 * Once the code this process runs has served its own page and stayed up for
 * `afterMs`, calls `good`. If the page fails, `fail` is called with why, and
 * the process should exit, as a start that failed.
 */
export async function becomeGood(options: {
  check: () => Promise<string | null>;
  sleep: (ms: number) => Promise<void>;
  afterMs: number;
  good: () => void;
  fail: (problem: string) => void;
}): Promise<void> {
  const problem = await options.check();
  if (problem !== null) return options.fail(problem);
  await options.sleep(options.afterMs);
  options.good();
}

/**
 * A copy of the commit's files, made once. Made under another name and
 * renamed, so a copy that exists is whole. Older copies are pruned.
 */
export async function exportCommit(
  checkout: string,
  commit: string,
  options: { keep?: (string | null)[]; signal?: AbortSignal } = {},
): Promise<string> {
  const { keep = [], signal } = options;
  const path = deployPath(checkout, commit);
  if (existsSync(path)) return path;
  const root = join(checkout, DEPLOY_DIR);
  await Deno.mkdir(root, { recursive: true });
  const scratch = await Deno.makeTempDir({ dir: root, prefix: ".partial-" });
  try {
    const tarball = join(scratch, ".commit.tar");
    for (
      const [program, args] of [
        ["git", [
          "-C",
          checkout,
          "archive",
          "--format=tar",
          "-o",
          tarball,
          commit,
        ]],
        ["tar", ["-x", "-f", tarball, "-C", scratch]],
      ] as const
    ) {
      const { success, stderr } = await new Deno.Command(program, {
        args: [...args],
        stdout: "null",
        stderr: "piped",
        signal,
      }).output();
      if (!success) {
        throw new Error(
          `Copying ${commit.slice(0, 7)} failed: ${
            new TextDecoder().decode(stderr).trim()
          }`,
        );
      }
    }
    await Deno.remove(tarball);
    await Deno.rename(scratch, path);
  } catch (error) {
    await Deno.remove(scratch, { recursive: true }).catch(() => {});
    throw error;
  }
  // Newest first, by when it was copied rather than when it was committed.
  const now = new Date();
  await Deno.utime(path, now, now);
  prune(checkout, [commit, ...keep]);
  return path;
}

/** One commit's files as a gzipped tar: only what git tracks, so no data. */
export async function archiveCommit(
  checkout: string,
  commit: string | null,
): Promise<Uint8Array<ArrayBuffer>> {
  if (commit === null) throw new Error("helm does not know its own commit");
  const { success, stdout, stderr } = await new Deno.Command("git", {
    args: ["-C", checkout, "archive", "--format=tar.gz", commit],
    stdin: "null",
  }).output();
  if (!success) {
    throw new Error(`git archive: ${new TextDecoder().decode(stderr).trim()}`);
  }
  return new Uint8Array(stdout);
}

/** Points `current` at a copy that passed its checks: launchd starts it. */
export function setCurrent(checkout: string, commit: string): void {
  const root = join(checkout, DEPLOY_DIR);
  const link = join(root, `.${CURRENT}-${crypto.randomUUID()}`);
  Deno.symlinkSync(commit, link);
  // A rename replaces the old link at once: there is always one to start.
  Deno.renameSync(link, join(root, CURRENT));
}

/**
 * Removes all but the newest few copies. Never the one `current` or `good`
 * names, or
 * those in `keep` (the ones running). Leftovers of an interrupted copy go too.
 */
export function prune(checkout: string, keep: (string | null)[] = []): void {
  const root = join(checkout, DEPLOY_DIR);
  const kept = new Set([
    ...keep,
    currentDeploy(checkout),
    goodDeploy(checkout),
  ]);
  let entries: { name: string; time: number }[];
  try {
    entries = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({
        name: entry.name,
        time: statSync(join(root, entry.name)).mtimeMs,
      }));
  } catch {
    return;
  }
  const copies = entries.filter((entry) => !entry.name.startsWith("."))
    .sort((a, b) => b.time - a.time);
  const doomed = [
    ...copies.slice(KEPT).map((entry) => entry.name),
    // A copy under way is minutes old at most.
    ...entries.filter((entry) =>
      entry.name.startsWith(".partial-") && Date.now() - entry.time > 3600_000
    ).map((entry) => entry.name),
  ].filter((name) => !kept.has(name));
  for (const name of doomed) {
    try {
      Deno.removeSync(join(root, name), { recursive: true });
    } catch (error) {
      console.error(`helm: pruning deploy ${name} failed`, error);
    }
  }
}
