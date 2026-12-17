/**
 * The lifecycle watch: helm's one deliberate exception to "nothing polls".
 *
 * A change in flight (an open pull request, or one landed and not yet at its
 * last configured stage) is looked at again on a gentle schedule, so the user
 * is told when it ships, or when its CI breaks, even while no page looks:
 *
 * - every 3 minutes while its CI runs, backing off to 6;
 * - every 10 minutes while its pull request waits with CI settled, to 30;
 * - every 15 minutes once landed and waiting on deployed or active, to 30;
 * - a session's turn ending looks at its change again soon (`poke`), and
 *   looks once at a change not yet watched whose log links a pull request;
 * - it stops when the last stage is done, the pull request is closed, the
 *   session is archived, or nothing has changed for 24 hours.
 *
 * At most `max` changes are watched at once (`lifecycleWatch.max`, 20); one
 * past that is not watched, and is still looked up whenever a page asks.
 * Nothing with no pull request and no landing is watched. A look reuses the
 * pull request and check caches, and is the only `gh` call helm makes that no
 * page asked for.
 *
 * What this module decides is pure, on a clock it is handed: what a look
 * changed (`changesBetween`), what phase a change is in, and when the next
 * look is due. The host does the looking and the telling. What was last seen
 * of each watched change is kept in the store, so a restart announces only
 * what really changed, never what it merely sees again.
 */

import type { LifecycleStage, StageState } from "./types.ts";

/** The kind of the event a watched change's transition writes. */
export const LIFECYCLE_CHANGED_KIND = "helm.lifecycle.changed";

/** The `native` of a `helm.lifecycle.changed` event. */
export interface LifecycleChangedEvent {
  /** "CI", "landed", "deployed", "active", or a label of the user's. */
  stage: string;
  from: StageState | null;
  to: StageState;
  detail: string | null;
  /** The landed commit, once known. */
  commit: string | null;
  /** The pull request's number, when there is one. */
  pull?: number;
  /**
   * A stage after landing that had failed no longer does: a record, and
   * no notice. It takes the failure's notice down.
   */
  cleared?: true;
}

export interface WatchConfig {
  /** How many changes are watched at once, at most. */
  max: number;
  /**
   * Whether an idle agent is told, on helm's channel and without a turn of
   * its own, that its pull request's CI failed.
   */
  tellAgent: boolean;
}

export const DEFAULT_WATCH_CONFIG: WatchConfig = { max: 20, tellAgent: true };

const MINUTE = 60_000;
/** Base and longest interval, by phase. */
export const INTERVALS: Record<Phase, [number, number]> = {
  ci: [3 * MINUTE, 6 * MINUTE],
  review: [10 * MINUTE, 30 * MINUTE],
  after: [15 * MINUTE, 30 * MINUTE],
};
/** A watched change that has not moved for this long is let go. */
export const QUIET_STOP_MS = 24 * 60 * MINUTE;
/** How soon a look comes after helm starts, or after a turn ends. */
export const SOON_MS = 5_000;

/**
 * Where a change in flight stands. `ci`: its pull request's checks run.
 * `review`: its pull request is open, CI settled. `after`: landed, a later
 * stage not yet done.
 */
export type Phase = "ci" | "review" | "after";

/** What a look saw of a change, as much as decides a transition. */
export interface Seen {
  ci: StageState | null;
  /** Each stage from landing on, by name, with its state. */
  stages: Record<string, StageState>;
  commit: string | null;
  pull: number | null;
}

export interface WatchEntry {
  sessionId: string;
  cwd: string;
  /**
   * The repository's primary checkout: once landed, its later stages are
   * still looked up after the session's worktree is gone.
   */
  repo: string | null;
  seen: Seen;
  /** When it was enrolled, or last changed. */
  changedAt: number;
  /**
   * When the look it last took in began: an answer begun before that is
   * older news, and is not taken.
   */
  lookedAt?: number;
  /** Looks in a row that found nothing new, for the back-off. */
  unchanged: number;
  nextAt: number;
}

/** Where a watch's entries are kept across restarts. */
export interface WatchStore {
  load(): WatchEntry[];
  save(entry: WatchEntry): void;
  drop(sessionId: string): void;
}

/** A transition worth an event, and the line it puts before the user. */
export interface LifecycleChange extends LifecycleChangedEvent {
  text: string;
  failed: boolean;
}

function pullNumber(stages: LifecycleStage[]): number | null {
  const pr = stages.find((stage) => stage.name === "PR");
  const match = pr?.detail ? /^#(\d+)/.exec(pr.detail) : null;
  return match ? Number(match[1]) : null;
}

export function seenOf(stages: LifecycleStage[], commit: string | null): Seen {
  const landedAt = stages.findIndex((stage) => stage.name === "landed");
  return {
    ci: stages.find((stage) => stage.name === "CI")?.state ?? null,
    stages: Object.fromEntries(
      (landedAt < 0 ? [] : stages.slice(landedAt)).map((stage) => [
        stage.name,
        stage.state,
      ]),
    ),
    commit,
    pull: pullNumber(stages),
  };
}

