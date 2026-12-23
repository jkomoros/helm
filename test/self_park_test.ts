import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Store } from "../src/host/store.ts";
import type { InputOrigin, WaitEndEvent } from "../src/host/types.ts";
import { waitingCount, waitLine, waitsOnYou } from "../src/client/attention.ts";
import type { Runner } from "../src/host/pulls.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

/** What the session's agent was given after the start, in order. */
const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

const ends = (r: Rig, id: string) =>
  r.host.eventsAfter(id, 0).filter((e) => e.kind === "helm.wait-end")
    .map((e) => e.native as WaitEndEvent);

Deno.test("park_until a time: quiet while it waits, woken when it comes", async () => {
  const r = await rig();
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "2h" }],
    summary: "the nightly build",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "Parked until: the nightly build.");
  assertStringIncludes(call.text, "by helm's clock");
  assertStringIncludes(call.text, "you are not woken");
  // Its last words ask, but a session waiting on its own asks nothing.
  r.finish(id, "Parked until the build. Shall I go on then?");
  await settle();
  const waiting = record(r, id);
  assertEquals(waiting.asks, false);
  assertEquals(waiting.wait?.summary, "the nightly build");
  assertEquals(waiting.wait?.user, false);
  assertEquals(waiting.wait?.next, "2026-01-01T02:00:00.000Z");
  assertEquals(waitsOnYou(waiting, 0), false);
  assertEquals(waitingCount([waiting], () => 0), 0);

  // Not before its time.
  r.clock.now += 3600_000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 0);
  r.clock.now += 3600_000;
  await r.host.waitWatch.tick();
  await settle();
  const woke = given(r, id);
  assertEquals(woke.length, 1);
  assertStringIncludes(woke[0].text, "Woken: it is ");
  assertStringIncludes(woke[0].text, "You parked for: the nightly build");
  assertEquals(woke[0].origin, { kind: "system", reason: "wake" });
  assertEquals(ends(r, id).map((e) => e.why), ["fired"]);
  assertEquals(record(r, id).wait, undefined);
  assertEquals(record(r, id).status, "working");
  // Once.
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 1);
  await r.host.stop();
});

Deno.test("the user's message ends the wait, and the agent is told so", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "1d" }],
    summary: "PR #812 merged",
  });
  r.finish(id, "Waiting.");
  await settle();
  await r.execute({ kind: "prompt", sessionId: id, text: "go on anyway" });
  const [prompt] = given(r, id);
  assertStringIncludes(prompt.text, "go on anyway");
  assertStringIncludes(
    prompt.text,
    "(This ends your wait for: PR #812 merged. Call park_until again if " +
      "still blocked.)",
  );
  assertEquals(ends(r, id).map((e) => [e.why, e.issuedBy]), [
    ["user", "alice"],
  ]);
  // The transcript shows what the user typed as theirs.
  const typed = r.host.eventsAfter(id, 0).findLast((e) =>
    e.kind === "helm.prompt"
  )!;
  assertEquals((typed.native as { typed?: string }).typed, "go on anyway");
  // The time passing now wakes nothing.
  r.clock.now += 2 * 86_400_000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 1);
  await r.host.stop();
});

Deno.test("a bus message does not end the wait", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await r.driver.tool(parent, "park_until", {
    conditions: [{ kind: "time", at: "1d" }],
    summary: "tomorrow",
  });
  r.finish(parent, "Parked.");
  await settle();
  await r.driver.tool(child, "send_message", { to: "parent", text: "fyi" });
  await settle();
  assertEquals(ends(r, parent), []);
  assert(record(r, parent).wait);
  await r.host.stop();
});

