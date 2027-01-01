// What the agent said is the host's to choose for the overview, whole and
// in one place (docs/overview.md, "What the agent said"): every message of
// a turn, not its final one alone; what the user has not read stays; the
// page drops none of it.
import { assert, assertEquals } from "@std/assert";
import { rig as baseRig, settle } from "./bus-rig.ts";
import { claudeEvents } from "./fake-driver.ts";
import { overviewLayout } from "../src/client/overview-model.ts";

const rig = async () => {
  const r = await baseRig();
  r.clock.now = Date.parse("2027-01-01T00:00:00Z");
  return r;
};

const prompt = async (
  r: Awaited<ReturnType<typeof rig>>,
  id: string,
  text: string,
) => {
  const sent = await r.execute({ kind: "prompt", sessionId: id, text });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
};

Deno.test("an answer given before a tool call stays on the overview when the turn ends on a closing line", async () => {
  const r = await rig();
  const id = await r.start("could the check run locally?");
  const kind = await r.execute({
    kind: "set-session-kind",
    sessionId: id,
    sessionKind: "question",
  });
  assertEquals(kind.status, "succeeded", JSON.stringify(kind));
  // The turn answers, drafts a message for the user to send, and ends on a
  // line about the draft.
  r.driver.emit(
    id,
    claudeEvents.assistant("Half of it fits and half does not. Here is why."),
  );
  const drafted = await r.driver.tool(id, "ask_user_to_send", {
    to: "alice",
    via: "chat",
    message: "Could the check run locally?",
  });
  assertEquals(drafted.isError, false, drafted.text);
  r.finish(id, "The revised draft above is the one waiting for you to send.");
  await settle();
  const overview = r.host.sessionOverview(id)!;
  const answer = overview.answers!.at(-1)!;
  assertEquals(
    answer.text,
    "The revised draft above is the one waiting for you to send.",
  );
  assertEquals(answer.earlier?.map((each) => each.text), [
    "Half of it fits and half does not. Here is why.",
  ]);
  assertEquals(answer.asked, "could the check run locally?");
  // The page draws it: the answer's section is there, whatever else waits.
  const layout = overviewLayout(overview, null, null, "idle");
  assert(layout.sections.includes("answer"));
  // A follow-up starts a turn: the unread answer is still there, open.
  await prompt(r, id, "what is a finding?");
  r.driver.emit(id, claudeEvents.assistant("Looking."));
  await settle();
  const during = r.host.sessionOverview(id)!;
  assertEquals(during.answers?.map((each) => each.end), [answer.end]);
  assertEquals(during.replies?.map((each) => [each.text, each.running]), [
    ["Looking.", true],
  ]);
  await r.host.stop();
});

Deno.test("what a turn the user did not start said stays until they have read it", async () => {
  const r = await rig();
  const id = await r.start("watch the build");
  r.finish(id, "Watching.");
  await settle();
  const first = r.host.sessionOverview(id)!.answers![0];
  await r.execute({ kind: "ack-answer", sessionId: id, answer: first.end });
  // Two wakes, each saying something.
  r.finish(id, "The build broke on the lint step.");
  r.finish(id, "Still red.");
  await settle();
  let overview = r.host.sessionOverview(id)!;
  assertEquals(
    overview.replies?.map((each) => [each.text, each.unread]),
    [["The build broke on the lint step.", true], ["Still red.", true]],
  );
  // A turn that starts folds neither away.
  r.driver.emit(id, claudeEvents.assistant("Checking again."));
  await settle();
  overview = r.host.sessionOverview(id)!;
  const layout = overviewLayout(overview, null, null, "working");
  assertEquals(layout.replies.map((each) => each.text), [
    "The build broke on the lint step.",
    "Still red.",
    "Checking again.",
  ]);
  assertEquals(layout.previous, false);
  r.driver.emit(id, claudeEvents.result("Checking again."));
  await settle();
  // Reading the newest reads those before it; the newest stays, read.
  const newest = r.host.sessionOverview(id)!.replies!.at(-1)!;
  const before = r.host.eventsAfter(id, 0).length;
  const read = await r.execute({
    kind: "ack-answer",
    sessionId: id,
    answer: newest.end,
  });
  assertEquals(read.status, "succeeded", JSON.stringify(read));
  assertEquals(r.host.eventsAfter(id, 0).length, before, "nothing is logged");
  assertEquals(
    r.host.sessionOverview(id)!.replies?.map((each) => [
      each.text,
      each.unread,
    ]),
    [["Checking again.", undefined]],
  );
  // Only the user reads.
  r.finish(id, "Green now.");
  await settle();
  const end = r.host.sessionOverview(id)!.replies!.at(-1)!.end;
  await r.execute({
    kind: "ack-answer",
    sessionId: id,
    answer: end,
    issuedBy: "helm",
  });
  assertEquals(r.host.sessionOverview(id)!.replies?.at(-1)?.unread, true);
  // A message of theirs moves on from it.
  await prompt(r, id, "thanks");
  await settle();
  assertEquals(
    r.host.sessionOverview(id)!.replies?.map((each) => each.unread),
    [undefined],
  );
  await r.host.stop();
});

