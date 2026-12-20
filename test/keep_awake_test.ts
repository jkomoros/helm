import { assert, assertEquals, assertThrows } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { keepAwakeConfig } from "../src/config.ts";
import {
  type AwakeHold,
  decideKeepAwake,
  DEFAULT_KEEP_AWAKE_CONFIG,
  KeepAwake,
  type KeepAwakeReading,
} from "../src/host/keep-awake.ts";
import {
  parsePower,
  parseScreenLocked,
  parseWatts,
  type Power,
} from "../src/host/power.ts";
import { headerMenu } from "../src/client/menu.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import { helmStatusText } from "../src/host/helm-status.ts";

const config = DEFAULT_KEEP_AWAKE_CONFIG;
const NOW = 1_000_000_000;
const good: Power = {
  onBattery: false,
  percent: 92,
  charged: false,
  watts: 96,
};

function reading(over: Partial<KeepAwakeReading> = {}): KeepAwakeReading {
  return {
    working: 3,
    lastWorkAt: NOW,
    power: good,
    locked: false,
    now: NOW,
    ...over,
  };
}

Deno.test("decideKeepAwake holds while agents work on good power", () => {
  assertEquals(decideKeepAwake(true, false, reading(), config), {
    hold: true,
    display: false,
    line: "Keeping awake: 3 agents working · on 96 W power · 92%",
    short: "Awake · 3 working",
  });
});

Deno.test("decideKeepAwake: the user's switch, and no work, let go", () => {
  assertEquals(decideKeepAwake(false, true, reading(), config), {
    hold: false,
    display: false,
    line: "Keep awake is off.",
  });
  assertEquals(
    decideKeepAwake(
      true,
      true,
      reading({ working: 0, lastWorkAt: null }),
      config,
    )
      .line,
    "Not keeping awake: no agent is working",
  );
});

Deno.test("decideKeepAwake keeps holding for the grace after work", () => {
  const after = (minutes: number) =>
    decideKeepAwake(
      true,
      true,
      reading({ working: 0, lastWorkAt: NOW - minutes * 60_000 }),
      config,
    );
  assertEquals(after(4), {
    hold: true,
    display: false,
    line: "Keeping awake: agents finished 4 min ago · on 96 W power · 92%",
    short: "Awake · done 4 min ago",
  });
  assertEquals(after(10).hold, false);
});

Deno.test("decideKeepAwake: battery, charge and charger", () => {
  const line = (power: Power) =>
    decideKeepAwake(true, false, reading({ power }), config).line;
  assertEquals(
    line({ onBattery: true, percent: 95 }),
    "Not keeping awake: on battery (95%)",
  );
  assertEquals(
    line({ ...good, percent: 62 }),
    "Not keeping awake: charging, at 62% (holds from 80%)",
  );
  // A charge limit says "charged" below the threshold.
  assert(
    decideKeepAwake(
      true,
      false,
      reading({ power: { ...good, percent: 78, charged: true } }),
      config,
    ).hold,
  );
  assertEquals(
    line({ ...good, watts: 20 }),
    "Not keeping awake: the charger gives 20 W (needs 30 W)",
  );
  // A charger whose watts macOS does not report does not block it.
  assertEquals(
    line({ ...good, watts: null }),
    "Keeping awake: 3 agents working · on mains power · 92%",
  );
  // A Mac with no battery is on mains power.
  assert(decideKeepAwake(true, false, reading({ power: null }), config).hold);
  assertEquals(
    decideKeepAwake(true, false, reading({ power: undefined }), config).hold,
    false,
  );
});

Deno.test("decideKeepAwake starts only unlocked, and a later lock keeps it", () => {
  assertEquals(
    decideKeepAwake(true, false, reading({ locked: true }), config).line,
    "Not keeping awake: the screen is locked",
  );
  assert(decideKeepAwake(true, true, reading({ locked: true }), config).hold);
  // A lock that cannot be read does not block it.
  assert(decideKeepAwake(true, false, reading({ locked: null }), config).hold);
});

function fakeHold() {
  const holds: { stopped: boolean; display: boolean; end: () => void }[] = [];
  const hold = (display = false): AwakeHold => {
    let end!: () => void;
    const exited = new Promise<void>((resolve) => end = resolve);
    const one = { stopped: false, display, end };
    holds.push(one);
    return {
      stop: () => {
        one.stopped = true;
        end();
      },
      exited,
    };
  };
  return { holds, hold };
}

