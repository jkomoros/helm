import { assert, assertEquals, assertRejects } from "@std/assert";
import { Store } from "../src/host/store.ts";
import type { OverviewMark } from "../src/host/types.ts";
import { markOrder, settledLine } from "../src/client/overview-model.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const PLAN = "The plan:\n\n1. Read\n2. Write\n3. Land";

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const card = (r: Rig, id: string, label: string) =>
  r.host.sessionOverview(id)!.marks.find((mark) => mark.label === label);

const dismiss = (
  r: Rig,
  sessionId: string,
  mark: number,
  dismissed = true,
  issuedBy = "alice",
) =>
  r.host.execute({
    id: crypto.randomUUID(),
    issuedBy,
    kind: "dismiss-mark",
    sessionId,
    mark,
    dismissed,
  } as never);

function mark(
  seq: number,
  label: string,
  decision: OverviewMark["decision"] = null,
): OverviewMark {
  return {
    seq,
    label,
    version: 1,
    text: label,
    author: "agent",
    origin: "agent",
    source: null,
    at: "",
    turnsAgo: 0,
    previous: null,
    decision,
    reviews: [],
    reviewedBefore: null,
  };
}

Deno.test("decided marks fold to one line and sort below the open ones", () => {
  const order = markOrder([
    mark(9, "report"),
    mark(8, "pitch", { verdict: "revise", at: "", turnsAgo: 2 }),
    mark(7, "plan", { verdict: "approve", at: "" }),
    mark(6, "done-when"),
  ]);
  assertEquals(
    order.map((each) => [each.mark.label, each.settled]),
    [["report", false], ["done-when", false], ["pitch", true], [
      "plan",
      true,
    ]],
  );
  assertEquals(
    settledLine(order[2].mark),
    "pitch v1 · you pushed back · 2 turns ago",
  );
  assertEquals(settledLine(order[3].mark), "plan v1 · approved ✓");
  assertEquals(
    settledLine(mark(1, "pitch", { verdict: "revise", at: "", turnsAgo: 0 })),
    "pitch v1 · you pushed back · just now",
  );
  // An open pitch still leads.
  assertEquals(
    markOrder([mark(2, "plan"), mark(1, "pitch")]).map((each) =>
      each.mark.label
    ),
    ["pitch", "plan"],
  );
});

Deno.test("a push back counts the turns since it", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "The pitch.");
  await settle();
  const pitch = card(r, id, "pitch")!;
  await r.execute({
    kind: "decide",
    sessionId: id,
    mark: pitch.seq,
    verdict: "revise",
  });
  assertEquals(card(r, id, "pitch")!.decision?.turnsAgo, 0);
  await r.execute({ kind: "prompt", sessionId: id, text: "no" });
  r.finish(id, "Thinking it over.");
  await settle();
  assertEquals(card(r, id, "pitch")!.decision?.turnsAgo, 1);
  await r.host.stop();
});

Deno.test("a dismissed pitch leaves the overview and Needs you; Undo restores it", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "The pitch: shall I?");
  await settle();
  assertEquals(record(r, id).awaits?.kind, "pitch");
  const reviewer = await r.spawn(id, { reviews: "pitch" });
  await settle();
  const pitch = card(r, id, "pitch")!;
  assertEquals(pitch.reviews.map((each) => each.sessionId), [reviewer]);

  const done = await dismiss(r, id, pitch.seq);
  assertEquals(done.status, "succeeded", JSON.stringify(done));
  assertEquals(card(r, id, "pitch"), undefined);
  // Still findable, under "N earlier", to be put back.
  assertEquals(
    r.host.sessionOverview(id)!.dismissed?.map((each) => each.seq),
    [pitch.seq],
  );
  // "Pitch to approve" is gone with it, and the question it ended on.
  assertEquals(record(r, id).asks, false);
  assertEquals(record(r, id).awaits, undefined);
  // The agent is told nothing: no prompt of helm's was written.
  assertEquals(
    r.host.eventsAfter(id, pitch.seq).filter((event) =>
      event.kind === "helm.prompt"
    ),
    [],
  );

  const undone = await dismiss(r, id, pitch.seq, false);
  assertEquals(undone.status, "succeeded");
  const back = card(r, id, "pitch")!;
  assertEquals(r.host.sessionOverview(id)!.dismissed, []);
  assertEquals(back.seq, pitch.seq);
  assertEquals(back.version, 1);
  assertEquals(back.reviews.map((each) => each.sessionId), [reviewer]);
  assertEquals(record(r, id).awaits?.kind, "pitch");
  await r.host.stop();
});