Deno.test("a bus message to a parked session reminds it of its standing wait", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await r.driver.tool(parent, "park_until", {
    conditions: [
      { kind: "user", action: "Sign in to the registry" },
      { kind: "time", at: "1d" },
    ],
    summary: "signed in",
  });
  r.finish(parent, "Parked.");
  await settle();
  await r.driver.tool(child, "send_message", { to: "parent", text: "fyi" });
  await settle();
  const text = given(r, parent).at(-1)!.text;
  assertStringIncludes(text, "fyi");
  assertStringIncludes(text, "You are still parked");
  assertStringIncludes(text, "- the user: Sign in to the registry");
  assertStringIncludes(text, "conditions [] to stop waiting");
  // helm's own lines, each with the delivery's mark.
  const mark = text.match(/^\[helm bus [0-9a-f]+\]/)![0];
  assert(
    text.split("\n").filter((line) => line.includes("still parked"))
      .every((line) => line.startsWith(mark)),
  );
  // Dropped, it is not said again.
  await r.driver.tool(parent, "park_until", { conditions: [], summary: "" });
  r.finish(parent, "Done waiting.");
  await settle();
  await r.driver.tool(child, "send_message", { to: "parent", text: "again" });
  await settle();
  const later = given(r, parent).at(-1)!.text;
  assertStringIncludes(later, "again");
  assert(!later.includes("still parked"));
  await r.host.stop();
});

Deno.test("waiting on another session's turn wakes when it ends", async () => {
  const r = await rig();
  const first = await r.start();
  const second = await r.start("another");
  r.finish(second, "Done before the park, which does not count.");
  await settle();
  const call = await r.driver.tool(first, "park_until", {
    conditions: [{ kind: "session", sessionId: second, on: "turn-ends" }],
    summary: "the other one",
  });
  assertEquals(call.isError, false, call.text);
  r.finish(first, "Parked.");
  await settle();
  await r.host.waitWatch.tick();
  assertEquals(given(r, first).length, 0);
  await r.execute({ kind: "prompt", sessionId: second, text: "more" });
  r.finish(second, "All green now.");
  await settle();
  const [wake] = given(r, first);
  assertStringIncludes(wake.text, "ended a turn, saying: “All green now.”");
  await r.host.stop();
});

Deno.test("a wake that fires mid-turn waits for the turn to end", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "1m" }],
    summary: "soon",
  });
  // A bus message or the like keeps it working past the time.
  r.clock.now += 120_000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(ends(r, id).map((e) => e.why), ["fired"]);
  assertEquals(given(r, id).length, 0);
  assertEquals(record(r, id).wait?.owed, "it wakes when its turn ends");
  r.finish(id, "Parked.");
  await settle();
  assertEquals(given(r, id).length, 1);
  assertEquals(record(r, id).wait, undefined);
  await r.host.stop();
});

Deno.test("a throttled family's wake is held until the throttle is lifted", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "1m" }],
    summary: "soon",
  });
  r.finish(id, "Parked.");
  await settle();
  await r.execute({ kind: "answer-burn", sessionId: id, throttle: true });
  r.clock.now += 120_000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 0);
  await r.execute({ kind: "refill-bus-budget", sessionId: id });
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 1);
  await r.host.stop();
});

Deno.test("a second park replaces the first; [] stops waiting", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "1d" }],
    summary: "one",
  });
  const second = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "2d" }],
    summary: "two",
  });
  assertStringIncludes(second.text, "Replaced your wait.");
  const cleared = await r.driver.tool(id, "park_until", { conditions: [] });
  assertStringIncludes(cleared.text, "Stopped waiting for: two.");
  assertEquals(ends(r, id).map((e) => e.why), ["replaced", "cleared"]);
  const refused = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "weather", at: "1d" }],
    summary: "x",
  });
  assertEquals(refused.isError, true);
  assertStringIncludes(refused.text, 'does not check kind "weather"');
  const far = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "1d" }],
    summary: "x",
    deadline: "30d",
  });
  assertEquals(far.isError, true);
  await r.host.stop();
});

