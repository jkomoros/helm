import { assertEquals } from "@std/assert";
import { choicesOf } from "../src/client/answers.ts";

const labels = (question: string, message = "") =>
  choicesOf(question, message)?.map((each) => each.label) ?? null;

Deno.test("a plain yes-or-no question offers no choices", () => {
  assertEquals(
    labels(
      "Should I resume and land the list/delete commands and the settings wording?",
    ),
    null,
  );
  assertEquals(labels("Want me to merge it?"), null);
  assertEquals(labels("Should I merge it or not?"), null);
});

Deno.test("A or B after a lead-in offers both", () => {
  assertEquals(labels("Should I land it now or wait for CI?"), [
    "Land it now",
    "Wait for CI",
  ]);
  assertEquals(labels("Do you want me to fix it here, or open an issue?"), [
    "Fix it here",
    "Open an issue",
  ]);
  assertEquals(
    choicesOf("Should I land it now or wait for CI?")?.[1].text,
    "Wait for CI.",
  );
});

Deno.test("an or it cannot read plainly is left to Yes and No", () => {
  assertEquals(labels("Is it a bug or a feature?"), null);
  assertEquals(labels("Should I do A, B or C?"), null);
  assertEquals(labels("Should I do A or B or C?"), null);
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
});
