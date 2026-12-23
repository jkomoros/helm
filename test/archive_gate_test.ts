// The user's rule: a session asks to be archived only once its pull requests
// are merged and green on CI on the base branch.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { Runner } from "../src/host/pulls.ts";
import {
  archiveGate,
  MergeChecks,
  NO_CHECKS_GRACE_MS,
} from "../src/host/archive-gate.ts";
import type { SessionDetails } from "../src/host/types.ts";
import { rig } from "./bus-rig.ts";

const NOW = Date.parse("2026-01-01T00:00:00Z");
const RECENT = "2025-12-31T23:00:00Z";
const SHA = "abc1234def5678";

interface Pull {
  state: "OPEN" | "MERGED" | "CLOSED";
  number?: number;
  updatedAt?: string;
  checks?: "SUCCESS" | "none";
}

/** git and gh, faked: the session is on `feature`, with these pulls. */
function fakeGh() {
  const state = {
    pulls: [] as Pull[],
    /** The merge commit's check runs, as the REST API gives them; null: gh fails. */
    mergeRuns: [] as Record<string, unknown>[] | null,
    /** main's workflow runs, newest first, as `gh run list` gives them. */
    mainRuns: [] as Record<string, unknown>[],
    /** Commits of main that do not contain the merge commit. */
    behind: new Set<string>(),
    ghBroken: false,
  };
  const ok = (stdout: string) =>
    Promise.resolve({ ok: true, stdout, stderr: "" });
  const run: Runner = (program, args) => {
    const line = args.join(" ");
    if (program === "git") {
      if (line === "rev-parse --abbrev-ref HEAD") return ok("feature\n");
      if (line === "rev-parse --abbrev-ref origin/HEAD") {
        return ok("origin/main\n");
      }
      return Promise.resolve({ ok: false, stdout: "", stderr: "unexpected" });
    }
    if (state.ghBroken) {
      return Promise.resolve({
        ok: false,
        stdout: "",
        stderr: "error connecting to api.github.com",
      });
    }
    if (line.startsWith("pr list")) {
      return ok(JSON.stringify(state.pulls.map((pull) => ({
        number: pull.number ?? 7,
        title: "the fix",
        url: `https://github.com/acme/app/pull/${pull.number ?? 7}`,
        state: pull.state,
        isDraft: false,
        headRefName: "feature",
        updatedAt: pull.updatedAt ?? RECENT,
        statusCheckRollup: pull.checks === "none"
          ? []
          : [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }],
        mergeCommit: pull.state === "MERGED" ? { oid: SHA } : null,
      }))));
    }
    if (line.startsWith(`api repos/acme/app/commits/${SHA}/check-runs`)) {
      return state.mergeRuns === null
        ? Promise.resolve({ ok: false, stdout: "", stderr: "HTTP 502" })
        : ok(JSON.stringify({ check_runs: state.mergeRuns }));
    }
    if (line.startsWith("repo view acme/app")) return ok("main\n");
    if (line.startsWith("run list -R acme/app --branch main")) {
      return ok(JSON.stringify(state.mainRuns));
    }
    const compare = new RegExp(
      `^api repos/acme/app/compare/${SHA}\\.\\.\\.(\\w+)`,
    )
      .exec(line);
    if (compare) {
      return ok(state.behind.has(compare[1]) ? "behind\n" : "ahead\n");
    }
    return Promise.resolve({ ok: false, stdout: "", stderr: "unexpected" });
  };
  return { state, run };
}

const green = [{ name: "test", status: "completed", conclusion: "success" }];
const red = [{ name: "test", status: "completed", conclusion: "failure" }];
const going = [{ name: "test", status: "in_progress", conclusion: null }];

async function setUp() {
  const gh = fakeGh();
  const r = await rig({ run: gh.run });
  const id = await r.start();
  const ask = () =>
    r.driver.tool(id, "request_archive", { reason: "the fix landed" });
  const request = () =>
    r.host.listSessions().find((s) => s.id === id)!.archiveRequest;
  return { r, id, gh, ask, request };
}

