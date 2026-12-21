import { assertEquals } from "@std/assert";
import type { ProfileLimit } from "../src/host/types.ts";
import { TOP_TIER_MARK } from "../src/shared/top-tier.ts";
import { claudeScopeLimit, SCOPE_WINDOW } from "../src/host/usage-scope.ts";
import {
  blockedUntil,
  chooseProfile,
  current,
  isExpired,
  loginCommand,
  loginState,
  nextReset,
  pickedProfileLabel,
  profileLoad,
  profileUsage,
  PROVIDER_MARK,
  providerGlyph,
  resetGlance,
  resetRowGlance,
  resetSoon,
  resetTime,
  shortProfile,
  shortWindowLabel,
  signInEmail,
  tightest,
  usageBar,
  usageLevel,
  UsagePreference,
  usageState,
  usageSummary,
} from "../src/shared/usage.ts";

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

Deno.test("a reset at a glance: the time today, day and hour later on", () => {
  const at = (h: number, m = 0, d = 16) =>
    new Date(2026, 11, d, h, m).getTime() / 1000;
  const now = new Date(2026, 11, 16, 13, 17).getTime();
  assertEquals(resetGlance(null, now), "");
  assertEquals(resetGlance(at(12), now), "");
  assertEquals(resetGlance(at(15, 40), now), "3:40p");
  assertEquals(resetGlance(at(18), now), "6p");
  assertEquals(resetGlance(at(0, 30, 17), now), "Thu 12a");
  assertEquals(resetGlance(at(9, 0, 17), now), "Thu 9a");
  assertEquals(resetGlance(at(21, 0, 22), now), "Tue 9p");
});

Deno.test("a usage row says today outright, and a reset within 6h is soon", () => {
  const at = (h: number, m = 0, d = 18) =>
    new Date(2026, 11, d, h, m).getTime() / 1000;
  const now = new Date(2026, 11, 18, 9, 26).getTime();
  assertEquals(resetRowGlance(at(13), now), "today 1p");
  assertEquals(resetRowGlance(at(15, 40), now), "today 3:40p");
  assertEquals(resetRowGlance(at(9, 0, 20), now), "Sun 9a");
  assertEquals(resetRowGlance(at(9), now), "");
  assertEquals(resetSoon(at(13), now), true);
  assertEquals(resetSoon(at(15, 26), now), true);
  assertEquals(resetSoon(at(15, 27), now), false);
  assertEquals(resetSoon(at(9), now), false);
  assertEquals(resetSoon(null, now), false);
});

Deno.test("how much of the panel shows is remembered", () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  assertEquals(new UsagePreference(storage).level, "rows");
  assertEquals(new UsagePreference(storage, true).level, "compact");
  new UsagePreference(storage).set("detail");
  assertEquals(new UsagePreference(storage, true).level, "detail");
  assertEquals(new UsagePreference(storage).expanded, true);
  new UsagePreference(storage).set("compact");
  assertEquals(new UsagePreference(storage).level, "compact");
  assertEquals(new UsagePreference(null).level, "rows");
  // What an older page kept.
  kept.set("helm.usage", "collapsed");
  assertEquals(new UsagePreference(storage, true).level, "rows");
  kept.set("helm.usage", "expanded");
  assertEquals(new UsagePreference(storage).level, "detail");
});

Deno.test("the one-line summary names the busiest account and the signed out", () => {
  const at = (profile: string, utilization: number) =>
    limit("seven_day", utilization, { profile, resetsAt: null });
  const rows = profileUsage(
    [{ id: "claude", profiles: ["~/.a", "~/.b", "~/.c", "~/.d"] }],
    [at("~/.a", 0.3), at("~/.b", 0.84)],
    0,
    (profile) => profile === "~/.c" ? "signed-out" : "unknown",
  );
  assertEquals(usageSummary(rows), {
    busiest: { profile: "~/.b", percent: 84, level: "warn" },
    signedOut: 1,
  });
  assertEquals(usageSummary([]), { busiest: null, signedOut: 0 });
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
/** The profile `chooseProfile` picks, or null. */
const pickOf = (...args: Parameters<typeof chooseProfile>) =>
  chooseProfile(...args)?.profile ?? null;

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
    pickOf(["a", "b", "c"], limits, none, { now: NOW }),
    "c",
  );
});

