import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Store } from "../src/host/store.ts";
import { busInstructions, DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { orchestratorInstructions } from "../src/host/orchestrator.ts";
import { rig, settle } from "./bus-rig.ts";

const prompts = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.eventsAfter(id, 0).filter((event) => event.kind === "helm.prompt");

/** Gives the newest turn of `id` a pitch the agent marked. */
async function pitch(r: Awaited<ReturnType<typeof rig>>, id: string) {
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "The pitch.");
  await settle();
  return r.host.sessionOverview(id)!.marks[0];
}

Deno.test("list_sessions and read_session say when the user last spoke to a child", async () => {
  const r = await rig();
  const lead = await r.start();
  const child = await r.spawn(lead);
  r.finish(child, "started");
  await settle();
  let listed = await r.driver.tool(lead, "list_sessions", {});
  assert(!listed.text.includes("the user last spoke"), listed.text);
  // The user types to the child directly, after the lead's brief.
  r.clock.now += 4 * 60_000;
  await r.execute({ kind: "prompt", sessionId: child, text: "try tabs" });
  r.finish(child, "ok");
  await settle();
  r.clock.now += 4 * 60_000;
  listed = await r.driver.tool(lead, "list_sessions", {});
  assertStringIncludes(
    listed.text,
    "the user last spoke to this child 4 min ago, after your last message",
  );
  const read = await r.driver.tool(lead, "read_session", {
    sessionId: child,
  });
  assertStringIncludes(read.text, "after your last message");
  // A message held while the user drives the child does not count.
  await r.execute({ kind: "prompt", sessionId: child, text: "and spaces" });
  await r.driver.tool(lead, "send_message", { to: child, text: "wait" });
  listed = await r.driver.tool(lead, "list_sessions", {});
  assertStringIncludes(listed.text, "after your last message");
  r.finish(child, "ok");
  await settle();
  // The lead's message reaches it: now the user's word came before.
  await r.driver.tool(lead, "send_message", { to: child, text: "go on" });
  await settle();
  listed = await r.driver.tool(lead, "list_sessions", {});
  assertStringIncludes(listed.text, "before your last message");
  await r.host.stop();
});

Deno.test("the prompts say not to retell or re-ask a child's status and questions", () => {
  for (
    const prompt of [
      busInstructions(DEFAULT_BUS_CONFIG),
      orchestratorInstructions("/helm"),
    ]
  ) {
    const text = prompt.replace(/\s+/g, " ");
    assertStringIncludes(text, "do not retell");
    assertStringIncludes(text, "do not steer it, retell it, or re-ask");
    assertStringIncludes(text, "Never re-ask a question");
  }
  assert(!orchestratorInstructions("/helm").includes("tell the user what"));
});

Deno.test("approving a pitch tells the agent once, as helm's words", async () => {
  const r = await rig();
  const id = await r.start();
  const mark = await pitch(r, id);
  const before = r.driver.calls.length;
  const decide = (note?: string) =>
    r.execute({
      kind: "decide",
      sessionId: id,
      mark: mark.seq,
      verdict: "approve",
      ...(note ? { note } : {}),
    });
  assertEquals((await decide("ship it")).status, "succeeded");
  await settle();
  const notes = prompts(r, id).filter((event) =>
    (event.native as { origin: { kind: string } }).origin.kind === "system"
  );
  assertEquals(notes.length, 1);
  const native = notes[0].native as Record<string, unknown>;
  assertEquals(native.origin, { kind: "system", reason: "approved" });
  assertEquals(native.issuedBy, "helm");
  assertStringIncludes(String(native.text), "approved your pitch v1.");
  assertStringIncludes(String(native.text), "ship it");
  const given = r.driver.calls.slice(before).filter((call) =>
    call.method === "prompt"
  );
  assertEquals(given.length, 1);
  assert(given[0].method === "prompt");
  assertEquals(given[0].input.origin, { kind: "system", reason: "approved" });
  // Approved again: recorded, not told twice.
  r.finish(id, "on it");
  await settle();
  assertEquals((await decide()).status, "succeeded");
  await settle();
  assertEquals(
    prompts(r, id).filter((event) =>
      (event.native as { origin: { kind: string } }).origin.kind === "system"
    ).length,
    1,
  );
  assertEquals(
    r.host.eventsAfter(id, 0).filter((e) => e.kind === "helm.decided").length,
    2,
  );
  // Push back adds nothing of helm's.
  const v2 = await pitch(r, id);
  await r.execute({
    kind: "decide",
    sessionId: id,
    mark: v2.seq,
    verdict: "revise",
  });
  await settle();
  assertEquals(
    prompts(r, id).filter((event) =>
      (event.native as { origin: { kind: string } }).origin.kind === "system"
    ).length,
    1,
  );
  // Approved after a push back on it: news again.
  r.finish(id, "revising");
  await settle();
  await r.execute({
    kind: "decide",
    sessionId: id,
    mark: v2.seq,
    verdict: "approve",
  });
  await settle();
  assertEquals(
    prompts(r, id).filter((event) =>
      (event.native as { origin: { kind: string } }).origin.kind === "system"
    ).length,
    2,
  );
  await r.host.stop();
});

