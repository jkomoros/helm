import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import {
  activeRoots,
  assessRuns,
  fixerBrief,
  fixesBreak,
  type PullRow,
  readClaim,
  RedCiError,
  type RedCiOptions,
  RedCiWatch,
  type RunRow,
} from "../src/host/red-ci.ts";
import { AgentHost } from "../src/host/host.ts";
import { runCommand, type Runner } from "../src/host/pulls.ts";
import { Store } from "../src/host/store.ts";
import type { Command, RedCiStatus, StoredSession } from "../src/host/types.ts";
import { redCiConfig } from "../src/config.ts";
import { newlyRed, redCardText, redWaiting } from "../src/shared/red-ci.ts";
import { FakeDriver } from "./fake-driver.ts";
import { git, tempRepo } from "./git-repo.ts";

let runId = 0;
function run(
  workflowName: string,
  headSha: string,
  createdAt: string,
  conclusion: string,
  status = "completed",
): RunRow {
  return {
    databaseId: ++runId,
    workflowName,
    headSha,
    status,
    conclusion: status === "completed" ? conclusion : "",
    createdAt,
    url: `https://github.com/acme/app/actions/runs/${runId}`,
  };
}

Deno.test("a workflow whose newest finished run failed is red, from the first of its streak", () => {
  const verdict = assessRuns([
    run("lint", "ccc", "2026-12-16T14:30:00Z", "failure"),
    run("lint", "bbb", "2026-12-16T14:10:00Z", "failure"),
    run("lint", "aaa", "2026-12-16T14:00:00Z", "success"),
    // Cancelled runs say nothing either way.
    run("e2e", "ccc", "2026-12-16T14:31:00Z", "cancelled"),
    run("e2e", "bbb", "2026-12-16T14:11:00Z", "timed_out"),
    run("docs", "ccc", "2026-12-16T14:32:00Z", "success"),
  ]);
  assertEquals(verdict.state, "red");
  assertEquals(verdict.workflows.map((w) => w.name), ["e2e", "lint"]);
  assertEquals(verdict.sha, "bbb");
  assertEquals(verdict.since, "2026-12-16T14:10:00Z");
});

Deno.test("a newer run going on a red workflow waits; all passing is green", () => {
  assertEquals(
    assessRuns([
      run("lint", "ccc", "2026-12-16T14:30:00Z", "", "in_progress"),
      run("lint", "bbb", "2026-12-16T14:10:00Z", "failure"),
    ]).state,
    "pending",
  );
  assertEquals(
    assessRuns([
      run("lint", "ccc", "2026-12-16T14:30:00Z", "success"),
      run("lint", "bbb", "2026-12-16T14:10:00Z", "failure"),
    ]).state,
    "green",
  );
  assertEquals(assessRuns([]).state, "green");
});

function session(
  id: string,
  extra: Partial<StoredSession> = {},
): StoredSession {
  return {
    id,
    provider: "claude",
    title: id,
    cwd: "/w/app/feature",
    repoRoot: "/r/app",
    groupRoot: null,
    profile: "p",
    mode: "auto",
    model: null,
    sandbox: false,
    status: "idle",
    statusDetail: null,
    createdAt: "2026-12-16T10:00:00Z",
    updatedAt: "2026-12-16T14:00:00Z",
    archived: false,
    lastSeq: 0,
    heldCount: 0,
    role: null,
    parentId: null,
    overage: null,
    archiveRequest: null,
    instructions: null,
    makesTemplates: false,
    templateId: null,
    parked: false,
    ...extra,
  };
}

Deno.test("a repository is active while a recent session lands into it from a worktree", () => {
  const now = Date.parse("2026-12-16T15:00:00Z");
  assertEquals(
    activeRoots([
      session("a"),
      // In the primary checkout: not landing.
      session("b", { cwd: "/r/other", repoRoot: "/r/other" }),
      session("c", { repoRoot: "/r/old", updatedAt: "2026-12-14T10:00:00Z" }),
      session("d", { repoRoot: "/r/gone", archived: true }),
    ], now),
    ["/r/app"],
  );
});

