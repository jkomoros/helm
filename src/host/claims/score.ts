/**
 * Which claims are worth the human's attention: `priority = load ×
 * uncertainty`. This is the one place either number is worked out. Both are
 * arithmetic over what is on record, with each part named in `reasons` so
 * the page can say why a claim ranks where it does.
 *
 * Load is how much rides on a claim: what was first judged, what rests on it
 * through links the human confirmed, how often it was said, and whether
 * agents are held to it now. Uncertainty is how likely it is to be wrong as
 * written: unsettled or disputed, worded by a model, never confirmed, said
 * against, or resting on something that is itself shaky.
 */

import { isGone } from "./policy.ts";
import type { Claim, ClaimLink, Score } from "./types.ts";

const BASE = { low: 1, medium: 2, high: 3 } as const;
const STALE_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The claims that rest on each claim, through confirmed links, however far. */
function dependents(claims: Claim[], links: ClaimLink[]) {
  const direct = new Map<string, string[]>();
  for (const link of links) {
    if (link.state !== "confirmed") continue;
    if (link.type !== "restsOn" && link.type !== "refines") continue;
    const list = direct.get(link.target);
    if (list) list.push(link.from);
    else direct.set(link.target, [link.from]);
  }
  const all = new Map<string, Set<string>>();
  for (const claim of claims) {
    const seen = new Set<string>();
    const queue = [...(direct.get(claim.id) ?? [])];
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (id === claim.id || seen.has(id)) continue;
      seen.add(id);
      queue.push(...(direct.get(id) ?? []));
    }
    all.set(claim.id, seen);
  }
  return all;
}

function ownUncertainty(
  claim: Claim,
  conflicts: number,
  now: number,
  reasons: string[],
): number {
  let value = 0;
  const add = (amount: number, why: string) => {
    value += amount;
    reasons.push(`uncertainty +${amount}: ${why}`);
  };
  if (claim.status === "disputed") {
    add(0.9, "said both ways");
    if (claim.integrity === "unscreened") {
      add(0.3, "worded by a model, and you have not said yes");
    }
  } else if (claim.status === "uncertain") {
    // Uncertain is unscreened: one reason, not two for the same fact.
    add(0.9, "not settled: worded by a model, and you have not said yes");
  } else add(0.1, "standing");
  if (claim.integrity === "trusted") {
    add(0.2, "from the seed, not yet confirmed by you");
  }
  const backing = claim.sources.filter((source) => source.stance === "for");
  const against = claim.sources.length - backing.length;
  if (backing.length === 0) add(0.15, "no quote of yours backs it");
  if (against > 0) {
    add(
      Math.min(0.4, 0.2 * against),
      `${against} quote${against === 1 ? "" : "s"} of yours against it`,
    );
  }
  if (conflicts > 0) add(0.3, "a confirmed conflict with another claim");
  const confirmed = Date.parse(claim.confirmedAt ?? "");
  if (!Number.isNaN(confirmed) && now - confirmed > STALE_DAYS * DAY_MS) {
    add(0.1, `confirmed more than ${STALE_DAYS} days ago`);
  }
  if (claim.scope.when) add(0.05, "applies on a condition code cannot check");
  return value;
}

/** A score for every claim still in play. */
export function scoreClaims(
  claims: Claim[],
  links: ClaimLink[],
  now: Date,
): Record<string, Score> {
  const live = claims.filter((claim) => !isGone(claim));
  const ids = new Set(live.map((claim) => claim.id));
  const resting = dependents(live, links);
  const conflicts = new Map<string, number>();
  const restsOn = new Map<string, string[]>();
  for (const link of links) {
    if (link.state !== "confirmed") continue;
    if (!ids.has(link.from) || !ids.has(link.target)) continue;
    if (link.type === "conflictsWith") {
      for (const id of [link.from, link.target]) {
        conflicts.set(id, (conflicts.get(id) ?? 0) + 1);
      }
    } else if (link.type === "restsOn") {
      restsOn.set(link.from, [...(restsOn.get(link.from) ?? []), link.target]);
    }
  }
  const own = new Map<string, { value: number; reasons: string[] }>();
  for (const claim of live) {
    const reasons: string[] = [];
    const value = ownUncertainty(
      claim,
      conflicts.get(claim.id) ?? 0,
      now.getTime(),
      reasons,
    );
    own.set(claim.id, { value, reasons });
  }
  const scores: Record<string, Score> = {};
  for (const claim of live) {
    const reasons: string[] = [];
    let load: number = BASE[claim.load];
    reasons.push(`load ${load}: judged ${claim.load}`);
    const count = resting.get(claim.id)?.size ?? 0;
    if (count > 0) {
      const amount = round(Math.log(1 + count));
      load += amount;
      reasons.push(
        `load +${amount}: ${count} claim${count === 1 ? "" : "s"} rest on it`,
      );
    }
    const quotes = claim.sources.length;
    if (quotes > 1) {
      const amount = round(Math.log(quotes));
      load += amount;
      reasons.push(`load +${amount}: said ${quotes} times`);
    }
    if (claim.outward) {
      load += 1;
      reasons.push("load +1: touches an outward act");
    }
    if (claim.active) {
      load += 1;
      reasons.push("load +1: agents are held to it now");
    }
    const mine = own.get(claim.id)!;
    let uncertainty = mine.value;
    reasons.push(...mine.reasons);
    // One step only: what a claim rests on passes half its doubt along.
    const below = Math.max(
      0,
      ...(restsOn.get(claim.id) ?? []).map((id) => own.get(id)?.value ?? 0),
    );
    if (below > 0.1) {
      const amount = round(0.5 * Math.min(1, below));
      uncertainty += amount;
      reasons.push(`uncertainty +${amount}: it rests on a shaky claim`);
    }
    uncertainty = round(Math.min(1, uncertainty));
    load = round(load);
    scores[claim.id] = {
      load,
      uncertainty,
      priority: round(load * uncertainty),
      dependents: count,
      reasons,
    };
  }
  return scores;
}
