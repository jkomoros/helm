/**
 * The words of the idle sweep's item in Needs you (docs/idle-sweep.md),
 * pure so the tests read them without a page.
 */

import type { IdleSweepRow, IdleSweepStatus } from "../host/types.ts";

/** The asks still waiting on the user. */
export function sweepAsks(status: IdleSweepStatus): IdleSweepRow[] {
  return status.rows.filter((row) =>
    row.action === "ask" && row.state === "open"
  );
}

/** Whether the item counts as waiting on the user: only its open asks do. */
export function sweepWaiting(status: IdleSweepStatus): boolean {
  return sweepAsks(status).length > 0;
}

/**
 * "Tidied 4 idle sessions · 2 need you", "3 idle sessions need you", or
 * null when there is no item.
 */
export function sweepHeadline(status: IdleSweepStatus): string | null {
  if (status.rows.length === 0) return null;
  const tidied = status.rows.filter((row) => row.action !== "ask").length;
  const asks = sweepAsks(status).length;
  const plural = (n: number, word: string) =>
    `${n} ${word}${n === 1 ? "" : "s"}`;
  const need = (n: number) => `${n} need${n === 1 ? "s" : ""} you`;
  if (tidied === 0) {
    return asks > 0
      ? `${plural(asks, "idle session")} need${asks === 1 ? "s" : ""} you`
      : `Idle sessions: ${plural(status.rows.length, "answer")} given`;
  }
  return `Tidied ${plural(tidied, "idle session")}${
    asks > 0 ? ` · ${need(asks)}` : ""
  }`;
}

/** A row's label, by what helm did and what came of it. */
export function rowLabel(row: IdleSweepRow): string {
  if (row.state === "undone") return "Brought back";
  if (row.state === "kept") return "Kept";
  if (row.state === "archived") return "Archived by you";
  return row.action === "archived"
    ? "Archived"
    : row.action === "nudged"
    ? "Nudged"
    : "Needs you";
}

/** What the menu's "Tidy idle sessions" says when a sweep ends. */
export function sweepResult(status: IdleSweepStatus): string {
  const head = sweepHeadline(status);
  const more = status.deferred > 0
    ? ` ${status.deferred} more wait for the next sweep.`
    : "";
  if (status.note) return `${status.note}${more}`;
  return head ? `${head}.${more}` : `No idle sessions to tidy.${more}`;
}
