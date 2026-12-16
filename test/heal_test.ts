import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { existsSync } from "node:fs";
import { healCwd } from "../src/host/heal.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { Command } from "../src/host/types.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";
import { git, tempRepo } from "./git-repo.ts";

Deno.test("a removed worktree is made again, detached once its branch is gone", () => {
  const repo = tempRepo("app");
  try {
    const path = `${repo.worktreesRoot}/app/fix-login`;
    git(repo.dir, "worktree", "add", "-b", "fix-login", path);
    // Removed with its branch, as landing does.
    git(repo.dir, "worktree", "remove", path);
    git(repo.dir, "branch", "-D", "fix-login");
    const heal = healCwd(path, repo.dir);
    assertEquals(heal.kind, "remade");
    assert(heal.kind === "remade" && heal.branch === null);
    assertEquals(
      git(path, "rev-parse", "HEAD"),
      git(repo.dir, "rev-parse", "HEAD"),
    );
    assertEquals(healCwd(path, repo.dir).kind, "present");
  } finally {
    repo.remove();
  }
});

Deno.test("a worktree deleted by hand, branch kept, comes back on its branch", () => {
  const repo = tempRepo("app");
  try {
    const path = `${repo.worktreesRoot}/app/wip`;
    git(repo.dir, "worktree", "add", "-b", "wip", path);
    Deno.writeTextFileSync(`${path}/new.txt`, "x\n");
    git(path, "add", ".");
    git(path, "commit", "--quiet", "-m", "wip");
    // Still registered with git: the heal has to prune it first.
    Deno.removeSync(path, { recursive: true });
    const heal = healCwd(path, repo.dir);
    assert(
      heal.kind === "remade" && heal.branch === "wip",
      JSON.stringify(heal),
    );
    assert(existsSync(`${path}/new.txt`));
  } finally {
    repo.remove();
  }
});

Deno.test("a directory helm cannot remake is lost, with why", () => {
  const repo = tempRepo("app");
  try {
    const inside = healCwd(`${repo.dir}/gone`, repo.dir);
    assertEquals(inside.kind, "lost");
    const noRepo = healCwd(`${repo.worktreesRoot}/x`, `${repo.dir}-moved`);
    assert(noRepo.kind === "lost");
    assertStringIncludes(noRepo.why, "repository");
  } finally {
    repo.remove();
  }
});

async function rig(store: Store, helmDir: string, worktreesRoot: string) {
  const driver = new FakeDriver();
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: false,
      idleReleaseMinutes: 0,
      nameSessions: false,
      helmDir,
      worktreesRoot,
    },
    newId: () => `id-${store.listSessions().length}-${++next}`,
  });
  await host.start();
  let commands = 0;
  const execute = (command: Record<string, unknown>) =>
    host.execute(
      { id: `c${++commands}`, issuedBy: "local", ...command } as Command,
    );
  return { host, driver, execute };
}

Deno.test("a session whose worktree was removed is healed when spoken to", async () => {
  const helm = tempRepo("helm");
  const app = tempRepo("app");
  const store = new Store(":memory:");
  const { host, driver, execute } = await rig(
    store,
    helm.dir,
    helm.worktreesRoot,
  );
  try {
    const receipt = await execute({
      kind: "start",
      cwd: app.dir,
      prompt: "do the thing",
      trustDirectory: true,
      worktree: "fix-login",
    });
    const id = receipt.sessionId!;
    driver.emit(id, claudeEvents.init());
    driver.emit(id, claudeEvents.assistant("Landed."));
    driver.emit(id, claudeEvents.result());
    await driver.release(id);
    const cwd = host.listSessions()[0].cwd;
    git(app.dir, "worktree", "remove", cwd);
    git(app.dir, "branch", "-D", "fix-login");

    driver.calls = [];
    const sent = await execute({
      kind: "prompt",
      sessionId: id,
      text: "one more",
    });
    assertEquals(sent.status, "succeeded", JSON.stringify(sent));
    assert(existsSync(cwd));
    const call = driver.calls.find((c) => c.method === "prompt")!;
    assert(call.method === "prompt");
    assertStringIncludes(call.input.text, "had been removed");
    assertStringIncludes(call.input.text, "one more");
    const healed = host.eventsAfter(id, 0).find((e) =>
      e.kind === "helm.healed"
    );
    assertStringIncludes(healed?.text ?? "", "made it again");
  } finally {
    await host.stop();
    store.close();
    helm.remove();
    app.remove();
  }
});

Deno.test("one that cannot be healed waits on the human to move it", async () => {
  const helm = tempRepo("helm");
  const app = tempRepo("app");
  const store = new Store(":memory:");
  const { host, driver, execute } = await rig(
    store,
    helm.dir,
    helm.worktreesRoot,
  );
  try {
    const sub = `${app.dir}/sub`;
    Deno.mkdirSync(sub);
    const receipt = await execute({
      kind: "start",
      cwd: sub,
      prompt: "do the thing",
      trustDirectory: true,
    });
    const id = receipt.sessionId!;
    driver.emit(id, claudeEvents.init());
    driver.emit(id, claudeEvents.assistant("Done."));
    driver.emit(id, claudeEvents.result());
    await driver.release(id);
    Deno.removeSync(sub);
    driver.calls = [];
    const sent = await execute({ kind: "prompt", sessionId: id, text: "more" });
    assertEquals(sent.status, "failed");
    assertEquals(driver.calls.filter((c) => c.method === "prompt"), []);
    const session = host.listSessions().find((s) => s.id === id)!;
    assertEquals(session.status, "error");
    assertEquals(session.awaits?.kind, "action");
  } finally {
    await host.stop();
    store.close();
    helm.remove();
    app.remove();
  }
});

Deno.test("a session that failed on a missing directory is healed by the sweep", async () => {
  const helm = tempRepo("helm");
  const app = tempRepo("app");
  const store = new Store(":memory:");
  const first = await rig(store, helm.dir, helm.worktreesRoot);
  let host = first.host;
  try {
    const receipt = await first.execute({
      kind: "start",
      cwd: app.dir,
      prompt: "do the thing",
      trustDirectory: true,
      worktree: "fix-login",
    });
    const id = receipt.sessionId!;
    first.driver.emit(id, claudeEvents.init());
    first.driver.emit(id, claudeEvents.assistant("Landed."));
    first.driver.emit(id, claudeEvents.result());
    await host.stop();
    const cwd = store.session(id)!.cwd;
    git(app.dir, "worktree", "remove", cwd);
    // As an older helm left it: failed on the missing directory.
    store.updateSession(id, { status: "error" });

    host = (await rig(store, helm.dir, helm.worktreesRoot)).host;
    // The sweep runs in the session's queue.
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert(existsSync(cwd));
    assertEquals(store.session(id)!.status, "idle");
    assert(host.eventsAfter(id, 0).some((e) => e.kind === "helm.healed"));
  } finally {
    await host.stop();
    store.close();
    helm.remove();
    app.remove();
  }
});
