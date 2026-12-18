import { assert, assertEquals } from "@std/assert";
import { Store } from "../src/host/store.ts";
import { rig, settle } from "./bus-rig.ts";
import { phaseChip } from "../src/client/phase.ts";
import { answerPending, answerUnread } from "../src/client/session-model.ts";
import { overviewLayout } from "../src/client/overview-model.ts";

const record = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.listSessions().find((each) => each.id === id)!;

Deno.test("an answer to the user's message outlasts later wake turns", async () => {
  const r = await rig();
  const id = await r.start("did my re-pairing cause this?");
  r.finish(id, "It was a regression. Your re-pairing didn't cause it.");
  await settle();
  // The PR watcher wakes it, twice; each says something else.
  r.finish(id, "The watcher woke on my own reply, not new feedback.");
  r.finish(id, "Still waiting on CI.");
  await settle();
  const overview = r.host.sessionOverview(id)!;
  assertEquals(overview.latest?.text, "Still waiting on CI.");
  assertEquals(
    overview.answer?.text,
    "It was a regression. Your re-pairing didn't cause it.",
  );
  assertEquals(overview.answer?.asked, "did my re-pairing cause this?");
  // Not flagged: it is on the overview alone, with no chip and no line in
  // Needs you.
  const row = record(r, id);
  assert(row.phase?.answer);
  assert(!row.phase.answer.flagged);
  assert(!answerPending(row));
  assert(!answerUnread(row));
  assertEquals(
    phaseChip(row.phase, { status: "idle", needsShown: false }),
    null,
  );
  await r.host.stop();
});

Deno.test("acknowledging an answer takes it off, and survives a restart", async () => {
  const store = new Store(":memory:");
  const r = await rig({ store });
  const id = await r.start("why is it red?");
  r.finish(id, "A flaky test.");
  r.finish(id, "Woke on CI.");
  await settle();
  const answer = r.host.sessionOverview(id)!.answer!;
  // Only the user acknowledges.
  const refused = await r.execute({
    kind: "ack-answer",
    sessionId: id,
    answer: answer.end,
    issuedBy: "helm",
  });
  assertEquals(refused.status, "failed");
  const acked = await r.execute({
    kind: "ack-answer",
    sessionId: id,
    answer: answer.end,
  });
  assertEquals(acked.status, "succeeded", JSON.stringify(acked));
  await settle();
  assertEquals(r.host.sessionOverview(id)!.answer, undefined);
  assertEquals(record(r, id).phase?.answer, undefined);
  assert(!answerPending(record(r, id)));
  await r.host.stop();
  const again = await rig({ store });
  assertEquals(again.host.sessionOverview(id)!.answer, undefined);
  await again.host.stop();
});

Deno.test("a new message of the user's acknowledges the answer before it", async () => {
  const r = await rig();
  const id = await r.start("first question?");
  r.finish(id, "First answer.");
  await settle();
  assertEquals(r.host.sessionOverview(id)!.answer?.text, "First answer.");
  const sent = await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "second question?",
  });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  await settle();
  // Until it is answered, there is no answer card at all.
  assertEquals(r.host.sessionOverview(id)!.answer, undefined);
  r.finish(id, "Second answer.");
  await settle();
  const overview = r.host.sessionOverview(id)!;
  assertEquals(overview.answer?.text, "Second answer.");
  assertEquals(overview.answer?.asked, "second question?");
  await r.host.stop();
});

Deno.test("a turn that marked its final message has no answer card", async () => {
  const r = await rig();
  const id = await r.start("what did you do?");
  const marked = await r.driver.tool(id, "mark_message", { label: "report" });
  assertEquals(marked.isError, false, marked.text);
  r.finish(id, "Here is the report.");
  await settle();
  const overview = r.host.sessionOverview(id)!;
  assertEquals(overview.marks[0]?.label, "report");
  assertEquals(overview.answer, undefined);
  assertEquals(record(r, id).phase?.answer, undefined);
  await r.host.stop();
});

Deno.test("opening the session does not clear the answer: only acknowledging does", async () => {
  const r = await rig();
  const id = await r.start("a question?");
  r.finish(id, "The answer.");
  await settle();
  const seen = await r.execute({
    kind: "set-read",
    sessionId: id,
    state: "read",
  });
  assertEquals(seen.status, "succeeded", JSON.stringify(seen));
  await settle();
  assert(record(r, id).phase?.answer);
  assertEquals(r.host.sessionOverview(id)!.answer?.text, "The answer.");
  await r.host.stop();
});

