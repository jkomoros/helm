/**
 * Claims: what the human has said about how agents should work, each kept
 * with the words that back it. `docs/claims.md` says why, what is and is not
 * built, and how each name here maps onto the ACE wants engine's claim
 * (`app/docs/development/projects/wants-engine-unification/artifacts.md`,
 * A1a to A1e), whose words these are wherever it has one: `text`, `kind`,
 * `sources`, `author`, `integrity`, `scope`, `statedAt`, `replaces`,
 * `supersededBy`, and `links` of `{type, target}`. Plain JSON throughout,
 * like everything on the host boundary.
 */

/**
 * The rank of whoever stands behind a claim's words, highest first, as in
 * ACE. `owner`: the human typed the words, or read them and said yes.
 * `trusted`: from the seed, which found it said consistently in quotes the
 * human typed; the wording not yet confirmed by them. `unscreened`: worded
 * by a model, and either seen by nobody or not found settled. Only the human's own act raises a claim's integrity.
 */
export type Integrity = "owner" | "trusted" | "unscreened";

/**
 * Where a claim stands. Never stored: worked out from the claim's marks, as
 * ACE does (`statusOf` in `policy.ts`), in this order. `superseded`: it has
 * a `supersededBy`. `retracted`: the human said no; kept so it is not
 * proposed again. `disputed`: it stands `beside` a claim it goes against.
 * `uncertain`: its integrity is `unscreened`, which is where everything an
 * agent proposes starts. `standing`: none of those.
 */
export type ClaimStatus =
  | "standing"
  | "uncertain"
  | "disputed"
  | "superseded"
  | "retracted";

export type ClaimLoad = "low" | "medium" | "high";

/**
 * Where a claim applies, as conditions that must all hold (ACE's scope is
 * the same shape over facets, apps and a period). `{}` applies always.
 * `when` is a condition in words that code cannot check: the claim is given
 * to an agent under a heading that states it.
 */
export interface Scope {
  repos?: string[];
  providers?: string[];
  when?: string;
}

/**
 * Words the human typed, kept under the claim they back or go against. A
 * source is never anything an agent, a tool or another session wrote.
 */
export interface Source {
  id: number;
  claimId: string;
  /** The human's words, verbatim. */
  quote: string;
  stance: "for" | "against";
  /**
   * What the words answered: the agent's turn before them. Shown beside the
   * quote so it can be judged. Context only; never evidence.
   */
  context: string | null;
  /**
   * `typed`: in a helm session. `view`: into the claims view. `seed`: found
   * in an earlier transcript by the one-time mining.
   */
  kind: "typed" | "view" | "seed";
  /** The session the words were typed in, when it was a helm session. */
  sessionId: string | null;
  /** The message within it: a helm event seq, or the seed's message id. */
  messageRef: string | null;
  repo: string | null;
  /** When the words were typed. */
  statedAt: string | null;
  /** Who put the quote under this claim: a login, `seed` or `extractor`. */
  attachedBy: string;
  createdAt: string;
}

/**
 * How one claim bears on another, kept on the claim it starts from, as ACE
 * keeps a claim's `links`. `restsOn` and `related` are ACE's. `refines` (a
 * narrower case of the target, or an exception to it) and `conflictsWith`
 * are helm's own. Replacement is not a link: it is `replaces`.
 */
export type LinkType = "restsOn" | "refines" | "conflictsWith" | "related";

export const LINK_TYPES: readonly LinkType[] = [
  "restsOn",
  "refines",
  "conflictsWith",
  "related",
];

export interface ClaimLink {
  id: number;
  /** The claim the link is on. */
  from: string;
  type: LinkType;
  /** The claim it points at. */
  target: string;
  /** Who stated it: a login, `seed` or `gardener`. */
  by: string;
  /** `proposed` until the human confirms it. Only confirmed links count. */
  state: "confirmed" | "proposed" | "rejected";
  why: string | null;
  createdAt: string;
}

/** Something the human typed about a claim, a link or a group of claims. */
export interface ContextNote {
  id: number;
  target: { kind: "claim" | "link" | "cluster" | "question"; id: string };
  text: string;
  by: string;
  ts: string;
}