/** A watcher over one repository, with gh answering `runs`. */
function watcher(extra: Partial<RedCiOptions> = {}) {
  const state = {
    runs: [] as RunRow[],
    ghError: "",
    sessions: [session("worker")],
    started: [] as { id: string; prompt: string; worktree: string }[],
    interrupted: [] as string[],
    pulls: new Set<string>(),
    /** Open PRs `gh pr list` gives. */
    prs: [] as PullRow[],
    /** Merged PRs `gh pr list --state merged` gives. */
    merged: [] as PullRow[],
    /** Branches `git show-ref` finds. */
    branches: new Set<string>(),
    /** The PR that merged the break, as `gh api …/pulls` gives it. */
    breaking: "",
    /** The PR URLs each session's log links. */
    linked: {} as Record<string, string[]>,
    status: { cards: [], off: [] } as RedCiStatus,
    ghCalls: 0,
  };
  const now = Date.parse("2026-12-16T15:00:00Z");
  let clock = now;
  const fake: Runner = (program, args) => {
    if (program === "git" && args[0] === "show-ref") {
      const found = state.branches.has(args.at(-1)!.replace("refs/heads/", ""));
      return Promise.resolve({ ok: found, stdout: "", stderr: "" });
    }
    if (program === "git") {
      return Promise.resolve({
        ok: true,
        stdout: "git@github.com:acme/app.git\n",
        stderr: "",
      });
    }
    state.ghCalls++;
    if (state.ghError) {
      return Promise.resolve({ ok: false, stdout: "", stderr: state.ghError });
    }
    if (args[0] === "repo") {
      return Promise.resolve({ ok: true, stdout: "main\n", stderr: "" });
    }
    if (args[0] === "api") {
      return Promise.resolve({ ok: true, stdout: state.breaking, stderr: "" });
    }
    if (args[0] === "pr") {
      const merged = args.includes("merged");
      return Promise.resolve({
        ok: true,
        stdout: JSON.stringify(merged ? state.merged : state.prs),
        stderr: "",
      });
    }
    return Promise.resolve({
      ok: true,
      stdout: JSON.stringify(state.runs),
      stderr: "",
    });
  };
  const watch = new RedCiWatch({
    db: extra.db ?? new DatabaseSync(":memory:"),
    run: fake,
    config: { enabled: true, pollMinutes: 5, off: [] },
    now: () => clock,
    sessions: () => state.sessions,
    start: (start) => {
      state.started.push(start);
      state.sessions = [
        ...state.sessions,
        session(start.id, { title: start.title, status: "working" }),
      ];
      return Promise.resolve();
    },
    interrupt: (id) => {
      state.interrupted.push(id);
      return Promise.resolve();
    },
    hasPull: (id) => state.pulls.has(id),
    pullsOf: (id) => state.linked[id] ?? [],
    changed: (status) => state.status = status,
    ...extra,
  });
  return {
    state,
    watch,
    advance: (ms: number) => clock += ms,
  };
}

const red = () => [
  run("lint", "abc1234def", "2026-12-16T14:02:00Z", "failure"),
  run("lint", "0000000", "2026-12-16T13:00:00Z", "success"),
];

Deno.test("a red main is offered once; Fix it starts one fixer, with the user's approvals in its brief", async () => {
  const { state, watch } = watcher();
  state.runs = red();
  await watch.tick();
  assertEquals(state.status.cards.map((c) => [c.repo, c.state, c.sha]), [
    ["acme/app", "red", "abc1234def"],
  ]);
  assertStringIncludes(
    redCardText(state.status.cards[0], new Date("2026-12-16T15:00:00Z")),
    "acme/app main is red · lint · since abc1234",
  );
  // Still red, a newer failure: the same break, the same card.
  state.runs = [
    run("lint", "fff", "2026-12-16T14:40:00Z", "failure"),
    ...red(),
  ];
  await watch.tick();
  assertEquals(state.status.cards[0].sha, "abc1234def");

  const id = await watch.fix("acme/app", "local", "fixer-1");
  assertEquals(id, "fixer-1");
  assertEquals(state.started.length, 1);
  const { prompt, worktree } = state.started[0];
  assertEquals(worktree, "red-ci/abc1234");
  assertStringIncludes(prompt, "The user approved this");
  assertStringIncludes(prompt, "revert the breaking commit instead");
  assertStringIncludes(
    prompt,
    "merge it yourself as soon as its required checks",
  );
  assertStringIncludes(prompt, "already claimed:");
  assertEquals(state.status.cards[0].state, "fixing");
  assertEquals(state.status.cards[0].fixer?.title, "Fix red main: acme/app");
  // The lock: no second fixer for the same break.
  await watch.fix("acme/app", "local", "fixer-2").then(
    () => assert(false, "a second fixer started"),
    (error) => assertEquals(error.code, "red-ci-gone"),
  );
  assertEquals(state.started.length, 1);
});

Deno.test("main green before the fixer has a PR stops it; a new break is offered afresh", async () => {
  const { state, watch } = watcher();
  state.runs = red();
  await watch.tick();
  await watch.fix("acme/app", "local", "fixer-1");
  state.runs = [
    run("lint", "fixed", "2026-12-16T14:50:00Z", "success"),
    ...red(),
  ];
  await watch.tick();
  assertEquals(state.interrupted, ["fixer-1"]);
  assertEquals(state.status.cards, []);

  // With a PR of its own, a green main leaves it to finish.
  state.runs = [
    run("lint", "again", "2026-12-16T15:10:00Z", "failure"),
    ...state.runs,
  ];
  await watch.tick();
  assertEquals(state.status.cards[0].state, "red");
  assertEquals(state.status.cards[0].sha, "again");
  await watch.fix("acme/app", "local", "fixer-2");
  state.pulls.add("fixer-2");
  state.runs = [
    run("lint", "ok", "2026-12-16T15:30:00Z", "success"),
    ...state.runs,
  ];
  await watch.tick();
  assertEquals(state.interrupted, ["fixer-1"]);
});

