/**
 * The CPU of machines elsewhere, for the page's sparkline chips: what the
 * Activity Monitor dock icon gave when the work ran on this Mac, a glance
 * that says something is off before anything fails.
 *
 * Each remote is a shell command, from config only (`cpuWatch.remotes`),
 * that keeps running and prints a line every few seconds: an ssh running a
 * little awk over `/proc`, say. A line is named values, any of
 * `cpu=34 mem=1.2 io=8.5`: CPU busy (percent), memory pressure (percent of
 * time tasks stalled on memory, Linux PSI `some avg10`) and disk latency
 * (milliseconds a request took, on average). A bare number is CPU, as the
 * first version of this took it, so a command that prints only that still
 * works. Each value is coloured by how bad it is (`METRICS`).
 * One long-lived connection, not one per sample. helm keeps it running:
 * when it exits, or prints nothing for `SILENT_MS`, it is started again
 * after a backoff that doubles from `BACKOFF_MS` to `MAX_BACKOFF_MS`, and
 * comes back to the start once a sample arrives. Half an hour of samples
 * is kept in memory, nothing on disk: after a restart of helm the graph
 * starts empty.
 *
 * When a run ends with no data, the chip says why: its exit status and the
 * last line it wrote to stderr, and "needs sign-in" when that stderr matches
 * a known sign-in prompt (`SIGN_IN`). stderr is read for that alone, never
 * for samples; a command that sends it to /dev/null leaves helm only the
 * exit status, and the chip says so.
 */

import { held } from "./loop-watch.ts";
import type {
  RemoteCpuStatus,
  RemoteMetric,
  RemoteMetricKey,
} from "./types.ts";
export type { RemoteCpuStatus, RemoteMetric, RemoteMetricKey };

export interface CpuRemote {
  /** Shown on the chip: "cloud". */
  name: string;
  /** Run with `/bin/sh -c`. */
  command: string;
}

export interface CpuWatchConfig {
  remotes: CpuRemote[];
  /** CPU busy at or over this percent (red) ... */
  hotPercent: number;
  /** ... or any metric at red, for this many minutes tints the chip. */
  hotMinutes: number;
}

export const DEFAULT_CPU_WATCH_CONFIG: CpuWatchConfig = {
  remotes: [],
  hotPercent: 80,
  hotMinutes: 5,
};

/** How much history is kept and drawn. */
export const WINDOW_MS = 30 * 60_000;
/** One point of the sparkline per this. */
export const BUCKET_MS = 60_000;
export const BACKOFF_MS = 5_000;
export const MAX_BACKOFF_MS = 5 * 60_000;
/** A command quiet this long is taken to have hung, and started again. */
export const SILENT_MS = 2 * 60_000;
/** A last sample older than this is no data. */
export const STALE_MS = 60_000;
/** Samples closer together than this are dropped: a bound on memory. */
export const MIN_GAP_MS = 1_000;
/** The pages are told at most once in this. */
export const NOTIFY_MS = 10_000;

interface MetricSpec {
  key: RemoteMetricKey;
  label: string;
  name: string;
  unit: "%" | "ms";
  warn: number;
  crit: number;
  top: number;
}

/**
 * What each metric is, and where amber and red begin. CPU's red is
 * `hotPercent`, its amber three quarters of that. Memory pressure: a few
 * percent of stalled time is felt, a fifth is thrashing. Disk latency: a
 * local SSD or a cloud disk answers in a few ms; tens of ms is a queue.
 */
export const METRICS: readonly MetricSpec[] = [
  {
    key: "cpu",
    label: "cpu",
    name: "CPU busy",
    unit: "%",
    warn: 60,
    crit: 80,
    top: 100,
  },
  {
    key: "mem",
    label: "mem",
    name: "Memory pressure",
    unit: "%",
    warn: 5,
    crit: 20,
    top: 40,
  },
  {
    key: "io",
    label: "io",
    name: "Disk latency",
    unit: "ms",
    warn: 20,
    crit: 100,
    top: 200,
  },
];

