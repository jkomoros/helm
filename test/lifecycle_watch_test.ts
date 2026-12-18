import { assert, assertEquals } from "@std/assert";
import {
  changesBetween,
  ciFailedNote,
  INTERVALS,
  LIFECYCLE_CHANGED_KIND,
  LifecycleWatch,
  phaseOf,
  QUIET_STOP_MS,
  seenOf,
  SOON_MS,
  type WatchConfig,
  type WatchEntry,
  type WatchStore,
} from "../src/host/lifecycle-watch.ts";
import { LifecycleChecker } from "../src/host/lifecycle.ts";
import type { Runner } from "../src/host/pulls.ts";
import { Store } from "../src/host/store.ts";
import { attentionOf } from "../src/host/attention.ts";
import { waitingCount, waitsOnYou } from "../src/client/attention.ts";
import { lifecycleChime } from "../src/client/sounds.ts";
import { watchConfig } from "../src/config.ts";
import type { LifecycleStage, StageState } from "../src/host/types.ts";
import { rig } from "./bus-rig.ts";

const MINUTE = 60_000;

const stage = (
  name: string,
  state: StageState,
  detail: string | null = null,
): LifecycleStage => ({ name, state, detail });

/** An open pull request, its CI in the state given. */
const open = (ci: StageState, detail: string | null = null) => [
  stage("PR", "pending", "#34 open"),
  stage("CI", ci, detail),
  stage("landed", "pending"),
  stage("deployed", "pending"),
];

/** Merged, and deployed or not. */
const landed = (deployed: StageState, detail: string | null = null) => [
  stage("PR", "done", "#34 merged"),
  stage("CI", "done", "3 passed"),
  stage("landed", "done"),
  stage("deployed", deployed, detail),
];

function memoryStore(): WatchStore & { rows: Map<string, WatchEntry> } {
  const rows = new Map<string, WatchEntry>();
  return {
    rows,
    load: () => [...rows.values()].map((each) => structuredClone(each)),
    save: (entry) => rows.set(entry.sessionId, structuredClone(entry)),
    drop: (id) => rows.delete(id),
  };
}

function watch(
  store = memoryStore(),
  config: WatchConfig = { max: 20, tellAgent: true },
  now = 0,
) {
  return new LifecycleWatch(store, () => config, now);
}

const look = (
  sessionId: string,
  stages: LifecycleStage[],
  cwd = `/w/${sessionId}`,
) => ({
  sessionId,
  cwd,
  repo: "/repo",
  stages,
  commit: stages.some((each) => each.name === "landed" && each.state === "done")
    ? "abc1234"
    : null,
});

Deno.test("only a change in flight is watched", () => {
  assertEquals(phaseOf([]), null);
  assertEquals(phaseOf([stage("landed", "pending", "uncommitted")]), null);
  assertEquals(phaseOf(open("pending")), "ci");
  assertEquals(phaseOf(open("failed")), "review");
  assertEquals(phaseOf(landed("pending")), "after");
  assertEquals(phaseOf(landed("done")), null);
  assertEquals(phaseOf([stage("PR", "failed", "#34 closed")]), null);
  // Landed with nothing configured after: done.
  assertEquals(phaseOf([stage("PR", "done"), stage("landed", "done")]), null);
  const w = watch();
  assertEquals(w.observe(look("none", []), 0), []);
  assertEquals(w.observe(look("done", landed("done")), 0), []);
  assertEquals(w.size, 0);
});

