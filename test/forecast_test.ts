import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import {
  coverageGap,
  forecastCoverage,
  usageRate,
  WEEK_MS,
} from "../src/host/forecast.ts";
import { Store } from "../src/host/store.ts";
import type { ProfileLimit } from "../src/host/types.ts";
import {
  durationGlance,
  forecastLine,
  whenGlance,
} from "../src/shared/usage.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-16T12:00:00Z");

function sample(hoursAgo: number, utilization: number, resetsAt = 1) {
  return { at: NOW - hoursAgo * HOUR, utilization, resetsAt };
}

Deno.test("the rate is the last day's climb, nights and all", () => {
  // 10 points over the day, from a figure kept before it began.
  const samples = [sample(30, 0.2), sample(20, 0.25), sample(2, 0.3)];
  const rate = usageRate(samples, { utilization: 0.3, resetsAt: 1 }, NOW);
  assertAlmostEquals(rate!, 0.1 / 24);
});

Deno.test("a new week counts from 0 in the climb", () => {
  const samples = [sample(23, 0.9, 1), sample(1, 0.12, 2)];
  const rate = usageRate(samples, { utilization: 0.12, resetsAt: 2 }, NOW);
  assertAlmostEquals(rate!, 0.12 / 23);
});

Deno.test("with little history the rate is the window's average", () => {
  const resetsAt = (NOW + 5 * 24 * HOUR) / 1000; // two days in
  const rate = usageRate([sample(3, 0.1)], { utilization: 0.4, resetsAt }, NOW);
  assertAlmostEquals(rate!, 0.4 / 48);
  assertEquals(usageRate([], { utilization: 0.4, resetsAt: null }, NOW), null);
});

function account(profile: string, used: number, resetsInH: number | null) {
  return {
    profile,
    used,
    resetsAt: resetsInH === null ? null : NOW + resetsInH * HOUR,
    rate: 0,
  };
}

Deno.test("accounts with room to their resets leave no gap", () => {
  const accounts = [
    { ...account("a", 0.5, 48), rate: 0.005 },
    account("b", 0.2, 100),
  ];
  assertEquals(coverageGap(accounts, NOW), null);
});

Deno.test("a gap runs from the last account out to the first reset", () => {
  // 1.0 of room left between them, at 0.05 an hour: dry 20h out.
  const accounts = [
    { ...account("a", 0.6, 60), rate: 0.03 },
    { ...account("b", 0.4, 40), rate: 0.02 },
  ];
  const gap = coverageGap(accounts, NOW)!;
  assertAlmostEquals(gap.start, NOW + 20 * HOUR, 60_000);
  assertEquals(gap.end, NOW + 40 * HOUR);
});

Deno.test("dry now when every account is full", () => {
  const gap = coverageGap([account("a", 1, 5)], NOW)!;
  assertEquals(gap, { start: NOW, end: NOW + 5 * HOUR });
});

Deno.test("an unused account is fresh, its week starting when drawn on", () => {
  // a is out in 10h; b takes the pace on and lasts.
  const accounts = [
    { ...account("a", 0.9, 30), rate: 0.01 },
    account("b", 0, null),
  ];
  assertEquals(coverageGap(accounts, NOW), null);
});

Deno.test("demand goes where helm places it: the quota soonest unused", () => {
  // a is half used and resets in a day; b, busy, resets in 6 days. helm
  // places new work on a first (its half would go unused), so a's room is
  // spent before its reset: dry 110h out. Drawing from the least used (b)
  // first would leave a's room to lapse, and run dry at 97h.
  const accounts = [
    account("a", 0.5, 24),
    { ...account("b", 0.1, 150), rate: 0.02 },
  ];
  const gap = coverageGap(accounts, NOW)!;
  assertAlmostEquals(gap.start, NOW + 110 * HOUR, 60_000);
  assertEquals(gap.end, NOW + 150 * HOUR);
});

function limit(
  profile: string,
  utilization: number,
  resetsInH: number,
  rate: number | null,
): ProfileLimit {
  return {
    profile,
    window: "seven_day",
    status: "allowed",
    utilization,
    resetsAt: (NOW + resetsInH * HOUR) / 1000,
    updatedAt: "",
    rate,
  };
}

