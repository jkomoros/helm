/**
 * Spare quota, pure: how much of an account's window would go unused at its
 * reset even if the user came in now with a pile of work. The rule (see
 * docs/spare-quota.md): keep back the most the user has ever used in a
 * stretch as long as the time left, with headroom and a floor; the rest is
 * spendable. The nearer the reset, the less is kept.
 */

import type { LimitSample, ProfileLimit } from "./types.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The windows spare quota is reckoned in; model pools are left out. */
export const SPARE_WINDOWS = ["five_hour", "seven_day"] as const;
export type SpareWindow = typeof SPARE_WINDOWS[number];

export interface SpareSettings {
  /** The worst rush seen, times this, is kept back. */
  headroom: number;
  /** Fraction of the window always kept back. */
  floor: number;
  /** Less spendable than this, and a run is not worth starting. */
  minSpend: number;
}

export const SPARE_DEFAULTS: SpareSettings = {
  headroom: 1.25,
  floor: 0.10,
  minSpend: 0.05,
};

/** How long before its reset a run on a window must have stopped. */
export const SPARE_CUTOFF_MS: Record<SpareWindow, number> = {
  five_hour: 15 * MINUTE,
  seven_day: 30 * MINUTE,
};

/** Less history than this, and the user's rushes are not known. */
const LEAST_HISTORY_MS = HOUR;

export function isSpareWindow(window: string): window is SpareWindow {
  return (SPARE_WINDOWS as readonly string[]).includes(window);
}

type Sample = Pick<LimitSample, "profile" | "utilization" | "resetsAt" | "at">;

/** Past the history kept, a rush is taken as this many times the pace. */
const PACE_FACTOR = 3;
/** A climb between two readings far apart is spread in pieces this long. */
const PIECE_MS = 15 * 60_000;

/**
 * The most a rush could use of one account's window in `span` ms. helm puts
 * new work on the least used account, so a rush of the user's could all land
 * on this one: it is the provider's busiest stretch that long, its accounts'
 * climbs summed (`busiest`). With less history than the span, the larger of
 * the worst stretch seen and `PACE_FACTOR` times the provider's pace (`pace`,
 * a fraction of one account's window an hour) over the span; with no pace,
 * the worst stretch seen, stretched in proportion. Null with under an hour
 * of history.
 */
export function rush(
  samples: readonly Sample[],
  span: number,
  now: number,
  pace: number | null = null,
): number | null {
  const seen = busiest(samples, span, now);
  if (!seen) return null;
  if (seen.history >= span) return seen.most;
  if (pace !== null) {
    return Math.max(seen.most, PACE_FACTOR * pace * span / HOUR);
  }
  return seen.most * span / seen.history;
}

/**
 * The largest climb in any stretch of `span` ms (or of all the history
 * there is, if shorter), summed over the accounts whose samples are given
 * (one window). A fall at a new reset counts from 0, as in `usageRate`.
 * Readings come only when helm hears one, so a climb between two far apart
 * is spread evenly between them. Null with under an hour of history.
 */
export function busiest(
  samples: readonly Sample[],
  span: number,
  now: number,
): { most: number; history: number } | null {
  const past = samples.filter((sample) => sample.at <= now);
  if (past.length === 0) return null;
  const history = now - Math.min(...past.map((sample) => sample.at));
  if (history < LEAST_HISTORY_MS) return null;
  const looked = Math.min(span, history);
  const byProfile = new Map<string, Sample[]>();
  for (const sample of past) {
    const list = byProfile.get(sample.profile) ?? [];
    list.push(sample);
    byProfile.set(sample.profile, list);
  }
  // Every account's climbs, as (when, how much), in pieces.
  const climbs: { at: number; amount: number }[] = [];
  for (const list of byProfile.values()) {
    list.sort((a, b) => a.at - b.at);
    for (let i = 1; i < list.length; i++) {
      const [before, after] = [list[i - 1], list[i]];
      const renewed = after.resetsAt !== before.resetsAt &&
        after.utilization < before.utilization;
      const amount = renewed
        ? after.utilization
        : Math.max(0, after.utilization - before.utilization);
      if (amount === 0) continue;
      const pieces = Math.max(1, Math.ceil((after.at - before.at) / PIECE_MS));
      const step = (after.at - before.at) / pieces;
      for (let piece = 1; piece <= pieces; piece++) {
        climbs.push({ at: before.at + piece * step, amount: amount / pieces });
      }
    }
  }
  climbs.sort((a, b) => a.at - b.at);
  let most = 0;
  let sum = 0;
  let from = 0;
  for (const climb of climbs) {
    sum += climb.amount;
    // A stretch of `looked` ending at this climb takes in climbs after its start.
    while (climb.at - climbs[from].at >= looked) sum -= climbs[from++].amount;
    most = Math.max(most, sum);
  }
  return { most, history };
}

