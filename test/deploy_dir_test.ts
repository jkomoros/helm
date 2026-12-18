import { assert, assertEquals } from "@std/assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  archiveCommit,
  becomeGood,
  checkoutOf,
  currentDeploy,
  deployedCommit,
  deployPath,
  exportCommit,
  goodDeploy,
  markGood,
  prune,
  readRolledBack,
  ROLLED_BACK,
  runningCommit,
  setCurrent,
} from "../src/deploy-dir.ts";
import { git, tempRepo } from "./git-repo.ts";

Deno.test("a commit is copied whole, apart from the checkout, and knows where it came from", async () => {
  const repo = tempRepo("helm");
  try {
    const first = git(repo.dir, "rev-parse", "HEAD");
    // The checkout moves on, and has changes of its own: the copy is the commit.
    Deno.writeTextFileSync(`${repo.dir}/src/app.ts`, "export const x = 2;\n");
    git(repo.dir, "commit", "--quiet", "-am", "second");
    Deno.writeTextFileSync(`${repo.dir}/src/app.ts`, "half done\n");
    const path = await exportCommit(repo.dir, first);
    assertEquals(path, deployPath(repo.dir, first));
    assertEquals(
      Deno.readTextFileSync(join(path, "src/app.ts")),
      "export const x = 1;\n",
    );
    assertEquals(checkoutOf(path), repo.dir);
    assertEquals(deployedCommit(path), first);
    assertEquals(checkoutOf(repo.dir), repo.dir);
    assertEquals(deployedCommit(repo.dir), null);
    // Made once.
    assertEquals(await exportCommit(repo.dir, first), path);
    // Through `current`, as launchd starts it.
    assertEquals(currentDeploy(repo.dir), null);
    setCurrent(repo.dir, first);
    assertEquals(currentDeploy(repo.dir), first);
    const current = join(repo.dir, ".deploy/current");
    assertEquals(checkoutOf(current), repo.dir);
    assertEquals(deployedCommit(current), first);
    // A copy is not a checkout: git asked inside it sees only the ignored
    // subdirectory. What a copy runs, and its files, come from the checkout.
    assertEquals(runningCommit(current), first);
    assertEquals(runningCommit(repo.dir), git(repo.dir, "rev-parse", "HEAD"));
    const listed = new Deno.Command("tar", {
      args: ["-tzf", "-"],
      stdin: "piped",
      stdout: "piped",
    }).spawn();
    const writer = listed.stdin.getWriter();
    await writer.write(
      await archiveCommit(checkoutOf(current), runningCommit(current)),
    );
    await writer.close();
    const names = new TextDecoder().decode((await listed.output()).stdout);
    assert(names.split("\n").includes("src/app.ts"), names);
  } finally {
    repo.remove();
  }
});

Deno.test("old copies are pruned, never the current one or one kept", async () => {
  const repo = tempRepo("helm");
  try {
    const commits = [git(repo.dir, "rev-parse", "HEAD")];
    for (let i = 2; i <= 7; i++) {
      Deno.writeTextFileSync(
        `${repo.dir}/src/app.ts`,
        `export const x = ${i};\n`,
      );
      git(repo.dir, "commit", "--quiet", "-am", `commit ${i}`);
      commits.push(git(repo.dir, "rev-parse", "HEAD"));
    }
    await exportCommit(repo.dir, commits[0]);
    setCurrent(repo.dir, commits[0]);
    await exportCommit(repo.dir, commits[1]);
    for (const commit of commits.slice(2)) {
      // Copies a second apart, oldest first.
      await new Promise((resolve) => setTimeout(resolve, 20));
      await exportCommit(repo.dir, commit, { keep: [commits[1]] });
    }
    prune(repo.dir, [commits[1]]);
    const left = commits.filter((c) => existsSync(deployPath(repo.dir, c)));
    // The four newest, the current one and the one kept.
    assertEquals(left, [commits[0], commits[1], ...commits.slice(3)]);
    assert(!existsSync(deployPath(repo.dir, commits[2])));
  } finally {
    repo.remove();
  }
});