Deno.test("the deadline asks the user, and does not wake the agent", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "10d" }],
    summary: "the release",
    deadline: "3d",
  });
  r.finish(id, "Parked.");
  await settle();
  r.clock.now += 3 * 86_400_000 + 1000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 0);
  const asked = record(r, id);
  assertEquals(asked.asks, true);
  assertEquals(asked.awaits, {
    kind: "deadline",
    summary: "the release",
    days: 3,
  });
  assertEquals(waitsOnYou(asked, 0), true);
  // Stop waiting is done.
  await r.execute({ kind: "wait", sessionId: id, action: "stop" });
  assertEquals(record(r, id).asks, false);
  await r.host.stop();
});

Deno.test("Wake now on a deadline wakes it, saying so", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "10d" }],
    summary: "the release",
    deadline: "1d",
  });
  r.finish(id, "Parked.");
  await settle();
  r.clock.now += 86_400_000 + 1000;
  await r.host.waitWatch.tick();
  const receipt = await r.execute({
    kind: "wait",
    sessionId: id,
    action: "wake",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  await settle();
  const [wake] = given(r, id);
  assertStringIncludes(wake.text, "reached its deadline");
  assertEquals(record(r, id).asks, false);
  await r.host.stop();
});

Deno.test("waiting_on_user is a wait on the user: in Needs you, not quiet", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "waiting_on_user", { action: "Sign in to npm" });
  r.finish(id, "Blocked on npm.");
  await settle();
  const after = record(r, id);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, { kind: "action", action: "Sign in to npm" });
  assertEquals(after.wait?.user, true);
  // Mark as done ends the wait on the user.
  await r.execute({ kind: "set-read", sessionId: id, state: "done" });
  assertEquals(record(r, id).wait, undefined);
  assertEquals(ends(r, id).map((e) => e.why), ["cleared"]);
  await r.host.stop();
});

Deno.test("archiving ends its wait, and fires waits on it", async () => {
  const r = await rig();
  const first = await r.start();
  const second = await r.start("another");
  await r.driver.tool(first, "park_until", {
    conditions: [{ kind: "session", sessionId: second, on: "archived" }],
    summary: "the other archived",
  });
  r.finish(first, "Parked.");
  await r.driver.tool(second, "park_until", {
    conditions: [{ kind: "time", at: "1d" }],
    summary: "x",
  });
  r.finish(second, "Parked too.");
  await settle();
  await r.execute({ kind: "archive", sessionId: second, archived: true });
  await settle();
  assertEquals(ends(r, second).map((e) => e.why), ["archived"]);
  assertStringIncludes(given(r, first)[0].text, "is archived");
  await r.host.stop();
});

Deno.test("an open wait is re-armed at start, and what fell due fires", async () => {
  const store = new Store(":memory:");
  const first = await rig({ store });
  const id = await first.start();
  await first.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "1h" }],
    summary: "later",
  });
  first.finish(id, "Parked.");
  await settle();
  await first.host.stop();
  const second = await rig({ store });
  assertEquals(second.host.waitWatch.openOf(id)?.summary, "later");
  second.clock.now += 2 * 3600_000;
  await second.host.waitWatch.tick();
  await settle();
  assertStringIncludes(given(second, id)[0].text, "You parked for: later");
  await second.host.stop();
});

Deno.test("a wake that cannot be given is said, under Needs you", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "1m" }],
    summary: "soon",
  });
  r.finish(id, "Parked.");
  await settle();
  r.driver.failNext = "the provider is down";
  r.clock.now += 120_000;
  await r.host.waitWatch.tick();
  await settle();
  const after = record(r, id);
  assertEquals(after.status, "error");
  assertEquals(after.asks, true);
  assertEquals(after.awaits?.kind, "action");
  assertStringIncludes(
    (after.awaits as { action: string }).action,
    "helm could not wake it",
  );
  await r.host.stop();
});

