import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { asksLabel } from "../src/client/attention.ts";
import { foldApprovals } from "../src/host/folds.ts";
import type { StandingApproval } from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const A = "Merge PR #12 (squash) in acme/app";
const B = "Merge PR #13 (squash) in acme/app";

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const approvalNeeds = (r: Rig, id: string) =>
  r.host.needs().filter((n) => n.sessionId === id && n.kind === "approval");

const acts = (r: Rig, id: string) =>
  record(r, id).approvals?.map((each) => each.approve.act) ?? [];

function lastGiven(r: Rig, id: string): string {
  const given = r.driver.calls.filter((c) =>
    c.id === id && c.method === "prompt"
  ).at(-1);
  assert(given?.method === "prompt", "no prompt was given");
  return given.input.text;
}

/** A parent, and a child that asked the user's go for two merges. */
async function twoCards(r: Rig) {
  const parent = await r.start();
  r.finish(parent, "Started a child for it.");
  await settle();
  const child = await r.spawn(parent);
  await settle();
  const first = await r.driver.tool(child, "request_approval", { act: A });
  assertEquals(first.isError, false, first.text);
  assertStringIncludes(first.text, `You have 1 Approve card standing: “${A}”`);
  const second = await r.driver.tool(child, "request_approval", { act: B });
  assertEquals(second.isError, false, second.text);
  assertStringIncludes(
    second.text,
    `You have 2 Approve cards standing, each answered on its own: “${A}”, ` +
      `“${B}”.`,
  );
  r.finish(child, "Opened both. Each merge waits on its own card.");
  await settle();
  return { parent, child };
}

Deno.test("two acts give two Approve cards, each in Needs you", async () => {
  const r = await rig();
  const { child } = await twoCards(r);
  const after = record(r, child);
  assertEquals(after.asks, true);
  assertEquals(acts(r, child), [A, B]);
  assertEquals(approvalNeeds(r, child).map((each) => each.title), [A, B]);
  assertEquals(asksLabel(after), `2 Approve cards · Approve: ${B}`);
  await r.host.stop();
});

Deno.test("approving one card leaves the other standing, and the agent is told", async () => {
  const r = await rig();
  const { child } = await twoCards(r);
  const cardA = record(r, child).approvals!.find((each) =>
    each.approve.act === A
  )!;
  r.driver.calls = [];
  await r.execute({
    kind: "prompt",
    sessionId: child,
    text: `Approved: ${A}`,
    quick: true,
    answersApproval: true,
    approvalSeq: cardA.seq,
  });
  const text = lastGiven(r, child);
  assertStringIncludes(text, `Approved: ${A}`);
  assertStringIncludes(text, `This answers your Approve card for “${A}”`);
  assertStringIncludes(text, `This one still stands`);
  assertStringIncludes(text, `“${B}”`);
  r.finish(child, "Merged #12.");
  await settle();
  assertEquals(acts(r, child), [B]);
  assertEquals(record(r, child).asks, true);
  assertEquals(approvalNeeds(r, child).map((each) => each.title), [B]);
  // Then the other, from Needs you's own item.
  const need = approvalNeeds(r, child)[0];
  assertEquals(need.data?.seq, record(r, child).approvals![0].seq);
  await r.execute({
    kind: "prompt",
    sessionId: child,
    text: `Approved: ${B}`,
    answersApproval: true,
    approvalSeq: need.data!.seq as number,
  });
  r.finish(child, "Merged #13.");
  await settle();
  assertEquals(record(r, child).asks, false);
  assertEquals(record(r, child).approvals, undefined);
  await r.host.stop();
});

Deno.test("a message to no card names every card still standing", async () => {
  const r = await rig();
  const { child } = await twoCards(r);
  r.driver.calls = [];
  await r.execute({ kind: "prompt", sessionId: child, text: "Status?" });
  assertStringIncludes(
    lastGiven(r, child),
    `Your 2 Approve cards still stand in Needs you: “${A}”, “${B}”.`,
  );
  r.finish(child, "Both still wait.");
  await settle();
  assertEquals(acts(r, child), [A, B]);
  await r.host.stop();
});

Deno.test("the same act asked again replaces only its own card", async () => {
  const r = await rig();
  const { child } = await twoCards(r);
  const before = record(r, child).approvals!;
  const again = await r.driver.tool(child, "request_approval", {
    act: A,
    detail: "Rebased.",
  });
  assertEquals(again.isError, false, again.text);
  assertStringIncludes(again.text, "You have 2 Approve cards standing");
  r.finish(child, "Rebased #12.");
  await settle();
  const after = record(r, child).approvals!;
  assertEquals(after.map((each) => each.approve.act), [B, A]);
  assertEquals(after[0].seq, before[1].seq);
  assertEquals(after[1].approve.detail, "Rebased.");
  assert(after[1].seq > before[0].seq);
  await r.host.stop();
});

