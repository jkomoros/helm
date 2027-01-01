/**
 * A decision is a card with its own brief (`ask_decision`), not the tail of
 * a message: it stands through later turns and discussion, is amended by
 * its id, and is answered only by a choice. A prose question that reads as
 * a decision is met once by the ask gate, and carries what helm knows of
 * it. See docs/asks.md.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { askKey } from "../src/shared/answers.ts";
import { decisionOptions, leansOn } from "../src/host/bus.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const prompts = (r: Rig, id: string) =>
  r.driver.calls.flatMap((c) =>
    c.id === id && c.method === "prompt" ? [c.input.text] : []
  );

const DECISION = "Archive: how should a closed account's text leave it?";
const BRIEF = {
  id: "archive-cleanup",
  decision: DECISION,
  why: "The terms forbid keeping an account's text after it is closed, " +
    "and the archive holds most of it. It must be settled before launch.",
  options: [
    { label: "Cut rows out", means: "Fast; not forward compatible." },
    {
      label: "Move text to a separate store",
      means: "6 to 8 days; touches another owner's engine.",
      recommended: true,
    },
    { label: "Hide rows", means: "Policy must say text is kept." },
  ],
};

/** The turn that ended on a question nobody could read cold. */
const COLD = "Its downsides, most serious first: it changes a hot path.\n\n" +
  "I still recommend option 2, with two conditions: it starts after the " +
  "current stack is through CI, and the engine's owner sees the design.\n\n" +
  "Do you approve option 2 on those two conditions?";

Deno.test("a decision is a card with its brief, in Needs you", async () => {
  const r = await rig();
  const id = await r.start();
  const asked = await r.driver.tool(id, "ask_decision", BRIEF);
  assertEquals(asked.isError, false, asked.text);
  assertStringIncludes(asked.text, `Decided: ${DECISION} → <label>`);
  r.finish(id, "The archive decision is on its card.");
  await settle();
  const card = record(r, id).approvals![0].approve;
  assertEquals(card.act, DECISION);
  assertEquals(card.options!.map((each) => each.label), [
    "Cut rows out",
    "Move text to a separate store",
    "Hide rows",
  ]);
  const need = r.host.needs().find((n) => n.sessionId === id)!;
  assertEquals(need.title, DECISION);
  assertStringIncludes(need.detail!, "The terms forbid");
  assertEquals(need.actions.map((a) => a.id), [
    "decide:0",
    "decide:1",
    "decide:2",
    "reply",
    "done",
  ]);
  assertEquals(need.actions.find((a) => a.primary)?.id, "decide:1");
  await r.host.stop();
});

Deno.test("a brief that cannot be read cold is refused", async () => {
  const r = await rig();
  const id = await r.start();
  const noWhy = await r.driver.tool(id, "ask_decision", {
    ...BRIEF,
    why: "See above.",
  });
  assertEquals(noWhy.isError, true);
  assertStringIncludes(noWhy.text, "why is missing or too short");
  const bare = await r.driver.tool(id, "ask_decision", {
    ...BRIEF,
    options: [{ label: "Option 1" }, { label: "Option 2" }],
  });
  assertEquals(bare.isError, true);
  assertStringIncludes(bare.text, "each option needs a label");
  const one = await r.driver.tool(id, "ask_decision", {
    ...BRIEF,
    options: [BRIEF.options[0]],
  });
  assertEquals(one.isError, true);
  assertStringIncludes(one.text, "request_approval");
  assertEquals(record(r, id).approvals, undefined);
  // Words that lean on what the card does not carry are pointed out.
  const leaning = await r.driver.tool(id, "ask_decision", {
    ...BRIEF,
    decision: "Do you approve option 2 on those two conditions?",
  });
  assertEquals(leaning.isError, false, leaning.text);
  assertStringIncludes(leaning.text, "the card says “option 2”");
  await r.host.stop();
});

