/**
 * Healing a session whose working directory is gone.
 *
 * A session's directory is most often a linked worktree, and the usual way
 * one goes is the end of landing: the agent removes its own worktree (and
 * deletes its branch) once its pull request is merged, and the session is
 * spoken to again later. A provider then cannot start in it at all.
 *
 * helm makes such a worktree again at the same path: on its branch if that
 * is still there, else detached at the commit the repository's primary
 * checkout has checked out, as a new worktree starts. The same path matters:
 * Claude finds a session's transcript by the directory it runs in, so the
 * conversation resumes as it was, with nothing copied or moved.
 *
 * A directory that was not a linked worktree of a repository still there
 * (a plain folder deleted, a repository moved or deleted) is not made up:
 * the human chooses where the session goes on, with Move to directory.
 */

import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { validBranchName } from "../branch-name.ts";
import { within } from "./guard.ts";
import { held } from "./loop-watch.ts";

export type CwdHeal =
  /** It is there; nothing was done. */
  | { kind: "present" }
  /** Made again as a linked worktree of `repoRoot`. */
  | { kind: "remade"; branch: string | null; commit: string }
  /** Not made again: `why` says what is wrong, for the human. */
  | { kind: "lost"; why: string };

function git(dir: string, args: string[]): string | null {
  const { success, stdout } = held(
    `git ${args[0]} in ${dir}`,
    () =>
      new Deno.Command("git", {
        args: ["-C", dir, ...args],
        stdout: "piped",
        stderr: "null",
        env: { GIT_TERMINAL_PROMPT: "0" },
      }).outputSync(),
  );
  return success ? new TextDecoder().decode(stdout).trim() : null;
}

/**
 * Makes `cwd` again where it was a linked worktree of `repoRoot` that has
 * been removed. `cwd` and `repoRoot` are as the session records them.
 */
export function healCwd(cwd: string, repoRoot: string): CwdHeal {
  if (existsSync(cwd)) return { kind: "present" };
  if (!existsSync(repoRoot)) {
    return { kind: "lost", why: `its repository, ${repoRoot}, is gone too` };
  }
  if (cwd === repoRoot || within(cwd, repoRoot)) {
    return {
      kind: "lost",
      why: `it was a folder of ${repoRoot}, not a worktree helm can remake`,
    };
  }
  const commit = git(repoRoot, ["rev-parse", "HEAD"]);
  if (git(repoRoot, ["rev-parse", "--git-dir"]) === null || !commit) {
    return { kind: "lost", why: `${repoRoot} is no longer a git repository` };
  }
  // A worktree deleted without `git worktree remove` is still registered,
  // and git will not add one at its path until that is cleared.
  git(repoRoot, ["worktree", "prune"]);
  mkdirSync(dirname(cwd), { recursive: true });
  // helm names a worktree's folder after its branch.
  const branch = basename(cwd);
  if (
    validBranchName(branch) &&
    git(repoRoot, [
        "show-ref",
        "--verify",
        "--quiet",
        `refs/heads/${branch}`,
      ]) !==
      null &&
    git(repoRoot, ["worktree", "add", cwd, branch]) !== null
  ) {
    return { kind: "remade", branch, commit: headOf(cwd) ?? commit };
  }
  if (git(repoRoot, ["worktree", "add", "--detach", cwd, commit]) === null) {
    return {
      kind: "lost",
      why: `git could not add a worktree of ${repoRoot} there`,
    };
  }
  return { kind: "remade", branch: null, commit };
}

function headOf(dir: string): string | null {
  return git(dir, ["rev-parse", "HEAD"]);
}

/** What the log says of a heal, for the human. */
export function healText(cwd: string, heal: CwdHeal): string {
  if (heal.kind === "remade") {
    const on = heal.branch
      ? `on its branch ${heal.branch}`
      : `detached at ${heal.commit.slice(0, 7)}, as its branch is gone`;
    return `Its directory, ${cwd}, was gone (its worktree removed). helm ` +
      `made it again as a worktree ${on}, so the session goes on there. ` +
      `Anything left uncommitted in the old one is not in it.`;
  }
  if (heal.kind === "lost") {
    return `Its directory, ${cwd}, is gone, and helm cannot make it again: ` +
      `${heal.why}.`;
  }
  return "";
}

/** What the agent is told when it is next started in a remade directory. */
export function healNote(cwd: string, heal: CwdHeal): string {
  if (heal.kind !== "remade") return "";
  const on = heal.branch
    ? `on branch ${heal.branch}`
    : `detached at ${heal.commit.slice(0, 7)}`;
  return `[helm: your working directory ${cwd} had been removed (most ` +
    `likely after your work landed). helm made it again as a linked ` +
    `worktree ${on}. Uncommitted work from before is gone; check ` +
    `\`git status\` before you rely on what you remember of it.]`;
}

/** The one-line action for Needs you when a directory cannot be remade. */
export function lostAction(cwd: string): string {
  return `Its directory ${cwd} is gone: use Move to directory… in its menu ` +
    `to choose where it goes on.`;
}
