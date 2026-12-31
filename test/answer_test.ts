import { assert, assertEquals } from "@std/assert";
import { Store } from "../src/host/store.ts";
import { rig as baseRig, settle } from "./bus-rig.ts";
import { phaseChip } from "../src/client/phase.ts";
import { answerPending, answerUnread } from "../src/client/session-model.ts";
import { overviewLayout } from "../src/client/overview-model.ts";

/** A rig whose clock is past `ANSWERS_ACCUMULATE_SINCE`: answers accumulate. */
const rig = async (options: Parameters<typeof baseRig>[0] = {}) => {
  const r = await baseRig(options);
  r.clock.now = Date.parse("2027-01-01T00:00:00Z");
  return r;
};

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
    overview.answers?.at(-1)?.text,
    "It was a regression. Your re-pairing didn't cause it.",
  );
  assertEquals(
    overview.answers?.at(-1)?.asked,
    "did my re-pairing cause this?",
  );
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
  const store = new Store(":memory:", () => new Date("2027-01-01T00:00:00Z"));
  const r = await rig({ store });
  const id = await r.start("why is it red?");
  r.finish(id, "A flaky test.");
  r.finish(id, "Woke on CI.");
  await settle();
  const answer = r.host.sessionOverview(id)!.answers!.at(-1)!;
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
  assertEquals(r.host.sessionOverview(id)!.answers, undefined);
  assertEquals(record(r, id).phase?.answer, undefined);
  assert(!answerPending(record(r, id)));
  await r.host.stop();
  const again = await rig({ store });
  assertEquals(again.host.sessionOverview(id)!.answers, undefined);
  await again.host.stop();
});

Deno.test("answers accumulate: a new message acknowledges none, each card its own", async () => {
  const r = await rig();
  const id = await r.start("first question?");
  r.finish(id, "First answer.");
  await settle();
  const sent = await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "second question?",
    flagged: true,
  });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  await settle();
  // Until the second is answered, the first stands alone.
  assertEquals(
    r.host.sessionOverview(id)!.answers?.map((each) => each.text),
    ["First answer."],
  );
  r.finish(id, "Second answer.");
  await r.execute({ kind: "prompt", sessionId: id, text: "third?" });
  r.finish(id, "Third answer.");
  r.finish(id, "A watcher woke.");
  await settle();
  const answers = r.host.sessionOverview(id)!.answers!;
  // Oldest first, each naming its own question.
  assertEquals(answers.map((each) => [each.asked, each.text]), [
    ["first question?", "First answer."],
    ["second question?", "Second answer."],
    ["third?", "Third answer."],
  ]);
  assertEquals(answers.map((each) => each.flagged), [
    undefined,
    true,
    undefined,
  ]);
  assertEquals(record(r, id).phase?.answer?.end, answers[2].end);
  // Got it on the middle card takes that one off alone.
  await r.execute({
    kind: "ack-answer",
    sessionId: id,
    answer: answers[1].end,
  });
  await settle();
  assertEquals(
    r.host.sessionOverview(id)!.answers?.map((each) => each.text),
    ["First answer.", "Third answer."],
  );
  // Got all takes every one up to the newest.
  await r.execute({
    kind: "ack-answer",
    sessionId: id,
    answer: answers[2].end,
    all: true,
  });
  await settle();
  assertEquals(r.host.sessionOverview(id)!.answers, undefined);
  assertEquals(record(r, id).phase?.answer, undefined);
  await r.host.stop();
});

Deno.test("two messages within one turn share its answer, one card naming both", async () => {
  const r = await rig();
  const id = await r.start("is it red?");
  await r.execute({ kind: "prompt", sessionId: id, text: "and why?" });
  await settle();
  r.finish(id, "Yes: a flaky test.");
  await settle();
  const answers = r.host.sessionOverview(id)!.answers!;
  assertEquals(answers.length, 1);
  assertEquals(answers[0].asked, "is it red? · and why?");
  await r.host.stop();
});