Deno.test("a button's words are no question: their reply gets no answer card", async () => {
  const r = await rig();
  const id = await r.start("first question?");
  r.finish(id, "First answer.");
  await settle();
  // A quick answer (Yes, Done, Keep here, a push back) is sent as quick.
  const sent = await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "Yes.",
    quick: true,
  });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  await settle();
  r.finish(id, "Going ahead.");
  await settle();
  // It acknowledged the answer before it, and starts none of its own.
  assertEquals(r.host.sessionOverview(id)!.answer, undefined);
  assert(!answerPending(record(r, id)));
  // Free text after it is a question again.
  await r.execute({ kind: "prompt", sessionId: id, text: "why that way?" });
  await settle();
  r.finish(id, "Because it is simpler.");
  await settle();
  assertEquals(
    r.host.sessionOverview(id)!.answer?.text,
    "Because it is simpler.",
  );
  await r.host.stop();
});

Deno.test("the answer card stands in for the latest reply of the same words", async () => {
  const r = await rig();
  const id = await r.start("a question?");
  r.finish(id, "The answer.");
  await settle();
  const overview = r.host.sessionOverview(id)!;
  const layout = overviewLayout(overview, null, null, "idle");
  assert(layout.sections.includes("answer"));
  assert(!layout.sections.includes("reply"));
  r.finish(id, "A wake's words.");
  await settle();
  const later = overviewLayout(
    r.host.sessionOverview(id)!,
    null,
    null,
    "idle",
  );
  assertEquals(
    later.sections.filter((each) => each === "answer" || each === "reply"),
    ["answer", "reply"],
  );
  await r.host.stop();
});

Deno.test("a flagged message's answer is in Needs you and on the overview, until acknowledged", async () => {
  const r = await rig();
  const id = await r.start("warm up");
  r.finish(id, "Ready.");
  await settle();
  const sent = await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "did the deploy go out?",
    flagged: true,
    guessed: true,
  });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  await settle();
  r.finish(id, "Yes, at noon.");
  r.finish(id, "A watcher woke.");
  await settle();
  const overview = r.host.sessionOverview(id)!;
  assertEquals(overview.answer?.text, "Yes, at noon.");
  assertEquals(overview.answer?.flagged, true);
  const row = record(r, id);
  assertEquals(row.phase?.answer?.flagged, true);
  assert(answerPending(row));
  assertEquals(
    phaseChip(row.phase, { status: "idle", needsShown: false })?.text,
    "answer",
  );
  // The prompt keeps the flag and the guess: a labelled example.
  const prompt = r.store.eventsOfKinds(id, ["helm.prompt"], 0).at(-1)!;
  const native = prompt.native as Record<string, unknown>;
  assertEquals(native.flagged, true);
  assertEquals(native.guessed, true);
  await r.execute({
    kind: "ack-answer",
    sessionId: id,
    answer: overview.answer!.end,
  });
  await settle();
  assert(!answerPending(record(r, id)));
  assertEquals(r.host.sessionOverview(id)!.answer, undefined);
  await r.host.stop();
});

Deno.test("only the newest message's flag counts: an unflagged one after it clears it", async () => {
  const r = await rig();
  const id = await r.start("warm up");
  r.finish(id, "Ready.");
  await settle();
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "why?",
    flagged: true,
  });
  await settle();
  r.finish(id, "Because.");
  await settle();
  assert(answerPending(record(r, id)));
  await r.execute({ kind: "prompt", sessionId: id, text: "carry on" });
  await settle();
  r.finish(id, "On it.");
  await settle();
  assert(!answerPending(record(r, id)));
  assertEquals(r.host.sessionOverview(id)!.answer?.text, "On it.");
  assertEquals(r.host.sessionOverview(id)!.answer?.flagged, undefined);
  await r.host.stop();
});

Deno.test("an answer that ends on a question says so, for its reply box", async () => {
  const r = await rig();
  const id = await r.start("is the deploy out?");
  r.finish(id, "It went out at noon.\n\nShall I tell the team?");
  r.finish(id, "A watcher woke.");
  await settle();
  assertEquals(r.host.sessionOverview(id)!.answer?.asks, true);
  await r.execute({ kind: "prompt", sessionId: id, text: "what changed?" });
  r.finish(id, "Only the docs.");
  await settle();
  assertEquals(r.host.sessionOverview(id)!.answer?.asks, undefined);
  await r.host.stop();
});