/** The phase of a change in flight; null when it is not, or is done. */
export function phaseOf(stages: LifecycleStage[]): Phase | null {
  const pr = stages.find((stage) => stage.name === "PR");
  const landed = stages.find((stage) => stage.name === "landed");
  if (pr?.state === "failed") return null;
  if (landed?.state === "done") {
    return stages.every((stage) => stage.state === "done") ? null : "after";
  }
  // Uncommitted work with no pull request is no change in flight.
  if (!pr || pr.state !== "pending") return null;
  return stages.find((stage) => stage.name === "CI")?.state === "pending"
    ? "ci"
    : "review";
}

/** When the next look is due, after `unchanged` looks that found nothing. */
export function intervalOf(phase: Phase, unchanged: number): number {
  const [base, most] = INTERVALS[phase];
  return Math.min(base * 2 ** Math.min(unchanged, 8), most);
}

function oneLine(text: string | null, most = 100): string | null {
  const line = text?.split("\n")[0].trim();
  return line ? line.slice(0, most) : null;
}

/**
 * What changed between two looks at one change: CI settling to failing or
 * passing, and the furthest stage done moving forward. At most one of each.
 */
export function changesBetween(
  before: Seen,
  stages: LifecycleStage[],
  commit: string | null,
): LifecycleChange[] {
  const after = seenOf(stages, commit);
  // Another pull request is another CI: its first answer is news.
  const beforeCi = after.pull !== before.pull ? null : before.ci;
  const changes: LifecycleChange[] = [];
  const on = after.pull !== null ? ` on #${after.pull}` : "";
  const base = {
    commit: after.commit,
    ...(after.pull !== null ? { pull: after.pull } : {}),
  };
  if (
    after.ci !== beforeCi && (after.ci === "failed" || after.ci === "done")
  ) {
    const stage = stages.find((each) => each.name === "CI")!;
    const failed = after.ci === "failed";
    // checksText's "2 failing: lint, e2e · 3/5" is cut to the names.
    const names = failed
      ? oneLine(stage.detail)?.replace(/^\d+ failing:?\s*/, "")
        .replace(/\s*·.*$/, "") || null
      : null;
    changes.push({
      ...base,
      stage: "CI",
      from: beforeCi,
      to: after.ci,
      detail: oneLine(stage.detail),
      text: failed
        ? `CI failing${on}${names ? `: ${names}` : ""}`
        : `CI passing${on}`,
      failed,
    });
  }
  const names = Object.keys(after.stages);
  const furthest = (seen: Record<string, StageState>) =>
    names.findLastIndex((name) => seen[name] === "done");
  const was = furthest(before.stages);
  const now = furthest(after.stages);
  if (now > was) {
    const name = names[now];
    const stage = stages.find((each) => each.name === name)!;
    const detail = oneLine(stage.detail);
    changes.push({
      ...base,
      stage: name,
      from: before.stages[name] ?? null,
      to: "done",
      detail,
      text: name === "landed"
        ? `Change landed${after.pull !== null ? `: #${after.pull}` : ""}`
        : `Change ${name}${detail ? `: ${detail}` : ""}`,
      failed: false,
    });
  }
  // A stage after landing (deployed, active, a label of the user's) that
  // fails is told once, and last, so its notice is the one that stands. One
  // that stops failing without a stage getting further takes it down: what
  // reads as needing the user must still hold.
  const later = names.filter((name) => name !== "landed");
  const broke = later.find((name) =>
    after.stages[name] === "failed" && before.stages[name] !== "failed"
  );
  const wasFailing = later.some((name) => before.stages[name] === "failed");
  const failing = later.some((name) => after.stages[name] === "failed");
  if (broke) {
    const stage = stages.find((each) => each.name === broke)!;
    const detail = oneLine(stage.detail);
    changes.push({
      ...base,
      stage: broke,
      from: before.stages[broke] ?? null,
      to: "failed",
      detail,
      text: `${broke} failed${detail ? `: ${detail}` : ""}`,
      failed: true,
    });
  } else if (wasFailing && !failing && now <= was) {
    const name = later.find((each) => before.stages[each] === "failed")!;
    changes.push({
      ...base,
      stage: name,
      from: "failed",
      to: after.stages[name] ?? "pending",
      detail: null,
      text: `${name} no longer failing`,
      failed: false,
      cleared: true,
    });
  }
  return changes;
}

/**
 * Which changes are watched and when each is next looked at. The host
 * hands it every look's stages (`observe`), from a page's asking or from a
 * look the watch made due, and acts on what it returns.
 */
export class LifecycleWatch {
  #entries = new Map<string, WatchEntry>();
  #store: WatchStore;
  #config: () => WatchConfig;

