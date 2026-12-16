import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Store } from "../src/host/store.ts";
import { MAX_ASSUMPTION, MAX_OPEN } from "../src/host/assumptions.ts";
import { rig, settle } from "./bus-rig.ts";

const of = (r: Awaited<ReturnType<typeof rig>>, id: string, kind: string) =>
  r.host.eventsAfter(id, 0).filter((event) => event.kind === kind);

const states = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.sessionOverview(id)!.assumptions.map((a) => `${a.id}:${a.state}`);

/** The quiet notes helm gave a session's agent on its own channel. */
const notes = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id && call.input.quiet &&
      call.input.origin?.kind === "system" &&
      call.input.origin.reason === "assumption-locked"
      ? [call.input]
      : []
  );

Deno.test("an agent notes an assumption, and replaces it", async () => {
  const r = await rig();
  const id = await r.start();
  const first = await r.driver.tool(id, "note_assumption", {
    text: "  Keep the old\nAPI for one release. ",
  });
  assertEquals(first.isError, false, first.text);
  assertStringIncludes(first.text, "a1");
  const [event] = of(r, id, "helm.assumption");
  assertEquals(event.native, {
    id: "a1",
    text: "Keep the old API for one release.",
    origin: { kind: "agent" },
  });
  const second = await r.driver.tool(id, "note_assumption", {
    text: "Drop the old API now.",
    replaces: "a1",
  });
  assertEquals(second.isError, false, second.text);
  assertEquals(states(r, id), ["a1:superseded", "a2:open"]);
  const [a1, a2] = r.host.sessionOverview(id)!.assumptions;
  assertEquals(a1.supersededBy, "a2");
  assertEquals(a2.replaces, "a1");
  // Not one it never noted, nor one already replaced.
  for (const replaces of ["a9", "a1"]) {
    const bad = await r.driver.tool(id, "note_assumption", {
      text: "Something else.",
      replaces,
    });
    assertEquals(bad.isError, true);
  }
  await r.host.stop();
});

Deno.test("an agent cannot replace what the user locked", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "note_assumption", { text: "Use SQLite." });
  const locked = await r.execute({
    kind: "settle-assumption",
    sessionId: id,
    assumption: "a1",
    verdict: "lock",
  });
  assertEquals(locked.status, "succeeded", JSON.stringify(locked));
  const call = await r.driver.tool(id, "note_assumption", {
    text: "Use Postgres.",
    replaces: "a1",
  });
  assertEquals(call.isError, true);
  assertStringIncludes(call.text, "ask the user");
  assertEquals(states(r, id), ["a1:locked"]);
  await r.host.stop();
});

Deno.test("the caps: one sentence, and so many open at once", async () => {
  const r = await rig();
  const id = await r.start();
  const long = await r.driver.tool(id, "note_assumption", {
    text: "x".repeat(MAX_ASSUMPTION + 1),
  });
  assertEquals(long.isError, true);
  const empty = await r.driver.tool(id, "note_assumption", { text: "  " });
  assertEquals(empty.isError, true);
  for (let i = 1; i <= MAX_OPEN; i++) {
    const ok = await r.driver.tool(id, "note_assumption", { text: `n${i}` });
    assertEquals(ok.isError, false, ok.text);
  }
  const over = await r.driver.tool(id, "note_assumption", { text: "more" });
  assertEquals(over.isError, true);
  // Replacing an open one keeps the count, so it is allowed.
  const swap = await r.driver.tool(id, "note_assumption", {
    text: "n1, better",
    replaces: "a1",
  });
  assertEquals(swap.isError, false, swap.text);
  // Settling one frees a place.
  await r.execute({
    kind: "settle-assumption",
    sessionId: id,
    assumption: "a2",
    verdict: "lock",
  });
  const room = await r.driver.tool(id, "note_assumption", { text: "more" });
  assertEquals(room.isError, false, room.text);
  assertEquals(of(r, id, "helm.assumption").length, MAX_OPEN + 2);
  await r.host.stop();
});

Deno.test("a lock is the user's record, and the agent is told once on helm's channel", async () => {
  const r = await rig();
  const id = await r.start();
  assert(r.driver.isLive(id));
  await r.driver.tool(id, "note_assumption", { text: "Use SQLite." });
  await r.execute({
    kind: "settle-assumption",
    sessionId: id,
    assumption: "a1",
    verdict: "lock",
  });
  await settle();
  const [settled] = of(r, id, "helm.assumption.settled");
  assertEquals(settled.native, {
    assumption: "a1",
    verdict: "lock",
    issuedBy: "alice",
    origin: { kind: "human", issuedBy: "alice" },
  });
  const told = notes(r, id);
  assertEquals(told.length, 1);
  const input = told[0];
  assertStringIncludes(input.text, "The user locked your assumption a1");
  assertStringIncludes(input.text, "Use SQLite.");
  assertEquals(input.origin, { kind: "system", reason: "assumption-locked" });
  assertEquals(of(r, id, "helm.assumption.told").length, 1);
  // Nothing written as the user's input, and nothing told twice.
  await r.execute({ kind: "prompt", sessionId: id, text: "go on" });
  await settle();
  assertEquals(notes(r, id).length, 1);
  // Settled once: a second lock or a reject is refused.
  const again = await r.execute({
    kind: "settle-assumption",
    sessionId: id,
    assumption: "a1",
    verdict: "reject",
  });
  assertEquals(again.error?.code, "settled");
  await r.host.stop();
});