Deno.test("an open pull request: refused, with what to do instead", async () => {
  const { r, gh, ask, request } = await setUp();
  gh.state.pulls = [{ state: "OPEN" }];
  const outcome = await ask();
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "the user's rule");
  assertStringIncludes(outcome.text, "acme/app#7 is open");
  assertStringIncludes(outcome.text, '"kind": "pr"');
  assertStringIncludes(outcome.text, '"state": "merged"');
  assertStringIncludes(outcome.text, '"kind": "ci-green"');
  assertEquals(request(), null);
  await r.host.stop();
});

Deno.test("merged, but CI on its merge commit pending or red: refused", async () => {
  const { r, gh, ask, request } = await setUp();
  gh.state.pulls = [{ state: "MERGED" }];
  gh.state.mergeRuns = going;
  let outcome = await ask();
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "is pending");
  // Its workflows not yet started, where the pull request had checks.
  r.clock.now += 60_000;
  gh.state.mergeRuns = [];
  outcome = await ask();
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "is pending");
  r.clock.now += 60_000;
  // Pending offers nothing.
  assertEquals(request(), null);
  gh.state.mergeRuns = red;
  outcome = await ask();
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "is failing");
  // Red is the user's to judge: offered anyway, marked refused.
  assertStringIncludes(request()?.refused ?? "", "is failing");
  await r.host.stop();
});

/** One workflow run on main. */
function mainRun(
  id: number,
  sha: string,
  conclusion: string,
  status = "completed",
) {
  return {
    databaseId: id,
    workflowName: "test",
    headSha: sha,
    status,
    conclusion: status === "completed" ? conclusion : "",
    createdAt: `2025-12-31T23:${String(id).padStart(2, "0")}:00Z`,
    url: `https://github.com/acme/app/actions/runs/${id}`,
  };
}

Deno.test("a red merge commit that main has since gone green past: accepted", async () => {
  const { r, gh, ask, request } = await setUp();
  gh.state.pulls = [{ state: "MERGED" }];
  gh.state.mergeRuns = red;
  // Red on the merge commit, and nothing after it yet: refused.
  gh.state.mainRuns = [mainRun(10, SHA, "failure")];
  let outcome = await ask();
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "is failing");
  // A later commit's run under way: still refused.
  r.clock.now += 60_000;
  gh.state.mainRuns = [
    mainRun(20, "fff0000", "", "in_progress"),
    mainRun(10, SHA, "failure"),
  ];
  outcome = await ask();
  assertEquals(outcome.isError, true);
  // It passed: main went green past the stale red.
  r.clock.now += 60_000;
  gh.state.mainRuns = [
    mainRun(20, "fff0000", "success"),
    mainRun(10, SHA, "failure"),
  ];
  outcome = await ask();
  assertEquals(outcome.isError, false, outcome.text);
  assertEquals(request()?.reason, "the fix landed");
  await r.host.stop();
});

Deno.test("a merge commit whose run was cancelled as superseded: accepted once a later commit holding it passes", async () => {
  const { r, gh, ask, request } = await setUp();
  gh.state.pulls = [{ state: "MERGED" }];
  // Cancelled before any job started: no check runs on it at all.
  gh.state.mergeRuns = [];
  gh.state.mainRuns = [
    mainRun(20, "fff0000", "", "in_progress"),
    mainRun(10, SHA, "cancelled"),
  ];
  let outcome = await ask();
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "is pending");
  // A later commit passed, but it does not hold the merge commit: refused.
  r.clock.now += 60_000;
  gh.state.mainRuns = [
    mainRun(20, "fff0000", "success"),
    mainRun(10, SHA, "cancelled"),
  ];
  gh.state.behind.add("fff0000");
  outcome = await ask();
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "is pending");
  // It does hold it: the change was checked there.
  r.clock.now += 60_000;
  gh.state.behind.clear();
  outcome = await ask();
  assertEquals(outcome.isError, false, outcome.text);
  assertEquals(request()?.reason, "the fix landed");
  await r.host.stop();
});

