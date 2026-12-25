/**
 * How the usage panel at the foot of the rail reads a profile's limits: which
 * window binds tightest, what it is called in little room, how alarmed to be.
 * Pure, so it is tested apart from the page.
 */

import { PROVIDERS } from "../host/providers.ts";
import {
  byPlacement,
  type Gap,
  isShortWindow,
  type Placement,
  placement,
  type ProviderForecast,
  ROOMY,
  shortHitAt,
  usageRate,
} from "../host/forecast.ts";
import { type Spare, spareOf } from "../host/spare.ts";
import { SCOPE_WINDOW } from "../host/usage-scope.ts";
import { LIMIT_STOP_WINDOW } from "../host/limit-stop.ts";
import { TOP_TIER_MARK } from "./top-tier.ts";
import type {
  ProfileLimit,
  ProfileResets,
  ProviderId,
  ResetOffer,
} from "../host/types.ts";

/** The windows the page shows, by their full names. Others are left out. */
export const WINDOW_LABEL: Record<string, string> = {
  five_hour: "5-hour",
  seven_day: "Weekly",
  seven_day_opus: "Weekly Opus",
  seven_day_sonnet: "Weekly Sonnet",
  // Claude's weekly limit on its top-tier model alone (src/host/usage-scope.ts).
  [SCOPE_WINDOW]: `Weekly Fable ${TOP_TIER_MARK}`,
  // Antigravity's, for the models it offers that are not Google's.
  "3p_five_hour": "5-hour other models",
  "3p_seven_day": "Weekly other models",
};

/** A window's name in the room of a narrow rail: one short line. */
export function shortWindowLabel(window: string): string {
  const label = WINDOW_LABEL[window] ?? window;
  return label.replace(/ other models$/, " · other");
}

export function shownLimits(limits: readonly ProfileLimit[]): ProfileLimit[] {
  return limits.filter((limit) => limit.window in WINDOW_LABEL);
}

/** How used a window is, 0 to 1; a window refusing counts as full. */
export function usedOf(limit: ProfileLimit): number | null {
  if (limit.status !== "allowed") return Math.max(limit.utilization ?? 1, 1);
  return limit.utilization;
}

export function percentOf(limit: ProfileLimit): number | null {
  const used = limit.utilization;
  return used === null ? null : Math.round(used * 100);
}

/**
 * The window that binds a profile first: the most used, a refusing one before
 * all. Null when none has said how used it is.
 */
export function tightest(
  limits: readonly ProfileLimit[],
): ProfileLimit | null {
  let best: ProfileLimit | null = null;
  for (const limit of shownLimits(limits)) {
    const used = usedOf(limit);
    if (used === null) continue;
    if (!best || used > usedOf(best)!) best = limit;
  }
  return best;
}

/**
 * The window a profile's row reads by, the same on every row: the all-models
 * week where it has said how used it is, else (a provider with no weekly
 * figure) the window that binds first. Null when none has said.
 */
export const PRIMARY_WINDOW = "seven_day";

export function primary(
  limits: readonly ProfileLimit[],
): ProfileLimit | null {
  const week = limits.find((limit) =>
    limit.window === PRIMARY_WINDOW && usedOf(limit) !== null
  );
  return week ?? tightest(limits);
}

/** Whether a window's reset has passed, so the figures it gave are spent. */
export function isExpired(limit: ProfileLimit, now = Date.now()): boolean {
  return limit.resetsAt !== null && limit.resetsAt * 1000 <= now;
}

/**
 * A window as it stands now: once its reset has passed, fresh, at 0% with
 * no reset to wait for, whatever it said before; otherwise as it was.
 */
export function current(limit: ProfileLimit, now = Date.now()): ProfileLimit {
  return isExpired(limit, now)
    ? { ...limit, status: "allowed", utilization: 0, resetsAt: null }
    : limit;
}

/** The earliest reset still to come, in ms, for a page to look again then. */
export function nextReset(
  limits: readonly ProfileLimit[],
  now = Date.now(),
): number | null {
  let next: number | null = null;
  for (const limit of shownLimits(limits)) {
    if (limit.resetsAt === null || isExpired(limit, now)) continue;
    const at = limit.resetsAt * 1000;
    if (next === null || at < next) next = at;
  }
  return next;
}

/**
 * How used a profile is, for choosing one to start on: its tightest window
 * as it stands now, 0 to 1 or more. A window whose reset has passed is fresh
 * (see `current`), so when every window heard of has reset the profile is
 * known to be fresh, 0. Null when helm has heard nothing of how used it is.
 */
export function profileLoad(
  limits: readonly ProfileLimit[],
  now = Date.now(),
  topTier = false,
): number | null {
  let load: number | null = null;
  for (const limit of shownLimits(limits)) {
    // One model's own limit: a session on any other model is not held to
    // it, so it counts only for one that will run the top-tier model.
    if (limit.window === SCOPE_WINDOW && !topTier) continue;
    const used = usedOf(current(limit, now));
    if (used === null) continue;
    load = Math.max(load ?? 0, used);
  }
  return load;
}

/**
 * When a profile's usage limit lets it work again, in ms: the latest reset
 * of its windows that refuse now (a turn cut off by the limit counts, under
 * `LIMIT_STOP_WINDOW`). Null when it is not blocked. A refusing window with
 * no reset said does not block: nothing says when it would lift, and the
 * next figures will. One model's own limit does not block the account,
 * except for work that will run that model (`topTier`).
 */
