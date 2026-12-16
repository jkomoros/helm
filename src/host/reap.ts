/**
 * When the user archives a session, helm removes the linked worktree it worked
 * in, so agents no longer remove their own as the last step of landing. Only a
 * worktree that loses nothing goes: clean, nothing untracked, and its commits on
 * a remote (pushed) or its branch's pull request merged. A primary checkout, a
 * worktree another session still works in, and anything git cannot read are
 * left alone. `git worktree remove` without `--force` refuses a dirty tree
 * besides. If the session is spoken to again, `heal.ts` makes the worktree
 * again.
 */

import type { Runner } from "./pulls.ts";

export type Reaped =
  | { removed: true; root: string; branch: string | null }
  | { removed: false; root: string; why: string };

/**
 * Removes the linked worktree `cwd` is in when nothing would be lost. Null when
 * there is none to remove: not a repository, gone already, or a primary
 * checkout.
 */
export async function reapWorktree(
  run: Runner,
  cwd: string,
  inUse: (root: string) => boolean,
): Promise<Reaped | null> {
  const git = (args: string[], where = cwd) => run("git", args, where);
  const head = await git([
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--git-common-dir",
    "--git-dir",
    "--abbrev-ref",
    "HEAD",
  ]);
  if (!head.ok) return null;
  const [root, common, gitDir, ref] = head.stdout.trim().split("\n");
  if (!root || !common || !gitDir || common === gitDir) return null;
  const list = await git(["worktree", "list", "--porcelain"]);
  const primary = list.ok
    ? /^worktree (.+)$/m.exec(list.stdout)?.[1] ?? null
    : null;
  if (!primary || primary === root) return null;
  const branch = ref && ref !== "HEAD" ? ref : null;
  const kept = (why: string): Reaped => ({ removed: false, root, why });
  if (inUse(root)) return kept("another session still works in it");
  const status = await git(["status", "--porcelain", "--untracked-files=all"]);
  if (!status.ok) return kept("git could not read it");
  if (status.stdout.trim() !== "") return kept("it holds uncommitted changes");
  if (!await safe(run, cwd, branch)) {
    return kept("its commits are on no remote and no merged pull request");
  }
  const removed = await git(["worktree", "remove", root], primary);
  if (!removed.ok) {
    return kept(`git would not remove it: ${removed.stdout.trim()}`);
  }
  // The branch is on the remote, or its pull request merged: nothing is lost.
  if (branch) await git(["branch", "-D", branch], primary);
  return { removed: true, root, branch };
}

/** Its commits are on a remote, or its branch's pull request merged. */
async function safe(
  run: Runner,
  cwd: string,
  branch: string | null,
): Promise<boolean> {
  const remote = await run("git", ["branch", "-r", "--contains", "HEAD"], cwd);
  if (remote.ok && remote.stdout.trim() !== "") return true;
  if (!branch) return false;
  // Squash-merged, its remote branch deleted and pruned: GitHub knows.
  const merged = await run("gh", [
    "pr",
    "list",
    "--head",
    branch,
    "--state",
    "merged",
    "--json",
    "headRefOid",
  ], cwd);
  if (!merged.ok) return false;
  const tip = await run("git", ["rev-parse", "HEAD"], cwd);
  if (!tip.ok) return false;
  try {
    const pulls = JSON.parse(merged.stdout) as { headRefOid: string }[];
    return pulls.some((pull) => pull.headRefOid === tip.stdout.trim());
  } catch {
    return false;
  }
}
