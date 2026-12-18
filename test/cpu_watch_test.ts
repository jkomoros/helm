import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  CpuWatch,
  DEFAULT_CPU_WATCH_CONFIG,
  parseCpuLine,
  remoteStatus,
  type Sample,
  shellSpawn,
  type Spawn,
  type Stream,
} from "../src/host/cpu-watch.ts";
import { cpuWatchConfig, resolveConfig } from "../src/config.ts";
import { ago, remoteCpuChip, sparkPath } from "../src/client/remote-cpu.ts";
import type { RemoteCpuStatus } from "../src/host/types.ts";

const MIN = 60_000;

Deno.test("parseCpuLine takes a number a line, clamped, and skips the rest", () => {
  assertEquals(parseCpuLine("34"), 34);
  assertEquals(parseCpuLine(" 12.5 "), 12.5);
  assertEquals(parseCpuLine("40%"), 40);
  assertEquals(parseCpuLine("140"), 100);
  assertEquals(parseCpuLine("-3"), 0);
  assertEquals(parseCpuLine(""), null);
  assertEquals(parseCpuLine("procs ---memory---"), null);
  assertEquals(parseCpuLine("r b swpd"), null);
});

Deno.test("cpuWatchConfig defaults, validates, and ignores keys it does not know", () => {
  assertEquals(cpuWatchConfig(undefined), DEFAULT_CPU_WATCH_CONFIG);
  const config = cpuWatchConfig({
    remotes: [{ name: " cloud ", command: "echo 5", later: true }],
    hotPercent: 90,
    fromTheFuture: 1,
  });
  assertEquals(config.remotes, [{ name: "cloud", command: "echo 5" }]);
  assertEquals(config.hotPercent, 90);
  assertEquals(config.hotMinutes, 5);
  assertThrows(() => cpuWatchConfig({ remotes: [{ name: "x" }] }));
  assertThrows(() => cpuWatchConfig({ remotes: "x" }));
  assertThrows(() => cpuWatchConfig({ hotPercent: -1 }));
  // Absent from a whole config: no remotes.
  assertEquals(
    resolveConfig({ profiles: ["~/.claude"], codexProfiles: ["~/.codex"] }, "/")
      .cpuWatch.remotes,
    [],
  );
});

Deno.test("remoteStatus buckets by minute, and says no data once stale", () => {
  const now = 100 * MIN;
  const samples: Sample[] = [
    { at: now - 29.5 * MIN, cpu: 10 },
    { at: now - 2 * MIN - 1, cpu: 20 },
    { at: now - 10_000, cpu: 40 },
    { at: now - 5_000, cpu: 60 },
  ];
  const status = remoteStatus("cloud", samples, now, DEFAULT_CPU_WATCH_CONFIG);
  assertEquals(status.points.length, 30);
  assertEquals(status.points[0], 10);
  assertEquals(status.points[27], 20);
  assertEquals(status.points[29], 50);
  assertEquals(status.points[15], null);
  assertEquals(status.current, 60);
  assertEquals([status.min, status.max], [10, 60]);
  assertEquals(status.hot, false);
  const stale = remoteStatus(
    "cloud",
    samples,
    now + 5 * MIN,
    DEFAULT_CPU_WATCH_CONFIG,
    "exited 255",
  );
  assertEquals(stale.current, null);
  assertEquals(stale.error, "exited 255");
});

Deno.test("remoteStatus is hot only when high for the whole span", () => {
  const now = 100 * MIN;
  const high = (from: number) =>
    Array.from({ length: from * 12 }, (_, i) => ({
      at: now - from * MIN + i * 5000 + 5000,
      cpu: 95,
    }));
  const config = DEFAULT_CPU_WATCH_CONFIG;
  assert(remoteStatus("c", high(6), now, config).hot);
  // Only two minutes of samples: not yet.
  assert(!remoteStatus("c", high(2), now, config).hot);
  // One dip in the span: not hot.
  const dipped = high(6);
  dipped[dipped.length - 3].cpu = 30;
  assert(!remoteStatus("c", dipped, now, config).hot);
});

