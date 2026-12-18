/**
 * Quota spend (24h) (docs/spend.md): which sessions and families spent each
 * provider's quota over the last day, what started the turns that spent it,
 * and the few patterns that look like waste. Pure: the host reads the log
 * and the usage samples, and this adds them up.
 *
 * Spend is weighted tokens (`burnOf`, as the coordinator meters it). A
 * profile's measured climb in its weekly window over the same span is shared
 * out among the sessions on it in proportion to what they spent, so a row
 * can say "~6% of a week" in the provider's own measure.
 */

import { burnOf } from "./coordinator.ts";
import { fromHuman } from "./bus.ts";
import { isRecord } from "./json-rpc.ts";
import type { LimitSample, ProviderId } from "./types.ts";

/** What set a turn going. */
export type Starter = "you" | "agent" | "restart" | "wake" | "dream" | "helm";

export const STARTERS: readonly Starter[] = [
  "you",
  "agent",
  "restart",
  "wake",
  "dream",
  "helm",
];

/** The log kinds that start a turn, read to tell what started one. */
export const STARTER_KINDS = [
  "helm.prompt",
  "helm.resumed",
  "helm.bus.delivered",
  "helm.wait-end",
];

/** A permission request, counted to see one asked again and again. */
export const HELD_KIND = "helm.held_act";

/** How long a look back the view takes: a day, as the forecast's rate. */
export const BURN_SPAN_MS = 24 * 3_600_000;

/** What started the turn an event of these kinds begins; null for others. */
export function starterOf(kind: string, native: unknown): Starter | null {
  switch (kind) {
    case "helm.resumed":
      return "restart";
    case "helm.bus.delivered":
      return "agent";
    case "helm.wait-end":
      return "wake";
    case "helm.prompt": {
      if (!isRecord(native)) return "helm";
      if (fromHuman(native.issuedBy, native.origin)) return "you";
      const reason = isRecord(native.origin) ? native.origin.reason : null;
      if (reason === "wake") return "wake";
      if (reason === "resume") return "restart";
      if (reason === "spare-quota") return "dream";
      return "helm";
    }
  }
  return null;
}

/** One session's spend over the span, as the host tallied it from its log. */
export interface SessionTally {
  sessionId: string;
  /** Weighted tokens, by what started the turn they were spent in. */
  byStarter: Partial<Record<Starter, number>>;
  /** The most times one permission request was asked in the span. */
  reasked: number;
  /** What it asked that often: the request's title. */
  reaskedWhat?: string;
}

/** A tally of one session's events, oldest first. */
export class TallyBuilder {
  #starter: Starter;
  #byStarter: Partial<Record<Starter, number>> = {};
  #seen = new Set<string>();
  #asked = new Map<string, { count: number; what: string }>();

  constructor(
    readonly sessionId: string,
    readonly provider: ProviderId,
    /** What started the turn under way as the span began. */
    starter: Starter | null,
  ) {
    this.#starter = starter ?? "helm";
  }

  add(kind: string, native: unknown, text?: string | null): void {
    const starter = starterOf(kind, native);
    if (starter) {
      this.#starter = starter;
      return;
    }
    if (kind === HELD_KIND) {
      const act = isRecord(native) && isRecord(native.heldAct)
        ? native.heldAct
        : null;
      const digest = act && typeof act.digest === "string" ? act.digest : null;
      if (!digest) return;
      const had = this.#asked.get(digest);
      this.#asked.set(digest, {
        count: (had?.count ?? 0) + 1,
        what: clip(text ?? String(act?.toolName ?? "a permission")),
      });
      return;
    }
    const { burn, messageId } = burnOf(this.provider, kind, native);
    if (burn <= 0) return;
    if (messageId !== undefined) {
      if (this.#seen.has(messageId)) return;
      this.#seen.add(messageId);
    }
    this.#byStarter[this.#starter] = (this.#byStarter[this.#starter] ?? 0) +
      burn;
  }

  build(): SessionTally {
    let reasked = 0;
    let reaskedWhat: string | undefined;
    for (const { count, what } of this.#asked.values()) {
      if (count > reasked) {
        reasked = count;
        reaskedWhat = what;
      }
    }
    return {
      sessionId: this.sessionId,
      byStarter: this.#byStarter,
      reasked,
      ...(reaskedWhat ? { reaskedWhat } : {}),
    };
  }
}

/** What the report needs of a session. */
export interface BurnSession {
  id: string;
  title: string;
  provider: ProviderId;
  profile: string;
  model: string | null;
  parentId: string | null;
  status: string;
  archived: boolean;
}

