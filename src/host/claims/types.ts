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
 * human typed; the wording not yet affirmed by them, and so told to no agent. `unscreened`: worded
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
 * What a mined item is. `nudge`: a claim, something about how agents should
 * work that an agent can follow by being told. `feature`: a request to change
 * one product's behaviour ("helm should show X"); it is built, not told.
 * `mechanism`: a wish for something to be enforced by a mechanism (a hook, a
 * guard, a config flag, a CI check) and not left to an agent remembering.
 * Only a nudge is a claim: the other two are set aside, kept on record with
 * the human's quote, and never offered, asked about or told to an agent. An
 * item nobody has classed reads as a nudge.
 */
export type ClaimClass = "nudge" | "feature" | "mechanism";

export const CLAIM_CLASSES: readonly ClaimClass[] = [
  "nudge",
  "feature",
  "mechanism",
];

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
  /**
   * Whether the session the words were typed in had been told this claim
   * when they were typed: the human had to say it again to an agent that
   * already had it. Worked out by code from the session's own record.
   */
  told: boolean;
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
  target: {
    kind: "claim" | "link" | "cluster" | "question" | "resolution";
    id: string;
  };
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
  /**
   * What it is. Anything but `nudge` is set aside: on record, in no queue,
   * about no question, told to no agent.
   */
  class: ClaimClass;
  /**
   * Who said which class it is: a login for the human, `extractor` or
   * `gardener`. Null: nobody has, and it reads as a nudge. The human's word
   * outranks an agent's: once they have said, no agent's class is taken.
   */
  classBy: string | null;
  /** When a set-aside item was sent to helm's orchestrator to be built. */
  sentAt: string | null;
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
 * written. `withdraw`: it is retracted. `narrow`: what holds instead, typed
 * by the human or drafted by an agent and applied by them, replaces it. `replace`: a claim already on record (`by`)
 * takes its place.
 */
export type Effect = "keep" | "withdraw" | "narrow" | "replace";

export interface Decision {
  claimId: string;
  effect: Effect;
  /** For `replace`: the claim that takes its place. */
  by?: string;
  /**
   * For `narrow`: the words that hold instead. The human typed them, or an
   * agent drafted them on the option and the human applied them as shown.
   */
  text?: string;
  /** For `narrow`: where the new words apply, as written, when not as before. */
  scope?: string;
  /** For `keep` and `narrow`: the human's word on outwardness. */
  reach?: "inward" | "outward";
}

/**
 * What an option does to one claim. For `narrow`, `text` and `scope` are a
 * draft of what would hold instead, when an agent wrote one: shown on the
 * card, the human's to change, and a claim only by their pressing apply.
 */
export interface OptionEffect {
  claimId: string;
  effect: Effect;
  by?: string;
  text?: string;
  scope?: Scope;
}

export interface QuestionOption {
  n: number;
  text: string;
  /**
   * What picking it does, when whoever wrote the option could say. The words
   * of an option are a label for the human's decision and never become a
   * claim or a quote. A `narrow` effect may carry a draft of the narrower
   * claim, which becomes one only on the human's apply.
   */
  effects?: OptionEffect[];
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
  /**
   * `aside`: a claim the human has affirmed reads to an agent (the
   * gardener, or the one replying to their note) as a feature request or a
   * wish for a mechanism, and it suggests setting it aside. Only their yes
   * does that.
   */
  kind: "merge" | "scope" | "load" | "aside";
  claimId: string;
  /** `aside`: which of the two it reads as. */
  class?: Exclude<ClaimClass, "nudge"> | null;
  /** `merge`: the claim that says the same and should stand for both. */
  into: string | null;
  scope: Scope | null;
  load: ClaimLoad | null;
  why: string;
  by: string;
  state: "open" | "accepted" | "rejected";
  createdAt: string;
}

/**
 * One claim's part in a resolution. `keep`: it holds as written. `withdraw`:
 * it is retracted. `revise`: its words, or where it applies, or both, become
 * what is drafted here. `add`: a new claim beside `from`, for when one claim
 * should be one policy in one place and another elsewhere.
 */
export interface ResolutionChange {
  effect: "keep" | "withdraw" | "revise" | "add";
  /** The claim changed; for `add`, the claim the new one is split from. */
  claimId: string;
  /** Drafted words. Left out of a `revise` that only moves the claim. */
  text?: string;
  /** Drafted scope. Left out of a `revise` that only rewords the claim. */
  scope?: Scope;
}

/** One way of settling it: a set of changes applied together or not at all. */
export interface ResolutionAlternative {
  n: number;
  /** One sentence on what this reading is. An agent's words. */
  summary: string;
  changes: ResolutionChange[];
}

/** A change as it was applied, beside what had been drafted. */
export interface AppliedChange extends ResolutionChange {
  /** For `add`: the claim made. */
  created?: string;
  /** Whether the human changed the drafted words or scope before applying. */
  edited: boolean;
  reach?: "inward" | "outward";
}

/**
 * An agent's draft of how to make claims that pull apart cohere: a few
 * alternatives, the most coherent first. It changes nothing. The human
 * presses apply on one alternative, having been shown its exact words (and
 * free to change them first), and that press is what makes the words a
 * claim.
 */
