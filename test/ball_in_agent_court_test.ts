/**
 * While the user's newest message to a session is after its standing ask,
 * and its agent has not yet ended a turn that answers it, the ball is in the
 * agent's court: the ask stays on its page but counts in no Needs you. Once
 * that turn ends, what still stands counts again. Approve cards keep
 * counting. See `asksOfYou` in src/shared/attention.ts.
 */
import { assertEquals } from "@std/assert";
import {
  asksOfYou,
  waitingCount,
  waitsOnYou,
} from "../src/shared/attention.ts";
import { needsFor } from "../src/host/needs.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

/** Whether it counts in Needs you, on the host's list and the page's. */
const counts = (r: Rig, id: string) => {
  const session = record(r, id);
  const listed = needsFor(r.host.listSessions(), []).some((item) =>
    item.sessionId === id
  );
  const waits = waitsOnYou(session, 0);
  assertEquals(listed, waits, "the host's list and the page agree");
  return waits;
};

async function pitched(r: Rig): Promise<string> {
  const id = await r.start();
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "The problem, the design, and why it lasts.");
  await settle();
  return id;
}

Deno.test("a pitch leaves Needs you while its agent answers the user, and comes back", async () => {
  const r = await rig();
  const id = await pitched(r);
  assertEquals(counts(r, id), true);
  await r.execute({ kind: "prompt", sessionId: id, text: "why not B?" });
  await settle();
  assertEquals(typeof record(r, id).answering, "number");
  assertEquals(record(r, id).asks, true, "its page still shows the pitch");
  assertEquals(counts(r, id), false);
  assertEquals(waitingCount([record(r, id)], () => 0), 0);
  r.finish(id, "B costs more for the same result.");
  await settle();
  assertEquals(record(r, id).answering, undefined);
  assertEquals(record(r, id).awaits?.kind, "pitch");
  assertEquals(counts(r, id), true);
  assertEquals(waitingCount([record(r, id)], () => 0), 1);
  await r.host.stop();
});

Deno.test("a pitch amended in the answer is the one that counts", async () => {
  const r = await rig();
  const id = await pitched(r);
  const first = record(r, id).awaits;
  await r.execute({ kind: "prompt", sessionId: id, text: "tighter" });
  await settle();
  assertEquals(counts(r, id), false);
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  await settle();
  // Marked mid-turn: still its turn, so still not counted.
  assertEquals(counts(r, id), false);
  r.finish(id, "Tighter pitch.");
  await settle();
  const now = record(r, id).awaits;
  assertEquals(now?.kind, "pitch");
  assertEquals(
    now?.kind === "pitch" && first?.kind === "pitch" && now.mark > first.mark,
    true,
  );
  assertEquals(counts(r, id), true);
  await r.host.stop();
});

Deno.test("a turn that ends in error gives the ask back to the user", async () => {
  const r = await rig();
  const id = await pitched(r);
  await r.execute({ kind: "prompt", sessionId: id, text: "why not B?" });
  await settle();
  assertEquals(counts(r, id), false);
  r.driver.emit(id, {
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
  });
  await settle();
  assertEquals(record(r, id).answering, undefined);
  assertEquals(counts(r, id), true);
  await r.host.stop();
});

Deno.test("a decision card waits on the answer; an Approve card still counts", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_decision", {
    id: "store",
    decision: "Which store should the archive move to?",
    why: "The archive outgrew its table, and the move must be settled " +
      "before the next release cuts.",
    options: [
      { label: "Move to the blob store", means: "Cheap; slower reads." },
      { label: "Keep it in the table", means: "No work; it keeps growing." },
    ],
  });
  await r.driver.tool(id, "request_approval", { act: "Merge PR #12" });
  r.finish(id, "Both are on their cards.");
  await settle();
  assertEquals(record(r, id).approvals?.length, 2);
  assertEquals(waitingCount([record(r, id)], () => 0), 2);
  await r.execute({ kind: "prompt", sessionId: id, text: "what is #12?" });
  await settle();
  const answering = record(r, id);
  assertEquals(typeof answering.answering, "number");
  assertEquals(counts(r, id), true, "the Approve card still waits on them");
  assertEquals(waitingCount([answering], () => 0), 1);
  const seen = asksOfYou(answering);
  assertEquals(seen.approvals?.map((each) => each.approve.act), [
    "Merge PR #12",
  ]);
  const items = needsFor([answering], []).filter((item) =>
    item.kind === "approval"
  );
  assertEquals(items.map((item) => item.title), ["Merge PR #12"]);
  r.finish(id, "#12 is the archive move.");
  await settle();
  assertEquals(waitingCount([record(r, id)], () => 0), 2);
  await r.host.stop();
});

Deno.test("a card asked while answering the user counts at once", async () => {
  const r = await rig();
  const id = await pitched(r);
  await r.execute({ kind: "prompt", sessionId: id, text: "why not B?" });
  await settle();
  assertEquals(counts(r, id), false);
  await r.driver.tool(id, "ask_decision", {
    id: "b",
    decision: "Should the pitch switch to design B?",
    why: "B reads faster but costs a second store, and the pitch cannot " +
      "go ahead until one is chosen.",
    options: [
      { label: "Keep A", means: "As pitched." },
      { label: "Switch to B", means: "A second store to run." },
    ],
  });
  await settle();
  assertEquals(typeof record(r, id).answering, "number");
  assertEquals(counts(r, id), true, "the new card is theirs now");
  assertEquals(waitingCount([record(r, id)], () => 0), 1);
  await r.host.stop();
});
