import { assertEquals } from "@std/assert";
import { AccountPool } from "../src/host/account-pool.ts";
import { Store } from "../src/host/store.ts";
import type { HostNotification } from "../src/host/types.ts";
import { FakeDriver } from "./fake-driver.ts";

function makePool(options: {
  profiles?: string[];
  defaultProfile?: string;
  reserveProfiles?: string[];
  targeted?: Set<string>;
  now?: () => number;
  active?: () => Record<string, number>;
} = {}) {
  const store = new Store(
    ":memory:",
    options.now ? () => new Date(options.now!()) : undefined,
  );
  const driver = new FakeDriver();
  const notifications: HostNotification[] = [];
  const now = options.now ?? (() => Date.parse("2026-12-19T12:00:00Z"));
  const pool = new AccountPool(
    {
      store,
      providers: () => ["claude"],
      hasDriver: (id) => id === "claude",
      driverFor: () => driver,
      now,
      notify: (n) => notifications.push(n),
      isStopped: () => false,
      spendsCredits: () => false,
      targetedProfiles: () => options.targeted ?? new Set(),
      ...(options.active ? { activeByProfile: options.active } : {}),
    },
    {
      profiles: options.profiles ?? ["~/.claude-a", "~/.claude-b"],
      defaultProfile: options.defaultProfile ?? "~/.claude-a",
      reserveProfiles: options.reserveProfiles ?? [],
    },
  );
  return { store, driver, pool, notifications };
}

Deno.test("AccountPool chooses the everyday profile with most headroom and skips paused/reserve", () => {
  const { store, pool, notifications } = makePool({
    profiles: ["~/.claude-a", "~/.claude-b", "~/.claude-reserve"],
    reserveProfiles: ["~/.claude-reserve"],
  });
  const reset = Math.floor(Date.parse("2026-12-25T12:00:00Z") / 1000);
  store.writeLimit({
    profile: "~/.claude-a",
    window: "seven_day",
    status: "allowed",
    utilization: 0.7,
    resetsAt: reset,
  });
  store.writeLimit({
    profile: "~/.claude-b",
    window: "seven_day",
    status: "allowed",
    utilization: 0.2,
    resetsAt: reset,
  });
  store.writeLimit({
    profile: "~/.claude-reserve",
    window: "seven_day",
    status: "allowed",
    utilization: 0.0,
    resetsAt: reset,
  });

  // Prefers everyday b (20%) over a (70%) and never picks reserve (0%).
  assertEquals(pool.startProfile("claude"), "~/.claude-b");

  // Pausing b notifies and shifts placement back to a.
  pool.setPaused("~/.claude-b", true, "local");
  assertEquals(pool.isPaused("~/.claude-b"), true);
  assertEquals(pool.startProfile("claude"), "~/.claude-a");
  assertEquals(
    notifications.some((n) =>
      n.type === "paused" && n.profiles.includes("~/.claude-b")
    ),
    true,
  );
  store.close();
});

Deno.test("AccountPool records Claude limits, updates login state, and respects targeted profiles", () => {
  const targeted = new Set<string>(["~/.claude-b"]);
  const { store, pool, notifications } = makePool({ targeted });
  pool.setSignedIn("~/.claude-a", false);
  assertEquals(pool.isSignedOut("~/.claude-a"), true);

  // Recording limits marks the profile signed in and pushes a limits notification.
  pool.recordClaudeLimits("~/.claude-a", {
    rate_limit_info: {
      rateLimitType: "seven_day",
      status: "allowed",
      utilization: 0.5,
      resetsAt: Math.floor(Date.parse("2026-12-25T12:00:00Z") / 1000),
    },
  });
  assertEquals(pool.isSignedOut("~/.claude-a"), false);
  assertEquals(notifications.some((n) => n.type === "limits"), true);

  // Even if b has lower utilization, a team targeting b steers new work to a.
  store.writeLimit({
    profile: "~/.claude-b",
    window: "seven_day",
    status: "allowed",
    utilization: 0.1,
    resetsAt: Math.floor(Date.parse("2026-12-25T12:00:00Z") / 1000),
  });
  assertEquals(pool.startProfile("claude"), "~/.claude-a");
  store.close();
});

Deno.test("new sessions go first to the account whose spare quota is about to go unused", () => {
  // Four accounts. c has 42% of its week used and resets in three hours, so
  // over half of it would go unused; the others reset in two to five days
  // and are less used, so by projected headroom alone they would win.
  const HOUR = 3_600_000;
  const start = Date.parse("2026-12-19T06:00:00Z");
  let clock = start;
  const active: Record<string, number> = {};
  const profiles = ["~/.claude-a", "~/.claude-b", "~/.claude-c", "~/.claude-d"];
  const targeted = new Set<string>();
  const { store, pool } = makePool({
    profiles,
    now: () => clock,
    active: () => active,
    targeted,
  });
  const NOW = start + 6 * HOUR;
  const weeks: Record<string, { used: number; resetsIn: number }> = {
    "~/.claude-a": { used: 0.2, resetsIn: 2 * 24 * HOUR },
    "~/.claude-b": { used: 0.1, resetsIn: 4 * 24 * HOUR },
    "~/.claude-c": { used: 0.42, resetsIn: 3 * HOUR },
    "~/.claude-d": { used: 0.15, resetsIn: 5 * 24 * HOUR },
  };
  // Six hours of history, climbing gently, so the spare reckoning has a pace.
  for (let at = start; at <= NOW; at += HOUR) {
    clock = at;
    for (const [profile, { used, resetsIn }] of Object.entries(weeks)) {
      store.writeLimit({
        profile,
        window: "seven_day",
        status: "allowed",
        utilization: used - 0.002 * (NOW - at) / HOUR,
        resetsAt: Math.floor((NOW + resetsIn) / 1000),
      });
    }
  }
  for (const profile of profiles) pool.setSignedIn(profile, true);

  const c = pool.limits().find((each) => each.profile === "~/.claude-c")!;
  assertEquals((c.spendable ?? 0) > 0.4, true);

  // A burst of spawns: c takes as many as its spare can keep busy, then the
  // rest spread by headroom as before.
  const picks: string[] = [];
  for (let i = 0; i < 10; i++) {
    const picked = pool.pickStartProfile("claude");
    assertEquals(picked.ok, true);
    if (!picked.ok) break;
    picks.push(picked.profile);
    active[picked.profile] = (active[picked.profile] ?? 0) + 1;
  }
  const onC = picks.filter((each) => each === "~/.claude-c").length;
  assertEquals(
    picks.slice(0, onC).every((each) => each === "~/.claude-c"),
    true,
  );
  assertEquals(onC >= 4, true);
  assertEquals(onC < picks.length, true);

  // A spare run pacing itself on c does not keep ordinary starts off it
  // while its spare can carry more than the run's own members.
  for (const profile of profiles) delete active[profile];
  targeted.add("~/.claude-c");
  active["~/.claude-c"] = 2;
  assertEquals(pool.startProfile("claude"), "~/.claude-c");
  // Filled, it is placed on last again.
  active["~/.claude-c"] = 20;
  assertEquals(pool.startProfile("claude") === "~/.claude-c", false);
  store.close();
});
