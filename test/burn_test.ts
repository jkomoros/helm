import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { assessBurn, climbOver, type FamilyBurn } from "../src/host/burn.ts";
import { busInstructions, DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { busConfig } from "../src/config.ts";
import { cwd, rig, settle, status } from "./bus-rig.ts";

const family = (
  root: string,
  turns: number,
  spawns: number,
  working: Record<string, number>,
): FamilyBurn => ({
  root,
  turns,
  spawns,
  working: new Map(Object.entries(working)),
});

Deno.test("a busy afternoon trips no burn threshold", () => {
  // Three orchestrators, four children each working, on two accounts.
  const families = [
    family("a", 40, 12, { work: 4 }),
    family("b", 30, 10, { work: 4 }),
    family("c", 20, 8, { home: 4 }),
  ];
  const climbs = [
    { profile: "work", window: "five_hour", climb: 25 },
    { profile: "work", window: "seven_day", climb: 4 },
  ];
  assertEquals(assessBurn(families, climbs, DEFAULT_BUS_CONFIG), []);
});

Deno.test("the burn watch lays each signal on the family doing most of it", () => {
  const families = [
    family("a", 130, 2, { work: 1 }),
    family("b", 0, 3, { work: 3, home: 1 }),
  ];
  const climbs = [
    { profile: "work", window: "seven_day", climb: 20 },
    // No family works on it: the user's own burn, not the watch's.
    { profile: "solo", window: "five_hour", climb: 99 },
  ];
  const found = assessBurn(families, climbs, DEFAULT_BUS_CONFIG);
  assertEquals(found.map((f) => [f.root, f.signal, f.extreme]), [
    ["b", "usage", true],
    ["a", "turns", false],
  ]);
  assertStringIncludes(found[0].detail, "work's weekly usage climbed 20");
});

Deno.test("a fall in a figure (a reset window) is no climb", () => {
  const now = 10_000_000;
  const samples = [{ at: now - 3_000_000, value: 90 }];
  assertEquals(climbOver(samples, now, 10), 0);
  assertEquals(climbOver(samples, now, 95), 5);
  assertEquals(climbOver([{ at: now - 4_000_000, value: 0 }], now, 50), 0);
});

Deno.test("a flagged family is shown to the user, and held once they throttle it", async () => {
  const r = await rig({ bus: { burnWorking: 1, burnAutoFactor: 0 } });
  const parent = await r.start();
  const first = await r.spawn(parent);
  await r.spawn(parent);
  assertEquals(r.host.checkBurn(), [parent]);
  // Not twice for one burn.
  assertEquals(r.host.checkBurn(), []);
  const root = () => r.host.listSessions().find((s) => s.id === parent)!;
  assertEquals(root().burn?.throttled, false);
  assertStringIncludes(root().burn!.detail, "2 sessions agents started");
  const need = r.host.sessionOverview(first)!.needs[0];
  assertEquals(need.kind, "burn");

  await r.execute({ kind: "answer-burn", sessionId: first, throttle: true });
  assertEquals(root().burn?.throttled, true);
  const refused = await r.driver.tool(parent, "spawn_session", { prompt: "x" });
  assertEquals(refused.isError, true);
  assertStringIncludes(refused.text, "paused");
  // A report does not wake the idle parent while throttled.
  r.finish(parent, "waiting");
  await settle();
  r.finish(first, "part done");
  await settle();
  assertEquals(status(r.host, parent), "idle");

  // Lifted, the report goes up and spawns pass again.
  await r.execute({ kind: "refill-bus-budget", sessionId: parent });
  await settle();
  assertEquals(status(r.host, parent), "working");
  assertEquals(root().burn, undefined);
  const ok = await r.driver.tool(parent, "spawn_session", { prompt: "y" });
  assertEquals(ok.isError, false, ok.text);
  // Lifting it keeps it from being flagged again for an hour.
  assertEquals(r.host.checkBurn(), []);
  await r.host.stop();
});

Deno.test("fine, carry on: no flag again for an hour", async () => {
  const r = await rig({ bus: { burnWorking: 1, burnAutoFactor: 0 } });
  const parent = await r.start();
  await r.spawn(parent);
  await r.spawn(parent);
  assertEquals(r.host.checkBurn(), [parent]);
  await r.execute({ kind: "answer-burn", sessionId: parent, throttle: false });
  const root = () => r.host.listSessions().find((s) => s.id === parent)!;
  assertEquals(root().burn, undefined);
  r.clock.now += 30 * 60_000;
  assertEquals(r.host.checkBurn(), []);
  r.clock.now += 31 * 60_000;
  assertEquals(r.host.checkBurn(), [parent]);
  await r.host.stop();
});

Deno.test("answered from a child's page, the burn card leaves that page at once", async () => {
  const r = await rig({ bus: { burnWorking: 1, burnAutoFactor: 0 } });
  const parent = await r.start();
  const child = await r.spawn(parent);
  await r.spawn(parent);
  assertEquals(r.host.checkBurn(), [parent]);
  assertEquals(r.host.sessionOverview(child)!.needs[0]?.kind, "burn");
  r.finish(parent, "spawned them");
  await settle();
  assertEquals(status(r.host, parent), "idle");
  const told: string[] = [];
  r.host.subscribe((note) => {
    if (note.type === "overview") told.push(...note.sessionIds);
  });
  await r.execute({ kind: "answer-burn", sessionId: child, throttle: false });
  await settle();
  // The child's page is told its overview changed, and the card is gone.
  assert(told.includes(child), `told: ${told}`);
  assertEquals(
    r.host.sessionOverview(child)!.needs.some((n) => n.kind === "burn"),
    false,
  );
  // Dismissing starts no turn.
  assertEquals(status(r.host, parent), "idle");
  // A second tap (a double click) is harmless.
  await r.execute({ kind: "answer-burn", sessionId: child, throttle: false });
  assertEquals(
    r.host.listSessions().find((s) => s.id === parent)!.burn,
    undefined,
  );
  await r.host.stop();
});

Deno.test("an extreme burn is throttled by helm, which says so", async () => {
  const r = await rig({ bus: { burnWorking: 1, burnAutoFactor: 2 } });
  const parent = await r.start();
  await r.spawn(parent);
  await r.spawn(parent);
  assertEquals(r.host.checkBurn(), [parent]);
  const burn = r.host.listSessions().find((s) => s.id === parent)!.burn!;
  assertEquals([burn.throttled, burn.auto], [true, true]);
  const refused = await r.driver.tool(parent, "spawn_session", { prompt: "x" });
  assertEquals(refused.isError, true);
  await r.host.stop();
});

Deno.test("an account's climb is flagged on the family working on it", async () => {
  const r = await rig({ bus: { burnAutoFactor: 0 } });
  const parent = await r.start();
  await r.spawn(parent);
  const limit = (utilization: number) =>
    r.store.writeLimit({
      profile: "~/.claude",
      window: "seven_day",
      status: "allowed",
      utilization,
      resetsAt: null,
    });
  limit(0.2);
  assertEquals(r.host.checkBurn(), []);
  r.clock.now += 30 * 60_000;
  limit(0.32);
  assertEquals(r.host.checkBurn(), [parent]);
  const burn = r.host.listSessions().find((s) => s.id === parent)!.burn!;
  assertStringIncludes(burn.detail, "weekly usage climbed 12 points");
  await r.host.stop();
});

Deno.test("sessions the user started and helm's claims calls are not burn", async () => {
  const r = await rig({ bus: { burnWorking: 1 } });
  await r.start();
  await r.start("another");
  r.store.createSession({
    id: "claims-1",
    provider: "claude",
    title: "a call for claims",
    cwd,
    repoRoot: cwd,
    profile: "~/.claude",
    mode: "default",
    sandbox: false,
    sandboxWritePaths: [],
    role: "claims",
  });
  r.store.updateSession("claims-1", { status: "working", archived: true });
  assertEquals(r.host.checkBurn(), []);
  await r.host.stop();
});

Deno.test("the bus has no firm cap, and an old config naming one still loads", () => {
  assert(!("maxLiveSessions" in DEFAULT_BUS_CONFIG));
  assertEquals(busConfig({ maxLiveSessions: 8 }), DEFAULT_BUS_CONFIG);
  const text = busInstructions(DEFAULT_BUS_CONFIG).replace(/\s+/g, " ");
  assert(!text.includes("sessions in all"));
  assertStringIncludes(text, "burning quota suspiciously fast");
});

Deno.test("agents are told to be an orchestrator or an executor", () => {
  const text = busInstructions(DEFAULT_BUS_CONFIG).replace(/\s+/g, " ");
  assertStringIncludes(text, "## Orchestrator or executor");
  assertStringIncludes(text, "can run in parallel goes to a child session");
  assertStringIncludes(
    text,
    "Once you start sub-agents you are an orchestrator: give your children " +
      "all of the execution tasks",
  );
});

Deno.test("a parent may run many children at once, and the burn watch flags too many", async () => {
  assertEquals(DEFAULT_BUS_CONFIG.maxLiveChildren, 0);
  // An old config naming a cap still loads, and keeps it.
  assertEquals(busConfig({ maxLiveChildren: 4 }).maxLiveChildren, 4);
  const text = busInstructions(DEFAULT_BUS_CONFIG).replace(/\s+/g, " ");
  assert(!text.includes("children of yours at work"));
  assertStringIncludes(
    busInstructions({ ...DEFAULT_BUS_CONFIG, maxLiveChildren: 4 })
      .replace(/\s+/g, " "),
    "4 children of yours at work at once",
  );

  const { host, driver, start, spawn } = await rig();
  const parent = await start();
  for (let i = 0; i < 6; i++) await spawn(parent);
  const more = await driver.tool(parent, "spawn_session", { prompt: "x" });
  assertEquals(more.isError, false, more.text);
  await host.stop();

  // One family alone, past burnWorking, is flagged; at twice it, throttled.
  const one = assessBurn([family("a", 0, 0, { work: 21 })], [], {
    ...DEFAULT_BUS_CONFIG,
    burnSpawnsPerHour: 0,
  });
  assertEquals(one.map((f) => [f.root, f.signal, f.extreme]), [
    ["a", "working", false],
  ]);
  const runaway = assessBurn([family("a", 0, 0, { work: 40 })], [], {
    ...DEFAULT_BUS_CONFIG,
    burnSpawnsPerHour: 0,
  });
  assertEquals(runaway[0].extreme, true);
});