Deno.test("a reserve profile is never the least used", () => {
  const limits = [on("a", "five_hour", 0.9), on("r", "five_hour", 0)];
  const reserve = (profile: string) => profile === "r";
  assertEquals(
    pickOf(["a", "r"], limits, reserve, { now: NOW }),
    "a",
  );
  assertEquals(pickOf(["r"], limits, reserve, { now: NOW }), null);
  assertEquals(pickOf([], limits, reserve, { now: NOW }), null);
});

Deno.test("a profile with no figures comes between roomy and tight", () => {
  const roomy = [on("a", "five_hour", 0.79)];
  assertEquals(pickOf(["a", "u"], roomy, none, { now: NOW }), "a");
  const tight = [on("a", "five_hour", 0.8)];
  assertEquals(pickOf(["a", "u"], tight, none, { now: NOW }), "u");
  // Unknown ones tie: the first listed.
  assertEquals(pickOf(["u", "v"], [], none, { now: NOW }), "u");
});

Deno.test("ties go to the profile listed first", () => {
  const limits = [on("b", "five_hour", 0.2), on("a", "five_hour", 0.2)];
  assertEquals(pickOf(["a", "b"], limits, none, { now: NOW }), "a");
  assertEquals(pickOf(["b", "a"], limits, none, { now: NOW }), "b");
});

Deno.test("a window past its reset no longer counts against a profile", () => {
  const limits = [
    on("a", "five_hour", 0.95, { resetsAt: EARLIER }),
    on("b", "five_hour", 0.3),
  ];
  assertEquals(pickOf(["a", "b"], limits, none, { now: NOW }), "a");
  // Until then, it does.
  assertEquals(
    pickOf(["a", "b"], limits, none, { now: EARLIER * 1000 - 1 }),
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
    pickOf(
      ["~/.claude-primary", "~/.claude-second"],
      limits,
      none,
      { now: NOW },
    ),
    "~/.claude-second",
  );
  assertEquals(
    pickOf(
      ["~/.codex-a", "~/.codex-b"],
      limits,
      none,
      { now: NOW },
    ),
    "~/.codex-b",
  );
});

Deno.test("ties, and no figures at all, go to the configured default", () => {
  assertEquals(
    pickOf(["a", "b"], [], none, { preferred: "b", now: NOW }),
    "b",
  );
  const even = [on("a", "five_hour", 0.2), on("b", "five_hour", 0.2)];
  assertEquals(
    pickOf(["a", "b"], even, none, { preferred: "b", now: NOW }),
    "b",
  );
  const less = [on("a", "five_hour", 0.1), on("b", "five_hour", 0.2)];
  assertEquals(
    pickOf(["a", "b"], less, none, { preferred: "b", now: NOW }),
    "a",
  );
  // A reserve default is passed over; an unlisted one is ignored.
  const reserve = (profile: string) => profile === "b";
  assertEquals(
    pickOf(["a", "b"], [], reserve, { preferred: "b", now: NOW }),
    "a",
  );
  assertEquals(
    pickOf(["a", "b"], [], none, { preferred: "z", now: NOW }),
    "a",
  );
});

const DAY = 86_400;
/** A weekly window at `used`, resetting `days` from NOW, at `rate` an hour. */
const week = (
  profile: string,
  used: number,
  days: number,
  rate?: number | null,
) =>
  on(profile, "seven_day", used, {
    resetsAt: NOW / 1000 + days * DAY,
    ...(rate === undefined ? {} : { rate }),
  });