/** gh and git as a repository acme/app with PR #7 in `state` would answer. */
function github(
  prState: { value: string },
  landed: { value: boolean },
  rollup: { value: unknown[] } = { value: [] },
) {
  const calls: string[] = [];
  const run: Runner = (program, args) => {
    calls.push(`${program} ${args.join(" ")}`);
    const ok = (stdout: string) =>
      Promise.resolve({ ok: true, stdout, stderr: "" });
    if (program === "git" && args[0] === "remote") {
      return ok("git@github.com:acme/app.git\n");
    }
    if (program === "git" && args[0] === "rev-parse") {
      return ok("origin/main\n");
    }
    if (program === "git" && args[0] === "fetch") return ok("");
    if (program === "git" && args[0] === "merge-base") {
      return Promise.resolve({ ok: landed.value, stdout: "", stderr: "" });
    }
    if (program === "gh" && args[0] === "pr") {
      return ok(
        JSON.stringify({
          state: prState.value,
          title: "Fix it",
          statusCheckRollup: rollup.value,
        }),
      );
    }
    return Promise.resolve({ ok: false, stdout: "", stderr: "no" });
  };
  return { run, calls };
}

Deno.test("pr and landed are looked at once per watch tick, deduplicated, and wake", async () => {
  const pr = { value: "OPEN" };
  const landed = { value: false };
  const gh = github(pr, landed);
  const r = await rig({ run: gh.run });
  const first = await r.start();
  const second = await r.start("another");
  for (const id of [first, second]) {
    const call = await r.driver.tool(id, "park_until", {
      conditions: [{ kind: "pr", number: 7 }, { kind: "landed", ref: "abc" }],
      summary: "#7 merged",
    });
    assertEquals(call.isError, false, call.text);
    assertStringIncludes(call.text, "gh pr view, every 10 minutes");
    r.finish(id, "Parked.");
  }
  await settle();
  assert(record(r, first).wait?.next);
  const looks = () =>
    gh.calls.filter((c) => c.startsWith("gh pr view 7")).length;
  const before = looks();
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  // One look serves both waits.
  assertEquals(looks(), before + 1);
  assertEquals(given(r, first).length, 0);
  pr.value = "MERGED";
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  for (const id of [first, second]) {
    assertStringIncludes(given(r, id)[0].text, 'acme/app#7 "Fix it" is merged');
  }
  await r.host.stop();
});

Deno.test("pr checks-done wakes when every check on the head has finished, green or red", async () => {
  const rollup = {
    value: [] as unknown[],
  };
  const gh = github({ value: "OPEN" }, { value: false }, rollup);
  const r = await rig({ run: gh.run });
  const id = await r.start();
  // No checks yet (just pushed): not done, so it parks.
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "pr", number: 7, state: "checks-done" }],
    summary: "#7 checks",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "checks of acme/app#7 have finished");
  r.finish(id, "Parked.");
  await settle();
  rollup.value = [
    { name: "test", status: "IN_PROGRESS", conclusion: "" },
    { context: "lint", state: "SUCCESS" },
  ];
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 0);
  rollup.value = [
    { name: "test", status: "COMPLETED", conclusion: "FAILURE" },
    { context: "lint", state: "SUCCESS" },
  ];
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  assertStringIncludes(given(r, id)[0].text, "checks finished, 1 failed: test");
  await r.host.stop();
});

Deno.test("a pr state helm does not know is refused, naming checks-done", async () => {
  const r = await rig({ run: github({ value: "OPEN" }, { value: false }).run });
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "pr", number: 7, state: "green" }],
    summary: "#7",
  });
  assertEquals(call.isError, true);
  assertStringIncludes(call.text, "checks-done");
  await r.host.stop();
});

Deno.test("a condition already true is not parked on", async () => {
  const gh = github({ value: "MERGED" }, { value: false });
  const r = await rig({ run: gh.run });
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "pr", number: 7 }],
    summary: "#7 merged",
  });
  assertStringIncludes(call.text, "Not parked");
  assertEquals(r.host.waitWatch.openOf(id), null);
  await r.host.stop();
});