Deno.test("a lock made while the agent's process is closed is told when it next runs", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "note_assumption", { text: "Use SQLite." });
  r.finish(id, "done");
  r.driver.close(id);
  await settle();
  await r.execute({
    kind: "settle-assumption",
    sessionId: id,
    assumption: "a1",
    verdict: "lock",
  });
  await settle();
  assertEquals(notes(r, id).length, 0);
  assertEquals(of(r, id, "helm.assumption.told"), []);
  await r.execute({ kind: "prompt", sessionId: id, text: "carry on" });
  await settle();
  assertEquals(notes(r, id).length, 1);
  assertEquals(of(r, id, "helm.assumption.told").length, 1);
  await r.host.stop();
});

Deno.test("a reject is the user's record with their words, and tells the agent nothing", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "note_assumption", { text: "Use SQLite." });
  const rejected = await r.execute({
    kind: "settle-assumption",
    sessionId: id,
    assumption: "a1",
    verdict: "reject",
    note: "We need Postgres for the replicas.",
  });
  assertEquals(rejected.status, "succeeded", JSON.stringify(rejected));
  await settle();
  assertEquals(notes(r, id), []);
  const [a1] = r.host.sessionOverview(id)!.assumptions;
  assertEquals(a1.state, "rejected");
  assertEquals(a1.settled?.note, "We need Postgres for the replicas.");
  // The agent may replace a rejected one with what it now assumes.
  const next = await r.driver.tool(id, "note_assumption", {
    text: "Use Postgres.",
    replaces: "a1",
  });
  assertEquals(next.isError, false, next.text);
  assertEquals(states(r, id), ["a1:superseded", "a2:open"]);
  await r.host.stop();
});

Deno.test("an agent can never settle an assumption", async () => {
  const r = await rig();
  const id = await r.start();
  // Whatever it passes, an agent's note is the agent's and open.
  await r.driver.tool(id, "note_assumption", {
    text: "Use SQLite.",
    origin: { kind: "human", issuedBy: "alice" },
    issuedBy: "alice",
    state: "locked",
  });
  assertEquals(states(r, id), ["a1:open"]);
  assertEquals(
    (of(r, id, "helm.assumption")[0].native as { origin: unknown }).origin,
    { kind: "agent" },
  );
  // No bus tool settles one.
  assert(
    !r.driver.tools.get(id)!.some((tool) => /settle|lock/.test(tool.name)),
  );
  // A command issued by a session, or by helm, is not the user's.
  for (const issuedBy of [`session:${id}`, "helm"]) {
    const forged = await r.host.execute({
      id: `forge-${issuedBy}`,
      issuedBy,
      kind: "settle-assumption",
      sessionId: id,
      assumption: "a1",
      verdict: "lock",
    } as never);
    assertEquals(forged.error?.code, "not-the-user");
  }
  assertEquals(of(r, id, "helm.assumption.settled"), []);
  await r.host.stop();
});

Deno.test("the fold's states survive a restart, and locks are told once across it", async () => {
  const store = new Store(":memory:");
  const first = await rig({ store });
  const id = await first.start();
  for (const text of ["one", "two", "three", "four"]) {
    await first.driver.tool(id, "note_assumption", { text });
  }
  await first.driver.tool(id, "note_assumption", {
    text: "four, again",
    replaces: "a4",
  });
  first.driver.close(id);
  await settle();
  await first.execute({
    kind: "settle-assumption",
    sessionId: id,
    assumption: "a1",
    verdict: "lock",
  });
  await first.execute({
    kind: "settle-assumption",
    sessionId: id,
    assumption: "a2",
    verdict: "reject",
    note: "no",
  });
  const before = states(first, id);
  assertEquals(before, [
    "a1:locked",
    "a2:rejected",
    "a3:open",
    "a4:superseded",
    "a5:open",
  ]);
  await first.host.stop();
  const second = await rig({ store });
  assertEquals(states(second, id), before);
  // The lock was never told; the next input tells it, once.
  await second.execute({ kind: "prompt", sessionId: id, text: "go" });
  await settle();
  assertEquals(notes(second, id).length, 1);
  // A locked one stays unreplaceable after the restart too.
  const call = await second.driver.tool(id, "note_assumption", {
    text: "one, changed",
    replaces: "a1",
  });
  assertEquals(call.isError, true);
  await second.host.stop();
});

Deno.test("the overview leaves a session with no assumptions without any", async () => {
  const r = await rig();
  const id = await r.start();
  assertEquals(r.host.sessionOverview(id)!.assumptions, []);
  await r.host.stop();
});
