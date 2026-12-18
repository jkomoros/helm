import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  CpuWatch,
  DEFAULT_CPU_WATCH_CONFIG,
  discardsStderr,
  parseLine,
  remoteStatus,
  type Sample,
  shellSpawn,
  signInFix,
  type Spawn,
  stderrReason,
  type Stream,
} from "../src/host/cpu-watch.ts";
import { cpuWatchConfig, resolveConfig } from "../src/config.ts";
import {
  ago,
  formatValue,
  level,
  remoteCpuChip,
  sparkRuns,
} from "../src/client/remote-cpu.ts";
import type { RemoteCpuStatus, RemoteMetric } from "../src/host/types.ts";

const MIN = 60_000;

Deno.test("parseLine takes a bare CPU number or named values, and skips the rest", () => {
  assertEquals(parseLine("34"), { cpu: 34 });
  assertEquals(parseLine(" 12.5 "), { cpu: 12.5 });
  assertEquals(parseLine("40%"), { cpu: 40 });
  assertEquals(parseLine("140"), { cpu: 100 });
  assertEquals(parseLine("-3"), { cpu: 0 });
  assertEquals(parseLine(""), null);
  assertEquals(parseLine("procs ---memory---"), null);
  assertEquals(parseLine("r b swpd"), null);
  assertEquals(parseLine("cpu=34 mem=1.25 io=8.5"), {
    cpu: 34,
    mem: 1.25,
    io: 8.5,
  });
  assertEquals(parseLine("io=450ms mem=3% later=9"), { io: 450, mem: 3 });
  assertEquals(parseLine("later=9 other"), null);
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
    { at: now - 29.5 * MIN, values: { cpu: 10 } },
    { at: now - 2 * MIN - 1, values: { cpu: 20, io: 3 } },
    { at: now - 10_000, values: { cpu: 40 } },
    { at: now - 5_000, values: { cpu: 60, io: 4.25 } },
  ];
  const status = remoteStatus("cloud", samples, now, DEFAULT_CPU_WATCH_CONFIG);
  assertEquals(status.metrics.map((m) => m.key), ["cpu", "io"]);
  const [cpu, io] = status.metrics;
  assertEquals(cpu.points.length, 30);
  assertEquals(cpu.points[0], 10);
  assertEquals(cpu.points[27], 20);
  assertEquals(cpu.points[29], 50);
  assertEquals(cpu.points[15], null);
  assertEquals(cpu.current, 60);
  assertEquals([cpu.min, cpu.max], [10, 60]);
  assertEquals([cpu.warn, cpu.crit], [60, 80]);
  assertEquals(cpu.hot, false);
  assertEquals(io.points[29], 4.3);
  assertEquals(io.current, 4.3);
  assertEquals(io.unit, "ms");
  assertEquals(status.hot, false);
  const stale = remoteStatus(
    "cloud",
    samples,
    now + 5 * MIN,
    DEFAULT_CPU_WATCH_CONFIG,
    "exited 255",
  );
  assertEquals(stale.metrics[0].current, null);
  assertEquals(stale.error, "exited 255");
});