Deno.test("an agent cannot cause the approval note", async () => {
  const r = await rig();
  const id = await r.start();
  const mark = await pitch(r, id);
  const forged = await r.host.execute({
    id: "forge",
    issuedBy: `session:${id}`,
    kind: "decide",
    sessionId: id,
    mark: mark.seq,
    verdict: "approve",
  } as never);
  assertEquals(forged.error?.code, "not-the-user");
  assertEquals(
    prompts(r, id).filter((event) =>
      (event.native as { origin: { kind: string } }).origin.kind === "system"
    ),
    [],
  );
  await r.host.stop();
});

Deno.test("an approval note survives a restart and is not given twice", async () => {
  const store = new Store(":memory:");
  const first = await rig({ store, resume: true });
  const id = await first.start();
  const mark = await pitch(first, id);
  await first.execute({
    kind: "decide",
    sessionId: id,
    mark: mark.seq,
    verdict: "approve",
  });
  // helm stops before the agent says anything back.
  await first.host.stop();
  const second = await rig({ store, resume: true });
  await settle();
  const resumed = second.driver.calls.filter((call) => call.id === id);
  assertEquals(resumed.length, 1);
  assert(resumed[0].method === "prompt");
  assertStringIncludes(resumed[0].input.text, "approved your pitch v1.");
  // It answers; a later restart gives nothing again.
  second.finish(id, "Building it.");
  await settle();
  await second.host.stop();
  const third = await rig({ store, resume: true });
  await settle();
  assertEquals(third.driver.calls.filter((call) => call.id === id), []);
  assertEquals(
    prompts(third, id).filter((event) =>
      (event.native as { origin: { kind: string } }).origin.kind === "system"
    ).length,
    1,
  );
  await third.host.stop();
});

Deno.test("a child's turn driven by an approval is the user's, not reported up", async () => {
  const r = await rig();
  const lead = await r.start();
  const child = await r.spawn(lead);
  const mark = await pitch(r, child);
  await settle();
  const reports = () =>
    r.host.eventsAfter(lead, 0).filter((e) => e.kind === "helm.bus.received")
      .length;
  const before = reports();
  await r.execute({
    kind: "decide",
    sessionId: child,
    mark: mark.seq,
    verdict: "approve",
  });
  await settle();
  // The turn is the user's: the parent cannot stop it.
  const stop = await r.driver.tool(lead, "stop_session", { sessionId: child });
  assertEquals(stop.isError, true, stop.text);
  assertStringIncludes(stop.text, "user");
  r.finish(child, "Building it.");
  await settle();
  assertEquals(reports(), before);
  const listed = await r.driver.tool(lead, "list_sessions", {});
  assertStringIncludes(listed.text, "after your last message");
  // A read does not show what the user wrote with the approval.
  const read = await r.driver.tool(lead, "read_session", { sessionId: child });
  assertStringIncludes(read.text, "the user approved a mark");
  await r.host.stop();
});
