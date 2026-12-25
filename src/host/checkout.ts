/**
 * Linked worktrees, and helm's live checkout when something was done in it
 * anyway. Everything here is git run on this Mac, in directories the host
 * names: making a worktree for a new session, seeing whether the checkout
 * helm runs from has changes or is off its branch, and moving such changes
 * into worktrees of their own without losing any.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { validBranchName } from "../branch-name.ts";
import { held } from "./loop-watch.ts";
import { realDir } from "./real-dir.ts";

/** The branch helm's checkout is meant to be on. */
export const HOME_BRANCH = "main";

export class GitError extends Error {}

function git(dir: string, args: string[], allowFail = false): string {
  // Named in helm's log if it holds the event loop for long (`loop-watch`).
  const { success, stdout, stderr } = held(
    `git ${args[0]} in ${dir}`,
    () =>
      new Deno.Command("git", {
        args: ["-C", dir, ...args],
        stdout: "piped",
        stderr: "piped",
        env: { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      }).outputSync(),
  );
  const out = new TextDecoder().decode(stdout);
  if (!success && !allowFail) {
    throw new GitError(
      `git ${args[0]} failed: ${new TextDecoder().decode(stderr).trim()}`,
    );
  }
  return success ? out : "";
}

/**
 * `git`, without holding the event loop while it runs. What can take long (a
 * `status` of a big tree, a `worktree add` that checks one out) or runs on a
 * timer goes through this: the synchronous `git` above stops every session
 * and every page for as long as git takes, which under load was seconds
 * (docs/perf.md, 2026-12-25). It is left for the quick asks of code that
 * must read and act in one step.
 */
async function gitAsync(
  dir: string,
  args: string[],
  allowFail = false,
): Promise<string> {
  const { success, stdout, stderr } = await new Deno.Command("git", {
    args: ["-C", dir, ...args],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    env: { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
  }).output();
  const out = new TextDecoder().decode(stdout);
  if (!success && !allowFail) {
    throw new GitError(
      `git ${args[0]} failed: ${new TextDecoder().decode(stderr).trim()}`,
    );
  }
  return success ? out : "";
}

/** Whether `dir` is the top of a repository's primary checkout. */
export function isPrimaryCheckout(dir: string): boolean {
  const out = git(dir, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
    "--show-toplevel",
  ], true).trim().split("\n");
  if (out.length < 2) return false;
  const [common, top] = out;
  try {
    return realpathSync(top) === realpathSync(dir) &&
      realpathSync(common) === realpathSync(join(top, ".git"));
  } catch {
    return false;
  }
}

/**
 * Whether `dir` is the top of a linked worktree: its `.git` is a file that
 * points into a repository's `worktrees/`. Read without running git, so a
 * list of folders can be checked cheaply. A submodule's `.git` is a file
 * too, but points into `modules/`.
 */
export function isLinkedWorktree(dir: string): boolean {
  try {
    const text = Deno.readTextFileSync(join(dir, ".git"));
    const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1];
    return !!gitdir && /\/worktrees\/[^/]+\/?$/.test(gitdir);
  } catch {
    return false;
  }
}

/** The top of the linked worktree `dir` is in, or null when it is in none. */
export function linkedWorktreeTop(dir: string): string | null {
  const top = git(dir, ["rev-parse", "--show-toplevel"], true).trim();
  return top && isLinkedWorktree(top) ? top : null;
}

/**
 * The folders a new session is offered, from the repositories sessions ran
 * in (most recent first): each once by its real path (a repository renamed
 * with a symlink left at its old name is offered once, under the new name,
 * as recent as either), only those still there, and never a linked worktree
 * or anything under the directory helm makes worktrees in.
 */
export function folderChoices(
  roots: Iterable<string>,
  worktreesRoot: string,
  limit: number,
  real: (dir: string) => string | null = realDir,
  linked: (dir: string) => boolean = isLinkedWorktree,
): string[] {
  const trimmed = worktreesRoot.replace(/\/+$/, "");
  const unders = new Set([trimmed, real(trimmed) ?? trimmed]);
  const inWorktrees = (dir: string) =>
    [...unders].some((under) => dir === under || dir.startsWith(`${under}/`));
  const chosen = new Set<string>();
  for (const root of new Set(roots)) {
    if (chosen.size >= limit) break;
    if (inWorktrees(root)) continue;
    const resolved = real(root);
    if (!resolved || chosen.has(resolved) || inWorktrees(resolved)) continue;
    if (linked(resolved)) continue;
    chosen.add(resolved);
  }
  return [...chosen];
}

/**
 * The paths among `roots` that are symlinks to another folder, each with
 * the real path it stands for: what the page needs to show an old name it
 * kept (its last directory) as the new one.
 */