Deno.test("a fixer that finds the break claimed shows the claim, and it is offered again 2 hours on", async () => {
  const { state, watch, advance } = watcher();
  state.runs = red();
  await watch.tick();
  await watch.fix("acme/app", "local", "fixer-1");
  watch.turnEnded("someone-else", () => "already claimed: nope");
  assertEquals(state.status.cards[0].state, "fixing");
  watch.turnEnded("fixer-1", () => "Looked.\n\nalready claimed: tk-42 by bob");
  assertEquals(state.status.cards[0].state, "claimed");
  assertEquals(state.status.cards[0].claim, "tk-42 by bob");
  advance(60 * 60 * 1000);
  await watch.tick();
  assertEquals(state.status.cards[0].state, "claimed");
  // The claim lapses, but the fixer is still there, idle: it holds the
  // break, and Fix opens it rather than starting a second.
  advance(61 * 60 * 1000);
  await watch.tick();
  assertEquals(state.status.cards[0].state, "fixing");
  assertEquals(state.status.cards[0].fixer?.id, "fixer-1");
  assertEquals(await watch.fix("acme/app", "local", "fixer-2"), "fixer-1");
  assertEquals(state.started.length, 1);
  // Archived, it lets go of the break.
  state.sessions = state.sessions.map((s) =>
    s.id === "fixer-1" ? { ...s, archived: true } : s
  );
  await watch.tick();
  assertEquals(state.status.cards, []);
});

Deno.test("a fixer the table forgot is found by its worktree; Fix never trips on an existing branch", async () => {
  const { state, watch } = watcher();
  state.runs = red();
  state.sessions = [
    session("worker"),
    session("old-fixer", {
      title: "Fix red main: acme/app",
      cwd: "/w/app/red-ci-abc1234",
      status: "idle",
      parked: true,
    }),
  ];
  await watch.tick();
  assertEquals(state.status.cards[0].state, "fixing");
  assertEquals(state.status.cards[0].fixer?.id, "old-fixer");
  assertEquals(await watch.fix("acme/app", "local", "new"), "old-fixer");
  assertEquals(state.started, []);

  // Archived, but its branch left behind: a new fixer gets a fresh one.
  const { watch: second, state: s2 } = watcher();
  s2.runs = red();
  s2.branches.add("red-ci/abc1234");
  await second.tick();
  assertEquals(s2.status.cards[0].state, "red");
  await second.fix("acme/app", "local", "fixer-1");
  assertEquals(s2.started[0].worktree, "red-ci/abc1234-2");
});

Deno.test("a fix merged since the break shows as landed, CI pending, until a red run after it", async () => {
  const { state, watch } = watcher();
  state.runs = red();
  await watch.tick();
  assertEquals(state.status.cards[0].state, "red");
  const pr: PullRow = {
    number: 31,
    title: "Stub the bridge (fixes main)",
    headRefName: "bridge-stub",
    headRefOid: "f13e8fe",
    createdAt: "2026-12-16T14:10:00Z",
    updatedAt: "2026-12-16T14:50:00Z",
    mergedAt: "2026-12-16T14:55:00Z",
    url: "https://github.com/acme/app/pull/31",
    author: { login: "bob" },
  };
  // Merged before the break: says nothing of it.
  state.merged = [{ ...pr, mergedAt: "2026-12-16T13:30:00Z" }];
  await watch.tick();
  assertEquals(state.status.cards[0].state, "red");
  state.merged = [pr];
  // CI on the merge still running: pending, and the card says so.
  state.runs = [
    run("lint", "merge", "2026-12-16T14:56:00Z", "", "in_progress"),
    ...red(),
  ];
  await watch.tick();
  const card = state.status.cards[0];
  assertEquals(card.state, "owned");
  assertEquals(card.owner?.landed, true);
  assertEquals(
    redCardText(card),
    "acme/app main is red · bob's fix landed (PR #31), CI pending",
  );
  assertEquals(redWaiting(state.status), []);
  // Its CI came back red: it did not fix it, and the break is offered.
  state.runs = [
    run("lint", "merge", "2026-12-16T14:56:00Z", "failure"),
    ...red(),
  ];
  await watch.tick();
  assertEquals(state.status.cards[0].state, "red");
});

Deno.test("Not now hides the break; Off stops the watch for the repo until turned on", async () => {
  const { state, watch } = watcher();
  state.runs = red();
  await watch.tick();
  watch.notNow("acme/app");
  assertEquals(state.status.cards, []);
  await watch.tick();
  assertEquals(state.status.cards, []);

  watch.setOff("acme/app", true);
  assertEquals(state.status.off, [{ repo: "acme/app", root: "/r/app" }]);
  const calls = state.ghCalls;
  await watch.tick();
  assertEquals(state.ghCalls, calls);
  watch.setOff("acme/app", false);
  assertEquals(state.status.off, []);
});

