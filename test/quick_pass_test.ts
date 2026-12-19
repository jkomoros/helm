import { assert, assertEquals } from "@std/assert";
import {
  keepGoing,
  locked,
  noteAnswered,
  noteSeen,
  readPass,
  refuses,
  remaining,
  silenced,
  startPass,
  tallyLine,
  timeUp,
  visibleNeeds,
  writePass,
} from "../src/client/quick-pass.ts";

const NOW = 1_000_000;
const on = { minutes: 5, oneAnswer: true, freeze: true };

Deno.test("freeze shows only what Needs you listed at the start", () => {
  const pass = startPass(on, ["a", "b"], NOW);
  const needing = [{ id: "a" }, { id: "c" }, { id: "d" }];
  const { shown, heldBack } = visibleNeeds(pass, needing);
  assertEquals(shown.map((each) => each.id), ["a"]);
  assertEquals(heldBack, 2);
  assert(silenced(pass, "c"));
  assert(!silenced(pass, "a"));
});

Deno.test("without freeze, everything shows and chimes", () => {
  const pass = startPass({ ...on, freeze: false }, ["a"], NOW);
  const { shown, heldBack } = visibleNeeds(pass, [{ id: "a" }, { id: "c" }]);
  assertEquals(shown.length, 2);
  assertEquals(heldBack, 0);
  assert(!silenced(pass, "c"));
  assertEquals(visibleNeeds(null, [{ id: "x" }]).heldBack, 0);
});

Deno.test("one answer each locks a session once answered", () => {
  let pass = startPass(on, ["a", "b"], NOW);
  assert(!refuses(pass, { kind: "prompt", sessionId: "a" }));
  pass = noteAnswered(pass, "a");
  assert(locked(pass, "a"));
  assert(refuses(pass, { kind: "prompt", sessionId: "a" }));
  assert(refuses(pass, { kind: "decide", sessionId: "a" }));
  // Not answering: reading, archiving, parking.
  assert(!refuses(pass, { kind: "archive", sessionId: "a" }));
  assert(!refuses(pass, { kind: "prompt", sessionId: "b" }));
  assertEquals(noteAnswered(pass, "a"), pass);
});

Deno.test("without one answer each, answers count but nothing locks", () => {
  let pass = startPass({ ...on, oneAnswer: false }, ["a", "b"], NOW);
  pass = noteAnswered(pass, "a");
  assert(!locked(pass, "a"));
  assert(!refuses(pass, { kind: "prompt", sessionId: "a" }));
  assertEquals(tallyLine(pass), "answered 1 of 2");
});

Deno.test("the tally counts answers of what was listed", () => {
  let pass = startPass({ ...on, freeze: false }, ["a", "b"], NOW);
  pass = noteSeen(pass, ["a", "b", "c"]);
  pass = noteAnswered(noteAnswered(pass, "a"), "z");
  assertEquals(tallyLine(pass), "answered 1 of 3");
  assertEquals(noteSeen(pass, ["a"]), pass);
});

Deno.test("time runs out at the end, and the countdown says so", () => {
  const pass = startPass(on, [], NOW);
  assertEquals(pass.endsAt, NOW + 5 * 60_000);
  assertEquals(remaining(pass, NOW), "5:00");
  assertEquals(remaining(pass, NOW + 53_500), "4:07");
  assert(!timeUp(pass, pass.endsAt - 1));
  assert(timeUp(pass, pass.endsAt));
  assertEquals(remaining(pass, pass.endsAt + 9000), "0:00");
});

Deno.test("keep going adds five minutes from now once time is up", () => {
  const pass = startPass(on, [], NOW);
  const late = pass.endsAt + 60_000;
  const more = keepGoing(pass, late);
  assertEquals(more.endsAt, late + 5 * 60_000);
  assert(!timeUp(more, late));
  // Before time is up, from the end.
  assertEquals(keepGoing(pass, NOW).endsAt, pass.endsAt + 5 * 60_000);
});

Deno.test("a bad duration falls back to five minutes", () => {
  assertEquals(
    startPass({ ...on, minutes: Number.NaN }, [], NOW).endsAt,
    NOW + 5 * 60_000,
  );
});

Deno.test("the pass survives storage", () => {
  const pass = noteAnswered(startPass(on, ["a"], NOW), "a");
  assertEquals(readPass(writePass(pass)), pass);
  assertEquals(readPass(null), null);
  assertEquals(readPass("{nope"), null);
  assertEquals(readPass('{"startedAt":1}'), null);
});
