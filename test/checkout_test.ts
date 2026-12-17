import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { existsSync } from "node:fs";
import {
  folderAliases,
  folderChoices,
  inspectCheckout,
  isLinkedWorktree,
  worktreePlace,
} from "../src/host/checkout.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type {
  Command,
  HostNotification,
  StartCommand,
} from "../src/host/types.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";
import { git, tempRepo } from "./git-repo.ts";

type NewCommand = Command extends infer C
  ? C extends Command ? Omit<C, "id" | "issuedBy"> : never
  : never;

/** A host whose own checkout is a temporary repository named helm. */
async function rig(
  repos?: (
    other: string,
  ) => Record<string, { worktree?: boolean; kind?: "code" | "notes" }>,
) {
  const helm = tempRepo("helm");
  const other = tempRepo("app");
  const store = new Store(":memory:");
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
      helmDir: helm.dir,
      worktreesRoot: helm.worktreesRoot,
      ...(repos ? { repos: repos(other.dir) } : {}),
    },
    newId: () => `id-${++next}`,
  });
  await host.start();
  const notifications: HostNotification[] = [];
  host.subscribe((notification) => notifications.push(notification));
  let commands = 0;
  const execute = (command: NewCommand) =>
    host.execute({
      id: `c${++commands}`,
      issuedBy: "local",
      ...command,
    } as Command);
  const start = (cwd: string, extra: Partial<StartCommand> = {}) =>
    execute({
      kind: "start",
      cwd,
      prompt: "do the thing",
      trustDirectory: true,
      ...extra,
    });
  return {
    helm,
    other,
    host,
    driver,
    store,
    notifications,
    execute,
    start,
    notes: (id: string) =>
      host.eventsAfter(id, 0).filter((e) => e.kind === "helm.note")
        .map((e) => e.text ?? ""),
    async stop() {
      await host.stop();
      store.close();
      helm.remove();
      other.remove();
    },
  };
}