const KEYS = new Set<string>(METRICS.map((m) => m.key));

export type Values = Partial<Record<RemoteMetricKey, number>>;

/**
 * A line's values, or null for a line with none: `cpu=34 mem=1.2 io=8.5`
 * (a `%` or `ms` after a value is allowed), or a bare number for CPU.
 * Names helm does not know are skipped, so a newer command still works.
 */
export function parseLine(line: string): Values | null {
  const values: Values = {};
  const text = line.trim();
  const bare = text.replace(/%$/, "");
  if (/^-?\d+(\.\d+)?$/.test(bare)) {
    values.cpu = clamp("cpu", Number(bare));
    return values;
  }
  for (const token of text.split(/\s+/)) {
    const match = /^([a-z]+)=(-?\d+(?:\.\d+)?)(?:%|ms)?$/.exec(token);
    if (!match || !KEYS.has(match[1])) continue;
    const key = match[1] as RemoteMetricKey;
    values[key] = clamp(key, Number(match[2]));
  }
  return Object.keys(values).length ? values : null;
}

function clamp(key: RemoteMetricKey, value: number): number {
  const high = key === "io" ? Infinity : 100;
  return Math.min(high, Math.max(0, value));
}

/** One decimal. */
function round(value: number): number {
  return Math.round(value * 10) / 10;
}

/** How many of a run's last stderr lines are kept. */
export const STDERR_LINES = 12;
/** A kept stderr line is cut to this. */
const STDERR_WIDTH = 300;

/**
 * stderr that means a sign-in has lapsed, and what to run for it ("" when
 * there is no one command). The first match wins: the specific ones first.
 */