export function blockedUntil(
  limits: readonly ProfileLimit[],
  now = Date.now(),
  topTier = false,
): number | null {
  let until: number | null = null;
  for (const limit of limits) {
    if (limit.status !== "rejected") continue;
    if (limit.window === SCOPE_WINDOW && !topTier) continue;
    if (limit.resetsAt === null || limit.resetsAt * 1000 <= now) continue;
    until = Math.max(until ?? 0, limit.resetsAt * 1000);
  }
  return until;
}

/** A short window on pace to reach its limit before it resets. */
export interface ShortRisk {
  window: string;
  /** Ms: when it reaches its limit at its pace. */
  hitsAt: number;
  /** Ms: when it resets. */
  resetsAt: number;
  /** How much of the window is used now, 0 to 100; null if not said. */
  percent: number | null;
}

/**
 * The short window of a profile that, at its pace of the last 45 minutes
 * (`rate`, docs/quota-forecast.md), reaches its limit soonest before it
 * resets. Null when none is on pace to, or the profile is blocked already.
 */
export function shortRisk(
  limits: readonly ProfileLimit[],
  now = Date.now(),
): ShortRisk | null {
  if (blockedUntil(limits, now) !== null) return null;
  let first: ShortRisk | null = null;
  for (const limit of limits) {
    if (!isShortWindow(limit.window)) continue;
    const hitsAt = shortHitAt(limit, now);
    if (hitsAt === null || (first && first.hitsAt <= hitsAt)) continue;
    first = {
      window: limit.window,
      hitsAt,
      resetsAt: limit.resetsAt! * 1000,
      percent: percentOf(limit),
    };
  }
  return first;
}

/**
 * "5h 35% → ~11:40a": a short risk in the room of a rail row, with how
 * much of that window is used (the row's own bar and percentage are the
 * week's) and when it reaches its limit at its pace.
 */
export function shortRiskGlance(risk: ShortRisk, now = Date.now()): string {
  const tag = risk.window.startsWith("3p_") ? "5h other" : "5h";
  const used = risk.percent === null ? " limit" : ` ${risk.percent}%`;
  return `${tag}${used} → ~${whenGlance(risk.hitsAt, now)}`;
}

/**
 * The hover for a short risk: how used the window is and when it resets,
 * when it hits its limit at its pace, and what helm does.
 */
export function shortRiskTitle(risk: ShortRisk, now = Date.now()): string {
  const name = WINDOW_LABEL[risk.window] ?? risk.window;
  const used = risk.percent === null ? "" : `${risk.percent}% used, `;
  return `${name} window: ${used}resets ${whenGlance(risk.resetsAt, now)}. ` +
    `On pace to hit its limit ~${whenGlance(risk.hitsAt, now)} (at the ` +
    "pace of the last 45 minutes). helm starts new work on other accounts " +
    "first.";
}

/**
 * The Usage head's warning that accounts are on pace to hit a short limit:
 * each such account, soonest first, by `name`. Null when none is.
 */
export function shortRiskLine(
  limits: readonly ProfileLimit[],
  profiles: readonly string[],
  name: (profile: string) => string,
  now = Date.now(),
): { text: string; title: string } | null {
  const risks = profiles.flatMap((profile) => {
    const risk = shortRisk(
      limits.filter((limit) => limit.profile === profile),
      now,
    );
    return risk ? [{ profile, risk }] : [];
  }).sort((a, b) => a.risk.hitsAt - b.risk.hitsAt);
  if (risks.length === 0) return null;
  return {
    text: risks.map(({ profile, risk }) =>
      `${name(profile)} ${shortRiskGlance(risk, now)}`
    ).join(" · "),
    title: risks.map(({ profile, risk }) =>
      `${name(profile)}: ${shortRiskTitle(risk, now)}`
    ).join("\n"),
  };
}

/** The windows that block a profile now, by their names, for a hover. */
export function blockingWindows(
  limits: readonly ProfileLimit[],
  now = Date.now(),
): string[] {
  return limits.filter((limit) =>
    limit.status === "rejected" && limit.window !== SCOPE_WINDOW &&
    limit.resetsAt !== null && limit.resetsAt * 1000 > now
  ).map((limit) =>
    limit.window === LIMIT_STOP_WINDOW
      ? "a turn was cut off by the limit"
      : `${WINDOW_LABEL[limit.window] ?? limit.window} limit reached`
  );
}

/**
 * Whether every account helm may pick for a provider is blocked, and until
 * when the first lifts, in ms: its everyday accounts not signed out. Null
 * when one is free, or there is none to go by.
 */
export function providerBlockedUntil(
  profiles: readonly string[],
  limits: readonly ProfileLimit[],
  isReserve: (profile: string) => boolean,
  login: (profile: string) => LoginState = () => "unknown",
  now = Date.now(),
): number | null {
  let first: number | null = null;
  let any = false;
  for (const profile of profiles) {
    if (isReserve(profile) || login(profile) === "signed-out") continue;
    any = true;
    const until = blockedUntil(
      limits.filter((limit) => limit.profile === profile),
      now,
    );
    if (until === null) return null;
    first = Math.min(first ?? until, until);
  }
  return any ? first : null;
}

/**
 * Whether a profile is signed in, as far as helm knows: its provider named
 * the account, or said plainly that no one is signed in, or neither yet.
 */
export type LoginState = "signed-in" | "signed-out" | "unknown";

/** A profile's login state, from what its provider has said of it. */
export function loginState(
  profile: string,
  accounts: Readonly<Record<string, unknown>>,
  signedOut: readonly string[],
): LoginState {
  if (signedOut.includes(profile)) return "signed-out";
  return profile in accounts ? "signed-in" : "unknown";
}

/**
 * Virtual headroom weight deducted per in-flight `working` session on a
 * profile when placing new work (`chooseProfile`), so bursts spread across
 * comparable accounts before provider usage numbers refresh.
 */
