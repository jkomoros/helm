import { assertEquals } from "@std/assert";
import { worktreeChanges } from "../src/host/checkout.ts";
import { git, tempRepo } from "./git-repo.ts";

Deno.test("what a linked worktree holds uncommitted, and nothing for any other directory", () => {
  const repo = tempRepo();
  try {
    const tree = `${repo.worktreesRoot}/part`;
    Deno.mkdirSync(repo.worktreesRoot, { recursive: true });
    git(repo.dir, "worktree", "add", "--quiet", "-b", "part", tree);
    const real = Deno.realPathSync(tree);
    // Clean, from its root or from inside it.
    assertEquals(worktreeChanges(real), null);
    assertEquals(worktreeChanges(`${real}/src`), null);
    // A change, an untracked file, an ignored one.
    Deno.writeTextFileSync(`${real}/src/app.ts`, "export const x = 2;\n");
    Deno.writeTextFileSync(`${real}/notes.md`, "n\n");
    Deno.mkdirSync(`${real}/data`);
    Deno.writeTextFileSync(`${real}/data/cache`, "c\n");
    const changes = worktreeChanges(`${real}/src`)!;
    assertEquals(changes.root, real);
    assertEquals(changes.files.sort(), ["notes.md", "src/app.ts"]);
    // The primary checkout is no one session's: not checked, even dirty.
    Deno.writeTextFileSync(`${repo.dir}/README.md`, "# changed\n");
    assertEquals(worktreeChanges(repo.dir), null);
    // Removed, there is nothing left in it.
    git(repo.dir, "worktree", "remove", "--force", real);
    assertEquals(worktreeChanges(real), null);
    // No repository at all.
    assertEquals(worktreeChanges(repo.worktreesRoot), null);
  } finally {
    repo.remove();
  }
});