Deno.test("a commit marked good takes over boot.sh, and forgets its starts and an older rollback", () => {
  const checkout = Deno.makeTempDirSync({ prefix: "helm-good-" });
  try {
    const root = join(checkout, ".deploy");
    for (const commit of ["aaa", "bbb"]) {
      Deno.mkdirSync(join(root, commit, "scripts"), { recursive: true });
      Deno.writeTextFileSync(
        join(root, commit, "scripts", "boot.sh"),
        `# ${commit}\n`,
      );
    }
    assertEquals(goodDeploy(checkout), null);
    Deno.writeTextFileSync(join(root, "boots"), "aaa 1\n");
    Deno.writeTextFileSync(
      join(root, ROLLED_BACK),
      "bad=ccc good=aaa boots=3 at=5\nlog line\n",
    );
    // The commit gone back to keeps the note, so the banner still says why.
    markGood(checkout, "aaa");
    assertEquals(goodDeploy(checkout), "aaa");
    assertEquals(Deno.readTextFileSync(join(root, "boot.sh")), "# aaa\n");
    assert(!existsSync(join(root, "boots")));
    assertEquals(readRolledBack(checkout), {
      bad: "ccc",
      good: "aaa",
      boots: 3,
      at: 5000,
      log: "log line",
    });
    // A newer commit good: the note goes.
    markGood(checkout, "bbb");
    assertEquals(goodDeploy(checkout), "bbb");
    assertEquals(Deno.readTextFileSync(join(root, "boot.sh")), "# bbb\n");
    assertEquals(readRolledBack(checkout), null);
    // A page-only update takes no boot.sh; a script that does not parse is
    // never taken.
    Deno.writeTextFileSync(join(root, "notified"), "bbb\n");
    Deno.mkdirSync(join(root, "ccc", "scripts"), { recursive: true });
    Deno.writeTextFileSync(join(root, "ccc", "scripts", "boot.sh"), "# ccc\n");
    markGood(checkout, "ccc", { script: false });
    assertEquals(Deno.readTextFileSync(join(root, "boot.sh")), "# bbb\n");
    assert(!existsSync(join(root, "notified")));
    Deno.writeTextFileSync(
      join(root, "ccc", "scripts", "boot.sh"),
      "if then\n",
    );
    markGood(checkout, "ccc");
    assertEquals(goodDeploy(checkout), "ccc");
    assertEquals(Deno.readTextFileSync(join(root, "boot.sh")), "# bbb\n");
    // Good is never pruned, oldest though it is.
    markGood(checkout, "aaa", { script: false });
    for (const [i, name] of ["d1", "d2", "d3", "d4", "d5"].entries()) {
      Deno.mkdirSync(join(root, name));
      const later = new Date(Date.now() + (i + 1) * 60_000);
      Deno.utimeSync(join(root, name), later, later);
    }
    const old = new Date(Date.now() - 3600_000);
    Deno.utimeSync(join(root, "aaa"), old, old);
    Deno.utimeSync(join(root, "bbb"), old, old);
    prune(checkout);
    assert(existsSync(join(root, "aaa")));
    assert(!existsSync(join(root, "bbb")));
  } finally {
    Deno.removeSync(checkout, { recursive: true });
  }
});

Deno.test("a commit is good only once its page is served and it has stayed up", async () => {
  const calls: string[] = [];
  const run = (problem: string | null) =>
    becomeGood({
      check: () => Promise.resolve(problem),
      sleep: (ms) => {
        calls.push(`sleep ${ms}`);
        return Promise.resolve();
      },
      afterMs: 120_000,
      good: () => calls.push("good"),
      fail: (why) => {
        calls.push(`fail ${why}`);
      },
    });
  await run(null);
  assertEquals(calls, ["sleep 120000", "good"]);
  calls.length = 0;
  await run("/ answered 500.");
  assertEquals(calls, ["fail / answered 500."]);
});
