import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { asksLabel, waitsOnYou } from "../src/client/attention.ts";
import {
  attentionOf,
  awaitingGo,
  awaitingStep,
  standingApprovals,
} from "../src/host/attention.ts";
import { busInstructions, DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { rig, settle } from "./bus-rig.ts";

const record = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const ACT = "Merge PR #12 (squash) in acme/app";

/** A parent, and a child of it that asked for the user's go and ended. */
async function approving(r: Awaited<ReturnType<typeof rig>>) {
  const parent = await r.start();
  r.finish(parent, "Started a child for it.");
  await settle();
  const child = await r.spawn(parent);
  await settle();
  const call = await r.driver.tool(child, "request_approval", {
    act: ACT,
    detail: "Tests pass; one file changed.",
    link: "https://example.com/acme/app/pull/12",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, `Approved: ${ACT}`);
  r.driver.calls = [];
  r.finish(child, "Opened PR #12. It isn't merged; that needs your go.");
  await settle();
  return { parent, child };
}

Deno.test("a child's request_approval is the user's to approve, in Needs you", async () => {
  const r = await rig();
  const { parent, child } = await approving(r);
  const after = record(r, child);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, {
    kind: "action",
    action: `Approve: ${ACT}`,
    approve: {
      act: ACT,
      detail: "Tests pass; one file changed.",
      link: "https://example.com/acme/app/pull/12",
    },
  });
  assertEquals(waitsOnYou(after, 0), true);
  assertEquals(asksLabel(after), `Approve: ${ACT}`);
  // The parent is told, and told not to ask again; nothing of it waits on
  // the user in the parent.
  const woke = r.driver.calls.find((c) => c.id === parent)!;
  assert(woke?.method === "prompt");
  assertStringIncludes(woke.input.text, "waiting on the user's go");
  assertStringIncludes(woke.input.text, "Do not relay it or ask the user");
  assertStringIncludes(woke.input.text, `    > ${ACT}`);
  r.finish(parent, "The child waits on its card.");
  await settle();
  assertEquals(record(r, parent).asks, false);
  await r.host.stop();
});

/** The prompt the agent was given last, as the driver saw it. */
function lastGiven(r: Awaited<ReturnType<typeof rig>>, id: string): string {
  const given = r.driver.calls.filter((c) =>
    c.id === id && c.method === "prompt"
  )
    .at(-1);
  assert(given?.method === "prompt", "no prompt was given");
  return given.input.text;
}

/** The session's approval items in Needs you. */
const approvalNeeds = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.needs().filter((n) => n.sessionId === id && n.kind === "approval");

Deno.test("Approve gives the agent the user's words and clears the card", async () => {
  const r = await rig();
  const { child } = await approving(r);
  r.driver.calls = [];
  const receipt = await r.execute({
    kind: "prompt",
    sessionId: child,
    text: `Approved: ${ACT}`,
    quick: true,
    answersApproval: true,
  });
  assertEquals(receipt.status, "succeeded");
  const text = lastGiven(r, child);
  assertStringIncludes(text, `Approved: ${ACT}`);
  assertEquals(text.includes("still stands"), false, text);
  // While it works, and after, nothing waits on the user.
  r.finish(child, "Merged.");
  await settle();
  assertEquals(record(r, child).asks, false);
  assertEquals(record(r, child).awaits, undefined);
  assertEquals(approvalNeeds(r, child).length, 0);
  await r.host.stop();
});

Deno.test("an Approve card stands across unrelated messages, and Approve still delivers", async () => {
  const r = await rig();
  const { child } = await approving(r);
  const card = record(r, child).awaits;
  for (
    const said of [
      "Unrelated: which slicer profile do you use?",
      "And could you add a 3D viewer?",
    ]
  ) {
    r.driver.calls = [];
    await r.execute({ kind: "prompt", sessionId: child, text: said });
    // The agent is told the card stands, not that its wait is over.
    const text = lastGiven(r, child);
    assertStringIncludes(text, said);
    assertStringIncludes(
      text,
      `Your Approve card for “${ACT}” still stands in Needs you`,
    );
    assertEquals(text.includes("This ends your wait"), false, text);
    // Mid-turn it stands too.
    assertEquals(record(r, child).awaits, card);
    r.finish(child, "Answered that.");
    await settle();
    // On its overview and in Needs you.
    assertEquals(record(r, child).asks, true);
    assertEquals(record(r, child).awaits, card);
    const needs = approvalNeeds(r, child);
    assertEquals(needs.length, 1);
    assertEquals(needs[0].title, ACT);
  }
  r.driver.calls = [];
  await r.execute({
    kind: "prompt",
    sessionId: child,
    text: `Approved: ${ACT}`,
    quick: true,
    answersApproval: true,
  });
  assertStringIncludes(lastGiven(r, child), `Approved: ${ACT}`);
  r.finish(child, "Started the print.");
  await settle();
  assertEquals(record(r, child).asks, false);
  assertEquals(approvalNeeds(r, child).length, 0);
  await r.host.stop();
});

Deno.test("words from the card's box answer it, as Don't does", async () => {
  const r = await rig();
  const { child } = await approving(r);
  await r.execute({
    kind: "prompt",
    sessionId: child,
    text: "Not yet: rebase it first.",
    answersApproval: true,
  });
  r.finish(child, "Rebased; tests pass.");
  await settle();
  assertEquals(record(r, child).asks, false);
  await r.host.stop();
});

Deno.test("Done takes the card down, and the agent is told on its next message", async () => {
  const r = await rig();
  const { child } = await approving(r);
  await r.execute({ kind: "set-read", sessionId: child, state: "done" });
  await settle();
  assertEquals(record(r, child).asks, false);
  assertEquals(approvalNeeds(r, child).length, 0);
  r.driver.calls = [];
  await r.execute({ kind: "prompt", sessionId: child, text: "Status?" });
  const text = lastGiven(r, child);
  assertStringIncludes(
    text,
    `The user took your Approve card for “${ACT}” down without answering it`,
  );
  r.finish(child, "Nothing new.");
  await settle();
  // Told once.
  r.driver.calls = [];
  await r.execute({ kind: "prompt", sessionId: child, text: "Thanks." });
  assertEquals(lastGiven(r, child).includes("took your Approve card"), false);
  await r.host.stop();
});

Deno.test("the agent takes its card back with park_until and no conditions", async () => {
  const r = await rig();
  const { child } = await approving(r);
  await r.execute({ kind: "prompt", sessionId: child, text: "Unrelated." });
  // The user's message ended its wait, but the card stands: [] takes it.
  const back = await r.driver.tool(child, "park_until", {
    conditions: [],
    summary: "",
  });
  assertEquals(back.isError, false, back.text);
  assertStringIncludes(back.text, `Took back your Approve card for “${ACT}”`);
  r.finish(child, "The bed was cleared another way; printed.");
  await settle();
  assertEquals(record(r, child).asks, false);
  assertEquals(approvalNeeds(r, child).length, 0);
  await r.host.stop();
});

Deno.test("a card of another kind leaves the Approve card standing", async () => {
  const r = await rig();
  const { child } = await approving(r);
  await r.execute({ kind: "prompt", sessionId: child, text: "Unrelated." });
  const call = await r.driver.tool(child, "waiting_on_user", {
    action: "Clear the print bed",
  });
  assertEquals(call.isError, false, call.text);
  assertEquals(call.text.includes("replaces"), false, call.text);
  r.finish(child, "Waiting on the bed.");
  await settle();
  const after = record(r, child);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, { kind: "action", action: "Clear the print bed" });
  assertEquals(after.approvals?.map((each) => each.approve.act), [ACT]);
  assertEquals(approvalNeeds(r, child).map((each) => each.title), [ACT]);
  await r.host.stop();
});

