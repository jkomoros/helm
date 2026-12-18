import { assertEquals } from "@std/assert";
import {
  ancestors,
  DOT_CAP,
  type DotSource,
  failedIn,
  foldSettled,
  parsePlace,
  placeHash,
  RailState,
  rowMark,
  runningIn,
  sessionAncestors,
  shownTone,
  subagentCount,
  subagentTree,
  tallyBelow,
  underDots,
  underLine,
  UNFOLD_MS,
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

Deno.test("a session's ancestors run up its parents, stopping at a loop", () => {
  const parents: Record<string, string | null> = {
    c: "b",
    b: "a",
    a: null,
    x: "y",
    y: "x",
  };
  assertEquals(sessionAncestors((id) => parents[id], "c"), ["b", "a"]);
  assertEquals(sessionAncestors((id) => parents[id], "a"), []);
  assertEquals(sessionAncestors((id) => parents[id], "x"), ["y"]);
  // A parent not known still counts; its own parent is not looked past.
  assertEquals(sessionAncestors((id) => parents[id], "orphan"), []);
});

Deno.test("what is below a session is tallied at every depth, once", () => {
  type S = { id: string; state: "working" | "needs-you" | null };
  const tree: Record<string, S[]> = {
    root: [
      { id: "a", state: "working" },
      { id: "b", state: null },
      { id: "c", state: "needs-you" },
    ],
    b: [{ id: "d", state: "working" }, { id: "e", state: "needs-you" }],
    // A loop back to the top is not walked again.
    d: [{ id: "root", state: "working" }],
  };
  assertEquals(
    tallyBelow("root", (id) => tree[id] ?? [], (each) => each.state),
    { working: 2, needsYou: 2, failed: 0 },
  );
});

Deno.test("the tally below a row counts failed sessions too", () => {
  const tree: Record<
    string,
    { id: string; state: "working" | "needs-you" | "failed" | null }[]
  > = {
    root: [{ id: "a", state: "failed" }, { id: "b", state: "working" }],
    a: [{ id: "c", state: "failed" }],
  };
  assertEquals(
    tallyBelow("root", (id) => tree[id] ?? [], (each) => each.state),
    { working: 1, needsYou: 0, failed: 2 },
  );
});

Deno.test("failed sub-agents are counted at any depth", () => {
  const nodes = subagentTree([
    agent("a", null, "failed"),
    agent("b", null),
    agent("c", "b", "failed"),
    agent("d", "b", "running"),
  ]);
  assertEquals(failedIn(nodes), 2);
});

Deno.test("a folded row says what is under it, all idle or not", () => {
  assertEquals(underLine({ total: 0, working: 0, needsYou: 0 }), "");
  assertEquals(
    underLine({ total: 12, working: 0, needsYou: 0 }),
    "12 sub-agents",
  );
  assertEquals(underLine({ total: 1, working: 0, needsYou: 0 }), "1 sub-agent");
  assertEquals(
    underLine({ total: 12, working: 2, needsYou: 1 }),
    "12 sub-agents · 1 needs you · 2 running",
  );
  assertEquals(
    underLine({ total: 1, working: 1, needsYou: 0 }),
    "1 sub-agent · 1 running",
  );
  assertEquals(
    underLine({ total: 3, working: 0, needsYou: 2 }),
    "3 sub-agents · 2 need you",
  );
  // Failures stay in the summary, before what runs.
  assertEquals(
    underLine({ total: 4, working: 2, needsYou: 0, failed: 1 }),
    "4 sub-agents · 1 failed · 2 running",
  );
});

Deno.test("an unfolded row folds again a day after it was opened", () => {
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  };
  const clock = { now: 0 };
  const rail = new RailState(storage, () => clock.now);
  rail.toggle("s1");
  clock.now = UNFOLD_MS - 1;
  assertEquals(rail.isOpen("s1"), true);
  assertEquals(new RailState(storage, () => clock.now).isOpen("s1"), true);
  clock.now = UNFOLD_MS;
  assertEquals(rail.isOpen("s1"), false);
  assertEquals(new RailState(storage, () => clock.now).isOpen("s1"), false);
  // Toggling a row that folded by age opens it again, for another day.
  rail.toggle("s1");
  assertEquals(rail.isOpen("s1"), true);
});