Deno.test("park_until with no conditions takes back every card", async () => {
  const r = await rig();
  const { child } = await twoCards(r);
  const back = await r.driver.tool(child, "park_until", {
    conditions: [],
    summary: "",
  });
  assertEquals(back.isError, false, back.text);
  assertStringIncludes(back.text, `Took back your 2 Approve cards`);
  r.finish(child, "Not needed after all.");
  await settle();
  assertEquals(record(r, child).asks, false);
  assertEquals(approvalNeeds(r, child).length, 0);
  await r.host.stop();
});

Deno.test("read_session and list_sessions list a session's standing cards", async () => {
  const r = await rig();
  const { parent, child } = await twoCards(r);
  const read = await r.driver.tool(parent, "read_session", {
    sessionId: child,
  });
  assertEquals(read.isError, false, read.text);
  assertStringIncludes(
    read.text,
    `Approve cards standing (2), each with its own Approve in its overview ` +
      `and Needs you: “${A}”, “${B}”.`,
  );
  const list = await r.driver.tool(parent, "list_sessions", {});
  assertStringIncludes(list.text, `Approve cards standing: “${A}”, “${B}”`);
  // Its own read says none.
  const own = await r.driver.tool(child, "read_session", {
    sessionId: "parent",
  });
  assertStringIncludes(own.text, "Approve cards standing: none.");
  await r.host.stop();
});

/** One `helm.waiting-on-user` or `helm.prompt`, for `foldApprovals`. */
const ev = (seq: number, kind: string, native: Record<string, unknown>) => ({
  seq,
  kind,
  native,
});

function fold(
  events: ReturnType<typeof ev>[],
): string[] {
  let cards: StandingApproval[] = [];
  for (const each of events) cards = foldApprovals(cards, each) ?? cards;
  return cards.map((each) => `${each.seq}:${each.approve.act}`);
}

Deno.test("cards asked before they stacked are read as they stood then", () => {
  const W = "helm.waiting-on-user";
  // Before: a newer card of any kind replaced the one standing.
  assertEquals(
    fold([
      ev(1, W, { action: "x", approve: { act: A } }),
      ev(2, W, { action: "x", approve: { act: B } }),
    ]),
    [`2:${B}`],
  );
  assertEquals(
    fold([
      ev(1, W, { action: "x", approve: { act: A } }),
      ev(2, W, { action: "Clear the bed" }),
    ]),
    [],
  );
  // A card in flight from before stands beside one asked since.
  assertEquals(
    fold([
      ev(1, W, { action: "x", approve: { act: A } }),
      ev(2, W, { action: "x", approve: { act: B }, stacks: true }),
    ]),
    [`1:${A}`, `2:${B}`],
  );
  // An answer takes down the card it answers, and that one alone.
  assertEquals(
    fold([
      ev(1, W, { action: "x", approve: { act: A }, stacks: true }),
      ev(2, W, { action: "x", approve: { act: B }, stacks: true }),
      ev(3, "helm.prompt", { answers: 2 }),
    ]),
    [`1:${A}`],
  );
  // Guesses, hand-offs, models and config changes are not standing cards.
  assertEquals(
    fold([
      ev(1, W, { action: "x", approve: { act: A }, stacks: true }),
      ev(2, W, {
        action: "x",
        approve: { act: "Hand off", handoff: { to: "s", toTitle: "S" } },
        stacks: true,
      }),
    ]),
    [`1:${A}`],
  );
  // A withdrawal takes them all.
  assertEquals(
    fold([
      ev(1, W, { action: "x", approve: { act: A }, stacks: true }),
      ev(2, W, { action: "", withdrawn: true }),
    ]),
    [],
  );
});

Deno.test("the parent's report names every card", async () => {
  const r = await rig();
  r.driver.calls = [];
  const { parent } = await twoCards(r);
  const woke = r.driver.calls.filter((c) =>
    c.id === parent && c.method === "prompt"
  ).at(-1);
  assert(woke?.method === "prompt");
  assertStringIncludes(woke.input.text, `    > ${A}`);
  assertStringIncludes(woke.input.text, `    > ${B}`);
  await r.host.stop();
});

Deno.test("a tap on a card the agent asked again answers the one that replaced it", async () => {
  const r = await rig();
  const { child } = await twoCards(r);
  const old = record(r, child).approvals!.find((each) =>
    each.approve.act === A
  )!;
  await r.driver.tool(child, "request_approval", { act: A });
  r.finish(child, "Asked again.");
  await settle();
  r.driver.calls = [];
  await r.execute({
    kind: "prompt",
    sessionId: child,
    text: `Approved: ${A}`,
    answersApproval: true,
    approvalSeq: old.seq,
  });
  const text = lastGiven(r, child);
  assertStringIncludes(text, `This answers your Approve card for “${A}”`);
  r.finish(child, "Merged #12.");
  await settle();
  assertEquals(acts(r, child), [B]);
  await r.host.stop();
});