Deno.test("a parent that asks the same again is settled by Approve below", async () => {
  const r = await rig();
  const { parent, child } = await approving(r);
  // It asks anyway, in prose.
  r.finish(parent, "Shall I have the child merge PR #12?");
  await settle();
  assertEquals(record(r, parent).asks, true);
  await r.execute({
    kind: "prompt",
    sessionId: child,
    text: `Approved: ${ACT}`,
  });
  await settle();
  assertEquals(record(r, parent).asks, false);
  await r.host.stop();
});

Deno.test("a turn ending on 'needs your go' in prose alone gets a card", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await settle();
  r.finish(
    child,
    "Opened the pull request.\n\nIt isn't merged; that needs your go.",
  );
  await settle();
  const after = record(r, child);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, {
    kind: "action",
    action: "Give it your go",
    approve: { act: "It isn't merged; that needs your go.", guessed: true },
  });
  assertEquals(asksLabel(after), "Waiting for your go");
  await r.execute({ kind: "prompt", sessionId: child, text: "Approved." });
  r.finish(child, "Merged it.");
  await settle();
  assertEquals(record(r, child).asks, false);
  await r.host.stop();
});

Deno.test("awaitingGo reads only words that wait on the user's go", () => {
  for (
    const text of [
      "It isn't merged; that needs your go.",
      "Ready. Waiting for your approval to deploy.",
      "The PR is open and awaits your OK.",
      "Done the work.\n\nPushing requires your explicit sign-off.",
      "Merging is pending your go-ahead.",
    ]
  ) assert(awaitingGo(text) !== null, text);
  for (
    const text of [
      "Merged and deployed.",
      "It needs your review later, maybe.",
      "Needs your go.\n\nAnyway, all done now.",
      "```\nneeds your go\n```",
      "> that needs your go",
      "The flag is called go-ahead-mode.",
      "Your go-ahead was given earlier; merged.",
    ]
  ) assertEquals(awaitingGo(text), null, text);
});

