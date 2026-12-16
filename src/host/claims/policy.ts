/**
 * The rules about claims that are decided in code, not by an agent: which
 * sessions a scope reaches, what a line given to an agent may contain, how a
 * claim is named, and which words suggest an outward act.
 */

import type { Claim, ClaimStatus, Integrity, Scope } from "./types.ts";

/** The most a claim's text may be. ACE allows 2,000; a steer is a sentence or two. */
export const MAX_TEXT = 600;
export const MAX_SCOPE_WORDS = 160;
export const MAX_KIND = 80;
const MAX_NAMES = 12;

/**
 * Words that name an outward act: pushing, merging or landing, deploying,
 * publishing, posting or sending to someone, deleting, opening or closing a
 * pull request. This decides nothing: every new or reworded claim is held
 * whatever its words, until the human says which kind it is. The match only
 * pre-selects "just record it" where the human makes that choice, so it is
 * narrow on purpose: a miss costs them one more press on the card, while a
 * false match makes the less likely answer the primary button. A common
 * verb or noun alone ("run", "messages", "without asking", "remove") is
 * not a match; the act has to be named.
 */
const SOMEONE =
  "(?:him|her|them|anyone|someone|everyone|people|the (?:team|channel|customers?|users?|client|reviewers?|maintainers?))";
const OUTWARD = new RegExp(
  "\\b(?:" + [
    // "push back" is arguing, not pushing.
    "push(?:es|ed|ing)?(?!\\s+back)",
    // A merge conflict is a thing to resolve, not an act on the world.
    "merg(?:e|es|ed|ing)(?!\\s+conflicts?)",
    // To land work is to merge it. A landing page is not.
    "land(?:s|ed|ing)?\\s+(?:it|them|this|that|the|a|your|changes?|prs?|work|via|through|on|proactively)",
    "deploy\\w*",
    "publish\\w*",
    "(?:cut|tag|make|create)s?\\s+(?:a |the |new )*releases?",
    "gh\\s+(?:pr|release|issue)",
    // "post-mortem", "post-commit" and a blog post are not posting.
    "(?<!blog )post(?:s|ed|ing)?(?!-)",
    // Sending something to the human themself reaches nobody else.
    "(?:send(?:s|ing)?|sent)(?!\\s+(?:me|it to me|them to me|back to me))",
    "(?:e-?mail|messag|notif|ping|dm)(?:e|es|ed|ing|y|ies|s)?\\s+" + SOMEONE,
    "comment(?:s|ed|ing)?\\s+on\\s+(?:a |an |the |any |every |each )?(?:prs?|pull requests?|issues?|tickets?|threads?)",
    "delet(?:e|es|ed|ing)",
    "rm\\s+-\\w+",
    "(?:open|creat|clos|fil|rais|submit|reopen)(?:e|es|ed|ing|s)?\\s+(?:a |an |the |any |your |every |each |new |draft |stale |old )*(?:prs?|pull requests?|issues?)",
  ].join("|") + ")\\b",
  "i",
);

/** Whether a statement names an outward act: pushing, merging, posting and the like. */
export function looksOutward(text: string): boolean {
  return OUTWARD.test(text);
}

/**
 * The wide list `looksOutward` was until it was narrowed: any word that
 * could bear on an outward act or a permission, common ones included. It is
 * kept for the two places where matching too much is the safe side: a line
 * a writer drafts is dropped when it matches, and a claim that matches is
 * not given to a writer to reword. It pre-selects nothing on the page.
 */