Deno.test("the forecast leaves out reserve accounts and providers unknown", () => {
  const providers = [
    { id: "claude", profiles: ["p", "r"] },
    { id: "codex", profiles: ["c"] },
  ];
  const limits = [
    limit("p", 0.8, 50, 0.01),
    limit("r", 0, 100, 0),
    { ...limit("c", 0.1, 50, null), window: "five_hour" },
  ];
  const forecasts = forecastCoverage(
    providers,
    limits,
    (profile) => profile !== "r",
    NOW,
  );
  assertEquals(forecasts.length, 1);
  assertEquals(forecasts[0].accounts, 1);
  assertAlmostEquals(forecasts[0].gap!.start, NOW + 20 * HOUR, 60_000);
  assertEquals(forecasts[0].gap!.end, NOW + 50 * HOUR);
});

Deno.test("the line says on track, or who runs dry when", () => {
  assertEquals(forecastLine([], (id) => id, NOW), null);
  const ok = forecastLine(
    [{ provider: "claude", accounts: 4, demand: 0.38 / 24, gap: null }],
    () => "Claude",
    NOW,
  )!;
  assertEquals(ok.level, "ok");
  assertEquals(ok.text, "On track");
  assert(
    ok.title.includes("Claude: ~38% of an account a day across 4 accounts"),
  );
  const dry = forecastLine(
    [{
      provider: "claude",
      accounts: 4,
      demand: 0.1,
      gap: { start: NOW, end: NOW + 18 * HOUR },
    }],
    () => "Claude",
    NOW,
  )!;
  assertEquals(dry.level, "warn");
  assertEquals(
    dry.text,
    `Claude dry now · back ${whenGlance(NOW + 18 * HOUR, NOW)}`,
  );
  assert(dry.title.includes("~18h without it"), dry.title);
  const later = forecastLine(
    [{
      provider: "claude",
      accounts: 2,
      demand: 0.1,
      gap: { start: NOW + 37 * HOUR, end: NOW + 96 * HOUR },
    }],
    () => "Claude",
    NOW,
  )!;
  assertEquals(
    later.text,
    `Claude dry in 1d 13h · back ${whenGlance(NOW + 96 * HOUR, NOW)}`,
  );
  assert(later.title.includes(", in 1d 13h;"), later.title);
  assert(later.title.includes("~2d 11h without it"), later.title);
  const open = forecastLine(
    [{
      provider: "claude",
      accounts: 1,
      demand: 0.1,
      gap: { start: NOW + 30 * 60_000, end: null },
    }],
    () => "Claude",
    NOW,
  )!;
  assertEquals(open.text, "Claude dry in 30m");
});

Deno.test("a duration reads as tightly as it can", () => {
  assertEquals(durationGlance(20_000), "1m");
  assertEquals(durationGlance(45 * 60_000), "45m");
  assertEquals(durationGlance(13 * HOUR), "13h");
  assertEquals(durationGlance(48 * HOUR), "2d");
  assertEquals(durationGlance(37 * HOUR), "1d 13h");
});

Deno.test("the store keeps a figure when it moves, and prunes old ones", () => {
  let now = NOW;
  const store = new Store(":memory:", () => new Date(now));
  const write = (utilization: number) =>
    store.writeLimit({
      profile: "p",
      window: "seven_day",
      status: "allowed",
      utilization,
      resetsAt: 1,
    });
  write(0.1);
  now += 60_000;
  write(0.1); // unchanged, a minute on: not kept
  write(0.2);
  now += 10 * 60_000;
  write(0.2); // unchanged, but 10 minutes on: kept
  assertEquals(
    store.limitSamples(0, "seven_day").map((one) => one.utilization),
    [0.1, 0.2, 0.2],
  );
  now += WEEK_MS + 2 * 24 * HOUR;
  write(0.3);
  assertEquals(
    store.limitSamples(0, "seven_day").map((one) => one.utilization),
    [0.3],
  );
  store.close();
});

Deno.test("the forecast's read of a window uses an index", () => {
  const store = new Store(":memory:");
  const plan = store.database.prepare(
    `EXPLAIN QUERY PLAN SELECT * FROM limit_samples WHERE window = ? AND at >= ?
     ORDER BY at`,
  ).all("five_hour", 0).map((row) => String(row.detail)).join("\n");
  assert(plan.includes("USING INDEX limit_samples_by_window_at"), plan);
  assert(!plan.includes("TEMP B-TREE"), plan);
  store.close();
});