Deno.test("a fixer archived lets go of its break, which is not offered again", async () => {
  const { state, watch } = watcher();
  state.runs = red();
  await watch.tick();
  await watch.fix("acme/app", "local", "fixer-1");
  state.sessions = state.sessions.map((s) =>
    s.id === "fixer-1" ? { ...s, archived: true } : s
  );
  await watch.tick();
  assertEquals(state.status.cards, []);
});

Deno.test("config off, a logged-out gh and a non-GitHub origin are quiet", async () => {
  const off = watcher({
    config: { enabled: true, pollMinutes: 5, off: ["ACME/app"] },
  });
  off.state.runs = red();
  await off.watch.tick();
  assertEquals(off.state.ghCalls, 0);
  assertEquals(off.state.status.cards, []);

  const out = watcher();
  out.state.ghError =
    "To get started with GitHub CLI, please run: gh auth login";
  await out.watch.tick();
  assertEquals(out.state.status.cards, []);

  const local = watcher({
    run: () =>
      Promise.resolve({ ok: true, stdout: "/srv/app.git", stderr: "" }),
  });
  await local.watch.tick();
  assertEquals(local.state.status.cards, []);
});

Deno.test("the redCi config", () => {
  assertEquals(redCiConfig(undefined), {
    enabled: true,
    pollMinutes: 5,
    off: [],
  });
  assertEquals(redCiConfig({ enabled: false, off: ["a/b"] }).off, ["a/b"]);
  let thrown = "";
  try {
    redCiConfig({ auto: ["a/b"] });
  } catch (error) {
    thrown = String(error);
  }
  assertStringIncludes(thrown, "unknown redCi.auto");
});

Deno.test("the page chimes for a break newly offered, not for one it knew", () => {
  const card = {
    repo: "acme/app",
    state: "red" as const,
    workflows: [],
    sha: "abc",
    since: "2026-12-16T14:02:00Z",
  };
  const empty = { cards: [], off: [] };
  assertEquals(newlyRed(empty, { cards: [card], off: [] }), ["acme/app"]);
  assertEquals(
    newlyRed({ cards: [card], off: [] }, { cards: [card], off: [] }),
    [],
  );
  assertEquals(
    newlyRed(empty, { cards: [{ ...card, state: "fixing" }], off: [] }),
    [],
  );
});

Deno.test("through the host: Fix it starts a root fixer in a red-ci worktree, only at the user's word", async () => {
  const app = tempRepo("app");
  git(app.dir, "remote", "add", "origin", "https://github.com/acme/app.git");
  const sha = git(app.dir, "rev-parse", "HEAD");
  const runs = [
    run("ci", sha, "2026-12-16T14:02:00Z", "failure"),
  ];
  // git for real; gh stubbed.
  const fake: Runner = (program, args, cwd) =>
    program === "git" ? runCommand(program, args, cwd) : Promise.resolve(
      args[0] === "repo"
        ? { ok: true, stdout: "main\n", stderr: "" }
        : args[0] === "pr"
        ? { ok: true, stdout: "[]", stderr: "" }
        : args[0] === "api"
        ? { ok: true, stdout: "", stderr: "" }
        : { ok: true, stdout: JSON.stringify(runs), stderr: "" },
    );
  const store = new Store(":memory:");
  const driver = new FakeDriver();
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [driver],
    run: fake,
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: false,
      idleReleaseMinutes: 0,
      nameSessions: false,
      worktreesRoot: app.worktreesRoot,
      redCi: { enabled: true, pollMinutes: 60, off: [] },
    },
    newId: () => `id-${++next}`,
  });
  await host.start();
  let commands = 0;
  const execute = (command: object, issuedBy = "local") =>
    host.execute({ id: `c${++commands}`, issuedBy, ...command } as Command);
  try {
    const worker = await execute({
      kind: "start",
      cwd: app.dir,
      prompt: "work",
      trustDirectory: true,
      worktree: "feature",
    });
    assertEquals(worker.status, "succeeded", JSON.stringify(worker));
    await host.redCiWatch.tick();
    assertEquals(host.describe().redCi.cards.map((c) => c.state), ["red"]);

    const agent = await execute(
      { kind: "red-ci", repo: "acme/app", action: "fix" },
      "session:id-1",
    );
    assertEquals(agent.error?.code, "red-ci-human");

    const fix = await execute({
      kind: "red-ci",
      repo: "acme/app",
      action: "fix",
    });
    assertEquals(fix.status, "succeeded", JSON.stringify(fix));
    const fixerId = (fix.result as { fixer: string }).fixer;
    assertEquals(fix.sessionId, fixerId);
    const fixer = host.listSessions().find((s) => s.id === fixerId)!;
    assertEquals(fixer.title, "Fix red main: acme/app");
    assertEquals(fixer.parentId, null);
    assertEquals(
      fixer.cwd,
      `${app.worktreesRoot}/app/red-ci-${sha.slice(0, 7)}`,
    );
    const started = driver.calls.filter((c) => c.method === "startSession");
    assertEquals(started.length, 2);
    const card = host.describe().redCi.cards[0];
    assertEquals([card.state, card.fixer?.id], ["fixing", fixerId]);
  } finally {
    await host.stop();
    store.close();
    app.remove();
  }
});

