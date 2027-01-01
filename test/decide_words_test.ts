// A pitch is approved only from its card: words sent with a decision are
// framed as it, and any other word of the user's while it waits is said not
// to approve it.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

function lastGiven(r: Rig, id: string): string {
  const given = r.driver.calls.filter((c) =>
    c.id === id && c.method === "prompt"
  ).at(-1);
  assert(given?.method === "prompt", "no prompt was given");
  return given.input.text;
}

async function pitched(r: Rig) {
  const id = await r.start();
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "Pitch: build the thing.");
  await settle();
  const mark = r.host.sessionOverview(id)!.marks.find((each) =>
    each.label === "pitch"
  )!;
  return { id, mark };
}

const decisions = (r: Rig, id: string) =>
  r.host.eventsAfter(id, 0).filter((event) => event.kind === "helm.decided")
    .map((event) => (event.native as { verdict: string }).verdict);

Deno.test("a reply while a pitch waits is said not to approve it", async () => {
  const r = await rig();
  const { id } = await pitched(r);
  await r.execute({ kind: "prompt", sessionId: id, text: "sounds good" });
  await settle();
  const given = lastGiven(r, id);
  assert(given.startsWith("sounds good"));
  assertStringIncludes(
    given,
    "Your pitch v1 still waits on the user's decision",
  );
  assertStringIncludes(given, "this message does not approve it");
  assertEquals(decisions(r, id), []);
  assertEquals(
    r.host.listSessions().find((s) => s.id === id)!.awaits?.kind,
    "pitch",
  );
  await r.host.stop();
});

Deno.test("a push back from the card is recorded before its words go, framed as not approved", async () => {
  const r = await rig();
  const { id, mark } = await pitched(r);
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "do the other game instead",
    quick: true,
    decides: { mark: mark.seq, verdict: "revise" },
  });
  await settle();
  const given = lastGiven(r, id);
  assert(
    given.startsWith(
      "[From helm, not the user] The user pushed back on your pitch v1",
    ),
  );
  assertStringIncludes(given, "it is NOT approved");
  assertStringIncludes(given, "do the other game instead");
  assert(!given.includes("still waits on the user's decision"));
  // The decision is in the log before the words.
  const events = r.host.eventsAfter(id, mark.seq);
  const decided = events.findIndex((event) => event.kind === "helm.decided");
  const words = events.findIndex((event) =>
    event.kind === "helm.prompt" && event.text?.includes("other game")
  );
  assert(decided >= 0 && decided < words);
  assertEquals(decisions(r, id), ["revise"]);
  await r.host.stop();
});

Deno.test("approve with notes tells the agent it is approved, with the notes", async () => {
  const r = await rig();
  const { id, mark } = await pitched(r);
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "use the original scoring",
    quick: true,
    decides: { mark: mark.seq, verdict: "approve" },
  });
  await settle();
  const given = lastGiven(r, id);
  assert(
    given.startsWith(
      "[From helm, not the user] The user approved your pitch v1.",
    ),
  );
  assertStringIncludes(given, "use the original scoring");
  assertEquals(decisions(r, id), ["approve"]);
  // Approved: the next reply carries no label.
  await r.execute({ kind: "prompt", sessionId: id, text: "thanks" });
  await settle();
  assertEquals(lastGiven(r, id), "thanks");
  await r.host.stop();
});

Deno.test("a decision with words on a replaced version is refused, and nothing goes", async () => {
  const r = await rig();
  const { id, mark } = await pitched(r);
  await r.execute({ kind: "prompt", sessionId: id, text: "what about X?" });
  await settle();
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "Pitch v2.");
  await settle();
  const before = r.driver.calls.length;
  const receipt = await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "approve v1 please",
    decides: { mark: mark.seq, verdict: "approve" },
  });
  assertEquals(receipt.status, "failed");
  assertEquals(
    r.driver.calls.slice(before).filter((c) => c.method === "prompt").length,
    0,
  );
  assertEquals(decisions(r, id), []);
  await r.host.stop();
});
