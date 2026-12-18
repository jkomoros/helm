/**
 * A remote machine's chip (`host/cpu-watch.ts`): "cloud cpu ▁▂▅ 34% mem ▁
 * 1% io ▃ 9ms", a sparkline of the last half hour for each metric its
 * command reports, always shown, so a glance says when something there looks
 * off. Each stretch of a line is coloured by how bad it was: green, amber,
 * red.
 */

import type {
  RemoteCpuStatus,
  RemoteLevel,
  RemoteMetric,
} from "../host/types.ts";

/** A run of the line at one level. */
export interface SparkRun {
  level: RemoteLevel;
  /** The line. */
  line: string;
  /** The area under it, closed to the bottom. */
  area: string;
}

export interface ChipMetric {
  key: string;
  label: string;
  /** "34%", "8.5ms", or "–" for none fresh. */
  value: string;
  /** The current value's level; "off" for none. */
  level: RemoteLevel | "off";
  runs: SparkRun[];
}

export interface RemoteCpuChip {
  name: string;
  metrics: ChipMetric[];
  /** Each sparkline's box. */
  width: number;
  height: number;
  /**
   * "hot"; for no data, "signin" (stderr says a sign-in lapsed), "error"
   * (the command failed) or "off"; else "".
   */
  tone: "hot" | "off" | "signin" | "error" | "";
  /**
   * Shown in place of the sparklines when there is no data and a reason:
   * "needs sign-in", "error"; or "no data" when nothing was ever reported.
   * Null: the sparklines.
   */
  word: string | null;
  title: string;
  /** What a new session to look into it starts with. */
  prompt: string;
}

export const SPARK_WIDTH = 30;
export const SPARK_HEIGHT = 14;
/** Each sparkline's width when a chip has more than one. */
export const SPARK_NARROW = 22;

/** A value's level against a metric's thresholds. */
export function level(
  value: number,
  metric: Pick<RemoteMetric, "warn" | "crit">,
): RemoteLevel {
  return value >= metric.crit ? "crit" : value >= metric.warn ? "warn" : "ok";
}

const RANK: Record<RemoteLevel, number> = { ok: 0, warn: 1, crit: 2 };

/**
 * The line through the points, 0 at the bottom and `top` at the top, cut
 * into runs by level: a stretch between two points takes the worse of their
 * two. A gap breaks the line; a point alone is a dot.
 */
export function sparkRuns(
  points: (number | null)[],
  metric: Pick<RemoteMetric, "warn" | "crit" | "top">,
  width = SPARK_WIDTH,
  height = SPARK_HEIGHT,
): SparkRun[] {
  if (points.length === 0) return [];
  const step = points.length > 1 ? width / (points.length - 1) : 0;
  const x = (i: number) => round(i * step);
  // 0 sits a little above the bottom, so a quiet line still shows.
  const y = (v: number) =>
    round(
      height - 1 -
        (Math.min(metric.top, Math.max(0, v)) / metric.top) * (height - 2),
    );
  const runs: SparkRun[] = [];
  let current: { level: RemoteLevel; xs: number[]; ys: number[] } | null = null;
  const close = () => {
    if (!current) return;
    const { xs, ys } = current;
    const line = xs.length === 1
      ? `M${xs[0]} ${ys[0]}h0`
      : xs.map((v, i) => `${i ? "L" : "M"}${v} ${ys[i]}`).join("");
    const area = xs.length === 1
      ? ""
      : `${line}L${xs.at(-1)} ${height}L${xs[0]} ${height}Z`;
    runs.push({ level: current.level, line, area });
    current = null;
  };
  points.forEach((point, i) => {
    if (point === null) {
      close();
      return;
    }
    const next = points[i + 1];
    const previous = points[i - 1];
    if (next === null || next === undefined) {
      // The end of a stretch: a point alone is a dot at its own level.
      if (previous === null || previous === undefined) {
        close();
        current = { level: level(point, metric), xs: [x(i)], ys: [y(point)] };
        close();
      }
      return;
    }
    const worse = RANK[level(point, metric)] >= RANK[level(next, metric)]
      ? level(point, metric)
      : level(next, metric);
    if (!current || current.level !== worse) {
      close();
      current = { level: worse, xs: [x(i)], ys: [y(point)] };
    }
    current.xs.push(x(i + 1));
    current.ys.push(y(next));
    if (points[i + 2] === null || points[i + 2] === undefined) close();
  });
  close();
  return runs;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

/** "34%", "1.2%", "8.5ms", "120ms". */
export function formatValue(value: number, unit: "%" | "ms"): string {
  const shown = value < 10 && value !== Math.round(value)
    ? value.toFixed(1)
    : String(Math.round(value));
  return `${shown}${unit}`;
}

/** "just now", "40 s ago", "12 min ago". */
export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 120) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