Deno.test("a merge commit whose run is cancelled but another of its runs failed: still refused", async () => {
  const { r, gh, ask } = await setUp();
  gh.state.pulls = [{ state: "MERGED" }];
  gh.state.mergeRuns = [];
  gh.state.mainRuns = [
    mainRun(30, "fff0000", "success"),
    { ...mainRun(11, SHA, "failure"), workflowName: "lint" },
    mainRun(10, SHA, "cancelled"),
  ];
  const outcome = await ask();
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "is pending");
  await r.host.stop();
});

Deno.test("a red merge commit with main still red after it: refused", async () => {
  const { r, gh, ask, request } = await setUp();
  gh.state.pulls = [{ state: "MERGED" }];
  gh.state.mergeRuns = red;
  gh.state.mainRuns = [
    mainRun(20, "fff0000", "failure"),
    mainRun(10, SHA, "failure"),
  ];
  let outcome = await ask();
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "is failing");
  // A failure main's workflow runs do not show is not judged past either.
  r.clock.now += 60_000;
  gh.state.mainRuns = [mainRun(20, "fff0000", "success")];
  outcome = await ask();
  assertEquals(outcome.isError, true);
  // Refused, so the user is offered it anyway: never as an ordinary request.
  assertStringIncludes(request()?.refused ?? "", "is failing");
  await r.host.stop();
});

Deno.test("refused for red CI on main: the user is offered it anyway, and an ordinary request once main is green", async () => {
  const { r, id, gh, ask, request } = await setUp();
  gh.state.pulls = [{ state: "MERGED" }];
  gh.state.mergeRuns = red;
  gh.state.mainRuns = [mainRun(10, SHA, "failure")];
  const outcome = await ask();
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "offers the user to archive");
  assertEquals(request()?.to, "user");
  assertEquals(request()?.reason, "the fix landed");
  assertStringIncludes(request()?.refused ?? "", "is failing");
  // Still red when helm looks again: it stands, refused.
  r.clock.now += 60_000;
  await r.host.sessionDetails(id, true);
  assertStringIncludes(request()?.refused ?? "", "is failing");
  // main went green past it: an ordinary request.
  r.clock.now += 60_000;
  gh.state.mainRuns = [
    mainRun(20, "fff0000", "success"),
    mainRun(10, SHA, "failure"),
  ];
  await r.host.sessionDetails(id, true);
  assertEquals(request()?.reason, "the fix landed");
  assertEquals(request()?.refused, undefined);
  await r.host.stop();
});

Deno.test("refused for an open pull request: nothing is offered", async () => {
  const { r, gh, ask, request } = await setUp();
  gh.state.pulls = [{ state: "OPEN" }];
  const outcome = await ask();
  assertEquals(outcome.isError, true);
  assert(!outcome.text.includes("offers the user"));
  assertEquals(request(), null);
  await r.host.stop();
});

Deno.test("merged and green on main: accepted", async () => {
  const { r, gh, ask, request } = await setUp();
  gh.state.pulls = [{ state: "MERGED" }];
  gh.state.mergeRuns = green;
  const outcome = await ask();
  assertEquals(outcome.isError, false, outcome.text);
  assertEquals(request()?.reason, "the fix landed");
  await r.host.stop();
});

Deno.test("closed without merging: accepted", async () => {
  const { r, gh, ask, request } = await setUp();
  gh.state.pulls = [{ state: "CLOSED" }];
  const outcome = await ask();
  assertEquals(outcome.isError, false, outcome.text);
  assert(request());
  await r.host.stop();
});

Deno.test("gh cannot say: accepted, with a note", async () => {
  const { r, gh, ask, request } = await setUp();
  gh.state.ghBroken = true;
  let outcome = await ask();
  assertEquals(outcome.isError, false, outcome.text);
  assertStringIncludes(outcome.text, "could not check your pull requests");
  assert(request());
  // Nor does a merge commit whose CI cannot be read block.
  gh.state.ghBroken = false;
  gh.state.pulls = [{ state: "MERGED" }];
  gh.state.mergeRuns = null;
  outcome = await ask();
  assertEquals(outcome.isError, false, outcome.text);
  assertStringIncludes(outcome.text, "could not be read");
  await r.host.stop();
});

