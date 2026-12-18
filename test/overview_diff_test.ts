import { assert, assertEquals, assertThrows } from "@std/assert";
import { diffOverview, patchOverview } from "../src/web/overview-diff.ts";

const member = (id: string, report: string, status = "idle") => ({
  sessionId: id,
  title: `session ${id}`,
  status,
  report,
});

const base = {
  sessionId: "root",
  status: { status: "working", activity: "Reading a file" },
  marks: [
    { seq: 10, label: "plan", text: "1. one\n2. two" },
    { seq: 12, label: "report", text: "done" },
  ],
  latest: { seq: 30, text: "hello" },
  members: [member("a", "A"), member("b", "B"), member("c", "C")],
  needs: [{ id: "n1", text: "approve" }],
  assumptions: [],
  goal: null,
  keepers: [{ seq: 4, text: "keep" }],
};

const roundTrip = (before: object, after: object) => {
  const diff = diffOverview(before, after);
  assertEquals(patchOverview(before, diff ?? {}), after);
  return diff;
};

Deno.test("the same overview makes no diff", () => {
  assertEquals(diffOverview(base, structuredClone(base)), null);
});

Deno.test("a patched overview is the new one: changes, additions, removals, reordering", () => {
  // A changed field and a changed member.
  roundTrip(base, {
    ...base,
    status: { status: "idle", activity: null },
    members: [member("a", "A"), member("b", "B2", "working"), member("c", "C")],
  });
  // Members reordered, one removed, one added; a mark replaced by a newer one.
  roundTrip(base, {
    ...base,
    members: [member("c", "C"), member("d", "D"), member("a", "A")],
    marks: [{ seq: 14, label: "plan", text: "3. three" }, base.marks[1]],
  });
  // Optional fields gone and new ones set.
  const { keepers: _, ...withoutKeepers } = base;
  roundTrip(base, {
    ...withoutKeepers,
    answer: { seq: 40, text: "yes" },
    goal: { seq: 2, text: "ship it" },
  });
  // Lists emptied and filled.
  roundTrip(base, { ...base, members: [], needs: [] });
  roundTrip({ ...base, members: [] }, base);
  // A list with no unique key goes whole.
  const plain = { ...base, working: [{ title: "x" }, { title: "x" }] };
  const diff = roundTrip(plain, { ...plain, working: [{ title: "y" }] });
  assertEquals(diff?.set?.working, [{ title: "y" }]);
});

Deno.test("items that did not change are not sent, and are reused", () => {
  const after = {
    ...base,
    members: [member("a", "A"), member("b", "B", "working"), member("c", "C")],
  };
  const diff = diffOverview(base, after)!;
  assertEquals(Object.keys(diff.lists!.members.items), ["b"]);
  assertEquals(diff.set, undefined);
  const patched = patchOverview(base, diff);
  assert(patched.members[0] === base.members[0]);
});

Deno.test("a diff that does not fit the overview it is applied to throws", () => {
  const diff = diffOverview(base, {
    ...base,
    members: [member("a", "A"), member("b", "B", "working"), member("c", "C")],
  })!;
  assertThrows(() => patchOverview({ ...base, members: [] }, diff));
  assertThrows(() => patchOverview({ sessionId: "root" }, diff));
});

Deno.test("a small change to a big overview sends far fewer bytes", () => {
  // About the size of a long orchestrator's: 40 members' reports, long marks.
  const big = {
    ...base,
    members: Array.from(
      { length: 40 },
      (_, i) => member(`m${i}`, "report text ".repeat(60)),
    ),
    marks: [
      { seq: 10, label: "plan", text: "a step of the plan\n".repeat(300) },
      { seq: 12, label: "report", text: "what happened\n".repeat(200) },
    ],
  };
  const after = structuredClone(big);
  after.status = { status: "working", activity: "Running tests" };
  after.members[7].status = "working";
  const full = JSON.stringify(after).length;
  const diff = JSON.stringify(roundTrip(big, after)).length;
  assert(full > 30_000, `full ${full}`);
  assert(diff * 20 < full, `diff ${diff} against full ${full}`);
});
