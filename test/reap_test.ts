import { assertEquals } from "@std/assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { reapWorktree } from "../src/host/reap.ts";
import { runCommand, type Runner } from "../src/host/pulls.ts";

function sh(cwd: string, ...args: string[]): string {
  const out = new Deno.Command("git", {
    args,
    cwd,
    env: {
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  }).outputSync();
  if (!out.success) throw new Error(new TextDecoder().decode(out.stderr));
  return new TextDecoder().decode(out.stdout).trim();
}

/** A repository with a bare origin, and a linked worktree on `work`. */
function rig() {
  const base = Deno.realPathSync(Deno.makeTempDirSync());
  const origin = join(base, "origin.git");
  const repo = join(base, "repo");
  const tree = join(base, "tree");
  Deno.mkdirSync(repo);
  sh(base, "init", "-q", "--bare", origin);
  sh(repo, "init", "-q", "-b", "main");
  Deno.writeTextFileSync(join(repo, "a"), "a");
  sh(repo, "add", "a");
  sh(repo, "commit", "-qm", "a");
  sh(repo, "remote", "add", "origin", origin);
  sh(repo, "push", "-q", "-u", "origin", "main");
  sh(repo, "worktree", "add", "-q", "-b", "work", tree);
  const commit = (name: string) => {
    Deno.writeTextFileSync(join(tree, name), name);
    sh(tree, "add", name);
    sh(tree, "commit", "-qm", name);
  };
  return { repo, tree, commit };
}

/** Real git; `gh` answers with what the test gives. */
function runner(gh: string | null): Runner {
  return (program, args, cwd) =>
    program === "gh"
      ? Promise.resolve(
        gh === null
          ? { ok: false, stdout: "", stderr: "gh: not found" }
          : { ok: true, stdout: gh, stderr: "" },
      )
      : runCommand(program, args, cwd);
}

const branches = (repo: string) =>
  sh(repo, "branch", "--format=%(refname:short)");

Deno.test("a clean worktree whose commits are pushed is removed, with its branch", async () => {
  const { repo, tree, commit } = rig();
  commit("b");
  sh(tree, "push", "-q", "-u", "origin", "work");
  const reaped = await reapWorktree(runner(null), tree, () => false);
  assertEquals(reaped, { removed: true, root: tree, branch: "work" });
  assertEquals(existsSync(tree), false);
  assertEquals(branches(repo), "main");
});

Deno.test("a worktree with nothing of its own is removed", async () => {
  const { tree } = rig();
  const reaped = await reapWorktree(runner(null), tree, () => false);
  assertEquals(reaped?.removed, true);
});

Deno.test("uncommitted or untracked work keeps it", async () => {
  const { tree } = rig();
  Deno.writeTextFileSync(join(tree, "new"), "x");
  const reaped = await reapWorktree(runner(null), tree, () => false);
  assertEquals(reaped, {
    removed: false,
    root: tree,
    why: "it holds uncommitted changes",
  });
  assertEquals(existsSync(tree), true);
});

Deno.test("commits on no remote keep it, unless their pull request merged", async () => {
  const { repo, tree, commit } = rig();
  commit("b");
  const kept = await reapWorktree(runner("[]"), tree, () => false);
  assertEquals(kept?.removed, false);
  const other = await reapWorktree(
    runner(JSON.stringify([{ headRefOid: "0000" }])),
    tree,
    () => false,
  );
  assertEquals(other?.removed, false);
  const tip = sh(tree, "rev-parse", "HEAD");
  const merged = await reapWorktree(
    runner(JSON.stringify([{ headRefOid: tip }])),
    tree,
    () => false,
  );
  assertEquals(merged?.removed, true);
  assertEquals(branches(repo), "main");
});

Deno.test("a worktree another session works in, or a primary checkout, stays", async () => {
  const { repo, tree } = rig();
  const busy = await reapWorktree(runner(null), tree, (root) => root === tree);
  assertEquals(busy, {
    removed: false,
    root: tree,
    why: "another session still works in it",
  });
  assertEquals(await reapWorktree(runner(null), repo, () => false), null);
  assertEquals(
    await reapWorktree(runner(null), join(tree, "..", "nowhere"), () => false),
    null,
  );
});