/** A command the test feeds by hand. */
function fakeStream() {
  let resolveStatus!: (s: string) => void;
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  const push = (line: string) => {
    queue.push(line);
    wake?.();
  };
  const end = () => {
    done = true;
    wake?.();
    resolveStatus("exited 1");
  };
  const stream: Stream & { killed: boolean } = {
    killed: false,
    lines: (async function* () {
      while (true) {
        if (queue.length) {
          yield queue.shift()!;
          continue;
        }
        if (done) return;
        await new Promise<void>((r) => wake = r);
        wake = null;
      }
    })(),
    kill() {
      stream.killed = true;
      end();
    },
    status: new Promise((r) => resolveStatus = r),
  };
  return { stream, push, end };
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

Deno.test("CpuWatch takes samples and restarts a dead command with backoff", async () => {
  const started: { at: number; fake: ReturnType<typeof fakeStream> }[] = [];
  const spawn: Spawn = () => {
    const fake = fakeStream();
    started.push({ at: Date.now(), fake });
    return fake.stream;
  };
  const told: RemoteCpuStatus[][] = [];
  const watch = new CpuWatch({
    config: {
      ...DEFAULT_CPU_WATCH_CONFIG,
      remotes: [{ name: "cloud", command: "fake" }],
    },
    changed: (remotes) => told.push(remotes),
    spawn,
    backoffMs: 50,
    maxBackoffMs: 150,
    silentMs: 10_000,
    minGapMs: 0,
  });
  watch.start();
  assertEquals(started.length, 1);
  started[0].fake.push("procs");
  started[0].fake.push("42");
  await tick();
  assertEquals(watch.status()[0].current, 42);
  assertEquals(told.at(-1)![0].current, 42);

  // It dies: started again after the backoff, which doubles while it fails.
  started[0].fake.end();
  await tick(10);
  assertEquals(watch.status()[0].error, undefined); // the sample is fresh
  assertEquals(started.length, 1);
  await tick(80);
  assertEquals(started.length, 2);
  started[1].fake.end();
  await tick(60);
  assertEquals(started.length, 2, "waits 100 ms the second time");
  await tick(80);
  assertEquals(started.length, 3);
  started[2].fake.end();
  await tick(250);
  assertEquals(started.length, 4, "capped at 150 ms");
  // A sample brings the backoff back to the start.
  started[3].fake.push("7");
  await tick();
  started[3].fake.end();
  await tick(90);
  assertEquals(started.length, 5);
  assertEquals(watch.status()[0].current, 7);

  watch.stop();
  assert((started[4].fake.stream as Stream & { killed: boolean }).killed);
  await tick(200);
  assertEquals(started.length, 5, "nothing starts once stopped");
});

Deno.test("shellSpawn streams a real command's lines, and kill ends it", async () => {
  const stream = shellSpawn("echo 12; echo x; sleep 30 | cat");
  const lines: string[] = [];
  for await (const line of stream.lines) {
    lines.push(line);
    if (lines.length === 2) break;
  }
  assertEquals(lines, ["12", "x"]);
  stream.kill();
  assert((await stream.status).length > 0);
});

Deno.test("the chip: sparkline, value, tone and title", () => {
  const now = 100 * MIN;
  const status: RemoteCpuStatus = {
    name: "cloud",
    points: [0, null, 100],
    current: 34,
    min: 0,
    max: 100,
    lastAt: now - 10_000,
    hot: false,
  };
  const chip = remoteCpuChip(status, now);
  assertEquals(chip.value, "34%");
  assertEquals(chip.tone, "");
  assertEquals(chip.path, "M0 11.5M30 0.5");
  assert(chip.title.includes("Now: 34%"));
  assert(chip.title.includes("Last 30 min: 0% to 100%"));
  assert(chip.title.includes("Last sample: 10 s ago"));
  assertEquals(chip.prompt, "Look into high CPU on cloud.");
  assertEquals(remoteCpuChip({ ...status, hot: true }, now).tone, "hot");
  const off = remoteCpuChip(
    { ...status, current: null, error: "exited 255" },
    now,
  );
  assertEquals(off.value, "no data");
  assertEquals(off.tone, "off");
  assert(off.title.includes("No data (exited 255)"));
  assertEquals(sparkPath([50, 50]), "M0 6L30 6");
  assertEquals(sparkPath([]), "");
  assertEquals(ago(now - 3 * MIN, now), "3 min ago");
});

Deno.test("CpuWatch restarts a silent command, and gives the new run its own time", async () => {
  const started: ReturnType<typeof fakeStream>[] = [];
  let now = 0;
  const watch = new CpuWatch({
    config: {
      ...DEFAULT_CPU_WATCH_CONFIG,
      remotes: [{ name: "cloud", command: "fake" }],
    },
    changed: () => {},
    spawn: () => {
      const fake = fakeStream();
      started.push(fake);
      return fake.stream;
    },
    now: () => now,
    backoffMs: 10,
    silentMs: 30,
    minGapMs: 0,
  });
  watch.start();
  started[0].push("5");
  await tick();
  // Quiet past silentMs: killed, and shown as silent.
  now = 100_000;
  await tick(60);
  assert((started[0].stream as Stream & { killed: boolean }).killed);
  assertEquals(watch.status()[0].error, "silent");
  assertEquals(started.length, 2);
  // The new run is not judged by the old sample.
  await tick(60);
  assert(!(started[1].stream as Stream & { killed: boolean }).killed);
  watch.stop();
});

Deno.test("shellSpawn's kill ends what the shell's children started", async () => {
  const stream = shellSpawn("sh -c 'sleep 31.4159' | cat");
  await tick(200);
  stream.kill();
  await stream.status;
  await tick(200);
  const left = await new Deno.Command("pgrep", {
    args: ["-f", "sleep 31.4159"],
    stdout: "piped",
  }).output();
  assertEquals(new TextDecoder().decode(left.stdout).trim(), "");
});

Deno.test("CpuWatch keeps at most one sample a second, and tells the page sparingly", async () => {
  let now = 1_000_000;
  let told = 0;
  const fake = fakeStream();
  const watch = new CpuWatch({
    config: {
      ...DEFAULT_CPU_WATCH_CONFIG,
      remotes: [{ name: "cloud", command: "fake" }],
    },
    changed: () => told++,
    spawn: () => fake.stream,
    now: () => now,
    notifyMs: 500,
  });
  watch.start();
  for (let i = 0; i < 20; i++) {
    fake.push(String(i));
    await tick();
    now += 100;
  }
  await tick();
  assertEquals(told, 1, "the first sample at once, the rest held");
  assertEquals(watch.status()[0].max, 10);
  await tick(600);
  assertEquals(told, 2);
  watch.stop();
});
