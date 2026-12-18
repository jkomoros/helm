/**
 * The CPU of machines elsewhere, for the page's sparkline chips: what the
 * Activity Monitor dock icon gave when the work ran on this Mac, a glance
 * that says something is off before anything fails.
 *
 * Each remote is a shell command, from config only (`cpuWatch.remotes`),
 * that keeps running and prints one CPU-busy percent (0 to 100) a line,
 * every few seconds: an ssh running `vmstat 5` through a little awk, say.
 * One long-lived connection, not one per sample. helm keeps it running:
 * when it exits, or prints nothing for `SILENT_MS`, it is started again
 * after a backoff that doubles from `BACKOFF_MS` to `MAX_BACKOFF_MS`, and
 * comes back to the start once a sample arrives. Half an hour of samples
 * is kept in memory, nothing on disk: after a restart of helm the graph
 * starts empty.
 */

import type { RemoteCpuStatus } from "./types.ts";
export type { RemoteCpuStatus };

export interface CpuRemote {
  /** Shown on the chip: "cloud". */
  name: string;
  /** Run with `/bin/sh -c`. */
  command: string;
}

export interface CpuWatchConfig {
  remotes: CpuRemote[];
  /** Busy at or over this percent ... */
  hotPercent: number;
  /** ... for this many minutes tints the chip. */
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

/** A line's percent, or null for a line that is not one. */
export function parseCpuLine(line: string): number | null {
  const text = line.trim().replace(/%$/, "");
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  return Math.min(100, Math.max(0, value));
}

export interface Sample {
  at: number;
  cpu: number;
}

/** What the page is told of one remote, from its samples. */
export function remoteStatus(
  name: string,
  samples: Sample[],
  now: number,
  config: Pick<CpuWatchConfig, "hotPercent" | "hotMinutes">,
  error?: string,
): RemoteCpuStatus {
  const kept = samples.filter((s) => s.at > now - WINDOW_MS);
  const buckets = WINDOW_MS / BUCKET_MS;
  const sums = new Array<number>(buckets).fill(0);
  const counts = new Array<number>(buckets).fill(0);
  for (const sample of kept) {
    const back = Math.floor((now - sample.at) / BUCKET_MS);
    const index = buckets - 1 - Math.min(buckets - 1, Math.max(0, back));
    sums[index] += sample.cpu;
    counts[index]++;
  }
  const points = sums.map((sum, i) =>
    counts[i] ? Math.round(sum / counts[i]) : null
  );
  const last = kept.at(-1);
  const fresh = last !== undefined && now - last.at <= STALE_MS;
  const values = kept.map((s) => s.cpu);
  // Hot: samples reach back the whole span, and none of them is under.
  const since = now - config.hotMinutes * 60_000;
  const recent = kept.filter((s) => s.at >= since);
  const hot = fresh && kept.length > 0 && kept[0].at <= since + BUCKET_MS &&
    recent.length > 0 && recent.every((s) => s.cpu >= config.hotPercent);
  return {
    name,
    points,
    current: fresh ? Math.round(last.cpu) : null,
    min: values.length ? Math.round(Math.min(...values)) : null,
    max: values.length ? Math.round(Math.max(...values)) : null,
    lastAt: last?.at ?? null,
    hot,
    ...(error && !fresh ? { error } : {}),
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
}

export type Spawn = (command: string) => Stream;

/** `/bin/sh -c command`, stdout piped, stderr dropped. */
export function shellSpawn(command: string): Stream {
  const child = new Deno.Command("/bin/sh", {
    args: ["-c", command],
    stdin: "null",
    stdout: "piped",
    stderr: "null",
  }).spawn();
  const lines = child.stdout
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(splitLines());
  return {
    lines,
    kill() {
      // The shell's children first (an ssh, an awk), so none is left
      // behind: what they start in turn ends when its output has no reader.
      try {
        new Deno.Command("pkill", {
          args: ["-TERM", "-P", String(child.pid)],
          stdout: "null",
          stderr: "null",
        }).outputSync();
      } catch { /* nothing to kill */ }
      try {
        child.kill("SIGTERM");
      } catch { /* gone already */ }
    },
    status: child.status.then((s) =>
      s.signal ? `stopped by ${s.signal}` : `exited ${s.code}`
    ),
  };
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
}

class Remote {
  samples: Sample[] = [];
  error = "starting";
  stream: Stream | null = null;
  startedAt = 0;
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
      const now = this.#now();
      for (const remote of this.#remotes) {
        const last = remote.samples.at(-1)?.at ?? remote.startedAt;
        if (remote.stream && now - last > silent) {
          remote.error = "silent";
          remote.stream.kill();
        }
      }
      const fresh = this.#fresh();
      if (fresh !== this.#shownFresh) this.#changed();
    }, Math.min(15_000, silent));
  }

  /** Which remotes have a current value, as a key. */
  #fresh(): string {
    return this.status().map((s) => s.current === null ? 0 : 1).join("");
  }

  stop(): void {
    this.#stopped = true;
    clearInterval(this.#watchdog);
    for (const remote of this.#remotes) {
      clearTimeout(remote.timer);
      remote.stream?.kill();
      remote.stream = null;
    }
  }

  #changed(): void {
    const status = this.status();
    this.#shownFresh = status.map((s) => s.current === null ? 0 : 1).join("");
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
    void (async () => {
      try {
        for await (const line of stream.lines) {
          const cpu = parseCpuLine(line);
          if (cpu === null) continue;
          const now = this.#now();
          remote.samples.push({ at: now, cpu });
          while (
            remote.samples.length && remote.samples[0].at <= now - WINDOW_MS
          ) remote.samples.shift();
          remote.backoff = this.#backoffMs;
          remote.error = "";
          this.#changed();
        }
      } catch { /* its output broke off: as an exit */ }
      const how = await stream.status.catch(() => "failed");
      if (remote.stream !== stream) return;
      remote.stream = null;
      if (this.#stopped) return;
      if (remote.error !== "silent") remote.error = how;
      this.#changed();
      this.#retry(remote);
    })();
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
