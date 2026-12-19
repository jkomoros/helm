import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Store } from "../src/host/store.ts";
import { rig, settle } from "./bus-rig.ts";
import { claudeEvents } from "./fake-driver.ts";

const of = (r: Awaited<ReturnType<typeof rig>>, id: string, kind: string) =>
  r.host.eventsAfter(id, 0).filter((event) => event.kind === kind);

Deno.test("an agent's mark settles at its turn end, with the final text", async () => {
  const r = await rig();
  const id = await r.start();
  const call = await r.driver.tool(id, "mark_message", { label: "Pitch" });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, '"pitch"');
  // Not yet: the final message is not said.
  assertEquals(of(r, id, "helm.mark"), []);
  assertEquals(r.host.sessionOverview(id)!.marks, []);
  r.finish(id, "The problem, the design, and why it lasts.");
  await settle();
  const [mark] = of(r, id, "helm.mark");
  const native = mark.native as Record<string, unknown>;
  assertEquals(native.text, "The problem, the design, and why it lasts.");
  assertEquals(native.origin, { kind: "agent" });
  assertEquals(native.author, "agent");
  const requested = of(r, id, "helm.mark.requested")[0];
  assertEquals(native.request, requested.seq);
  // The overview shows it as the pitch, marked by the agent.
  const overview = r.host.sessionOverview(id)!;
  assertEquals(overview.marks.length, 1);
  assertEquals(overview.marks[0].label, "pitch");
  assertEquals(overview.marks[0].origin, "agent");
  assertEquals(overview.marks[0].version, 1);
  // A second pitch, in a later turn, is version 2; several calls in one
  // turn each settle.
  await r.execute({ kind: "prompt", sessionId: id, text: "tighter" });
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  await r.driver.tool(id, "mark_message", { label: "plan" });
  r.finish(id, "Tighter pitch.");
  await settle();
  const after = r.host.sessionOverview(id)!;
  const pitch = after.marks.find((m) => m.label === "pitch")!;
  assertEquals(pitch.version, 2);
  assertEquals(
    pitch.previous?.text,
    "The problem, the design, and why it lasts.",
  );
  assertEquals(
    after.marks.find((m) => m.label === "plan")?.text,
    "Tighter pitch.",
  );
  // Settled once each, whatever else ends or changes later.
  r.finish(id, "more");
  await settle();
  assertEquals(of(r, id, "helm.mark").length, 3);
  await r.host.stop();
});

Deno.test("a turn that ended in error is refused", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.driver.emit(id, claudeEvents.assistant("half a pitch"));
  r.driver.emit(id, {
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
  });
  await settle();
  assertEquals(of(r, id, "helm.mark"), []);
  const [refused] = of(r, id, "helm.mark.refused");
  assertStringIncludes(refused.text!, "ended in error");
  assertEquals(r.host.sessionOverview(id)!.marks, []);
  await r.host.stop();
});

Deno.test("done-when is the user's: an agent may not mark it", async () => {
  const r = await rig();
  const id = await r.start();
  for (const label of ["done-when", "Done-When", "  "]) {
    const call = await r.driver.tool(id, "mark_message", { label });
    assertEquals(call.isError, true, label);
    assert(call.text.startsWith("Refused:"), call.text);
  }
  assertEquals(of(r, id, "helm.mark.requested"), []);
  r.finish(id, "done");
  await settle();
  assertEquals(of(r, id, "helm.mark"), []);
  await r.host.stop();
});

Deno.test("an agent's mark is the agent's: it cannot write the user's", async () => {
  const r = await rig();
  const id = await r.start();
  // Whatever it passes, the origin is helm's to set.
  await r.driver.tool(id, "mark_message", {
    label: "pitch",
    origin: { kind: "human", issuedBy: "alice" },
    issuedBy: "alice",
  });
  r.finish(id, "Pitch.");
  await settle();
  const [mark] = of(r, id, "helm.mark");
  assertEquals((mark.native as { origin: unknown }).origin, { kind: "agent" });
  // A command issued by a session is not the user's.
  const forged = await r.host.execute({
    id: "forge",
    issuedBy: `session:${id}`,
    kind: "mark-message",
    sessionId: id,
    label: "pitch",
    op: "mark",
    seq: mark.seq - 1,
  } as never);
  assertEquals(forged.error?.code, "not-the-user");
  // Nor may it decide on its own pitch.
  const decided = await r.host.execute({
    id: "decide",
    issuedBy: `session:${id}`,
    kind: "decide",
    sessionId: id,
    mark: mark.seq,
    verdict: "approve",
  } as never);
  assertEquals(decided.error?.code, "not-the-user");
  await r.host.stop();
});