Deno.test("the watch backs off while nothing changes, and stops", () => {
  const store = memoryStore();
  const w = watch(store);
  let now = 0;
  assertEquals(w.observe(look("s", open("pending")), now), []);
  assertEquals(w.entry("s")!.nextAt, 3 * MINUTE);
  assertEquals(w.due(now), []);
  now = 3 * MINUTE;
  assertEquals(w.due(now), ["s"]);
  // CI still running: 6 minutes, and no longer.
  w.observe(look("s", open("pending")), now);
  assertEquals(w.entry("s")!.nextAt - now, 6 * MINUTE);
  w.observe(look("s", open("pending")), now);
  assertEquals(w.entry("s")!.nextAt - now, INTERVALS.ci[1]);
  // Landed, waiting on deployed: 15, then 30, and no longer.
  w.observe(look("s", landed("pending")), now);
  assertEquals(w.entry("s")!.nextAt - now, 15 * MINUTE);
  w.observe(look("s", landed("pending")), now);
  assertEquals(w.entry("s")!.nextAt - now, 30 * MINUTE);
  w.observe(look("s", landed("pending")), now);
  assertEquals(w.entry("s")!.nextAt - now, 30 * MINUTE);
  // A turn ending brings the next look near.
  w.poke("s", now);
  assertEquals(w.entry("s")!.nextAt, now + SOON_MS);
  // Nothing new for a day: let go.
  now += QUIET_STOP_MS;
  assertEquals(w.observe(look("s", landed("pending")), now), []);
  assert(!w.watching("s"));
  assertEquals(store.rows.size, 0);
  // The last stage done: told, and let go.
  w.observe(look("t", landed("pending")), now);
  const told = w.observe(look("t", landed("done", "v2 installed")), now + 1);
  assertEquals(told.map((each) => each.text), [
    "Change deployed: v2 installed",
  ]);
  assert(!w.watching("t"));
  // Closed without merging: let go, nothing told.
  w.observe(look("u", open("pending")), now);
  assertEquals(
    w.observe(look("u", [stage("PR", "failed", "#34 closed")]), now + 1),
    [],
  );
  assert(!w.watching("u"));
});

Deno.test("a look that learned nothing backs off and times out", () => {
  const w = watch();
  w.observe(look("s", open("pending")), 0);
  w.skip("s", MINUTE);
  assert(w.entry("s")!.nextAt > MINUTE);
  w.skip("s", QUIET_STOP_MS);
  assert(!w.watching("s"));
});

Deno.test("transitions: CI settling and the furthest stage moving, once each", () => {
  const before = seenOf(open("pending"), null);
  const failed = changesBetween(
    before,
    open("failed", "2 failing: lint, e2e · 3/5"),
    null,
  );
  assertEquals(failed.length, 1);
  assertEquals(failed[0].text, "CI failing on #34: lint, e2e");
  assertEquals(
    [failed[0].stage, failed[0].from, failed[0].to, failed[0].pull],
    ["CI", "pending", "failed", 34],
  );
  assert(failed[0].failed);
  assertEquals(
    changesBetween(seenOf(open("failed"), null), open("done"), null)
      .map((each) => each.text),
    ["CI passing on #34"],
  );
  // Seen again: nothing.
  assertEquals(changesBetween(before, open("pending"), null), []);
  // Merged and deployed between two looks: only the furthest is told.
  const jumped = changesBetween(before, landed("done", "v1.4.2"), "abc");
  assertEquals(jumped.map((each) => each.text), [
    "CI passing on #34",
    "Change deployed: v1.4.2",
  ]);
  assertEquals(jumped[1].commit, "abc");
  assertEquals(
    changesBetween(before, landed("pending"), "abc").map((each) => each.text),
    ["CI passing on #34", "Change landed: #34"],
  );
  assertEquals(
    ciFailedNote(failed[0]),
    "[helm: CI failed on your PR #34: lint, e2e. Nothing else has happened; " +
      "look into it on your next turn.]",
  );
});

