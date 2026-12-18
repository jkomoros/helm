import { assertEquals } from "@std/assert";
import type { SpareRun } from "../src/host/spare-run.ts";
import { spareMarks, spareText } from "../src/client/spare-mark.ts";

function run(overrides: Partial<SpareRun>): SpareRun {
  return {
    id: "run-1",
    rootId: "spender",
    profile: "claude-a",
    provider: "claude",
    window: "five_hour",
    budget: 0.4,
    startUtilization: 0.2,
    cutoff: 1_000,
    resetsAt: 2_000,
    startedAt: 0,
    startedBy: "user",
    wrappedAt: null,
    endedAt: null,
    endReason: null,
    endUtilization: null,
    ...overrides,
  } as SpareRun;
}

const session = (
  id: string,
  parentId: string | null = null,
  extra: { teamId?: string; deadline?: { at: number } } = {},
) => ({ id, parentId, ...extra });

Deno.test("a spender's family is spare work, bonus only", () => {
  const marks = spareMarks([
    session("spender"),
    session("child", "spender"),
    session("grandchild", "child"),
    session("other"),
    session("other-child", "other"),
  ], [run({})]);
  assertEquals([...marks.keys()].sort(), ["child", "grandchild", "spender"]);
  assertEquals(marks.get("grandchild")?.rootId, "spender");
  assertEquals(marks.get("child")?.bonusOnly, true);
  assertEquals(marks.get("child")?.stops, 1_000);
});

Deno.test("an offer's team members are spare work, by their deadline", () => {
  const marks = spareMarks([
    session("held", null, { teamId: "team-1", deadline: { at: 1_000 } }),
    session("goes-on", null, { teamId: "team-1" }),
    session("under", "goes-on"),
    session("elsewhere", null, { teamId: "team-2" }),
  ], [run({ id: "run-2", rootId: "team-1", teamId: "team-1" })]);
  assertEquals([...marks.keys()].sort(), ["goes-on", "held", "under"]);
  assertEquals(marks.get("held")?.bonusOnly, true);
  assertEquals(marks.get("goes-on")?.bonusOnly, false);
  assertEquals(marks.get("under")?.bonusOnly, false);
  assertEquals(marks.get("under")?.teamId, "team-1");
});

Deno.test("an ended run marks nothing; a wrapped one stops at the reset", () => {
  const sessions = [session("spender"), session("child", "spender")];
  assertEquals(spareMarks(sessions, [run({ endedAt: 5 })]).size, 0);
  const wrapped = spareMarks(sessions, [run({ wrappedAt: 900 })]);
  assertEquals(wrapped.get("child")?.stops, 2_000);
});

Deno.test("the dream it works on: its own, else its nearest ancestor's", () => {
  const marks = spareMarks([
    session("spender"),
    session("a", "spender"),
    session("a1", "a"),
    session("b", "spender"),
  ], [
    run({
      items: [{
        id: "d1",
        title: "Faster sidebar",
        size: "S",
        kind: "build",
        status: "running",
        sessionId: "a",
      }],
    }),
  ]);
  assertEquals(marks.get("a")?.item, "Faster sidebar");
  assertEquals(marks.get("b")?.item, undefined);
  assertEquals(marks.get("a1")?.item, "Faster sidebar");
});

Deno.test("a loop in stored links ends", () => {
  const marks = spareMarks(
    [session("x", "y"), session("y", "x")],
    [run({})],
  );
  assertEquals(marks.size, 0);
});

Deno.test("the tooltip's words", () => {
  const [mark] = spareMarks([session("spender")], [run({})]).values();
  assertEquals(
    spareText(mark, "claude-a", (ms) => `t${ms}`),
    "Spare quota · claude-a · stops t1000 · bonus only",
  );
});