const ABOUT: Record<string, string> = {
  cpu: "of the whole machine",
  mem: "of the time tasks stalled waiting on memory (PSI)",
  io: "a disk request took, on average",
};

const NOUN: Record<string, string> = {
  cpu: "CPU",
  mem: "memory pressure",
  io: "disk latency",
};

export function remoteCpuChip(
  status: RemoteCpuStatus,
  now: number,
): RemoteCpuChip {
  const off = status.metrics.every((m) => m.current === null);
  const width = status.metrics.length > 1 ? SPARK_NARROW : SPARK_WIDTH;
  const metrics = status.metrics.map((m): ChipMetric => ({
    key: m.key,
    label: m.label,
    value: m.current === null ? "–" : formatValue(m.current, m.unit),
    level: m.current === null ? "off" : level(m.current, m),
    runs: sparkRuns(m.points, m, width),
  }));
  const signIn = off && status.signIn !== undefined;
  const failed = off && !signIn && /^(exited|stopped|could not)/.test(
    status.error ?? "",
  );
  const word = signIn
    ? "needs sign-in"
    : failed
    ? "error"
    : status.metrics.length === 0
    ? "no data"
    : null;
  const lines = [
    status.name,
    signIn
      ? `Needs sign-in${
        status.signIn ? `: run \`${status.signIn}\` in a terminal` : ""
      }, then the chip comes back by itself.`
      : "",
    off ? `No data${status.error ? ` (${status.error})` : ""}` : "",
    off && status.stderr?.length
      ? `Its stderr ended:\n${
        status.stderr.slice(-4).map((l) => `  ${l}`).join("\n")
      }`
      : "",
    ...status.metrics.map((m) =>
      [
        `${m.name}: ${
          m.current === null ? "no data" : formatValue(m.current, m.unit)
        } ${ABOUT[m.key] ?? ""}`.trimEnd(),
        m.min !== null && m.max !== null
          ? `  last 30 min: ${formatValue(m.min, m.unit)} to ${
            formatValue(m.max, m.unit)
          }`
          : "",
        `  amber from ${formatValue(m.warn, m.unit)}, red from ${
          formatValue(m.crit, m.unit)
        }${m.hot ? "; red for a while now" : ""}`,
      ].filter(Boolean).join("\n")
    ),
    status.lastAt !== null
      ? `Last sample: ${ago(status.lastAt, now)}`
      : "No sample yet",
    "Click to start a session to look into it.",
  ];
  // The prompt names the worst metric, and gives every reading.
  let worst: RemoteMetric | undefined;
  for (const m of status.metrics) {
    if (m.current === null) continue;
    if (
      !worst || RANK[level(m.current, m)] > RANK[level(worst.current!, worst)]
    ) {
      worst = m;
    }
  }
  const readings = status.metrics
    .filter((m) => m.current !== null)
    .map((m) => `${NOUN[m.key] ?? m.key} ${formatValue(m.current!, m.unit)}`);
  const noun = worst && level(worst.current!, worst) !== "ok"
    ? `high ${NOUN[worst.key] ?? worst.key}`
    : "the load";
  const prompt = signIn || failed
    ? `The remote watch for ${status.name} gets no data: ${
      status.error ?? "no reason given"
    }. Find out why and how to fix it.`
    : `Look into ${noun} on ${status.name}${
      readings.length ? ` (now: ${readings.join(", ")})` : ""
    }.`;
  return {
    name: status.name,
    metrics,
    width,
    height: SPARK_HEIGHT,
    tone: signIn
      ? "signin"
      : failed
      ? "error"
      : off
      ? "off"
      : status.hot
      ? "hot"
      : "",
    word,
    title: lines.filter(Boolean).join("\n"),
    prompt,
  };
}
