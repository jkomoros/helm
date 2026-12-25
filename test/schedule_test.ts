import { assertEquals, assertThrows } from "@std/assert";
import { AgentHost, type HostConfig } from "../src/host/host.ts";
import { DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { type Periodic, schedule, type Timers } from "../src/host/schedule.ts";
import { Store } from "../src/host/store.ts";
import { FakeDriver } from "./fake-driver.ts";

/** Timers that only record: each interval, its tick, and whether it stopped. */
function fakeTimers() {
  const set: { ms: number; tick: () => void; stopped: boolean }[] = [];
  const timers: Timers = {
    every(ms, tick) {
      const entry = { ms, tick, stopped: false };
      set.push(entry);
      return () => entry.stopped = true;
    },
  };
  return { timers, set };
}

function job(name: string, log: string[], over: Partial<Periodic> = {}) {
  return {
    name,
    every: 1000,
    firstNow: false,
    when: () => true,
    run: () => void log.push(name),
    ...over,
  };
}

Deno.test("schedule: a job runs first only if firstNow, then on its interval", () => {
  const { timers, set } = fakeTimers();
  const log: string[] = [];
  const stop = schedule(timers, [
    job("now", log, { firstNow: true, every: 5 }),
    job("later", log, { every: 7 }),
    job("never", log, { when: () => false }),
  ]);
  assertEquals(log, ["now"]);
  assertEquals(set.map((each) => each.ms), [5, 7]);
  set[1].tick();
  set[0].tick();
  assertEquals(log, ["now", "later", "now"]);
  stop();
  assertEquals(set.map((each) => each.stopped), [true, true]);
});

Deno.test("schedule: it catches nothing", () => {
  const { timers, set } = fakeTimers();
  const boom = () => {
    throw new Error("boom");
  };
  assertThrows(
    () => schedule(timers, [job("first", [], { firstNow: true, run: boom })]),
    Error,
    "boom",
  );
  // A first tick that throws starts no interval.
  assertEquals(set, []);
  schedule(timers, [job("tick", [], { run: boom })]);
  assertThrows(() => set[0].tick(), Error, "boom");
});

const MIN = 60_000;

async function intervals(extra: Partial<HostConfig>): Promise<number[]> {
  const { timers, set } = fakeTimers();
  const host = new AgentHost({
    store: new Store(":memory:"),
    drivers: [new FakeDriver()],
    timers,
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      ...extra,
    },
  });
  await host.start();
  const started = set.map((each) => each.ms);
  await host.stop();
  assertEquals(set.every((each) => each.stopped), true);
  return started;
}

Deno.test("host timers: a trial start schedules none", async () => {
  assertEquals(await intervals({ trial: true, resumeInterrupted: true }), []);
});

Deno.test("host timers: without resumeInterrupted only heal and unpark", async () => {
  assertEquals(await intervals({ resumeInterrupted: false }), [
    5 * MIN, // heal
    30_000, // unpark
  ]);
});

Deno.test("host timers: all seven, in order, with a bus and the lifecycle watch", async () => {
  assertEquals(
    await intervals({
      resumeInterrupted: true,
      bus: { ...DEFAULT_BUS_CONFIG, enabled: true },
      lifecycleWatch: { max: 20, tellAgent: true },
    }),
    [
      5 * MIN, // heal
      30_000, // unpark
      10 * MIN, // login recheck
      MIN, // burn
      30_000, // lifecycle look
      MIN, // spare + teams
      MIN, // pins + deadlines
    ],
  );
});

Deno.test("host timers: no bus, no burn; lifecycle max 0, no look", async () => {
  assertEquals(
    await intervals({
      resumeInterrupted: true,
      bus: { ...DEFAULT_BUS_CONFIG, enabled: false },
      lifecycleWatch: { max: 0, tellAgent: true },
    }),
    [5 * MIN, 30_000, 10 * MIN, MIN, MIN],
  );
});