export const ACTIVE_TURN_WEIGHT = 0.05;

/**
 * How much of an account's spare quota (`spareOf`) one session working there
 * is taken to spend before the reset, so a burst of starts fills an expiring
 * account only as far as its spare can carry them, and spills over after.
 * The spare figure itself falls as they spend it, so this need only be rough.
 */
export const SPARE_PER_SESSION = 0.1;

/**
 * How many sessions an account's spare quota can keep busy until its reset:
 * at least one, while there is a run's worth.
 */
export function spareRoom(spendable: number): number {
  return Math.max(1, Math.round(spendable / SPARE_PER_SESSION));
}

export interface ProfileChoice {
  /** The configured default, which wins ties. */
  preferred?: string;
  /** Left out, every profile's login is unknown. */
  login?: (profile: string) => LoginState;
  now?: number;
  /**
   * The new work will run the top-tier model, so that model's own weekly
   * limit (`SCOPE_WINDOW`) holds it as any other window does: an account
   * refusing it is passed over, and one near it counts as tight. Left out,
   * the model is not known or another, and that window is ignored.
   */
  topTier?: boolean;
  /**
   * Active (`working`) sessions currently running on each profile across all
   * workspaces. Spreads concurrent starts across accounts before usage
   * numbers catch up.
   */
  activeByProfile?: Readonly<Record<string, number>>;
  /**
   * Minimum projected/remaining headroom (`0 < minHeadroom < 1`) required for
   * this start (a workspace's `reserveHeadroom` policy). Accounts whose known
   * headroom is below this threshold are skipped.
   */
  minHeadroom?: number;
}

/**
 * Why a profile was chosen, for the form to say: `spare` when it has quota
 * that would go unused at its reset (`spareOf`) and room for more work to
 * spend it; `most-headroom` when it is
 * the one projected to end its week with the most room left; `default` when
 * helm knew nothing and went by the configured default.
 */
export type PickReason = "spare" | "most-headroom" | "default";

export interface ProfilePick {
  profile: string;
  reason: PickReason;
  /** One line with the numbers, for a hover. Null when nothing is known. */
  detail: string | null;
}

/** How one profile stands as a place to start new work. */
interface Standing extends Placement {
  profile: string;
  detail: string | null;
}

/** A weekly window as it stands now, projected to its reset; null if unknown. */
function weekOf(
  limits: readonly ProfileLimit[],
  window: string,
  now: number,
): { used: number; resetsAt: number; rate: number } | null {
  const raw = limits.find((limit) => limit.window === window);
  const live = raw && current(raw, now);
  const used = live ? usedOf(live) : null;
  if (!live || used === null || live.resetsAt === null) return null;
  return {
    used,
    resetsAt: live.resetsAt * 1000,
    rate: live.rate ?? usageRate([], live, now) ?? 0,
  };
}

/**
 * Where a profile stands (`placement`): its tightest window (`profileLoad`)
 * decides if it is tight; otherwise its projected headroom at its week's
 * reset, at its pace (`rate`, else the week's average so far), the tighter
 * of the all-models week and, for top-tier work, that model's own week. On
 * pace to hit a 5-hour limit, it runs dry first.
 */
function standing(
  profile: string,
  limits: readonly ProfileLimit[],
  state: LoginState,
  now: number,
  topTier = false,
): Standing {
  const own = limits.filter((limit) => limit.profile === profile);
  const known = profileLoad(own, now, topTier);
  const load = known ?? (state === "signed-in" ? 0 : null);
  const name = shortProfile(profile);
  if (load === null) return { profile, tier: 1, score: 0, detail: null };
  if (load >= ROOMY) {
    return {
      profile,
      ...placement(load, null, now),
      detail: `${name}: ${Math.round(load * 100)}% used of its tightest limit`,
    };
  }
  const weeks = [
    { label: "week", week: weekOf(own, PRIMARY_WINDOW, now) },
    ...(topTier
      ? [{ label: "Fable week", week: weekOf(own, SCOPE_WINDOW, now) }]
      : []),
  ].flatMap(({ label, week }) =>
    week ? [{ label, week, rank: placement(load, week, now) }] : []
  ).sort((a, b) => a.rank.score - b.rank.score);
  const binding = weeks[0];
  const rank = binding?.rank ?? placement(load, null, now);
  const risk = shortRisk(own, now);
  if (risk) {
    return {
      profile,
      ...rank,
      tier: 2,
      detail: `${name}: ` +
        shortRiskTitle(risk, now).replace(/\. helm .*$/, ""),
    };
  }
  if (!binding) {
    return {
      profile,
      ...rank,
      detail: known === null
        ? `${name}: signed in, no use yet`
        : `${name}: ${Math.round(load * 100)}% used`,
    };
  }
  const end = Math.round((1 - rank.score) * 100);
  const reset = resetGlance(binding.week.resetsAt / 1000, now);
  return {
    profile,
    ...rank,
    detail: `${name}: on pace to end its ${binding.label} at ${end}%` +
      (reset ? ` (resets ${reset})` : ""),
  };
}

