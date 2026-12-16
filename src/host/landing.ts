/**
 * Where a session's work stands in git, for the overview's Work section:
 * uncommitted, committed in its worktree, or landed in the primary checkout.
 * Looked up when a page asks, the way pull requests are (`pulls.ts`), and
 * never kept in the log: it is about the repository, not the session.
 */

import type { Runner } from "./pulls.ts";
import type { MemberLanding } from "./types.ts";

/**
 * The landing of the work in `cwd`. A directory that is the primary checkout
 * itself is `shared`: what is there is not one session's.
 */
export async function landingOf(
  run: Runner,
  cwd: string,
): Promise<Omit<MemberLanding, "sessionId" | "pulls" | "lifecycle">> {
  const unknown = { branch: null, state: "unknown" as const, ahead: 0 };
  const git = (...args: string[]) => run("git", args, cwd);
  const top = await git("rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD");
  if (!top.ok) return unknown;
  const [, head] = top.stdout.trim().split("\n");
  const branch = head && head !== "HEAD" ? head : null;
  // The primary checkout is the first `git worktree list` names.
  const list = await git("worktree", "list", "--porcelain");
  const primary = list.ok
    ? /^worktree (.+)$/m.exec(list.stdout)?.[1] ?? null
    : null;
  const common = await git(
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
    "--git-dir",
  );
  const [commonDir, gitDir] = common.ok
    ? common.stdout.trim().split("\n")
    : ["", ""];
  if (!primary || !common.ok || commonDir === gitDir) {
    return { branch, state: "shared", ahead: 0, repo: primary };
  }
  const status = await git("status", "--porcelain");
  const dirty = status.ok && status.stdout.trim() !== "";
  const base = await run("git", ["rev-parse", "HEAD"], primary);
  if (!base.ok) return { ...unknown, branch };
  const repo = primary;
  const target = base.stdout.trim();
  const count = await git("rev-list", "--count", `${target}..HEAD`);
  const ahead = count.ok ? Number(count.stdout.trim()) || 0 : 0;
  if (dirty) return { branch, state: "uncommitted", ahead, repo };
  if (ahead > 0) return { branch, state: "committed", ahead, repo };
  // Nothing beyond the primary checkout: landed if work was committed on
  // the branch, by its reflog (a fast-forward or a reset is not work of its
  // own), else it holds none.
  if (!branch) return { branch, state: "nothing", ahead, repo };
  const log = await git(
    "reflog",
    "show",
    "--format=%gs",
    `refs/heads/${branch}`,
  );
  const worked = log.ok &&
    log.stdout.split("\n").some((entry) => entry.startsWith("commit"));
  if (!worked) return { branch, state: "nothing", ahead, repo };
  // What landed, for the checks after landing: the branch's head, which the
  // primary checkout has.
  const tip = await git("rev-parse", "HEAD");
  const commit = tip.ok ? tip.stdout.trim() || null : null;
  return { branch, state: "landed", ahead, repo, commit };
}