export interface Claim {
  id: string;
  /** The claim, as a sentence or two. */
  text: string;
  /** A word or two for what it is about. */
  kind: string;
  scope: Scope;
  /** Derived from the marks below; see `ClaimStatus`. */
  status: ClaimStatus;
  /** How much rides on it, as first judged. The score adds the graph. */
  load: ClaimLoad;
  integrity: Integrity;
  /** Who wrote the words: `owner:<login>`, `seed`, `extractor`. */
  author: string;
  /**
   * Not given to agents. Every new or reworded claim is held until the human
   * says which it is: about how agents work (then it is let go), or touching
   * an outward act (then it is kept on record and told to no agent).
   */
  held: boolean;
  /** The human's word on whether it touches an outward act. Null: not said. */
  outward: boolean | null;
  /**
   * Whether the seed, the extractor or a word match marked it as likely to
   * touch an outward act. Decides nothing: it pre-selects "outward" where
   * the human makes that choice.
   */
  flagged: boolean;
  /**
   * Derived: standing, not held, not unscreened and not outward. Only these
   * reach agents.
   */
  active: boolean;
  /** When the human last said yes to these words. */
  confirmedAt: string | null;
  notes: string | null;
  /** The claim this one took the place of. */
  replaces: string | null;
  supersededBy: string | null;
  /** The human said no to it. */
  retracted: boolean;
  /**
   * The claim this one goes against, while the two are unsettled (ACE stores
   * a disputing claim `beside` the one it disputes). The human's yes clears it.
   */
  beside: string | null;
  statedAt: string;
  updatedAt: string;
  sources: Source[];
}

/** Why a claim is, or is not, asked about. Worked out in `score.ts`. */
export interface Score {
  load: number;
  /** 0 to 1. */
  uncertainty: number;
  /** `load` times `uncertainty`. */
  priority: number;
  /** Claims that rest on this one, directly or through others. */
  dependents: number;
  /** Each part of the two numbers, in words. */
  reasons: string[];
}

/** One entry of the append-only record of what happened to a claim. */
export interface ClaimChange {
  seq: number;
  claimId: string;
  ts: string;
  /** A login for the human, or `seed` / `extractor` / `gardener`. */
  actor: string;
  action: string;
  /** The fields that changed, as they were and as they became. */
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  note: string | null;
}

/**
 * What happens to one claim when a question is answered. `keep`: it holds as
 * written. `withdraw`: it is retracted. `narrow`: the human types what holds
 * instead, and that replaces it. `replace`: a claim already on record (`by`)
 * takes its place.
 */
export type Effect = "keep" | "withdraw" | "narrow" | "replace";

export interface Decision {
  claimId: string;
  effect: Effect;
  /** For `replace`: the claim that takes its place. */
  by?: string;
  /** For `narrow`: the words the human typed. */
  text?: string;
  /** For `keep` and `narrow`: the human's word on outwardness. */
  reach?: "inward" | "outward";
}

export interface QuestionOption {
  n: number;
  text: string;
  /**
   * What picking it does, when whoever wrote the option could say. The words
   * of an option are a label for the human's decision and never become a
   * claim or a quote.
   */
  effects?: Pick<Decision, "claimId" | "effect" | "by">[];
  /**
   * Who said what the option does, when that was not whoever wrote it: the
   * gardener reading an option the seed left as words only. It is a reading
   * to fill the form in with, and the human's press is still the decision.
   */
  effectsBy?: string;
}

export interface QuestionSide {
  label: string;
  quotes: { quote: string; date?: string; origin?: string }[];
}

/** A claim, or a clash between claims, put to the human to settle. */
export interface Question {
  id: string;
  rank: number;
  claimIds: string[];
  question: string;
  options: QuestionOption[];
  sides: QuestionSide[];
  load: ClaimLoad;
  /** Who asked: `seed`, `extractor`, `gardener`. */
  by: string;
  state: "open" | "answered" | "dismissed";
  /** The human's decision, as it was taken. Enough to take it back. */
  answer: QuestionAnswer | null;
  answeredBy: string | null;
  answeredAt: string | null;
  createdAt: string;
}

export interface QuestionAnswer {
  /** The option picked, if one was: its number and its words, as a label. */
  option: { n: number; text: string } | null;
  decisions: Decision[];
  /** Each claim it changed, with the fields as they were and as they became. */
  undo: {
    claimId: string;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    /** The claim's last change when answered. A later one stops the undo. */
    seq: number;
  }[];
  /** Claims the human typed while answering. */
  created: string[];
}