  constructor(store: WatchStore, config: () => WatchConfig, now: number) {
    this.#store = store;
    this.#config = config;
    // Turned off: nothing is kept for later.
    if (config().max === 0) {
      for (const entry of store.load()) store.drop(entry.sessionId);
      return;
    }
    // After a restart, each is looked at soon, a few seconds apart: what
    // changed meanwhile is told once, against what was last seen.
    store.load().forEach((entry, index) => {
      this.#entries.set(entry.sessionId, {
        ...entry,
        nextAt: Math.min(entry.nextAt, now + SOON_MS * (index + 1)),
      });
    });
  }

  get size(): number {
    return this.#entries.size;
  }

  /** No more can be enrolled. */
  get full(): boolean {
    return this.#entries.size >= this.#config().max;
  }

  watching(sessionId: string): boolean {
    return this.#entries.has(sessionId);
  }

  entry(sessionId: string): WatchEntry | undefined {
    return this.#entries.get(sessionId);
  }

  /** The sessions whose look is due, soonest first. */
  due(now: number): string[] {
    return [...this.#entries.values()]
      .filter((entry) => entry.nextAt <= now)
      .sort((a, b) => a.nextAt - b.nextAt)
      .map((entry) => entry.sessionId);
  }

  /** A watched change is looked at soon: its session's turn just ended. */
  poke(sessionId: string, now: number): void {
    const entry = this.#entries.get(sessionId);
    if (!entry || entry.nextAt <= now + SOON_MS) return;
    entry.nextAt = now + SOON_MS;
    this.#store.save(entry);
  }

  /**
   * A look that learned nothing (git or GitHub could not be asked): it
   * backs off as an unchanged look does, and times out the same.
   */
  skip(sessionId: string, now: number): void {
    const entry = this.#entries.get(sessionId);
    if (!entry) return;
    if (now - entry.changedAt >= QUIET_STOP_MS) {
      this.drop(sessionId);
      return;
    }
    entry.unchanged++;
    const [, most] = INTERVALS.after;
    entry.nextAt = now + Math.min(
      INTERVALS.ci[0] * 2 ** Math.min(entry.unchanged, 8),
      most,
    );
    this.#store.save(entry);
  }

  drop(sessionId: string): void {
    if (this.#entries.delete(sessionId)) this.#store.drop(sessionId);
  }

  /**
   * A look at a session's change. Returns what changed since the last one,
   * if it was watched; a first look only enrolls it (or not), and tells
   * nothing.
   */
  observe(
    look: {
      sessionId: string;
      cwd: string;
      repo: string | null;
      stages: LifecycleStage[];
      commit: string | null;
    },
    now: number,
    /** When the look began; left out, now. */
    startedAt = now,
  ): LifecycleChange[] {
    const { sessionId, cwd, stages, commit } = look;
    const phase = phaseOf(stages);
    const entry = this.#entries.get(sessionId);
    // A slower look that began before the last one taken is older news.
    if (entry && startedAt < (entry.lookedAt ?? -Infinity)) return [];
    if (!entry) {
      if (!phase || this.#entries.size >= this.#config().max) return [];
      // One change, one watch: a session sharing another's directory
      // shares its change.
      for (const other of this.#entries.values()) {
        if (other.cwd === cwd) return [];
      }
      const enrolled: WatchEntry = {
        sessionId,
        cwd,
        repo: look.repo,
        seen: seenOf(stages, commit),
        changedAt: now,
        lookedAt: startedAt,
        unchanged: 0,
        nextAt: now + intervalOf(phase, 0),
      };
      this.#entries.set(sessionId, enrolled);
      this.#store.save(enrolled);
      return [];
    }
    const changes = changesBetween(entry.seen, stages, commit);
    const seen = seenOf(stages, commit);
    // Only news resets the back-off and the day's wait. A stage after
    // landing failing, or no longer, is told but is no progress: a check
    // flapping between pending and failed does not keep the watch going.
    const progress = changes.filter((change) =>
      change.stage === "CI" || (change.to === "done" && !change.cleared)
    );
    const moved = progress.length > 0 || seen.pull !== entry.seen.pull;
    if (!phase || (!moved && now - entry.changedAt >= QUIET_STOP_MS)) {
      this.drop(sessionId);
      return changes;
    }
    entry.seen = seen;
    entry.lookedAt = startedAt;
    entry.repo = look.repo ?? entry.repo;
    if (moved) {
      entry.changedAt = now;
      entry.unchanged = 0;
    } else entry.unchanged++;
    entry.nextAt = now + intervalOf(phase, entry.unchanged);
    this.#store.save(entry);
    return changes;
  }
}

/** The note an idle agent is given when its pull request's CI failed. */
export function ciFailedNote(change: LifecycleChange): string {
  return `[helm: ${
    change.text.replace(/^CI failing on/, "CI failed on your PR")
  }. Nothing else has happened; look into it on your next turn.]`;
}
