import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { HostNotification, SessionRecord } from "../src/host/types.ts";
import { asksLabel, waitsOnYou } from "../src/client/attention.ts";
import { asksChime } from "../src/client/sounds.ts";
import { rig, settle } from "./bus-rig.ts";

const record = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

Deno.test("waiting_on_user puts the session in Needs you until the user replies", async () => {
  const r = await rig();
  const id = await r.start();
  const call = await r.driver.tool(id, "waiting_on_user", {
    action: "Run `firebase login --reauth` on this machine",
  });
  assertEquals(call.isError, false, call.text);
  // Not while it works.
  assertEquals(record(r, id).asks, false);
  r.finish(id, "Still waiting on you for the login, so it can deploy.");
  await settle();
  const after = record(r, id);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, {
    kind: "action",
    action: "Run `firebase login --reauth` on this machine",
  });
  assertEquals(waitsOnYou(after, 0), true);
  assertEquals(
    asksLabel(after),
    "Waiting on you: Run firebase login --reauth on this machine",
  );
  // Done is a reply: it clears.
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "Done: Run `firebase login --reauth` on this machine",
  });
  r.finish(id, "Deployed.");
  await settle();
  assertEquals(record(r, id).asks, false);
  assertEquals(record(r, id).awaits, undefined);
  await r.host.stop();
});

Deno.test("a sub-agent waiting on the user waits on the user, not its parent", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await r.driver.tool(child, "waiting_on_user", { action: "Sign in to npm" });
  r.finish(child, "Blocked on npm.");
  await settle();
  assertEquals(record(r, child).awaits?.kind, "action");
  assertEquals(record(r, child).asks, true);
  // Mark as done clears it too.
  await r.execute({ kind: "set-read", sessionId: child, state: "done" });
  assertEquals(record(r, child).asks, false);
  await r.host.stop();
});

Deno.test("a pitch marked by the agent waits on the user's decision", async () => {
  const r = await rig();
  const id = await r.start();
  const seen: SessionRecord[] = [];
  r.host.subscribe((note: HostNotification) => {
    if (note.type === "session" && note.session.id === id) {
      seen.push(note.session);
    }
  });
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "The problem, and the design.");
  await settle();
  const after = record(r, id);
  assertEquals(after.asks, true);
  assertEquals(after.awaits?.kind, "pitch");
  assertEquals(asksLabel(after), "Pitch to approve");
  // The page heard of it, though the mark landed after the turn ended.
  assert(seen.at(-1)?.asks, JSON.stringify(seen.at(-1)));
  // A push back is a decision: it clears, as the reply that comes with it does.
  const mark = r.host.sessionOverview(id)!.marks[0];
  await r.execute({
    kind: "decide",
    sessionId: id,
    mark: mark.seq,
    verdict: "revise",
    note: "tighter",
  });
  assertEquals(record(r, id).asks, false);
  assertEquals(seen.at(-1)?.asks, false);
  await r.host.stop();
});

Deno.test("a sub-agent's plan goes to its parent, not Needs you", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await r.driver.tool(child, "mark_message", { label: "plan" });
  r.finish(child, "1. a\n2. b");
  await settle();
  assertEquals(record(r, child).asks, false);
  await r.host.stop();
});

Deno.test("a parked session blocked anew comes back", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(id, "Working on it.");
  await settle();
  await r.execute({ kind: "set-parked", sessionId: id, parked: true });
  assertEquals(record(r, id).parked, true);
  await r.execute({ kind: "prompt", sessionId: id, text: "go" });
  // The user's reply unparks it; park it again while it works.
  await r.execute({ kind: "set-parked", sessionId: id, parked: true });
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "Pitch.");
  await settle();
  assertEquals(record(r, id).asks, true);
  assertEquals(record(r, id).parked, false);
  await r.host.stop();
});

Deno.test("a chime when a session comes to wait on the user", () => {
  assertEquals(asksChime(false, true), "needs");
  assertEquals(asksChime(true, true), null);
  assertEquals(asksChime(undefined, true), null);
  assertEquals(asksChime(true, false), null);
});

Deno.test("waiting_on_user needs an action", async () => {
  const r = await rig();
  const id = await r.start();
  const call = await r.driver.tool(id, "waiting_on_user", { action: "" });
  assertEquals(call.isError, true);
  assertStringIncludes(call.text, "action");
  await r.host.stop();
});
