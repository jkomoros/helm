/**
 * Archiving the orchestrator retires it, not the work it set going: its live
 * sessions keep running, and the next orchestrator takes them over, with
 * the reports they owe. Archiving any other session puts away only it.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { BUS_ADOPTED, type BusAdopted } from "../src/host/bus.ts";
import { Store } from "../src/host/store.ts";
import { beneath, cwd, rig, settle, status } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const toSession = (driver: Rig["driver"], id: string) =>
  driver.calls.flatMap((c) =>
    c.id === id && (c.method === "prompt" || c.method === "startSession")
      ? [c.input.text]
      : []
  );

async function feedback(r: Rig, text: string): Promise<string> {
  const receipt = await r.execute({ kind: "feedback", text });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  return receipt.sessionId!;
}

const parentOf = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!.parentId;

Deno.test("the next orchestrator adopts what an archived one left working, and hears its report", async () => {
  const r = await rig({ helmDir: beneath, sandbox: false });
  const old = await feedback(r, "build the thing");
  const working = await r.spawn(old, { name: "working on it", cwd });
  const done = await r.spawn(old, { name: "already done", cwd });
  r.finish(done, "finished early");
  r.finish(old, "handed it out");
  await settle();
  await r.execute({ kind: "archive", sessionId: done, archived: true });
  r.driver.calls = [];

  await r.execute({ kind: "archive", sessionId: old, archived: true });
  await settle();
  // Its work is not stopped with it.
  assertEquals(
    r.driver.calls.filter((c) => c.method === "cancel").map((c) => c.id),
    [],
  );
  assertEquals(status(r.host, working), "working");
  // It ends its turn while no orchestrator is in use: the report waits.
  r.finish(working, "THE REPORT");
  await settle();
  assertEquals(toSession(r.driver, old), []);

  const heir = await feedback(r, "what happened to my work?");
  await settle();
  assertEquals(parentOf(r, working), heir);
  // An archived one stays where it was.
  assertEquals(parentOf(r, done), old);
  const told = toSession(r.driver, heir);
  assert(told.some((text) => text.includes("THE REPORT")), told.join("\n"));
  // The parent it had is kept, in both logs.
  const mark = r.host.eventsAfter(working, 0).find((e) =>
    e.kind === BUS_ADOPTED
  )!;
  assertEquals((mark.native as BusAdopted).from.sessionId, old);
  const note = r.host.eventsAfter(heir, 0).find((e) => e.kind === BUS_ADOPTED)!;
  assertEquals(
    (note.native as BusAdopted).adopted?.map((a) => a.sessionId),
    [working],
  );
  // It answers to the heir now.
  const up = await r.driver.tool(working, "send_message", {
    to: "parent",
    text: "anything else?",
  });
  assertEquals(up.isError, false, up.text);
  const list = await r.driver.tool(heir, "list_sessions", {});
  assertStringIncludes(list.text, `- child: "working on it" (${working})`);
  await r.host.stop();
});

Deno.test("an orchestrator made while another is archived adopts through archived sessions in between", async () => {
  const r = await rig({ helmDir: beneath, sandbox: false });
  const old = await feedback(r, "build the thing");
  const middle = await r.spawn(old, { name: "middle", cwd });
  const below = await r.spawn(middle, { name: "below", cwd });
  r.finish(old, "handed it out");
  r.finish(middle, "handed it on");
  await settle();
  // Archiving the middle one stops what it started, but does not hide it.
  await r.execute({ kind: "archive", sessionId: middle, archived: true });
  await r.execute({ kind: "archive", sessionId: old, archived: true });
  const heir = await feedback(r, "carry on");
  assertEquals(parentOf(r, below), heir);
  assertEquals(parentOf(r, middle), old);
  const mark = r.host.eventsAfter(below, 0).find((e) =>
    e.kind === BUS_ADOPTED
  )!;
  assertEquals((mark.native as BusAdopted).from.sessionId, middle);
  await r.host.stop();
});

Deno.test("at start, the orchestrator in use adopts what an archived one left", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store, helmDir: beneath, sandbox: false });
  const old = await feedback(before, "build the thing");
  const child = await before.spawn(old, { name: "a part", cwd });
  before.finish(child, "done with the part");
  before.finish(old, "idle");
  await settle();
  await before.host.stop();
  // As a helm from before this change left it: the old one archived, a new
  // one in use, and the child still under the old one.
  store.updateSession(old, { archived: true }, { touch: false });
  const after = await rig({ store, helmDir: beneath, sandbox: false });
  const heir = await feedback(after, "hello");
  await after.host.stop();
  store.updateSession(child, { parentId: old }, { touch: false });
  const again = await rig({ store, helmDir: beneath, sandbox: false });
  assertEquals(
    again.host.listSessions().find((s) => s.id === child)!.parentId,
    heir,
  );
  await again.host.stop();
});
