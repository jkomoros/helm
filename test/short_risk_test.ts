// The short-window warning: an account on pace to hit its 5-hour limit
// before that window resets is flagged, and new work goes elsewhere first.
import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import { shortHitAt, shortRate } from "../src/host/forecast.ts";
import {
  chooseProfile,
  shortRisk,
  shortRiskGlance,
  shortRiskLine,
} from "../src/shared/usage.ts";
import type { ProfileLimit } from "../src/host/types.ts";
import { rig } from "./bus-rig.ts";

const HOUR = 3_600_000;
const MIN = 60_000;
const NOW = Date.parse("2026-01-01T12:00:00Z");
/** The window began 2 hours ago and resets in 3. */
const RESETS = (NOW + 3 * HOUR) / 1000;

const sample = (
  minutesAgo: number,
  utilization: number,
  resetsAt = RESETS,
) => ({
  at: NOW - minutesAgo * MIN,
  utilization,
  resetsAt,
});

const five = (
  profile: string,
  utilization: number,
  rate: number | null,
  extra: Partial<ProfileLimit> = {},
): ProfileLimit => ({
  profile,
  window: "five_hour",
  status: "allowed",
  utilization,
  resetsAt: RESETS,
  updatedAt: new Date(NOW).toISOString(),
  rate,
  ...extra,
});

Deno.test("a 5-hour window's pace is its climb over the last 45 minutes", () => {
  // 0.2 an hour ago (before the look-back), 0.5 now: 0.3 over 45 minutes.
  const rate = shortRate(
    [sample(120, 0), sample(60, 0.2), sample(30, 0.35)],
    { utilization: 0.5, resetsAt: RESETS },
    NOW,
  );
  assertAlmostEquals(rate!, 0.3 / 0.75);
  // With no sample before the look-back, from the first within it.
  const first = shortRate(
    [sample(30, 0.3)],
    { utilization: 0.5, resetsAt: RESETS },
    NOW,
  );
  assertAlmostEquals(first!, 0.2 / 0.5);
  // A sample from the run before the last reset is left out: the average.
  const average = shortRate(
    [sample(60, 0.9, RESETS - 5 * 3600)],
    { utilization: 0.4, resetsAt: RESETS },
    NOW,
  );
  assertAlmostEquals(average!, 0.4 / 2);
});

Deno.test("with too little history the pace is the window's average, or none", () => {
  // A window that began 10 minutes ago: too soon to say.
  const fresh = (NOW + 5 * HOUR - 10 * MIN) / 1000;
  assertEquals(shortRate([], { utilization: 0.3, resetsAt: fresh }, NOW), null);
  // One spent, or with no figures: nothing.
  assertEquals(
    shortRate([], { utilization: 0.3, resetsAt: NOW / 1000 - 1 }, NOW),
    null,
  );
  assertEquals(
    shortRate([], { utilization: null, resetsAt: RESETS }, NOW),
    null,
  );
});

Deno.test("a window hits its limit before the reset only when on pace to", () => {
  // 50% used at 25% an hour: full in 2h, an hour before the reset.
  assertEquals(shortHitAt(five("a", 0.5, 0.25), NOW), NOW + 2 * HOUR);
  // At 10% an hour it would need 5h: it resets first.
  assertEquals(shortHitAt(five("a", 0.5, 0.1), NOW), null);
  // Too little used to warn of, refusing already, or no pace: nothing.
  assertEquals(shortHitAt(five("a", 0.1, 2), NOW), null);
  assertEquals(
    shortHitAt(five("a", 0.9, 1, { status: "rejected" }), NOW),
    null,
  );
  assertEquals(shortHitAt(five("a", 0.5, null), NOW), null);
});

