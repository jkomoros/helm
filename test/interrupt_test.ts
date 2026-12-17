import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { rig, settle, status } from "./bus-rig.ts";
import type { BusReceived } from "../src/host/types.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

/** What a session's agent was given, in order. */
function given(driver: Rig["driver"], id: string): string[] {
  return driver.calls.flatMap((call) =>
    call.id === id && call.method === "prompt" ? [call.input.text] : []
  );
}

function cancels(driver: Rig["driver"], id: string): number {
  return driver.calls.filter((call) =>
    call.method === "cancel" && call.id === id
  ).length;
}

/** A session the user typed "stop that" to, and the reference to those words. */
async function userSays(r: Rig, id: string, text = "stop that build now") {
  await r.execute({ kind: "prompt", sessionId: id, text });
  r.finish(id, "I will tell it");
  await settle();
  const seq = r.host.eventsAfter(id, 0)
    .findLast((e) => e.kind === "helm.prompt")!.seq;
  return `${id}#${seq}`;
}

Deno.test("the user interrupts with a message: the turn stops, then the words are given", async () => {
  const r = await rig();
  const id = await r.start("build the app");
  assertEquals(status(r.host, id), "working");
  r.driver.calls = [];
  const done = await r.execute({
    kind: "interrupt",
    sessionId: id,
    text: "Knock it off: no builds until quiet ends.",
  });
  assertEquals(done.status, "succeeded", JSON.stringify(done));
  await settle();
  assertEquals(cancels(r.driver, id), 1);
  // The stop comes before the words.
  const cancelAt = r.driver.calls.findIndex((c) => c.method === "cancel");
  const promptAt = r.driver.calls.findIndex((c) => c.method === "prompt");
  assert(cancelAt >= 0 && promptAt > cancelAt, JSON.stringify(r.driver.calls));
  assertStringIncludes(given(r.driver, id)[0], "Knock it off");
  const kinds = r.kinds(id);
  assert(
    kinds.lastIndexOf("helm.interrupt") < kinds.lastIndexOf("helm.prompt"),
  );
  await r.host.stop();
});

Deno.test("interrupting an idle session with a message only gives it the message", async () => {
  const r = await rig();
  const id = await r.start("build the app");
  r.finish(id, "built");
  await settle();
  r.driver.calls = [];
  const done = await r.execute({
    kind: "interrupt",
    sessionId: id,
    text: "and now the docs",
  });
  assertEquals(done.status, "succeeded", JSON.stringify(done));
  await settle();
  assertEquals(cancels(r.driver, id), 0);
  assertStringIncludes(given(r.driver, id)[0], "and now the docs");
  await r.host.stop();
});

Deno.test("an agent interrupts a session that is not its child on the user's fresh word", async () => {
  const r = await rig();
  const lead = await r.start("watch the machine");
  const builder = await r.start("build the app");
  const ref = await userSays(r, lead);
  // The builder's turn is the user's own: a plain message would be held.
  await r.execute({ kind: "prompt", sessionId: builder, text: "build it" });
  r.driver.calls = [];
  const sent = await r.driver.tool(lead, "send_message", {
    to: builder,
    text: "Stop building until quiet ends.",
    relay: ref,
    interrupt: true,
  });
  assertEquals(sent.isError, false, sent.text);
  assertStringIncludes(sent.text, "stopped");
  assertEquals(cancels(r.driver, builder), 1);
  const [heard] = given(r.driver, builder);
  assertStringIncludes(heard, "stop that build now");
  assertStringIncludes(heard, "Stop building until quiet ends.");
  // Both logs say so.
  const stop = r.host.eventsAfter(builder, 0)
    .findLast((e) => e.kind === "helm.interrupt")!;
  assertEquals(
    (stop.native as { origin: { kind: string } }).origin.kind,
    "relay",
  );
  const received = r.host.eventsAfter(builder, 0)
    .findLast((e) => e.kind === "helm.bus.received")!;
  assertEquals((received.native as BusReceived).interrupt, true);
  const sentEvent = r.host.eventsAfter(lead, 0)
    .findLast((e) => e.kind === "helm.bus.sent")!;
  assertEquals((sentEvent.native as { interrupt?: true }).interrupt, true);
  await r.host.stop();
});

Deno.test("an interrupt without the user's words, or with stale ones, is refused", async () => {
  const r = await rig();
  const lead = await r.start("watch the machine");
  const builder = await r.start("build the app");
  const ref = await userSays(r, lead);
  r.driver.calls = [];
  const bare = await r.driver.tool(lead, "send_message", {
    to: builder,
    text: "stop",
    interrupt: true,
  });
  assertEquals(bare.isError, true);
  assertStringIncludes(bare.text, "interrupt needs relay");
  r.clock.now += 16 * 60_000;
  const stale = await r.driver.tool(lead, "send_message", {
    to: builder,
    text: "stop",
    relay: ref,
    interrupt: true,
  });
  assertEquals(stale.isError, true);
  assertStringIncludes(stale.text, "last 15 minutes");
  assertEquals(cancels(r.driver, builder), 0);
  assertEquals(given(r.driver, builder), []);
  // Nor on itself.
  const self = await r.driver.tool(lead, "send_message", {
    to: lead,
    text: "stop",
    interrupt: true,
  });
  assertEquals(self.isError, true);
  await r.host.stop();
});

Deno.test("an interrupt on the user's word is not held for quiet", async () => {
  const r = await rig();
  const lead = await r.start("watch the machine");
  const builder = await r.start("build the app");
  const ref = await userSays(r, lead);
  await r.execute({ kind: "set-quiet", until: r.clock.now + 3_600_000 });
  r.driver.calls = [];
  // A plain message waits for the demo to end...
  const plain = await r.driver.tool(lead, "send_message", {
    to: builder,
    text: "a question",
  });
  assertEquals(plain.isError, false, plain.text);
  // ...an interrupt does not, and takes the plain one's place in line only
  // after it.
  const sent = await r.driver.tool(lead, "send_message", {
    to: builder,
    text: "Stop building.",
    relay: ref,
    interrupt: true,
  });
  assertEquals(sent.isError, false, sent.text);
  assertEquals(cancels(r.driver, builder), 1);
  assert(
    !given(r.driver, builder).some((text) => text.includes("a question")),
  );
  assert(
    given(r.driver, builder).some((text) => text.includes("Stop building.")),
    JSON.stringify(given(r.driver, builder)),
  );
  await r.host.stop();
});
