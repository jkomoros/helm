/**
 * How a pull request's CI checks read, in a few words: progress while they
 * run ("checks 3/30"), which failed once any have ("2 failing: lint, e2e"),
 * and the count once all passed. Shared by the details rail's badges and the
 * overview's lifecycle strip, so both say the same.
 */

import type { PullSummary } from "./types.ts";

type Checks = Pick<
  PullSummary,
  "checks" | "passed" | "failed" | "pending" | "failing"
>;

/** At most this many failed checks are named; the rest are counted. */
const NAMED = 3;

/** "3/30": the checks that have finished, of all of them. */
export function checksProgress(pull: Checks): string {
  const total = pull.passed + pull.failed + pull.pending;
  return `${pull.passed + pull.failed}/${total}`;
}

/** The failed checks by name, as far as known: "lint, e2e +2". */
export function failingNames(pull: Checks): string {
  const names = pull.failing ?? [];
  if (names.length === 0) return "";
  const shown = names.slice(0, NAMED).join(", ");
  const more = pull.failed - Math.min(names.length, NAMED);
  return more > 0 ? `${shown} +${more}` : shown;
}

/** One line for a pull request's checks; empty when it has none. */
export function checksText(pull: Checks): string {
  switch (pull.checks) {
    case "none":
      return "";
    case "passing":
      return `${pull.passed} passed`;
    case "pending":
      return `checks ${checksProgress(pull)}`;
    case "failing": {
      const names = failingNames(pull);
      const failed = `${pull.failed} failing${names ? `: ${names}` : ""}`;
      return pull.pending > 0 ? `${failed} · ${checksProgress(pull)}` : failed;
    }
  }
}
