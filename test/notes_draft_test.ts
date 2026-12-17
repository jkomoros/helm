import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { cwd, rig, settle } from "./bus-rig.ts";
import { draftChanged, markOrder } from "../src/client/overview-model.ts";
import type { OverviewMark } from "../src/host/types.ts";

/** A rig whose repository holds notes, or code. */
async function notesRig(notes = true) {
  const r = await rig(notes ? { repos: { [cwd]: { kind: "notes" } } } : {});
  const id = await r.start();
  const row = () => r.host.listSessions().find((s) => s.id === id)!;
  return { ...r, id, row };
}

Deno.test("a notes session's agent is told to keep a living draft; code is not", async () => {
  for (const notes of [true, false]) {
    const r = await notesRig(notes);
    const start = r.driver.calls.find((c) => c.method === "startSession")!;
    const instructions =
      (start as { input: { instructions?: string } }).input.instructions ??
        "";
    assertEquals(
      instructions.includes('mark_message("draft")'),
      notes,
      instructions.slice(-400),
    );
    await r.host.stop();
  }
});

Deno.test("a notes draft versions, and is never Needs you", async () => {
  const r = await notesRig();
  await r.driver.tool(r.id, "mark_message", { label: "draft" });
  r.finish(r.id, "## Current thinking\n\nA.\n\n## Open questions\n\n- B?");
  await settle();
  await r.execute({ kind: "prompt", sessionId: r.id, text: "more" });
  await r.driver.tool(r.id, "mark_message", { label: "draft" });
  r.finish(r.id, "## Current thinking\n\nC.\n\n## Open questions\n\n- D?");
  await settle();
  const [draft] = r.host.sessionOverview(r.id)!.marks;
  assertEquals(draft.label, "draft");
  assertEquals(draft.version, 2);
  assertStringIncludes(draft.previous!.text, "A.");
  assertEquals(draft.decision, null);
  // Its question is a riff's, not the user's to owe: unread, not Needs you.
  const row = r.row();
  assertEquals(row.asks, false);
  assertEquals(row.unread, true);
  await r.host.stop();
});

Deno.test("a plain question is Needs you in code, not in notes", async () => {
  for (const notes of [true, false]) {
    const r = await notesRig(notes);
    r.finish(r.id, "Here is a thought. What do you think?");
    await settle();
    assertEquals(r.row().asks, !notes, `notes: ${notes}`);
    assertEquals(r.row().unread, true);
    // A go guessed from its words is quiet in notes too.
    await r.execute({ kind: "prompt", sessionId: r.id, text: "hm" });
    r.finish(r.id, "Ready to publish. That needs your go.");
    await settle();
    assertEquals(r.row().asks, !notes, `go, notes: ${notes}`);
    await r.host.stop();
  }
});

Deno.test("an explicit ask is still Needs you in notes", async () => {
  const r = await notesRig();
  const call = await r.driver.tool(r.id, "waiting_on_user", {
    action: "Sign in to the wiki",
  });
  assertEquals(call.isError, false, call.text);
  r.finish(r.id, "Over to you. What do you think?");
  await settle();
  assertEquals(r.row().asks, true);
  assertEquals(r.row().awaits?.kind, "action");
  await r.execute({ kind: "prompt", sessionId: r.id, text: "done" });
  const approval = await r.driver.tool(r.id, "request_approval", {
    act: "Publish the essay",
  });
  assertEquals(approval.isError, false, approval.text);
  r.finish(r.id, "Waiting.");
  await settle();
  assertEquals(r.row().asks, true);
  await r.host.stop();
});

Deno.test("a notes pitch asks until the agent's next turn, then folds", async () => {
  const r = await notesRig();
  await r.driver.tool(r.id, "mark_message", { label: "pitch" });
  r.finish(r.id, "Pick A over B.");
  await settle();
  assertEquals(r.row().asks, true);
  assertEquals(r.row().awaits?.kind, "pitch");
  assertEquals(r.row().phase?.pitch?.version, 1);
  // The riff moves on, by a message from elsewhere: the pitch is history.
  r.finish(r.id, "Meanwhile, another angle.");
  await settle();
  assertEquals(r.row().asks, false);
  // Nor does its row's chip ask for it.
  assertEquals(r.row().phase?.pitch, undefined);
  const pitch = r.host.sessionOverview(r.id)!.marks[0];
  assertEquals(pitch.turnsAgo, 1);
  const [entry] = markOrder([pitch], Date.now(), true);
  assert(entry.settled);
  // In a code session the same pitch stays on top, open.
  assertEquals(markOrder([pitch], Date.now(), false)[0].settled, false);
  await r.host.stop();
});

const mark = (over: Partial<OverviewMark>): OverviewMark => ({
  seq: 1,
  label: "draft",
  version: 1,
  text: "x",
  author: "agent",
  origin: "agent",
  source: null,
  at: new Date(0).toISOString(),
  turnsAgo: 0,
  previous: null,
  decision: null,
  reviews: [],
  reviewedBefore: null,
  ...over,
});

Deno.test("markOrder leads with a notes draft, which never ages out", () => {
  const draft = mark({ seq: 1, turnsAgo: 40, repliedSince: true });
  const report = mark({ seq: 2, label: "report" });
  const notes = markOrder([report, draft], Date.now(), true);
  assertEquals(notes.map((each) => each.mark.label), ["draft", "report"]);
  assertEquals(notes[0].settled, false);
  // Elsewhere a draft is a label like any other, and ages out.
  const code = markOrder([report, draft], Date.now(), false);
  assertEquals(code.find((each) => each.mark.label === "draft")!.settled, true);
});

Deno.test("draftChanged says so once a newer version is seen", () => {
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  };
  // Never looked: nothing to compare with.
  assertEquals(draftChanged("s-test", 5, storage), false);
  assertEquals(draftChanged("s-test", 5, storage), false);
  // A newer version: changed, and it stays so while it is on screen.
  assertEquals(draftChanged("s-test", 9, storage), true);
  assertEquals(draftChanged("s-test", 9, storage), true);
  assertEquals(saved.get("helm.draft-seen:s-test"), "9");
});