Deno.test("ci-green waits are read on the red CI tick, off or not, and green says so", async () => {
  const greens: string[] = [];
  let waited = [{ repo: "acme/app", root: "/r/app" }];
  const { state, watch } = watcher({
    waited: () => waited,
    green: (repo) => greens.push(repo),
  });
  // A session in the primary checkout alone: nothing else makes it watched.
  state.sessions = [session("waiter", { cwd: "/r/app" })];
  state.runs = red();
  await watch.tick();
  assertEquals(greens, []);
  // No card for a repository no session lands into.
  assertEquals(state.status.cards, []);
  state.runs = [
    run("lint", "fixed", "2026-12-16T14:50:00Z", "success"),
    ...red(),
  ];
  await watch.tick();
  assertEquals(greens, ["acme/app"]);
  waited = [];
  await watch.tick();
  assertEquals(greens.length, 1);
});

Deno.test("ciOf names the repository and says how its main stands", async () => {
  const { state, watch } = watcher();
  state.runs = red();
  const ci = await watch.ciOf(session("waiter", { cwd: "/r/app" }));
  assertEquals(ci, { repo: "acme/app", root: "/r/app", state: "red" });
  await assertRejects(
    () => watch.ciOf(session("waiter"), "not a repo"),
    RedCiError,
    "is not a GitHub owner/name",
  );
});

Deno.test("waits from the old table are taken once, to be made waits", () => {
  const db = new DatabaseSync(":memory:");
  const { watch } = watcher({ db });
  db.prepare(
    "INSERT INTO red_ci_waits (session_id, repo, root, at) VALUES (?, ?, ?, ?)",
  ).run("worker", "acme/app", "/r/app", 0);
  assertEquals(watch.takeLegacyWaits(), [
    { sessionId: "worker", repo: "acme/app" },
  ]);
  assertEquals(watch.takeLegacyWaits(), []);
});

Deno.test("wait_for_green through the bus: judged on main's newest commit, a quiet wait, and green wakes the agent", async () => {
  const { rig, settle } = await import("./bus-rig.ts");
  const { waitsOnYou } = await import("../src/client/attention.ts");
  // The runs' verdict is green throughout: the last finished run passed.
  // Only the newest commit's own checks may say otherwise.
  const runs: RunRow[] = [
    run("lint", "old", "2025-12-31T23:00:00Z", "success"),
  ];
  let head = "a1d0000";
  let landed = "2025-12-31T23:00:00Z";
  const checks: Record<string, Record<string, unknown>[]> = {
    a1d0000: [{ name: "lint", status: "completed", conclusion: "success" }],
  };
  const fake: Runner = (program, args) => {
    const line = args.join(" ");
    const ok = (stdout: string) =>
      Promise.resolve({ ok: true, stdout, stderr: "" });
    if (program === "git") return ok("https://github.com/acme/app.git\n");
    if (args[0] === "repo") return ok("main\n");
    if (args[0] === "run") return ok(JSON.stringify(runs));
    if (line.startsWith("api repos/acme/app/commits/main ")) {
      return ok(`${head} ${landed}\n`);
    }
    const sha = /^api repos\/acme\/app\/commits\/(\w+)\/check-runs/
      .exec(line)?.[1];
    if (sha) return ok(JSON.stringify({ check_runs: checks[sha] ?? [] }));
    return Promise.resolve({ ok: false, stdout: "", stderr: "no" });
  };
  const r = await rig({
    run: fake,
    redCi: { enabled: true, pollMinutes: 60, off: [] },
  });
  const id = await r.start();
  // Green already: nothing to wait for.
  const now = await r.driver.tool(id, "wait_for_green", {});
  assertEquals(now.isError, false, now.text);
  assertStringIncludes(now.text, "Not parked");

  // A merge lands: its commit has no checks yet, then one running. The
  // commit before was green, and so are the runs, yet it is not met.
  head = "eeee001";
  landed = new Date(r.clock.now).toISOString();
  const fresh = await r.driver.tool(id, "wait_for_green", {});
  assertEquals(fresh.isError, false, fresh.text);
  assertStringIncludes(fresh.text, "Parked until: main green on CI");
  assertStringIncludes(fresh.text, "acme/app's main is pending");
  checks.eeee001 = [{ name: "lint", status: "in_progress", conclusion: null }];
  r.clock.now += 60_000;
  const called = await r.driver.tool(id, "wait_for_green", {});
  assertEquals(called.isError, false, called.text);
  assertStringIncludes(called.text, "Parked until: main green on CI");
  r.finish(id, "Can't land: CI on main is still running.");
  await settle();
  const row = () => r.host.listSessions().find((s) => s.id === id)!;
  assertEquals(row().wait?.summary, "main green on CI");
  assertEquals(waitsOnYou(row(), 0), false);
  const prompts = () =>
    r.driver.calls.filter((c) => c.method === "prompt").length;
  const before = prompts();
  // Still running on the tick: nobody is woken.
  r.clock.now += 60_000;
  await r.host.redCiWatch.tick();
  await settle();
  assertEquals(prompts(), before);

  // It finishes green: the wait fires.
  checks.eeee001 = [{
    name: "lint",
    status: "completed",
    conclusion: "success",
  }];
  r.clock.now += 60_000;
  await r.host.redCiWatch.tick();
  await settle();
  assertEquals(prompts(), before + 1);
  const said = r.host.eventsAfter(id, 0).filter((e) => e.kind === "helm.prompt")
    .map((e) => e.text ?? "");
  assertStringIncludes(
    said.at(-1)!,
    "CI on the newest commit of acme/app's main is green",
  );
  assertEquals(row().wait, undefined);

  // A red merge commit is not met either, and the park says it is red.
  head = "eeee002";
  checks.eeee002 = [{
    name: "lint",
    status: "completed",
    conclusion: "failure",
  }];
  const red = await r.driver.tool(id, "wait_for_green", {});
  assertEquals(red.isError, false, red.text);
  assertStringIncludes(red.text, "Parked until");
  assertStringIncludes(red.text, "acme/app's main is red");
  r.clock.now += 60_000;
  await r.host.redCiWatch.tick();
  await settle();
  assertEquals(prompts(), before + 1);

  // A bad name is refused, not registered.
  const bad = await r.driver.tool(id, "wait_for_green", { repo: "not a repo" });
  assertEquals(bad.isError, true);
  await r.host.stop();
});

