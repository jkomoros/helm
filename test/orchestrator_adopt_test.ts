/**
 * An orchestrator is no longer archived, but one archived before that rule
 * may have left live sessions under it, out of every family the user and the
 * bus look at. The orchestrator in use adopts them, with what they owe.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { BUS_ADOPTED, type BusAdopted } from "../src/host/bus.ts";
import { Store } from "../src/host/store.ts";
import { beneath, cwd, rig, settle } from "./bus-rig.ts";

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

/** As a helm from before the rule left one: archived, family untouched. */
const archiveAsBefore = (r: Rig, id: string) =>
  r.store.updateSession(id, { archived: true }, { touch: false });

const options = { helmDir: beneath, sandbox: false };

Deno.test("a new orchestrator adopts what an archived one left working, and hears its report", async () => {
  const r = await rig(options);
  const old = await feedback(r, "build the thing");
  const working = await r.spawn(old, { name: "working on it", cwd });
  const done = await r.spawn(old, { name: "already done", cwd });
  r.finish(done, "finished early");
  r.finish(old, "handed it out");
  await settle();
  await r.execute({ kind: "archive", sessionId: done, archived: true });
  archiveAsBefore(r, old);

  const heir = await feedback(r, "what happened to my work?");
  await settle();
  assertEquals(parentOf(r, working), heir);
  // An archived one stays where it was.
  assertEquals(parentOf(r, done), old);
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
  // Its report goes to the heir, and it answers to the heir now.
  r.finish(working, "THE REPORT");
  await settle();
  const told = toSession(r.driver, heir);
  assert(told.some((text) => text.includes("THE REPORT")), told.join("\n"));
  const up = await r.driver.tool(working, "send_message", {
    to: "parent",
    text: "anything else?",
  });
  assertEquals(up.isError, false, up.text);
  const list = await r.driver.tool(heir, "list_sessions", {});
  assertStringIncludes(list.text, `- child: "working on it" (${working})`);
  await r.host.stop();
});

Deno.test("adoption reaches through archived sessions in between", async () => {
  const r = await rig(options);
  const old = await feedback(r, "build the thing");
  const middle = await r.spawn(old, { name: "middle", cwd });
  const below = await r.spawn(middle, { name: "below", cwd });
  r.finish(old, "handed it out");
  r.finish(below, "done below");
  r.finish(middle, "handed it on");
  await settle();
  archiveAsBefore(r, middle);
  archiveAsBefore(r, old);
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
  const before = await rig({ store, ...options });
  const old = await feedback(before, "build the thing");
  const child = await before.spawn(old, { name: "a part", cwd });
  before.finish(child, "done with the part");
  before.finish(old, "idle");
  await settle();
  archiveAsBefore(before, old);
  const heir = await feedback(before, "hello");
  await before.host.stop();
  // Left under the old one, as by a helm from before adoption.
  store.updateSession(child, { parentId: old }, { touch: false });
  const again = await rig({ store, ...options });
  assertEquals(
    again.host.listSessions().find((s) => s.id === child)!.parentId,
    heir,
  );
  await again.host.stop();
});