Deno.test("words to it are discussion: the card stands, and is amended by its id", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_decision", BRIEF);
  r.finish(id, "The archive decision is on its card.");
  await settle();
  r.driver.calls = [];
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "What are the downsides of the separate store?",
  });
  assertStringIncludes(prompts(r, id).at(-1)!, "still");
  assertStringIncludes(prompts(r, id).at(-1)!, DECISION);
  // The agent answers, and amends the card: same id, one card, new brief.
  const amended = await r.driver.tool(id, "ask_decision", {
    ...BRIEF,
    decision: "Archive: move a closed account's text to a separate store?",
    options: [
      {
        label: "Yes, on two conditions",
        means: "Starts after the stack is through CI and the owner agrees.",
        recommended: true,
      },
      { label: "No, cut rows out", means: "Fast; not forward compatible." },
    ],
  });
  assertStringIncludes(amended.text, "Replaced your card");
  r.finish(id, COLD);
  await settle();
  const after = record(r, id);
  assertEquals(after.approvals!.length, 1);
  assertEquals(
    after.approvals![0].approve.options!.map((each) => each.label),
    ["Yes, on two conditions", "No, cut rows out"],
  );
  // The words that closed the turn are about the card: no second ask.
  assertEquals(after.question, undefined);
  await r.host.stop();
});

Deno.test("a choice answers the card; a withdrawal takes it back", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_decision", BRIEF);
  await r.driver.tool(id, "ask_decision", {
    ...BRIEF,
    id: "rollout",
    decision: "Rollout: all accounts at once, or a tenth first?",
  });
  r.finish(id, "Two decisions are on their cards.");
  await settle();
  assertEquals(record(r, id).approvals!.length, 2);
  const ledger = record(r, id).approvals!.find((each) =>
    each.approve.id === "archive-cleanup"
  )!;
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: `Decided: ${DECISION} → Move text to a separate store`,
    quick: true,
    answersApproval: true,
    approvalSeq: ledger.seq,
  });
  assertEquals(
    record(r, id).approvals!.map((each) => each.approve.id),
    ["rollout"],
  );
  const back = await r.driver.tool(id, "ask_decision", {
    id: "rollout",
    withdraw: "Settled by the launch date: a tenth first.",
  });
  assertEquals(back.isError, false, back.text);
  assertStringIncludes(back.text, "Took back your decision card");
  r.finish(id, "Carrying on.");
  await settle();
  assertEquals(record(r, id).approvals, undefined);
  assertEquals(record(r, id).asks, false);
  await r.host.stop();
});

Deno.test("a sub-agent's decision goes to its parent first", async () => {
  const r = await rig();
  const parent = await r.start();
  r.finish(parent, "Started a child for it.");
  await settle();
  const child = await r.spawn(parent);
  await settle();
  const asked = await r.driver.tool(child, "ask_decision", BRIEF);
  assertEquals(asked.isError, true);
  assertStringIncludes(asked.text, "goes to your parent first");
  await r.host.stop();
});

Deno.test("a pitch that comes after a standing card is not hidden by it", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_decision", BRIEF);
  r.finish(id, "The archive decision is on its card.");
  await settle();
  await r.execute({ kind: "prompt", sessionId: id, text: "And the rollout?" });
  r.finish(id, "Rollout: shall I start with a tenth of accounts?");
  await settle();
  const after = record(r, id);
  assertEquals(after.approvals!.length, 1);
  assertEquals(
    after.question,
    "Rollout: shall I start with a tenth of accounts?",
  );
  await r.host.stop();
});

Deno.test("the ask gate: a decision asked in prose is sent back once, for a card", async () => {
  const r = await rig({ bus: { askGate: true } });
  const id = await r.start();
  r.driver.calls = [];
  r.finish(id, COLD);
  await settle();
  const gate = prompts(r, id);
  assertEquals(gate.length, 1);
  assertStringIncludes(
    gate[0],
    "“Do you approve option 2 on those two conditions?”",
  );
  assertStringIncludes(gate[0], "ask_decision");
  // The agent puts it on a card: the user sees the brief, not the tail.
  await r.driver.tool(id, "ask_decision", BRIEF);
  r.finish(id, "It is on a card now.");
  await settle();
  const after = record(r, id);
  assertEquals(after.question, undefined);
  assertEquals(after.approvals![0].approve.act, DECISION);
  assertEquals(prompts(r, id).length, 1);
  await r.host.stop();
});