Deno.test("a stage after landing that fails is told once, and taken back when it stops", () => {
  const before = seenOf(landed("pending"), "abc");
  const broke = changesBetween(before, landed("failed", "exited 2"), "abc");
  assertEquals(broke.map((each) => [each.text, each.to, each.failed]), [
    ["deployed failed: exited 2", "failed", true],
  ]);
  // Still failing: told once.
  assertEquals(
    changesBetween(seenOf(landed("failed"), "abc"), landed("failed"), "abc"),
    [],
  );
  // Pending again: a record that takes the notice down, no notice of its own.
  const back = changesBetween(
    seenOf(landed("failed"), "abc"),
    landed("pending"),
    "abc",
  );
  assertEquals(back.map((each) => [each.text, each.to, each.cleared]), [
    ["deployed no longer failing", "pending", true],
  ]);
  // Done: the furthest stage moving is the news, and it replaces the failure.
  assertEquals(
    changesBetween(seenOf(landed("failed"), "abc"), landed("done", "v2"), "abc")
      .map((each) => each.text),
    ["Change deployed: v2"],
  );
  // A notice taken back is none.
  const session = {
    status: "idle" as const,
    archived: false,
    role: null,
    parentId: null,
  };
  const state = {
    seenSeq: 0,
    doneSeq: 0,
    lastWords: null,
    lastPromptSeq: 0,
    lifecycle: {
      seq: 5,
      text: "deployed no longer failing",
      stage: "deployed",
      failed: false,
      cleared: true,
    },
  };
  assertEquals(attentionOf(session, state).lifecycle, undefined);
});

Deno.test("the first look after a restart tells nothing it was told before", () => {
  const store = memoryStore();
  const first = watch(store);
  first.observe(look("s", open("pending")), 0);
  assertEquals(
    first.observe(look("s", open("failed")), MINUTE).length,
    1,
  );
  // Restarted: the same state again is no news.
  const again = watch(store, undefined, 10 * MINUTE);
  assertEquals(again.due(10 * MINUTE + SOON_MS), ["s"]);
  assertEquals(again.observe(look("s", open("failed")), 11 * MINUTE), []);
  // What changed while it was down is told, once.
  const third = watch(store, undefined, 20 * MINUTE);
  assertEquals(
    third.observe(look("s", landed("pending")), 21 * MINUTE)
      .map((each) => each.text),
    ["CI passing on #34", "Change landed: #34"],
  );
  assertEquals(third.observe(look("s", landed("pending")), 22 * MINUTE), []);
});

Deno.test("the watch is capped, and one directory is one change", () => {
  const w = watch(memoryStore(), { max: 2, tellAgent: true });
  w.observe(look("a", open("pending")), 0);
  w.observe(look("b", open("pending")), 0);
  w.observe(look("c", open("pending")), 0);
  assertEquals([w.size, w.watching("c"), w.full], [2, false, true]);
  // Unwatched, it is told nothing, even as it changes.
  assertEquals(w.observe(look("c", open("failed")), 1), []);
  const roomy = watch(memoryStore(), { max: 5, tellAgent: true });
  roomy.observe(look("parent", open("pending"), "/w/same"), 0);
  roomy.observe(look("child", open("pending"), "/w/same"), 0);
  assertEquals(roomy.size, 1);
  // Off.
  const off = watch(memoryStore(), { max: 0, tellAgent: true });
  off.observe(look("a", open("pending")), 0);
  assertEquals(off.size, 0);
});

Deno.test("lifecycleWatch config: defaults, bounds, unknown keys refused", () => {
  assertEquals(watchConfig(undefined), { max: 20, tellAgent: true });
  assertEquals(watchConfig({ max: 5, tellAgent: false }), {
    max: 5,
    tellAgent: false,
  });
  for (
    const bad of [{ max: -1 }, { max: 1.5 }, { tellAgent: "no" }, { x: 1 }]
  ) {
    let threw = false;
    try {
      watchConfig(bad);
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(bad));
  }
});

