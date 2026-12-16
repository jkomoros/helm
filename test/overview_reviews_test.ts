import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Store } from "../src/host/store.ts";
import type { BusSent, HostNotification } from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

/** The lead marks its turn's final message `label`. */
async function pitch(r: Rig, id: string, text: string, label = "pitch") {
  const call = await r.driver.tool(id, "mark_message", { label });
  assertEquals(call.isError, false, call.text);
  r.finish(id, text);
  await settle();
  // A later turn, as an agent starts reviewers after its pitch.
  await r.execute({ kind: "prompt", sessionId: id, text: "go on" });
}

const card = (r: Rig, id: string, label = "pitch") =>
  r.host.sessionOverview(id)!.marks.find((mark) => mark.label === label)!;

Deno.test("a spawn with reviews resolves to the current mark's version", async () => {
  const r = await rig();
  const lead = await r.start();
  await pitch(r, lead, "Pitch one.");
  await pitch(r, lead, "Pitch two.");
  const reviewer = await r.spawn(lead, { name: "attack", reviews: "Pitch" });
  await settle();
  const sent = r.host.eventsAfter(lead, 0).findLast((event) =>
    event.kind === "helm.bus.sent"
  )!.native as BusSent;
  const current = card(r, lead);
  assertEquals(sent.reviews, {
    label: "pitch",
    mark: current.seq,
    version: 2,
  });
  assertEquals(current.reviews.map((each) => each.sessionId), [reviewer]);
  assertEquals(current.reviews[0].when, "since");
  assertEquals(current.reviews[0].state, "running");
  r.finish(reviewer, "Two holes: the restart and the move.\nDetails.");
  await settle();
  const done = card(r, lead).reviews[0];
  assertEquals(done.state, "done");
  assertStringIncludes(done.report!.text, "Two holes");
  await r.host.stop();
});

Deno.test("an archived reviewer is left out, a detached one still counts", async () => {
  const r = await rig();
  const lead = await r.start();
  await pitch(r, lead, "Pitch one.");
  const a = await r.spawn(lead, { reviews: "pitch" });
  const b = await r.spawn(lead, { reviews: "pitch" });
  await settle();
  r.finish(a, "Fine.");
  r.finish(b, "Broken.");
  await settle();
  // The lead rests, so the notice of the detach is not mid-turn.
  r.finish(lead, "Read them.");
  await settle();
  await r.execute({ kind: "archive", sessionId: a, archived: true });
  await r.execute({ kind: "detach-session", sessionId: b });
  const now = card(r, lead);
  assertEquals(now.reviews.map((each) => each.sessionId), [b]);
  await settle();
  r.finish(lead, "Noted.");
  await settle();
  await r.execute({ kind: "prompt", sessionId: lead, text: "revise" });
  await pitch(r, lead, "Pitch two.");
  // Spawned after v1, they informed v2; the archived one counts for nothing.
  assertEquals(
    card(r, lead).reviews.map((each) => [each.sessionId, each.when]),
    [[b, "before"]],
  );
  await r.execute({ kind: "archive", sessionId: b, archived: true });
  assertEquals(card(r, lead).reviews, []);
  assertEquals(card(r, lead).reviewedBefore, null);
  await r.host.stop();
});

Deno.test("a review spawned before a restart is still counted", async () => {
  const store = new Store(":memory:");
  const first = await rig({ store });
  const lead = await first.start();
  await pitch(first, lead, "Pitch one.");
  const reviewer = await first.spawn(lead, { reviews: "pitch" });
  await settle();
  first.finish(reviewer, "Holds up.");
  await settle();
  await first.host.stop();
  const second = await rig({ store });
  const after = card(second, lead);
  assertEquals(after.reviews.map((each) => each.sessionId), [reviewer]);
  assertEquals(after.reviews[0].state, "done");
  assertEquals(after.reviews[0].report?.text, "Holds up.");
  await second.host.stop();
});

Deno.test("a detached reviewer's change still tells the reviewed overview", async () => {
  const r = await rig();
  const lead = await r.start();
  await pitch(r, lead, "Pitch one.");
  const reviewer = await r.spawn(lead, { reviews: "pitch" });
  await settle();
  r.finish(lead, "Waiting on the review.");
  await settle();
  await r.execute({ kind: "detach-session", sessionId: reviewer });
  await settle();
  assertEquals(card(r, lead).reviews[0].state, "running");
  const notes: HostNotification[] = [];
  r.host.subscribe((note) => notes.push(note));
  r.finish(reviewer, "Done.");
  await settle();
  assert(
    notes.some((note) =>
      note.type === "overview" && note.sessionIds.includes(lead)
    ),
  );
  assertEquals(card(r, lead).reviews[0].state, "idle");
  await r.host.stop();
});

