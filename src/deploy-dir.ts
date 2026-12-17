/**
 * The deploy directory: copies of commits, apart from the checkout agents land
 * in, that helm checks and runs. See docs/deploy-dir.md.
 *
 *   <checkout>/.deploy/<commit>/   one commit's files, exported by git
 *   <checkout>/.deploy/current     a symbolic link to the one launchd starts
 *
 * It sits inside the checkout, ignored by git, so the guard that keeps
 * sessions out of the checkout keeps them out of it too. helm alone writes it.
 */

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { headCommit } from "./version.ts";

export const DEPLOY_DIR = ".deploy";
const CURRENT = "current";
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
 * Removes all but the newest few copies. Never the one `current` names, or
 * those in `keep` (the ones running). Leftovers of an interrupted copy go too.
 */
export function prune(checkout: string, keep: (string | null)[] = []): void {
  const root = join(checkout, DEPLOY_DIR);
  const kept = new Set([...keep, currentDeploy(checkout)]);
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