/**
 * The profile new work starts on when none is chosen, and why: of
 * `profiles`, not the reserve ones and not one signed out, the one least
 * likely to run out of quota before its week ends. One score: its projected
 * use at its week's reset, `used + rate × hours left`, at its own pace
 * (else the week's average so far); the most headroom left wins. Low use
 * and a near reset both raise it, so there is no other ordering to weigh.
 *
 * Before all that, quota that would go unused is spent: an account with
 * spare (`spareOf`, what the Usage panel offers to spend) and known room
 * that lasts (item 1 below), with fewer sessions working there than its
 * spare can keep busy (`spareRoom`), is chosen first, the one whose spare
 * resets soonest, then the one with the most room for more. Spare is
 * use-it-or-lose-it, so it beats headroom; once each expiring account has
 * its fill, the rest spread by headroom as before.
 *
 * Otherwise, in order:
 *
 * 1. Known room under `ROOMY` on every window, and projected headroom at
 *    the reset: the most headroom.
 * 2. One helm knows nothing of, neither figures nor login: it may be fresh,
 *    or used elsewhere, or signed out. One signed in with no figures has
 *    very likely not been used, and counts as 0% with no week running.
 * 3. Known room, but at its own pace out before its reset (its week, or a
 *    5-hour window on pace to hit its limit, `shortRisk`): the most
 *    headroom, that is the least short.
 * 4. At `ROOMY` or over on some window: the least used.
 *
 * One blocked by its usage limit (`blockedUntil`) is not chosen at all:
 * new work there would only be refused until the limit lifts. The top-tier
 * model's own weekly limit counts only when the work will run that model
 * (`topTier`), and then its week is projected too, the tighter one binding.
 *
 * Ties go to `preferred` (the configured default), then to the one listed
 * first, so with nothing known at all the configured default stands. Null
 * when none can be chosen: the caller falls back to its default. The one
 * rule for every path that picks an account: the new-session form, a bus
 * child, helm's own calls.
 */
export function chooseProfile(
  profiles: readonly string[],
  limits: readonly ProfileLimit[],
  isReserve: (profile: string) => boolean,
  {
    preferred,
    login = () => "unknown",
    now = Date.now(),
    topTier = false,
    activeByProfile,
    minHeadroom,
  }: ProfileChoice = {},
): ProfilePick | null {
  const order = preferred !== undefined && profiles.includes(preferred)
    ? [preferred, ...profiles.filter((profile) => profile !== preferred)]
    : profiles;
  let best: Standing | null = null;
  let spare: { standing: Standing; resetsAt: number; room: number } | null =
    null;
  for (const profile of order) {
    if (isReserve(profile)) continue;
    const state = login(profile);
    if (state === "signed-out") continue;
    const own = limits.filter((limit) => limit.profile === profile);
    if (blockedUntil(own, now, topTier) !== null) continue;
    const raw = standing(profile, limits, state, now, topTier);
    if (minHeadroom !== undefined && minHeadroom > 0) {
      if (raw.tier === 2) continue;
      if (raw.tier === 3) {
        const remaining = 1 + raw.score;
        if (remaining < minHeadroom) continue;
      } else if (raw.tier === 0) {
        const room = raw.headroom ?? raw.score;
        if (room < minHeadroom) continue;
      }
    }
    const active = Math.max(0, activeByProfile?.[profile] ?? 0);
    const expiring = raw.tier === 0 ? spareOf(own, now) : null;
    if (expiring) {
      const room = spareRoom(expiring.spendable) - active;
      if (
        room > 0 &&
        (!spare || expiring.resetsAt < spare.resetsAt ||
          (expiring.resetsAt === spare.resetsAt && room > spare.room))
      ) {
        spare = {
          standing: {
            ...raw,
            detail: `${shortProfile(profile)}: ~${
              Math.round(expiring.spendable * 100)
            }% spare until ${whenGlance(expiring.resetsAt, now)}`,
          },
          resetsAt: expiring.resetsAt,
          room,
        };
      }
    }
    const each: Standing = active > 0
      ? {
        ...raw,
        score: raw.tier === 1
          ? -active
          : raw.score - active * ACTIVE_TURN_WEIGHT,
      }
      : raw;
    if (!best || byPlacement(each, best) < 0) best = each;
  }
  if (spare) {
    return {
      profile: spare.standing.profile,
      reason: "spare",
      detail: spare.standing.detail,
    };
  }
  if (!best) return null;
  if (best.tier === 1) {
    return { profile: best.profile, reason: "default", detail: null };
  }
  return {
    profile: best.profile,
    reason: "most-headroom",
    detail: best.detail,
  };
}

/**
 * What the new-session form's Profile select says before the account it
 * shows, so it is plain at a glance that helm picked it and why: "Most
 * headroom", or "Default" when it went by the configured default. Nothing
 * once the user chose one by hand, or with only one.
 */
export function pickedProfileLabel(
  chosenByHand: boolean,
  profiles: number,
  reason: PickReason | null,
): string | null {
  if (chosenByHand || profiles < 2) return null;
  return reason === "spare"
    ? "Spare quota"
    : reason === "most-headroom"
    ? "Most headroom"
    : "Default";
}

export type UsageLevel = "ok" | "warn" | "full";

/** Which kind of window a tick on the bar stands for, by its shape. */
export type WindowKind = "five-hour" | "week" | "top-tier";

export function windowKind(window: string): WindowKind {
  if (window === SCOPE_WINDOW) return "top-tier";
  return window.includes("five_hour") ? "five-hour" : "week";
}

/** A window's tag beside the percentage: `5h`, `wk`, or the top-tier mark. */
export const KIND_TAG: Record<WindowKind, string> = {
  "five-hour": "5h",
  week: "wk",
  "top-tier": TOP_TIER_MARK,
};

/**
 * One profile's bar: the primary window (the all-models week) fills it,
 * coloured by how near its limit; every other window is a tick on the same 0
 * to 100 scale, its kind told by its shape. When another window is at 80% or
 * more, the fullest of them is the `flag`: a small tag after the percentage,
 * coloured by its level, that never takes the main number. Null when no
 * window has said how used it is.
 */