Deno.test("a turn end logged while helm was down settles at the next start, once", async () => {
  const store = new Store(":memory:");
  const first = await rig({ store });
  const id = await first.start();
  await first.driver.tool(id, "mark_message", { label: "pitch" });
  await first.host.stop();
  // The turn's end reached the log, and helm stopped before it settled.
  for (
    const native of [
      claudeEvents.assistant("The pitch."),
      claudeEvents.result("The pitch."),
    ]
  ) {
    store.appendEvent(id, {
      source: "provider",
      kind: native.type,
      role: "assistant",
      text: "The pitch.",
      toolName: null,
      toolUseId: null,
      parentToolUseId: null,
      native,
    });
  }
  const second = await rig({ store });
  await settle();
  assertEquals(of(second, id, "helm.mark").length, 1);
  assertEquals(second.host.sessionOverview(id)!.marks[0].text, "The pitch.");
  await second.host.stop();
  const third = await rig({ store });
  await settle();
  assertEquals(of(third, id, "helm.mark").length, 1);
  assertEquals(of(third, id, "helm.mark.refused"), []);
  await third.host.stop();
});

Deno.test("a turn a restart cut off is refused, not marked with the next turn's words", async () => {
  const store = new Store(":memory:");
  const first = await rig({ store });
  const id = await first.start();
  await first.driver.tool(id, "mark_message", { label: "pitch" });
  first.driver.emit(id, claudeEvents.assistant("half"));
  await settle();
  await first.host.stop();
  const second = await rig({ store });
  await settle();
  const [refused] = of(second, id, "helm.mark.refused");
  assertStringIncludes(refused.text!, "cut off");
  await second.execute({ kind: "prompt", sessionId: id, text: "go on" });
  second.finish(id, "A later answer.");
  await settle();
  assertEquals(of(second, id, "helm.mark"), []);
  await second.host.stop();
});

Deno.test("a message that came in mid-turn after the request is not what is marked", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.driver.emit(id, claudeEvents.assistant("The real pitch."));
  // The user types while the turn runs; the agent takes it in at its next
  // tool call, and the turn ends answering that.
  await r.execute({ kind: "prompt", sessionId: id, text: "also, hi" });
  r.driver.emit(id, claudeEvents.toolResult("toolu_9", "ok"));
  r.finish(id, "Hi!");
  await settle();
  const [mark] = of(r, id, "helm.mark");
  assertEquals((mark.native as { text: string }).text, "The real pitch.");
  await r.host.stop();
});

Deno.test("a message that came after the turn's last tool call waits: the turn's end is still marked", async () => {
  // Claude takes a message in mid-turn only between tool calls. One that
  // comes after the last (a child's report, here) is answered by a turn of
  // its own, so the turn's final message is the pitch, and no answer card
  // stands in for it.
  const r = await rig();
  const id = await r.start();
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "how should it work?",
  });
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.driver.emit(id, claudeEvents.toolResult("toolu_9", "ok"));
  await r.execute({ kind: "prompt", sessionId: id, text: "also, hi" });
  r.finish(id, "The pitch. Want me to build it?");
  await settle();
  assertEquals(of(r, id, "helm.mark.refused"), []);
  const [mark] = of(r, id, "helm.mark");
  assertEquals(
    (mark.native as { text: string }).text,
    "The pitch. Want me to build it?",
  );
  const overview = r.host.sessionOverview(id)!;
  assertEquals(overview.marks[0]?.label, "pitch");
  assert(!overview.answers, "no answer card beside the pitch");
  await r.host.stop();
});

Deno.test("labels that read as done-when are refused too", async () => {
  const r = await rig();
  const id = await r.start();
  for (
    const label of ["done when", "done_when", "done‐when", "ＤＯＮＥ-when"]
  ) {
    const call = await r.driver.tool(id, "mark_message", { label });
    assertEquals(call.isError, true, label);
  }
  await r.host.stop();
});
