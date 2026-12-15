import { assertEquals } from "@std/assert";
import { RailState, runningIn, subagentTree } from "../src/client/subagents.ts";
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