export interface UsageBar {
  primary: ProfileLimit;
  /** 0 to 100. */
  fill: number;
  level: UsageLevel;
  kind: WindowKind;
  ticks: { kind: WindowKind; at: number; window: string; level: UsageLevel }[];
  flag:
    | { kind: WindowKind; tag: string; level: UsageLevel; window: string }
    | null;
}

export function usageBar(limits: readonly ProfileLimit[]): UsageBar | null {
  const main = primary(limits);
  if (!main) return null;
  const at = (limit: ProfileLimit) =>
    Math.min(100, Math.max(0, (usedOf(limit) ?? 0) * 100));
  const others = shownLimits(limits)
    .filter((limit) => limit !== main && usedOf(limit) !== null);
  const hot = tightest(
    others.filter((limit) => usageLevel(limit) !== "ok"),
  );
  return {
    primary: main,
    fill: at(main),
    level: usageLevel(main),
    kind: windowKind(main.window),
    ticks: others.map((limit) => ({
      kind: windowKind(limit.window),
      at: at(limit),
      window: limit.window,
      level: usageLevel(limit),
    })),
    flag: hot
      ? {
        kind: windowKind(hot.window),
        tag: KIND_TAG[windowKind(hot.window)],
        level: usageLevel(hot),
        window: hot.window,
      }
      : null,
  };
}

/** Warn from 80%, alarm from 95% or once the provider refuses. */
export function usageLevel(limit: ProfileLimit | null): UsageLevel {
  if (!limit) return "ok";
  const used = usedOf(limit) ?? 0;
  if (used >= 0.95) return "full";
  if (used >= 0.8) return "warn";
  return "ok";
}

/** `~/.claude-second` as `claude-second`; a longer path by its last part. */
export function shortProfile(profile: string): string {
  const last = profile.split("/").filter(Boolean).pop() ?? profile;
  return last.replace(/^\.+/, "") || profile;
}

/** When a window resets, briefly: `7:28 PM` today, `Sun 4 PM` later on. */
export function resetTime(
  resetsAt: number | null,
  now = Date.now(),
): string {
  if (!resetsAt) return "";
  const date = new Date(resetsAt * 1000);
  const hours = (date.getTime() - now) / 3_600_000;
  if (hours <= 0) return "";
  return hours < 20
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { weekday: "short", hour: "numeric" });
}

/**
 * When a window resets, as tightly as can be read at a glance: `3:40p` or
 * `3p` later today, `Thu 9a` on another day. Empty when unknown or past.
 */
export function resetGlance(
  resetsAt: number | null,
  now = Date.now(),
): string {
  if (!resetsAt || resetsAt * 1000 <= now) return "";
  const date = new Date(resetsAt * 1000);
  const hour = date.getHours();
  const suffix = hour < 12 ? "a" : "p";
  const twelve = hour % 12 || 12;
  if (date.toDateString() === new Date(now).toDateString()) {
    const minutes = date.getMinutes();
    return minutes === 0
      ? `${twelve}${suffix}`
      : `${twelve}:${String(minutes).padStart(2, "0")}${suffix}`;
  }
  const day = date.toLocaleDateString("en-US", { weekday: "short" });
  return `${day} ${twelve}${suffix}`;
}

/** A reset this near is one to act on: what is left of the window goes then. */
export const RESET_SOON_MS = 6 * 3_600_000;

/** Whether a window resets within `RESET_SOON_MS`. */
export function resetSoon(resetsAt: number | null, now = Date.now()): boolean {
  if (!resetsAt) return false;
  const left = resetsAt * 1000 - now;
  return left > 0 && left <= RESET_SOON_MS;
}

/**
 * A usage row's reset: `resetGlance`, with `today` said outright for a reset
 * later today, so the soonest stands out by what it shows, not by a day name
 * it lacks.
 */
export function resetRowGlance(
  resetsAt: number | null,
  now = Date.now(),
): string {
  const glance = resetGlance(resetsAt, now);
  if (!glance) return "";
  const today = new Date(resetsAt! * 1000).toDateString() ===
    new Date(now).toDateString();
  return today ? `today ${glance}` : glance;
}