Deno.test("a review of a draft is never refused, and informs the first mark", async () => {
  const r = await rig();
  const lead = await r.start();
  // No mark yet, and one asked for in this very turn: neither refuses.
  const early = await r.spawn(lead, { reviews: "pitch" });
  await r.driver.tool(lead, "mark_message", { label: "pitch" });
  const pending = await r.spawn(lead, { reviews: "pitch" });
  const sent = r.host.eventsAfter(lead, 0).filter((event) =>
    event.kind === "helm.bus.sent" &&
    (event.native as BusSent).type === "spawn"
  ).map((event) => (event.native as BusSent).reviews);
  assertEquals(sent, [{ label: "pitch", version: 0 }, {
    label: "pitch",
    version: 0,
  }]);
  // A label never marked shows nowhere.
  await r.spawn(lead, { reviews: "plan" });
  r.finish(lead, "Pitch one.");
  await settle();
  const v1 = card(r, lead);
  assertEquals(v1.version, 1);
  assertEquals(
    v1.reviews.map((each) => [each.sessionId, each.when]),
    [[early, "before"], [pending, "before"]],
  );
  assertEquals(r.host.sessionOverview(lead)!.marks.length, 1);
  await r.host.stop();
});

Deno.test("reviews bind by order: before v3, since v3, and not reviewed since", async () => {
  const r = await rig();
  const lead = await r.start();
  await pitch(r, lead, "Pitch one.");
  // After v1: of the draft that became v2.
  const a = await r.spawn(lead, { reviews: "pitch" });
  await pitch(r, lead, "Pitch two.");
  // After v2, while v2 is current: since v2.
  const b = await r.spawn(lead, { reviews: "pitch" });
  const c = await r.spawn(lead, { reviews: "pitch" });
  // One spawned without `reviews` is no reviewer.
  const plain = await r.spawn(lead, {});
  await settle();
  r.finish(plain, "Done.");
  r.finish(a, "Holds.");
  await settle();
  const v2 = card(r, lead);
  assertEquals(v2.version, 2);
  assertEquals(
    v2.reviews.map((each) => [each.sessionId, each.when]),
    [[a, "before"], [b, "since"], [c, "since"]],
  );
  // v3 is marked: b and c informed it.
  await pitch(r, lead, "Pitch three.");
  const d = await r.spawn(lead, { reviews: "pitch" });
  const v3 = card(r, lead);
  assertEquals(v3.version, 3);
  assertEquals(
    v3.reviews.map((each) => [each.sessionId, each.when]),
    [[b, "before"], [c, "before"], [d, "since"]],
  );
  assertEquals(v3.reviewedBefore, null);
  // v4 takes d; v5 has none of its own, and v4 was the last reviewed.
  await pitch(r, lead, "Pitch four.");
  assertEquals(card(r, lead).reviews.map((each) => each.when), ["before"]);
  await pitch(r, lead, "Pitch five.");
  const v5 = card(r, lead);
  assertEquals(v5.reviews, []);
  assertEquals(v5.reviewedBefore, { version: 4, count: 1 });
  await r.host.stop();
});

Deno.test("a review shows on one card when labels only read alike", async () => {
  const r = await rig();
  const lead = await r.start();
  const prompt = r.host.eventsAfter(lead, 0).find((event) =>
    event.kind === "helm.prompt"
  )!;
  // The user's full-width label is kept as typed; the agent's is NFKC.
  await r.execute({
    kind: "mark-message",
    sessionId: lead,
    label: "ｐｉｔｃｈ",
    op: "mark",
    seq: prompt.seq,
  });
  await pitch(r, lead, "Pitch one.");
  const reviewer = await r.spawn(lead, { reviews: "pitch" });
  await settle();
  const cards = r.host.sessionOverview(lead)!.marks.filter((mark) =>
    mark.reviews.length > 0
  );
  assertEquals(cards.map((mark) => mark.label), ["pitch"]);
  assertEquals(cards[0].reviews[0].sessionId, reviewer);
  await r.host.stop();
});
