/**
 * How the usage panel at the foot of the rail reads a profile's limits: which
 * window binds tightest, what it is called in little room, how alarmed to be.
 * Pure, so it is tested apart from the page.
 */

import { PROVIDERS } from "../host/providers.ts";
import type { Gap, ProviderForecast } from "../host/forecast.ts";
import { type Spare, spareOf } from "../host/spare.ts";
import { SCOPE_WINDOW } from "../host/usage-scope.ts";
import { TOP_TIER_MARK } from "./top-tier.ts";
import type { ProfileLimit, ProviderId } from "../host/types.ts";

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
): number | null {
  let load: number | null = null;
  for (const limit of shownLimits(limits)) {
    // One model's own limit: a session on any other model is not held to it.
    if (limit.window === SCOPE_WINDOW) continue;
    const used = usedOf(current(limit, now));
    if (used === null) continue;
    load = Math.max(load ?? 0, used);
  }
  return load;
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
 * Below this a profile is known to have room, and is chosen before one helm
 * knows nothing of; from it on (where the panel turns to warn), after.
 */
export const ROOMY = 0.8;

export interface ProfileChoice {
  /** The configured default, which wins ties. */
  preferred?: string;
  /** Left out, every profile's login is unknown. */
  login?: (profile: string) => LoginState;
  now?: number;
}

/**
 * The profile a new session starts on when none is chosen: of `profiles`,
 * not the reserve ones and not one signed out, the one with the most room by
 * its tightest window still running. One signed in that helm has no figures
 * for has very likely not been used, so it counts as 0%. One helm knows
 * nothing of, neither figures nor login, comes after any known to be under
 * `ROOMY` and before any known to be over: it may be fresh, or used
 * elsewhere, or signed out. Ties go to `preferred` (the configured default),
 * then to the one listed first, so with nothing known at all the configured
 * default stands. Null when none can be chosen: the caller falls back to its
 * default.
 */
export function leastUsedProfile(
  profiles: readonly string[],
  limits: readonly ProfileLimit[],
  isReserve: (profile: string) => boolean,
  { preferred, login = () => "unknown", now = Date.now() }: ProfileChoice = {},
): string | null {
  const rank = (load: number | null): [number, number] =>
    load === null ? [1, 0] : load < ROOMY ? [0, load] : [2, load];
  let best: { profile: string; rank: [number, number] } | null = null;
  const order = preferred !== undefined && profiles.includes(preferred)
    ? [preferred, ...profiles.filter((profile) => profile !== preferred)]
    : profiles;
  for (const profile of order) {
    if (isReserve(profile)) continue;
    const state = login(profile);
    if (state === "signed-out") continue;
    const own = limits.filter((limit) => limit.profile === profile);
    const load = profileLoad(own, now) ??
      (state === "signed-in" ? 0 : null);
    const mine = rank(load);
    if (
      !best || mine[0] < best.rank[0] ||
      (mine[0] === best.rank[0] && mine[1] < best.rank[1])
    ) {
      best = { profile, rank: mine };
    }
  }
  return best?.profile ?? null;
}

/**
 * What the new-session form's Profile select says before the account it
 * shows, so it is plain at a glance that helm picked it: "Least used" when
 * helm knows how used it is, "Default" when it went by the configured
 * default. Nothing once the user chose one by hand, or with only one.
 */
export function pickedProfileLabel(
  chosenByHand: boolean,
  profiles: number,
  knownLeastUsed: boolean,
): string | null {
  if (chosenByHand || profiles < 2) return null;
  return knownLeastUsed ? "Least used" : "Default";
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
  const span = (gap: Gap) =>
    gap.end === null
      ? `from ${whenGlance(gap.start, now)}`
      : `${whenGlance(gap.start, now)}–${whenGlance(gap.end, now)}`;
  const hours = (gap: Gap) =>
    gap.end === null
      ? ""
      : ` (${Math.round((gap.end - gap.start) / 3_600_000)}h)`;
  const details = forecasts.map((forecast) => {
    const pace = Math.round(forecast.demand * 24 * 100);
    const accounts = forecast.accounts === 1
      ? "1 account"
      : `${forecast.accounts} accounts`;
    const outlook = forecast.gap
      ? `all out ${span(forecast.gap)}${hours(forecast.gap)}`
      : "lasts to its resets";
    return `${label(forecast.provider)}: ~${pace}% of an account a day ` +
      `across ${accounts}; ${outlook}`;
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
    text: `⚠ ${label(first.provider)} dry ${span(first.gap!)}`,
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
    text: `✦ ${say(spares[0])}`,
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
