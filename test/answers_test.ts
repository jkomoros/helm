import { assertEquals } from "@std/assert";
import {
  choicesOf,
  questionParts,
  readQuestion,
} from "../src/client/answers.ts";

const labels = (question: string, message = "") =>
  choicesOf(question, message)?.map((each) => each.label) ?? null;

/** What kind of answer each question takes, and its choices. */
const TABLE: [string, "yes-no" | "open" | string[], boolean?][] = [
  // The question the user saw get "Yes, do it": open, with two choices.
  [
    "How should agents read email, calendar and other data from Cloud Cloud: a particular `engine` flag or instance, a different tool, or something else?",
    ["A particular engine flag or instance", "A different tool"],
    true,
  ],
  ["Should I resume and land the list/delete commands?", "yes-no"],
  ["Want me to merge it?", "yes-no"],
  ["Should I merge it or not?", "yes-no"],
  ["If that works, should I merge it?", "yes-no"],
  ["I'll merge it once CI is green, okay?", "yes-no"],
  ["Is it a bug or a feature?", ["A bug", "A feature"]],
  ["Should I land it now or wait for CI?", ["Land it now", "Wait for CI"]],
  [
    "Should I land it now or wait for CI, or something else?",
    ["Land it now", "Wait for CI"],
    true,
  ],
  ["How should I name the flag?", "open"],
  ["What do you want the default to be?", "open"],
  ["Which of these should go first?", "open"],
  ["If not, how should it read the data?", "open"],
  ["Should I do A, B or C?", "open"],
  ["Should I do A or B or C?", "open"],
  ["Merge now or after the release?", "open"],
  ["Thoughts?", "open"],
  ["Pick one: red, green, or blue?", ["Red", "Green", "Blue"]],
];

Deno.test("each question reads as choices, yes-or-no, or open", () => {
  for (const [question, want, other] of TABLE) {
    const read = readQuestion(question);
    const got = read.kind === "choices"
      ? read.choices.map((each) => each.label)
      : read.kind;
    assertEquals(got, want, question);
    if (read.kind === "choices") {
      assertEquals(read.other, other ?? false, question);
    }
  }
});

Deno.test("a choice sends its words, backticks and all", () => {
  assertEquals(
    choicesOf("Should I land it now or wait for CI?")?.[1].text,
    "Wait for CI.",
  );
  assertEquals(
    choicesOf("Which: `engine --cloud` or a new tool?")?.[0].text,
    "`engine --cloud`.",
  );
});

Deno.test("a numbered list after the question offers its items", () => {
  const message = [
    "Two ways to go.",
    "",
    "Which do you want?",
    "1. Ship it as is",
    "2. **Rework** the parser first",
  ].join("\n");
  assertEquals(labels("Which do you want?", message), [
    "1. Ship it as is",
    "2. Rework the parser first",
  ]);
  assertEquals(
    choicesOf("Which do you want?", message)?.[1].text,
    "2. Rework the parser first",
  );
});

Deno.test("a lettered list before the question offers its items", () => {
  const message = [
    "Options:",
    "a) Keep it",
    "b) Drop it",
    "",
    "Which one?",
  ].join("\n");
  assertEquals(labels("Which one?", message), ["1. Keep it", "2. Drop it"]);
});

Deno.test("a list far from the question, or too long, is not read", () => {
  const far = ["1. One", "2. Two", "", "Some prose.", "", "Go?"].join("\n");
  assertEquals(labels("Go?", far), null);
  const long = ["Which?", ...[1, 2, 3, 4, 5, 6].map((n) => `${n}. item`)]
    .join("\n");
  assertEquals(labels("Which?", long), null);
  assertEquals(readQuestion("Which?", long).kind, "open");
});

Deno.test("the card shows the question's whole paragraph", () => {
  // The card that dropped what "that" pointed to.
  const message = [
    "The follow is running again, with the hourly fallback wakeup.",
    "",
    "With the source readable, the next step is drafting the planner design and the conversion script. Shall I start a helm session to do that?",
  ].join("\n");
  assertEquals(
    questionParts("Shall I start a helm session to do that?", message),
    {
      ask:
        "With the source readable, the next step is drafting the planner design and the conversion script. Shall I start a helm session to do that?",
      lead: "",
      context: "The follow is running again, with the hourly fallback wakeup.",
    },
  );
});

Deno.test("a question alone in its paragraph keeps earlier ones as context", () => {
  const message = ["One.", "", "Two.", "", "Ship it?"].join("\n");
  assertEquals(questionParts("Ship it?", message), {
    ask: "Ship it?",
    lead: "",
    context: "One.\n\nTwo.",
  });
});

Deno.test("a long paragraph keeps the question as headline, its lead-in above", () => {
  const lead = "Word ".repeat(70).trim() + ".";
  const message = `Before.\n\n${lead} Shall I go on?`;
  assertEquals(questionParts("Shall I go on?", message), {
    ask: "Shall I go on?",
    lead,
    context: "Before.",
  });
});

Deno.test("the question is found past markdown emphasis, and a list after it stays with it", () => {
  const message = "Done.\n\nIt builds. Shall I **land** it?";
  assertEquals(questionParts("Shall I land it?", message), {
    ask: "It builds. Shall I land it?",
    lead: "",
    context: "Done.",
  });
  const listed = "Context.\n\nWhich one?\n1. Keep it\n2. Drop it";
  assertEquals(questionParts("Which one?", listed).ask, listed.slice(10));
  assertEquals(questionParts("Gone?", "Not here.").ask, "Gone?");
  assertEquals(questionParts("Gone?", "").context, "");
});
