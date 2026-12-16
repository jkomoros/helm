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
  assertEquals(current.reviews[0].state, "running");
  r.finish(reviewer, "Two holes: the restart and the move.\nDetails.");
  await settle();
  const done = card(r, lead).reviews[0];
  assertEquals(done.state, "done");
  assertStringIncludes(done.report!.text, "Two holes");
  await r.host.stop();
});

Deno.test("a spawn that reviews a label with no mark is refused", async () => {
  const r = await rig();
  const lead = await r.start();
  const before = r.store.listSessions().length;
  const none = await r.driver.tool(lead, "spawn_session", {
    prompt: "attack it",
    reviews: "pitch",
  });
  assert(none.isError);
  assertStringIncludes(none.text, "Mark it first");
  // Asked for in this very turn, not settled yet: refused too, not pinned
  // to the version it is about to replace.
  await r.driver.tool(lead, "mark_message", { label: "plan" });
  const pending = await r.driver.tool(lead, "spawn_session", {
    prompt: "attack it",
    reviews: "plan",
  });
  assert(pending.isError);
  assertStringIncludes(pending.text, "settles only when this turn ends");
  // An unmarked label has nothing to review either.
  r.finish(lead, "The plan.");
  await settle();
  await r.execute({ kind: "prompt", sessionId: lead, text: "go on" });
  const seq = card(r, lead, "plan").seq;
  await r.execute({
    kind: "mark-message",
    sessionId: lead,
    label: "plan",
    op: "unmark",
    seq,
  });
  const unmarked = await r.driver.tool(lead, "spawn_session", {
    prompt: "attack it",
    reviews: "plan",
  });
  assert(unmarked.isError, unmarked.text);
  assertEquals(r.store.listSessions().length, before);
  await r.host.stop();
});

Deno.test("reviews are grouped per version, and a re-mark shows the earlier ones", async () => {
  const r = await rig();
  const lead = await r.start();
  await pitch(r, lead, "Pitch one.");
  const a = await r.spawn(lead, { reviews: "pitch" });
  await pitch(r, lead, "Pitch two.");
  const b = await r.spawn(lead, { reviews: "pitch" });
  const c = await r.spawn(lead, { reviews: "pitch" });
  // One spawned without `reviews` is no reviewer.
  await r.spawn(lead, {});
  await settle();
  const v2 = card(r, lead);
  assertEquals(v2.version, 2);
  assertEquals(v2.reviews.map((each) => each.sessionId), [b, c]);
  assertEquals(v2.reviewedBefore, { version: 1, count: 1 });
  await pitch(r, lead, "Pitch three.");
  const v3 = card(r, lead);
  assertEquals(v3.version, 3);
  assertEquals(v3.reviews, []);
  assertEquals(v3.reviewedBefore, { version: 2, count: 2 });
  assert(a);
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
  // v1's archived reviewer counts for nothing earlier either.
  assertEquals(card(r, lead).reviewedBefore, { version: 1, count: 1 });
  await r.execute({ kind: "archive", sessionId: b, archived: true });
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

Deno.test("an unsettled request under a newer mark of the user's still refuses", async () => {
  const r = await rig();
  const lead = await r.start();
  await r.driver.tool(lead, "mark_message", { label: "pitch" });
  // The user marks the opening prompt as the pitch, mid-turn.
  const prompt = r.host.eventsAfter(lead, 0).find((event) =>
    event.kind === "helm.prompt"
  )!;
  const marked = await r.execute({
    kind: "mark-message",
    sessionId: lead,
    label: "pitch",
    op: "mark",
    seq: prompt.seq,
  });
  assertEquals(marked.status, "succeeded", JSON.stringify(marked));
  const call = await r.driver.tool(lead, "spawn_session", {
    prompt: "attack it",
    reviews: "pitch",
  });
  assert(call.isError);
  assertStringIncludes(call.text, "settles only when this turn ends");
  await r.host.stop();
});
