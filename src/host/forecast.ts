/**
 * The quota forecast, pure: how fast each account's weekly window is being
 * used, and whether, at that pace, every everyday account of a provider runs
 * dry before one resets. See docs/quota-forecast.md.
 */

import type { LimitSample, ProfileLimit } from "./types.ts";

/** The window forecast; the others refill within hours, or are model pools. */
export const FORECAST_WINDOW = "seven_day";

const HOUR = 3_600_000;
export const WEEK_MS = 7 * 24 * HOUR;
/** How far back the rate looks, so that it takes in nights as well as work. */
const LOOK_BACK_MS = 24 * HOUR;
/** Less history than this, and the window's own average is the better guess. */
const ENOUGH_HISTORY_MS = 12 * HOUR;
const STEP_MS = 15 * 60_000;

/**
 * How fast a window is being used, in fraction of it an hour. From its
 * history when there is half a day of it: the climb over the last day, a
 * fall from a new week counting from 0, over the time covered. Otherwise the
 * window's average since it began. Null with nothing to go on.
 */
export function usageRate(
  samples: readonly Pick<LimitSample, "utilization" | "resetsAt" | "at">[],
  limit: Pick<ProfileLimit, "utilization" | "resetsAt">,
  now: number,
): number | null {
  const since = now - LOOK_BACK_MS;
  const past = samples.filter((sample) => sample.at <= now);
  const baseline = past.filter((sample) => sample.at < since).at(-1);
  const series = [
    ...(baseline ? [baseline] : []),
    ...past.filter((sample) => sample.at >= since),
  ];
  const span = series.length ? now - Math.max(series[0].at, since) : 0;
  if (span >= ENOUGH_HISTORY_MS) {
    let climb = 0;
    for (let i = 1; i < series.length; i++) {
      const [before, after] = [series[i - 1], series[i]];
      const renewed = after.resetsAt !== before.resetsAt &&
        after.utilization < before.utilization;
      climb += renewed
        ? after.utilization
        : Math.max(0, after.utilization - before.utilization);
    }
    return climb / (span / HOUR);
  }
  if (limit.utilization === null || limit.resetsAt === null) return null;
  const began = limit.resetsAt * 1000 - WEEK_MS;
  if (limit.resetsAt * 1000 <= now || began > now) return null;
  return limit.utilization / (Math.max(now - began, HOUR) / HOUR);
}

/**
 * Below this an account is known to have room, and is chosen before one helm
 * knows nothing of; from it on (where the panel turns to warn), after.
 */
export const ROOMY = 0.8;

/**
 * How an account ranks as a place to start new work: lower `tier` first,
 * then higher `score`, its projected headroom at its week's reset. 0 known
 * room that lasts, 1 nothing known, 2 runs dry first, 3 tight.
 */
export interface Placement {
  tier: 0 | 1 | 2 | 3;
  score: number;
  /** With room: the share of its week projected left at its reset. */
  headroom?: number;
}

/**
 * Where an account with known room stands (`chooseProfile`'s rule, less its
 * 5-hour check): `load`, its tightest window, at `ROOMY` or over is tight;
 * otherwise it scores its projected headroom at its week's reset: its room
 * less what its own pace (`rate`) uses before then. One rule, so low use
 * (more room) and a near reset (less time left to burn) both count, and the
 * account least likely to run out before its week ends wins. With no week
 * running, its room as it stands.
 */
export function placement(
  load: number,
  week: { used: number; resetsAt: number; rate: number } | null,
  now: number,
): Placement {
  if (load >= ROOMY) return { tier: 3, score: -load };
  const headroom = week ? projectedHeadroom(week, now) : 1 - load;
  return { tier: headroom < 0 ? 2 : 0, score: headroom, headroom };
}

/** The share of a week left at its reset, at its pace: `1 − used − rate × hours`. */
export function projectedHeadroom(
  week: { used: number; resetsAt: number; rate: number },
  now: number,
): number {
  const hours = Math.max((week.resetsAt - now) / HOUR, 0);
  return 1 - week.used - week.rate * hours;
}

/** Sorts placements best first; equal ones keep their order. */
export function byPlacement(a: Placement, b: Placement): number {
  return a.tier - b.tier || b.score - a.score;
}

/** One account as the simulation draws on it. */
export interface CoverageAccount {
  profile: string;
  /** 0 to 1 or more. */
  used: number;
  /** Milliseconds; null for an account with no week running. */
  resetsAt: number | null;
  /** Fraction of the window an hour. */
  rate: number;
}

/** A stretch with no account left. `end` null: past the week looked at. */
export interface Gap {
  start: number;
  end: number | null;
}

/**
 * The first stretch, within a week, when no account has room, if the
 * accounts' summed pace keeps up wherever it lands: each step's demand is
 * drawn from the account helm would place new work on (`placement`, as
 * `chooseProfile` ranks them: the most projected headroom first),
 * spilling to the next in that order. An account resets to 0 at its reset and weekly after;
 * one with no week running starts one when first drawn on.
 */