Deno.test("the fixer claims on the configured tracker, else GitHub issues", () => {
  const info = {
    workflows: [{ name: "ci", url: "https://example.com/run/1" }],
    sha: "abcdef1234",
    since: "2026-01-01",
  } as Parameters<typeof fixerBrief>[1];
  assertStringIncludes(fixerBrief("acme/app", info), "gh issue list");
  const own = fixerBrief("acme/app", info, "the team board: `board find`.");
  assertStringIncludes(own, "The tracker is the team board: `board find`.");
  assert(!own.includes("gh issue list"));
  assertEquals(
    redCiConfig({ tracker: " the team board. " }).tracker,
    "the team board.",
  );
});

function pr(
  number: number,
  title: string,
  extra: Partial<PullRow> = {},
): PullRow {
  return {
    number,
    title,
    body: "",
    headRefName: `branch-${number}`,
    headRefOid: `head-${number}`,
    createdAt: "2026-12-16T14:50:00Z",
    url: `https://github.com/acme/app/pull/${number}`,
    author: { login: "bob" },
    ...extra,
  };
}

const breakInfo = {
  workflows: [{ name: "lint", url: "u" }],
  sha: "abc1234def",
  since: "2026-12-16T14:02:00Z",
};

Deno.test("a PR fixes the break when it says so, narrowly", () => {
  const says = (title: string, extra: Partial<PullRow> = {}) =>
    fixesBreak(pr(1, title, extra), breakInfo);
  assert(says("Fix red main"));
  assert(says("Revert the rename", { body: "It broke abc1234." }));
  assert(says("Restore the import", { body: "Broken by abc1234." }));
  assert(says("Fix lint after the rename"));
  assert(says("Tidy", { headRefName: "fix-ci" }));
  assert(says("Unbreak the build"));
  assert(
    fixesBreak(pr(1, "Revert #9"), {
      ...breakInfo,
      breaking: "https://github.com/acme/app/pull/9",
    }),
  );
  assert(!says("Add a parser"));
  assert(!says("Fix a typo in the README"));
  assert(!says("Revert the parser"));
  assert(!says("Fix login redirect", { body: "Fixes lint; adds tests." }));
  assert(!says("Nav", { headRefName: "fix/main-nav" }));
  assert(!says("Lint config tweaks"));
});