Deno.test("a failure waits until done, good news until seen; chimes by kind", () => {
  const session = {
    status: "idle" as const,
    archived: false,
    role: null,
    parentId: null,
  };
  const state = {
    seenSeq: 4,
    doneSeq: 0,
    lastWords: null,
    lastPromptSeq: 0,
    lifecycle: { seq: 5, text: "CI failing on #34", stage: "CI", failed: true },
  };
  const notice = attentionOf(session, state).lifecycle;
  assertEquals(notice, {
    seq: 5,
    text: "CI failing on #34",
    stage: "CI",
    failed: true,
  });
  // Working, it still shows.
  assert(attentionOf({ ...session, status: "working" }, state).lifecycle);
  // Seen, a failure still waits on its card's Done; good news is told.
  assert(attentionOf(session, { ...state, seenSeq: 5 }).lifecycle);
  assertEquals(
    attentionOf(session, {
      ...state,
      seenSeq: 5,
      lifecycle: { ...state.lifecycle, failed: false },
    }).lifecycle,
    undefined,
  );
  assertEquals(
    attentionOf(session, { ...state, doneSeq: 5 }).lifecycle,
    undefined,
  );
  assertEquals(
    attentionOf({ ...session, archived: true }, state).lifecycle,
    undefined,
  );
  const base = { archived: false, asks: false, busVets: 0, overage: null };
  assert(waitsOnYou({ ...base, lifecycle: notice }, 0));
  assert(!waitsOnYou({ ...base, lifecycle: notice, parked: true }, 0));
  // Good news is no item of Needs you: the overview has no card for it.
  assert(!waitsOnYou({ ...base, lifecycle: { ...notice!, failed: false } }, 0));
  // A failure counts in the tab's title; good news does not.
  assertEquals(
    waitingCount([
      { ...base, id: "a", lifecycle: { failed: true } },
      { ...base, id: "b", lifecycle: { failed: false } },
    ], () => 0),
    1,
  );
  const deployed = { seq: 6, stage: "deployed", failed: false };
  assertEquals(lifecycleChime(true, undefined, notice), "error");
  assertEquals(lifecycleChime(true, notice, deployed), "done");
  assertEquals(
    lifecycleChime(true, undefined, { seq: 7, stage: "CI", failed: false }),
    null,
  );
  // Handed over at connect, or seen before: no chime.
  assertEquals(lifecycleChime(false, undefined, deployed), null);
  assertEquals(lifecycleChime(true, deployed, deployed), null);
});

/** git and gh for a worktree of /code/app on branch `feature`, as told. */
function fakeRepo(state: {
  pr: "OPEN" | "MERGED";
  checks: { name: string; status: string; conclusion: string }[];
  gone?: boolean;
}): Runner & { gh: number } {
  const run = ((program: "gh" | "git", args: string[], cwd: string) => {
    const ok = (stdout: string) =>
      Promise.resolve({ ok: true, stdout, stderr: "" });
    const line = args.join(" ");
    if (program === "gh") {
      run.gh++;
      const pull = {
        number: 34,
        title: "Work",
        url: "https://github.com/o/app/pull/34",
        state: state.pr,
        isDraft: false,
        statusCheckRollup: state.checks,
        headRefName: "feature",
        mergeCommit: state.pr === "MERGED" ? { oid: "aaaa1111" } : null,
      };
      return ok(JSON.stringify(args[1] === "view" ? pull : [pull]));
    }
    // The primary checkout, on its default branch.
    if (cwd === "/code/app" && line === "rev-parse --abbrev-ref HEAD") {
      return ok("main\n");
    }
    // The worktree, removed.
    if (state.gone && cwd !== "/code/app") {
      return Promise.resolve({ ok: false, stdout: "", stderr: "gone" });
    }
    if (line === "rev-parse --show-toplevel --abbrev-ref HEAD") {
      return ok(`/code/app/wt\nfeature\n`);
    }
    if (line === "rev-parse --abbrev-ref HEAD") return ok("feature\n");
    if (line === "rev-parse --abbrev-ref origin/HEAD") {
      return ok("origin/main\n");
    }
    if (line.startsWith("worktree list")) return ok(`worktree /code/app\n`);
    if (line.startsWith("rev-parse --path-format")) {
      return ok(`/code/app/.git\n/code/app/.git/worktrees/wt\n`);
    }
    if (line === "status --porcelain") return ok("");
    if (line === "rev-parse HEAD") return ok("main0000\n");
    if (line.startsWith("rev-list --count")) return ok("1\n");
    return Promise.resolve({ ok: false, stdout: "", stderr: "unexpected" });
  }) as unknown as Runner & { gh: number };
  run.gh = 0;
  return run;
}

