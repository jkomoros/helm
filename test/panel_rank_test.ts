// <helm-rank>: touch drag, rich items, remove, and a new list that keeps
// what the user did (docs/agent-panels.md, "A visual queue").
import { assert, assertEquals } from "@std/assert";
import {
  autoscrollStep,
  EDGE,
  STEP_MAX,
} from "../src/client/panel-autoscroll.ts";
import { PANEL_KIT } from "../src/web/panel-kit.ts";
import { RANK_MERGE } from "../src/web/rank-merge.ts";

type Merge = (
  current: string[],
  incoming: string[],
  removed: string[],
  edited: boolean,
) => { order: string[]; removed: string[] };
const mergeRank = new Function(`${RANK_MERGE}; return mergeRank;`)() as Merge;

Deno.test("a new list is the agent's order until the user changes it", () => {
  assertEquals(mergeRank(["a", "b"], ["c", "b", "a"], [], false), {
    order: ["c", "b", "a"],
    removed: [],
  });
});

Deno.test("a new list keeps the user's order, and puts new items where the agent did", () => {
  // The user put c first; the agent adds y at the top and x after a.
  assertEquals(
    mergeRank(["c", "a", "b"], ["y", "a", "x", "b", "c"], [], true).order,
    ["y", "c", "a", "x", "b"],
  );
  // And drops b.
  assertEquals(
    mergeRank(["c", "a", "b"], ["y", "a", "x", "c"], [], true).order,
    ["y", "c", "a", "x"],
  );
});

Deno.test("what the user removed stays removed while the agent lists it", () => {
  assertEquals(mergeRank(["a", "c"], ["a", "b", "c"], ["b"], true), {
    order: ["a", "c"],
    removed: ["b"],
  });
  // Dropped by the agent too: forgotten, so a later one of that id shows.
  assertEquals(mergeRank(["a", "c"], ["a", "c"], ["b"], true).removed, []);
});

Deno.test("a drag near the edge scrolls, faster nearer it, and not in the middle", () => {
  assertEquals(autoscrollStep(300, 0, 600), 0);
  assert(autoscrollStep(590, 0, 600) > 0);
  assert(autoscrollStep(10, 0, 600) < 0);
  assert(autoscrollStep(595, 0, 600) > autoscrollStep(600 - EDGE + 5, 0, 600));
  assertEquals(autoscrollStep(900, 0, 600), STEP_MAX);
  assertEquals(autoscrollStep(-50, 0, 600), -STEP_MAX);
  // A short view keeps a still middle.
  assertEquals(autoscrollStep(50, 0, 100), 0);
  assertEquals(autoscrollStep(NaN, 0, 600), 0);
  assertEquals(autoscrollStep(10, 600, 0), 0);
});

Deno.test("the kit's script parses, and the rank has its touch drag and rich items", () => {
  const script = PANEL_KIT.slice(
    PANEL_KIT.indexOf("<script>") + 8,
    PANEL_KIT.indexOf("</script>"),
  );
  new Function(script); // throws on a syntax error
  for (
    const needed of [
      "function mergeRank(",
      'addEventListener("touchmove"',
      "{ passive: false }",
      "setPointerCapture",
      "LONG_PRESS",
      "kit.autoscroll(",
      "module.snapshot(",
      "hk-meta",
      'hasAttribute("removable")',
      "this.pending = list",
    ]
  ) assert(script.includes(needed), needed);
  assert(PANEL_KIT.includes("touch-action: none"));
});