export const SIGN_IN: readonly { pattern: RegExp; fix: string }[] = [
  {
    pattern:
      /gcloud auth login|reauthentication|do not currently have an active account|problem refreshing your current auth tokens/i,
    fix: "gcloud auth login",
  },
  {
    pattern: /aws sso login|sso session .* (has )?expired/i,
    fix: "aws sso login",
  },
  { pattern: /\baz login\b|AADSTS\d+/i, fix: "az login" },
  { pattern: /Permission denied \(publickey/i, fix: "ssh-add" },
  {
    pattern:
      /\b(not|no longer) (logged|signed) in\b|please (log|sign) ?in\b|(credentials|token) (have|has) expired/i,
    fix: "",
  },
];

/** What a run's stderr says to run to sign in again, or null for none. */
export function signInFix(lines: readonly string[]): string | null {
  const text = lines.join("\n");
  for (const { pattern, fix } of SIGN_IN) if (pattern.test(text)) return fix;
  return null;
}

/**
 * The stderr line that best says what went wrong: the last that reads as an
 * error ("ERROR: ...", "ssh: ...: Permission denied"), else the last.
 */
export function stderrReason(lines: readonly string[]): string {
  const kept = lines.map((l) => l.trim()).filter(Boolean);
  return kept.findLast((l) =>
    /^(error|fatal)\b|\berror:|denied|not found|refused|timed out/i.test(l)
  ) ?? kept.at(-1) ?? "";
}

/** A command that throws its stderr away: helm can say less of why. */
export function discardsStderr(command: string): boolean {
  return /(^|\s)2>\s*\/dev\/null|&>\s*\/dev\/null/.test(command);
}

export interface Sample {
  at: number;
  values: Values;
}

/** What the page is told of one remote, from its samples. */
export function remoteStatus(
  name: string,
  samples: Sample[],
  now: number,
  config: Pick<CpuWatchConfig, "hotPercent" | "hotMinutes">,
  error?: string,
  stderr: string[] = [],
): RemoteCpuStatus {
  const kept = samples.filter((s) => s.at > now - WINDOW_MS);
  const metrics: RemoteMetric[] = [];
  for (const spec of METRICS) {
    const series = kept.flatMap((s) =>
      s.values[spec.key] === undefined
        ? []
        : [{ at: s.at, value: s.values[spec.key]! }]
    );
    if (series.length === 0) continue;
    const levels = spec.key === "cpu"
      ? { warn: round(config.hotPercent * 0.75), crit: config.hotPercent }
      : { warn: spec.warn, crit: spec.crit };
    metrics.push({
      ...spec,
      ...levels,
      ...seriesStatus(series, now, levels.crit, config.hotMinutes),
    });
  }
  const last = kept.at(-1);
  const fresh = last !== undefined && now - last.at <= STALE_MS;
  return {
    name,
    metrics,
    lastAt: last?.at ?? null,
    hot: metrics.some((m) => m.hot),
    ...(error && !fresh ? { error } : {}),
    ...(error && !fresh && stderr.length ? { stderr } : {}),
    ...(error && !fresh && signInFix(stderr) !== null
      ? { signIn: signInFix(stderr)! }
      : {}),
  };
}

function seriesStatus(
  series: { at: number; value: number }[],
  now: number,
  crit: number,
  hotMinutes: number,
): Pick<RemoteMetric, "points" | "current" | "min" | "max" | "hot"> {
  const buckets = WINDOW_MS / BUCKET_MS;
  const sums = new Array<number>(buckets).fill(0);
  const counts = new Array<number>(buckets).fill(0);
  let min = Infinity;
  let max = -Infinity;
  for (const { at, value } of series) {
    const back = Math.floor((now - at) / BUCKET_MS);
    const index = buckets - 1 - Math.min(buckets - 1, Math.max(0, back));
    sums[index] += value;
    counts[index]++;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const last = series.at(-1)!;
  const fresh = now - last.at <= STALE_MS;
  // Hot: samples reach back the whole span, and none of them is under.
  const since = now - hotMinutes * 60_000;
  const recent = series.filter((s) => s.at >= since);
  const hot = fresh && series[0].at <= since + BUCKET_MS &&
    recent.length > 0 && recent.every((s) => s.value >= crit);
  return {
    points: sums.map((sum, i) => counts[i] ? round(sum / counts[i]) : null),
    current: fresh ? round(last.value) : null,
    min: round(min),
    max: round(max),
    hot,
  };
}

/** A running command, as the watch sees it. */
export interface Stream {
  /** Its stdout, a line at a time; ends when it exits. */
  lines: AsyncIterable<string>;
  /** Stops it and what it started. */
  kill(): void;
  /** How it ended: "exited 255". */
  status: Promise<string>;
  /** The last lines it wrote to stderr (`STDERR_LINES`), if it is read. */
  stderr?(): string[];
}

export type Spawn = (command: string) => Stream;

/**
 * `/bin/sh -c command`, stdout piped as lines; of stderr, only the last
 * `STDERR_LINES` lines are kept, to say why it ended.
 */
export function shellSpawn(command: string): Stream {
  const child = new Deno.Command("/bin/sh", {
    args: ["-c", command],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const lines = child.stdout
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(splitLines());
  const errors: string[] = [];
  const drained = (async () => {
    try {
      for await (
        const line of child.stderr
          .pipeThrough(new TextDecoderStream())
          .pipeThrough(splitLines())
      ) {
        if (!line.trim()) continue;
        errors.push(line.slice(0, STDERR_WIDTH));
        if (errors.length > STDERR_LINES) errors.shift();
      }
    } catch { /* it broke off */ }
  })();
  let exited = false;
  const status = child.status.then(async (s) => {
    exited = true;
    // What it wrote last may still be in the pipe; a grandchild holding
    // stderr open is not waited for.
    await Promise.race([drained, new Promise((r) => setTimeout(r, 300))]);
    return s.signal ? `stopped by ${s.signal}` : `exited ${s.code}`;
  });
  return {
    lines,
    stderr: () => [...errors],
    kill() {
      // Only while the shell lives: after, its pid may be another's.
      if (exited) return;
      // Everything under the shell, deepest last found first: an ssh that
      // gcloud started is the shell's grandchild, and a hung one would hold
      // the output open and never see a broken pipe.
      for (const pid of descendants(child.pid).reverse()) {
        try {
          Deno.kill(pid, "SIGTERM");
        } catch { /* gone already */ }
      }
      try {
        child.kill("SIGTERM");
      } catch { /* gone already */ }
    },
    status,
  };
}

/** Every process under `root`, by `ps`, nearest first. */
export function descendants(root: number): number[] {
  let text = "";
  try {
    text = new TextDecoder().decode(
      held("ps, to stop a remote watch", () =>
        new Deno.Command("ps", {
          args: ["-Ao", "pid=,ppid="],
          stdout: "piped",
          stderr: "null",
        }).outputSync()).stdout,
    );
  } catch {
    return [];
  }
  const children = new Map<number, number[]>();
  for (const line of text.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid || !ppid) continue;
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const found: number[] = [];
  const queue = [root];
  while (queue.length) {
    for (const pid of children.get(queue.shift()!) ?? []) {
      found.push(pid);
      queue.push(pid);
    }
  }
  return found;
}

function splitLines(): TransformStream<string, string> {
  let rest = "";
  return new TransformStream({
    transform(chunk, controller) {
      const parts = (rest + chunk).split("\n");
      rest = parts.pop() ?? "";
      for (const part of parts) controller.enqueue(part);
    },
    flush(controller) {
      if (rest) controller.enqueue(rest);
    },
  });
}

export interface CpuWatchOptions {
  config: CpuWatchConfig;
  changed(remotes: RemoteCpuStatus[]): void;
  spawn?: Spawn;
  now?: () => number;
  /** For tests: shorter waits. */
  backoffMs?: number;
  maxBackoffMs?: number;
  silentMs?: number;
  notifyMs?: number;
  minGapMs?: number;
}

function freshKey(status: RemoteCpuStatus[]): string {
  return status.map((s) =>
    s.metrics.map((m) => m.current === null ? 0 : 1).join("")
  ).join("/");
}

class Remote {
  samples: Sample[] = [];
  error = "starting";
  /** The last run's stderr, when it ended. */
  stderr: string[] = [];
  stream: Stream | null = null;
  startedAt = 0;
  /** The watchdog killed this run for saying nothing. */
  silenced = false;
  backoff: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  constructor(readonly spec: CpuRemote, backoff: number) {
    this.backoff = backoff;
  }
}

export class CpuWatch {
  #options: CpuWatchOptions;
  #remotes: Remote[];
  #spawn: Spawn;
  #now: () => number;
  #stopped = true;
  #watchdog: ReturnType<typeof setInterval> | undefined;
  #shownFresh = "";
  #toldAt = 0;
  #notifyTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: CpuWatchOptions) {
    this.#options = options;
    this.#spawn = options.spawn ?? shellSpawn;
    this.#now = options.now ?? Date.now;
    this.#remotes = options.config.remotes.map((spec) =>
      new Remote(spec, this.#backoffMs)
    );
  }

  get #backoffMs(): number {
    return this.#options.backoffMs ?? BACKOFF_MS;
  }

  status(): RemoteCpuStatus[] {
    const now = this.#now();
    return this.#remotes.map((remote) =>
      remoteStatus(
        remote.spec.name,
        remote.samples,
        now,
        this.#options.config,
        remote.error,
        remote.stderr,
      )
    );
  }

  start(): void {
    if (!this.#stopped || this.#remotes.length === 0) return;
    this.#stopped = false;
    for (const remote of this.#remotes) this.#run(remote);
    const silent = this.#options.silentMs ?? SILENT_MS;
    // A hung command is started again, and a chip whose last sample has
    // gone stale goes to no data.
    this.#watchdog = setInterval(() => {
      try {
        const now = this.#now();
        for (const remote of this.#remotes) {
          // Since the latest sample, or since this run began if later.
          const last = Math.max(
            remote.samples.at(-1)?.at ?? 0,
            remote.startedAt,
          );
          if (remote.stream && !remote.silenced && now - last > silent) {
            remote.silenced = true;
            remote.stream.kill();
          }
        }
        if (this.#fresh() !== this.#shownFresh) this.#changed(true);
      } catch (error) {
        console.error("helm: the remote watch failed", error);
      }
    }, Math.min(15_000, silent));
  }

  /** Which remotes have a current value, as a key. */
  #fresh(): string {
    return freshKey(this.status());
  }

  stop(): void {
    this.#stopped = true;
    clearInterval(this.#watchdog);
    clearTimeout(this.#notifyTimer);
    this.#notifyTimer = undefined;
    for (const remote of this.#remotes) {
      clearTimeout(remote.timer);
      remote.stream?.kill();
      remote.stream = null;
    }
  }

  /**
   * Tells the pages, at most once in `NOTIFY_MS` (a sample comes every few
   * seconds, the graph moves a point a minute), unless `now`.
   */
  #changed(now = false): void {
    if (this.#stopped) return;
    const wait = this.#toldAt + (this.#options.notifyMs ?? NOTIFY_MS) -
      Date.now();
    if (!now && wait > 0) {
      this.#notifyTimer ??= setTimeout(() => {
        this.#notifyTimer = undefined;
        this.#changed(true);
      }, wait);
      return;
    }
    clearTimeout(this.#notifyTimer);
    this.#notifyTimer = undefined;
    this.#toldAt = Date.now();
    const status = this.status();
    this.#shownFresh = freshKey(status);
    this.#options.changed(status);
  }

  #run(remote: Remote): void {
    if (this.#stopped) return;
    let stream: Stream;
    try {
      stream = this.#spawn(remote.spec.command);
    } catch (error) {
      remote.error = `could not start: ${(error as Error).message}`;
      this.#retry(remote);
      return;
    }
    remote.stream = stream;
    remote.startedAt = this.#now();
    remote.silenced = false;
    void (async () => {
      // Read until the output ends or the command exits, whichever is
      // first: a grandchild may hold the output open after it.
      const ended = stream.status.then(() => null, () => null);
      const lines = stream.lines[Symbol.asyncIterator]();
      try {
        while (true) {
          const next = await Promise.race([lines.next(), ended]);
          if (next === null || next.done) break;
          const values = parseLine(next.value);
          if (values === null) continue;
          const now = this.#now();
          const last = remote.samples.at(-1);
          if (last && now - last.at < (this.#options.minGapMs ?? MIN_GAP_MS)) {
            continue;
          }
          remote.samples.push({ at: now, values });
          while (
            remote.samples.length && remote.samples[0].at <= now - WINDOW_MS
          ) remote.samples.shift();
          remote.backoff = this.#backoffMs;
          remote.error = "";
          this.#changed(remote.samples.length === 1);
        }
      } catch { /* its output broke off: as an exit */ }
      void lines.return?.().catch(() => {});
      const how = await stream.status.catch(() => "failed");
      if (remote.stream !== stream) return;
      remote.stream = null;
      if (this.#stopped) return;
      remote.stderr = stream.stderr?.() ?? [];
      remote.error = this.#why(remote, how);
      this.#changed(true);
      this.#retry(remote);
    })();
  }

  /** "silent for 2 min", "exited 1: ERROR: ...". */
  #why(remote: Remote, how: string): string {
    if (remote.silenced) {
      const silent = this.#options.silentMs ?? SILENT_MS;
      return silent >= 60_000
        ? `silent for ${Math.round(silent / 60_000)} min`
        : `silent for ${Math.round(silent / 1000)} s`;
    }
    const line = stderrReason(remote.stderr);
    if (line) return `${how}: ${line}`;
    return discardsStderr(remote.spec.command)
      ? `${how} (its stderr goes to /dev/null, so helm cannot say why)`
      : how;
  }

  #retry(remote: Remote): void {
    if (this.#stopped) return;
    const wait = remote.backoff;
    remote.backoff = Math.min(
      wait * 2,
      this.#options.maxBackoffMs ?? MAX_BACKOFF_MS,
    );
    remote.timer = setTimeout(() => this.#run(remote), wait);
  }
}
