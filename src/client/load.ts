/**
 * The words the page shows of what sessions use of the CPU (`host/load.ts`):
 * a chip on a heavy session's row, and the machine's line over Usage.
 */

import type { LoadStatus, SessionLoad } from "../host/types.ts";

/** Above this, helm's own share is worth a line even with nothing heavy. */
export const HELM_HOT = 50;

export function percent(cpu: number): string {
  return `${Math.round(cpu)}%`;
}

export function memory(kib: number): string {
  const mib = kib / 1024;
  return mib >= 1024
    ? `${(mib / 1024).toFixed(1)} GB`
    : `${Math.round(mib)} MB`;
}

export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min`;
}

/** "pytest · 290%", for a heavy session's row and header. */
export function chipText(load: SessionLoad): string {
  return `${load.label ?? "agent"} · ${percent(load.cpu)}`;
}

/** The chip's tooltip: the command, CPU, memory, how long. */
export function chipTitle(load: SessionLoad): string {
  return [
    load.command ? `Running: ${load.command}` : "Its agent process",
    `CPU: ${percent(load.cpu)} of one core, with everything it started`,
    `Memory: ${memory(load.rss)}`,
    load.seconds !== undefined ? `For: ${duration(load.seconds)}` : "",
  ].filter(Boolean).join("\n");
}

/** The heavy session's load, if it is heavy. */
export function heavyLoad(
  status: LoadStatus | null,
  sessionId: string,
): SessionLoad | null {
  const load = status?.sessions.find((s) => s.sessionId === sessionId);
  return load?.heavy ? load : null;
}

/**
 * "CPU: helm 60% · agents 340%", or null when nothing is heavy and helm is
 * calm: the line stays away then.
 */
export function machineLine(status: LoadStatus | null): string | null {
  if (!status) return null;
  const agents = status.sessions.reduce((sum, s) => sum + s.cpu, 0);
  const heavy = status.sessions.some((s) => s.heavy);
  if (!heavy && status.helm.cpu < HELM_HOT) return null;
  return `CPU: helm ${percent(status.helm.cpu)} · agents ${percent(agents)}`;
}

/** The sessions worth listing under the line: using a noticeable share. */
export function listed(status: LoadStatus): SessionLoad[] {
  return status.sessions.filter((s) => s.cpu >= 5 || s.heavy);
}