Deno.test("a standing request is held while a new pull request is open, and offered again once it lands green", async () => {
  const { r, id, gh, ask, request } = await setUp();
  const outcome = await ask();
  assertEquals(outcome.isError, false, outcome.text);
  gh.state.pulls = [{ state: "OPEN", number: 9 }];
  await r.host.sessionDetails(id, true);
  assertEquals(request(), null);
  const said = r.host.eventsAfter(id, 0)
    .filter((e) => e.kind === "helm.archive.request")
    .map((e) => e.text ?? "");
  assertStringIncludes(said.at(-1)!, "#9 is open");
  // gh unreadable changes nothing.
  gh.state.ghBroken = true;
  await r.host.sessionDetails(id, true);
  assertEquals(request(), null);
  gh.state.ghBroken = false;
  gh.state.pulls = [{ state: "MERGED", number: 9 }];
  gh.state.mergeRuns = green;
  await r.host.sessionDetails(id, true);
  assertEquals(request()?.reason, "the fix landed");
  await r.host.stop();
});

Deno.test("a parent may not archive a child whose pull request is open", async () => {
  const gh = fakeGh();
  const r = await rig({ run: gh.run });
  const parent = await r.start();
  const child = await r.spawn(parent);
  r.finish(child, "done");
  gh.state.pulls = [{ state: "OPEN" }];
  const outcome = await r.driver.tool(parent, "archive_child", {
    sessionId: child,
  });
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "acme/app#7 is open");
  assertEquals(
    r.host.listSessions().find((s) => s.id === child)!.archived,
    false,
  );
  await r.host.stop();
});

Deno.test("a merged pull request long settled is not looked at", async () => {
  const gh = fakeGh();
  const checks = new MergeChecks(gh.run, () => NOW);
  const details: SessionDetails = {
    sessionId: "s",
    branch: "feature",
    pulls: [{
      number: 3,
      title: "old",
      url: "https://github.com/acme/app/pull/3",
      repo: "acme/app",
      branch: "feature",
      state: "merged",
      review: null,
      conflicting: false,
      checks: "passing",
      passed: 1,
      failed: 0,
      pending: 0,
      updatedAt: "2025-12-01T00:00:00Z",
      mergeCommit: SHA,
    }],
    pullsError: null,
    checkedAt: new Date(NOW).toISOString(),
  };
  gh.state.mergeRuns = red;
  const gate = await archiveGate(details, checks, "/x", NOW);
  assertEquals(gate, { unfinished: [], unknown: null });
});

Deno.test("main's newest commit: no checks yet is pending, until the grace is past; red is red", async () => {
  let clock = NOW;
  let runs: Record<string, unknown>[] = [];
  const run: Runner = (_program, args) => {
    const line = args.join(" ");
    const ok = (stdout: string) =>
      Promise.resolve({ ok: true, stdout, stderr: "" });
    if (line.startsWith("repo view acme/app")) return ok("main\n");
    if (line.startsWith("api repos/acme/app/commits/main ")) {
      return ok(`${SHA} ${new Date(NOW).toISOString()}\n`);
    }
    if (line.startsWith(`api repos/acme/app/commits/${SHA}/check-runs`)) {
      return ok(JSON.stringify({ check_runs: runs }));
    }
    return Promise.resolve({ ok: false, stdout: "", stderr: "unexpected" });
  };
  const checks = new MergeChecks(run, () => clock);
  assertEquals(await checks.head("acme/app", "/r"), {
    sha: SHA,
    state: "pending",
  });
  clock += NO_CHECKS_GRACE_MS + 60_000;
  assertEquals((await checks.head("acme/app", "/r"))?.state, "green");
  runs = [{ name: "test", status: "completed", conclusion: "failure" }];
  clock += 60_000;
  assertEquals((await checks.head("acme/app", "/r"))?.state, "red");
});
