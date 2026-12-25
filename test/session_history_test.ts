import { assertEquals } from "@std/assert";
import {
  EMPTY_HISTORY,
  type History,
  HISTORY_CAP,
  parseHistory,
  stepHistory,
  storeHistory,
  visit,
} from "../src/client/session-history.ts";

const all = () => true;
const trail = (...ids: string[]) =>
  ids.reduce((history, id) => visit(history, id), EMPTY_HISTORY as History);

Deno.test("visits go on the end, neighbours collapsed", () => {
  assertEquals(trail("a", "b", "b", "c"), { ids: ["a", "b", "c"], at: 2 });
  assertEquals(trail("a", "b", "a"), { ids: ["a", "b", "a"], at: 2 });
});

Deno.test("back and forward walk the trail", () => {
  let history = trail("a", "b", "c");
  const back = stepHistory(history, false, all, "c")!;
  assertEquals(back.id, "b");
  history = visit(back.history, back.id); // the route landing: no change
  assertEquals(history, { ids: ["a", "b", "c"], at: 1 });
  const again = stepHistory(history, false, all, "b")!;
  assertEquals(again.id, "a");
  assertEquals(stepHistory(again.history, false, all, "a"), null);
  const forward = stepHistory(again.history, true, all, "a")!;
  assertEquals(forward.id, "b");
  assertEquals(stepHistory(history, true, all, "b")?.id, "c");
  assertEquals(stepHistory(trail("a", "b"), true, all, "b"), null);
});

Deno.test("opening another after going back drops what lay ahead", () => {
  const back = stepHistory(trail("a", "b", "c"), false, all, "c")!;
  assertEquals(visit(back.history, "d"), { ids: ["a", "b", "d"], at: 2 });
});

Deno.test("sessions that cannot open, and the open one, are skipped", () => {
  const history = trail("a", "gone", "a", "c");
  const openable = (id: string) => id !== "gone";
  const back = stepHistory(history, false, openable, "c")!;
  assertEquals(back.id, "a");
  // a, gone, a: the second a is the open one, so back goes past both.
  assertEquals(stepHistory(back.history, false, openable, "a"), null);
});

Deno.test("back from a page that is no session returns to the last one", () => {
  const history = trail("a", "b");
  assertEquals(stepHistory(history, false, all, null)?.id, "b");
  assertEquals(stepHistory(history, true, all, null), null);
});

Deno.test("the trail keeps the newest sessions up to its cap", () => {
  const ids = Array.from({ length: HISTORY_CAP + 5 }, (_, i) => `s${i}`);
  const history = trail(...ids);
  assertEquals(history.ids.length, HISTORY_CAP);
  assertEquals(history.ids[0], "s5");
  assertEquals(history.at, HISTORY_CAP - 1);
});

Deno.test("the stored trail round-trips, and nonsense reads as empty", () => {
  const history = { ids: ["a", "b", "c"], at: 1 };
  assertEquals(parseHistory(storeHistory(history)), history);
  assertEquals(parseHistory(null), EMPTY_HISTORY);
  assertEquals(parseHistory("{"), EMPTY_HISTORY);
  assertEquals(parseHistory('{"ids":["a",3],"at":9}'), { ids: ["a"], at: 0 });
});