const running = [{ name: "lint", status: "IN_PROGRESS", conclusion: "" }];
const failing = [{ name: "lint", status: "COMPLETED", conclusion: "FAILURE" }];
const passing = [{ name: "lint", status: "COMPLETED", conclusion: "SUCCESS" }];

async function watchedRig(
  repo: ReturnType<typeof fakeRepo>,
  deployed: { code: number },
  options: { store?: Store; tellAgent?: boolean; max?: number } = {},
) {
  let clock = { now: 0 };
  const checker = new LifecycleChecker(
    () =>
      Promise.resolve({
        code: deployed.code,
        stdout: "v2 installed\n",
        timedOut: false,
      }),
    () => clock.now,
    () => ({}),
  );
  const r = await rig({
    run: repo,
    checker,
    lifecycle: {
      "/code/app": { stages: [{ name: "deployed", command: ["check"] }] },
    },
    lifecycleWatch: {
      max: options.max ?? 20,
      tellAgent: options.tellAgent ?? true,
    },
    ...(options.store ? { store: options.store } : {}),
  });
  clock = r.clock;
  return r;
}

const notices = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.eventsAfter(id, 0).filter((event) =>
    event.kind === LIFECYCLE_CHANGED_KIND
  );

Deno.test("a watched change's transitions are logged once each, and not again after a restart", async () => {
  const state = { pr: "OPEN" as "OPEN" | "MERGED", checks: running };
  const repo = fakeRepo(state);
  const deployed = { code: 1 };
  const store = new Store(":memory:");
  const r = await watchedRig(repo, deployed, { store });
  const id = await r.start();
  r.finish(id, "Opened https://github.com/o/app/pull/34");
  // The page asks for landing: the change is enrolled, and nothing told.
  await r.host.familyLanding(id, true);
  assertEquals(notices(r, id), []);
  const step = async (minutes: number) => {
    r.clock.now += minutes * MINUTE;
    await r.host.lookAtWatched();
  };
  // Not due yet: GitHub is not asked.
  const asked = repo.gh;
  await step(1);
  assertEquals(repo.gh, asked);
  state.checks = failing;
  // Looked at twice with CI running (the turn's end, the page): 6 minutes.
  await step(5);
  assertEquals(notices(r, id).map((event) => event.text), [
    "CI failing on #34: lint",
  ]);
  assertEquals(notices(r, id)[0].native, {
    stage: "CI",
    from: "pending",
    to: "failed",
    detail: "1 failing: lint",
    commit: null,
    pull: 34,
  });
  const listed = r.host.listSessions().find((each) => each.id === id)!;
  assertEquals(listed.lifecycle?.text, "CI failing on #34: lint");
  assert(listed.lifecycle?.failed);
  // Seen again: nothing new.
  await step(60);
  assertEquals(notices(r, id).length, 1);
  state.checks = passing;
  state.pr = "MERGED";
  await step(60);
  assertEquals(notices(r, id).map((event) => event.text), [
    "CI failing on #34: lint",
    "CI passing on #34",
    "Change landed: #34",
  ]);
  await r.host.stop();

  // Restarted on the same store: the first look tells nothing old.
  const again = await watchedRig(repo, deployed, { store });
  again.clock.now = r.clock.now + 10 * MINUTE;
  await again.host.lookAtWatched();
  assertEquals(notices(again, id).length, 3);
  // The worktree goes, as it should once landed; deployed is still found.
  (state as { gone?: boolean }).gone = true;
  deployed.code = 0;
  again.clock.now += 31 * MINUTE;
  await again.host.lookAtWatched();
  assertEquals(
    notices(again, id).at(-1)?.text,
    "Change deployed: v2 installed",
  );
  assertEquals(notices(again, id).length, 4);
  // Its last stage done: no longer watched, nothing more asked.
  const after = repo.gh;
  again.clock.now += 60 * MINUTE;
  await again.host.lookAtWatched();
  assertEquals(repo.gh, after);
  assertEquals(store.lifecycleWatches(), []);
  await again.host.stop();
});