/**
 * What may be spent of one window by its reset: what is unused, less what
 * the user's worst rush over the time left could need. Null with nothing to
 * go on; 0 when the window refuses requests or has passed its reset.
 */
export function spendable(
  limit: Pick<ProfileLimit, "status" | "utilization" | "resetsAt">,
  samples: readonly Sample[],
  now: number,
  pace: number | null = null,
  settings: SpareSettings = SPARE_DEFAULTS,
): number | null {
  if (limit.utilization === null || limit.resetsAt === null) return null;
  if (limit.status !== "allowed" && limit.status !== "allowed_warning") {
    return 0;
  }
  const left = limit.resetsAt * 1000 - now;
  if (left <= 0) return 0;
  const need = rush(samples, left, now, pace);
  if (need === null) return null;
  const keep = Math.max(settings.floor, settings.headroom * need);
  return Math.max(0, 1 - limit.utilization - keep);
}

/** One account's spare quota, in the window that resets soonest. */
export interface Spare {
  profile: string;
  window: SpareWindow;
  /** Fraction of the window that may be spent. */
  spendable: number;
  /** Milliseconds. */
  resetsAt: number;
  /** Milliseconds: a run must have stopped by then. */
  cutoff: number;
}

/**
 * Each window's spendable, for one account's limits: a 5-hour window also
 * draws on its week, so it is capped by the week's. `samples` gives each
 * window's history across the provider's everyday accounts, and `pace` the
 * provider's weekly pace (the forecast's demand), when known.
 */
export function spendableByWindow(
  limits: readonly ProfileLimit[],
  samples: (window: SpareWindow) => readonly Sample[],
  now: number,
  pace: number | null = null,
  settings: SpareSettings = SPARE_DEFAULTS,
): Map<SpareWindow, number | null> {
  const result = new Map<SpareWindow, number | null>();
  for (const window of SPARE_WINDOWS) {
    const limit = limits.find((each) => each.window === window);
    if (limit) {
      result.set(
        window,
        spendable(
          limit,
          samples(window),
          now,
          window === "seven_day" ? pace : null,
          settings,
        ),
      );
    }
  }
  const short = result.get("five_hour");
  const week = result.get("seven_day");
  if (typeof short === "number" && typeof week === "number") {
    result.set("five_hour", Math.min(short, week));
  }
  return result;
}

/**
 * An account's spare quota, if it has enough to be worth a run before the
 * cutoff of a window: the window that resets soonest, of those that do.
 * `limits` carry `spendable` as `Host.limits()` fills it.
 */
export function spareOf(
  limits: readonly (ProfileLimit & { spendable?: number | null })[],
  now: number,
  settings: SpareSettings = SPARE_DEFAULTS,
): Spare | null {
  const spares = limits.flatMap((limit): Spare[] => {
    if (!isSpareWindow(limit.window) || limit.resetsAt === null) return [];
    const amount = limit.spendable;
    if (typeof amount !== "number" || amount < settings.minSpend) return [];
    const resetsAt = limit.resetsAt * 1000;
    const cutoff = resetsAt - SPARE_CUTOFF_MS[limit.window];
    if (cutoff <= now) return [];
    return [{
      profile: limit.profile,
      window: limit.window,
      spendable: amount,
      resetsAt,
      cutoff,
    }];
  });
  spares.sort((a, b) => a.resetsAt - b.resetsAt);
  return spares[0] ?? null;
}