Deno.test("new work goes where it is least likely to run out before its week ends", () => {
  const cases: {
    name: string;
    limits: ProfileLimit[];
    want: string;
    reason?: string;
    profiles?: string[];
    preferred?: string;
  }[] = [
    {
      name: "same use: the one resetting tomorrow, not in five days",
      limits: [week("a", 0.21, 5), week("b", 0.21, 28 / 24)],
      want: "b",
      reason: "most-headroom",
    },
    {
      name: "same use and pace: still the one resetting sooner",
      limits: [week("a", 0.21, 5, 0.002), week("b", 0.21, 1, 0.002)],
      want: "b",
      reason: "most-headroom",
    },
    {
      name: "near its limit on the 5-hour window: skipped",
      limits: [
        week("a", 0.21, 5),
        week("b", 0.21, 1),
        on("b", "five_hour", 0.9),
      ],
      want: "a",
      reason: "most-headroom",
    },
    {
      name: "refusing: skipped however soon it resets",
      limits: [
        week("a", 0.5, 5),
        week("b", 0.1, 1, 0.001),
        on("b", "five_hour", 0.3, { status: "rejected" }),
      ],
      want: "a",
    },
    {
      name: "projected to run dry before its reset: loses to a slower one",
      // b would run out in ~16h at its pace, a day before its reset.
      limits: [week("a", 0.3, 4, 0.002), week("b", 0.6, 2, 0.025)],
      want: "a",
      reason: "most-headroom",
    },
    {
      name: "all projected dry: the one that falls least short",
      // a ends at ~222%, b at ~180%.
      limits: [week("a", 0.3, 4, 0.02), week("b", 0.6, 2, 0.025)],
      want: "b",
    },
    {
      name: "no resets known: the less used, as before",
      limits: [
        on("a", "seven_day", 0.4, { resetsAt: null }),
        on("b", "seven_day", 0.2, { resetsAt: null }),
      ],
      want: "b",
      reason: "most-headroom",
    },
    {
      name: "no figures for one: after one known to have room to last",
      limits: [week("a", 0.5, 3)],
      want: "a",
    },
    {
      name: "low use, far reset, beats high use, imminent reset",
      // a: 10% used, 6 days left at 0.3%/h → ends at ~53%.
      // b: 70% used, resets in 3h at 1%/h → ends at ~73%.
      limits: [week("a", 0.1, 6, 0.003), week("b", 0.7, 3 / 24, 0.01)],
      want: "a",
      reason: "most-headroom",
    },
    {
      name: "high use about to reset beats middling use far from it",
      // a: 40% used, 5 days left at 0.4%/h → ends at ~88%.
      // b: 70% used, resets in 3h → ends at ~73%.
      limits: [week("a", 0.4, 5, 0.004), week("b", 0.7, 3 / 24, 0.01)],
      want: "b",
      reason: "most-headroom",
    },
    {
      name: "a fast burner loses to a slower, more used one",
      // a: 10% used, burning 1%/h for 3 days → out before its reset.
      // b: 35% used at 0.2%/h → ends at ~49%.
      limits: [week("a", 0.1, 3, 0.01), week("b", 0.35, 3, 0.002)],
      want: "b",
      reason: "most-headroom",
    },
    {
      name: "a dead tie: the configured default",
      limits: [week("a", 0.3, 2, 0.001), week("b", 0.3, 2, 0.001)],
      preferred: "b",
      want: "b",
    },
    {
      name: "a dead tie without a default: the one listed first",
      limits: [week("a", 0.3, 2, 0.001), week("b", 0.3, 2, 0.001)],
      want: "a",
    },
  ];
  for (const each of cases) {
    const pick = chooseProfile(
      each.profiles ?? ["a", "b"],
      each.limits,
      none,
      { now: NOW, preferred: each.preferred },
    );
    assertEquals(pick?.profile, each.want, each.name);
    if (each.reason) assertEquals(pick?.reason, each.reason, each.name);
  }
});

