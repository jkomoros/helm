/**
 * A remote machine's CPU chip (`host/cpu-watch.ts`): "cloud ▁▂▅ 34%", a
 * sparkline of the last half hour, always shown, so a glance says when
 * something there looks off.
 */

import type { RemoteCpuStatus } from "../host/types.ts";

export interface RemoteCpuChip {
  name: string;
  /** "34%", or "no data". */
  value: string;
  /** The sparkline's SVG path, in a `width` by `height` box; "" for none. */
  path: string;
  width: number;
  height: number;
  /** "hot", "off" (no data) or "". */
  tone: "hot" | "off" | "";
  title: string;
  /** What a new session to look into it starts with. */
  prompt: string;
}

export const SPARK_WIDTH = 30;
export const SPARK_HEIGHT = 12;

/** A line through the points, 0 at the bottom and 100 at the top; a gap breaks it. */
export function sparkPath(
  points: (number | null)[],
  width = SPARK_WIDTH,
  height = SPARK_HEIGHT,
): string {
  if (points.length === 0) return "";
  const step = points.length > 1 ? width / (points.length - 1) : 0;
  let path = "";
  let pen = false;
  points.forEach((point, i) => {
    if (point === null) {
      pen = false;
      return;
    }
    const x = round(i * step);
    const y = round(
      height - (Math.min(100, Math.max(0, point)) / 100) *
          (height - 1) -
        0.5,
    );
    path += `${pen ? "L" : "M"}${x} ${y}`;
    pen = true;
  });
  return path;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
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

export function remoteCpuChip(
  status: RemoteCpuStatus,
  now: number,
): RemoteCpuChip {
  const off = status.current === null;
  const lines = [
    `${status.name}: CPU busy, the whole machine`,
    off
      ? `No data${status.error ? ` (${status.error})` : ""}`
      : `Now: ${status.current}%`,
    status.min !== null && status.max !== null
      ? `Last 30 min: ${status.min}% to ${status.max}%`
      : "",
    status.lastAt !== null
      ? `Last sample: ${ago(status.lastAt, now)}`
      : "No sample yet",
    status.hot ? "High for a while now." : "",
    "Click to start a session to look into it.",
  ];
  return {
    name: status.name,
    value: off ? "no data" : `${status.current}%`,
    path: sparkPath(status.points),
    width: SPARK_WIDTH,
    height: SPARK_HEIGHT,
    tone: off ? "off" : status.hot ? "hot" : "",
    title: lines.filter(Boolean).join("\n"),
    prompt: `Look into high CPU on ${status.name}.`,
  };
}