Deno.test("a session asked to start in a new worktree starts there", async () => {
  const { helm, other, host, driver, start, stop } = await rig();
  const receipt = await start(other.dir, { worktree: "fix-login" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const path = `${helm.worktreesRoot}/app/fix-login`;
  const session = host.listSessions()[0];
  assertEquals(session.cwd, path);
  // Grouped under its repository, as any worktree is.
  assertEquals(session.repoRoot, other.dir);
  const call = driver.calls.find((c) => c.method === "startSession")!;
  assert(call.method === "startSession");
  assertEquals(call.input.cwd, path);
  // On a new branch, from what the primary checkout has checked out.
  assertEquals(git(path, "branch", "--show-current"), "fix-login");
  assertEquals(
    git(path, "rev-parse", "HEAD"),
    git(other.dir, "rev-parse", "HEAD"),
  );
  assertEquals(git(other.dir, "branch", "--show-current"), "main");
  // The branch is taken now.
  const again = await start(other.dir, { worktree: "fix-login" });
  assertEquals(again.error?.code, "worktree-failed");
  const bad = await start(other.dir, { worktree: "-x" });
  assertEquals(bad.error?.code, "bad-branch");
  await stop();
});

Deno.test("a blank branch is named from the prompt, and made unique", async () => {
  const { helm, other, host, start, stop } = await rig();
  const cwdOf = (id?: string | null) =>
    host.listSessions().find((session) => session.id === id)?.cwd;
  const prompt = "Please fix the login redirect loop";
  const first = await start(other.dir, { worktree: "", prompt });
  assertEquals(first.status, "succeeded", JSON.stringify(first));
  const root = `${helm.worktreesRoot}/app`;
  assertEquals(cwdOf(first.sessionId), `${root}/fix-login-redirect-loop`);
  assertEquals(
    git(`${root}/fix-login-redirect-loop`, "branch", "--show-current"),
    "fix-login-redirect-loop",
  );
  // Taken now, so the next gets -2.
  const second = await start(other.dir, { worktree: "  ", prompt });
  assertEquals(second.status, "succeeded", JSON.stringify(second));
  assertEquals(cwdOf(second.sessionId), `${root}/fix-login-redirect-loop-2`);
  // A directory in the way counts as taken, as a branch does.
  Deno.mkdirSync(`${root}/tidy-logs`, { recursive: true });
  const third = await start(other.dir, { worktree: "", prompt: "tidy logs" });
  assertEquals(cwdOf(third.sessionId), `${root}/tidy-logs-2`);
  // A prompt with no words takes the session's id.
  const fourth = await start(other.dir, { worktree: "", prompt: "🙂" });
  assertEquals(fourth.status, "succeeded", JSON.stringify(fourth));
  assertEquals(
    cwdOf(fourth.sessionId),
    `${root}/session-${fourth.sessionId!.slice(0, 8)}`,
  );
  // A blank branch is a worktree all the same, so helm's checkout takes it.
  const inHelm = await start(helm.dir, { worktree: "", prompt: "wider rail" });
  assertEquals(inHelm.status, "succeeded", JSON.stringify(inHelm));
  assertEquals(
    cwdOf(inHelm.sessionId),
    `${helm.worktreesRoot}/helm/wider-rail`,
  );
  await stop();
});

Deno.test("a new worktree goes beside the repository's others", async () => {
  const { other, host, start, stop } = await rig();
  const beside = `${other.dir}/../trees`;
  git(other.dir, "worktree", "add", "-b", "old", `${beside}/old`);
  const real = Deno.realPathSync(beside);
  assertEquals(worktreePlace(other.dir, "next", "/nowhere"), `${real}/next`);
  const receipt = await start(other.dir, { worktree: "next" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(host.listSessions()[0].cwd, `${real}/next`);
  await stop();
});

Deno.test("no session but the orchestrator starts or moves into helm's checkout", async () => {
  const { helm, other, host, start, execute, stop } = await rig();
  for (const dir of [helm.dir, `${helm.dir}/src`]) {
    const refused = await start(dir);
    assertEquals(refused.error?.code, "helm-checkout", dir);
    assertStringIncludes(refused.error!.message, "New worktree");
  }
  assertEquals(host.listSessions(), []);
  // A worktree of it is fine.
  const inTree = await start(helm.dir, { worktree: "feature" });
  assertEquals(inTree.status, "succeeded", JSON.stringify(inTree));
  assertEquals(
    host.listSessions()[0].cwd,
    `${helm.worktreesRoot}/helm/feature`,
  );
  // Moving one there is refused too.
  const elsewhere = (await start(other.dir)).sessionId!;
  const moved = await execute({
    kind: "move",
    sessionId: elsewhere,
    cwd: helm.dir,
    trustDirectory: true,
  });
  assertEquals(moved.error?.code, "helm-checkout");
  // The orchestrator keeps its place there.
  const feedback = await execute({ kind: "feedback", text: "bigger" });
  assertEquals(feedback.status, "succeeded", JSON.stringify(feedback));
  const orchestrator = host.listSessions().find((s) =>
    s.role === "orchestrator"
  )!;
  assertEquals(orchestrator.cwd, helm.dir);
  await stop();
});

Deno.test("the form is told whether a directory is a primary checkout, and whether it is helm's", async () => {
  const { helm, other, host, start, stop } = await rig();
  assertEquals(host.directoryInfo(other.dir)?.primary, true);
  assertEquals(host.directoryInfo(other.dir)?.helm, false);
  assertEquals(host.directoryInfo(other.dir)?.repoRoot, other.dir);
  assertEquals(host.directoryInfo(helm.dir)?.helm, true);
  const sub = host.directoryInfo(`${other.dir}/src`)!;
  assertEquals([sub.primary, sub.repoRoot], [false, other.dir]);
  await start(other.dir, { worktree: "wt" });
  const tree = host.directoryInfo(`${helm.worktreesRoot}/app/wt`)!;
  assertEquals([tree.primary, tree.repoRoot], [false, other.dir]);
  assertEquals(tree.linkedWorktree, true);
  const inTree = host.directoryInfo(`${helm.worktreesRoot}/app/wt/src`)!;
  assertEquals([inTree.linkedWorktree, inTree.repoRoot], [true, other.dir]);
  assertEquals(host.directoryInfo(other.dir)?.linkedWorktree, false);
  assertEquals(sub.linkedWorktree, false);
  const plain = Deno.realPathSync(Deno.makeTempDirSync());
  assertEquals(host.directoryInfo(plain)?.repoRoot, null);
  assertEquals(host.directoryInfo(plain)?.linkedWorktree, false);
  assertEquals(host.directoryInfo("/no/such/place"), undefined);
  Deno.removeSync(plain);
  await stop();
});

Deno.test("a linked worktree is told from a primary checkout, a submodule and a plain folder", () => {
  const repo = tempRepo("app");
  try {
    git(repo.dir, "worktree", "add", "-b", "wt", `${repo.worktreesRoot}/wt`);
    assertEquals(isLinkedWorktree(`${repo.worktreesRoot}/wt`), true);
    assertEquals(isLinkedWorktree(repo.dir), false);
    assertEquals(isLinkedWorktree(`${repo.dir}/src`), false);
    const sub = `${repo.worktreesRoot}/../sub`;
    Deno.mkdirSync(sub);
    Deno.writeTextFileSync(`${sub}/.git`, "gitdir: ../app/.git/modules/sub\n");
    assertEquals(isLinkedWorktree(sub), false);
  } finally {
    repo.remove();
  }
});

Deno.test("the folders offered are repositories, each once, newest first, never a worktree", () => {
  const there = new Set(["/r/a", "/r/b", "/plain", "/r/wt", "/w/a/x", "/w"]);
  const chosen = folderChoices(
    ["/r/a", "/w/a/x", "/plain", "/r/a", "/gone", "/r/wt", "/w", "/r/b"],
    "/w/",
    10,
    (dir) => there.has(dir) ? dir : null,
    (dir) => dir === "/r/wt",
  );
  assertEquals(chosen, ["/r/a", "/plain", "/r/b"]);
  // The limit counts what is kept, not what was passed over.
  assertEquals(
    folderChoices(["/w/x", "/r/a", "/r/b"], "/w", 1, (d) => d, () => false),
    ["/r/a"],
  );
});

Deno.test("a folder renamed with a symlink at its old name is offered once, by its new name", () => {
  // /r/app-old -> /r/app; /w/old-name -> /w/x, under the worktrees root.
  const links: Record<string, string> = {
    "/r/app-old": "/r/app",
    "/r/elsewhere": "/w/x",
  };
  const real = (dir: string) =>
    links[dir] ?? (["/r/app", "/r/b", "/w/x"].includes(dir) ? dir : null);
  assertEquals(
    folderChoices(
      ["/r/app-old", "/r/b", "/r/app", "/r/elsewhere", "/r/gone"],
      "/w",
      10,
      real,
      () => false,
    ),
    // As recent as the newer of its two names.
    ["/r/app", "/r/b"],
  );
  assertEquals(
    folderAliases(["/r/app-old", "/r/app", "/r/gone"], real),
    { "/r/app-old": "/r/app" },
  );
});

Deno.test("a new session is offered the repositories sessions ran in, not their worktrees", async () => {
  const { helm, other, host, start, stop } = await rig();
  const plain = Deno.realPathSync(Deno.makeTempDirSync());
  // Worktrees beside the repository, outside helm's worktreesRoot.
  const beside = `${other.dir}/../trees`;
  git(other.dir, "worktree", "add", "-b", "old", `${beside}/old`);
  const pause = () => new Promise((done) => setTimeout(done, 5));
  await start(other.dir, { worktree: "wt" });
  await pause();
  await start(plain);
  await pause();
  await start(Deno.realPathSync(`${beside}/old`));
  await pause();
  await start(helm.dir, { worktree: "feature" });
  // A folder made under worktreesRoot by hand is not offered either.
  Deno.mkdirSync(`${helm.worktreesRoot}/loose`, { recursive: true });
  await pause();
  await start(`${helm.worktreesRoot}/loose`);
  assert(host.listSessions().some((s) => s.cwd.includes("/trees/old")));
  assertEquals(host.describe().recentDirectories, [
    helm.dir,
    other.dir,
    plain,
  ]);
  Deno.removeSync(plain);
  await stop();
});

Deno.test("a repository renamed with a symlink left at its old name shows as one, by its new name", async () => {
  const { other, host, store, start, stop } = await rig();
  const old = `${other.dir}-old`;
  Deno.symlinkSync(other.dir, old);
  try {
    // Sessions and a template from before the rename keep the old path.
    store.createSession({
      id: "before",
      provider: "claude",
      title: "before",
      cwd: old,
      repoRoot: old,
      profile: "~/.claude",
      mode: "auto",
      sandbox: false,
      sandboxWritePaths: [],
    });
    store.saveTemplate("t1", {
      name: "app work",
      description: "",
      cwd: old,
      provider: null,
      profile: null,
      model: null,
      mode: null,
      sandbox: null,
      worktree: null,
      instructions: "",
      prompt: "",
    }, "local");
    // A session started through the old name runs in the new one.
    const { sessionId } = await start(old);
    const started = store.session(sessionId!)!;
    assertEquals(started.cwd, other.dir);
    assertEquals(started.repoRoot, other.dir);
    // And so does one in a new worktree, beside the repository's others.
    const { sessionId: wt } = await start(old, { worktree: "renamed-wt" });
    assertEquals(store.session(wt!)!.repoRoot, other.dir);
    const description = host.describe();
    assertEquals(description.recentDirectories, [other.dir]);
    assertEquals(description.directoryAliases, { [old]: other.dir });
    assertEquals(description.templates[0].cwd, other.dir);
    // The stored records are left as they were; what is shown is resolved.
    assertEquals(store.session("before")!.cwd, old);
    assertEquals(store.templates()[0].cwd, old);
    const shown = host.listSessions().find((s) => s.id === "before")!;
    assertEquals([shown.cwd, shown.repoRoot, shown.group], [
      other.dir,
      other.dir,
      other.dir,
    ]);
    assertEquals(
      new Set(
        host.listSessions().map((s) => s.group),
      ),
      new Set([other.dir]),
    );
  } finally {
    Deno.removeSync(old);
    await stop();
  }
});

Deno.test("what is out of place in a checkout is found, and what is ignored is not", () => {
  const repo = tempRepo("helm");
  try {
    assertEquals(inspectCheckout(repo.dir), null);
    Deno.mkdirSync(`${repo.dir}/data`);
    Deno.writeTextFileSync(`${repo.dir}/data/helm.db`, "ignored");
    assertEquals(inspectCheckout(repo.dir), null);
    Deno.writeTextFileSync(`${repo.dir}/README.md`, "changed\n");
    Deno.mkdirSync(`${repo.dir}/spike/browser`, { recursive: true });
    Deno.writeTextFileSync(`${repo.dir}/spike/browser/probe.ts`, "new\n");
    const dirt = inspectCheckout(repo.dir)!;
    assertEquals(dirt.branch, "main");
    assertEquals(dirt.files, [
      { path: "README.md", status: " M" },
      { path: "spike/browser/probe.ts", status: "??" },
    ]);
    git(repo.dir, "checkout", "--quiet", "-b", "spike");
    assertEquals(inspectCheckout(repo.dir)!.branch, "spike");
    git(repo.dir, "stash", "--include-untracked", "--quiet");
    // Clean, but on the wrong branch.
    assertEquals(inspectCheckout(repo.dir)!.files, []);
  } finally {
    repo.remove();
  }
});

/** Two sessions that wrote into helm's checkout, as their logs show. */
async function dirtied() {
  const r = await rig();
  const { helm, start, driver } = r;
  const spike = (await start(helm.dir, { worktree: "spike-base" }))
    .sessionId!;
  const questions = (await start(helm.dir, { worktree: "questions-base" }))
    .sessionId!;
  r.host.execute({
    id: "r1",
    issuedBy: "local",
    kind: "rename",
    sessionId: spike,
    title: "Browser use design",
  });
  r.host.execute({
    id: "r2",
    issuedBy: "local",
    kind: "rename",
    sessionId: questions,
    title: "Interactive agent questions",
  });
  // The spike wrote new files; the other edited one and staged another.
  Deno.mkdirSync(`${helm.dir}/spike/browser`, { recursive: true });
  Deno.writeTextFileSync(`${helm.dir}/spike/browser/probe.ts`, "probe\n");
  driver.emit(
    spike,
    claudeEvents.toolUse("Write", "w1", {
      file_path: `${helm.dir}/spike/browser/probe.ts`,
      content: "probe\n",
    }),
  );
  Deno.writeTextFileSync(`${helm.dir}/README.md`, "# proj\nquestions\n");
  Deno.writeTextFileSync(`${helm.dir}/src/app.ts`, "export const x = 2;\n");
  git(helm.dir, "add", "src/app.ts");
  driver.emit(
    questions,
    claudeEvents.toolUse("Edit", "e1", {
      file_path: `${helm.dir}/README.md`,
      old_string: "# proj",
      new_string: "# proj\nquestions",
    }),
  );
  driver.emit(
    questions,
    claudeEvents.toolUse("Bash", "b1", {
      command:
        `cd ${helm.dir} && sed -i '' s/1/2/ src/app.ts && git add src/app.ts`,
    }),
  );
  // And nobody's.
  Deno.writeTextFileSync(`${helm.dir}/stray.txt`, "who?\n");
  return { ...r, spike, questions };
}

Deno.test("each file in helm's checkout is put down to the session whose log last named it", async () => {
  const { host, notifications, spike, questions, stop } = await dirtied();
  const report = host.inspectCheckout()!;
  assertEquals(report.branch, "main");
  const by = Object.fromEntries(
    report.files.map((file) => [file.path, file.sessionId]),
  );
  assertEquals(by, {
    "README.md": questions,
    "src/app.ts": questions,
    "spike/browser/probe.ts": spike,
    "stray.txt": null,
  });
  assertEquals(
    report.sessions.map((s) => s.title).sort(),
    ["Browser use design", "Interactive agent questions"],
  );
  // The pages hear of it once, and in `describe` from then on.
  assertEquals(host.describe().checkout, report);
  host.inspectCheckout();
  assertEquals(
    notifications.filter((n) => n.type === "checkout").length,
    1,
  );
  await stop();
});

Deno.test("moving to a worktree loses nothing and leaves the checkout clean on main", async () => {
  const { helm, host, execute, notifications, spike, questions, notes, stop } =
    await dirtied();
  host.inspectCheckout();
  const receipt = await execute({ kind: "rescue-checkout" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const result = receipt.result as {
    groups: { branch: string; path: string; files: string[] }[];
    problems: string[];
    restored: boolean;
  };
  assertEquals(result.problems, []);
  assert(result.restored);
  assertEquals(inspectCheckout(helm.dir), null);
  assertEquals(
    notifications.filter((n) => n.type === "checkout").at(-1),
    { type: "checkout", checkout: null },
  );
  const branches = result.groups.map((group) => group.branch).sort();
  assertEquals(branches.length, 3);
  assert(branches.includes("helm-wip-browser-use-design"));
  assert(branches.includes("helm-wip-interactive-agent-questions"));
  const at = (branch: string) =>
    result.groups.find((group) => group.branch === branch)!.path;
  const spikeTree = at("helm-wip-browser-use-design");
  const questionsTree = at("helm-wip-interactive-agent-questions");
  assertEquals(
    spikeTree,
    `${helm.worktreesRoot}/helm/helm-wip-browser-use-design`,
  );
  // Every byte is where it went, staged and unstaged as it was.
  assertEquals(
    Deno.readTextFileSync(`${spikeTree}/spike/browser/probe.ts`),
    "probe\n",
  );
  assertEquals(
    Deno.readTextFileSync(`${questionsTree}/README.md`),
    "# proj\nquestions\n",
  );
  assertEquals(
    Deno.readTextFileSync(`${questionsTree}/src/app.ts`),
    "export const x = 2;\n",
  );
  assertEquals(git(questionsTree, "diff", "--name-only"), "README.md");
  assertEquals(
    git(questionsTree, "diff", "--cached", "--name-only"),
    "src/app.ts",
  );
  const stray = result.groups.find((group) =>
    group.files.includes("stray.txt")
  )!;
  assertEquals(Deno.readTextFileSync(`${stray.path}/stray.txt`), "who?\n");
  // Nothing left behind in the checkout, and no stash left over.
  assert(!existsSync(`${helm.dir}/spike`));
  assertEquals(git(helm.dir, "stash", "list"), "");
  // Each session is told where its files went.
  assertStringIncludes(notes(spike).join("\n"), spikeTree);
  assertStringIncludes(notes(questions).join("\n"), questionsTree);
  await stop();
});

Deno.test("a checkout left on a branch at main's commit is put back on main", async () => {
  const { helm, host, execute, stop } = await rig();
  git(helm.dir, "checkout", "--quiet", "-b", "browser-spike");
  Deno.writeTextFileSync(`${helm.dir}/new.ts`, "x\n");
  assertEquals(host.inspectCheckout()!.branch, "browser-spike");
  const receipt = await execute({ kind: "rescue-checkout" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(receipt.result!.leftBranch, null);
  assertEquals(git(helm.dir, "branch", "--show-current"), "main");
  assertEquals(host.checkout, null);
  await stop();
});

Deno.test("a branch with commits of its own is left for the user, and the checkout goes back to main", async () => {
  const { helm, execute, stop } = await rig();
  git(helm.dir, "checkout", "--quiet", "-b", "spike");
  Deno.writeTextFileSync(`${helm.dir}/committed.ts`, "c\n");
  git(helm.dir, "add", "committed.ts");
  git(helm.dir, "commit", "--quiet", "-m", "spike work");
  const head = git(helm.dir, "rev-parse", "HEAD");
  Deno.writeTextFileSync(`${helm.dir}/README.md`, "edited on the spike\n");
  const receipt = await execute({ kind: "rescue-checkout" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(receipt.result!.leftBranch, "spike");
  assertEquals(git(helm.dir, "branch", "--show-current"), "main");
  assertEquals(git(helm.dir, "rev-parse", "spike"), head);
  assertEquals(inspectCheckout(helm.dir), null);
  // The uncommitted edit went to a worktree that starts from the spike.
  const [group] = receipt.result!.groups as { path: string }[];
  assertEquals(
    Deno.readTextFileSync(`${group.path}/README.md`),
    "edited on the spike\n",
  );
  assert(existsSync(`${group.path}/committed.ts`));
  await stop();
});

Deno.test("a repository marked no-worktree defaults to starting in its checkout", async () => {
  const { helm, other, host, execute, start, stop } = await rig();
  // By default the top of a primary checkout takes a worktree.
  assertEquals(host.directoryInfo(other.dir)?.worktreeDefault, true);
  assertEquals(host.directoryInfo(`${other.dir}/src`)?.worktreeDefault, false);
  assertEquals(host.directoryInfo(helm.dir)?.worktreeDefault, true);
  const set = await execute({
    kind: "set-repo-worktree",
    repoRoot: other.dir,
    worktree: false,
  });
  assertEquals(set.status, "succeeded", JSON.stringify(set));
  assertEquals(host.directoryInfo(other.dir)?.worktreeDefault, false);
  // What the form sends then, no worktree, starts in the checkout itself.
  const started = await start(other.dir);
  assertEquals(started.status, "succeeded", JSON.stringify(started));
  assertEquals(host.listSessions()[0].cwd, other.dir);
  // Ticked on the form anyway, it still gets one.
  await start(other.dir, { worktree: "wanted" });
  assert(
    host.listSessions().some((s) =>
      s.cwd === `${helm.worktreesRoot}/app/wanted`
    ),
  );
  // helm's own checkout always takes one; an agent cannot set it.
  const onHelm = await execute({
    kind: "set-repo-worktree",
    repoRoot: helm.dir,
    worktree: false,
  });
  assertEquals(onHelm.error?.code, "helm-checkout");
  const byAgent = await host.execute({
    id: "agent-set",
    issuedBy: "session:someone",
    kind: "set-repo-worktree",
    repoRoot: other.dir,
    worktree: true,
  });
  assertEquals(byAgent.error?.code, "not-human");
  const sub = await execute({
    kind: "set-repo-worktree",
    repoRoot: `${other.dir}/src`,
    worktree: true,
  });
  assertEquals(sub.error?.code, "not-a-repository");
  await stop();
});

Deno.test("the config's repos can turn a repository's worktree default off, and the form's setting wins", async () => {
  const { helm, other, host, execute, stop } = await rig((dir) => ({
    [dir]: { worktree: false },
  }));
  assertEquals(host.directoryInfo(other.dir)?.worktreeDefault, false);
  assertEquals(host.directoryInfo(helm.dir)?.worktreeDefault, true);
  await execute({
    kind: "set-repo-worktree",
    repoRoot: other.dir,
    worktree: true,
  });
  assertEquals(host.directoryInfo(other.dir)?.worktreeDefault, true);
  await stop();
});

/** A change's notice in a session's log, as the lifecycle watch writes it. */
function ciFailed(store: Store, sessionId: string) {
  store.appendEvent(sessionId, {
    source: "helm",
    kind: "helm.lifecycle.changed",
    role: "system",
    text: "CI failing on #34",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native: { stage: "CI", from: "running", to: "failed", detail: null },
  });
}

Deno.test("a notes repository's sessions carry kind notes, start with no worktree, and get no CI notice", async () => {
  const { helm, other, host, store, execute, start, notifications, stop } =
    await rig();
  const first = await start(other.dir, { worktree: "before" });
  assertEquals(first.status, "succeeded", JSON.stringify(first));
  const id = host.listSessions()[0].id;
  ciFailed(store, id);
  assertEquals(host.listSessions()[0].kind, undefined);
  assertEquals(host.listSessions()[0].lifecycle?.failed, true);
  assertEquals(host.directoryInfo(other.dir)?.kind, undefined);

  const pushed = notifications.length;
  const set = await execute({
    kind: "set-repo-kind",
    repoRoot: other.dir,
    repoKind: "notes",
  });
  assertEquals(set.status, "succeeded", JSON.stringify(set));
  // Its sessions are pushed to the page again, as notes, worktree or not.
  assert(
    notifications.slice(pushed).some((n) =>
      n.type === "session" && n.session.id === id && n.session.kind === "notes"
    ),
  );
  const record = host.listSessions().find((s) => s.id === id)!;
  assertEquals(record.kind, "notes");
  // A CI notice does not put it in Needs you.
  assertEquals(record.lifecycle, undefined);
  // The form starts it with no worktree, and says it is notes.
  assertEquals(host.directoryInfo(other.dir)?.worktreeDefault, false);
  assertEquals(host.directoryInfo(other.dir)?.kind, "notes");
  // A worktree asked for still overrides it, as does the repo's own say.
  await execute({
    kind: "set-repo-worktree",
    repoRoot: other.dir,
    worktree: true,
  });
  assertEquals(host.directoryInfo(other.dir)?.worktreeDefault, true);

  // helm's checkout holds code; an agent cannot say.
  const onHelm = await execute({
    kind: "set-repo-kind",
    repoRoot: helm.dir,
    repoKind: "notes",
  });
  assertEquals(onHelm.error?.code, "helm-checkout");
  const byAgent = await host.execute({
    id: "agent-kind",
    issuedBy: "session:someone",
    kind: "set-repo-kind",
    repoRoot: other.dir,
    repoKind: "code",
  });
  assertEquals(byAgent.error?.code, "not-human");

  // Back to code, the notice shows again.
  await execute({
    kind: "set-repo-kind",
    repoRoot: other.dir,
    repoKind: "code",
  });
  const back = host.listSessions().find((s) => s.id === id)!;
  assertEquals(back.kind, undefined);
  assertEquals(back.lifecycle?.failed, true);
  await stop();
});

Deno.test("the config's repos can mark a repository as notes, and the page's setting wins", async () => {
  const { other, host, execute, stop } = await rig((dir) => ({
    [dir]: { kind: "notes" },
  }));
  assertEquals(host.directoryInfo(other.dir)?.kind, "notes");
  assertEquals(host.directoryInfo(other.dir)?.worktreeDefault, false);
  await execute({
    kind: "set-repo-kind",
    repoRoot: other.dir,
    repoKind: "code",
  });
  assertEquals(host.directoryInfo(other.dir)?.kind, undefined);
  assertEquals(host.directoryInfo(other.dir)?.worktreeDefault, true);
  await stop();
});