Deno.test("many unread turns are counted, not all sent, and a sub-agent's are its parent's to read", async () => {
  const r = await rig();
  const id = await r.start("watch");
  r.finish(id, "Watching.");
  for (let turn = 1; turn <= 7; turn++) r.finish(id, `Wake ${turn}.`);
  await settle();
  const overview = r.host.sessionOverview(id)!;
  assertEquals(overview.replies?.map((each) => each.text), [
    "Wake 4.",
    "Wake 5.",
    "Wake 6.",
    "Wake 7.",
  ]);
  assertEquals(overview.earlierUnread, 3);
  const child = await r.spawn(id);
  r.finish(child, "Part one done.");
  r.finish(child, "Part two done.");
  await settle();
  assertEquals(
    r.host.sessionOverview(child)!.replies?.map((each) => [
      each.text,
      each.unread,
    ]),
    [["Part two done.", undefined]],
  );
  await r.host.stop();
});

Deno.test("the page adds the message streaming in to what the running turn has said", () => {
  const overview = {
    sessionId: "s",
    status: { status: "working", activity: null, working: [], counts: {} },
    marks: [],
    latest: null,
    replies: [
      {
        end: 0,
        seq: 12,
        text: "First part.",
        at: "",
        turnsAgo: 0,
        running: true,
      },
    ],
    members: [],
    needs: [],
    assumptions: [],
    goal: null,
  } as unknown as Parameters<typeof overviewLayout>[0];
  const layout = overviewLayout(
    overview,
    { text: "Second pa", seq: 0, streaming: true },
    null,
    "working",
  );
  assertEquals(layout.replies.length, 1);
  assertEquals(layout.replies[0].text, "Second pa");
  assertEquals(layout.replies[0].earlier, [{ seq: 12, text: "First part." }]);
});

Deno.test("an answer kept on screen once seen is drawn once, not again as the newest reply", async () => {
  const r = await rig();
  const id = await r.start("how do I try it out?");
  const kind = await r.execute({
    kind: "set-session-kind",
    sessionId: id,
    sessionKind: "question",
  });
  assertEquals(kind.status, "succeeded", JSON.stringify(kind));
  r.finish(id, "There are two ways.\n\nWant me to set up the first one?");
  await settle();
  const answer = r.host.sessionOverview(id)!.answers![0];
  assertEquals(answer.asks, true);
  // Seen on screen for a few seconds, the page acknowledges it and keeps
  // its card, marked seen, until the user leaves.
  const acked = await r.execute({
    kind: "ack-answer",
    sessionId: id,
    answer: answer.end,
  });
  assertEquals(acked.status, "succeeded", JSON.stringify(acked));
  const overview = r.host.sessionOverview(id)!;
  assertEquals(overview.answers, undefined);
  // The host still shows the newest turn's words, now as a reply.
  assertEquals(overview.replies?.map((each) => each.end), [answer.end]);
  // With the seen card put back, as the page does, the turn is drawn once.
  const layout = overviewLayout(
    { ...overview, answers: [answer] },
    null,
    null,
    "idle",
  );
  assertEquals(layout.replies, []);
  assert(layout.sections.includes("answer"));
  assert(!layout.sections.includes("reply"));
  // Once the user leaves and the seen card goes, the reply shows it.
  const gone = overviewLayout(overview, null, null, "idle");
  assertEquals(gone.replies.map((each) => each.end), [answer.end]);
  await r.host.stop();
});
