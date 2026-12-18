import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { InputOrigin } from "../src/host/types.ts";
import type { Runner } from "../src/host/pulls.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

interface Remote {
  /** The branch's tip; null once it is deleted. */
  tip: string | null;
  /** Merged pull requests from the branch. */
  merged: {
    number: number;
    title: string;
    mergedAt: string;
    headRefOid: string;
  }[];
  /** Commits on main, so a tip among them is an ancestor. */
  onMain: Set<string>;
}

/** gh and git as acme/app, whose branch feature/big is `remote`, answer. */
function github(remote: Remote) {
  const calls: string[] = [];
  const run: Runner = (program, args) => {
    calls.push(`${program} ${args.join(" ")}`);
    const ok = (stdout: string) =>
      Promise.resolve({ ok: true, stdout, stderr: "" });
    const fail = (stderr: string) =>
      Promise.resolve({ ok: false, stdout: "", stderr });
    if (program === "git" && args[0] === "remote") {
      return ok("git@github.com:acme/app.git\n");
    }
    if (program === "gh" && args[0] === "api") {
      const path = args[1];
      if (path === "repos/acme/app") return ok("main\n");
      if (path === "repos/acme/app/branches/feature/big") {
        return remote.tip
          ? ok(`${remote.tip}\n`)
          : fail("gh: Branch not found (HTTP 404)");
      }
      const compare = /^repos\/acme\/app\/compare\/main\.\.\.(\w+)/.exec(path);
      if (compare) {
        return ok(remote.onMain.has(compare[1]) ? "behind\n" : "diverged\n");
      }
      return fail("gh: Not Found (HTTP 404)");
    }
    if (program === "gh" && args[0] === "pr" && args[1] === "list") {
      return ok(JSON.stringify(remote.merged));
    }
    return fail("no");
  };
  return { run, calls };
}

async function parked(remote: Remote) {
  const gh = github(remote);
  const r = await rig({ run: gh.run });
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "branch-landed", branch: "origin/feature/big" }],
    summary: "feature/big landed",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "Parked until: feature/big landed.");
  r.finish(id, "Parked.");
  await settle();
  return { r, id, gh };
}

async function tick(r: Rig) {
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
}

const open = (): Remote => ({
  tip: "aaa111",
  merged: [],
  onMain: new Set(["m1"]),
});

Deno.test("branch-landed: a branch still open, and moving, is not met", async () => {
  const remote = open();
  const { r, id, gh } = await parked(remote);
  await tick(r);
  remote.tip = "bbb222";
  await tick(r);
  assertEquals(given(r, id).length, 0);
  assert(r.host.waitWatch.openOf(id));
  // The tip is read anew each look; at most three gh calls a look.
  assert(gh.calls.some((c) => c.includes("compare/main...bbb222")));
  await r.host.stop();
});

Deno.test("branch-landed: a squash-merged pull request from it wakes", async () => {
  const remote = open();
  const { r, id } = await parked(remote);
  remote.merged = [{
    number: 9,
    title: "The big feature",
    mergedAt: new Date(r.clock.now + 60_000).toISOString(),
    headRefOid: "ccc333",
  }];
  await tick(r);
  const [woke] = given(r, id);
  assertStringIncludes(woke.text, 'acme/app#9 "The big feature" from');
  assertStringIncludes(woke.text, "is merged");
  await r.host.stop();
});

Deno.test("branch-landed: a pull request merged before parking counts only if the branch has not moved", async () => {
  const remote = open();
  remote.merged = [{
    number: 3,
    title: "An early part",
    mergedAt: "2025-12-01T00:00:00Z",
    headRefOid: "old000",
  }];
  const { r, id } = await parked(remote);
  await tick(r);
  assertEquals(given(r, id).length, 0);
  await r.host.stop();
});

Deno.test("branch-landed: its tip merged into main wakes", async () => {
  const remote = open();
  const { r, id } = await parked(remote);
  remote.tip = "ddd444";
  remote.onMain.add("ddd444");
  await tick(r);
  const [woke] = given(r, id);
  assertStringIncludes(woke.text, "tip ddd444 is on acme/app main");
  await r.host.stop();
});

Deno.test("branch-landed: deleted after its last tip was merged still wakes", async () => {
  const remote = open();
  const { r, id } = await parked(remote);
  remote.tip = "eee555";
  await tick(r);
  assertEquals(given(r, id).length, 0);
  remote.onMain.add("eee555");
  remote.tip = null;
  await tick(r);
  const [woke] = given(r, id);
  assertStringIncludes(woke.text, "tip eee555 is on acme/app main");
  await r.host.stop();
});

Deno.test("branch-landed: deleted without landing is a problem, not a wake", async () => {
  const remote = open();
  const { r, id } = await parked(remote);
  remote.tip = null;
  await tick(r);
  assertEquals(given(r, id).length, 0);
  const row = r.host.listSessions().find((s) => s.id === id)!;
  assertStringIncludes(row.wait?.problem ?? "", "deleted");
  await r.host.stop();
});

Deno.test("branch-landed: a branch that is not there is refused", async () => {
  const remote = open();
  remote.tip = null;
  const r = await rig({ run: github(remote).run });
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "branch-landed", branch: "feature/big" }],
    summary: "x",
  });
  assertEquals(call.isError, true);
  assertStringIncludes(call.text, "has no branch feature/big");
  await r.host.stop();
});

Deno.test("conditions given as JSON text are read as the list", async () => {
  const r = await rig();
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: JSON.stringify([{ kind: "time", at: "2h" }]),
    summary: "later",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "Parked until: later.");
  await r.host.stop();
});