Deno.test("one of the user's sessions with a fix PR since the break owns it: a quiet line, not Needs you", async () => {
  const { state, watch, advance } = watcher();
  state.sessions = [session("worker"), session("fixer", { title: "Fix lint" })];
  state.runs = red();
  state.prs = [
    pr(12, "Fix lint after the rename", { author: { login: "me" } }),
  ];
  state.linked = { fixer: ["https://github.com/acme/app/pull/12"] };
  await watch.tick();
  const card = state.status.cards[0];
  assertEquals(card.state, "owned");
  assertEquals(card.owner, {
    session: { id: "fixer", title: "Fix lint" },
    pr: { number: 12, url: "https://github.com/acme/app/pull/12" },
  });
  assertEquals(redWaiting(state.status), []);
  assertStringIncludes(
    redCardText(card),
    "acme/app main is red · Fix lint is on it (PR #12)",
  );

  // A new commit on it keeps it; 30 quiet minutes, main still red, do not.
  advance(25 * 60 * 1000);
  state.prs = [{ ...state.prs[0], headRefOid: "head-12b" }];
  await watch.tick();
  assertEquals(state.status.cards[0].state, "owned");
  advance(25 * 60 * 1000);
  await watch.tick();
  assertEquals(state.status.cards[0].state, "owned");
  advance(10 * 60 * 1000);
  await watch.tick();
  assertEquals(state.status.cards[0].state, "red");
  assertEquals(redWaiting(state.status).length, 1);
  assertStringIncludes(redCardText(state.status.cards[0]), "no one on it yet");
  // And it does not come back while the PR stays where it went quiet.
  await watch.tick();
  assertEquals(state.status.cards[0].state, "red");
});

Deno.test("redMainsOf: the owner and the fixer of a break are on its red main; others are not", async () => {
  const { state, watch } = watcher();
  state.sessions = [session("worker"), session("fixer", { title: "Fix lint" })];
  state.runs = red();
  state.prs = [pr(12, "Fix lint after the rename")];
  state.linked = { fixer: ["https://github.com/acme/app/pull/12"] };
  await watch.tick();
  assertEquals(watch.redMainsOf("fixer"), ["acme/app"]);
  assertEquals(watch.redMainsOf("worker"), []);
  state.prs = [];
  state.linked = {};
  await watch.tick();
  assertEquals(watch.redMainsOf("fixer"), []);
  await watch.fix("acme/app", "local", "helm-fixer");
  const fixer = state.started[0].id;
  assertEquals(watch.redMainsOf(fixer), ["acme/app"]);
});

Deno.test("the session whose PR merged the break owns it, any PR of its since, or none yet for 30 minutes", async () => {
  const { state, watch, advance } = watcher();
  state.sessions = [
    session("worker"),
    session("merger", { title: "Weaver bridge hiding" }),
  ];
  // Red since 14:45; the clock reads 15:00.
  state.runs = [
    run("lint", "abc1234def", "2026-12-16T14:45:00Z", "failure"),
    run("lint", "0000000", "2026-12-16T13:00:00Z", "success"),
  ];
  state.breaking = "https://github.com/acme/app/pull/9\n";
  state.linked = { merger: ["https://github.com/acme/app/pull/9"] };
  await watch.tick();
  assertEquals(state.status.cards[0].state, "owned");
  assertEquals(state.status.cards[0].owner, {
    session: { id: "merger", title: "Weaver bridge hiding" },
  });
  assertStringIncludes(
    redCardText(state.status.cards[0]),
    "Weaver bridge hiding is on it",
  );

  // Its next PR, whatever it says, is the fix.
  state.prs = [pr(10, "Follow-up", { createdAt: "2026-12-16T14:55:00Z" })];
  state.linked = {
    merger: [
      "https://github.com/acme/app/pull/10",
      "https://github.com/acme/app/pull/9",
    ],
  };
  await watch.tick();
  assertEquals(state.status.cards[0].owner?.pr?.number, 10);

  // The PR closed unmerged: back to the session with none, which goes
  // quiet 30 minutes after the break.
  state.prs = [];
  advance(10 * 60 * 1000);
  await watch.tick();
  assertEquals(state.status.cards[0].owner?.pr, undefined);
  advance(10 * 60 * 1000);
  await watch.tick();
  assertEquals(state.status.cards[0].state, "red");
});

Deno.test("someone else's fix PR since the break is a quiet line; Fix anyway still starts a fixer", async () => {
  const { state, watch } = watcher();
  state.runs = red();
  state.prs = [
    // Before the break: not about it.
    pr(3, "Fix red main", { createdAt: "2026-12-16T13:00:00Z" }),
    pr(4, "Add a parser"),
    pr(5, "Revert the rename", {
      author: { login: "hixie" },
      body: "Reverts abc1234.",
    }),
  ];
  await watch.tick();
  const card = state.status.cards[0];
  assertEquals(card.state, "owned");
  assertEquals(card.owner, {
    login: "hixie",
    pr: { number: 5, url: "https://github.com/acme/app/pull/5" },
  });
  assertStringIncludes(redCardText(card), "hixie is on it (PR #5)");
  assertEquals(redWaiting(state.status), []);
  await watch.fix("acme/app", "local", "fixer-1");
  assertEquals(state.status.cards[0].state, "fixing");
});