Deno.test("a command runs only through park_until_command, which asks", async () => {
  let code = 1;
  const ran: string[][] = [];
  const r = await rig({
    run: github({ value: "OPEN" }, { value: false }).run,
    waitCheck: (command) => {
      ran.push(command);
      return Promise.resolve({ code, stdout: "ready\n", timedOut: false });
    },
  });
  const id = await r.start();
  const refused = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "command", cmd: "test -f done" }],
    summary: "done file",
  });
  assertEquals(refused.isError, true);
  assertStringIncludes(refused.text, "park_until_command");
  const asking = r.driver.tools.get(id)!.find((tool) =>
    tool.name === "park_until_command"
  )!;
  assertEquals(asking.asksPermission, true);
  const call = await r.driver.tool(id, "park_until_command", {
    conditions: [{ kind: "command", cmd: "test -f done" }],
    summary: "done file",
  });
  assertEquals(call.isError, false, call.text);
  assertEquals(ran.at(-1), ["/bin/sh", "-c", "test -f done"]);
  r.finish(id, "Parked.");
  await settle();
  code = 0;
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  assertStringIncludes(given(r, id)[0].text, "`test -f done` exited 0: ready");
  await r.host.stop();
});

Deno.test("a waiting row with work going on below says so, not its next check", () => {
  const wait = { summary: "PR #812 merged", next: null };
  assertEquals(waitLine(wait), "waiting: PR #812 merged · watching");
  assertEquals(
    waitLine(wait, Date.now(), 2),
    "waiting: PR #812 merged · 2 working below",
  );
  assertEquals(
    waitLine({ ...wait, owed: "x" }, Date.now(), 2),
    "waiting: PR #812 merged · woke, held",
  );
});

Deno.test("a user step gated after another condition stays out of Needs you until that one is met", async () => {
  const r = await rig();
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [
      { kind: "time", at: "2h" },
      {
        kind: "user",
        action: "Install the new build and try pairing",
        after: true,
      },
    ],
    summary: "the app's release, then the user tries it",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "then you: Install the new build");
  assertStringIncludes(call.text, "cue to ask");
  r.finish(id, "Parked until the release.");
  await settle();
  const waiting = record(r, id);
  assertEquals(waiting.asks, false);
  assertEquals(waiting.awaits, undefined);
  assertEquals(waiting.wait?.user, false);
  assertEquals(
    waiting.wait?.conditions.map((each) => each.text)[1],
    "then you: Install the new build and try pairing",
  );
  assertEquals(waitsOnYou(waiting, 0), false);
  assertEquals(waitingCount([waiting], () => 0), 0);
  assertEquals(
    r.host.eventsAfter(id, 0).some((e) => e.kind === "helm.waiting-on-user"),
    false,
  );

  // The gate opens: the agent is woken, to ask the user then.
  r.clock.now += 2 * 3600_000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 1);
  assertStringIncludes(given(r, id)[0].text, "Woken: it is ");
  assertEquals(ends(r, id).map((e) => e.why), ["fired"]);
  await r.host.stop();
});

Deno.test("a gated user step alone is refused, and a plain one that reads gated is nudged", async () => {
  const r = await rig();
  const id = await r.start();
  const alone = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "user", action: "try it", after: true }],
    summary: "the user tries it",
  });
  assertEquals(alone.isError, true);
  assertStringIncludes(alone.text, "after: true comes after another");

  const plain = await r.driver.tool(id, "park_until", {
    conditions: [
      { kind: "time", at: "2h" },
      { kind: "user", action: "Once the build is out, try pairing" },
    ],
    summary: "the build, then the user",
  });
  assertEquals(plain.isError, false, plain.text);
  assertStringIncludes(plain.text, "park again with after: true");
  r.finish(id, "Parked.");
  await settle();
  // A plain user step is the user's now: Needs you lists it.
  assertEquals(record(r, id).wait?.user, true);
  assertEquals(record(r, id).asks, true);
  await r.host.stop();
});
