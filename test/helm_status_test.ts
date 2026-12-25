// An agent reads where helm's own updates stand, as the banner shows the user
// (`helm_status`, src/host/helm-status.ts).
import { assertEquals, assertStringIncludes } from "@std/assert";
import { helmStatusText } from "../src/host/helm-status.ts";
import type { UpdateStatus } from "../src/web/protocol.ts";
import { rig } from "./bus-rig.ts";

const OLD = "aaaaaaa1111111";
const NEW = "bbbbbbb2222222";
const quietOff = { demo: null, lowBattery: null };

Deno.test("with nothing on offer it says what runs", () => {
  const text = helmStatusText({
    running: OLD,
    head: OLD,
    update: null,
    quiet: quietOff,
    checkout: null,
    now: 0,
  });
  assertStringIncludes(text, "helm runs aaaaaaa.");
  assertStringIncludes(text, "No update is on offer");
  assertStringIncludes(text, "Quiet mode is off.");
});

Deno.test("a drain names who it waits on, for how long, and the banner's words", () => {
  const update: UpdateStatus = {
    commit: NEW,
    problem: null,
    changes: ["Add a tool (#88)"],
    approved: true,
    whenIdle: true,
    waitingFor: [],
    midTurn: { claude: 2 },
    canRestart: true,
    draining: ["Fix the thing", "Write docs"],
    drainingIds: ["s1", "s2"],
    drainingSince: 0,
  };
  const text = helmStatusText({
    running: OLD,
    head: NEW,
    update,
    quiet: quietOff,
    checkout: null,
    now: 12 * 60_000,
  });
  assertStringIncludes(text, "Its checkout's main is at bbbbbbb.");
  assertStringIncludes(text, "State: passed its checks, on offer.");
  assertStringIncludes(text, "The user accepted it: when idle");
  assertStringIncludes(text, "Draining for 12 min");
  assertStringIncludes(text, "- Fix the thing (s1)\n- Write docs (s2)");
  assertStringIncludes(
    text,
    "The banner says: Holding new work · 2 still running",
  );
  assertStringIncludes(text, '"action": "update-applied", "commit": "bbbbbbb"');
});

Deno.test("a failed check and quiet mode are said plainly", () => {
  const text = helmStatusText({
    running: OLD,
    head: NEW,
    update: {
      commit: NEW,
      problem: "error: type mismatch\nmore",
      changes: [],
      approved: false,
      waitingFor: [],
      canRestart: true,
    },
    quiet: {
      demo: { until: 0, endsAt: 0, since: 0, setBy: "local" },
      lowBattery: null,
    },
    checkout: null,
    now: 0,
  });
  assertStringIncludes(text, "State: failed its checks (error: type mismatch)");
  assertStringIncludes(text, "Quiet mode is on");
  assertEquals(text.includes("park_until"), false);
});

Deno.test("every session can call helm_status, and it reads the deployer", async () => {
  const r = await rig({
    liveCommit: () => OLD,
    checkoutHead: () => NEW,
    updateStatus: () => ({
      commit: NEW,
      problem: null,
      changes: [],
      approved: false,
      waitingFor: [],
      canRestart: true,
      checking: true,
    }),
  });
  const id = await r.start();
  const out = await r.driver.tool(id, "helm_status", {});
  assertEquals(out.isError, false, out.text);
  assertStringIncludes(out.text, "helm runs aaaaaaa.");
  assertStringIncludes(out.text, "State: being checked.");
  assertStringIncludes(out.text, "The banner says: Checking newer code");
  await r.host.stop();
});

Deno.test("a check under way is named, with how long it has run, though nothing is on offer", () => {
  const text = helmStatusText({
    running: OLD,
    head: NEW,
    update: null,
    check: { commit: NEW, since: 0 },
    quiet: quietOff,
    checkout: null,
    now: 5 * 3_600_000 + 3 * 60_000,
  });
  assertStringIncludes(text, "bbbbbbb is being checked, for 5 h 3 min.");
  assertStringIncludes(text, "Nothing is on offer until a check passes.");
  assertEquals(text.includes("No update is on offer"), false);
});

Deno.test("a checkout ahead with no check under way is said plainly", () => {
  const text = helmStatusText({
    running: OLD,
    head: NEW,
    update: null,
    check: null,
    quiet: quietOff,
    checkout: null,
    now: 0,
  });
  assertStringIncludes(
    text,
    "No update is on offer, and bbbbbbb is not being checked",
  );
  assertStringIncludes(text, "Restart helm");
});

Deno.test("a newer check beside what is on offer is named too", () => {
  const update: UpdateStatus = {
    commit: NEW,
    problem: null,
    changes: [],
    approved: false,
    waitingFor: [],
    canRestart: true,
  };
  const text = helmStatusText({
    running: OLD,
    head: "ccccccc3333333",
    update,
    check: { commit: "ccccccc3333333", since: 0 },
    quiet: quietOff,
    checkout: null,
    now: 120_000,
  });
  assertStringIncludes(text, "State: passed its checks, on offer.");
  assertStringIncludes(text, "ccccccc is being checked, for 2 min.");
});
