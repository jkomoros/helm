/**
 * How the usage panel at the foot of the rail reads a profile's limits: which
 * window binds tightest, what it is called in little room, how alarmed to be.
 * Pure, so it is tested apart from the page.
 */

import type { ProfileLimit } from "../host/types.ts";

/** The windows the page shows, by their full names. Others are left out. */
export const WINDOW_LABEL: Record<string, string> = {
  five_hour: "5-hour",
  seven_day: "Weekly",
  seven_day_opus: "Weekly Opus",
  seven_day_sonnet: "Weekly Sonnet",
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
): number | null {
  let load: number | null = null;
  for (const limit of shownLimits(limits)) {
    const used = usedOf(current(limit, now));
    if (used === null) continue;
    load = Math.max(load ?? 0, used);
  }
  return load;
}

/**
 * Below this a profile is known to have room, and is chosen before one helm
 * knows nothing of; from it on (where the panel turns to warn), after.
 */
export const ROOMY = 0.8;

/**
 * The profile a new session starts on when none is chosen: of `profiles`,
 * not the reserve ones, the least used by its tightest window still running.
 * One helm has heard nothing of comes after any known to be under `ROOMY`
 * and before any known to be over: it may be fresh, or used elsewhere, or
 * signed out. Ties go to `preferred` (the configured default), then to the
 * one listed first, so with no figures at all the configured default stands.
 * Null when every one is in reserve: the caller falls back to its default.
 */
export function leastUsedProfile(
  profiles: readonly string[],
  limits: readonly ProfileLimit[],
  isReserve: (profile: string) => boolean,
  preferred?: string,
  now = Date.now(),
): string | null {
  const rank = (load: number | null): [number, number] =>
    load === null ? [1, 0] : load < ROOMY ? [0, load] : [2, load];
  let best: { profile: string; rank: [number, number] } | null = null;
  const order = preferred !== undefined && profiles.includes(preferred)
    ? [preferred, ...profiles.filter((profile) => profile !== preferred)]
    : profiles;
  for (const profile of order) {
    if (isReserve(profile)) continue;
    const own = limits.filter((limit) => limit.profile === profile);
    const mine = rank(profileLoad(own, now));
    if (
      !best || mine[0] < best.rank[0] ||
      (mine[0] === best.rank[0] && mine[1] < best.rank[1])
    ) {
      best = { profile, rank: mine };
    }
  }
  return best?.profile ?? null;
}

export type UsageLevel = "ok" | "warn" | "full";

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
    return {
      profile,
      provider: owner.get(profile) ?? null,
      limits: own,
      tightest: tightest(own),
    };
  });
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;
const STORE = "helm.usage";

/** Whether the panel shows every window, kept for the browser. */
export class UsagePreference {
  #storage: Storage | null;
  expanded = false;

  constructor(storage: Storage | null) {
    this.#storage = storage;
    try {
      this.expanded = storage?.getItem(STORE) === "expanded";
    } catch {
      // Unreadable: collapsed.
    }
  }

  set(expanded: boolean): void {
    this.expanded = expanded;
    try {
      this.#storage?.setItem(STORE, expanded ? "expanded" : "collapsed");
    } catch {
      // Kept for this page only.
    }
  }
}
