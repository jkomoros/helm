import { assertEquals } from "@std/assert";
import {
  ancestors,
  parsePlace,
  placeHash,
  RailState,
  rowMark,
  runningIn,
  subagentTree,
} from "../src/client/subagents.ts";
import type { SubagentSummary } from "../src/host/types.ts";

const agent = (
  id: string,
  parentId: string | null,
  state: SubagentSummary["state"] = "done",
): SubagentSummary => ({
  id,
  parentId,
  description: id,
  state,
  seq: 1,
  messageable: true,
  promotedTo: null,
});

Deno.test("sub-agents nest to any depth, each level oldest first", () => {
  const tree = subagentTree([
    agent("a", null),
    agent("b", "a", "running"),
    agent("c", "b", "running"),
    agent("d", null),
    agent("e", "a"),
    // One whose parent was left out of the summary stands at the top.
    agent("f", "gone"),
  ]);
  const shape = (nodes: typeof tree): unknown =>
    nodes.map((node) => [node.agent.id, shape(node.children)]);
  assertEquals(shape(tree), [
    ["a", [["b", [["c", []]]], ["e", []]]],
    ["d", []],
    ["f", []],
  ]);
  assertEquals(runningIn(tree), 2);
});

Deno.test("open rows are kept across a reload", () => {
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  };
  const first = new RailState(storage);
  first.toggle("session-1");
  first.toggle("call-1");
  first.toggle("call-1");
  const second = new RailState(storage);
  assertEquals(second.isOpen("session-1"), true);
  assertEquals(second.isOpen("call-1"), false);
});

Deno.test("an open sub-agent is in the address, and read back from it", () => {
  assertEquals(parsePlace("#/s/abc-1"), {
    sessionId: "abc-1",
    subagentId: null,
  });
  assertEquals(placeHash("abc-1"), "#/s/abc-1");
  for (const id of ["toolu_01X", "odd/id with space"]) {
    assertEquals(parsePlace(placeHash("abc-1", id)), {
      sessionId: "abc-1",
      subagentId: id,
    });
  }
  assertEquals(parsePlace(""), null);
  assertEquals(parsePlace("#key=00"), null);
  assertEquals(parsePlace("#/s/abc/a/"), null);
  assertEquals(parsePlace("#/s/abc/a/%E0%A4%A"), null);
});

Deno.test("the sidebar marks only the innermost open row as current", () => {
  const agents = [agent("a", null), agent("b", "a"), agent("c", "b")];
  assertEquals(ancestors(agents, "c").map((each) => each.id), ["b", "a"]);
  // A loop in what was reported does not hang.
  assertEquals(
    ancestors([agent("x", "y"), agent("y", "x")], "x").map((each) => each.id),
    ["y"],
  );
  const session = { sessionId: "s", subagentId: null };
  const row = (subagentId: string | null) => ({ sessionId: "s", subagentId });
  // The session alone: its row is current, no sub-agent's is.
  assertEquals(rowMark(row(null), session, agents), "current");
  assertEquals(rowMark(row("a"), session, agents), "");
  // A sub-agent of a sub-agent open: it is current, what it is under holds it.
  const deep = row("b");
  assertEquals(rowMark(row("b"), deep, agents), "current");
  assertEquals(rowMark(row("a"), deep, agents), "holds-current");
  assertEquals(rowMark(row(null), deep, agents), "holds-current");
  assertEquals(rowMark(row("c"), deep, agents), "");
  // Another session's rows are not marked.
  assertEquals(rowMark({ sessionId: "t", subagentId: null }, deep, agents), "");
  assertEquals(rowMark(row(null), null, agents), "");
});
