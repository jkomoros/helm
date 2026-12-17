import { assert, assertEquals, assertThrows } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { quietConfig } from "../src/config.ts";
import {
  DEFAULT_QUIET_CONFIG,
  heavyCommand,
  parsePower,
  Quiet,
  type QuietStatus,
} from "../src/host/quiet.ts";
import { nextAt } from "../src/client/quiet-view.ts";
import { headerMenu } from "../src/client/menu.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import { rig, settle } from "./bus-rig.ts";

Deno.test("heavyCommand reads test runners, builds and disruptive tools", () => {
  const heavy: [string, string][] = [
    ["deno task test", "deno task test"],
    ["deno test -A test/foo_test.ts", "deno test"],
    ["cd app && npm run build", "npm run build"],
    ["FOO=1 time pnpm test", "pnpm test"],
    ["cargo build --release", "cargo build"],
    ["xcodebuild -scheme App", "xcodebuild -scheme"],
    ["open http://localhost:3000", "open http://localhost:3000"],
    ["osascript -e 'beep'", "osascript -e"],
    ["xcrun simctl boot X", "xcrun simctl"],
    ["bash -c 'make all'", "make all"],
    ["sh ./scripts/build.sh", "sh ./scripts/build.sh"],
    ["nice -n 10 go test ./...", "go test"],
    ["./gradlew assemble", "gradlew assemble"],
  ];
  for (const [command, what] of heavy) {
    assertEquals(heavyCommand(command), what, command);
  }
  const light = [
    "deno task check",
    "npm run lint",
    "git status && git diff",
    "ls -la",
    "deno fmt src",
    "gh pr view 12",
    "cat README.md | head",
    "deno run -A scripts/tool.ts",
  ];
  for (const command of light) {
    assertEquals(heavyCommand(command), null, command);
  }
});

Deno.test("heavyCommand takes the config's own lists first", () => {
  const config = { heavy: ["webapp build"], light: ["deno task test:unit"] };
  assertEquals(heavyCommand("webapp build --all", config), "webapp build");
  assertEquals(heavyCommand("deno task test:unit", config), null);
  assertEquals(heavyCommand("deno task test", config), "deno task test");
});

Deno.test("parsePower reads pmset", () => {
  assertEquals(
    parsePower(
      "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t23%; discharging",
    ),
    { onBattery: true, percent: 23 },
  );
  assertEquals(
    parsePower(
      "Now drawing from 'AC Power'\n -InternalBattery-0\t100%; charged",
    ),
    { onBattery: false, percent: 100 },
  );
  assertEquals(parsePower("Now drawing from 'AC Power'\n"), null);
});

Deno.test("quietConfig validates and defaults", () => {
  assertEquals(quietConfig(undefined), DEFAULT_QUIET_CONFIG);
  assertEquals(quietConfig({ heavy: ["webapp build"] }).heavy, [
    "webapp build",
  ]);
  assertThrows(() => quietConfig({ grace: 3 }));
  assertThrows(() => quietConfig({ lowBattery: -1 }));
  assertThrows(() => quietConfig({ heavy: [3] }));
});

Deno.test("Quiet keeps a demo across a restart and ends it after the grace", () => {
  const db = new DatabaseSync(":memory:");
  let now = 1_000_000;
  const seen: [QuietStatus, boolean][] = [];
  const make = () =>
    new Quiet({
      db,
      config: DEFAULT_QUIET_CONFIG,
      now: () => now,
      changed: (status, ended) => seen.push([status, ended]),
    });
  const quiet = make();
  assertEquals(quiet.demo(), false);
  quiet.set(now + 60_000, "alice");
  assert(quiet.demo());
  // A restart finds it.
  const again = make();
  assert(again.demo());
  assertEquals(again.status().demo?.until, now + 60_000);
  // Past `until`, inside the grace: still quiet.
  now += 60_000 + 5 * 60_000;
  again.tick();
  assert(again.demo());
  now += 11 * 60_000;
  again.tick();
  assertEquals(again.demo(), false);
  assertEquals(seen.at(-1)?.[1], true);
  assertEquals(make().demo(), false);
});

Deno.test("Quiet reads a low battery and says so once", async () => {
  const db = new DatabaseSync(":memory:");
  let now = 0;
  let power = { onBattery: true, percent: 25 };
  const seen: QuietStatus[] = [];
  const quiet = new Quiet({
    db,
    config: DEFAULT_QUIET_CONFIG,
    now: () => now,
    power: () => Promise.resolve(power),
    changed: (status) => seen.push(status),
  });
  now = 100_000;
  quiet.tick();
  await settle();
  assertEquals(quiet.status().lowBattery, 25);
  power = { onBattery: true, percent: 24 };
  now += 120_000;
  quiet.tick();
  await settle();
  assertEquals(seen.length, 1);
  power = { onBattery: false, percent: 24 };
  now += 120_000;
  quiet.tick();
  await settle();
  assertEquals(quiet.lowBattery(), false);
  assertEquals(seen.length, 2);
});