Deno.test("Needs you counts the flagged answers ready", async () => {
  const r = await rig();
  const id = await r.start("warm up");
  r.finish(id, "Ready.");
  await settle();
  for (const text of ["one?", "two?"]) {
    await r.execute({ kind: "prompt", sessionId: id, text, flagged: true });
    await settle();
    r.finish(id, `Answer to ${text}`);
    await settle();
  }
  const row = record(r, id);
  assertEquals(row.phase?.answer?.ready, 2);
  assert(answerPending(row));
  assertEquals(
    phaseChip(row.phase, { status: "idle", needsShown: false })?.text,
    "2 answers",
  );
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
  assertEquals(overview.answers, undefined);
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
  assertEquals(
    r.host.sessionOverview(id)!.answers?.at(-1)?.text,
    "The answer.",
  );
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
  // It starts no answer of its own; the one before it stands.
  assertEquals(
    r.host.sessionOverview(id)!.answers?.map((each) => each.text),
    ["First answer."],
  );
  // Free text after it is a question again.
  await r.execute({ kind: "prompt", sessionId: id, text: "why that way?" });
  await settle();
  r.finish(id, "Because it is simpler.");
  await settle();
  assertEquals(
    r.host.sessionOverview(id)!.answers?.map((each) => each.text),
    ["First answer.", "Because it is simpler."],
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
  assertEquals(overview.answers?.at(-1)?.text, "Yes, at noon.");
  assertEquals(overview.answers?.at(-1)?.flagged, true);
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
    answer: overview.answers!.at(-1)!.end,
  });
  await settle();
  assert(!answerPending(record(r, id)));
  // The warm-up's unflagged answer stays on the overview alone.
  assertEquals(
    r.host.sessionOverview(id)!.answers?.map((each) => each.text),
    ["Ready."],
  );
  await r.host.stop();
});

Deno.test("each answer keeps its own flag: an unflagged one after it does not clear it", async () => {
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
  assert(answerPending(record(r, id)));
  assertEquals(record(r, id).phase?.answer?.ready, undefined);
  const answers = r.host.sessionOverview(id)!.answers!;
  assertEquals(answers.map((each) => [each.text, each.flagged]), [
    ["Ready.", undefined],
    ["Because.", true],
    ["On it.", undefined],
  ]);
  await r.execute({
    kind: "ack-answer",
    sessionId: id,
    answer: answers[1].end,
  });
  await settle();
  assert(!answerPending(record(r, id)));
  await r.host.stop();
});

Deno.test("an answer that ends on a question says so, for its reply box", async () => {
  const r = await rig();
  const id = await r.start("is the deploy out?");
  r.finish(id, "It went out at noon.\n\nShall I tell the team?");
  r.finish(id, "A watcher woke.");
  await settle();
  assertEquals(r.host.sessionOverview(id)!.answers?.at(-1)?.asks, true);
  await r.execute({ kind: "prompt", sessionId: id, text: "what changed?" });
  r.finish(id, "Only the docs.");
  await settle();
  assertEquals(r.host.sessionOverview(id)!.answers?.at(-1)?.asks, undefined);
  await r.host.stop();
});

Deno.test("a message typed before answers accumulated acknowledges the answers before it", async () => {
  const r = await baseRig();
  const id = await r.start("first question?");
  r.finish(id, "First answer.");
  await settle();
  await r.execute({ kind: "prompt", sessionId: id, text: "second?" });
  await settle();
  r.finish(id, "Second answer.");
  await settle();
  assertEquals(
    r.host.sessionOverview(id)!.answers?.map((each) => each.text),
    ["Second answer."],
  );
  await r.host.stop();
});

