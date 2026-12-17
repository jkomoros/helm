import { assertEquals } from "@std/assert";
import { reposConfig } from "../src/config.ts";
import {
  rememberedWorktree,
  worktreeTicked,
} from "../src/client/worktree-choice.ts";

const repo = (worktreeDefault: boolean) => ({
  repoRoot: "/code/app",
  helm: false,
  worktreeDefault,
});

Deno.test("the form ticks New worktree by the repository's default, unless chosen", () => {
  assertEquals(worktreeTicked(repo(false), undefined), false);
  assertEquals(worktreeTicked(repo(true), undefined), true);
  // The user's (or a template's) choice wins.
  assertEquals(worktreeTicked(repo(false), true), true);
  assertEquals(worktreeTicked(repo(true), false), false);
  // helm's own checkout always takes one.
  assertEquals(
    worktreeTicked({ helm: true, worktreeDefault: true }, false),
    true,
  );
});

Deno.test("only a choice against the default is remembered", () => {
  assertEquals(rememberedWorktree(repo(false), false), undefined);
  assertEquals(rememberedWorktree(repo(false), true), true);
  assertEquals(rememberedWorktree(repo(true), false), false);
  assertEquals(rememberedWorktree(null, true), undefined);
});

Deno.test("repos in the config are keyed by expanded path", () => {
  const home = Deno.env.get("HOME");
  assertEquals(reposConfig({ "~/Code/app/": { worktree: false } }), {
    [`${home}/Code/app`]: { worktree: false },
  });
  assertEquals(reposConfig(undefined), {});
  let threw = false;
  try {
    reposConfig({ "/code/app": { worktree: "no" } });
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test("repos in the config may say a repository holds notes", () => {
  assertEquals(reposConfig({ "/code/notes": { kind: "notes" } }), {
    "/code/notes": { kind: "notes" },
  });
  let threw = false;
  try {
    reposConfig({ "/code/notes": { kind: "ideas" } });
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});
