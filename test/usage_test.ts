import { assertEquals } from "@std/assert";
import type { ProfileLimit } from "../src/host/types.ts";
import { TOP_TIER_MARK } from "../src/client/top-tier.ts";
import {
  current,
  isExpired,
  leastUsedProfile,
  nextReset,
  profileLoad,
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

const NOW = Date.UTC(2026, 11, 16, 12);
const LATER = NOW / 1000 + 3600;
const EARLIER = NOW / 1000 - 3600;
const on = (
  profile: string,
  window: string,
  used: number | null,
  extra: Partial<ProfileLimit> = {},
) => limit(window, used, { profile, resetsAt: LATER, ...extra });
const none = () => false;

Deno.test("a profile's load is its tightest window still running", () => {
  assertEquals(
    profileLoad([on("a", "five_hour", 0.2), on("a", "seven_day", 0.6)], NOW),
    0.6,
  );
  // A window whose reset has passed is spent.
  assertEquals(
    profileLoad([
      on("a", "five_hour", 0.9, { resetsAt: EARLIER }),
      on("a", "seven_day", 0.3),
    ], NOW),
    0.3,
  );
  // Every window reset: known fresh.
  assertEquals(
    profileLoad([on("a", "five_hour", 0.9, { resetsAt: EARLIER })], NOW),
    0,
  );
  // A refusing window is full.
  assertEquals(
    profileLoad([on("a", "five_hour", 0.5, { status: "rejected" })], NOW),
    1,
  );
  // Windows the page does not show, and none at all: unknown.
  assertEquals(profileLoad([on("a", "overage", 0.1)], NOW), null);
  assertEquals(profileLoad([], NOW), null);
});

Deno.test("a new session starts on the least used profile", () => {
  const limits = [
    on("a", "five_hour", 0.7),
    on("b", "five_hour", 0.1),
    on("b", "seven_day", 0.4),
    on("c", "seven_day", 0.3),
  ];
  assertEquals(
    leastUsedProfile(["a", "b", "c"], limits, none, undefined, NOW),
    "c",
  );
});

Deno.test("a reserve profile is never the least used", () => {
  const limits = [on("a", "five_hour", 0.9), on("r", "five_hour", 0)];
  const reserve = (profile: string) => profile === "r";
  assertEquals(
    leastUsedProfile(["a", "r"], limits, reserve, undefined, NOW),
    "a",
  );
  assertEquals(leastUsedProfile(["r"], limits, reserve, undefined, NOW), null);
  assertEquals(leastUsedProfile([], limits, reserve, undefined, NOW), null);
});

Deno.test("a profile with no figures comes between roomy and tight", () => {
  const roomy = [on("a", "five_hour", 0.79)];
  assertEquals(leastUsedProfile(["a", "u"], roomy, none, undefined, NOW), "a");
  const tight = [on("a", "five_hour", 0.8)];
  assertEquals(leastUsedProfile(["a", "u"], tight, none, undefined, NOW), "u");
  // Unknown ones tie: the first listed.
  assertEquals(leastUsedProfile(["u", "v"], [], none, undefined, NOW), "u");
});

Deno.test("ties go to the profile listed first", () => {
  const limits = [on("b", "five_hour", 0.2), on("a", "five_hour", 0.2)];
  assertEquals(leastUsedProfile(["a", "b"], limits, none, undefined, NOW), "a");
  assertEquals(leastUsedProfile(["b", "a"], limits, none, undefined, NOW), "b");
});

Deno.test("a window past its reset no longer counts against a profile", () => {
  const limits = [
    on("a", "five_hour", 0.95, { resetsAt: EARLIER }),
    on("b", "five_hour", 0.3),
  ];
  assertEquals(leastUsedProfile(["a", "b"], limits, none, undefined, NOW), "a");
  // Until then, it does.
  assertEquals(
    leastUsedProfile(["a", "b"], limits, none, undefined, EARLIER * 1000 - 1),
    "b",
  );
});

Deno.test("each provider picks among its own profiles", () => {
  const limits = [
    on("~/.claude-primary", "five_hour", 0.5),
    on("~/.claude-second", "five_hour", 0.2),
    on("~/.codex-a", "five_hour", 0.6),
    on("~/.codex-b", "five_hour", 0.1),
  ];
  assertEquals(
    leastUsedProfile(
      ["~/.claude-primary", "~/.claude-second"],
      limits,
      none,
      undefined,
      NOW,
    ),
    "~/.claude-second",
  );
  assertEquals(
    leastUsedProfile(
      ["~/.codex-a", "~/.codex-b"],
      limits,
      none,
      undefined,
      NOW,
    ),
    "~/.codex-b",
  );
});

Deno.test("ties, and no figures at all, go to the configured default", () => {
  assertEquals(leastUsedProfile(["a", "b"], [], none, "b", NOW), "b");
  const even = [on("a", "five_hour", 0.2), on("b", "five_hour", 0.2)];
  assertEquals(leastUsedProfile(["a", "b"], even, none, "b", NOW), "b");
  const less = [on("a", "five_hour", 0.1), on("b", "five_hour", 0.2)];
  assertEquals(leastUsedProfile(["a", "b"], less, none, "b", NOW), "a");
  // A reserve default is passed over; an unlisted one is ignored.
  const reserve = (profile: string) => profile === "b";
  assertEquals(leastUsedProfile(["a", "b"], [], reserve, "b", NOW), "a");
  assertEquals(leastUsedProfile(["a", "b"], [], none, "z", NOW), "a");
});

Deno.test("a window past its reset stands fresh, without a reset", () => {
  const spent = on("a", "five_hour", 0.97, { resetsAt: EARLIER });
  assertEquals(isExpired(spent, NOW), true);
  assertEquals(isExpired(on("a", "five_hour", 0.97), NOW), false);
  assertEquals(
    isExpired(on("a", "five_hour", 0.97, { resetsAt: null }), NOW),
    false,
  );
  const fresh = current(spent, NOW);
  assertEquals([fresh.utilization, fresh.resetsAt, fresh.status], [
    0,
    null,
    "allowed",
  ]);
  // A refusing window is let go once its reset passes too.
  const refused = current(
    on("a", "five_hour", 1, { resetsAt: EARLIER, status: "rejected" }),
    NOW,
  );
  assertEquals([refused.utilization, refused.status], [0, "allowed"]);
  // Before its reset, as it was.
  const running = on("a", "five_hour", 0.97);
  assertEquals(current(running, NOW), running);
});

Deno.test("the panel shows a reset window at 0%, collapsed and expanded", () => {
  const rows = profileUsage(
    [{ id: "claude", profiles: ["a"] }],
    [
      on("a", "five_hour", 0.97, { resetsAt: EARLIER }),
      on("a", "seven_day", 0.4),
    ],
    NOW,
  );
  // Expanded: every window, the spent one fresh.
  assertEquals(
    rows[0].limits.map((
      each,
    ) => [each.window, each.utilization, each.resetsAt]),
    [["five_hour", 0, null], ["seven_day", 0.4, LATER]],
  );
  // Collapsed: the tightest is the one still running.
  assertEquals(rows[0].tightest?.window, "seven_day");
  assertEquals(usageLevel(rows[0].tightest), "ok");
  // Before the reset, the 5-hour window binds.
  const before = profileUsage(
    [{ id: "claude", profiles: ["a"] }],
    [
      on("a", "five_hour", 0.97, { resetsAt: EARLIER }),
      on("a", "seven_day", 0.4),
    ],
    EARLIER * 1000 - 1,
  );
  assertEquals(before[0].tightest?.window, "five_hour");
  assertEquals(usageLevel(before[0].tightest), "full");
});

Deno.test("the panel and the new-session pick agree on a reset window", () => {
  const limits = [on("a", "five_hour", 0.97, { resetsAt: EARLIER })];
  const [row] = profileUsage([{ id: "claude", profiles: ["a"] }], limits, NOW);
  assertEquals(row.tightest?.utilization, profileLoad(limits, NOW));
});

Deno.test("the next reset is the earliest still to come", () => {
  assertEquals(nextReset([], NOW), null);
  assertEquals(
    nextReset([
      on("a", "five_hour", 0.5, { resetsAt: EARLIER }),
      on("a", "seven_day", 0.5, { resetsAt: LATER + 60 }),
      on("b", "five_hour", 0.5),
      on("b", "overage", 0.5, { resetsAt: LATER - 60 }),
    ], NOW),
    LATER * 1000,
  );
  assertEquals(
    nextReset([on("a", "five_hour", 0.5, { resetsAt: EARLIER })], NOW),
    null,
  );
});
