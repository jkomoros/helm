import { assertEquals } from "@std/assert";
import type { ProfileLimit } from "../src/host/types.ts";
import { TOP_TIER_MARK } from "../src/client/top-tier.ts";
import {
  profileUsage,
  PROVIDER_MARK,
  providerGlyph,
  resetTime,
  shortProfile,
  shortWindowLabel,
  tightest,
  usageLevel,
  UsagePreference,
} from "../src/client/usage.ts";

function limit(
  window: string,
  utilization: number | null,
  extra: Partial<ProfileLimit> = {},
): ProfileLimit {
  return {
    profile: "~/.gemini",
    window,
    status: "allowed",
    utilization,
    resetsAt: null,
    updatedAt: "2026-12-15T00:00:00Z",
    ...extra,
  };
}

Deno.test("a profile is named without its home and dot", () => {
  assertEquals(shortProfile("~/.claude-second"), "claude-second");
  assertEquals(shortProfile("~/.gemini"), "gemini");
  assertEquals(shortProfile("/Users/a/profiles/work"), "work");
  assertEquals(shortProfile("~"), "~");
});

Deno.test("a window's label fits one short line", () => {
  assertEquals(shortWindowLabel("five_hour"), "5-hour");
  assertEquals(shortWindowLabel("seven_day"), "Weekly");
  assertEquals(shortWindowLabel("3p_five_hour"), "5-hour · other");
  assertEquals(shortWindowLabel("3p_seven_day"), "Weekly · other");
});

Deno.test("the tightest window is the most used, a refusing one first", () => {
  assertEquals(tightest([]), null);
  assertEquals(tightest([limit("five_hour", null)]), null);
  const week = limit("seven_day", 0.4);
  assertEquals(tightest([limit("five_hour", 0.1), week]), week);
  const refused = limit("3p_five_hour", 0.2, { status: "rejected" });
  assertEquals(tightest([week, refused]), refused);
  // Windows the page does not know are left out.
  assertEquals(tightest([limit("odd", 0.99), week]), week);
});

Deno.test("the level warns near the limit and alarms at it", () => {
  assertEquals(usageLevel(null), "ok");
  assertEquals(usageLevel(limit("seven_day", 0.79)), "ok");
  assertEquals(usageLevel(limit("seven_day", 0.8)), "warn");
  assertEquals(usageLevel(limit("seven_day", 0.95)), "full");
  assertEquals(
    usageLevel(limit("seven_day", 0.1, { status: "rejected" })),
    "full",
  );
});

Deno.test("profiles keep their configured order, windows theirs", () => {
  const rows = profileUsage(
    [
      { id: "claude", profiles: ["~/.claude", "~/.claude-second"] },
      { id: "antigravity", profiles: ["~/.gemini"] },
    ],
    [
      limit("3p_seven_day", 0.3),
      limit("seven_day", 0.1),
      limit("five_hour", 0.2),
      limit("seven_day", 0.9, { profile: "~/.claude-second" }),
      limit("seven_day", 0.5, { profile: "~/.elsewhere" }),
    ],
  );
  assertEquals(rows.map((row) => [row.profile, row.provider]), [
    ["~/.claude", "claude"],
    ["~/.claude-second", "claude"],
    ["~/.gemini", "antigravity"],
    ["~/.elsewhere", null],
  ]);
  assertEquals(rows[0].limits, []);
  assertEquals(rows[0].tightest, null);
  assertEquals(rows[2].limits.map((each) => each.window), [
    "five_hour",
    "seven_day",
    "3p_seven_day",
  ]);
  assertEquals(rows[2].tightest?.window, "3p_seven_day");
});

Deno.test("a reset is a time today and a day later on", () => {
  const now = Date.UTC(2026, 11, 15, 12);
  assertEquals(resetTime(null, now), "");
  assertEquals(resetTime(now / 1000 - 60, now), "");
  const soon = resetTime(now / 1000 + 3600, now);
  assertEquals(
    /\d/.test(soon) && !/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)/.test(soon),
    true,
  );
  assertEquals(
    /^[A-Z][a-z]{2}/.test(resetTime(now / 1000 + 3 * 86400, now)),
    true,
  );
});

Deno.test("expanded or collapsed is remembered", () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  assertEquals(new UsagePreference(storage).expanded, false);
  new UsagePreference(storage).set(true);
  assertEquals(new UsagePreference(storage).expanded, true);
  assertEquals(new UsagePreference(null).expanded, false);
});

Deno.test("each provider's mark is its own, and none is the top-tier mark", () => {
  const marks = [...Object.values(PROVIDER_MARK), TOP_TIER_MARK];
  assertEquals(new Set(marks).size, marks.length);
  assertEquals(Object.keys(PROVIDER_MARK).sort(), [
    "antigravity",
    "claude",
    "codex",
  ]);
  assertEquals(providerGlyph("antigravity"), PROVIDER_MARK.antigravity);
  assertEquals(providerGlyph("other"), "O");
});