Deno.test("the ask gate says it once per question, and leaves open questions be", async () => {
  const r = await rig({ bus: { askGate: true } });
  const id = await r.start();
  r.driver.calls = [];
  r.finish(id, COLD);
  await settle();
  // It asks again in prose, and restates it after a later report.
  r.finish(id, "Do you approve option 2 on those two conditions?");
  await settle();
  r.finish(
    id,
    "Nothing new.\n\nStill open: do you approve option 2 on those two " +
      "conditions?",
  );
  await settle();
  assertEquals(prompts(r, id).length, 1);
  assertEquals(record(r, id).asks, true);

  const open = await r.start();
  r.driver.calls = [];
  r.finish(open, "Which bucket should hold the archive?");
  await settle();
  assertEquals(prompts(r, open).length, 0);
  await r.host.stop();
});

Deno.test("the ask gate leaves the question its own note got reworded", async () => {
  const r = await rig({ bus: { askGate: true } });
  const id = await r.start();
  r.driver.calls = [];
  r.finish(id, COLD);
  await settle();
  assertEquals(prompts(r, id).length, 1);
  r.finish(
    id,
    "Shall I move a closed account's text out of the archive into a side " +
      "store, starting once the current stack is through CI?",
  );
  await settle();
  assertEquals(prompts(r, id).length, 1);
  assertEquals(record(r, id).asks, true);
  await r.host.stop();
});

Deno.test("taking one decision back leaves what else it waits on", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_decision", BRIEF);
  const step = await r.driver.tool(id, "waiting_on_user", {
    action: "Run `make seed` on the staging box",
  });
  assertEquals(step.isError, false, step.text);
  const back = await r.driver.tool(id, "ask_decision", {
    id: "archive-cleanup",
    withdraw: "Settled by the launch date.",
  });
  assertEquals(back.isError, false, back.text);
  r.finish(id, "Waiting on the seed.");
  await settle();
  const after = record(r, id);
  assertEquals(after.approvals, undefined);
  assertEquals(after.asks, true);
  assertEquals(
    after.awaits?.kind === "action" && after.awaits.action,
    "Run `make seed` on the staging box",
  );
  // A store opened on the same log reads it the same way.
  assertEquals(
    r.store.attention(id)?.waiting?.action,
    "Run `make seed` on the staging box",
  );
  await r.host.stop();
});

Deno.test("a prose ask carries the message that asked it, and how often it was asked", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(
    id,
    "Three ways to clean the archive: cut rows, a separate store, or mark " +
      "rows withdrawn. The separate store costs most and deletes most.\n\n" +
      "Do you approve the separate store for the archive?",
  );
  await settle();
  const first = record(r, id).asked!;
  assertEquals(first.times, 1);
  assertEquals(first.first, undefined);
  assertStringIncludes(first.text, "Three ways to clean the archive");
  // Later reports restate it: one ask, traced to where it was laid out.
  for (const news of ["Tests pass.", "Nothing new."]) {
    r.finish(
      id,
      `${news}\n\nStill open: do you approve the separate store for the archive?`,
    );
    await settle();
  }
  const asked = record(r, id).asked!;
  assertEquals(asked.times, 3);
  assertStringIncludes(asked.text, "Nothing new.");
  assertStringIncludes(asked.first!.text, "Three ways to clean the archive");
  assert(asked.first!.seq < asked.seq);
  await r.host.stop();
});

Deno.test("askKey, decisionOptions and leansOn", () => {
  assertEquals(
    askKey("Still open: do you **approve** the separate store?"),
    askKey("Do you approve the separate store?"),
  );
  assert(askKey("Shall I merge it?") !== askKey("Shall I deploy it?"));
  assertEquals(typeof decisionOptions([]), "string");
  assertEquals(typeof decisionOptions(BRIEF.options), "object");
  assertEquals(leansOn("Go with option 2 as described"), "option 2");
  assertEquals(leansOn("Move the text to a separate store"), null);
});