Deno.test("remoteStatus is hot only when high for the whole span", () => {
  const now = 100 * MIN;
  const high = (from: number) =>
    Array.from({ length: from * 12 }, (_, i) => ({
      at: now - from * MIN + i * 5000 + 5000,
      values: { cpu: 95, mem: 1 } as Sample["values"],
    }));
  const config = DEFAULT_CPU_WATCH_CONFIG;
  assert(remoteStatus("c", high(6), now, config).hot);
  // Only two minutes of samples: not yet.
  assert(!remoteStatus("c", high(2), now, config).hot);
  // One dip in the span: not hot.
  const dipped = high(6);
  dipped[dipped.length - 3].values = { cpu: 30, mem: 1 };
  assert(!remoteStatus("c", dipped, now, config).hot);
  // Any metric red for the span is hot; hotPercent moves CPU's red.
  const thrash = high(6).map((s) => ({ ...s, values: { cpu: 5, mem: 25 } }));
  const status = remoteStatus("c", thrash, now, config);
  assert(status.hot);
  assertEquals(status.metrics.map((m) => m.hot), [false, true]);
  assert(!remoteStatus("c", high(6), now, { ...config, hotPercent: 96 }).hot);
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
  assertEquals(watch.status()[0].metrics[0].current, 42);
  assertEquals(told.at(-1)![0].metrics[0].current, 42);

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
  assertEquals(watch.status()[0].metrics[0].current, 7);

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

function metric(over: Partial<RemoteMetric> = {}): RemoteMetric {
  return {
    key: "cpu",
    label: "cpu",
    name: "CPU busy",
    unit: "%",
    points: [0, null, 100],
    current: 34,
    min: 0,
    max: 100,
    warn: 60,
    crit: 80,
    top: 100,
    hot: false,
    ...over,
  };
}

Deno.test("the chip: sparklines, values, levels, tone, title and prompt", () => {
  const now = 100 * MIN;
  const status: RemoteCpuStatus = {
    name: "cloud",
    metrics: [metric()],
    lastAt: now - 10_000,
    hot: false,
  };
  const chip = remoteCpuChip(status, now);
  assertEquals(chip.metrics.map((m) => [m.value, m.level]), [["34%", "ok"]]);
  assertEquals(chip.tone, "");
  // Two lone points: a dot each, at its own level.
  assertEquals(chip.metrics[0].runs, [
    { level: "ok", line: "M0 13h0", area: "" },
    { level: "crit", line: "M30 1h0", area: "" },
  ]);
  assert(chip.title.includes("CPU busy: 34% of the whole machine"));
  assert(chip.title.includes("last 30 min: 0% to 100%"));
  assert(chip.title.includes("amber from 60%, red from 80%"));
  assert(chip.title.includes("Last sample: 10 s ago"));
  assertEquals(chip.prompt, "Look into the load on cloud (now: CPU 34%).");

  // The worst metric names the prompt.
  const busy = remoteCpuChip({
    ...status,
    metrics: [
      metric(),
      metric({
        key: "io",
        label: "io",
        name: "Disk latency",
        unit: "ms",
        current: 120,
        warn: 20,
        crit: 100,
        top: 200,
      }),
    ],
  }, now);
  assertEquals(busy.metrics.map((m) => [m.value, m.level]), [
    ["34%", "ok"],
    ["120ms", "crit"],
  ]);
  assertEquals(
    busy.prompt,
    "Look into high disk latency on cloud (now: CPU 34%, disk latency 120ms).",
  );
  assertEquals(remoteCpuChip({ ...status, hot: true }, now).tone, "hot");

  const off = remoteCpuChip({
    ...status,
    metrics: [metric({ current: null })],
    error: "exited 255",
  }, now);
  assertEquals(off.metrics[0].value, "–");
  assertEquals(off.metrics[0].level, "off");
  assertEquals(off.tone, "error");
  assertEquals(off.word, "error");
  assert(off.title.includes("No data (exited 255)"));
  // Stale, with no failure to name: the sparklines stay.
  const stale = remoteCpuChip({
    ...status,
    metrics: [metric({ current: null })],
    error: "silent for 2 min",
  }, now);
  assertEquals([stale.tone, stale.word], ["off", null]);
  const none = remoteCpuChip(
    { ...status, metrics: [], error: "starting" },
    now,
  );
  assertEquals([none.tone, none.word], ["off", "no data"]);
  assertEquals(ago(now - 3 * MIN, now), "3 min ago");
});

Deno.test("sparkRuns cuts the line by level, a stretch taking the worse end", () => {
  const spec = { warn: 60, crit: 80, top: 100 };
  assertEquals(sparkRuns([], spec), []);
  assertEquals(sparkRuns([50, 50], spec), [
    { level: "ok", line: "M0 7L30 7", area: "M0 7L30 7L30 14L0 14Z" },
  ]);
  const runs = sparkRuns([10, 20, 70, 70, 90, null, 10, 10], spec, 70);
  assertEquals(runs.map((r) => r.level), ["ok", "warn", "crit", "ok"]);
  assertEquals(runs[0].line, "M0 11.8L10 10.6");
  assertEquals(runs[1].line, "M10 10.6L20 4.6L30 4.6");
  assertEquals(runs[2].line, "M30 4.6L40 2.2");
  assertEquals(runs[3].line, "M60 11.8L70 11.8");
  // Over the top is drawn at it.
  assertEquals(
    sparkRuns([500, 500], { ...spec, top: 200 })[0].line,
    "M0 1L30 1",
  );
  assertEquals(level(80, spec), "crit");
  assertEquals(level(59.9, spec), "ok");
  assertEquals(formatValue(1.25, "%"), "1.3%");
  assertEquals(formatValue(4, "ms"), "4ms");
  assertEquals(formatValue(107.5, "ms"), "108ms");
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
  assert(watch.status()[0].error!.startsWith("silent for"));
  assertEquals(started.length, 2);
  // The new run is not judged by the old sample.
  await tick(60);
  assert(!(started[1].stream as Stream & { killed: boolean }).killed);
  watch.stop();
});

Deno.test("shellSpawn's kill ends what the shell's children started", async () => {
  // A marker of this run's own, so a concurrent run of this test (helm checks
  // several commits at once) does not leave sleeps that match it.
  const marker = `sleep 31.${crypto.getRandomValues(new Uint32Array(1))[0]}`;
  const stream = shellSpawn(`sh -c '${marker}' | cat`);
  await tick(200);
  stream.kill();
  await stream.status;
  await tick(200);
  const left = await new Deno.Command("pgrep", {
    args: ["-f", marker],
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
  assertEquals(watch.status()[0].metrics[0].max, 10);
  await tick(600);
  assertEquals(told, 2);
  watch.stop();
});

const GCLOUD_SIGN_IN = [
  "ERROR: (gcloud.compute.ssh) You do not currently have an active account selected.",
  "Please run:",
  "  $ gcloud auth login",
  "to obtain new credentials.",
  "If you have already logged in with a different account, run:",
  "  $ gcloud config set account ACCOUNT",
  "to select an already authenticated account to use.",
];

Deno.test("signInFix and stderrReason read why a command ended", () => {
  assertEquals(signInFix(GCLOUD_SIGN_IN), "gcloud auth login");
  assertEquals(
    signInFix(["ERROR: (gcloud.compute.ssh) Reauthentication failed."]),
    "gcloud auth login",
  );
  assertEquals(
    signInFix(["alice@host.example: Permission denied (publickey)."]),
    "ssh-add",
  );
  assertEquals(
    signInFix([
      "Error when retrieving token from sso: Token has expired and refresh failed",
      "aws sso login",
    ]),
    "aws sso login",
  );
  assertEquals(
    signInFix(["Please run 'az login' to setup account."]),
    "az login",
  );
  assertEquals(signInFix(["You are not logged in."]), "");
  assertEquals(
    signInFix(["ssh: connect to host x port 22: Connection refused"]),
    null,
  );
  assertEquals(
    stderrReason(GCLOUD_SIGN_IN),
    "ERROR: (gcloud.compute.ssh) You do not currently have an active account selected.",
  );
  assertEquals(
    stderrReason(["Warning: x", "something odd", ""]),
    "something odd",
  );
  assertEquals(stderrReason([]), "");
  assert(
    discardsStderr("gcloud compute ssh vm -- -o BatchMode=yes 2>/dev/null"),
  );
  assert(discardsStderr("ssh host cmd &> /dev/null"));
  assert(!discardsStderr("ssh host cmd 2>&1"));
});

async function endedWith(command: string): Promise<RemoteCpuStatus> {
  const watch = new CpuWatch({
    config: {
      ...DEFAULT_CPU_WATCH_CONFIG,
      remotes: [{ name: "cloud", command }],
    },
    changed: () => {},
    backoffMs: 60_000,
  });
  watch.start();
  for (let i = 0; i < 100 && watch.status()[0].error === "starting"; i++) {
    await tick(20);
  }
  const status = watch.status()[0];
  watch.stop();
  return status;
}

Deno.test("a command whose stderr says to sign in shows needs sign-in", async () => {
  const status = await endedWith(
    `printf '%s\\n' ${
      GCLOUD_SIGN_IN.map((l) => `'${l}'`).join(" ")
    } >&2; exit 1`,
  );
  assertEquals(
    status.error,
    "exited 1: ERROR: (gcloud.compute.ssh) You do not currently have an active account selected.",
  );
  assertEquals(status.signIn, "gcloud auth login");
  const chip = remoteCpuChip(status, Date.now());
  assertEquals(chip.word, "needs sign-in");
  assertEquals(chip.tone, "signin");
  assert(chip.title.includes("run `gcloud auth login` in a terminal"));
  assert(chip.title.includes("You do not currently have an active account"));
  assert(chip.prompt.includes("gets no data: exited 1: ERROR"));
});

Deno.test("a command that fails otherwise shows error, with its line", async () => {
  const status = await endedWith(
    "echo 'ssh: connect to host vm port 22: Connection refused' >&2; exit 255",
  );
  assertEquals(
    status.error,
    "exited 255: ssh: connect to host vm port 22: Connection refused",
  );
  assertEquals(status.signIn, undefined);
  const chip = remoteCpuChip(status, Date.now());
  assertEquals(chip.word, "error");
  assertEquals(chip.tone, "error");
  assert(chip.title.includes("No data (exited 255: ssh: connect to host"));

  // stderr thrown away: helm says so.
  const hidden = await endedWith("(echo nope >&2) 2>/dev/null; exit 1");
  assertEquals(
    hidden.error,
    "exited 1 (its stderr goes to /dev/null, so helm cannot say why)",
  );
});
