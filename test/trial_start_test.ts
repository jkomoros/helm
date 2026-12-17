// A trial start of new code runs on a copy of the live helm's database
// (`preflightCheckout` in `deploy.ts`). Those sessions belong to the helm
// really running: the trial must start or wake none of them, and change
// nothing outside its own data directory.
import { assert, assertEquals } from "@std/assert";
import { existsSync } from "node:fs";
import { Store } from "../src/host/store.ts";
import { rig, settle } from "./bus-rig.ts";
import { git, tempRepo } from "./git-repo.ts";

/**
 * A database left as a running helm would leave it: a parent cut off
 * mid-turn with its child's report not yet given, a wait open, and a
 * session failed on a worktree that has since been removed.
 */
async function owed() {
  const store = new Store(":memory:");
  const repo = tempRepo("app");
  const r = await rig({ store });
  const path = `${repo.worktreesRoot}/app/gone`;
  git(repo.dir, "worktree", "add", "-b", "gone", path);
  git(repo.dir, "worktree", "remove", path);
  const failed = await r.start("work in a worktree");
  r.finish(failed, "done");
  await settle();
  store.updateSession(failed, {
    cwd: path,
    repoRoot: repo.dir,
    status: "error",
  });
  const parent = await r.start();
  const parked = await r.driver.tool(parent, "park_until", {
    conditions: [{ kind: "time", at: "1m" }],
    summary: "a minute",
  });
  assertEquals(parked.isError, false, parked.text);
  const child = await r.spawn(parent);
  // helm stops before the report is given.
  r.finish(child, "CHILD-REPORT");
  await r.host.stop();
  return { store, repo, parent, path };
}

Deno.test("a trial start starts no session, gives nothing owed, and remakes no worktree", async () => {
  const { store, repo, path } = await owed();
  try {
    const trial = await rig({ store, trial: true });
    trial.clock.now += 10 * 60_000;
    await settle();
    await new Promise((r) => setTimeout(r, 50));
    assertEquals(trial.driver.calls, []);
    assertEquals(existsSync(path), false);
    await trial.host.stop();
  } finally {
    store.close();
    repo.remove();
  }
});

// The same database, started for real, does all three: the test above is
// not passing for want of anything to do.
Deno.test("a real start on that database gives what is owed and heals", async () => {
  const { store, repo, parent, path } = await owed();
  try {
    const real = await rig({ store });
    await settle();
    await new Promise((r) => setTimeout(r, 50));
    assert(
      real.driver.calls.some((c) =>
        c.id === parent && JSON.stringify(c).includes("CHILD-REPORT")
      ),
      JSON.stringify(real.driver.calls),
    );
    assert(existsSync(path));
    await real.host.stop();
  } finally {
    store.close();
    repo.remove();
  }
});
