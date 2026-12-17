import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { asksLabel, waitsOnYou } from "../src/client/attention.ts";
import { rig, settle } from "./bus-rig.ts";

const record = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const ASKED = "Check the connector glidepath before the release";

/** An older session owning the work, and a new one proposing to hand to it. */
async function proposing(r: Awaited<ReturnType<typeof rig>>) {
  const owner = await r.start("Review the glidepath to the connector");
  r.finish(owner, "Reviewed it; two steps left.");
  await settle();
  const fresh = await r.start(ASKED);
  const call = await r.driver.tool(fresh, "propose_handoff", {
    to: owner,
    reason: "It reviewed this glidepath an hour ago and has the context.",
  });
  assertEquals(call.isError, false, call.text);
  r.driver.calls = [];
  r.finish(fresh, "Proposed handing this to the session that owns it.");
  await settle();
  return { owner, fresh };
}

Deno.test("propose_handoff puts a Hand off card in Needs you", async () => {
  const r = await rig();
  const { owner, fresh } = await proposing(r);
  const after = record(r, fresh);
  assertEquals(after.asks, true);
  assert(after.awaits?.kind === "action");
  assertEquals(after.awaits.approve?.handoff?.to, owner);
  assertEquals(
    after.awaits.approve?.detail,
    "It reviewed this glidepath an hour ago and has the context.",
  );
  assertEquals(waitsOnYou(after, 0), true);
  assertStringIncludes(asksLabel(after) ?? "", "Hand off to");
  await r.host.stop();
});

Deno.test("Hand off relays the original words to the target and archives", async () => {
  const r = await rig();
  const { owner, fresh } = await proposing(r);
  r.execute({ kind: "archive", sessionId: owner, archived: true });
  await settle();
  assertEquals(record(r, owner).archived, true);
  const receipt = await r.execute({ kind: "handoff", sessionId: fresh });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  await settle();
  // The target is brought back, and given the user's own words, marked so.
  assertEquals(record(r, owner).archived, false);
  const given = r.driver.calls.find((c) => c.id === owner);
  assert(given?.method === "prompt", JSON.stringify(r.driver.calls));
  assertStringIncludes(given.input.text, "VERIFIED WORDS OF THE USER");
  assertStringIncludes(given.input.text, `    | ${ASKED}`);
  assertStringIncludes(given.input.text, "has the context");
  assertEquals(record(r, fresh).archived, true);
  assertEquals(record(r, fresh).asks, false);
  // Once only: the card is gone with the session.
  const again = await r.execute({ kind: "handoff", sessionId: fresh });
  assertEquals(again.status, "failed");
  await r.host.stop();
});

Deno.test("Keep here tells the agent to carry on and clears the card", async () => {
  const r = await rig();
  const { owner, fresh } = await proposing(r);
  await r.execute({
    kind: "prompt",
    sessionId: fresh,
    text: "Keep here: don't hand this off; carry on with it yourself.",
  });
  const given = r.driver.calls.find((c) => c.id === fresh);
  assert(given?.method === "prompt");
  assertStringIncludes(given.input.text, "Keep here");
  assertEquals(r.driver.calls.some((c) => c.id === owner), false);
  r.finish(fresh, "Carrying on.");
  await settle();
  assertEquals(record(r, fresh).asks, false);
  assertEquals(record(r, fresh).archived, false);
  await r.host.stop();
});

Deno.test("a session cannot hand its task to its own child", async () => {
  const r = await rig();
  const parent = await r.start();
  r.finish(parent, "Started.");
  await settle();
  const child = await r.spawn(parent);
  const call = await r.driver.tool(parent, "propose_handoff", {
    to: child,
    reason: "It has it.",
  });
  assertEquals(call.isError, true);
  await r.host.stop();
});

Deno.test("only the user hands off", async () => {
  const r = await rig();
  const { fresh } = await proposing(r);
  const receipt = await r.host.execute({
    id: "c-agent",
    issuedBy: `session:${fresh}`,
    kind: "handoff",
    sessionId: fresh,
  });
  assertEquals(receipt.status, "failed");
  assertEquals(record(r, fresh).archived, false);
  await r.host.stop();
});