Deno.test("rows kept open before they expired read as opened now", () => {
  const storage = {
    getItem: () => JSON.stringify(["s1"]),
    setItem: () => {},
  };
  assertEquals(new RailState(storage).isOpen("s1"), true);
});

Deno.test("opening a rail row keeps it open, and is kept", () => {
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  };
  const rail = new RailState(storage);
  rail.open("s1");
  rail.open("s1");
  assertEquals(rail.isOpen("s1"), true);
  assertEquals(new RailState(storage).isOpen("s1"), true);
  rail.toggle("s1");
  assertEquals(new RailState(storage).isOpen("s1"), false);
});

const source = (
  id: string,
  tone: DotSource["tone"],
  below = { working: 0, needsYou: 0 },
): DotSource => ({
  id,
  kind: "session",
  title: id,
  tone,
  status: tone,
  model: "",
  below,
});

Deno.test("a dot takes the most urgent tone under it", () => {
  const none = { working: 0, needsYou: 0 };
  assertEquals(shownTone("idle", none), "idle");
  assertEquals(shownTone("done", { working: 1, needsYou: 0 }), "working");
  assertEquals(shownTone("listening", { working: 2, needsYou: 0 }), "working");
  assertEquals(shownTone("working", { working: 0, needsYou: 1 }), "waiting");
  assertEquals(shownTone("failed", { working: 1, needsYou: 0 }), "failed");
  assertEquals(shownTone("error", { working: 0, needsYou: 1 }), "waiting");
});

Deno.test("dots put what needs you first, then work, then failures, else as made", () => {
  const { dots, more } = underDots([
    source("a", "done"),
    source("b", "working"),
    source("c", "idle", { working: 0, needsYou: 1 }),
    source("d", "failed"),
    source("e", "waiting"),
    source("f", "listening"),
    source("g", "idle", { working: 1, needsYou: 0 }),
  ]);
  assertEquals(dots.map((dot) => dot.id), ["c", "e", "b", "g", "d", "a", "f"]);
  assertEquals(dots.map((dot) => dot.shown), [
    "waiting",
    "waiting",
    "working",
    "working",
    "failed",
    "done",
    "listening",
  ]);
  assertEquals(more, 0);
});

Deno.test("a dot's details say its status, what is live under it, and its model", () => {
  const [dot] = underDots([{
    ...source("a", "idle", { working: 2, needsYou: 1 }),
    status: "Idle",
    model: "Claude Opus 5.5",
  }]).dots;
  assertEquals(
    dot.detail,
    "Idle · 1 under it needs you · 2 under it working · Claude Opus 5.5",
  );
  assertEquals(underDots([source("b", "done")]).dots[0].detail, "done");
});

Deno.test("dots stop at the cap, the rest counted, the urgent kept", () => {
  const many = Array.from(
    { length: 20 },
    (_, i) => source(`s${i}`, i === 19 ? "waiting" : "done"),
  );
  const { dots, more } = underDots(many);
  // One place goes to the "+N", so the line is never wider than the cap.
  assertEquals(dots.length, DOT_CAP - 1);
  assertEquals(more, 20 - (DOT_CAP - 1));
  assertEquals(dots[0].id, "s19");
  const exact = underDots(many.slice(0, DOT_CAP));
  assertEquals(exact.dots.length, DOT_CAP);
  assertEquals(exact.more, 0);
});

Deno.test("sub-agents that ended well fold; running, failed and open stay", () => {
  const tree = subagentTree([
    agent("a", null),
    agent("b", null, "running"),
    agent("c", null, "failed"),
    agent("d", null, "stopped"),
    agent("e", null),
    agent("f", "e", "running"),
    agent("g", null),
  ]);
  const { live, settled } = foldSettled(tree, (each) => each.id === "g");
  assertEquals(live.map((node) => node.agent.id), ["b", "c", "e", "g"]);
  assertEquals(settled.map((node) => node.agent.id), ["a", "d"]);
});

Deno.test("a sub-agents heading counts what runs and what is done", () => {
  assertEquals(
    subagentCount(subagentTree([
      agent("a", null),
      agent("b", "a", "running"),
      agent("c", null),
    ])),
    "1 running · 2 done",
  );
  assertEquals(subagentCount(subagentTree([agent("a", null)])), "1 done");
});