/** A session or a family, as the view lists it. */
export interface BurnRow {
  /** The session; for a family, its root. */
  sessionId: string;
  title: string;
  /** Weighted tokens. */
  burn: number;
  /** Of the provider's metered spend, 0 to 1. */
  share: number;
  /** Of one account's week, 0 to 1; null where the climb is not known. */
  week: number | null;
  byStarter: Partial<Record<Starter, number>>;
  /** Sessions in it: 1 for a session. */
  sessions: number;
  model: string | null;
  status: string;
  archived: boolean;
}

export type BurnFlagKind = "restarts" | "reasked" | "top-tier";

export interface BurnFlag {
  kind: BurnFlagKind;
  /** The session it is about, if one. */
  sessionId?: string;
  text: string;
}

export interface ProviderBurn {
  provider: ProviderId;
  burn: number;
  /** The climb of its accounts' weeks over the span, summed; null unknown. */
  week: number | null;
  byStarter: Partial<Record<Starter, number>>;
  families: BurnRow[];
  sessions: BurnRow[];
  flags: BurnFlag[];
}

export interface BurnReport {
  /** The span, ms since the epoch. */
  since: number;
  until: number;
  providers: ProviderBurn[];
}

/** Rows each list keeps. */
export const BURN_TOP = 6;
/** Restarts' share of a provider's spend above which it is flagged. */
export const RESTART_FLAG = 0.2;
/** Times one permission is asked in the span from which it is flagged. */
export const REASK_FLAG = 3;
/** The top effort tier's share of a provider from which it is flagged. */
export const TOP_TIER_FLAG = 0.2;
/** How much of a permission request a flag quotes. */
const WHAT_MAX = 60;

/** A model on its provider's top effort tier, by the name's suffix. */
export function topTier(model: string | null): boolean {
  return model !== null && /(^|[-_ ])(xhigh|max)$/i.test(model);
}

/**
 * Each profile's climb in its weekly window between `since` and `until`, in
 * fraction of the window: rises between consecutive samples, falls (resets)
 * counting as nothing. `samples` may start before `since`: the last sample
 * before it is the baseline.
 */
export function climbs(
  samples: readonly LimitSample[],
  since: number,
  until: number,
): Map<string, number> {
  const byProfile = new Map<string, LimitSample[]>();
  for (const sample of samples) {
    if (sample.at > until) continue;
    const list = byProfile.get(sample.profile) ?? [];
    list.push(sample);
    byProfile.set(sample.profile, list);
  }
  const out = new Map<string, number>();
  for (const [profile, list] of byProfile) {
    list.sort((a, b) => a.at - b.at);
    let climb = 0;
    for (let i = 1; i < list.length; i++) {
      if (list[i].at < since) continue;
      const rise = list[i].utilization - list[i - 1].utilization;
      if (rise > 0) climb += rise;
    }
    out.set(profile, climb);
  }
  return out;
}

function sum(byStarter: Partial<Record<Starter, number>>): number {
  let total = 0;
  for (const value of Object.values(byStarter)) total += value ?? 0;
  return total;
}

function merge(
  into: Partial<Record<Starter, number>>,
  from: Partial<Record<Starter, number>>,
): void {
  for (const [starter, value] of Object.entries(from)) {
    const key = starter as Starter;
    into[key] = (into[key] ?? 0) + (value ?? 0);
  }
}