function rig(db = new DatabaseSync(":memory:")) {
  const state = { working: 2, power: good as Power | null, locked: false };
  let now = NOW;
  const { holds, hold } = fakeHold();
  const changes: boolean[] = [];
  const keep = new KeepAwake({
    db,
    config,
    now: () => now,
    working: () => state.working,
    power: () => Promise.resolve(state.power),
    locked: () => Promise.resolve(state.locked),
    hold,
    changed: (status) => changes.push(status.holding),
  });
  return {
    keep,
    state,
    holds,
    changes,
    db,
    advance: (ms: number) => now += ms,
  };
}

Deno.test("KeepAwake takes one hold and lets it go when power goes", async () => {
  const { keep, state, holds } = rig();
  await keep.tick();
  assertEquals(holds.length, 1);
  assert(keep.status().holding);
  await keep.tick();
  assertEquals(holds.length, 1, "one hold, not one a tick");
  state.power = { onBattery: true, percent: 90 };
  await keep.tick();
  assert(holds[0].stopped);
  assertEquals(keep.status().holding, false);
});

Deno.test("KeepAwake: the switch lets go and is kept", async () => {
  const db = new DatabaseSync(":memory:");
  const { keep, holds } = rig(db);
  await keep.tick();
  keep.set(false);
  assert(holds[0].stopped);
  assertEquals(keep.status(), {
    on: false,
    holding: false,
    display: false,
    locked: false,
    line: "Keep awake is off.",
  });
  // A restart reads the switch back.
  assertEquals(rig(db).keep.status().on, false);
});

Deno.test("KeepAwake takes the hold again after it ends by itself", async () => {
  const { keep, holds, state } = rig();
  await keep.tick();
  holds[0].end();
  await Promise.resolve();
  assertEquals(keep.status().holding, false);
  // Killed from outside: the next tick, on an unlocked Mac, takes it again.
  state.locked = false;
  await keep.tick();
  assertEquals(holds.length, 2);
  keep.stop();
  assert(holds[1].stopped);
});

Deno.test("KeepAwake holds for the grace after the last agent", async () => {
  const { keep, state, holds, advance } = rig();
  await keep.tick();
  state.working = 0;
  advance(5 * 60_000);
  await keep.tick();
  assertEquals(holds[0].stopped, false);
  advance(6 * 60_000);
  await keep.tick();
  assert(holds[0].stopped);
});

Deno.test("power and lock readings parse macOS's output", () => {
  assertEquals(parseWatts(" Wattage = 94W\n Current = 4700mA\n"), 94);
  assertEquals(parseWatts("No adapter attached.\n"), null);
  assertEquals(
    parsePower(
      "Now drawing from 'AC Power'\n -InternalBattery-0\t80%; charged",
    ),
    { onBattery: false, percent: 80, charged: true },
  );
  const root = (extra: string) =>
    `+-o Root  <class IORegistryEntry>\n    "IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes${extra},"kCGSSessionIDKey"=257})\n`;
  assertEquals(parseScreenLocked(root("")), false);
  assertEquals(
    parseScreenLocked(root(',"CGSSessionScreenIsLocked"=Yes')),
    true,
  );
  assertEquals(parseScreenLocked("nothing"), null);
});

Deno.test("pmset: a charge limit is charged, a UPS is a battery", () => {
  assertEquals(
    parsePower(
      "Now drawing from 'AC Power'\n -InternalBattery-0\t78%; AC attached; not charging present: true",
    ),
    { onBattery: false, percent: 78, charged: true },
  );
  assertEquals(
    parsePower("Now drawing from 'UPS Power'\n -UPS\t95%; discharging")
      ?.onBattery,
    true,
  );
});

Deno.test("KeepAwake: turned off forgets its readings; stopped stays stopped", async () => {
  const { keep, holds } = rig();
  await keep.tick();
  keep.set(false);
  keep.set(true);
  // Nothing read since: no hold until power is read again.
  assertEquals(holds.length, 1);
  const ticking = keep.tick();
  keep.stop();
  await ticking;
  assertEquals(holds.length, 1, "no hold taken after stop");
});

Deno.test("KeepAwake says so when caffeinate will not start", async () => {
  const keep = new KeepAwake({
    db: new DatabaseSync(":memory:"),
    config,
    now: () => NOW,
    working: () => 1,
    power: () => Promise.resolve(good),
    locked: () => Promise.resolve(false),
    hold: () => {
      throw new Error("no caffeinate");
    },
    changed: () => {},
  });
  await keep.tick();
  assertEquals(keep.status().holding, false);
  assertEquals(
    keep.status().line,
    "Not keeping awake: caffeinate would not start",
  );
});

Deno.test("keepAwakeConfig validates and defaults", () => {
  assertEquals(keepAwakeConfig(undefined), DEFAULT_KEEP_AWAKE_CONFIG);
  assertEquals(keepAwakeConfig({ minWatts: 90 }).minWatts, 90);
  assertEquals(keepAwakeConfig({ enabled: false }).enabled, false);
  assertThrows(() => keepAwakeConfig({ wifi: ["x"] }));
  assertThrows(() => keepAwakeConfig({ minPercent: -1 }));
});

