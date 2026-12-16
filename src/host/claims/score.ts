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
 *
 * The queue (`nextQueue`) is the other ordering, for the human in a hurry:
 * what is most worth a minute of theirs and most likely a plain yes. It is
 * worked out here too, from the record alone, so it is the same with no
 * agent running.
 */

import { isGone } from "./policy.ts";
import type {
  Claim,
  ClaimLink,
  NextItem,
  Proposal,
  Question,
  Resolution,
  Score,
  Wording,
} from "./types.ts";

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
      reasons.push("load +1: would let agents act on their own");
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

// The queue

/** A claim that waits for the human's yes: on record, told to no agent, and not already kept as outward. */
export function awaitsYes(claim: Claim): boolean {
  return !isGone(claim) && !claim.active && claim.outward !== true;
}

/** The human's own, as it stands: they said yes to these words. */
function affirmed(claim: Claim): boolean {
  return claim.integrity === "owner" && claim.status === "standing" &&
    claim.outward !== null;
}

/** Where a quote was typed: a helm session, or the transcript a seed quote names. */
function origin(source: Claim["sources"][number]): string {
  return source.sessionId ??
    (source.messageRef?.split(":")[0] || `quote-${source.id}`);
}

export interface QueueInput {
  claims: Claim[];
  links: ClaimLink[];
  questions: Question[];
  proposals: Proposal[];
  resolutions: Resolution[];
  wordings: Wording[];
  /** Held claims the gardener would affirm next, each with its sentence. */
  recommended: Map<string, string>;
  now: Date;
}

const RECENT_DAYS = 7;

/**
 * Everything waiting for the human, the most worth their minute first: a
 * drafted resolution of claims that pull apart, then the claims most likely
 * to be a plain yes (much rides on them, their own words back them from
 * several sessions, nothing goes against them), then what needs more
 * thought. A held claim that conflicts with one they have affirmed rises:
 * that clash is now about what agents are told.
 */
