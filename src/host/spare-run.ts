/**
 * Spare-quota runs (docs/spare-quota.md, §5): one spender session on an
 * account whose quota would go unused at its reset, briefed with the budget,
 * the deadline and the ranked dreams. Its family stays on that account. helm,
 * not the agent, ends it: a wrap-up at the cutoff, and a stop at the reset or
 * when nothing is spendable any more. Work goes as far as a ready pull
 * request and never further: the user says when it lands.
 */

import type { DatabaseSync } from "node:sqlite";
import type { Dream } from "./dreams.ts";
import type { Spare, SpareWindow } from "./spare.ts";

export interface SpareRun {
  id: string;
  /** The spender session: the root of the run's family. */
  rootId: string;
  profile: string;
  provider: string;
  window: SpareWindow;
  /** Fraction of the window spendable when it started. */
  budget: number;
  /** Utilization of the window when it started, 0 to 1. */
  startUtilization: number | null;
  /** Milliseconds. */
  cutoff: number;
  resetsAt: number;
  startedAt: number;
  startedBy: string;
  /** When helm told the family to wrap up. */
  wrappedAt: number | null;
  endedAt: number | null;
  endReason: SpareEnd | null;
  endUtilization: number | null;
  /**
   * What the run did with each item it touched, as `update_dream` last
   * said: for sizing later runs from history. Left out on older runs.
   */
  items?: SpareItem[];
}

/** One item a run touched, and how far it got. */
export interface SpareItem {
  id: string;
  title: string;
  size: string;
  kind: string;
  status: string;
}

/** The run with an item's latest word recorded. */
export function withItem(run: SpareRun, item: SpareItem): SpareRun {
  return {
    ...run,
    items: [...(run.items ?? []).filter((each) => each.id !== item.id), item],
  };
}

/**
 * What past runs got done for what they used, for the spender to size its
 * picks by: one line a run, newest first, of those that ended with figures.
 */
export function pastRunsText(
  runs: readonly SpareRun[],
  providerOf: (run: SpareRun) => string,
  limit = 5,
): string {
  const lines = runs.filter((run) =>
    run.endedAt !== null && run.startUtilization !== null &&
    run.endUtilization !== null && (run.items?.length ?? 0) > 0
  ).slice(0, limit).map((run) => {
    const window = run.window === "five_hour" ? "5-hour window" : "week";
    const used = Math.max(
      0,
      Math.round((run.endUtilization! - run.startUtilization!) * 100),
    );
    const hours = ((run.endedAt! - run.startedAt) / 3_600_000).toFixed(1);
    const items = run.items!.map((item) =>
      `${item.title} (${item.kind} ${item.size}: ${item.status})`
    ).join("; ");
    return `- ${providerOf(run)}: used ${used}% of a ${window} in ${hours}h, ` +
      `of ${Math.round(run.budget * 100)}% spare. ${items}`;
  });
  return lines.join("\n");
}

export type SpareEnd =
  /** The window reset: what is left now belongs to the next one. */
  | "reset"
  /** The run spent its share, or the user came back and used the account. */
  | "spent"
  /** Nothing in the family is working any more. */
  | "finished"
  /** The user stopped it. */
  | "stopped";

/** How many children a run may have working, from what it may spend. */
export function childrenFor(budget: number): number {
  return Math.max(1, Math.min(6, Math.round(budget / 0.15)));
}

