/**
 * The spare-quota offer (docs/spare-quota.md, §3½): when an everyday account
 * has a real share of its window spare, early enough to use it, helm puts
 * one line in Needs you that opens a set of dreams pre-picked to fit the
 * budget. The user's "Start these" starts one session per ticked dream,
 * pinned to that account. Pure: when to offer, what it costs, what to pick.
 */

import type { DatabaseSync } from "node:sqlite";
import { type Dream, type DreamSize, isAccepted } from "./dreams.ts";
import type { SpareRun } from "./spare-run.ts";
import {
  type Spare,
  SPARE_DEFAULTS,
  spareOf,
  type SpareSettings,
  type SpareWindow,
} from "./spare.ts";
import type { ProfileLimit } from "./types.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** An offer first appears only with this long left before the cutoff. */
export const OFFER_LEAD_MS = 2 * HOUR;
/** Once shown, it stays until the cutoff is this near: an S no longer fits. */
export const OFFER_HOLD_MS = HOUR;
/** "Not now" holds at least this long, past the window's reset if later. */
export const OFFER_SNOOZE_MS = 12 * HOUR;
/** At most this many sessions start from one offer. */
export const OFFER_MAX_ITEMS = 6;

/** Units of work per size, from the default costs' ratios. */
export const SIZE_UNITS: Record<DreamSize, number> = { S: 1, M: 2.5, L: 6 };

/** An item's default cost, as a share of the window, with no history. */
export const DEFAULT_COST: Record<SpareWindow, Record<DreamSize, number>> = {
  seven_day: { S: 0.03, M: 0.08, L: 0.20 },
  // An L is never offered on a 5-hour window.
  five_hour: { S: 0.15, M: 0.40, L: Infinity },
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
  if (window === "five_hour" && size === "L") return Infinity;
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
 * Whether an account's spare leaves time for an offer: two hours before
 * the cutoff to first show it, or, once shown (`shown`), one.
 */
export function offerWorthy(
  spare: Spare,
  now: number,
  shown: boolean,
): boolean {
  return spare.cutoff - now >= (shown ? OFFER_HOLD_MS : OFFER_LEAD_MS);
}

/**
 * The spare an offer is made on: the week's when it qualifies (the week is
 * where a reset strands the most, and its percent is the one the user
 * reads), else the 5-hour window's. `shown(window)`: offered already.
 */
export function offerSpare(
  limits: readonly (ProfileLimit & { spendable?: number | null })[],
  now: number,
  shown: (spare: Spare) => boolean,
  settings: SpareSettings = SPARE_DEFAULTS,
): Spare | null {
  for (const window of ["seven_day", "five_hour"] as const) {
    const spare = spareOf(
      limits.filter((limit) => limit.window === window),
      now,
      settings,
    );
    if (spare && offerWorthy(spare, now, shown(spare))) return spare;
  }
  return null;
}

/** The key an offer is shown, snoozed and started under. */
export function offerKey(spare: Pick<Spare, "profile" | "window">): string {
  return `${spare.profile}|${spare.window}`;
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
    if (SIZE_TIME_MS[size] > left || costOf(dream, spare.window, unit) > 1) {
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
      accepted: isAccepted(dream),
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

/**
 * The user's word on offers, kept in `spare_offer_holds`: "Not now" on an
 * account's window until a time, and "Don't offer" for an account.
 */
export class OfferHolds {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS spare_offer_holds (
      key TEXT PRIMARY KEY,
      until INTEGER,
      set_at INTEGER NOT NULL
    )`);
  }

  /** Not now: no offer under `key` until `until`. */
  snooze(key: string, until: number, at: number): void {
    this.db.prepare(
      `INSERT INTO spare_offer_holds (key, until, set_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET until = excluded.until,
         set_at = excluded.set_at`,
    ).run(key, until, at);
  }

  /** Don't offer for an account, or offer again. */
  never(profile: string, on: boolean, at: number): void {
    if (on) {
      this.db.prepare(
        `INSERT INTO spare_offer_holds (key, until, set_at) VALUES (?, NULL, ?)
         ON CONFLICT (key) DO UPDATE SET until = NULL, set_at = excluded.set_at`,
      ).run(`never|${profile}`, at);
    } else {
      this.db.prepare("DELETE FROM spare_offer_holds WHERE key = ?").run(
        `never|${profile}`,
      );
    }
  }

  /** Accounts the user said not to offer for. */
  nevers(): string[] {
    return this.db.prepare(
      "SELECT key FROM spare_offer_holds WHERE key LIKE 'never|%'",
    ).all().map((row) => String(row.key).slice("never|".length));
  }

  /** Whether an offer under `key` is held now. */
  held(key: string, profile: string, now: number): boolean {
    if (this.nevers().includes(profile)) return true;
    const row = this.db.prepare(
      "SELECT until FROM spare_offer_holds WHERE key = ?",
    ).get(key);
    return row !== undefined && Number(row.until) > now;
  }
}

/** The brief of one session an offer starts, for one dream. */
export function memberBrief(
  dream: Dream,
  offer: Pick<SpareOffer, "profile" | "window" | "cutoff">,
  keepGoing: boolean,
  providerLabel: string,
  clock: (ms: number) => string,
): string {
  const window = offer.window === "five_hour" ? "5-hour window" : "week";
  const accepted = isAccepted(dream);
  return `# ${dream.title}

The user started you from a spare-quota offer: their ${providerLabel}
account ${offer.profile} had quota in its ${window} that would otherwise go
unused, and they picked this dream from their backlog for it. You run on
that account; so does anything you start. A few other sessions work on
other dreams beside you, as a team.

${
    keepGoing
      ? `The user asked you to keep going after ${
        clock(offer.cutoff)
      }: from then on you are an ordinary session.`
      : `This is bonus work only: helm tells you to wrap up shortly before ${
        clock(offer.cutoff)
      } and stops you then. Leave things so the next run can pick up.`
  }

## The dream

${dream.kind}, size ${dream.size}, in ${dream.repo}
${dream.body ? `\n${dream.body}\n` : ""}${
    dream.note ? `\nWhere an earlier run got to: ${dream.note}\n` : ""
  }${dream.pr ? `\nLeft at: ${dream.pr}\n` : ""}
## How to work

- ${
    dream.risk === "safe"
      ? dream.kind === "build"
        ? "Build it to a pull request: commit, rebase on origin's main, run " +
          "the checks, push, and open the PR with the usual body."
        : "Do it, and write up what you found."
      : 'This one is "ask first": write only its design, a doc or a ' +
        "pitch for the user. No code."
  }
- ${
    accepted
      ? "The user accepted it: it may land by the repo's usual rules " +
        "(its CLAUDE.md, checks green), and nothing further."
      : "The user has not accepted it yet: stop at the open pull request. " +
        "helm refuses `gh pr merge` for it."
  }
- Record where it got to with update_dream (id ${dream.id}): "ready" with
  the PR's link, or "open" with a note if it is not finished.
- helm may tell you the team's pace against the account's quota: ahead
  means finish what you have and start nothing new; behind means there is
  room to do the item properly.
- Follow-ups you find go to propose_dream. End with a short report.
`;
}

/** `~/.claude-third` as `claude-third`, as the page names an account. */
export function accountName(profile: string): string {
  const last = profile.split("/").filter(Boolean).pop() ?? profile;
  return last.replace(/^\.+/, "") || profile;
}