const BRIEF_HANDOFF = [
  "Here's the brief. I didn't save it anywhere, so copy it to your " +
  "other-app agents from here.",
  "---",
  "**Brief: an export for other-app**",
  "GOAL\nAnyone with read access can feed the collection into a connector.",
  "- `tools/dump.ts` reads with the admin SDK.\n- The connector runs it.",
].join("\n\n");

Deno.test("a turn that leaves the user a brief to copy gets a card, dismissible", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(id, BRIEF_HANDOFF);
  await settle();
  const after = record(r, id);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, {
    kind: "action",
    action: "Do the step it gave you",
    approve: {
      act:
        "I didn't save it anywhere, so copy it to your other-app agents from here.",
      guessed: true,
      step: true,
    },
  });
  assertStringIncludes(asksLabel(after)!, "Waiting on you: I didn't save it");
  // "Not waiting on me" marks it done.
  await r.execute({ kind: "set-read", sessionId: id, state: "done" });
  await settle();
  assertEquals(record(r, id).asks, false);
  await r.host.stop();
});

Deno.test("awaitingStep reads only words that hand the user a step", () => {
  for (
    const text of [
      BRIEF_HANDOFF,
      "Here's the prompt.\n\nPaste this into a new session in ~/Code/app.",
      "Drafted the reply. Send it to the team when you're ready.",
      "The fix is in. Run `deno task migrate` on your machine to apply it.",
      "Built it.\n\nYou'll need to sign in again before it can fetch.",
      "Once you've rotated the key, let me know and I'll redeploy.",
      "Copy the brief block below into the other repo's agent.",
    ]
  ) assert(awaitingStep(text) !== null, text);
  for (
    const text of [
      "Done. PR merged.",
      "Merged and deployed. CI is green on main.",
      "I'll send this to the parent when the tests pass.",
      "I copied it to the backup folder.",
      "Added a Copy button to the card.",
      "Fixed the bug where paste into the box lost newlines.",
      "```\ncopy it to your agents\n```",
      "> copy it to your agents",
      "You'll need to know this.\n\nAnyway, all done: merged.",
      "We run it locally in CI too; all green.",
    ]
  ) assertEquals(awaitingStep(text), null, text);
});

Deno.test("agents are told to propose a brief for another repository, not hand it over", () => {
  const text = busInstructions(DEFAULT_BUS_CONFIG).replace(/\s+/g, " ");
  assertStringIncludes(
    text,
    "Drafted a brief for work in another repository? Propose it with " +
      "spawn_session and that `cwd`; never hand it to the user to copy or " +
      "paste it into a session themselves.",
  );
});

Deno.test("only an answer from its card, Done, or the agent takes an Approve card down", () => {
  const session = {
    status: "idle",
    archived: false,
    role: null,
    parentId: null,
  } as const;
  const approve = { act: ACT };
  const base = {
    seenSeq: 0,
    doneSeq: 0,
    lastWords: { seq: 9, text: "Answered that." },
    // A later prompt of anyone's: the user's, a wake, the idle sweep's nudge.
    lastPromptSeq: 8,
    waiting: { seq: 5, action: `Approve: ${ACT}`, approve },
    answeredSeq: 0,
  };
  assertEquals(attentionOf(session, base).awaits, {
    kind: "action",
    action: `Approve: ${ACT}`,
    approve,
  });
  assertEquals(standingApprovals(base), [{ seq: 5, act: ACT, state: "open" }]);
  // Answered from its card.
  assertEquals(attentionOf(session, { ...base, answeredSeq: 5 }).asks, false);
  assertEquals(standingApprovals({ ...base, answeredSeq: 5 }), []);
  // Done: down, and the agent is yet to be told.
  assertEquals(attentionOf(session, { ...base, doneSeq: 9 }).asks, false);
  assertEquals(
    standingApprovals({ ...base, doneSeq: 9 })[0]?.state,
    "dismissed",
  );
  // Taken back.
  const back = { ...base, waiting: { seq: 10, action: "", withdrawn: true } };
  assertEquals(attentionOf(session, back).asks, false);
  assertEquals(standingApprovals(back), []);
  // A plain action keeps its rule: a reply clears it.
  const plain = { ...base, waiting: { seq: 5, action: "Clear the bed" } };
  assertEquals(attentionOf(session, plain).asks, false);
  // A hand-off's card has its own answers, and a reply clears it as before.
  const handoff = {
    ...base,
    waiting: {
      seq: 5,
      action: "Hand this off",
      approve: { act: "Hand this off", handoff: { to: "s2", toTitle: "B" } },
    },
  };
  assertEquals(attentionOf(session, handoff).asks, false);
});