Deno.test("the pick says why, with the numbers", () => {
  const pick = chooseProfile(
    ["a", "b"],
    [week("a", 0.21, 5), week("b", 0.21, 28 / 24)],
    none,
    { now: NOW },
  );
  assertEquals(
    pick?.detail,
    `b: on pace to end its week at 25% (resets ${
      resetGlance(NOW / 1000 + 28 * 3600, NOW)
    })`,
  );
  // Knowing nothing, it goes by the default and says nothing more.
  assertEquals(chooseProfile(["a", "b"], [], none, { now: NOW }), {
    profile: "a",
    reason: "default",
    detail: null,
  });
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

Deno.test("a profile's login state is what its provider said", () => {
  const accounts = { a: { email: "a@example.com" } };
  assertEquals(loginState("a", accounts, []), "signed-in");
  assertEquals(loginState("b", accounts, []), "unknown");
  // Signed out wins over an account heard of before.
  assertEquals(loginState("a", accounts, ["a"]), "signed-out");
});

Deno.test("the panel tells signed out, figures and no figures apart", () => {
  const figures = [on("a", "seven_day", 0.4)];
  assertEquals(usageState(figures, "signed-in"), "figures");
  assertEquals(usageState([], "signed-in"), "unused");
  assertEquals(usageState([], "unknown"), "unused");
  assertEquals(usageState([], "signed-out"), "signed-out");
  // Old figures do not hide that the login is gone.
  assertEquals(usageState(figures, "signed-out"), "signed-out");
  const login = (profile: string) =>
    profile === "out" ? "signed-out" as const : "signed-in" as const;
  const rows = profileUsage(
    [{ id: "claude", profiles: ["a", "fresh", "out"] }],
    figures,
    NOW,
    login,
  );
  assertEquals(rows.map((row) => [row.profile, row.state]), [
    ["a", "figures"],
    ["fresh", "unused"],
    ["out", "signed-out"],
  ]);
});

Deno.test("a signed-in profile with no figures counts as unused", () => {
  const none = () => false;
  // At 4% with most of its week to run: nothing of it is about to be lost.
  const limits = [
    on("used", "seven_day", 0.04, { resetsAt: NOW / 1000 + 6 * 86_400 }),
  ];
  // Known signed in: 0%, before one at 4%.
  const login = () => "signed-in" as const;
  assertEquals(
    pickOf(["used", "fresh"], limits, none, {
      preferred: "used",
      login,
      now: NOW,
    }),
    "fresh",
  );
  // Login unknown: the middle rank, after one known to have room.
  assertEquals(
    pickOf(["used", "fresh"], limits, none, {
      preferred: "used",
      now: NOW,
    }),
    "used",
  );
});

Deno.test("a signed-out profile is never picked", () => {
  const none = () => false;
  const login = (profile: string) =>
    profile === "out" ? "signed-out" as const : "unknown" as const;
  const tight = [on("a", "five_hour", 0.99)];
  assertEquals(
    pickOf(["out", "a"], tight, none, {
      preferred: "out",
      login,
      now: NOW,
    }),
    "a",
  );
  assertEquals(
    pickOf(["out"], [], none, { login, now: NOW }),
    null,
  );
});

Deno.test("the login command names the profile unless it is the default", () => {
  assertEquals(
    loginCommand("claude", "~/.claude-primary"),
    "CLAUDE_CONFIG_DIR=~/.claude-primary claude auth login",
  );
  assertEquals(loginCommand("claude", "~/.claude"), "claude auth login");
  assertEquals(
    loginCommand("codex", "~/.codex-work"),
    "CODEX_HOME=~/.codex-work codex login",
  );
  assertEquals(loginCommand("codex", "~/.codex"), "codex login");
  assertEquals(loginCommand("antigravity", "~/.gemini"), "agy login");
  assertEquals(loginCommand("other", "~/x"), null);
  // A path the shell would split is quoted, its home still expanded.
  assertEquals(
    loginCommand("claude", "~/My Profiles/claude"),
    `CLAUDE_CONFIG_DIR="$HOME"'/My Profiles/claude' claude auth login`,
  );
});

Deno.test("the form says when helm picked the profile, until one is chosen", () => {
  assertEquals(pickedProfileLabel(false, 3, "most-headroom"), "Most headroom");
  assertEquals(pickedProfileLabel(false, 3, "default"), "Default");
  assertEquals(pickedProfileLabel(false, 3, null), "Default");
  assertEquals(pickedProfileLabel(true, 3, "most-headroom"), null);
  assertEquals(pickedProfileLabel(false, 1, "most-headroom"), null);
});

Deno.test("the top-tier window refusing blocks only top-tier work, until its reset", () => {
  const now = Date.parse("2026-12-15T12:00:00Z");
  const reset = now / 1000 + 9 * 3600;
  const limits = [
    limit("five_hour", 0.2),
    limit("seven_day", 0.48),
    limit(SCOPE_WINDOW, 1, { status: "rejected", resetsAt: reset }),
  ];
  // The account works on other models: not blocked...
  assertEquals(blockedUntil(limits, now), null);
  // ...but a top-tier session waits for the window: what "✦ back 9p" shows.
  assertEquals(blockedUntil(limits, now, true), reset * 1000);
  // A 5-hour refusal blocks the account for everyone.
  const five = [
    limit("five_hour", 1, { status: "rejected", resetsAt: now / 1000 + 1800 }),
    limit(SCOPE_WINDOW, 1, { status: "rejected", resetsAt: reset }),
  ];
  assertEquals(blockedUntil(five, now), now + 1800_000);
  assertEquals(blockedUntil(five, now, true), reset * 1000);
});

Deno.test("the bar always fills with the week; Fable near full is a flag", () => {
  const bar = usageBar([
    limit("five_hour", 0.2),
    limit("seven_day", 0.48),
    limit(SCOPE_WINDOW, 0.85),
  ])!;
  assertEquals(bar.primary.window, "seven_day");
  assertEquals(bar.fill, 48);
  assertEquals(bar.level, "ok");
  assertEquals(bar.kind, "week");
  assertEquals(
    bar.ticks.map(({ kind, at, level }) => [kind, Math.round(at), level]),
    [["five-hour", 20, "ok"], ["top-tier", 85, "warn"]],
  );
  assertEquals(bar.flag, {
    kind: "top-tier",
    tag: TOP_TIER_MARK,
    level: "warn",
    window: SCOPE_WINDOW,
  });
  // Below 80% nothing but the week is named.
  assertEquals(
    usageBar([limit("seven_day", 0.48), limit(SCOPE_WINDOW, 0.79)])!.flag,
    null,
  );
});

Deno.test("a refusing 5-hour flags full; without a week the fullest fills", () => {
  const bar = usageBar([
    limit("five_hour", 0.6, { status: "rejected" }),
    limit("seven_day", 0.3),
  ])!;
  assertEquals(bar.primary.window, "seven_day");
  assertEquals(bar.fill, 30);
  assertEquals(bar.flag?.tag, "5h");
  assertEquals(bar.flag?.level, "full");
  const noWeek = usageBar([
    limit("five_hour", 0.6),
    limit("seven_day", null),
  ])!;
  assertEquals(noWeek.primary.window, "five_hour");
  assertEquals(noWeek.kind, "five-hour");
  assertEquals(noWeek.ticks, []);
  assertEquals(usageBar([limit("seven_day", null)]), null);
});

Deno.test("the top-tier model's own limit is labelled, and not a profile's load", () => {
  assertEquals(shortWindowLabel(SCOPE_WINDOW), `Weekly Fable ${TOP_TIER_MARK}`);
  // A session on any other model is not held to it.
  assertEquals(
    profileLoad([limit("seven_day", 0.3), limit(SCOPE_WINDOW, 0.9)]),
    0.3,
  );
});

Deno.test("Claude's scoped weekly limit is read whether claimed or not", () => {
  const claimed = {
    usageScopes: {
      claimed: {
        usage_scope: "abc",
        utilization: 0.13,
        resets_at: 1797627600,
        at_limit: false,
      },
      others: {},
    },
  };
  assertEquals(claudeScopeLimit(claimed), {
    status: "allowed",
    utilization: 0.13,
    resetsAt: 1797627600,
  });
  const other = {
    usageScopes: {
      others: {
        abc: { utilization: 1, resets_at: 1797811200, at_limit: true },
      },
    },
  };
  assertEquals(claudeScopeLimit(other), {
    status: "rejected",
    utilization: 1,
    resetsAt: 1797811200,
  });
  assertEquals(claudeScopeLimit({ status: "allowed" }), null);
  // Two scopes among the others: which is which is not known.
  assertEquals(
    claudeScopeLimit({
      usageScopes: {
        others: { a: { utilization: 0.1 }, b: { utilization: 0.2 } },
      },
    }),
    null,
  );
});

Deno.test("the top-tier model's weekly limit holds only work on that model", () => {
  // a refuses the top-tier model's week; b is busier overall but takes it.
  const refusing = [
    on("a", "seven_day", 0.2),
    on("a", SCOPE_WINDOW, 1, { status: "rejected" }),
    on("b", "seven_day", 0.5),
  ];
  assertEquals(pickOf(["a", "b"], refusing, none, { now: NOW }), "a");
  assertEquals(
    pickOf(["a", "b"], refusing, none, { now: NOW, topTier: false }),
    "a",
  );
  assertEquals(
    pickOf(["a", "b"], refusing, none, { now: NOW, topTier: true }),
    "b",
  );
  // Only a refusing it: none for top-tier work, a for any other.
  assertEquals(
    pickOf(["a"], refusing, none, { now: NOW, topTier: true }),
    null,
  );
  assertEquals(pickOf(["a"], refusing, none, { now: NOW }), "a");
  // Near full on it, not refusing: tight for top-tier work only.
  const near = [
    on("a", "seven_day", 0.2),
    on("a", SCOPE_WINDOW, 0.95),
    on("b", "seven_day", 0.5),
  ];
  assertEquals(pickOf(["a", "b"], near, none, { now: NOW }), "a");
  assertEquals(
    pickOf(["a", "b"], near, none, { now: NOW, topTier: true }),
    "b",
  );
  assertEquals(profileLoad(near.slice(0, 2), NOW), 0.2);
  assertEquals(profileLoad(near.slice(0, 2), NOW, true), 0.95);
});

Deno.test("top-tier work projects that model's own week too", () => {
  // a's all-models week is light, but its top-tier week burns fast enough to
  // run out before it resets; b's both last.
  const limits = [
    week("a", 0.1, 3, 0.001),
    on("a", SCOPE_WINDOW, 0.3, { resetsAt: NOW / 1000 + 3 * DAY, rate: 0.01 }),
    week("b", 0.4, 3, 0.002),
    on("b", SCOPE_WINDOW, 0.3, { resetsAt: NOW / 1000 + 3 * DAY, rate: 0.004 }),
  ];
  assertEquals(pickOf(["a", "b"], limits, none, { now: NOW }), "a");
  const pick = chooseProfile(["a", "b"], limits, none, {
    now: NOW,
    topTier: true,
  });
  assertEquals(pick?.profile, "b");
  assertEquals(
    pick?.detail,
    `b: on pace to end its Fable week at 59% (resets ${
      resetGlance(NOW / 1000 + 3 * DAY, NOW)
    })`,
  );
});

Deno.test("signInEmail: the live account, else the last seen, else none", () => {
  const live = { email: "alice@example.com", plan: null, organization: null };
  assertEquals(
    signInEmail("~/.a", {
      accounts: { "~/.a": live },
      signInEmails: { "~/.a": "old@example.com" },
    }),
    "alice@example.com",
  );
  assertEquals(
    signInEmail("~/.a", {
      accounts: {},
      signInEmails: { "~/.a": "old@example.com" },
    }),
    "old@example.com",
  );
  assertEquals(signInEmail("~/.a", { accounts: {} }), null);
  assertEquals(signInEmail("~/.a", null), null);
});

Deno.test("the Usage head says it collapses when open, and expands when folded", async () => {
  const { usageFold } = await import("../src/client/limits-view.ts");
  assertEquals(usageFold("detail").next, "rows");
  assertEquals(usageFold("rows").next, "compact");
  assertEquals(usageFold("compact").next, "rows");
  assertEquals(usageFold("detail").title.startsWith("Collapse"), true);
  assertEquals(usageFold("rows").title.startsWith("Collapse"), true);
  assertEquals(usageFold("compact").title, "Expand");
});

Deno.test("the open Usage detail has a Collapse at its foot, a quiet button", async () => {
  const source = await Deno.readTextFile(
    new URL("../src/client/limits-view.ts", import.meta.url),
  );
  const foot = source.match(/class="([^"]*usage-collapse[^"]*)"/);
  assertEquals(foot?.[1].split(" ").includes("plain"), true);
  assertEquals(source.includes("▸</span>"), false, 'folds use icon("chevron")');
});

Deno.test("spare quota about to go unused wins over headroom, while it has room", () => {
  // c would leave 50% unused at its reset in three hours; a and b have more
  // projected headroom, but days to use it.
  const limits = [
    week("a", 0.1, 3, 0.001),
    week("b", 0.2, 4, 0.001),
    on("c", "seven_day", 0.42, {
      resetsAt: NOW / 1000 + 3 * 3600,
      rate: 0.002,
      spendable: 0.5,
    }),
  ];
  const pick = chooseProfile(["a", "b", "c"], limits, none, { now: NOW });
  assertEquals(pick?.profile, "c");
  assertEquals(pick?.reason, "spare");
  assertEquals(pickedProfileLabel(false, 3, "spare"), "Spare quota");
  // Its spare keeps five busy; with five working there, headroom decides.
  assertEquals(
    pickOf(["a", "b", "c"], limits, none, {
      now: NOW,
      activeByProfile: { c: 4 },
    }),
    "c",
  );
  assertEquals(
    pickOf(["a", "b", "c"], limits, none, {
      now: NOW,
      activeByProfile: { c: 5 },
    }),
    "a",
  );
  // Of two with spare, the one that resets soonest.
  const two = [
    ...limits,
    on("d", "seven_day", 0.3, {
      resetsAt: NOW / 1000 + 3600,
      spendable: 0.3,
    }),
  ];
  assertEquals(pickOf(["a", "b", "c", "d"], two, none, { now: NOW }), "d");
  // Near its 5-hour limit, it is not pushed into a block.
  assertEquals(
    pickOf(
      [
        "a",
        "b",
        "c",
      ],
      [...limits, on("c", "five_hour", 0.9)],
      none,
      { now: NOW },
    ),
    "a",
  );
  // Blocked, signed out or reserve: never.
  assertEquals(
    pickOf(["a", "b", "c"], limits, (p) => p === "c", { now: NOW }),
    "a",
  );
  assertEquals(
    pickOf(["a", "b", "c"], limits, none, {
      now: NOW,
      login: (p) => p === "c" ? "signed-out" : "signed-in",
    }),
    "a",
  );
});
