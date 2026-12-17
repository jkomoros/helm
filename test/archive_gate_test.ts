// The user's rule: a session asks to be archived only once its pull requests
// are merged and green on CI on the base branch.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { Runner } from "../src/host/pulls.ts";
import { archiveGate, MergeChecks } from "../src/host/archive-gate.ts";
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
  gh.state.mergeRuns = red;
  outcome = await ask();
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "is failing");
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
