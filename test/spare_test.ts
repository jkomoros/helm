import { assertAlmostEquals, assertEquals } from "@std/assert";
import {
  busiest,
  rush,
  spareOf,
  spendable,
  spendableForPeers,
} from "../src/host/spare.ts";
import type { ProfileLimit } from "../src/host/types.ts";
import { spareLine } from "../src/client/usage.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-16T12:00:00Z");

function at(
  hoursAgo: number,
  utilization: number,
  profile = "a",
  resetsAt = 1,
) {
  return { profile, at: NOW - hoursAgo * HOUR, utilization, resetsAt };
}

function limit(
  window: string,
  utilization: number,
  resetsInH: number,
  status = "allowed",
): ProfileLimit {
  return {
    profile: "a",
    window,
    status,
    utilization,
    resetsAt: (NOW + resetsInH * HOUR) / 1000,
    updatedAt: "",
  };
}

// A user who once used 30% of the week in 3 hours, and little else.
const RUSH = [
  at(100, 0.1),
  at(50, 0.1),
  at(49, 0.2),
  at(48, 0.3),
  at(47, 0.4),
  at(1, 0.42),
];

Deno.test("the busiest stretch is the worst rush of its length", () => {
  assertAlmostEquals(busiest(RUSH, 3 * HOUR, NOW)!.most, 0.3);
  assertAlmostEquals(busiest(RUSH, 1 * HOUR, NOW)!.most, 0.1);
  assertAlmostEquals(busiest(RUSH, 99 * HOUR, NOW)!.most, 0.32);
});

Deno.test("a climb between two readings counts in proportion", () => {
  // 0.4 over 4 hours, read only at its ends: 2 hours hold 0.2.
  const sparse = [at(10, 0.1), at(6, 0.5), at(1, 0.5)];
  assertAlmostEquals(busiest(sparse, 2 * HOUR, NOW)!.most, 0.2);
});

Deno.test("a new reset counts from 0, and accounts are summed", () => {
  const samples = [
    at(5, 0.9, "a", 1),
    at(4, 0.1, "a", 2),
    at(5, 0, "b"),
    at(4, 0.05, "b"),
  ];
  assertAlmostEquals(busiest(samples, 1 * HOUR, NOW)!.most, 0.15);
});

Deno.test("past the history kept, a rush is three times the pace", () => {
  const samples = [at(10, 0), at(0, 0.1)];
  // The pace known: the worst seen, or 3 × pace over the span.
  assertAlmostEquals(rush(samples, 20 * HOUR, NOW, 0.001)!, 0.1);
  assertAlmostEquals(rush(samples, 20 * HOUR, NOW, 0.005)!, 0.3);
  // No pace: the worst seen, stretched.
  assertAlmostEquals(rush(samples, 20 * HOUR, NOW)!, 0.2);
  assertEquals(rush([at(0.5, 0)], HOUR, NOW), null);
});

Deno.test("the nearer the reset, the more is spendable", () => {
  const week = (h: number) => spendable(limit("seven_day", 0.42, h), RUSH, NOW);
  // Three days out, the worst three days (0.32 × 1.25) are kept back.
  assertAlmostEquals(week(72)!, 0.58 - 0.4);
  // Three hours out, the worst three hours.
  assertAlmostEquals(week(3)!, 0.58 - 0.375);
  // In the last minutes, only the floor.
  assertAlmostEquals(week(0.1)!, 0.58 - 0.1);
});

Deno.test("nothing is spendable from a refusing or passed window", () => {
  assertEquals(spendable(limit("seven_day", 0.1, 3, "rejected"), RUSH, NOW), 0);
  assertEquals(spendable(limit("seven_day", 0.1, -1), RUSH, NOW), 0);
  assertEquals(spendable(limit("seven_day", 0.1, 3), [], NOW), null);
});

Deno.test("a 5-hour window is capped by its week", () => {
  const limits = [limit("five_hour", 0, 2), limit("seven_day", 0.8, 100)];
  const quiet = [at(100, 0), at(0, 0)];
  const result = spendableForPeers(
    limits,
    (window) => window === "seven_day" ? RUSH : quiet,
    NOW,
  ).get("a")!;
  assertAlmostEquals(result.get("five_hour")!, 0);
  assertAlmostEquals(result.get("seven_day")!, 0);
  const roomy = spendableForPeers(
    [limit("five_hour", 0, 2), limit("seven_day", 0.01, 100)],
    () => quiet,
    NOW,
  ).get("a")!;
  // The 5-hour window keeps its floor (0.9), the week its own (0.89).
  assertAlmostEquals(roomy.get("five_hour")!, 0.89);
});

Deno.test("a rush is met by the provider's whole pool", () => {
  // Four accounts, summed busiest 3.5 hours 0.43; this one 52% used and
  // resetting in 3.5 hours, the others with room to spare.
  const rushed = [at(30, 0.1), at(28, 0.53), at(1, 0.53)];
  const mine = limit("seven_day", 0.52, 3.5);
  // Alone, the rush (0.43 × 1.25) keeps back more than is unused.
  assertEquals(spendable(mine, rushed, NOW), 0);
  const peer = (profile: string, utilization: number) => ({
    ...limit("seven_day", utilization, 100),
    profile,
  });
  const shares = spendableForPeers(
    [mine, peer("b", 0.74), peer("c", 0.51), peer("d", 0.25)],
    () => rushed,
    NOW,
  );
  // With the others' room, only the floor is kept back here.
  assertAlmostEquals(shares.get("a")!.get("seven_day")!, 0.48 - 0.1);
  // Offered once: the next to reset counts on what is left of the pool.
  const tight = spendableForPeers(
    [mine, { ...peer("b", 0.6), resetsAt: mine.resetsAt! + 1 }],
    () => rushed,
    NOW,
  );
  // a: min(0.38, 0.48 + 0.4 - 0.43 × 1.25).
  assertAlmostEquals(tight.get("a")!.get("seven_day")!, 0.3425);
  // b, 100 hours out: its longer rush, less what a was offered, leaves none.
  assertAlmostEquals(tight.get("b")!.get("seven_day")!, 0);
});

Deno.test("the spare offered is the window that resets soonest", () => {
  const limits = [
    { ...limit("five_hour", 0, 2), spendable: 0.9 },
    { ...limit("seven_day", 0, 100), spendable: 0.5 },
    { ...limit("seven_day_opus", 0, 1), spendable: 0.9 },
  ];
  const spare = spareOf(limits, NOW)!;
  assertEquals(spare.window, "five_hour");
  assertEquals(spare.cutoff, NOW + 2 * HOUR - 15 * 60_000);
  // Too little, or past the cutoff: none.
  assertEquals(
    spareOf([{ ...limit("five_hour", 0, 2), spendable: 0.01 }], NOW),
    null,
  );
  assertEquals(
    spareOf([{ ...limit("five_hour", 0, 0.1), spendable: 0.9 }], NOW),
    null,
  );
});

Deno.test("the usage line offers the spare that resets soonest", () => {
  const limits = [
    { ...limit("five_hour", 0, 2), profile: "~/.gemini", spendable: 0.85 },
    { ...limit("seven_day", 0, 30), profile: "~/.codex", spendable: 0.4 },
    { ...limit("seven_day", 0, 30), profile: "~/.claude", spendable: 0.01 },
  ];
  const line = spareLine(limits, (profile) => profile.slice(3), NOW)!;
  assertEquals(line.text.startsWith("✦ gemini ~85% spare until "), true);
  assertEquals(line.title.split("\n").length, 4);
  assertEquals(spareLine(limits.slice(2), (p) => p, NOW), null);
});