Deno.test("nextAt picks today's time, else tomorrow's", () => {
  const now = new Date(2026, 0, 1, 14, 0).getTime();
  assertEquals(nextAt("15:30", now), new Date(2026, 0, 1, 15, 30).getTime());
  assertEquals(nextAt("9:00", now), new Date(2026, 0, 2, 9, 0).getTime());
  assertEquals(nextAt("25:00", now), null);
});

Deno.test("the header menu offers quiet, and its end", () => {
  const base = {
    claimsWaiting: 0,
    sounds: true,
    openClaims: () => {},
    toggleSounds: () => {},
    copyLink: () => {},
    showShortcuts: () => {},
    toggleQuiet: () => {},
  };
  const label = (quiet: boolean) =>
    headerMenu({ ...base, quiet }).some((item) =>
      item.kind === "action" &&
      item.label === (quiet ? "End quiet" : "Quiet for a demo…")
    );
  assert(label(false));
  assert(label(true));
});

Deno.test("set-quiet parses a time or null", () => {
  const parse = (until: unknown) =>
    parseClientMessage(
      JSON.stringify({
        type: "command",
        command: { id: "c1", kind: "set-quiet", until },
      }),
      "alice",
    );
  assertEquals(
    (parse(5) as { command: { until: number } }).command.until,
    5,
  );
  assertEquals(
    (parse(null) as { command: { until: null } }).command.until,
    null,
  );
  assertThrows(() => parse("soon"));
});

Deno.test("only the user sets quiet, and the pages are told", async () => {
  const r = await rig();
  const told: unknown[] = [];
  r.host.subscribe((n) => n.type === "quiet" && told.push(n.quiet));
  const until = r.clock.now + 3_600_000;
  const refused = await r.host.execute({
    id: "q1",
    issuedBy: "session:abc",
    kind: "set-quiet",
    until,
  } as never);
  assertEquals(refused.status, "failed");
  const receipt = await r.execute({ kind: "set-quiet", until });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(r.host.describe().quiet.demo?.until, until);
  assertEquals(told.length, 1);
  assertEquals(r.host.quiet().demo, true);
  await r.execute({ kind: "set-quiet", until: null });
  assertEquals(r.host.quiet().demo, false);
  await r.host.stop();
});

/** The command check the host handed the fake driver for a session. */
function checkOf(r: Awaited<ReturnType<typeof rig>>, id: string) {
  const call = r.driver.calls.findLast((call) =>
    call.method === "startSession" && call.id === id
  ) as { input: { commandCheck?: (tool: string, input: unknown) => unknown } };
  return call.input.commandCheck!;
}

Deno.test("a demo defers an agent's heavy command; the family typed to runs", async () => {
  const r = await rig();
  const root = await r.start();
  r.finish(root, "done");
  await settle();
  const check = checkOf(r, root);
  assertEquals(check("Bash", { command: "deno task test" }), null);
  await r.execute({ kind: "set-quiet", until: r.clock.now + 3_600_000 });
  const denied = check("Bash", { command: "deno task test" }) as {
    deny: string;
  };
  assert(denied.deny.includes("park_until"), JSON.stringify(denied));
  assertEquals(check("Bash", { command: "git status" }), null);
  assertEquals(check("Read", { file_path: "x" }), null);
  assert(r.kinds(root).includes("helm.quiet"));
  // The user types to the family: it runs as usual from then.
  await r.execute({ kind: "prompt", sessionId: root, text: "run them" });
  await settle();
  assertEquals(check("Bash", { command: "deno task test" }), null);
  await r.host.stop();
});

Deno.test("a demo holds a child's brief until it ends", async () => {
  const r = await rig();
  const root = await r.start();
  await settle();
  await r.execute({ kind: "set-quiet", until: r.clock.now + 3_600_000 });
  // The agent itself was started before quiet; the user has not typed since.
  const child = await r.spawn(root);
  await settle();
  const started = () =>
    r.driver.calls.some((call) =>
      call.method === "startSession" && call.id === child
    );
  assertEquals(started(), false);
  await r.execute({ kind: "set-quiet", until: null });
  await settle();
  assert(started());
  await r.host.stop();
});
