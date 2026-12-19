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
} = {}) {
  const store = new Store(":memory:");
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
