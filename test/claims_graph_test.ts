import { assert, assertEquals } from "@std/assert";
import { byPriority, layoutGraph } from "../src/client/claims-graph.ts";
import type { Claim, ClaimLink, Score } from "../src/host/claims/types.ts";

function claim(id: string, kind: string): Claim {
  return { id, kind, text: id } as Claim;
}

function score(priority: number): Score {
  return { load: 2, uncertainty: 0.5, priority, dependents: 0, reasons: [] };
}

Deno.test("the hotspot graph ranks, groups and keeps within its frame", () => {
  const claims = [claim("a", "git"), claim("b", "git"), claim("c", "")];
  const scores = { a: score(1), b: score(3), c: score(2) };
  const links = [
    { id: 1, from: "a", target: "b", type: "restsOn", state: "confirmed" },
    { id: 2, from: "a", target: "c", type: "related", state: "rejected" },
    { id: 3, from: "a", target: "gone", type: "related", state: "proposed" },
  ] as ClaimLink[];
  assertEquals(byPriority(claims, scores).map((c) => c.id), ["b", "c", "a"]);
  const graph = layoutGraph(claims, scores, links);
  assertEquals(graph.clusters.map((c) => c.name), ["git", "other"]);
  assertEquals(graph.edges.map((edge) => edge.link.id), [1]);
  for (const node of graph.nodes) {
    assert(node.x > 0 && node.x < graph.width);
    assert(node.y > 0 && node.y < graph.height);
  }
  // The same claims give the same picture.
  assertEquals(layoutGraph(claims, scores, links), graph);
  assertEquals(layoutGraph(claims, scores, links, { limit: 1 }).hidden, 2);
});