/** When a window resets, in full, for a hover. */
export function resetFull(resetsAt: number | null): string {
  if (!resetsAt) return "";
  return new Date(resetsAt * 1000).toLocaleString([], {
    weekday: "long",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * A mark for each provider, beside its profiles. Each differs from the others
 * and from `TOP_TIER_MARK`, which says something else: Gemini's is a disc in
 * two halves, the twins its name is for.
 */
export const PROVIDER_MARK: Readonly<Record<string, string>> = {
  claude: "✻",
  codex: "◆",
  antigravity: "◐",
};

/** A provider's mark, or its initial when it has none. */
export function providerGlyph(provider: string): string {
  return PROVIDER_MARK[provider] ?? provider.slice(0, 1).toUpperCase();
}

/** One profile's line in the panel. */
export interface ProfileUsage {
  profile: string;
  provider: string | null;
  /**
   * The windows shown, in a fixed order: 5-hour before weekly. One whose
   * reset has passed is shown fresh, at 0% (see `current`).
   */
  limits: ProfileLimit[];
  tightest: ProfileLimit | null;
  /** The window the row's bar, percentage and reset read by (`primary`). */
  primary: ProfileLimit | null;
  login: LoginState;
  /**
   * What the panel says of it: signed out, with what to do; figures; or that
   * no session has reported any yet.
   */
  state: UsageState;
}

export type UsageState = "signed-out" | "figures" | "unused";

/**
 * Signed out comes first, whatever figures were heard before: they are of a
 * login that is gone, and nothing more will come until the human signs in.
 */
export function usageState(
  limits: readonly ProfileLimit[],
  login: LoginState,
): UsageState {
  if (login === "signed-out") return "signed-out";
  return limits.length > 0 ? "figures" : "unused";
}

/**
 * The command that signs a profile in, for the human to run in a terminal:
 * helm never handles a login itself. Each provider's own, as its CLI's help
 * gives it; the profile is named only when it is not the provider's default
 * directory. Null for a provider helm knows no command for.
 */
export function loginCommand(
  provider: string,
  profile: string,
): string | null {
  const dir = shellPath(profile);
  const named = profile !== PROVIDERS[provider as ProviderId]?.configDir;
  switch (provider) {
    case "claude":
      return `${named ? `CLAUDE_CONFIG_DIR=${dir} ` : ""}claude auth login`;
    case "codex":
      return `${named ? `CODEX_HOME=${dir} ` : ""}codex login`;
    case "antigravity":
      return "agy login";
    default:
      return null;
  }
}

/**
 * The email to sign a profile in with: the one it is signed in to now, else
 * the one helm last saw it signed in to, else the config's. Null when none.
 */
export function signInEmail(
  profile: string,
  description: {
    accounts: Readonly<Record<string, { email: string | null }>>;
    signInEmails?: Readonly<Record<string, string>>;
  } | null,
): string | null {
  return description?.accounts[profile]?.email ??
    description?.signInEmails?.[profile] ?? null;
}

/** A path as a shell reads it, `~` still expanded where it leads. */
function shellPath(path: string): string {
  if (/^[\w~./+-]+$/.test(path)) return path;
  const home = path.startsWith("~/") ? '"$HOME"' : "";
  const rest = home ? path.slice(1) : path;
  return `${home}'${rest.replaceAll("'", `'\\''`)}'`;
}

const WINDOW_ORDER = Object.keys(WINDOW_LABEL);

/**
 * Every profile, in a stable order: each provider's profiles as configured,
 * then any profile only the limits name. A row that does not move is easier
 * to find again than one sorted by how used it is; its colour says that.
 */
export function profileUsage(
  providers: readonly { id: string; profiles: readonly string[] }[],
  limits: readonly ProfileLimit[],
  now = Date.now(),
  login: (profile: string) => LoginState = () => "unknown",
): ProfileUsage[] {
  const owner = new Map<string, string>();
  for (const provider of providers) {
    for (const profile of provider.profiles) {
      if (!owner.has(profile)) owner.set(profile, provider.id);
    }
  }
  const names = [
    ...new Set([...owner.keys(), ...limits.map((limit) => limit.profile)]),
  ];
  return names.map((profile) => {
    const own = shownLimits(limits.filter((limit) => limit.profile === profile))
      .map((limit) => current(limit, now))
      .sort((a, b) =>
        WINDOW_ORDER.indexOf(a.window) - WINDOW_ORDER.indexOf(b.window)
      );
    const state = login(profile);
    return {
      profile,
      provider: owner.get(profile) ?? null,
      limits: own,
      tightest: tightest(own),
      primary: primary(own),
      login: state,
      state: usageState(own, state),
    };
  });
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;
const STORE = "helm.usage";

/**
 * How much of the panel shows: one line of summary, a line per profile, or
 * every window. Kept for the browser.
 */
export type UsageLevelShown = "compact" | "rows" | "detail";

/** Whether the panel shows every window, kept for the browser. */
export class UsagePreference {
  #storage: Storage | null;
  level: UsageLevelShown;

  /**
   * `narrow`: whether, with nothing kept, the page is a phone's, where the
   * panel starts as its one line.
   */
  constructor(storage: Storage | null, narrow = false) {
    this.#storage = storage;
    let kept: string | null = null;
    try {
      kept = storage?.getItem(STORE) ?? null;
    } catch {
      // Unreadable: the default.
    }
    // "expanded" and "collapsed" are what an older page kept.
    this.level = kept === "expanded" || kept === "detail"
      ? "detail"
      : kept === "collapsed" || kept === "rows"
      ? "rows"
      : kept === "compact"
      ? "compact"
      : narrow
      ? "compact"
      : "rows";
  }

  get expanded(): boolean {
    return this.level === "detail";
  }

  set(level: UsageLevelShown): void {
    this.level = level;
    try {
      this.#storage?.setItem(STORE, level);
    } catch {
      // Kept for this page only.
    }
  }
}

/** The panel folded to one line: what is worth a glance, and how alarmed. */
export interface UsageSummary {
  /** The everyday profile nearest its weekly limit, with its percent. */
  busiest: { profile: string; percent: number; level: UsageLevel } | null;
  /** How many everyday profiles are signed out. */
  signedOut: number;
}

export function usageSummary(rows: readonly ProfileUsage[]): UsageSummary {
  let busiest: UsageSummary["busiest"] = null;
  let best = -1;
  let signedOut = 0;
  for (const row of rows) {
    if (row.state === "signed-out") {
      signedOut++;
      continue;
    }
    if (row.state !== "figures" || !row.primary) continue;
    const used = usedOf(row.primary);
    if (used === null || used <= best) continue;
    best = used;
    busiest = {
      profile: row.profile,
      percent: row.primary.status === "allowed"
        ? percentOf(row.primary) ?? 0
        : 100,
      level: usageLevel(row.primary),
    };
  }
  return { busiest, signedOut };
}

/** A moment, as tightly as `resetGlance` puts it, or `now` once come. */
export function whenGlance(at: number, now = Date.now()): string {
  return at <= now + 60_000 ? "now" : resetGlance(at / 1000, now);
}

/** A span of time as tightly as it reads: `45m`, `13h`, `1d 13h`. */
export function durationGlance(ms: number): string {
  const minutes = Math.max(Math.round(ms / 60_000), 1);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest === 0 ? `${days}d` : `${days}d ${rest}h`;
}

/** The forecast's one line under the Usage head, and its hover. */
export interface ForecastLine {
  level: "ok" | "warn" | "spare";
  text: string;
  title: string;
}

/**
 * What the forecast says in one line: the provider that runs dry soonest,
 * with when, or that every provider is on track. Null with nothing to go on.
 * `label` names a provider for the page.
 */
export function forecastLine(
  forecasts: readonly ProviderForecast[],
  label: (provider: string) => string,
  now = Date.now(),
): ForecastLine | null {
  if (forecasts.length === 0) return null;
  // Lead with how long until it runs dry, then when it is back: a bare
  // "Sat 3a–Tue 2p" read as "dry sometime between Sat and Tue".
  const short = (gap: Gap) => {
    const dry = gap.start <= now + 60_000
      ? "dry now"
      : `dry in ${durationGlance(gap.start - now)}`;
    return gap.end === null ? dry : `${dry} · back ${whenGlance(gap.end, now)}`;
  };
  const full = (gap: Gap) => {
    const out = gap.start <= now + 60_000
      ? "is out now"
      : `runs out ${resetFull(gap.start / 1000)}, in ` +
        durationGlance(gap.start - now);
    return gap.end === null
      ? `${out}, and stays out past the week projected`
      : `${out}; back when a weekly window resets ${
        resetFull(gap.end / 1000)
      }, ~${durationGlance(gap.end - Math.max(gap.start, now))} without it`;
  };
  const details = forecasts.map((forecast) => {
    const pace = Math.round(forecast.demand * 24 * 100);
    const accounts = forecast.accounts === 1
      ? "1 account"
      : `${forecast.accounts} accounts`;
    const outlook = forecast.gap
      ? `At that pace it ${full(forecast.gap)}.`
      : "Lasts to its resets.";
    return `${label(forecast.provider)}: ~${pace}% of an account a day ` +
      `across ${accounts}. ${outlook}`;
  });
  const title = [
    ...details,
    "",
    "At the pace of the last day, weekly windows only; reserve accounts " +
    "and credits not counted.",
  ].join("\n");
  const first = forecasts.filter((forecast) => forecast.gap)
    .sort((a, b) => a.gap!.start - b.gap!.start)[0];
  if (!first) return { level: "ok", text: "On track", title };
  return {
    level: "warn",
    text: `${label(first.provider)} ${short(first.gap!)}`,
    title,
  };
}

/**
 * Spare quota in one line: the account whose spare window resets soonest,
 * with how much of it may be spent and until when, and every spare account
 * in the hover (docs/spare-quota.md). Null when none has a run's worth.
 * `name` names a profile for the page.
 */
export function spareLine(
  limits: readonly ProfileLimit[],
  name: (profile: string) => string,
  now = Date.now(),
): { text: string; title: string } | null {
  const spares = [...new Set(limits.map((limit) => limit.profile))]
    .flatMap((profile) => {
      const spare = spareOf(
        limits.filter((limit) => limit.profile === profile),
        now,
      );
      return spare ? [spare] : [];
    })
    .sort((a, b) => a.resetsAt - b.resetsAt);
  if (spares.length === 0) return null;
  const say = (spare: Spare) =>
    `${name(spare.profile)} ~${Math.round(spare.spendable * 100)}% spare ` +
    `until ${whenGlance(spare.resetsAt, now)}`;
  return {
    text: say(spares[0]),
    title: [
      ...spares.map((spare) =>
        `${say(spare)} (${
          spare.window === "five_hour" ? "5-hour window" : "week"
        })`
      ),
      "",
      "Spare: what would go unused at the reset even if you came in now " +
      "with your busiest stretch of work.",
    ].join("\n"),
  };
}

/** One session in an account's resume queue, as the Usage panel lists it. */
export interface ResumeRow {
  id: string;
  title: string;
  /** Due, but held in the queue: why, if the account holds it. */
  queued: { position: number; held: string | null } | null;
  /** The resume ranker's line of reason for its place, if it gave one. */
  reason: string | null;
}

/**
 * An account's sessions a usage limit paused, in the order they resume,
 * and the line that heads them: "Resuming at 12:03p · 5 sessions", or
 * "Resuming · 3 queued" once they are due. Null when none is paused there.
 */
export function resumeQueue(
  sessions: Iterable<
    {
      id: string;
      title: string | null;
      archived?: boolean;
      wait?: {
        limit?: {
          profile: string;
          resumesAt: string;
          place?: number;
          queued?: { position: number; held: string | null };
          rank?: { reason: string | null; byHand: boolean };
        };
      };
    }
  >,
  profile: string,
  now = Date.now(),
): {
  head: string;
  held: boolean;
  /** The order is the resume ranker's, not the user's by hand. */
  ranked: boolean;
  rows: ResumeRow[];
} | null {
  const paused = [...sessions].filter((session) =>
    !session.archived && session.wait?.limit?.profile === profile
  ).sort((a, b) =>
    (a.wait!.limit!.place ?? Infinity) - (b.wait!.limit!.place ?? Infinity)
  );
  if (paused.length === 0) return null;
  const queued = paused.filter((session) => session.wait!.limit!.queued);
  const first = paused.map((session) => session.wait!.limit!.resumesAt)
    .sort()[0];
  const count = `${paused.length} session${paused.length === 1 ? "" : "s"}`;
  const head = queued.length > 0
    ? `Resuming · ${queued.length} queued`
    : Date.parse(first) > now
    ? `Resuming at ${resetGlance(Date.parse(first) / 1000, now)} · ${count}`
    : `Resuming · ${count}`;
  return {
    head,
    held: queued.some((session) => session.wait!.limit!.queued!.held),
    ranked: paused.some((session) =>
      session.wait!.limit!.rank && !session.wait!.limit!.rank.byHand
    ),
    rows: paused.map((session) => ({
      id: session.id,
      title: session.title ?? "Untitled",
      queued: session.wait!.limit!.queued ?? null,
      reason: session.wait!.limit!.rank?.reason ?? null,
    })),
  };
}

// Usage-limit resets (docs/limit-resets.md)

/** A reset that expires this soon is worth a nudge: use it or lose it. */
export const RESET_EXPIRES_SOON_MS = 3 * 86_400_000;

/** A span, briefly: `40m`, `5h`, `2d 3h`. */
export function spanText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const rest = hours % 24;
  return `${Math.floor(hours / 24)}d${rest ? ` ${rest}h` : ""}`;
}

/** When an offer expires, for its row: `expires Jan 22`, `expires in 5h`. */
export function resetExpiry(
  offer: Pick<ResetOffer, "expiresAt">,
  now = Date.now(),
): string {
  if (!offer.expiresAt) return "";
  const at = Date.parse(offer.expiresAt);
  if (at <= now) return "expired";
  if (at - now <= 86_400_000) return `expires in ${spanText(at - now)}`;
  return `expires ${
    new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" })
  }`;
}

/** Whether any of an account's resets expires within `RESET_EXPIRES_SOON_MS`. */
export function resetsExpireSoon(
  resets: Pick<ProfileResets, "offers">,
  now = Date.now(),
): boolean {
  return resets.offers.some((offer) => {
    if (!offer.expiresAt) return false;
    const left = Date.parse(offer.expiresAt) - now;
    return left > 0 && left <= RESET_EXPIRES_SOON_MS;
  });
}

/** An offer in a line: `Full reset · expires Jan 22`, `weekly ×2`. */
export function resetOfferLine(offer: ResetOffer, now = Date.now()): string {
  return [
    `${offer.label}${offer.count > 1 ? ` ×${offer.count}` : ""}`,
    resetExpiry(offer, now),
    offer.pending ? "being used" : "",
    offer.blocked ? `can't be used: ${offer.blocked}` : "",
  ].filter(Boolean).join(" · ");
}

/**
 * The mark on an account's usage row while it holds resets: how many, and
 * in its hover what they are. Null with none.
 */
export function resetsBadge(
  resets: ProfileResets | null | undefined,
  now = Date.now(),
): { text: string; title: string; soon: boolean } | null {
  if (!resets || resets.available <= 0) return null;
  const many = resets.available === 1 ? "reset" : "resets";
  return {
    text: `↺${resets.available}`,
    title: [
      `${resets.available} usage-limit ${many} to use:`,
      ...resets.offers.map((offer) => `  ${resetOfferLine(offer, now)}`),
      "Open the account to use one.",
    ].join("\n"),
    soon: resetsExpireSoon(resets, now),
  };
}

/**
 * What the user should weigh before spending a reset, a line each: when the
 * limit lifts by itself (a reset that saves 40 minutes is rarely worth one
 * that lasts a month), each window as it stands, and what is left after.
 */
export function resetConfirmLines(
  offer: ResetOffer,
  resets: Pick<ProfileResets, "available">,
  limits: readonly ProfileLimit[],
  now = Date.now(),
): string[] {
  const blocked = blockedUntil(limits, now);
  const expiry = resetExpiry(offer, now);
  const left = resets.available - 1;
  return [
    blocked === null
      ? "This account is not at a limit now: a reset would refill limits " +
        "that still have room."
      : `The limit lifts by itself in ${spanText(blocked - now)}: a reset ` +
        "saves that wait.",
    ...limits.filter((limit) =>
      limit.window in WINDOW_LABEL && percentOf(limit) !== null
    ).map((limit) => {
      const reset = resetTime(limit.resetsAt, now);
      return `${shortWindowLabel(limit.window)}: ${percentOf(limit)}% used${
        reset ? `, resets ${reset}` : ""
      }`;
    }),
    `${offer.label}${expiry ? ` (${expiry})` : ""}: ${
      left > 0 ? `${left} left after this` : "the last one"
    }. It cannot be undone.`,
  ];
}

/**
 * How to use a reset where helm cannot: the provider's own CLI on that
 * profile, and what to do in it. Null where helm spends it itself.
 */
export function resetCommand(
  provider: string,
  profile: string,
): { command: string; then: string } | null {
  const dir = shellPath(profile);
  const named = profile !== PROVIDERS[provider as ProviderId]?.configDir;
  switch (provider) {
    case "claude":
      return {
        command: `${named ? `CLAUDE_CONFIG_DIR=${dir} ` : ""}claude`,
        then: "then type /limit-reset",
      };
    case "antigravity":
      return {
        command: "agy",
        then: "then type /usage and use Reset now under Banked Resets",
      };
    default:
      return null;
  }
}

/** What a spend came to, in words, for the account's row. */
export function resetSpendLine(
  last: NonNullable<ProfileResets["last"]>,
  now = Date.now(),
): string {
  const since = Math.max(0, now - Date.parse(last.at));
  const ago = since < 60_000 ? "just now" : `${spanText(since)} ago`;
  const what = last.label ?? "A reset";
  switch (last.outcome) {
    case "reset":
      return `${what} used ${ago}: limits refilled.`;
    case "nothingToReset":
      return `${what} was not used ${ago}: nothing to reset.`;
    case "noCredit":
    case "alreadyRedeemed":
      return `${what} was already gone ${ago}.`;
    default:
      return `${what}: the provider did not answer ${ago}. Refresh ` +
        "to see whether it was used.";
  }
}