Deno.test("Done clears a failure's notice; opening clears good news", async () => {
  const state = { pr: "OPEN" as const, checks: running };
  const r = await watchedRig(fakeRepo(state), { code: 1 });
  const id = await r.start();
  r.finish(id, "Opened https://github.com/o/app/pull/34");
  await r.host.familyLanding(id, true);
  state.checks = failing;
  r.clock.now += 6 * MINUTE;
  await r.host.lookAtWatched();
  const of = () => r.host.listSessions().find((each) => each.id === id)!;
  assert(of().lifecycle);
  await r.execute({ kind: "set-read", sessionId: id, state: "read" });
  assert(of().lifecycle?.failed);
  await r.execute({ kind: "set-read", sessionId: id, state: "done" });
  assertEquals(of().lifecycle, undefined);
  state.checks = passing;
  r.clock.now += 30 * MINUTE;
  await r.host.lookAtWatched();
  assertEquals(of().lifecycle?.text, "CI passing on #34");
  await r.execute({ kind: "set-read", sessionId: id, state: "read" });
  assertEquals(of().lifecycle, undefined);
  await r.host.stop();
});

Deno.test("an idle agent is told its CI failed, on helm's channel; a working one is not", async () => {
  for (const working of [false, true]) {
    const state = { pr: "OPEN" as const, checks: running };
    const r = await watchedRig(fakeRepo(state), { code: 1 });
    const id = await r.start();
    r.finish(id, "Opened https://github.com/o/app/pull/34");
    await r.host.familyLanding(id, true);
    if (working) {
      await r.execute({ kind: "prompt", sessionId: id, text: "go on" });
    }
    const before = r.driver.calls.length;
    state.checks = failing;
    r.clock.now += 6 * MINUTE;
    await r.host.lookAtWatched();
    await new Promise((done) => setTimeout(done, 0));
    const told = r.driver.calls.slice(before).filter((call) =>
      call.method === "prompt"
    );
    if (working) assertEquals(told, []);
    else {
      assertEquals(told.length, 1);
      const input = (told[0] as { input: { text: string; quiet?: boolean } })
        .input;
      assertEquals(input.quiet, true);
      assertEquals(
        input.text,
        "[helm: CI failed on your PR #34: lint. Nothing else has happened; " +
          "look into it on your next turn.]",
      );
    }
    // No turn was started for it.
    assertEquals(
      r.host.listSessions().find((each) => each.id === id)!.status,
      working ? "working" : "idle",
    );
    await r.host.stop();
  }
  // Turned off: not told.
  const state = { pr: "OPEN" as const, checks: running };
  const r = await watchedRig(fakeRepo(state), { code: 1 }, {
    tellAgent: false,
  });
  const id = await r.start();
  r.finish(id, "Opened https://github.com/o/app/pull/34");
  await r.host.familyLanding(id, true);
  const before = r.driver.calls.length;
  state.checks = failing;
  r.clock.now += 6 * MINUTE;
  await r.host.lookAtWatched();
  await new Promise((done) => setTimeout(done, 0));
  assertEquals(r.driver.calls.slice(before), []);
  assertEquals(notices(r, id).length, 1);
  await r.host.stop();
});

Deno.test("a turn that ends linking a pull request enrolls it; the cap holds", async () => {
  const state = { pr: "OPEN" as const, checks: running };
  const repo = fakeRepo(state);
  const r = await watchedRig(repo, { code: 1 }, { max: 1 });
  const id = await r.start();
  r.finish(id, "Opened https://github.com/o/app/pull/34");
  // Looked at once, with no page asking.
  await new Promise((done) => setTimeout(done, 10));
  assertEquals(r.store.lifecycleWatches().map((each) => each.sessionId), [
    id,
  ]);
  // A second, elsewhere, finds the watch full, and GitHub is not asked.
  const asked = repo.gh;
  const other = await r.start("another");
  r.finish(other, "Opened https://github.com/o/app/pull/35");
  await new Promise((done) => setTimeout(done, 10));
  assertEquals(repo.gh, asked);
  assertEquals(r.store.lifecycleWatches().length, 1);
  // A session with no pull request is never looked at.
  const plain = await r.start("plain");
  r.finish(plain, "Nothing to see");
  await new Promise((done) => setTimeout(done, 10));
  assertEquals(repo.gh, asked);
  await r.host.stop();
});