Deno.test("a dismissed plan's progress goes with it, and the agent's still lands", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "mark_message", { label: "plan" });
  r.finish(id, PLAN);
  await settle();
  const plan = card(r, id, "plan")!;
  await dismiss(r, id, plan.seq);
  assertEquals(card(r, id, "plan"), undefined);
  // Dismissing is the user's view: the agent's mark is still current.
  const said = await r.driver.tool(id, "mark_progress", {
    label: "plan",
    done: [1],
  });
  assertEquals(said.isError, false, said.text);
  await dismiss(r, id, plan.seq, false);
  assertEquals(card(r, id, "plan")!.progress?.done, 1);
  // A new version shows again, whole.
  await dismiss(r, id, plan.seq);
  await r.execute({ kind: "prompt", sessionId: id, text: "again" });
  await r.driver.tool(id, "mark_message", { label: "plan" });
  r.finish(id, PLAN + "\n4. Deploy");
  await settle();
  assertEquals(card(r, id, "plan")!.version, 2);
  await r.host.stop();
});

Deno.test("a descendant's dismissed pitch leaves the parent's Needs you", async () => {
  const r = await rig();
  const lead = await r.start();
  const child = await r.spawn(lead);
  await r.driver.tool(child, "mark_message", { label: "pitch" });
  r.finish(child, "Child's pitch.");
  await settle();
  const needs = () =>
    r.host.sessionOverview(lead)!.needs.filter((need) =>
      need.kind === "decide"
    );
  assertEquals(needs().length, 1);
  await dismiss(r, child, card(r, child, "pitch")!.seq);
  assertEquals(needs(), []);
  await r.host.stop();
});

Deno.test("only the user dismisses, and only a mark", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "The pitch.");
  await settle();
  const pitch = card(r, id, "pitch")!;
  for (const by of ["helm", `session:${id}`, "session:other"]) {
    const refused = await dismiss(r, id, pitch.seq, true, by);
    assertEquals(refused.error?.code, "not-the-user", by);
    const restored = await dismiss(r, id, pitch.seq, false, by);
    assertEquals(restored.error?.code, "not-the-user", by);
  }
  assert(card(r, id, "pitch"));
  // Not a turn end, nor another session's mark.
  const other = await r.start();
  assertEquals((await dismiss(r, other, pitch.seq)).error?.code, "no-mark");
  assertEquals(
    (await dismiss(r, id, r.host.sessionOverview(id)!.latest!.seq)).error
      ?.code,
    "no-mark",
  );
  // No bus tool reaches it.
  await assertRejects(
    () => r.driver.tool(id, "dismiss_mark", { label: "pitch" }),
    Error,
    "has no tool dismiss_mark",
  );
  assert(card(r, id, "pitch"));
  await r.host.stop();
});

Deno.test("a dismissal survives a restart, and so does its undo", async () => {
  const store = new Store(":memory:");
  const first = await rig({ store });
  const id = await first.start();
  await first.driver.tool(id, "mark_message", { label: "pitch" });
  first.finish(id, "The pitch.");
  await first.driver.tool(id, "mark_message", { label: "report" });
  await settle();
  const pitch = card(first, id, "pitch")!;
  await dismiss(first, id, pitch.seq);
  await first.host.stop();

  const second = await rig({ store });
  assertEquals(card(second, id, "pitch"), undefined);
  assertEquals(record(second, id).asks, false);
  await dismiss(second, id, pitch.seq, false);
  await second.host.stop();

  const third = await rig({ store });
  assertEquals(card(third, id, "pitch")?.seq, pitch.seq);
  assertEquals(record(third, id).awaits?.kind, "pitch");
  await third.host.stop();
});

Deno.test("approving a dismissed pitch still tells the agent its version", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "The pitch.");
  await settle();
  const pitch = card(r, id, "pitch")!;
  await dismiss(r, id, pitch.seq);
  await r.execute({
    kind: "decide",
    sessionId: id,
    mark: pitch.seq,
    verdict: "approve",
  });
  const note = r.host.eventsAfter(id, pitch.seq).find((event) =>
    event.kind === "helm.prompt"
  );
  assertEquals(
    note?.text,
    "[From helm, not the user] The user approved your pitch v1.",
  );
  await r.host.stop();
});