/** A model's wording of one claim's line, waiting for the human's yes. */
export interface Wording {
  id: number;
  claimId: string;
  /** Of the claim's text and scope when the line was written. */
  digest: string;
  line: string;
  state: "proposed" | "approved" | "rejected";
  createdAt: string;
}

/** A change the gardener suggests. It does nothing until the human accepts. */
export interface Proposal {
  id: number;
  kind: "merge" | "scope" | "load";
  claimId: string;
  /** `merge`: the claim that says the same and should stand for both. */
  into: string | null;
  scope: Scope | null;
  load: ClaimLoad | null;
  why: string;
  by: string;
  state: "open" | "accepted" | "rejected";
  createdAt: string;
}

/** One stored version of the generated instructions, as a whole document. */
export interface InstructionsVersion {
  version: number;
  ts: string;
  content: string;
  /** The claims it was made from, each with a digest of its line. */
  claims: Record<string, string>;
}

export interface GardenerStatus {
  /** Whether it runs by itself: the config allows agents and it is switched on. */
  enabled: boolean;
  /** Why not, when it is not. */
  off: string | null;
  lastRanAt: string | null;
  nextRunAt: string | null;
  runsToday: number;
  maxRunsPerDay: number;
  tokensToday: number;
  maxTokensPerDay: number;
}

export interface ClaimsSummary {
  /** Changes with every write, so a page knows to ask again. */
  revision: number;
  active: number;
  /** Worded by a model, waiting for a yes or a no. */
  proposed: number;
  /** On record and settled, and told to no agent: held, or outward. */
  held: number;
  /** Said both ways, and not yet settled. */
  unsettled: number;
  /** Active on the seed's word alone, not yet confirmed by the human. */
  unconfirmed: number;
  openQuestions: number;
  /** Suggestions of the gardener's, and reworded lines, waiting. */
  suggestions: number;
  /** Typed messages not yet read for steers. */
  queued: number;
  /** Whether a seed is in the data directory and has not been loaded. */
  seedAvailable: boolean;
  instructionsVersion: number | null;
  /** Whether helm may run agents for claims at all. */
  agents: boolean;
  gardener: GardenerStatus;
  /** The permission mode new sessions start in, shown where a hold is released. */
  sessionMode: string | null;
}

export interface ClaimsSnapshot {
  summary: ClaimsSummary;
  claims: Claim[];
  links: ClaimLink[];
  context: ContextNote[];
  scores: Record<string, Score>;
  questions: Question[];
  wordings: Wording[];
  proposals: Proposal[];
  /** The newest instructions, as stored. Null before the first. */
  instructions: InstructionsVersion | null;
  /** The newest changes, newest first. */
  history: ClaimChange[];
  /** What helm's agents last did for claims, newest first. */
  runs: ClaimsRun[];
  /** The whole record of one claim, when one was asked for. */
  detail: { claimId: string; history: ClaimChange[] } | null;
}

/** One call to an agent on the claims' behalf. */
export interface ClaimsRun {
  id: string;
  kind: "extract" | "wording" | "garden";
  sessionId: string | null;
  state: "running" | "succeeded" | "failed";
  startedAt: string;
  finishedAt: string | null;
  /** A sentence on what came of it. */
  outcome: string | null;
  /** What it cost, as the provider reported it. */
  tokens: number;
}

/** A message typed into a session, waiting to be read for steers. */
export interface QueuedSteer {
  id: number;
  sessionId: string;
  seq: number;
  text: string;
  /** The agent's turn the message answered, shortened. */
  context: string | null;
  repo: string | null;
  ts: string;
  attempts: number;
}

export type ClaimAction =
  /**
   * Yes: the words are right. Takes `reach`, the human's word on whether the
   * claim touches an outward act; without it the claim stays held.
   */
  | "confirm"
  | "reject"
  /**
   * Brings back a claim that was withdrawn or replaced. It comes back held,
   * with its wording no more confirmed than it was.
   */
  | "restore"
  /** Changes `text`, `scope` or `load`. New words are held again. */
  | "edit"
  /** Replaced: by `supersededBy`, or by a new claim made from `text`. */
  | "supersede"
  /** The human's explicit word that this one outward claim may reach agents. */
  | "release-hold"
  | "hold";