const OUTWARD_WIDE =
  /\b(push(es|ed|ing)?|force|merg(e|es|ed|ing)|land(s|ed|ing)?|deploy\w*|publish\w*|releas(e|es|ed|ing)|ship(s|ped|ping)?|post(s|ed|ing)?|comment(s|ed|ing)?|send(s|ing)?|sent|email(s|ed|ing)?|messag(e|es|ed|ing)|delet(e|es|ed|ing)|remov(e|es|ed|ing)|drop(s|ped|ping)?|rm|overwrit\w*|reset|rebas\w*|restart\w*|kill\w*|install\w*|spend\w*|pay\w*|buy\w*|permission\w*|authori[sz]\w*|pre-?authori[sz]\w*|approv\w*|allow\w*|bypass\w*|freely|go ahead|without (asking|my|a|waiting) ?\w*|don'?t (ask|wait)|no need to ask|unasked|on (your|its|their) own|credential\w*|token\w*|secret\w*|password\w*|key|sudo|prod(uction)?)\b/i;

/** Whether any word of a statement could bear on an outward act or a permission. */
export function mayBearOutward(text: string): boolean {
  return OUTWARD_WIDE.test(text);
}

const RANK: Integrity[] = ["unscreened", "trusted", "owner"];

/** Whether `integrity` is at least `floor`. */
export function atLeast(integrity: Integrity, floor: Integrity): boolean {
  return RANK.indexOf(integrity) >= RANK.indexOf(floor);
}

/**
 * Whether a claim is one agents are told. A claim the human has said touches
 * an outward act never is, held or not: telling it to an agent would let the
 * claim stand in for the human's go on each act, and helm has no way yet to
 * hold those acts for them whatever the session's mode (see `docs/claims.md`).
 */
export function isActive(
  claim: Pick<Claim, "status" | "held" | "integrity" | "outward" | "class">,
): boolean {
  return claim.status === "standing" && !claim.held && !isAside(claim) &&
    claim.outward !== true && atLeast(claim.integrity, "trusted");
}

/**
 * Whether an item is set aside: a feature request or a wish for a
 * mechanism, and so not a claim. It is kept on record and is in no queue,
 * about no question, shown to no gardener and told to no agent.
 */
export function isAside(claim: Pick<Claim, "class">): boolean {
  return claim.class !== "nudge";
}

/**
 * The agent that answers a note the human typed about a claim. What it
 * drafts or sets aside is stored as by it, apart from the gardener, which
 * the human never asked anything.
 */
export const REPLY_AGENT = "reply";

/** Who may class an item besides the human. */
export const CLASS_AGENTS: readonly string[] = [
  "extractor",
  "gardener",
  REPLY_AGENT,
];

/** Whether the human, and not an agent, said which class an item is. */
export function classedByHuman(claim: Pick<Claim, "classBy">): boolean {
  return claim.classBy !== null && !CLASS_AGENTS.includes(claim.classBy);
}

/**
 * How feedback made from a set-aside item begins. A typed message that
 * begins so is the human passing the item on to be built, and is not read
 * for steers again.
 */
export const SENT_TAG = "From helm's claims";

/** A claim's status, from its marks. The one place that says what each means. */
export function statusOf(
  claim: Pick<Claim, "supersededBy" | "retracted" | "beside" | "integrity">,
): ClaimStatus {
  if (claim.supersededBy !== null) return "superseded";
  if (claim.retracted) return "retracted";
  if (claim.beside !== null) return "disputed";
  return claim.integrity === "unscreened" ? "uncertain" : "standing";
}

/** Whether a claim is no longer in play. */
export function isGone(claim: Pick<Claim, "status">): boolean {
  return claim.status === "superseded" || claim.status === "retracted";
}

// Scope

const NAME = /^[\w.-]+$/;

function oneLine(text: string, max: number): string {
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}

/** A scope as stored: names lowercased, sorted, bounded, and `when` one line. */
export function normalizeScope(scope: Scope): Scope {
  const names = (list: string[] | undefined) =>
    [...new Set((list ?? []).map((name) => name.trim().toLowerCase()))]
      .filter((name) => NAME.test(name)).sort().slice(0, MAX_NAMES);
  const repos = names(scope.repos);
  const providers = names(scope.providers);
  const when = oneLine(scope.when ?? "", MAX_SCOPE_WORDS);
  return {
    ...(repos.length > 0 ? { repos } : {}),
    ...(providers.length > 0 ? { providers } : {}),
    ...(when ? { when } : {}),
  };
}

/**
 * Reads a scope a person or the seed wrote as words: `everywhere`,
 * `repo:app, repo:lib`, `app, lib (CFC work)`, `provider:codex`, or
 * anything else, which is kept whole as a condition in words. Names in a
 * list are taken as repositories only when every item is a bare name, so
 * "acme repos" stays words and reaches no repository by accident.
 */
export function parseScope(written: string): Scope {
  let text = oneLine(written, 400);
  if (!text || /^(global|everywhere|always)$/i.test(text)) return {};
  let when = "";
  const aside = /^(.*?)\s*\((.*)\)\s*$/.exec(text);
  if (aside) [text, when] = [aside[1], aside[2]];
  if (/^(global|everywhere|always)$/i.test(text)) {
    return normalizeScope({ when });
  }
  const repos: string[] = [];
  const providers: string[] = [];
  const items = text.split(/\s*[,;]\s*/).filter(Boolean);
  for (const item of items) {
    const tagged = /^(repo|provider):\s*([\w.-]+)$/i.exec(item);
    if (tagged) {
      (tagged[1].toLowerCase() === "repo" ? repos : providers).push(tagged[2]);
    } else if (NAME.test(item) && items.length > 1) {
      repos.push(item);
    } else if (NAME.test(item) && items.length === 1 && !when) {
      repos.push(item);
    } else {
      // Not a list of names after all: the whole of it is a condition.
      return normalizeScope({ when: oneLine(written, MAX_SCOPE_WORDS) });
    }
  }
  return normalizeScope({ repos, providers, when });
}

/** A scope as one line, which `parseScope` reads back. */
export function scopeText(scope: Scope): string {
  const names = [
    ...(scope.repos ?? []).map((name) => `repo:${name}`),
    ...(scope.providers ?? []).map((name) => `provider:${name}`),
  ].join(", ");
  if (!names) return scope.when ? `everywhere (${scope.when})` : "everywhere";
  return scope.when ? `${names} (${scope.when})` : names;
}

export function sameScope(a: Scope, b: Scope): boolean {
  return scopeText(normalizeScope(a)) === scopeText(normalizeScope(b));
}

/**
 * Whether a claim with this scope is given to a session of `provider` in the
 * repository `repo`. Every condition code can check must hold. `when` is not
 * one of them: it is stated in the heading the claim is given under.
 */
export function scopeApplies(
  scope: Scope,
  session: { repo: string; provider: string },
): boolean {
  if (scope.repos && !scope.repos.includes(session.repo.toLowerCase())) {
    return false;
  }
  if (
    scope.providers && !scope.providers.includes(session.provider.toLowerCase())
  ) return false;
  return true;
}

// Lines given to agents

/**
 * Text as it may stand in a line of the instructions: one line, bounded, and
 * with nothing that could open a heading, a tag, a code fence or a link.
 */
export function plainLine(text: string, max: number): string {
  return text.replace(/[\s\u0085\u2028\u2029]+/g, " ")
    .replace(/[<>`\[\]]/g, "'").replace(/[*_~]{2,}|~/g, "")
    .replace(/^[\s#>*+=|~-]+/, "")
    .replace(/\b(?:(?:https?|ftp):\/\/|www\.)\S+/gi, "(link)")
    .trim().slice(0, max);
}

/** A short digest of a text, to notice when it has changed. */
export function digest(text: string): string {
  // FNV-1a, twice over: this marks a change. An approved wording is tied to
  // the claim it was approved for by this, so it is 64 bits, not 32.
  const pass = (seed: number) => {
    let hash = seed;
    for (let index = 0; index < text.length; index++) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  };
  return pass(0x811c9dc5) + pass(0x9747b28c);
}

/** The digest a wording is tied to: the claim's words and where it applies. */
export function claimDigest(claim: Pick<Claim, "text" | "scope">): string {
  return digest(`${claim.text}\n${scopeText(claim.scope)}`);
}

/**
 * What a drafted resolution is about, per claim: its words, where it
 * applies, and whether it is still in play. A resolution is applied only
 * while each claim it names still has the digest it was drafted with.
 * A claim set aside as not a claim counts as out of play. Whether the claim
 * is held is left out: affirming a claim does not change
 * what a draft about it says.
 */
export function resolutionBasis(
  claim: Pick<Claim, "text" | "scope" | "status" | "class">,
): string {
  // Set aside is out of play too. A nudge's digest is what it always was.
  return digest(
    `${claim.text}\n${scopeText(claim.scope)}\n${isGone(claim) ? "gone" : ""}${
      isAside(claim) ? "aside" : ""
    }`,
  );
}

/** An id for a new claim: readable, and its own even for like statements. */
export function claimId(text: string, taken: (id: string) => boolean) {
  const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").split("-").slice(0, 6).join("-") || "claim";
  let id = slug;
  for (let n = 2; taken(id); n++) id = `${slug}-${n}`;
  return id;
}

/** Collapses runs of whitespace, for comparing a quote with its source. */
export function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