Deno.test("the ⋯ menu offers the switch, and the page's command parses", () => {
  let toggled = 0;
  const menu = headerMenu({
    claimsWaiting: 0,
    sounds: true,
    openClaims: () => {},
    toggleSounds: () => {},
    copyLink: () => {},
    showShortcuts: () => {},
    keepAwake: { on: true, holding: true, line: "Keeping awake: x" },
    toggleKeepAwake: () => toggled++,
  });
  const item = menu.find((one) =>
    one.kind === "action" && one.label === "Keep Mac awake"
  );
  assert(item && item.kind === "action");
  assertEquals(item.checked, true);
  item.run();
  assertEquals(toggled, 1);
  const parsed = parseClientMessage(
    JSON.stringify({
      type: "command",
      command: { id: "c1", kind: "set-keep-awake", on: false },
    }),
    "alice",
  );
  assertEquals((parsed as { command: { on: boolean } }).command.on, false);
});

Deno.test("helm_status says whether helm keeps the Mac awake", () => {
  const text = helmStatusText({
    running: "abc1234",
    head: "abc1234",
    update: null,
    quiet: { demo: null, lowBattery: null },
    keepAwake: { on: true, holding: true, line: "Keeping awake: 1 agent" },
    checkout: null,
    now: NOW,
  });
  assert(text.includes("Keep awake is on. Keeping awake: 1 agent"));
});

Deno.test("decideKeepAwake keeps the display on only for recent browser work", () => {
  assertEquals(
    decideKeepAwake(true, false, reading({ lastGuiAt: NOW - 60_000 }), config),
    {
      hold: true,
      display: true,
      line:
        "Keeping awake: 3 agents working · on 96 W power · 92% · display on for browser work",
      short: "Awake · 3 working",
    },
  );
  assertEquals(
    decideKeepAwake(
      true,
      false,
      reading({ lastGuiAt: NOW - 11 * 60_000 }),
      config,
    ).display,
    false,
  );
  // No hold, no display: browser work alone never holds the Mac.
  assertEquals(
    decideKeepAwake(
      true,
      false,
      reading({ power: { onBattery: true, percent: 99 }, lastGuiAt: NOW }),
      config,
    ),
    {
      hold: false,
      display: false,
      line: "Not keeping awake: on battery (99%)",
    },
  );
});

Deno.test("KeepAwake swaps to a display hold for browser work, and back", async () => {
  const { keep, holds, advance } = rig();
  await keep.tick();
  assertEquals(holds.map((h) => h.display), [false]);
  keep.guiWork();
  assertEquals(holds.map((h) => h.display), [false, true]);
  assert(holds[0].stopped, "the plain hold let go once the display one runs");
  assertEquals(keep.status().display, true);
  assert(keep.status().line.endsWith("· display on for browser work"));
  keep.guiWork();
  assertEquals(holds.length, 2, "more browser work keeps the same hold");
  advance(11 * 60_000);
  await keep.tick();
  assertEquals(holds.map((h) => h.display), [false, true, false]);
  assert(holds[1].stopped);
  assertEquals(keep.status().display, false);
  keep.stop();
  assert(holds[2].stopped);
});

Deno.test("KeepAwake reads the lock for GUI tools, even when off", async () => {
  const { keep, state } = rig();
  keep.set(false);
  state.locked = true;
  assertEquals(await keep.readLocked(), true);
  assertEquals(keep.status().locked, true);
  await keep.tick();
  assertEquals(keep.status().locked, true);
});

Deno.test("helm_status says whether the screen is locked", () => {
  const status = (locked: boolean | null) =>
    helmStatusText({
      running: "abc1234",
      head: "abc1234",
      update: null,
      quiet: { demo: null, lowBattery: null },
      keepAwake: { on: true, holding: false, locked, line: "x" },
      checkout: null,
      now: NOW,
    });
  assert(status(true).includes("The Mac's screen is locked: GUI apps"));
  assert(status(false).includes("The Mac's screen is unlocked."));
  assert(!status(null).includes("screen is"));
});

Deno.test("the sidebar's awake line is terse; its tooltip has the detail", async () => {
  const { awakeTitle } = await import("../src/client/limits-view.ts");
  const title = awakeTitle({
    on: true,
    holding: true,
    locked: true,
    line: "Keeping awake: 4 agents working · on 94 W power · 80%",
    short: "Awake · 4 working",
  });
  assert(title.includes("on 94 W power · 80%"));
  assert(title.includes("The screen is locked."));
});
