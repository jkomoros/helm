import { assertEquals } from "@std/assert";
import { markStale, STALE_HOURS, STALE_TURNS } from "../src/host/mark-stale.ts";
import {
  markOrder,
  settledLine,
  staleNote,
} from "../src/client/overview-model.ts";
import type { OverviewMark } from "../src/host/types.ts";

const NOW = Date.parse("2026-12-16T12:00:00Z");
const hoursAgo = (hours: number) =>
  new Date(NOW - hours * 3_600_000).toISOString();

function mark(
  label: string,
  extra: Partial<OverviewMark> = {},
): OverviewMark {
  return {
    seq: 1,
    label,
    version: 2,
    text: `Needs you: run the ${label} thing`,
    author: "agent",
    origin: "agent",
    source: null,
    at: hoursAgo(1),
    turnsAgo: 0,
    previous: null,
    decision: null,
    reviews: [],
    reviewedBefore: null,
    ...extra,
  };
}

Deno.test("a report folds once the user has replied since; a pitch or plan waits for a decision", () => {
  assertEquals(markStale(mark("report"), NOW), null);
  assertEquals(
    markStale(mark("report", { repliedSince: true }), NOW),
    "replied",
  );
  assertEquals(
    markStale(mark("done-when", { repliedSince: true }), NOW),
    "replied",
  );
  assertEquals(markStale(mark("pitch", { repliedSince: true }), NOW), null);
  assertEquals(markStale(mark("plan", { repliedSince: true }), NOW), null);
  // One the user marked themselves is theirs to keep.
  assertEquals(
    markStale(mark("report", { repliedSince: true, origin: "human" }), NOW),
    null,
  );
});

Deno.test("any mark ages out by turns, or by hours once the session moved on", () => {
  assertEquals(
    markStale(mark("report", { turnsAgo: STALE_TURNS - 1 }), NOW),
    null,
  );
  assertEquals(
    markStale(mark("report", { turnsAgo: STALE_TURNS }), NOW),
    "old",
  );
  const day = hoursAgo(STALE_HOURS + 1);
  assertEquals(markStale(mark("report", { at: day, turnsAgo: 1 }), NOW), "old");
  // The newest turn's mark is where the session stands, however old.
  assertEquals(markStale(mark("report", { at: day, turnsAgo: 0 }), NOW), null);
  assertEquals(markStale(mark("report", { at: "", turnsAgo: 1 }), NOW), null);
  // A pitch or plan no one has answered still waits on the user.
  assertEquals(markStale(mark("pitch", { turnsAgo: 40 }), NOW), null);
  assertEquals(markStale(mark("plan", { at: day, turnsAgo: 1 }), NOW), null);
  assertEquals(
    markStale(mark("plan", { at: day, turnsAgo: 1, repliedSince: true }), NOW),
    "old",
  );
  // One the user made is theirs, however old.
  assertEquals(
    markStale(mark("done-when", { origin: "human", turnsAgo: 40 }), NOW),
    null,
  );
});

Deno.test("stale marks fold below the open ones and read as history", () => {
  const order = markOrder([
    mark("report", { seq: 9, turnsAgo: 35 }),
    mark("plan", { seq: 8 }),
    mark("pitch", { seq: 7, turnsAgo: 2, repliedSince: true }),
  ], NOW);
  assertEquals(
    order.map((each) => [each.mark.label, each.settled, each.stale]),
    [["pitch", false, null], ["plan", false, null], ["report", true, "old"]],
  );
  assertEquals(
    settledLine(order[2].mark, order[2].stale),
    "report v2 · 35 turns ago",
  );
  assertEquals(
    settledLine(mark("report", { turnsAgo: 0 }), "replied"),
    "report v2 · you replied since",
  );
  assertEquals(
    staleNote(order[2].mark),
    "From 35 turns ago, may be out of date",
  );
});
