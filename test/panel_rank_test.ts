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
      "hk-rank-removed",
      "putBack(",
      "this.pending = list",
    ]
  ) assert(script.includes(needed), needed);
  assert(PANEL_KIT.includes("touch-action: none"));
});

type PlaceBack = (
  shown: string[],
  place: { before: string | null; after: string | null } | undefined,
) => number;
const placeBack = new Function(
  `${RANK_MERGE}; return placeBack;`,
)() as PlaceBack;

Deno.test("Restore puts an item back beside the one it was beside", () => {
  // After the item it followed, wherever that is now.
  assertEquals(placeBack(["a", "c", "d"], { before: "c", after: "d" }), 2);
  assertEquals(placeBack(["c", "a", "d"], { before: "a", after: "x" }), 2);
  // That one gone too: before the one it preceded.
  assertEquals(placeBack(["a", "d"], { before: "c", after: "d" }), 1);
  // It was first: first again, if its follower is gone too.
  assertEquals(placeBack(["b", "c"], { before: null, after: "a" }), 0);
  assertEquals(placeBack(["b", "a"], { before: null, after: "a" }), 1);
  // Both gone, or no place known (a reload of an older save): the end.
  assertEquals(placeBack(["a", "b"], { before: "x", after: "y" }), 2);
  assertEquals(placeBack(["a", "b"], undefined), 2);
});