Deno.test("review: older answers, flapping checks and a new pull request", () => {
  const w = watch();
  w.observe(look("s", open("pending")), 0);
  // A look begun at 5 told failing; one begun at 2 that ends later is old.
  assertEquals(w.observe(look("s", open("failed")), 6, 5).length, 1);
  assertEquals(w.observe(look("s", open("pending")), 7, 2), []);
  assertEquals(w.entry("s")!.seen.ci, "failed");
  // Seen failing again: not told twice.
  assertEquals(w.observe(look("s", open("failed")), 8, 8), []);
  // A new pull request whose CI fails too is news.
  const next = [
    stage("PR", "pending", "#35 open"),
    stage("CI", "failed", "1 failing: lint"),
    stage("landed", "pending"),
  ];
  assertEquals(
    w.observe(look("s", next), 9, 9).map((each) => each.text),
    ["CI failing on #35: lint"],
  );
  // A check flapping after landing does not hold off the day's stop.
  const f = watch();
  f.observe(look("f", landed("pending")), 0);
  f.observe(look("f", landed("failed")), MINUTE);
  f.observe(look("f", landed("pending")), 2 * MINUTE);
  assertEquals(f.entry("f")!.changedAt, 0);
  f.observe(look("f", landed("failed")), QUIET_STOP_MS);
  assert(!f.watching("f"));
});

Deno.test("review: turned off, what was kept is cleared", () => {
  const store = memoryStore();
  watch(store).observe(look("s", open("pending")), 0);
  assertEquals(store.rows.size, 1);
  watch(store, { max: 0, tellAgent: true });
  assertEquals(store.rows.size, 0);
});

Deno.test("review: a detached branch, then a removed worktree, still land and deploy", async () => {
  const state = {
    pr: "OPEN" as "OPEN" | "MERGED",
    checks: passing,
    gone: false,
  };
  const repo = fakeRepo(state);
  const deployed = { code: 1 };
  const r = await watchedRig(repo, deployed);
  const id = await r.start();
  r.finish(id, "Opened https://github.com/o/app/pull/34");
  await r.host.familyLanding(id, true);
  // Merged, and the worktree removed in the same turn.
  state.pr = "MERGED";
  state.gone = true;
  r.clock.now += 20 * MINUTE;
  await r.host.lookAtWatched();
  assertEquals(notices(r, id).map((event) => event.text), [
    "Change landed: #34",
  ]);
  deployed.code = 0;
  r.clock.now += 31 * MINUTE;
  await r.host.lookAtWatched();
  assertEquals(
    notices(r, id).at(-1)?.text,
    "Change deployed: v2 installed",
  );
  await r.host.stop();
});

Deno.test("review: a page's look that could not ask GitHub drops nothing", async () => {
  const state = { pr: "OPEN" as const, checks: running };
  const base = fakeRepo(state);
  let down = false;
  const repo =
    ((program: "gh" | "git", args: string[], cwd: string) =>
      down && program === "gh"
        ? Promise.resolve({ ok: false, stdout: "", stderr: "rate limited" })
        : base(program, args, cwd)) as typeof base;
  repo.gh = 0;
  const r = await watchedRig(repo, { code: 1 });
  const id = await r.start();
  r.finish(id, "Opened https://github.com/o/app/pull/34");
  await r.host.familyLanding(id, true);
  down = true;
  r.clock.now += MINUTE;
  await r.host.familyLanding(id, true);
  assertEquals(r.store.lifecycleWatches().length, 1);
  await r.host.stop();
});