Deno.test("the warning shows for an account on pace, and is quiet otherwise", () => {
  const limits = [five("a", 0.5, 0.25), five("b", 0.5, 0.05)];
  const risk = shortRisk(limits.filter((l) => l.profile === "a"), NOW);
  assertEquals(risk?.hitsAt, NOW + 2 * HOUR);
  assertEquals(shortRisk(limits.filter((l) => l.profile === "b"), NOW), null);
  // The row's own percentage is the week's: the glance says the 5-hour's.
  assert(shortRiskGlance(risk!, NOW).startsWith("5h 50% → ~"));
  const line = shortRiskLine(limits, ["a", "b"], (p) => p.toUpperCase(), NOW);
  assert(line!.text.startsWith("A 5h 50% → ~"));
  assert(line!.title.includes("5-hour window: 50% used, resets "));
  assert(line!.title.includes("On pace to hit its limit ~"));
  assertEquals(
    shortRiskLine([five("b", 0.5, 0.05)], ["b"], (p) => p, NOW),
    null,
  );
  // A blocked account says so instead.
  assertEquals(
    shortRisk([
      five("a", 0.5, 0.25),
      five("a", 1, null, { window: "seven_day", status: "rejected" }),
    ], NOW),
    null,
  );
});

Deno.test("new work goes to an account not about to hit its 5-hour limit", () => {
  // a is the less used, but on pace to hit its limit; b is safe.
  const limits = [five("a", 0.3, 0.4), five("b", 0.6, 0.05)];
  const pick = chooseProfile(["a", "b"], limits, () => false, { now: NOW });
  assertEquals(pick?.profile, "b");
  // With both at risk, the less used still goes.
  const both = [five("a", 0.3, 0.4), five("b", 0.6, 0.4)];
  assertEquals(
    chooseProfile(["a", "b"], both, () => false, { now: NOW })?.profile,
    "a",
  );
  // At risk is not blocked: alone, it is still chosen.
  assertEquals(
    chooseProfile(["a"], limits, () => false, { now: NOW })?.profile,
    "a",
  );
});

Deno.test("the host paces each 5-hour window, and a child goes to the safe account", async () => {
  const r = await rig({ profiles: ["~/.claude-a", "~/.claude-b"] });
  const start = r.clock.now;
  const resetsAt = (start + 4 * HOUR) / 1000;
  // a climbs fast over the last hour; b sits more used but still.
  for (let minute = 0; minute <= 60; minute += 10) {
    r.clock.now = start + minute * MIN;
    r.store.writeLimit({
      profile: "~/.claude-a",
      window: "five_hour",
      status: "allowed",
      utilization: 0.1 + minute / 60 * 0.4,
      resetsAt,
    });
    r.store.writeLimit({
      profile: "~/.claude-b",
      window: "five_hour",
      status: "allowed",
      utilization: 0.6,
      resetsAt,
    });
  }
  const limits = r.host.limits();
  const a = limits.find((l) => l.profile === "~/.claude-a")!;
  const b = limits.find((l) => l.profile === "~/.claude-b")!;
  // From the last sample before the look-back (10 min in, at 1/6 used).
  assertAlmostEquals(a.rate!, (0.5 - (0.1 + 0.4 / 6)) / 0.75, 1e-9);
  assertEquals(b.rate, 0);
  assert(shortRisk([a], r.clock.now));
  const parent = await r.start();
  const child = await r.spawn(parent);
  assertEquals(
    r.host.listSessions().find((s) => s.id === child)?.profile,
    "~/.claude-b",
  );
  await r.host.stop();
});

Deno.test("a session on the top-tier model skips an account refusing that model's week", async () => {
  const r = await rig({ profiles: ["~/.claude-a", "~/.claude-b"] });
  r.driver.models.push({
    id: "fable",
    resolved: "fake-fable-1",
    label: "Fable 1",
    description: "",
    secondary: false,
    default: false,
  });
  const resetsAt = (r.clock.now + 48 * HOUR) / 1000;
  const write = (profile: string, window: string, utilization: number) =>
    r.store.writeLimit({
      profile,
      window,
      status: utilization >= 1 ? "rejected" : "allowed",
      utilization,
      resetsAt,
    });
  write("~/.claude-a", "seven_day", 0.2);
  write("~/.claude-a", "seven_day_scope", 1);
  write("~/.claude-b", "seven_day", 0.5);
  const profileOf = async (model?: string) => {
    const receipt = await r.execute({
      kind: "start",
      trustDirectory: true,
      cwd: "/tmp",
      prompt: "go",
      ...(model ? { model } : {}),
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    return r.host.listSessions().find((s) => s.id === receipt.sessionId)!
      .profile;
  };
  assertEquals(await profileOf(), "~/.claude-a");
  assertEquals(await profileOf("small"), "~/.claude-a");
  assertEquals(await profileOf("fable"), "~/.claude-b");
  await r.host.stop();
});