Deno.test("no one on it, or gh saying nothing at first, offers the card as before", async () => {
  const { state, watch } = watcher();
  state.runs = red();
  state.prs = [pr(4, "Add a parser")];
  await watch.tick();
  assertEquals(state.status.cards[0].state, "red");
  assertStringIncludes(
    redCardText(state.status.cards[0], new Date("2026-12-16T15:00:00Z")),
    "acme/app main is red · lint · since abc1234, ",
  );
});

/** A watcher whose `claimCheck` answers with `answer`, recording each call. */
function claimWatcher() {
  const calls: { command: string[]; cwd: string }[] = [];
  const reply = { code: 0 as number | null, stdout: "", timedOut: false };
  const w = watcher({
    config: {
      enabled: true,
      pollMinutes: 5,
      off: [],
      claimCheck: {
        command: ["check", "{repo}", "--sha={sha}", "{workflows}", "{since}"],
      },
    },
    claimCheck: (command, cwd) => {
      calls.push({ command, cwd });
      return Promise.resolve({ ...reply });
    },
  });
  return { ...w, calls, reply };
}

Deno.test("a claim on the tracker says who is on it before Fix it; re-asked every 10 minutes", async () => {
  const { state, watch, calls, reply, advance } = claimWatcher();
  state.runs = red();
  reply.stdout = "claimed alice https://tracker.example/top/7\n";
  await watch.tick();
  assertEquals(calls.length, 1);
  assertEquals(calls[0].command, [
    "check",
    "acme/app",
    "--sha=abc1234def",
    "lint",
    "2026-12-16T14:02:00Z",
  ]);
  assertEquals(calls[0].cwd, "/r/app");
  const card = state.status.cards[0];
  assertEquals(card.state, "owned");
  assertEquals(card.owner, {
    login: "alice",
    claim: "https://tracker.example/top/7",
  });
  assertStringIncludes(redCardText(card), "alice is on it (claimed)");
  assertEquals(redWaiting(state.status), []);
  // Not asked again within 10 minutes.
  advance(5 * 60_000);
  await watch.tick();
  assertEquals(calls.length, 1);
  assertEquals(state.status.cards[0].state, "owned");
  // Then asked again: released, the card asks the user.
  reply.code = 1;
  reply.stdout = "";
  advance(6 * 60_000);
  await watch.tick();
  assertEquals(calls.length, 2);
  assertEquals(state.status.cards[0].state, "red");
  assertEquals(redWaiting(state.status).length, 1);
  // Fix anyway works on a claimed one too.
  reply.code = 0;
  reply.stdout = "claimed alice https://tracker.example/top/7";
  advance(11 * 60_000);
  await watch.tick();
  assertEquals(state.status.cards[0].state, "owned");
  await watch.fix("acme/app", "local", "fixer-1");
  assertEquals(state.status.cards[0].state, "fixing");
});

Deno.test("a claim check that fails, or says nothing readable, leaves the card as it was", async () => {
  const { state, watch, reply } = claimWatcher();
  state.runs = red();
  reply.code = 2;
  await watch.tick();
  assertEquals(state.status.cards[0].state, "red");
  const { state: s2, watch: w2, reply: r2 } = claimWatcher();
  s2.runs = red();
  r2.stdout = "yes it is claimed";
  await w2.tick();
  assertEquals(s2.status.cards[0].state, "red");
  const { state: s3, watch: w3, reply: r3 } = claimWatcher();
  s3.runs = red();
  r3.code = null;
  r3.timedOut = true;
  await w3.tick();
  assertEquals(s3.status.cards[0].state, "red");
});

Deno.test("readClaim: who may be several words", () => {
  assertEquals(
    readClaim({
      code: 0,
      stdout: "searching…\nclaimed Bob Smith (agent) https://t.example/7\n",
      timedOut: false,
    }),
    { who: "Bob Smith (agent)", url: "https://t.example/7" },
  );
  assertEquals(readClaim({ code: 1, stdout: "", timedOut: false }), null);
});

Deno.test("a fix PR outranks a tracker claim", async () => {
  const { state, watch, reply } = claimWatcher();
  state.runs = red();
  reply.stdout = "claimed alice https://tracker.example/top/7";
  state.prs = [pr(5, "Fix lint", { author: { login: "hixie" } })];
  await watch.tick();
  assertEquals(state.status.cards[0].owner?.login, "hixie");
  assertEquals(state.status.cards[0].owner?.pr?.number, 5);
});

Deno.test("redCi.claimCheck in the config", () => {
  assertEquals(
    redCiConfig({ claimCheck: { command: ["x", "{repo}"], cwd: "/w" } })
      .claimCheck,
    { command: ["x", "{repo}"], cwd: "/w" },
  );
  for (
    const bad of [{ command: [] }, { command: "x" }, { command: ["x"], y: 1 }]
  ) {
    let thrown = "";
    try {
      redCiConfig({ claimCheck: bad });
    } catch (error) {
      thrown = String(error);
    }
    assertStringIncludes(thrown, "redCi.claimCheck");
  }
});