function clip(text: string): string {
  const line = text.split("\n")[0];
  return line.length > WHAT_MAX ? `${line.slice(0, WHAT_MAX - 1)}…` : line;
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

/** The report, from each session's tally and each profile's climb. */
export function burnReport(input: {
  sessions: readonly BurnSession[];
  tallies: readonly SessionTally[];
  climbs: Map<string, number>;
  since: number;
  until: number;
}): BurnReport {
  const byId = new Map(input.sessions.map((session) => [session.id, session]));
  const rootOf = (id: string): BurnSession => {
    let session = byId.get(id)!;
    for (let hops = 0; hops < 50 && session.parentId; hops++) {
      const parent = byId.get(session.parentId);
      if (!parent) break;
      session = parent;
    }
    return session;
  };
  // What each profile's sessions spent, to share its climb out.
  const profileBurn = new Map<string, number>();
  const tallies = input.tallies.filter((tally) =>
    byId.has(tally.sessionId) && sum(tally.byStarter) > 0
  );
  for (const tally of tallies) {
    const profile = byId.get(tally.sessionId)!.profile;
    profileBurn.set(
      profile,
      (profileBurn.get(profile) ?? 0) + sum(tally.byStarter),
    );
  }
  const weekOf = (profile: string, burn: number): number | null => {
    const climb = input.climbs.get(profile);
    const total = profileBurn.get(profile) ?? 0;
    return climb === undefined || total <= 0 ? null : climb * burn / total;
  };

  const providers = new Map<ProviderId, ProviderBurn>();
  const familyRows = new Map<string, Map<string, BurnRow>>();
  for (const tally of tallies) {
    const session = byId.get(tally.sessionId)!;
    const burn = sum(tally.byStarter);
    const provider = providers.get(session.provider) ?? {
      provider: session.provider,
      burn: 0,
      week: null,
      byStarter: {},
      families: [],
      sessions: [],
      flags: [],
    };
    providers.set(session.provider, provider);
    provider.burn += burn;
    merge(provider.byStarter, tally.byStarter);
    const week = weekOf(session.profile, burn);
    provider.sessions.push({
      sessionId: session.id,
      title: session.title,
      burn,
      share: 0,
      week,
      byStarter: tally.byStarter,
      sessions: 1,
      model: session.model,
      status: session.status,
      archived: session.archived,
    });
    const root = rootOf(session.id);
    const families = familyRows.get(session.provider) ?? new Map();
    familyRows.set(session.provider, families);
    const family: BurnRow = families.get(root.id) ?? {
      sessionId: root.id,
      title: root.title,
      burn: 0,
      share: 0,
      week: null,
      byStarter: {},
      sessions: 0,
      model: root.model,
      status: root.status,
      archived: root.archived,
    };
    families.set(root.id, family);
    family.burn += burn;
    family.sessions++;
    if (week !== null) family.week = (family.week ?? 0) + week;
    merge(family.byStarter, tally.byStarter);
    if (tally.reasked >= REASK_FLAG) {
      provider.flags.push({
        kind: "reasked",
        sessionId: session.id,
        text: `“${session.title}” asked ${tally.reasked} times for the same ` +
          `permission${
            tally.reaskedWhat ? ` (${tally.reaskedWhat})` : ""
          }: answer it, or stop it.`,
      });
    }
  }

  // Each provider's climb: its profiles' climbs, where any is known.
  const providerOfProfile = new Map<string, ProviderId>();
  for (const session of input.sessions) {
    providerOfProfile.set(session.profile, session.provider);
  }
  for (const [profile, climb] of input.climbs) {
    const provider = providers.get(providerOfProfile.get(profile)!);
    if (!provider) continue;
    if (!profileBurn.has(profile)) continue;
    provider.week = (provider.week ?? 0) + climb;
  }

  for (const provider of providers.values()) {
    const share = (row: BurnRow) => {
      row.share = provider.burn > 0 ? row.burn / provider.burn : 0;
    };
    provider.sessions.forEach(share);
    provider.sessions.sort((a, b) => b.burn - a.burn);
    const top = provider.sessions.filter((row) => topTier(row.model));
    const topShare = top.reduce((total, row) => total + row.share, 0);
    if (topShare >= TOP_TIER_FLAG) {
      const names = top.slice(0, 3).map((row) => `“${row.title}”`).join(", ");
      provider.flags.push({
        kind: "top-tier",
        sessionId: top[0].sessionId,
        text:
          `${top.length} ${
            top.length === 1 ? "session" : "sessions"
          } on the top effort tier spent ${percent(topShare)} of it ` +
          `(${names}${top.length > 3 ? ", …" : ""}): a tier lower may do.`,
      });
    }
    provider.sessions = provider.sessions.slice(0, BURN_TOP);
    const families = [...(familyRows.get(provider.provider)?.values() ?? [])];
    families.forEach(share);
    provider.families = families.sort((a, b) => b.burn - a.burn).slice(
      0,
      BURN_TOP,
    );
    const restarts = provider.burn > 0
      ? (provider.byStarter.restart ?? 0) / provider.burn
      : 0;
    if (restarts >= RESTART_FLAG) {
      provider.flags.unshift({
        kind: "restarts",
        text: `Restarts started ${percent(restarts)} of it: each restart ` +
          "cuts off the sessions at work, and each is resumed with its whole " +
          "context read again. Update when they are idle.",
      });
    }
  }
  return {
    since: input.since,
    until: input.until,
    providers: [...providers.values()].sort((a, b) =>
      (b.week ?? 0) - (a.week ?? 0) || b.burn - a.burn
    ),
  };
}