/** Kept in `spare_runs`, one JSON row each. */
export class SpareRuns {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS spare_runs (
      id TEXT PRIMARY KEY,
      root_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      run TEXT NOT NULL
    );
    -- The user's switch: helm starts runs by itself (one row).
    CREATE TABLE IF NOT EXISTS spare_auto (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      set_by TEXT NOT NULL,
      set_at INTEGER NOT NULL
    )`);
  }

  /** Whether the user turned on runs that start by themselves. */
  auto(): boolean {
    return this.db.prepare("SELECT 1 FROM spare_auto WHERE id = 1").get() !==
      undefined;
  }

  setAuto(on: boolean, by: string, at: number): void {
    if (on) {
      this.db.prepare(
        `INSERT INTO spare_auto (id, set_by, set_at) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET set_by = excluded.set_by,
           set_at = excluded.set_at`,
      ).run(by, at);
    } else {
      this.db.prepare("DELETE FROM spare_auto WHERE id = 1").run();
    }
  }

  put(run: SpareRun): void {
    this.db.prepare(
      `INSERT INTO spare_runs (id, root_id, started_at, run) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET run = excluded.run`,
    ).run(run.id, run.rootId, run.startedAt, JSON.stringify(run));
  }

  /** The newest runs first. */
  recent(limit = 20): SpareRun[] {
    return this.db.prepare(
      "SELECT run FROM spare_runs ORDER BY started_at DESC LIMIT ?",
    ).all(limit).flatMap((row) => {
      try {
        return [JSON.parse(String(row.run)) as SpareRun];
      } catch {
        return [];
      }
    });
  }

  /** The runs not yet ended. */
  active(): SpareRun[] {
    return this.recent(100).filter((run) => run.endedAt === null);
  }

  /** The active run whose family has this root, if any. */
  forRoot(rootId: string): SpareRun | undefined {
    return this.active().find((run) => run.rootId === rootId);
  }

  /** How many started since `since` (ms). */
  startedSince(since: number): number {
    return this.recent(100).filter((run) => run.startedAt >= since).length;
  }
}

/** At most this many runs start in a day, by hand or by themselves. */
export const MAX_RUNS_PER_DAY = 4;
/** After a run on an account ends, none starts there by itself for this. */
export const AUTO_COOLDOWN_MS = 60 * 60_000;

/**
 * Of the accounts with spare quota, the one a run should start on by
 * itself now, if any: none during quiet, past the day's cap, or without an
 * open dream; never one with a run going or ended within the cooldown.
 * `spares` come soonest reset first.
 */
export function autoPick(
  spares: readonly Spare[],
  runs: readonly SpareRun[],
  now: number,
  held: boolean,
  openDreams: number,
): Spare | null {
  if (held || openDreams === 0) return null;
  const today = runs.filter((run) => run.startedAt >= now - 24 * 3_600_000);
  if (today.length >= MAX_RUNS_PER_DAY) return null;
  return spares.find((spare) =>
    !runs.some((run) =>
      run.profile === spare.profile &&
      (run.endedAt === null || run.endedAt >= now - AUTO_COOLDOWN_MS)
    )
  ) ?? null;
}

/** What helm should do about one active run now. */
export type SpareStep =
  | { kind: "wrap" }
  | { kind: "end"; reason: SpareEnd }
  | null;

/**
 * The run's next step: end it at the reset, when nothing is spendable, or
 * when its family has stopped working; tell it to wrap up at the cutoff.
 * `spendable` is the window's now (null: not known, so not acted on).
 */
export function spareStep(
  run: SpareRun,
  now: number,
  spendable: number | null,
  familyWorking: boolean,
): SpareStep {
  if (run.endedAt !== null) return null;
  if (now >= run.resetsAt) return { kind: "end", reason: "reset" };
  if (spendable !== null && spendable <= 0) {
    return { kind: "end", reason: "spent" };
  }
  if (!familyWorking) return { kind: "end", reason: "finished" };
  if (now >= run.cutoff && run.wrappedAt === null) return { kind: "wrap" };
  return null;
}

/** A clock time, as the brief gives it. */
function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** The words helm puts into the family's turns at the cutoff. */
export function wrapUpText(run: SpareRun): string {
  return `helm: this spare-quota run's time is up; the account resets at ` +
    `${clock(run.resetsAt)}, and helm stops the run then. Wrap up now: ` +
    `commit what you have to its branch and push it, record where each ` +
    `item got to with update_dream (a note, and "open" for one not ` +
    `finished), start nothing new, and end with your report.`;
}

/** The spender's brief. */
export function spareBrief(
  spare: Spare,
  providerLabel: string,
  dreams: readonly Dream[],
  geminiPlansOnly: boolean,
  past = "",
): string {
  const percent = Math.round(spare.spendable * 100);
  const window = spare.window === "five_hour" ? "5-hour window" : "week";
  const children = childrenFor(spare.spendable);
  const items = dreams.map((dream, index) =>
    [
      `${index + 1}. [${dream.id}] ${dream.title}`,
      `   ${dream.kind}, size ${dream.size}, ${
        dream.risk === "safe" ? "safe" : "ask first"
      }, in ${dream.repo}`,
      ...(dream.body ? [`   ${dream.body.replace(/\s+/g, " ")}`] : []),
      ...(dream.note ? [`   Where it got to: ${dream.note}`] : []),
      ...(dream.pr ? [`   Left at: ${dream.pr}`] : []),
    ].join("\n")
  ).join("\n");
  return `# A spare-quota run

The user's ${providerLabel} account ${spare.profile} has about ${percent}% of
its ${window} that would go unused at its reset at ${
    clock(spare.resetsAt)
  }, even if the user came in now with their busiest stretch of work. Your
job is to turn that into the most valuable work you can, from the user's
ranked Dreams below. helm tells you to wrap up at ${
    clock(spare.cutoff)
  } and stops this run at the reset, or sooner if the account's spare runs
out (for example because the user came back and is using it).

## How to work

- You choose and brief; your children do the work. Start each item with
  spawn_session, with \`worktree\` set to a short new branch name, in the
  item's directory. Children stay on this account: helm sees to it.
- Have up to ${children} children working at once.
- Pick by rank first, then fit: the highest-ranked item that can be
  finished before ${clock(spare.cutoff)}. Fill the end with small think and
  review items.${
    geminiPlansOnly
      ? `
- This account's agents can only plan under a sandbox: prefer think and
  review items (designs, critiques, research), which need no writes.`
      : ""
  }
- An item marked "ask first" gets only its design: a doc or a pitch for the
  user, no code.
- A safe build item goes as far as a ready pull request and stops: commit,
  rebase on origin's main, run the checks, push, and open the PR with the
  usual body. Never merge it and never deploy: the user says when it lands.
  helm refuses \`gh pr merge\` in this run.
- Mark each item with update_dream: "running" when its child starts,
  "ready" with the PR's link when one is ready, and "open" with a note on
  where it got to when one is not finished.
- Follow-ups you find go to propose_dream.
- When everything is done, or helm says to wrap up, end with a report
  marked "report": the PRs ready for the user's "land it", what else got
  done, and what is left.

${
    past
      ? `## What past runs used

Size your picks by these: what each run got through, and how much of its
account it took.

${past}

`
      : ""
  }## The Dreams, ranked

${items}
`;
}