export function folderAliases(
  roots: Iterable<string>,
  real: (dir: string) => string | null = realDir,
): Record<string, string> {
  const aliases: Record<string, string> = {};
  for (const root of new Set(roots)) {
    const resolved = real(root);
    if (resolved && resolved !== root) aliases[root] = resolved;
  }
  return aliases;
}

/** The linked worktrees git lists for a repository, without the primary. */
export function listWorktrees(repoRoot: string): string[] {
  const out = git(repoRoot, ["worktree", "list", "--porcelain"], true);
  const paths = out.split("\n").filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
  return paths.slice(1);
}

/**
 * Where a new worktree for `branch` goes: beside the repository's other
 * linked worktrees when they share a directory, else
 * `<fallbackRoot>/<repository>/<branch>`.
 */
export function worktreePlace(
  repoRoot: string,
  branch: string,
  fallbackRoot: string,
): string {
  const leaf = branch.replaceAll("/", "-");
  const counts = new Map<string, number>();
  for (const path of listWorktrees(repoRoot)) {
    const parent = dirname(path);
    counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  const [parent] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  return join(parent ?? join(fallbackRoot, basename(repoRoot)), leaf);
}

/**
 * `uniqueBranch` and `addWorktree` for a new session: the same, without
 * holding the event loop while git checks the tree out. One at a time for a
 * repository, so two sessions started together neither take one name nor
 * meet in git's own locks.
 */
export function makeWorktree(
  repoRoot: string,
  /** The branch to make, or what to name one after when it is taken. */
  branch: { exact: string } | { like: string },
  fallbackRoot: string,
): Promise<string> {
  const make = async () => {
    const hasBranch = async (name: string) =>
      (await gitAsync(
        repoRoot,
        ["show-ref", "--verify", `refs/heads/${name}`],
        true,
      )) !== "";
    const place = (name: string) => worktreePlace(repoRoot, name, fallbackRoot);
    let name: string;
    if ("exact" in branch) {
      name = branch.exact;
      if (!validBranchName(name)) {
        throw new GitError(`"${name}" is not a branch name helm will make.`);
      }
      if (await hasBranch(name)) {
        throw new GitError(
          `A branch named ${name} already exists in ${repoRoot}. Choose another name.`,
        );
      }
      if (existsSync(place(name))) {
        throw new GitError(
          `${place(name)} already exists. Choose another branch name.`,
        );
      }
    } else {
      name = branch.like;
      for (let n = 2; await hasBranch(name) || existsSync(place(name)); n++) {
        name = `${branch.like}-${n}`;
      }
      if (!validBranchName(name)) {
        throw new GitError(`"${name}" is not a branch name helm will make.`);
      }
    }
    const path = worktreePlace(repoRoot, name, fallbackRoot);
    const from = (await gitAsync(repoRoot, ["rev-parse", "HEAD"])).trim();
    mkdirSync(dirname(path), { recursive: true });
    await gitAsync(repoRoot, ["worktree", "add", "-b", name, path, from]);
    return realpathSync(path);
  };
  const before = making.get(repoRoot) ?? Promise.resolve();
  const made = before.then(make, make);
  const settled = made.then(() => {}, () => {});
  making.set(repoRoot, settled);
  settled.then(() => {
    if (making.get(repoRoot) === settled) making.delete(repoRoot);
  });
  return made;
}
/**
 * Takes back a worktree `makeWorktree` just made, and its branch, when the
 * session it was for is not started after all. Nothing is in it yet.
 */
export async function dropWorktree(
  repoRoot: string,
  path: string,
): Promise<void> {
  const branch = (await gitAsync(
    path,
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    true,
  )).trim();
  await gitAsync(repoRoot, ["worktree", "remove", "--force", path], true);
  if (branch) await gitAsync(repoRoot, ["branch", "-D", branch], true);
}
/** The worktree being made in each repository, for the next to wait on. */
const making = new Map<string, Promise<void>>();

export function branchExists(repoRoot: string, branch: string): boolean {
  return new Deno.Command("git", {
    args: [
      "-C",
      repoRoot,
      "show-ref",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ],
    stdout: "null",
    stderr: "null",
  }).outputSync().success;
}

/**
 * Makes a linked worktree of `repoRoot` on a new branch, from the commit the
 * primary checkout has checked out (or `base`), and returns its real path.
 */
export function addWorktree(
  repoRoot: string,
  branch: string,
  fallbackRoot: string,
  base?: string,
): string {
  if (!validBranchName(branch)) {
    throw new GitError(`"${branch}" is not a branch name helm will make.`);
  }
  if (branchExists(repoRoot, branch)) {
    throw new GitError(
      `A branch named ${branch} already exists in ${repoRoot}. Choose another name.`,
    );
  }
  const path = worktreePlace(repoRoot, branch, fallbackRoot);
  if (existsSync(path)) {
    throw new GitError(`${path} already exists. Choose another branch name.`);
  }
  const from = base ?? git(repoRoot, ["rev-parse", "HEAD"]).trim();
  mkdirSync(dirname(path), { recursive: true });
  git(repoRoot, ["worktree", "add", "-b", branch, path, from]);
  return realpathSync(path);
}

/** One path `git status` lists. */
export interface CheckoutFile {
  /** Relative to the checkout. */
  path: string;
  /** git's two-letter status: ` M`, `A `, `??` and so on. */
  status: string;
  /** For a rename or copy, where it came from. */
  from?: string;
}

/** How helm's checkout differs from being clean and on its branch. */
export interface CheckoutDirt {
  /** The branch checked out, or null when HEAD is detached. */
  branch: string | null;
  head: string;
  /** Tracked changes and untracked files that are not ignored. */
  files: CheckoutFile[];
}

/**
 * What is out of place in a checkout: changes to tracked files, untracked
 * files that are not ignored, or another branch than `home` checked out.
 * Null when there is none of these.
 */
export function inspectCheckout(
  dir: string,
  home = HOME_BRANCH,
): CheckoutDirt | null {
  const head = git(dir, ["rev-parse", "HEAD"], true).trim();
  if (!head) return null;
  const branch = git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"], true)
    .trim() || null;
  const raw = git(dir, STATUS_ARGS);
  return checkoutDirt(head, branch, raw, home);
}

const STATUS_ARGS = [
  "status",
  "--porcelain=v1",
  "-z",
  "--untracked-files=all",
  "--no-renames",
];

/**
 * `inspectCheckout` without holding the event loop: for the look helm takes
 * at its own checkout every few seconds.
 */
export async function lookAtCheckout(
  dir: string,
  home = HOME_BRANCH,
): Promise<CheckoutDirt | null> {
  const head = (await gitAsync(dir, ["rev-parse", "HEAD"], true)).trim();
  if (!head) return null;
  const branch =
    (await gitAsync(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"], true))
      .trim() || null;
  return checkoutDirt(head, branch, await gitAsync(dir, STATUS_ARGS), home);
}

function checkoutDirt(
  head: string,
  branch: string | null,
  raw: string,
  home: string,
): CheckoutDirt | null {
  const parts = raw.split("\0");
  const files: CheckoutFile[] = [];
  for (let index = 0; index < parts.length; index++) {
    const entry = parts[index];
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const path = entry.slice(3);
    if (status[0] === "R" || status[0] === "C") {
      files.push({ path, status, from: parts[++index] });
    } else {
      files.push({ path, status });
    }
  }
  if (files.length === 0 && branch === home) return null;
  return { branch, head, files };
}

/** Files that go together into one worktree. */
export interface RescueGroup {
  /** What names the branch: `<repo>-wip-<short>`. */
  short: string;
  /** Paths relative to the checkout, as `inspectCheckout` gave them. */
  files: string[];
}

export interface RescuedGroup {
  short: string;
  branch: string;
  path: string;
  files: string[];
  /** A stash git still holds, when its changes could not be applied. */
  keptStash?: string;
}

export interface RescueResult {
  groups: RescuedGroup[];
  /** The branch the checkout was on, which has commits of its own. */
  leftBranch: string | null;
  /** Whether the checkout is now on `home`. */
  restored: boolean;
  problems: string[];
}

/**
 * `wanted`, or `wanted-2`, `wanted-3` and so on: the first that is neither a
 * branch of `repoRoot` already nor, given `fallbackRoot`, a directory where
 * its worktree would go.
 */
export function uniqueBranch(
  repoRoot: string,
  wanted: string,
  fallbackRoot?: string,
): string {
  const taken = (name: string) =>
    branchExists(repoRoot, name) ||
    (fallbackRoot !== undefined &&
      existsSync(worktreePlace(repoRoot, name, fallbackRoot)));
  let name = wanted;
  for (let n = 2; taken(name); n++) name = `${wanted}-${n}`;
  return name;
}

function move(from: string, to: string): string {
  let target = to;
  // Never over a file that is there already.
  for (let n = 1; existsSync(target); n++) {
    target = `${to}.from-checkout${n > 1 ? `-${n}` : ""}`;
  }
  mkdirSync(dirname(target), { recursive: true });
  renameSync(from, target);
  return target;
}

/** Removes directories left empty under `root`, from `dir` upwards. */
function pruneEmpty(dir: string, root: string): void {
  let current = dir;
  while (current !== root && current.startsWith(`${root}/`)) {
    try {
      if (readdirSync(current).length > 0) return;
      rmdirSync(current);
    } catch {
      return;
    }
    current = dirname(current);
  }
}

/**
 * Moves what is out of place in `dir` into new worktrees, one per group,
 * and puts the checkout back on `home`. Tracked changes go by stash, staged
 * and unstaged as they were; untracked files are moved, never over another
 * file. Each worktree starts from the commit the checkout had, so the
 * changes apply as they were made. A branch the checkout was on that has
 * commits of its own is left as it is. Nothing is deleted.
 */
export function rescueCheckout(
  dir: string,
  groups: RescueGroup[],
  options: { fallbackRoot: string; home?: string },
): RescueResult {
  const home = options.home ?? HOME_BRANCH;
  const dirt = inspectCheckout(dir, home);
  const result: RescueResult = {
    groups: [],
    leftBranch: null,
    restored: dirt === null,
    problems: [],
  };
  if (!dirt) return result;
  const repo = basename(realpathSync(dir));
  const byPath = new Map(dirt.files.map((file) => [file.path, file]));
  for (const group of groups) {
    const files = group.files.map((path) => byPath.get(path))
      .filter((file): file is CheckoutFile => file !== undefined);
    if (files.length === 0) continue;
    const branch = uniqueBranch(
      dir,
      `${repo}-wip-${group.short}`,
      options.fallbackRoot,
    );
    const path = addWorktree(dir, branch, options.fallbackRoot, dirt.head);
    const moved: RescuedGroup = { short: group.short, branch, path, files: [] };
    result.groups.push(moved);
    const tracked = files.filter((file) => file.status !== "??");
    if (tracked.length > 0) {
      const paths = tracked.flatMap((file) =>
        file.from ? [file.path, file.from] : [file.path]
      );
      git(dir, [
        // A stash is a commit; one made where git has no name for the user.
        "-c",
        "user.name=helm",
        "-c",
        "user.email=helm@localhost",
        "--literal-pathspecs",
        "stash",
        "push",
        "--message",
        `helm: moved to ${branch}`,
        "--",
        ...paths,
      ]);
      const stash = git(dir, ["rev-parse", "stash@{0}"]).trim();
      const applied = new Deno.Command("git", {
        args: ["-C", path, "stash", "apply", "--index", stash],
        stdout: "null",
        stderr: "piped",
      }).outputSync();
      if (applied.success) {
        const list = git(dir, ["stash", "list", "--format=%H"]).trim()
          .split("\n");
        const at = list.indexOf(stash);
        if (at >= 0) git(dir, ["stash", "drop", `stash@{${at}}`]);
      } else {
        moved.keptStash = stash;
        result.problems.push(
          `The tracked changes for ${branch} did not apply there; git keeps ` +
            `them in stash ${stash.slice(0, 12)} ("helm: moved to ${branch}").`,
        );
      }
      moved.files.push(...paths);
    }
    for (const file of files.filter((file) => file.status === "??")) {
      const from = join(dir, file.path);
      move(from, join(path, file.path));
      pruneEmpty(dirname(from), dir);
      moved.files.push(file.path);
    }
  }
  const left = inspectCheckout(dir, home);
  if (left && left.files.length > 0) {
    result.problems.push(
      `These are still in the checkout: ${
        left.files.map((file) => file.path).join(", ")
      }.`,
    );
  }
  if (dirt.branch !== home && (!left || left.files.length === 0)) {
    const ahead = dirt.branch
      ? Number(
        git(dir, ["rev-list", "--count", `${home}..${dirt.branch}`], true)
          .trim() || "0",
      )
      : 0;
    try {
      git(dir, ["checkout", "--quiet", home]);
      result.restored = true;
      if (ahead > 0 || dirt.branch === null) {
        result.leftBranch = dirt.branch ?? dirt.head;
      }
    } catch (error) {
      result.problems.push((error as Error).message);
    }
  } else {
    result.restored = inspectCheckout(dir, home) === null;
  }
  return result;
}

/**
 * What a linked worktree that `dir` is in holds uncommitted: changed tracked
 * files and untracked ones that are not ignored. Null when `dir` is gone (the
 * worktree was removed), is not in a linked worktree (a primary checkout, or
 * no repository: its changes are not one session's), or has none.
 */
export function worktreeChanges(
  dir: string,
): { root: string; files: string[] } | null {
  if (!existsSync(dir)) return null;
  const out = git(dir, [
    "rev-parse",
    "--path-format=absolute",
    "--git-dir",
    "--git-common-dir",
    "--show-toplevel",
  ], true).trim().split("\n");
  if (out.length < 3) return null;
  const [gitDir, common, root] = out;
  try {
    if (realpathSync(gitDir) === realpathSync(common)) return null;
  } catch {
    return null;
  }
  let raw: string;
  try {
    raw = git(root, [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=normal",
      "--no-renames",
    ]);
  } catch {
    // Unread is not clean.
    return { root, files: ["(git status failed)"] };
  }
  const files = raw.split("\0").filter((entry) => entry.length >= 4)
    .map((entry) => entry.slice(3));
  return files.length > 0 ? { root, files } : null;
}
