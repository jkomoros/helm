import { assert, assertEquals } from "@std/assert";
import {
  bucketOf,
  emptyModel,
  guess,
  learn,
  surpriseRate,
} from "../src/client/tell-me.ts";

Deno.test("the bell's rules: asks and questions ring, nudges and instructions don't", () => {
  assertEquals(bucketOf("let me know when CI is green"), "ask");
  assertEquals(bucketOf("ok, go ahead!"), "nudge");
  assertEquals(bucketOf("lgtm"), "nudge");
  assertEquals(bucketOf("why is main red?"), "question");
  assertEquals(bucketOf("Should we split this"), "question");
  assertEquals(bucketOf("rename the button to Save"), "other");
  const model = emptyModel();
  assert(guess("let me know when CI is green", model));
  assert(guess("why is main red?", model));
  assert(!guess("ok, go ahead!", model));
  assert(!guess("rename the button to Save", model));
});

Deno.test("the bell learns from the user's choices, and the newest weigh most", () => {
  const day = 24 * 60 * 60 * 1000;
  let model = emptyModel();
  let now = 0;
  // The user unticks their questions, again and again.
  for (let i = 0; i < 3; i++) {
    model = learn(
      model,
      "what about this?",
      false,
      guess("x?", model, now),
      now,
    );
    now += day;
  }
  assert(!guess("is it done?", model, now));
  // Only the first choice surprised it: one untick taught it.
  assertEquals(Math.round(surpriseRate(model)! * 100), 33);
  // Months later they tick them again: old choices have faded.
  now += 200 * day;
  for (let i = 0; i < 2; i++) {
    model = learn(model, "and now?", true, guess("x?", model, now), now);
  }
  assert(guess("is it done?", model, now));
});