export function coverageGap(
  accounts: readonly CoverageAccount[],
  now: number,
): Gap | null {
  if (accounts.length === 0) return null;
  const demand = accounts.reduce((sum, account) => sum + account.rate, 0);
  const state = accounts.map((account) => ({ ...account }));
  const dry = (start: number): Gap => {
    const resets = state.flatMap((account) =>
      account.resetsAt === null ? [] : [account.resetsAt]
    );
    const end = resets.length ? Math.min(...resets) : null;
    return { start, end: end !== null && end <= now + WEEK_MS ? end : null };
  };
  for (let t = now; t < now + WEEK_MS; t += STEP_MS) {
    for (const account of state) {
      if (account.resetsAt === null || account.resetsAt > t) continue;
      account.used = 0;
      while (account.resetsAt <= t) account.resetsAt += WEEK_MS;
    }
    const open = state.filter((account) => account.used < 1)
      .map((account) => ({
        account,
        rank: placement(
          account.used,
          account.resetsAt === null ? null : {
            used: account.used,
            resetsAt: account.resetsAt,
            rate: account.rate,
          },
          t,
        ),
      }))
      .sort((a, b) => byPlacement(a.rank, b.rank))
      .map(({ account }) => account);
    if (open.length === 0) return dry(t);
    const want = demand * STEP_MS / HOUR;
    let left = want;
    for (const account of open) {
      const take = Math.min(left, 1 - account.used);
      if (take <= 0) continue;
      if (account.resetsAt === null) account.resetsAt = t + WEEK_MS;
      account.used += take;
      left -= take;
      if (left <= 1e-12) break;
    }
    if (left > 1e-12) return dry(t + STEP_MS * (1 - left / want));
  }
  return null;
}

/** One provider's outlook. */
export interface ProviderForecast {
  provider: string;
  /** Its everyday accounts counted as coverage. */
  accounts: number;
  /** Their summed pace, in fraction of one account's week an hour. */
  demand: number;
  gap: Gap | null;
}

/**
 * Each provider's outlook over the profiles `counts` lets in (the everyday
 * ones, signed in or not known to be out). A provider none of whose
 * accounts has a weekly rate yet is left out: nothing to go on.
 */
export function forecastCoverage(
  providers: readonly { id: string; profiles: readonly string[] }[],
  limits: readonly ProfileLimit[],
  counts: (profile: string) => boolean,
  now: number,
): ProviderForecast[] {
  const forecasts: ProviderForecast[] = [];
  for (const provider of providers) {
    const profiles = provider.profiles.filter(counts);
    let known = false;
    const accounts = profiles.map((profile): CoverageAccount => {
      const limit = limits.find((each) =>
        each.profile === profile && each.window === FORECAST_WINDOW
      );
      if (typeof limit?.rate === "number") known = true;
      if (!limit) return { profile, used: 0, resetsAt: null, rate: 0 };
      const used = limit.status === "allowed"
        ? limit.utilization ?? 0
        : Math.max(limit.utilization ?? 1, 1);
      return {
        profile,
        used,
        resetsAt: limit.resetsAt === null ? null : limit.resetsAt * 1000,
        rate: limit.rate ?? 0,
      };
    });
    if (!known) continue;
    forecasts.push({
      provider: provider.id,
      accounts: accounts.length,
      demand: accounts.reduce((sum, account) => sum + account.rate, 0),
      gap: coverageGap(accounts, now),
    });
  }
  return forecasts;
}

/**
 * A short window, one that refills within hours (5-hour, of any model pool):
 * the windows the short-window warning watches.
 */
export function isShortWindow(window: string): boolean {
  return window.includes("five_hour");
}

/** How far back a short window's pace looks: its recent burst of work. */
const SHORT_LOOK_BACK_MS = 45 * 60_000;
/** Less history than this, and the window's own average is the guess. */
const SHORT_ENOUGH_MS = 10 * 60_000;
/** A short window's length, for its average when history is thin. */
const SHORT_WINDOW_MS = 5 * HOUR;
/** Used less than this, and no warning: too little to go on. */
export const SHORT_RISK_FLOOR = 0.2;

/**
 * How fast a short window is being used now, in fraction of it an hour: the
 * climb over the last 45 minutes of its current run (samples from before
 * its last reset are left out), from the last sample before then, else the
 * first since. With under 10 minutes of that, its average since it began,
 * once it has run 15 minutes. Null with nothing to go on.
 */
export function shortRate(
  samples: readonly Pick<LimitSample, "utilization" | "resetsAt" | "at">[],
  limit: Pick<ProfileLimit, "utilization" | "resetsAt">,
  now: number,
): number | null {
  if (limit.utilization === null || limit.resetsAt === null) return null;
  const resetsAt = limit.resetsAt * 1000;
  if (resetsAt <= now) return null;
  const began = resetsAt - SHORT_WINDOW_MS;
  const since = now - SHORT_LOOK_BACK_MS;
  const run = samples.filter((sample) =>
    sample.at <= now && sample.resetsAt === limit.resetsAt
  );
  if (began < since) {
    const baseline = run.filter((sample) => sample.at < since).at(-1);
    const first = baseline ?? run.find((sample) => sample.at >= since);
    const from = baseline ? since : first?.at;
    if (first && from !== undefined && now - from >= SHORT_ENOUGH_MS) {
      return Math.max(0, limit.utilization - first.utilization) /
        ((now - from) / HOUR);
    }
  }
  if (now - began < 15 * 60_000) return null;
  return limit.utilization / ((now - began) / HOUR);
}

/**
 * When, in ms, a short window reaches its limit at its pace (`rate`), if
 * that is before it resets; null when it is not on pace to, is refusing
 * already, is under `SHORT_RISK_FLOOR`, or has no pace.
 */
export function shortHitAt(
  limit: Pick<ProfileLimit, "status" | "utilization" | "resetsAt" | "rate">,
  now: number,
): number | null {
  if (limit.status !== "allowed" || limit.utilization === null) return null;
  if (limit.resetsAt === null || !limit.rate || limit.rate <= 0) return null;
  if (limit.utilization < SHORT_RISK_FLOOR) return null;
  const resetsAt = limit.resetsAt * 1000;
  if (resetsAt <= now) return null;
  const hit = now + Math.max(0, 1 - limit.utilization) / limit.rate * HOUR;
  return hit < resetsAt ? hit : null;
}