export function nextQueue(input: QueueInput): NextItem[] {
  const { claims, links, now } = input;
  const byId = new Map(claims.map((claim) => [claim.id, claim]));
  const live = (id: string) => {
    const claim = byId.get(id);
    return claim && !isGone(claim) ? claim : undefined;
  };
  const weight = (ids: string[]) =>
    Math.max(0, ...ids.map((id) => BASE[byId.get(id)?.load ?? "low"]));
  const items: NextItem[] = [];
  const item = (
    make: (add: (amount: number, why: string) => void) =>
      | Omit<NextItem, "rank" | "reasons">
      | null,
  ) => {
    let rank = 0;
    const reasons: string[] = [];
    const made = make((amount, why) => {
      rank += amount;
      reasons.push(`${amount < 0 ? "" : "+"}${amount}: ${why}`);
    });
    if (made) items.push({ ...made, rank: round(rank), reasons } as NextItem);
  };

  // What is said to clash with what, confirmed or only suggested.
  const clashes = new Map<string, Set<string>>();
  const clash = (a: string, b: string) => {
    if (a === b || !live(a) || !live(b)) return;
    clashes.set(a, (clashes.get(a) ?? new Set()).add(b));
    clashes.set(b, (clashes.get(b) ?? new Set()).add(a));
  };
  for (const link of links) {
    if (link.type === "conflictsWith" && link.state !== "rejected") {
      clash(link.from, link.target);
    }
  }
  for (const claim of claims) if (claim.beside) clash(claim.id, claim.beside);

  // A claim with a resolution or a question open about it is decided there.
  const covered = new Set<string>();

  for (const resolution of input.resolutions) {
    if (resolution.state !== "open") continue;
    const ids = resolution.claimIds.filter((id) => live(id));
    if (ids.length === 0) continue;
    for (const id of ids) covered.add(id);
    item((add) => {
      add(3, "a drafted way to settle claims that pull apart");
      add(weight(ids), "the most that rides on any of them");
      if (resolution.about) add(3, "drafted in answer to what you typed");
      if (ids.some((id) => byId.get(id)!.active)) {
        add(2.5, "agents are told one of them now");
      } else if (ids.some((id) => affirmed(byId.get(id)!))) {
        add(1.5, "one of them is yours already");
      }
      return { kind: "resolution", resolutionId: resolution.id };
    });
  }

  for (const question of input.questions) {
    if (question.state !== "open") continue;
    const ids = question.claimIds.filter((id) => live(id));
    if (ids.length === 0) continue;
    for (const id of ids) covered.add(id);
    item((add) => {
      const ready = question.options.some((option) => option.effects?.length);
      if (ready) add(3, "one press: an answer says what it does to each claim");
      else add(1, "a question, with each claim's fate still to say by hand");
      add(round(weight(ids) * (ready ? 1 : 0.5)), "what rides on its claims");
      if (ids.some((id) => byId.get(id)!.active)) {
        add(1.5, "agents are told one of its claims now");
      }
      return { kind: "question", questionId: question.id };
    });
  }

  for (const claim of claims) {
    if (!awaitsYes(claim) || covered.has(claim.id)) continue;
    item((add) => {
      add(BASE[claim.load], `judged ${claim.load} load`);
      const backing = claim.sources.filter((source) => source.stance === "for");
      const against = claim.sources.length - backing.length;
      if (backing.length === 0) {
        add(-1.5, "no quote of yours backs it");
      } else {
        const places = new Set(backing.map(origin)).size;
        if (backing.length > 1) {
          add(
            round(Math.min(1.5, Math.log(backing.length))),
            `you said it ${backing.length} times`,
          );
        }
        if (places > 1) {
          add(
            round(Math.min(1, 0.5 * Math.log(places) + 0.25)),
            `in ${places} different sessions`,
          );
        }
      }
      if (claim.integrity === "trusted") {
        add(1, "found consistent in what you typed");
      } else if (claim.integrity === "owner") {
        add(1.5, "your own words: only which kind it is, is left to say");
      }
      if (against > 0) {
        add(
          -Math.min(2, against),
          `${against} quote${against === 1 ? "" : "s"} of yours against it`,
        );
      }
      const others = [...(clashes.get(claim.id) ?? [])];
      const mine = others.filter((id) => affirmed(byId.get(id)!));
      if (mine.length > 0) {
        add(2.5, "it conflicts with a claim you have affirmed");
      } else if (others.length > 0) {
        add(-1.5, "it conflicts with a claim not yet settled");
      }
      if (claim.flagged) {
        add(-0.5, "may let agents act on their own: needs a look");
      }
      const stated = Date.parse(claim.statedAt);
      if (
        claim.author === "extractor" && !Number.isNaN(stated) &&
        now.getTime() - stated < RECENT_DAYS * DAY_MS
      ) add(0.5, "from a message you typed this week");
      const recommended = input.recommended.get(claim.id) ?? null;
      if (recommended) add(2, "the gardener would affirm it next");
      return {
        kind: "affirm",
        claimId: claim.id,
        recommended,
        conflicts: [...mine, ...others.filter((id) => !mine.includes(id))],
      };
    });
  }

  for (const proposal of input.proposals) {
    if (proposal.state !== "open" || !live(proposal.claimId)) continue;
    item((add) => {
      add(1.5, `a suggested ${proposal.kind}`);
      add(
        round(0.3 * weight([proposal.claimId])),
        "what rides on the claim",
      );
      if (byId.get(proposal.claimId)!.active) add(1, "agents are told it now");
      return { kind: "proposal", proposalId: proposal.id };
    });
  }
  for (const link of links) {
    if (link.state !== "proposed" || !live(link.from) || !live(link.target)) {
      continue;
    }
    // A suggested clash shows on the cards of the claims it is between.
    if (link.type === "conflictsWith") continue;
    item((add) => {
      add(0.5, "a suggested link between two claims");
      add(
        round(0.2 * weight([link.from, link.target])),
        "what rides on the two",
      );
      return { kind: "link", linkId: link.id };
    });
  }
  for (const wording of input.wordings) {
    if (wording.state !== "proposed" || !wording.line) continue;
    if (!byId.get(wording.claimId)?.active) continue;
    item((add) => {
      add(1, "a shorter line drafted for a claim agents are told");
      return { kind: "wording", wordingId: wording.id };
    });
  }

  const key = (item: NextItem) =>
    item.kind === "affirm"
      ? `a ${item.claimId}`
      : item.kind === "resolution"
      ? `r ${item.resolutionId}`
      : item.kind === "question"
      ? `q ${item.questionId}`
      : item.kind === "proposal"
      ? `p ${item.proposalId}`
      : item.kind === "link"
      ? `l ${item.linkId}`
      : `w ${item.wordingId}`;
  return items.sort((a, b) => b.rank - a.rank || key(a).localeCompare(key(b)));
}
