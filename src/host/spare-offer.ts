/**
 * The spare-quota offer (docs/spare-quota.md, §3½): when an everyday account
 * has a real share of its window spare, early enough to use it, helm puts
 * one line in Needs you that opens a set of dreams pre-picked to fit the
 * budget. The user's "Start these" starts one session per ticked dream,
 * pinned to that account. Pure: when to offer, what it costs, what to pick.
 */

import type { Dream, DreamSize } from "./dreams.ts";
import type { SpareRun } from "./spare-run.ts";
import type { Spare, SpareWindow } from "./spare.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Less spendable than this is not worth interrupting the user for. */
export const OFFER_MIN_SPEND = 0.15;
/** An offer first appears only with this long left before the cutoff. */
export const OFFER_LEAD_MS = 2 * HOUR;
/** Once shown, it stays until the cutoff is this near. */
export const OFFER_HOLD_MS = 45 * MINUTE;
/** "Not now" holds at least this long, past the window's reset if later. */
export const OFFER_SNOOZE_MS = 12 * HOUR;
/** At most this many sessions start from one offer. */
export const OFFER_MAX_ITEMS = 6;

/** Units of work per size, from the default costs' ratios. */
export const SIZE_UNITS: Record<DreamSize, number> = { S: 1, M: 2.5, L: 6 };

/** An item's default cost, as a share of the window, with no history. */
export const DEFAULT_COST: Record<SpareWindow, Record<DreamSize, number>> = {
  seven_day: { S: 0.03, M: 0.08, L: 0.20 },
  five_hour: { S: 0.15, M: 0.40, L: 1.0 },
};

/** How long before the cutoff an item of a size needs to be started. */
export const SIZE_TIME_MS: Record<DreamSize, number> = {
  S: 1 * HOUR,
  M: 2 * HOUR,
  L: 4 * HOUR,
};

/** Past runs needed before history replaces the defaults. */
const LEAST_RUNS = 3;

/**
 * What one unit of work costs on a provider's window, from its past runs:
 * the median of each run's use per unit of what it touched. Null with
 * fewer than three ended runs with figures.
 */
export function unitCost(
  runs: readonly SpareRun[],
  provider: string,
  window: SpareWindow,
): number | null {
  const each = runs.flatMap((run) => {
    if (
      run.provider !== provider || run.window !== window ||
      run.endedAt === null || run.startUtilization === null ||
      run.endUtilization === null || !run.items?.length
    ) return [];
    const units = run.items.reduce(
      (sum, item) => sum + (SIZE_UNITS[item.size as DreamSize] ?? 1),
      0,
    );
    const used = Math.max(0, run.endUtilization - run.startUtilization);
    return [used / units];
  }).sort((a, b) => a - b);
  if (each.length < LEAST_RUNS) return null;
  const middle = Math.floor(each.length / 2);
  return each.length % 2 === 1
    ? each[middle]
    : (each[middle - 1] + each[middle]) / 2;
}

/** An item's estimated cost, a share of the window. */
export function costOf(
  dream: Pick<Dream, "size" | "status">,
  window: SpareWindow,
  unit: number | null,
): number {
  // Left at a PR, it only lands: as small as anything is.
  const size: DreamSize = dream.status === "ready" ? "S" : dream.size;
  return unit === null ? DEFAULT_COST[window][size] : unit * SIZE_UNITS[size];
}

/** One dream as an offer shows it. */
export interface OfferItem {
  id: string;
  title: string;
  repo: string;
  kind: string;
  size: DreamSize;
  risk: string;
  accepted: boolean;
  /** Left at a PR, to land. */
  ready: boolean;
  /** Estimated share of the window. */
  cost: number;
}

/** An offer for one account, as the page draws it. */
export interface SpareOffer {
  profile: string;
  provider: string;
  window: SpareWindow;
  /** Fraction of the window spendable now. */
  spendable: number;
  /** Milliseconds. */
  resetsAt: number;
  cutoff: number;
  /** Pre-ticked: they fit the budget and the time, in the backlog's order. */
  picks: OfferItem[];
  /** The rest the account could take, unticked, in order. */
  more: OfferItem[];
  /** With no picks: why nothing fits. */
  empty: string | null;
}

/**
 * Whether an account's spare is worth an offer now: enough spendable, and
 * time enough before the cutoff. `shown`: it was offered already for this
 * window, so it holds until the cutoff is nearer.
 */
export function offerWorthy(
  spare: Spare,
  now: number,
  shown: boolean,
): boolean {
  const left = spare.cutoff - now;
  return spare.spendable >= OFFER_MIN_SPEND &&
    left >= (shown ? OFFER_HOLD_MS : OFFER_LEAD_MS);
}

/** When the user's "Not now" ends. */
export function snoozeUntil(spare: Pick<Spare, "resetsAt">, now: number) {
  return Math.max(spare.resetsAt, now + OFFER_SNOOZE_MS);
}

/**
 * The offer's items: `candidates` are the dreams the account may take, in
 * the backlog's order. Each is picked, in order, if it fits what is left of
 * the budget and the time to the cutoff, up to `OFFER_MAX_ITEMS`; the rest
 * that fit the time are offered as more. `whyNone` says why there are no
 * candidates, when there are none.
 */
export function offerOf(
  spare: Spare,
  provider: string,
  candidates: readonly Dream[],
  runs: readonly SpareRun[],
  now: number,
  whyNone: string,
): SpareOffer {
  const unit = unitCost(runs, provider, spare.window);
  const left = spare.cutoff - now;
  const picks: OfferItem[] = [];
  const more: OfferItem[] = [];
  let budget = spare.spendable;
  let late = 0;
  for (const dream of candidates) {
    const size: DreamSize = dream.status === "ready" ? "S" : dream.size;
    if (SIZE_TIME_MS[size] > left) {
      late++;
      continue;
    }
    const item: OfferItem = {
      id: dream.id,
      title: dream.title,
      repo: dream.repo,
      kind: dream.kind,
      size: dream.size,
      risk: dream.risk,
      accepted: dream.accepted ?? dream.source === "user",
      ready: dream.status === "ready",
      cost: costOf(dream, spare.window, unit),
    };
    if (picks.length < OFFER_MAX_ITEMS && item.cost <= budget + 1e-9) {
      picks.push(item);
      budget -= item.cost;
    } else more.push(item);
  }
  const empty = picks.length > 0
    ? null
    : candidates.length === 0
    ? whyNone
    : late === candidates.length
    ? "Every dream it could take needs more time than is left before " +
      "the cutoff."
    : "No dream it could take fits the budget on its own; tick one below " +
      "to start it anyway.";
  return {
    profile: spare.profile,
    provider,
    window: spare.window,
    spendable: spare.spendable,
    resetsAt: spare.resetsAt,
    cutoff: spare.cutoff,
    picks,
    more,
    empty,
  };
}

/** The Needs you line for an offer. */
export function offerLine(
  offer: Pick<SpareOffer, "picks" | "spendable">,
  name: string,
  until: string,
): string {
  const count = offer.picks.length;
  return `Spare quota: ${name} · ~${
    Math.round(offer.spendable * 100)
  }% until ${until} · ${
    count === 0
      ? "nothing fits"
      : `${count} suggestion${count === 1 ? "" : "s"}`
  }`;
}