Deno.test("past answers page back to the first, acknowledged or not", async () => {
  const r = await rig();
  const id = await r.start("first?");
  r.finish(id, "One.");
  await settle();
  // Two messages within one turn: one entry, both asked.
  await r.execute({ kind: "prompt", sessionId: id, text: "second?" });
  await r.execute({ kind: "prompt", sessionId: id, text: "and third?" });
  await settle();
  r.finish(id, "Two and three.");
  r.finish(id, "A watcher woke.");
  await settle();
  const ends = r.host.sessionOverview(id)!.answers!.map((each) => each.end);
  await r.execute({ kind: "ack-answer", sessionId: id, answer: ends[0] });
  await settle();
  assertEquals(r.host.sessionOverview(id)!.answered, 2);
  const page = r.host.answerHistory(id)!;
  assertEquals(page.total, 2);
  assertEquals(page.offset, 0);
  assertEquals(
    page.entries.map((each) => [each.asked, each.text, each.open ?? false]),
    [
      [["first?"], "One.", false],
      [["second?", "and third?"], "Two and three.", true],
    ],
  );
  // Paging: the newest one, then the one before it.
  const newest = r.host.answerHistory(id, undefined, 1)!;
  assertEquals(newest.offset, 1);
  assertEquals(newest.entries.map((each) => each.text), ["Two and three."]);
  const older = r.host.answerHistory(id, newest.entries[0].end, 1)!;
  assertEquals(older.offset, 0);
  assertEquals(older.entries.map((each) => each.text), ["One."]);
  assertEquals(r.host.answerHistory("no-such-session"), undefined);
  await r.host.stop();
});

Deno.test("with every answer acknowledged, the way to past answers stays", async () => {
  const r = await rig();
  const id = await r.start("a question?");
  r.finish(id, "The answer.");
  await settle();
  const end = r.host.sessionOverview(id)!.answers![0].end;
  await r.execute({ kind: "ack-answer", sessionId: id, answer: end });
  await settle();
  const overview = r.host.sessionOverview(id)!;
  assertEquals(overview.answers, undefined);
  assertEquals(overview.answered, 1);
  assert(
    overviewLayout(overview, null, null, "idle").sections.includes("answer"),
  );
  await r.host.stop();
});

Deno.test("an answer from before unread answers were kept folds away at the age cap", async () => {
  const r = await rig();
  // Before `UNREAD_KEPT_SINCE`: the old rule, so its backlog stays cleared.
  r.clock.now = Date.parse("2026-12-25T00:00:00Z");
  const id = await r.start("is it red?");
  r.finish(id, "No, green.");
  await settle();
  assertEquals(r.host.sessionOverview(id)!.answers?.length, 1);
  // Half a day on, never acknowledged: no longer open, nor in Needs you.
  r.clock.now += 12 * 60 * 60 * 1000 + 1;
  assertEquals(r.host.sessionOverview(id)!.answers, undefined);
  assertEquals(record(r, id).phase?.answer, undefined);
  // Still in the past answers, not acknowledged but folded.
  const page = r.host.answerHistory(id)!;
  assertEquals(page.entries.map((each) => each.text), ["No, green."]);
  await r.host.stop();
});

Deno.test("an answer the user has not read does not expire", async () => {
  const r = await rig();
  const id = await r.start("is it red?");
  r.finish(id, "No, green.");
  await settle();
  r.clock.now += 3 * 24 * 60 * 60 * 1000;
  assertEquals(
    r.host.sessionOverview(id)!.answers?.map((each) => each.text),
    ["No, green."],
  );
  await r.host.stop();
});

Deno.test("a turn end of no turn answers nothing: the turn that runs does", async () => {
  const r = await rig();
  const id = await r.start("warm up");
  r.finish(id, "Ready.");
  await settle();
  // Asked to be told, the agent resumes and ends at once, having run no
  // turn, and the user asks again before the real turn.
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "what happened?",
    flagged: true,
  });
  await settle();
  r.driver.emit(id, { type: "result", subtype: "success", num_turns: 0 });
  await settle();
  assert(!record(r, id).phase?.answer?.flagged);
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "is it done?",
    flagged: true,
  });
  await settle();
  r.finish(id, "Yes, it landed.");
  await settle();
  const answers = r.host.sessionOverview(id)!.answers!;
  // The warm-up's, then one answer to both questions.
  assertEquals(answers.length, 2);
  assertEquals(answers[1].asked, "what happened? · is it done?");
  assert(answerPending(record(r, id)));
  // One acknowledgement clears it: no wordless answer is left behind,
  // flagged, to keep the row in Needs you.
  const acked = await r.execute({
    kind: "ack-answer",
    sessionId: id,
    answer: answers[1].end,
  });
  assertEquals(acked.status, "succeeded", JSON.stringify(acked));
  await settle();
  assert(!record(r, id).phase?.answer?.flagged);
  assert(!answerPending(record(r, id)));
  await r.host.stop();
});