export interface Resolution {
  id: number;
  claimIds: string[];
  /** One sentence on what pulls apart. An agent's words. */
  why: string;
  alternatives: ResolutionAlternative[];
  /** Who drafted it: `gardener`, or `reply` in answer to the human's note. */
  by: string;
  /** What it was drafted in answer to, when the human asked in a thread. */
  about: ContextNote["target"] | null;
  /**
   * `stale`: a claim it names changed after it was drafted, so its words are
   * no longer about the record as it is.
   */
  state: "open" | "applied" | "dismissed" | "stale";
  /** Each claim's words and scope when drafted, as a digest. */
  basis: Record<string, string>;
  applied: { n: number; changes: AppliedChange[] } | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
}

/**
 * An agent's answer to something the human typed about a claim, a question
 * or a resolution. Shown under their message. Never evidence, never a claim.
 */
export interface Reply {
  id: number;
  /** The context note it answers. */
  noteId: number;
  state: "waiting" | "answered" | "failed";
  text: string | null;
  /** The resolution it drafted, when it drafted one. */
  resolutionId: number | null;
  /**
   * What helm did with the rest of the answer, for the page to say in its
   * own words; the reply's text is only the agent's. `aside`: the agent
   * took the claim for a feature request or a wish for a mechanism, and it
   * was set aside at once, being a proposal nobody affirmed and no agent is
   * told. `suggested`: the same reading of a claim the human affirmed, so
   * it is only a suggestion card. `no-drop`: it drafted a withdrawal of
   * such a proposal, which was not kept: that is the human's No.
   */
  outcome: ReplyOutcome | null;
  ts: string;
}

export type ReplyOutcome =
  | {
    kind: "aside" | "suggested";
    claimId: string;
    class: Exclude<ClaimClass, "nudge">;
  }
  | { kind: "no-drop" };

/**
 * One thing put before the human to decide, in the order worth their time.
 * Worked out in `score.ts`, with every part of `rank` named in `reasons`.
 */
export type NextItem =
  & { rank: number; reasons: string[] }
  & (
    | {
      kind: "affirm";
      claimId: string;
      /** The gardener's sentence on why to affirm it next, when it gave one. */
      recommended: string | null;
      /** Claims it is said to conflict with, the human's own first. */
      conflicts: string[];
      /** How often and where the human said it, in words. Null: never. */
      said: string | null;
      /**
       * Where it should apply, going by where it was said, when that is not
       * where it applies now. Code's suggestion: a pre-selection on the
       * card, which the human can change.
       */
      scope: Scope | null;
    }
    | { kind: "resolution"; resolutionId: number }
    | { kind: "question"; questionId: string }
    | { kind: "proposal"; proposalId: number }
    | { kind: "link"; linkId: number }
    | { kind: "wording"; wordingId: number }
  );

/** One stored version of the generated instructions, as a whole document. */
export interface InstructionsVersion {
  version: number;
  ts: string;
  content: string;
  /** The claims it was made from, each with a digest of its line. */
  claims: Record<string, string>;
}

/** A claim's line left out because a hand-written file already says it. */
export interface DroppedLine {
  claimId: string;
  line: string;
  /** The hand-written file that says it. helm read it and did not change it. */
  path: string;
}

/** The lines left out for sessions of one provider in one directory. */
export interface DroppedNote {
  provider: string;
  cwd: string;
  /** When this was last found to change. */
  ts: string;
  lines: DroppedLine[];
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
  /** Set aside: a feature request or a wish for a mechanism, not a claim. */
  aside: number;
  /** Distinct sessions a model's wording must be said in to be offered. */
  offerAfterSessions: number;
  /** Whether a set-aside item can be sent to helm's orchestrator. */
  canSend: boolean;
  openQuestions: number;
  /** Suggestions of the gardener's, and reworded lines, waiting. */
  suggestions: number;
  /** Typed messages not yet read for steers. */
  queued: number;
  /** Whether a seed is in the data directory and has not been loaded. */
  seedAvailable: boolean;
  /** How many claims that seed holds. */
  seedClaims: number;
  /** How many things are in the queue for the human to decide. */
  next: number;
  /** Replies to what the human typed about a claim: spent today, and the most. */
  replies: { today: number; max: number; waiting: number };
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
  resolutions: Resolution[];
  /** An agent's answers to what the human typed, by the note each answers. */
  replies: Reply[];
  /** The queue of things to decide, most worth the human's time first. */
  next: NextItem[];
  /** The newest instructions, as stored. Null before the first. */
  instructions: InstructionsVersion | null;
  /** Lines left out somewhere because a hand-written file already says them. */
  dropped: DroppedNote[];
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
  kind: "extract" | "wording" | "garden" | "say";
  sessionId: string | null;
  /** `stopped`: the human stopped or archived its session from the page. */
  state: "running" | "succeeded" | "failed" | "stopped";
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
  | "hold"
  /**
   * Not a claim: a feature request or a wish for a mechanism. Takes `class`.
   * It is set aside, told to no agent and not proposed again.
   */
  | "set-aside"
  /** A claim after all: a set-aside item comes back as a proposal, held. */
  | "reclaim"
  /** Notes that a set-aside item was sent to the orchestrator to be built. */
  | "sent";
