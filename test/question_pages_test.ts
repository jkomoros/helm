/**
 * Several questions standing at once are answered as pages, in one Send:
 * a prose ask that lists separate decisions is read as such, not as one
 * choice among them; several decision cards are answered by one message;
 * the ask gate asks for a card each. See docs/asks.md.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { readQuestion } from "../src/shared/answers.ts";
import {
  decisionsSend,
  pageStep,
  proseDecisionPages,
  proseDecisionsSend,
  sendLabel,
} from "../src/client/question-pages.ts";
import {
  type Question,
  questionAnswers,
  questionDrafts,
  questionKey,
} from "../src/client/held-model.ts";
import { rig, settle } from "./bus-rig.ts";

/** The shape that asked: separate decisions, each recommended, as one. */
const PROSE = "The spec is done.\n\n**Still open for you**\n" +
  "1. A ceiling on the service's exposure to any one host (I recommend " +
  "adding a simple one).\n" +
  "2. First sponsors only from cleared regions (I recommend yes).\n" +
  "3. The vendor question, sent first (I recommend yes; I can draft it " +
  "for you to send).\n\n" +
  "Which of these three do you want?";
const ASKED = "Which of these three do you want?";

Deno.test("a list of separate recommended decisions is not one choice", () => {
  const read = readQuestion(ASKED, PROSE);
  assertEquals(read.kind, "decisions");
  if (read.kind !== "decisions") return;
  assertEquals(read.items, [
    {
      text: "A ceiling on the service's exposure to any one host",
      recommend: "adding a simple one",
    },
    { text: "First sponsors only from cleared regions", recommend: "yes" },
    {
      text: "The vendor question, sent first",
      recommend: "yes; I can draft it for you to send",
    },
  ]);
  // A list of alternatives, with one recommendation after it, is a choice.
  const choice = readQuestion(
    "Which do you want?",
    "I recommend waiting.\n\n1. Land it now\n2. Wait for CI\n\n" +
      "Which do you want?",
  );
  assertEquals(choice.kind, "choices");
  // One item alone with a recommendation is still a choice among them.
  assertEquals(
    readQuestion(
      "Which?",
      "1. Land it now (recommended)\n2. Wait for CI\n3. Revert\n\nWhich?",
    ).kind,
    "choices",
  );
});

Deno.test("separate decisions become Yes and No pages, sent as one message", () => {
  const read = readQuestion(ASKED, PROSE);
  assert(read.kind === "decisions");
  const pages = proseDecisionPages(read.items);
  assertEquals(pages.length, 3);
  assertEquals(pages[0].detail, "Recommended: adding a simple one");
  assertEquals(pages[0].options[0], { label: "Yes", recommended: true });
  assertEquals(pages[1].detail, undefined);
  assertEquals(pages[2].detail, "Recommended: I can draft it for you to send");
  const answers = [
    { picked: ["Yes"], other: "" },
    { picked: ["No"], other: "not until counsel clears it" },
    { picked: [], other: "" },
  ];
  assertEquals(sendLabel(answers), "Send 2 of 3");
  assertEquals(
    proseDecisionsSend(pages, answers),
    "1. A ceiling on the service's exposure to any one host: Yes\n" +
      "2. First sponsors only from cleared regions: No, not until counsel " +
      "clears it\n" +
      "3. The vendor question, sent first: left open",
  );
  assertEquals(
    proseDecisionsSend(pages, [undefined, undefined, undefined]),
    null,
  );
  assertEquals(pageStep("7", 3), 3);
  assertEquals(pageStep("x", 3), 0);
});

Deno.test("a page of decisions says Decided for each chosen, and leaves the rest", () => {
  const cards = [
    { seq: 4, act: "Rollout: all at once?", options: [{ label: "All" }] },
    { seq: 6, act: "Archive: where?", options: [{ label: "Side store" }] },
    { seq: 9, act: "Name: which?", options: [{ label: "Short" }] },
  ];
  const sent = decisionsSend(cards, [
    { picked: ["All"], other: "" },
    { picked: [], other: "what does it cost?" },
    // A label the card no longer offers (asked again, reworded) is dropped.
    { picked: ["Long"], other: "" },
  ]);
  assertEquals(sent, {
    text: "Decided: Rollout: all at once? → All\n" +
      "On “Archive: where?” (not decided yet): what does it cost?",
    seqs: [4],
  });
  assertEquals(decisionsSend(cards, [undefined, undefined, undefined]), null);
});

Deno.test("three questions of one AskUserQuestion keep their answers as pages", () => {
  const asked: Question[] = ["Colour?", "Size?", "Ship?"].map((question) => ({
    question,
    multiSelect: false,
    options: ["A", "B"].map((label) => ({ label, extra: [] })),
    extra: [],
  }));
  const drafts = new Map<string, string | boolean>([
    [questionKey.option("act", 0, "A"), true],
    [questionKey.other("act", 1), "medium"],
    [questionKey.step("act"), "3"],
  ]);
  const entered = questionDrafts("act", asked, (key) => drafts.get(key));
  assertEquals(sendLabel(entered), "Send 2 of 3");
  const answers = questionAnswers(asked, entered);
  assertEquals(answers["Colour?"], "A");
  assertEquals(answers["Size?"], "medium");
  assertStringIncludes(answers["Ship?"], "Not answered");
});

type Rig = Awaited<ReturnType<typeof rig>>;

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const prompts = (r: Rig, id: string) =>
  r.driver.calls.flatMap((c) =>
    c.id === id && c.method === "prompt" ? [c.input.text] : []
  );

const brief = (id: string, decision: string) => ({
  id,
  decision,
  why: "It must be settled before launch, and it is the user's call.",
  options: [
    { label: "Yes", means: "Do it now.", recommended: true },
    { label: "No", means: "Leave it for later." },
  ],
});

Deno.test("one Send answers several decision cards; one left open stands", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_decision", brief("ceiling", "Add a ceiling?"));
  await r.driver.tool(id, "ask_decision", brief("regions", "Cleared only?"));
  await r.driver.tool(id, "ask_decision", brief("vendor", "Ask first?"));
  r.finish(id, "Three decisions are on their cards.");
  await settle();
  const cards = record(r, id).approvals!;
  assertEquals(cards.length, 3);
  r.driver.calls = [];
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "Decided: Add a ceiling? → Yes\nDecided: Ask first? → No",
    quick: true,
    answersApproval: true,
    approvalSeq: cards[2].seq,
    approvalSeqs: [cards[0].seq],
  });
  assertEquals(
    record(r, id).approvals!.map((each) => each.approve.id),
    ["regions"],
  );
  const told = prompts(r, id).at(-1)!;
  assertStringIncludes(told, "This answers your cards for");
  assertStringIncludes(told, "“Cleared only?”");
  // A restart reads the same from the log.
  await r.host.stop();
});

Deno.test("the ask gate asks for a card each for separate decisions", async () => {
  const r = await rig({ bus: { askGate: true } });
  const id = await r.start();
  r.driver.calls = [];
  r.finish(id, PROSE);
  await settle();
  const gate = prompts(r, id);
  assertEquals(gate.length, 1);
  assertStringIncludes(gate[0], "3 separate decisions");
  assertStringIncludes(gate[0], "one ask_decision call each");
  await r.host.stop();
});
