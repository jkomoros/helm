/**
 * What helm does with claims: takes the human's decisions about them, queues
 * the messages the human types into sessions, has agents read those and tend
 * the record, and keeps the generated instructions in step with the claims.
 *
 * The rule everything here follows: only the human's own words and decisions
 * change what agents are told. An agent may propose a claim, point at words
 * that back one, suggest a link, a merge or a question, draft a tighter line,
 * and draft how claims that pull apart could cohere (a resolution). None of
 * that reaches a session, and no drafted word becomes a claim, until the
 * human has said yes to that one thing, on a method below that takes `by`. Every new or reworded claim
 * is held until the human says what it reaches, and a claim about an outward
 * act (pushing, merging, posting, deleting) stays held until the human
 * releases that one claim by name. Nothing in this file answers a permission
 * request or is consulted when one is. `docs/claims.md` has the reasoning.
 */

import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  EXTRACTOR_SYSTEM,
  extractorPrompt,
  readFindings,
  shownClaims,
  sortedByHuman,
  worthReading,
} from "./extract.ts";
import {
  type DraftedResolution,
  GARDENER,
  GARDENER_SYSTEM,
  gardenerBatch,
  gardenerPrompt,
  neighbours,
  readSuggestions,
} from "./gardener.ts";
import {
  document,
  type DroppedLine,
  instructionsFor,
  PREAMBLE,
  readWordings,
  type Told,
  toldFor,
  WRITER_SYSTEM,
  writerBatch,
  writerPrompt,
} from "./instructions.ts";
import {
  claimDigest,
  claimId,
  classedByHuman,
  isAside,
  isGone,
  looksOutward,
  MAX_KIND,
  MAX_TEXT,
  mayBearOutward,
  normalizeScope,
  parseScope,
  REPLY_AGENT,
  resolutionBasis,
  sameScope,
  scopeText,
  SENT_TAG,
} from "./policy.ts";
import { alreadySaid, handWrittenFiles, prepare } from "./handwritten.ts";
import {
  readSay,
  SAY_SYSTEM,
  type SayAbout,
  sayPrompt,
  threadOf,
} from "./say.ts";
import { nextQueue, scoreClaims } from "./score.ts";
import { importSeed, readSeed, type SeedResult } from "./seed.ts";
import type { ClaimFields, ClaimsStore } from "./store.ts";
import {
  type AppliedChange,
  type Claim,
  type ClaimAction,
  type ClaimClass,
  type ClaimLink,
  type ClaimLoad,
  type ClaimsRun,
  type ClaimsSnapshot,
  type ClaimsSummary,
  type ContextNote,
  type Decision,
  type DroppedNote,
  type GardenerStatus,
  type InstructionsVersion,
  LINK_TYPES,
  type LinkType,
  type NextItem,
  type Proposal,
  type QuestionAnswer,
  type QueuedSteer,
  type ReplyOutcome,
  type Resolution,
  type Scope,
} from "./types.ts";

export interface ClaimsConfig {
  /**
   * Whether helm may run agents for claims at all (reading typed messages,
   * drafting wordings, the gardener). Off, messages still queue, the human
   * can still edit claims, and the instructions are each claim in its own
   * words.
   */
  agents: boolean;
  /** The model that reads typed messages. A small one does. */
  extractModel: string;
  /** The model that drafts tighter lines for the instructions. */
  writerModel: string;
  gardenerModel: string;
  /** Messages read in one run, at most. */
  batchSize: number;
  /** Characters of messages in one run, at most. */
  batchChars: number;
  /** Minutes a typed message waits for others before a run reads it. */
  extractDelayMinutes: number;
  /** Seconds the claims must be quiet before a writer drafts lines. */
  writerDelaySeconds: number;
  /** Runs started in any 24 hours, at most, of each kind. */
  maxExtractRunsPerDay: number;
  maxWriterRunsPerDay: number;
  maxGardenerRunsPerDay: number;
  /**
   * Replies, in any 24 hours, to what the human types about a claim, a
   * question or a resolution. Each is one call on the gardener's model.
   */
  maxSayRunsPerDay: number;
  /** Tokens the gardener may spend in any 24 hours. */
  maxGardenerTokensPerDay: number;
  /** Minutes after a change to the claims before the gardener looks. */
  gardenerDelayMinutes: number;
  /** Hours between looks when nothing has changed. */
  gardenerSweepHours: number;
  /** Claims the gardener is shown in one pass. */
  gardenerBatchClaims: number;
  /** Open questions, at most. No agent adds one beyond this. */
  maxOpenQuestions: number;
  /**
   * Distinct sessions a nudge worded by a model must have been said in
   * before it is offered on the Next tab. Said in fewer, it waits in
   * Proposed. One offers everything at once, as before repeats counted.
   */
  offerAfterSessions: number;
  /** Minutes a run may take before it is given up. */
  runTimeoutMinutes: number;
}

export const DEFAULT_CLAIMS_CONFIG: ClaimsConfig = {
  agents: false,
  extractModel: "sonnet",
  writerModel: "opus",
  gardenerModel: "opus",
  batchSize: 20,
  batchChars: 40_000,
  extractDelayMinutes: 10,
  writerDelaySeconds: 300,
  maxExtractRunsPerDay: 12,
  maxWriterRunsPerDay: 2,
  maxGardenerRunsPerDay: 2,
  maxSayRunsPerDay: 20,
  maxGardenerTokensPerDay: 200_000,
  gardenerDelayMinutes: 15,
  gardenerSweepHours: 24,
  gardenerBatchClaims: 30,
  maxOpenQuestions: 50,
  offerAfterSessions: 2,
  runTimeoutMinutes: 10,
};

/** The least and most each number may be set to. */
export const CLAIMS_CONFIG_BOUNDS: Record<
  Exclude<
    keyof ClaimsConfig,
    "agents" | "extractModel" | "writerModel" | "gardenerModel"
  >,
  [number, number]
> = {
  batchSize: [1, 50],
  batchChars: [1_000, 200_000],
  extractDelayMinutes: [1, 24 * 60],
  writerDelaySeconds: [10, 24 * 3600],
  maxExtractRunsPerDay: [0, 48],
  maxWriterRunsPerDay: [0, 12],
  maxGardenerRunsPerDay: [0, 12],
  maxSayRunsPerDay: [0, 100],
  maxGardenerTokensPerDay: [0, 2_000_000],
  gardenerDelayMinutes: [1, 24 * 60],
  gardenerSweepHours: [1, 24 * 30],
  gardenerBatchClaims: [2, 60],
  maxOpenQuestions: [1, 200],
  offerAfterSessions: [1, 10],
  runTimeoutMinutes: [1, 60],
};

/** The title of every gardener pass's session. */
export const GARDENER_TITLE = "Claims gardener";

/** One call to an agent, as the host is asked to make it. */
export interface AgentCall {
  /**
   * `templates`: a look for suggested templates, which borrows the seam;
   * `coordinator`: the resource coordinator's look at a request;
   * `wait-judge`: a look at a session's free-text wait (docs/self-park.md);
   * `resume-rank`: the order a long resume queue goes in (resume-rank.ts);
   * `route`: the session news is for (route.ts).
   */
  kind:
    | ClaimsRun["kind"]
    | "templates"
    | "coordinator"
    | "wait-judge"
    | "resume-rank"
    | "route"
    | "idle-sweep";
  model: string;
  /** The whole system prompt. The agent gets no tools and no settings. */
  system: string;
  prompt: string;
  title: string;
  timeoutMs: number;
  /** The profile it runs on. Left out, the default profile. */
  profile?: string;
}

/**
 * Makes the call as an ordinary session of the host's driver. `result` is
 * the agent's final answer and what the provider says it cost, and rejects
 * when there is no answer.
 *
 * This is the one seam between claims and whatever runs agents. The host
 * implements it today by opening a session on its driver; a session spawned
 * through the agent bus fits the same shape (a session id now, an answer
 * later), and nothing above this type would change.
 */
/** What a call came back with, and what the provider says it cost. */
export interface AgentAnswer {
  text: string;
  tokens: number;
}

/**
 * What a call's answer rejects with when the human stopped its session (or
 * archived it) from the page. The run is recorded as stopped, not failed.
 */
export class AgentStopped extends Error {
  constructor(message = "Stopped by you.") {
    super(message);
    this.name = "AgentStopped";
  }
}

export type CallAgent = (
  call: AgentCall,
) => { sessionId: string; result: Promise<AgentAnswer> };

export interface ClaimsEngineOptions {
  store: ClaimsStore;
  config?: Partial<ClaimsConfig>;
  callAgent: CallAgent;
  /** Where the instructions are also kept as files, and the seed is found. */
  dataDir?: string;
  /** The permission mode new sessions start in, to show beside a release. */
  sessionMode?: () => string | null;
  /**
   * Whether a session's agent holds a claim's line now, going by the
   * session's own record of what it was given. Left out, nobody is known to
   * have been told anything, and no repeat is counted as one.
   */
  wasTold?: (sessionId: string, claimId: string) => boolean;
  /** Whether this helm has an orchestrator a set-aside item can be sent to. */
  canSend?: () => boolean;
  onChange?: (summary: ClaimsSummary) => void;
  now?: () => Date;
  /**
   * Whether timed runs are held now (quiet mode's demo, docs/quiet.md).
   * Nothing is armed while held; `reschedule` arms again when it ends.
   */
  held?: () => boolean;
}

/** A refusal the human should read, as opposed to a fault. */
export class ClaimsError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

type Reach = "inward" | "outward";

const DAY_MS = 24 * 60 * 60_000;
const MAX_STEER_CHARS = 6_000;
const MAX_CONTEXT_CHARS = 1_200;
const MAX_NOTE = 2_000;
const MAX_ATTEMPTS = 3;
/** The most suggested links and suggested changes left waiting at once. */
const MAX_WAITING_LINKS = 40;
const MAX_WAITING_CHANGES = 24;
const MAX_WAITING_RESOLUTIONS = 12;
/** Claims a reply is shown: the ones talked about, and the nearest to them. */
const SAY_CLAIMS = 12;
const SAY_NEIGHBOURS = 4;
const MAX_SAY_ATTEMPTS = 2;
/** Who settles a resolution the record has moved on from. */
const HELM = "helm";
const HISTORY_SHOWN = 60;
const DETAIL_HISTORY = 200;
const RUNS_SHOWN = 20;
const EXTRACTOR = "extractor";
/** Tokens an answer is allowed for, when judging whether a run fits. */
const ANSWER_ALLOWANCE = 6_000;

const BUDGET: Record<ClaimsRun["kind"], keyof ClaimsConfig> = {
  extract: "maxExtractRunsPerDay",
  wording: "maxWriterRunsPerDay",
  garden: "maxGardenerRunsPerDay",
  say: "maxSayRunsPerDay",
};

function unref(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === "object") timer.unref();
  else Deno.unrefTimer(timer);
}

function clamp(config: ClaimsConfig): ClaimsConfig {
  const result = { ...config };
  for (
    const [key, [least, most]] of Object.entries(CLAIMS_CONFIG_BOUNDS) as [
      keyof typeof CLAIMS_CONFIG_BOUNDS,
      [number, number],
    ][]
  ) {
    const value = Number(result[key]);
    result[key] = Number.isFinite(value)
      ? Math.min(most, Math.max(least, value))
      : DEFAULT_CLAIMS_CONFIG[key];
  }
  return result;
}

/** A guess at what a prompt costs, to keep a run inside the day's tokens. */
function estimateTokens(system: string, prompt: string): number {
  return Math.ceil((system.length + prompt.length) / 3) + ANSWER_ALLOWANCE;
}

/** The targets a note on which an agent may answer. */
const ANSWERED = new Set<ContextNote["target"]["kind"]>([
  "claim",
  "question",
  "resolution",
]);

/** A change the human made to one drafted change before applying it. */
export interface ResolveEdit {
  /** Which of the alternative's changes, by position. */
  index: number;
  text?: string;
  /** As written: `everywhere`, `repo:x (when ...)`. */
  scope?: string;
  reach?: Reach;
}

/** Where the notes of lines left out for hand-written files are kept. */
const DROPPED_KEY = "dropped-lines";
/** The most directories those notes are kept for. */
const MAX_DROPPED_NOTES = 50;

/** What a claim shows that is worked out, not stored. */
const DERIVED = new Set<string>(["status", "active"]);

export class ClaimsEngine {
  #store: ClaimsStore;
  #config: ClaimsConfig;
  #callAgent: CallAgent;
  #dataDir: string | undefined;
  #sessionMode: () => string | null;
  #wasTold: (sessionId: string, claimId: string) => boolean;
  #canSend: () => boolean;
  #onChange: (summary: ClaimsSummary) => void;
  #now: () => Date;
  #timers: Record<
    ClaimsRun["kind"],
    ReturnType<typeof setTimeout> | null
  > = { extract: null, wording: null, garden: null, say: null };
  /** When the gardener is next due, for the page. */
  #gardenAt: number | null = null;
  /** The run in progress. One at a time, of any kind. */
  #running: Promise<void> | null = null;
  /** When a run of each kind last failed, so the next one is not at once. */
  #failedAt: Record<ClaimsRun["kind"], number> = {
    extract: 0,
    wording: 0,
    garden: 0,
    say: 0,
  };
  /** The queue, kept until the record next changes. */
  #queued: { revision: number; items: NextItem[] } | null = null;
  /** How many claims the seed file holds, kept until the file changes. */
  #seedCounted: { stamp: string; claims: number } | null = null;
  #startedAt: number;
  #stopped = false;
  #isHeld: () => boolean;

  constructor(options: ClaimsEngineOptions) {
    this.#store = options.store;
    this.#config = clamp({ ...DEFAULT_CLAIMS_CONFIG, ...options.config });
    this.#callAgent = options.callAgent;
    this.#dataDir = options.dataDir;
    this.#sessionMode = options.sessionMode ?? (() => null);
    this.#wasTold = options.wasTold ?? (() => false);
    this.#canSend = options.canSend ?? (() => false);
    this.#onChange = options.onChange ?? (() => {});
    this.#now = options.now ?? (() => new Date());
    this.#startedAt = this.#now().getTime();
    this.#isHeld = options.held ?? (() => false);
  }

  /** Settles what a previous process left open, and picks the work back up. */
  start(): void {
    this.#store.recoverRuns();
    this.#store.recoverSteers(MAX_ATTEMPTS);
    this.#guard("starting claims", () => {
      this.#reflag();
      this.#refreshDocument();
      this.#schedule();
    });
  }

  /**
   * Once per database, after `looksOutward` was narrowed: works out again
   * the `flagged` mark of each claim the human has not yet said the kind
   * of. A mark the old wide list explains (it matched the claim's words,
   * its condition or a quote) stands only if the narrow list matches the
   * words or the condition; a mark the old list does not explain came from
   * the seed or the extractor's own reading, and stays. A claim they have
   * decided, and one that has gone, is left as it is. The mark only
   * pre-selects an answer on the card, so this changes nothing agents are
   * told.
   */
  #reflag(): void {
    if (this.#store.meta("flagged") === "2") return;
    this.#store.transaction(() => {
      for (const claim of this.#store.claims()) {
        if (claim.outward !== null || isGone(claim)) continue;
        const words = [claim.text, claim.scope.when ?? ""];
        const narrow = words.some(looksOutward);
        const explained = [
          ...words,
          ...claim.sources.map((source) => source.quote),
        ].some(mayBearOutward);
        const flagged = narrow || (claim.flagged && !explained);
        if (flagged !== claim.flagged) {
          this.#store.amend(
            claim.id,
            { flagged },
            HELM,
            "reflag",
            "The list of words that read as an outward act was narrowed.",
          );
        }
      }
      this.#store.setMeta("flagged", "2");
    });
  }

  stop(): void {
    this.#stopped = true;
    for (const kind of ["extract", "wording", "garden", "say"] as const) {
      const timer = this.#timers[kind];
      if (timer !== null) clearTimeout(timer);
      this.#timers[kind] = null;
    }
  }

  /** Resolves when no run is in progress. For tests. */
  async settled(): Promise<void> {
    while (this.#running) await this.#running;
  }

  /** Runs something that must not take its caller down with it. */
  #guard(what: string, body: () => void): void {
    try {
      body();
    } catch (error) {
      console.error(`helm: ${what} failed`, error);
    }
  }

  // Reading

  #seedDir(): string | undefined {
    return this.#dataDir && join(this.#dataDir, "claims-seed");
  }

  /** How many claims a seed not yet loaded holds. Null when there is none. */
  #seedWaiting(): number | null {
    const directory = this.#seedDir();
    if (!directory || this.#store.meta("seed-imported")) return null;
    const file = join(directory, "claims.json");
    try {
      const stat = statSync(file);
      if (!stat.isFile()) return null;
      const stamp = `${stat.mtimeMs} ${stat.size}`;
      if (this.#seedCounted?.stamp !== stamp) {
        let claims = 0;
        try {
          const seed = JSON.parse(readFileSync(file, "utf8")) as {
            claims?: unknown;
          };
          if (Array.isArray(seed?.claims)) claims = seed.claims.length;
        } catch {
          // Not readable as a seed: the load itself will say so.
        }
        this.#seedCounted = { stamp, claims };
      }
      return this.#seedCounted.claims;
    } catch {
      return null;
    }
  }

  /**
   * What waits for the human, the most worth their minute first. Worked out
   * from the record by `nextQueue`, with or without agents.
   */
  #queue(claims?: Claim[], links?: ClaimLink[]): NextItem[] {
    const revision = this.#store.revision();
    if (this.#queued?.revision === revision) return this.#queued.items;
    const all = claims ?? this.#store.claims();
    const digests = new Map(all.map((claim) => [claim.id, claimDigest(claim)]));
    const items = nextQueue({
      claims: all,
      links: links ?? this.#store.links(),
      questions: this.#store.questions(),
      proposals: this.#store.proposals(),
      resolutions: this.#store.resolutions(),
      wordings: this.#store.wordings(),
      // A recommendation is for the words it was made about.
      recommended: new Map(
        this.#store.recommendations().filter((item) =>
          digests.get(item.claimId) === item.digest
        ).map((item) => [item.claimId, item.why]),
      ),
      offerAfter: this.#config.offerAfterSessions,
      now: this.#now(),
    });
    this.#queued = { revision, items };
    return items;
  }

  /** A few counts, cheap enough to send with every change. */
  summary(): ClaimsSummary {
    const seed = this.#seedWaiting();
    return {
      revision: this.#store.revision(),
      ...this.#store.counts(),
      offerAfterSessions: this.#config.offerAfterSessions,
      canSend: this.#canSend(),
      openQuestions: this.#store.openQuestions(),
      suggestions: this.#store.openProposals() + this.#store.waitingWordings(),
      queued: this.#store.queuedCount(),
      seedAvailable: seed !== null,
      seedClaims: seed ?? 0,
      next: this.#queue().length,
      replies: {
        today: this.#store.runsSince("say", this.#since()).runs,
        max: this.#config.agents ? this.#config.maxSayRunsPerDay : 0,
        waiting: this.#store.waitingReplies(),
      },
      instructionsVersion: this.#store.instructions()?.version ?? null,
      agents: this.#config.agents,
      gardener: this.#gardenerStatus(),
      sessionMode: this.#sessionMode(),
    };
  }

  /** Everything the claims view shows. `claimId` adds that claim's record. */
  snapshot(claimId?: string): ClaimsSnapshot {
    const claims = this.#store.claims();
    const links = this.#store.links();
    const scores = scoreClaims(claims, links, this.#now());
    const worth = (ids: string[]) =>
      Math.max(0, ...ids.map((id) => scores[id]?.priority ?? 0));
    return {
      summary: this.summary(),
      claims,
      links,
      context: this.#store.context(),
      scores,
      // The questions about the claims that matter most and are most in
      // doubt come first, whoever asked and in whatever order.
      questions: this.#store.questions().sort((a, b) =>
        worth(b.claimIds) - worth(a.claimIds) || a.rank - b.rank
      ),
      wordings: this.#store.wordings().filter((wording) => wording.line),
      proposals: this.#store.proposals(),
      resolutions: this.#store.resolutions().filter((resolution) =>
        resolution.state === "open"
      ),
      replies: this.#store.replies(),
      next: this.#queue(claims, links),
      instructions: this.#store.instructions() ?? null,
      dropped: this.#dropped(),
      history: this.#store.history(HISTORY_SHOWN),
      runs: this.#store.runs(RUNS_SHOWN),
      detail: claimId && this.#store.has(claimId)
        ? { claimId, history: this.#store.history(DETAIL_HISTORY, claimId) }
        : null,
    };
  }

  /**
   * What a session is told, to add to its system prompt: the lines of the
   * active claims that reach its repository and provider. Worked out from
   * the claims as they are now.
   */
  instructionsFor(session: { repoName: string; provider: string }): string {
    return instructionsFor(
      this.#store.claims({ sources: false, active: true }),
      this.#store.approvedWordings(),
      { repo: session.repoName, provider: session.provider },
    );
  }

  /**
   * What one session is told now, with the claims it names and a digest
   * to know it by. With `cwd`, a line that a hand-written file the session's
   * provider loads there already says is left out, and noted where the
   * human can see it. `profiles` are login directories: nothing in them is
   * read.
   */
  told(session: {
    repoName: string;
    provider: string;
    cwd?: string;
    profiles?: string[];
  }): Told {
    const files = session.cwd
      ? prepare(handWrittenFiles(
        { cwd: session.cwd, provider: session.provider },
        session.profiles ?? [],
      ))
      : [];
    const told = toldFor(
      this.#store.claims({ sources: false, active: true }),
      this.#store.approvedWordings(),
      { repo: session.repoName, provider: session.provider },
      files.length > 0 ? (line) => alreadySaid(line, files) : undefined,
    );
    if (session.cwd) {
      this.#noteDropped(session.provider, session.cwd, told.dropped);
    }
    return told;
  }

  /** The lines left out, per provider and directory, newest first. */
  #dropped(): DroppedNote[] {
    try {
      const notes = JSON.parse(this.#store.meta(DROPPED_KEY) ?? "[]");
      return Array.isArray(notes) ? notes as DroppedNote[] : [];
    } catch {
      return [];
    }
  }

  /** Keeps what was left out for one directory, when it changed. */
  #noteDropped(provider: string, cwd: string, lines: DroppedLine[]): void {
    const notes = this.#dropped();
    const before = notes.find((note) =>
      note.provider === provider && note.cwd === cwd
    );
    const same = (a: DroppedLine[], b: DroppedLine[]) =>
      JSON.stringify(a) === JSON.stringify(b);
    if (before ? same(before.lines, lines) : lines.length === 0) return;
    const rest = notes.filter((note) => note !== before);
    const kept = lines.length > 0
      ? [{ provider, cwd, ts: this.#now().toISOString(), lines }, ...rest]
      : rest;
    this.#store.setMeta(
      DROPPED_KEY,
      JSON.stringify(kept.slice(0, MAX_DROPPED_NOTES)),
    );
    const version = this.#store.instructions();
    if (version) this.#writeFiles(version, false);
    this.#onChange(this.summary());
  }

  /**
   * Keeps the stored document, and its file, the same as what the claims
   * now amount to. Code writes it; no agent's text goes in unapproved.
   */
  #refreshDocument(): void {
    const made = document(
      this.#store.claims({ sources: false, active: true }),
      this.#store.approvedWordings(),
    );
    const stored = this.#store.instructions();
    if (stored ? stored.content === made.content : made.content === "") return;
    this.#writeFiles(this.#store.writeInstructions(made), true);
  }

  /**
   * Writes the document as a file, with a note of each line left out
   * somewhere because a hand-written file already says it. `history` keeps
   * a copy of this version beside it.
   */
  #writeFiles(version: InstructionsVersion, history: boolean): void {
    if (!this.#dataDir) return;
    const header = `<!-- Generated by helm from its claims (version ${
      String(version.version)
    }, ${version.ts}). Do not edit: change the claims instead. Each session is given the lines that apply to it. -->`;
    const text = `${header}\n\n${PREAMBLE}\n\n${version.content}\n`;
    const notes = this.#dropped();
    const left = notes.length === 0 ? "" : [
      "",
      "<!-- Not part of what agents are told. -->",
      "",
      "## Left out where a hand-written file already says it",
      "",
      "helm read these files and did not change them. A line is left out " +
      "only for sessions of that provider in that directory.",
      "",
      ...notes.flatMap((note) => [
        `### ${note.provider} sessions in ${note.cwd}`,
        "",
        ...note.lines.map((line) =>
          `- [${line.claimId}] ${line.line} (said in ${line.path})`
        ),
        "",
      ]),
    ].join("\n");
    try {
      const directory = join(this.#dataDir, "claims");
      mkdirSync(join(directory, "history"), { recursive: true });
      writeFileSync(join(directory, "instructions.md"), text + left);
      if (history) {
        writeFileSync(
          join(directory, "history", `v${String(version.version)}.md`),
          text,
        );
      }
    } catch (error) {
      console.error("helm: writing the instructions file failed", error);
    }
  }

  /** After the human changed something: the gardener has something to look at. */
  #changed(byHuman = true): void {
    this.#guard("keeping the instructions in step", () => {
      this.#sweepResolutions();
      this.#refreshDocument();
      if (byHuman) this.#markDirty();
      this.#schedule();
      this.#onChange(this.summary());
    });
  }

  /** Notes that the record changed since the gardener last looked. */
  #markDirty(): void {
    if (!this.#store.meta("gardener-dirty")) {
      this.#store.setMeta("gardener-dirty", this.#now().toISOString());
    }
  }

  // The human's decisions. `by` is who the web half authenticated.

  #reach(reach: Reach | undefined): ClaimFields {
    // "inward" is the human saying it is about how agents work: it is let
    // go. "outward" is the human saying it touches an act on the world: it
    // stays held, and releasing it is a separate act, by name.
    if (reach === "inward") return { held: false, outward: false };
    if (reach === "outward") return { held: true, outward: true };
    return {};
  }

  #words(text: string | undefined): string {
    const words = (text ?? "").replace(/\s+/g, " ").trim();
    if (!words) throw new ClaimsError("empty-claim", "Write the claim.");
    if (words.length > MAX_TEXT) {
      throw new ClaimsError("long-claim", "Keep a claim to a sentence or two.");
    }
    return words;
  }

  #scope(written: string | undefined, fallback: Scope): Scope {
    return written === undefined || !written.trim()
      ? fallback
      : parseScope(written);
  }

  /**
   * A claim the human made: in words they typed, or (`drafted`) in words an
   * agent drafted that they applied from a card that showed them. Held
   * unless they said inward. Typed words are their own quote. Drafted words
   * are not a quote of theirs, even changed before applying: the claim
   * carries the quotes of the claim it came from (`carry`) instead.
   */
  #createTyped(
    text: string | undefined,
    fields: {
      scope: Scope;
      load: ClaimLoad;
      kind?: string;
      reach?: Reach;
      context: string | null;
      replaces?: string;
      drafted?: { by: string; edited: boolean; carry?: Claim; note: string };
    },
    by: string,
  ): Claim {
    const words = this.#words(text);
    return this.#store.transaction(() => {
      const now = this.#now().toISOString();
      const claim = this.#store.write(
        {
          id: claimId(words, (id) => this.#store.has(id)),
          text: words,
          kind: (fields.kind ?? "").slice(0, MAX_KIND),
          scope: normalizeScope(fields.scope),
          load: fields.load,
          integrity: "owner",
          author: fields.drafted && !fields.drafted.edited
            ? fields.drafted.by
            : `owner:${by}`,
          held: true,
          outward: null,
          flagged: looksOutward(words) || looksOutward(fields.scope.when ?? ""),
          confirmedAt: now,
          replaces: fields.replaces ?? null,
          ...this.#reach(fields.reach),
        },
        by,
        fields.drafted?.note ?? null,
      );
      if (fields.drafted) {
        if (fields.drafted.carry) {
          this.#carryQuotes(fields.drafted.carry, claim.id, by);
        }
      } else {
        this.#store.addSource({
          claimId: claim.id,
          quote: words,
          stance: "for",
          context: fields.context,
          kind: "view",
          sessionId: null,
          messageRef: null,
          repo: null,
          statedAt: now,
          attachedBy: by,
        });
      }
      return this.#store.claim(claim.id)!;
    });
  }

  /**
   * Puts the quotes that back one claim under a claim made from it. They
   * are the human's typed words either way; this only says they bear on the
   * new claim too, on the human's apply.
   */
  #carryQuotes(from: Claim, to: string, by: string): void {
    for (const source of from.sources) {
      if (source.stance !== "for") continue;
      const { id: _id, createdAt: _createdAt, ...quote } = source;
      this.#store.addSource({ ...quote, claimId: to, attachedBy: by });
    }
  }

  /** A steer typed into the claims view: the human's words, on record at once. */
  add(
    text: string,
    fields: { scope?: string; reach?: Reach },
    by: string,
  ): Claim {
    const claim = this.#createTyped(text, {
      scope: this.#scope(fields.scope, {}),
      load: "medium",
      reach: fields.reach,
      context: null,
    }, by);
    this.#changed();
    return claim;
  }

  #require(id: string): Claim {
    const claim = this.#store.claim(id);
    if (!claim) throw new ClaimsError("no-claim", "No such claim.");
    return claim;
  }

  /** The fields a yes from the human sets. */
  #confirmed(claim: Claim, reach: Reach | undefined): ClaimFields {
    return {
      retracted: false,
      beside: null,
      integrity: "owner",
      confirmedAt: this.#now().toISOString(),
      supersededBy: null,
      // Words nobody had read are not let go on a bare yes, and neither is
      // a claim brought back after it was withdrawn or replaced.
      ...(claim.integrity === "unscreened" || isGone(claim)
        ? { held: true }
        : {}),
      ...this.#reach(reach),
    };
  }

  update(
    id: string,
    action: ClaimAction,
    fields: {
      text?: string;
      scope?: string;
      load?: ClaimLoad;
      supersededBy?: string;
      note?: string;
      reach?: Reach;
      /** For `set-aside`: which of the two it is. */
      class?: ClaimClass;
    },
    by: string,
  ): Claim {
    const result = this.#store.transaction(() =>
      this.#update(this.#require(id), action, fields, by)
    );
    this.#changed();
    return this.#store.claim(result?.id ?? id)!;
  }

  #update(
    claim: Claim,
    action: ClaimAction,
    fields: Parameters<ClaimsEngine["update"]>[2],
    by: string,
  ): Claim | undefined {
    const { id } = claim;
    const note = fields.note?.trim().slice(0, MAX_NOTE) || null;
    switch (action) {
      case "confirm": {
        if (isAside(claim)) {
          throw new ClaimsError(
            "set-aside",
            "This was set aside as not a claim. Say it is a claim after all first.",
          );
        }
        // The card may carry where it should apply, pre-selected from where
        // it was said: the human's yes is to the words in that place.
        const scope = fields.scope === undefined || !fields.scope.trim()
          ? undefined
          : parseScope(fields.scope);
        const moved = scope !== undefined && !sameScope(scope, claim.scope);
        return this.#store.amend(
          id,
          {
            ...this.#confirmed(claim, fields.reach),
            ...(moved
              ? {
                scope: normalizeScope(scope),
                flagged: claim.flagged || looksOutward(scope.when ?? ""),
              }
              : {}),
          },
          by,
          action,
          note,
        );
      }
      case "set-aside": {
        if (fields.class !== "feature" && fields.class !== "mechanism") {
          throw new ClaimsError(
            "no-class",
            "Say which it is: a feature request, or something to enforce mechanically.",
          );
        }
        if (isGone(claim)) {
          throw new ClaimsError("gone", "This claim is no longer in play.");
        }
        return this.#setAside(claim, fields.class, by, note);
      }
      case "reclaim":
        if (!isAside(claim)) {
          throw new ClaimsError("not-aside", "This is a claim already.");
        }
        // Back as a proposal: held, its kind not yet said, its wording no
        // more confirmed than it was. Their word on the class stays, so no
        // agent sets it aside again.
        return this.#store.amend(
          id,
          { class: "nudge", classBy: by, held: true, outward: null },
          by,
          action,
          note,
        );
      case "sent":
        if (!isAside(claim)) {
          throw new ClaimsError("not-aside", "Only what is set aside is sent.");
        }
        return this.#store.amend(
          id,
          { sentAt: this.#now().toISOString() },
          by,
          action,
          note,
        );
      case "reject":
        return this.#store.amend(id, { retracted: true }, by, action, note);
      case "restore":
        if (claim.status !== "superseded" && claim.status !== "retracted") {
          throw new ClaimsError("not-gone", "This claim is still on record.");
        }
        // Back on record, and told to no agent until the human says which
        // kind it is, as with any claim they have not yet let go.
        return this.#store.amend(
          id,
          { supersededBy: null, retracted: false, held: true, outward: null },
          by,
          action,
          note,
        );
      case "hold":
        return this.#store.amend(id, { held: true }, by, action, note);
      case "release-hold":
        if (isAside(claim)) {
          throw new ClaimsError(
            "set-aside",
            "This was set aside as not a claim, and is told to no agent.",
          );
        }
        // Only words the human has said yes to can be let go by name.
        if (claim.integrity !== "owner" || claim.status !== "standing") {
          throw new ClaimsError(
            "not-confirmed",
            "Confirm the claim's wording before releasing it.",
          );
        }
        if (claim.outward === true) {
          // helm cannot yet hold each such act for the human's go, so the
          // claim is kept on record and told to no agent.
          throw new ClaimsError(
            "outward-kept",
            "A claim that would let agents act on their own is recorded as yours, and not told to agents.",
          );
        }
        if (claim.outward !== false) {
          // No claim reaches agents before the human has said which kind
          // it is.
          throw new ClaimsError(
            "no-reach",
            "Say first whether to teach it to agents or just record it.",
          );
        }
        return this.#store.amend(id, { held: false }, by, action, note);
      case "edit": {
        if (claim.supersededBy !== null) {
          const next = this.#store.claim(claim.supersededBy);
          throw new ClaimsError(
            "superseded",
            `This claim was replaced by “${
              (next?.text ?? claim.supersededBy).slice(0, 200)
            }”. Edit that one, or bring this one back first.`,
          );
        }
        const text = fields.text === undefined
          ? undefined
          : this.#words(fields.text);
        const scope = fields.scope === undefined
          ? undefined
          : parseScope(fields.scope);
        const reworded = text !== undefined && text !== claim.text;
        const moved = scope !== undefined && !sameScope(scope, claim.scope);
        const edited = this.#store.amend(
          id,
          {
            text,
            scope,
            load: fields.load,
            // New words, or the same words reaching further, are not what
            // was let go before: held again until the human says.
            ...(reworded || moved ? { held: true, outward: null } : {}),
            ...(reworded
              ? {
                // The human's own wording needs no further yes.
                retracted: false,
                beside: null,
                integrity: "owner",
                confirmedAt: this.#now().toISOString(),
              }
              : {}),
            ...(reworded || moved
              ? {
                flagged: claim.flagged || looksOutward(text ?? "") ||
                  looksOutward(scope?.when ?? ""),
              }
              : {}),
            // What the words reach is said only of words the human has
            // said yes to: theirs after this edit, or theirs before it.
            ...(reworded || claim.integrity === "owner"
              ? this.#reach(fields.reach)
              : {}),
          },
          by,
          action,
          note,
        );
        if (reworded) {
          this.#store.addSource({
            claimId: id,
            quote: text,
            stance: "for",
            context: `Reworded from: ${claim.text}`,
            kind: "view",
            sessionId: null,
            messageRef: null,
            repo: null,
            statedAt: this.#now().toISOString(),
            attachedBy: by,
          });
        }
        return edited;
      }
      case "supersede": {
        let replacement = fields.supersededBy;
        if (replacement) {
          const other = this.#store.claim(replacement);
          if (replacement === id || !other || isGone(other)) {
            throw new ClaimsError("no-claim", "No such claim to replace it.");
          }
        } else {
          replacement = this.#createTyped(fields.text, {
            scope: this.#scope(fields.scope, claim.scope),
            load: fields.load ?? claim.load,
            kind: claim.kind,
            reach: fields.reach,
            context: `Replaces: ${claim.text}`,
            replaces: id,
          }, by).id;
        }
        return this.#store.amend(
          id,
          { supersededBy: replacement },
          by,
          action,
          note,
        );
      }
    }
  }

  /**
   * Sets an item aside as not a claim: a feature request or a wish for a
   * mechanism. A demotion only: it is held, in no queue and told to no
   * agent, and a question left about nothing but set-aside items is closed.
   * `by` is the human, or an agent where `#mayClass` allowed it.
   */
  #setAside(
    claim: Claim,
    kind: Exclude<ClaimClass, "nudge">,
    by: string,
    note: string | null,
  ): Claim | undefined {
    const amended = this.#store.amend(
      claim.id,
      { class: kind, classBy: by, held: true },
      by,
      "set-aside",
      note,
    );
    const claims = new Map(
      this.#store.claims({ sources: false }).map((claim) => [claim.id, claim]),
    );
    for (const question of this.#store.questions()) {
      if (question.state !== "open") continue;
      if (!question.claimIds.includes(claim.id)) continue;
      const left = question.claimIds.some((id) => {
        const other = claims.get(id);
        return other && !isGone(other) && !isAside(other);
      });
      if (!left) {
        this.#store.settleQuestion(question.id, "dismissed", null, HELM);
      }
    }
    return amended;
  }

  /**
   * Whether an agent's class may set a claim aside on its own: only one the
   * human has never affirmed or sorted, and that no agent is told. Setting
   * aside can then change nothing about what agents are told. For any other
   * claim an agent may only suggest it, on a card.
   */
  #mayClass(claim: Claim): boolean {
    return !isGone(claim) && !isAside(claim) && !claim.active &&
      claim.integrity !== "owner" && !classedByHuman(claim);
  }

  /**
   * The human's answer to a question: what happens to each claim in it. An
   * option's words are never made into a claim or a quote; picking one is
   * recorded as a decision. The only new words are a `narrow`: ones the
   * human typed, or ones an agent drafted on the option they picked, shown
   * on the card and sent back as shown or as they changed them. The answer
   * keeps what it changed, so it can be taken back.
   */
  answer(
    questionId: string,
    answer: { option?: number; decisions?: Decision[]; dismiss?: boolean },
    by: string,
  ): { created: string[] } {
    const question = this.#store.question(questionId);
    if (!question) throw new ClaimsError("no-question", "No such question.");
    if (question.state !== "open") {
      throw new ClaimsError("answered", "This question is already settled.");
    }
    const result = this.#store.transaction(() => {
      if (answer.dismiss) {
        this.#store.settleQuestion(questionId, "dismissed", null, by);
        return { created: [] };
      }
      const option = question.options.find((option) =>
        option.n === answer.option
      );
      // A drafted narrowing is read off the option below, never sent back
      // through here as if the human had typed it.
      const decisions: Decision[] = answer.decisions?.length
        ? answer.decisions
        : (option?.effects ?? []).map(({ claimId, effect, by }) => ({
          claimId,
          effect,
          ...(by ? { by } : {}),
        }));
      if (decisions.length === 0) {
        throw new ClaimsError(
          "no-answer",
          "Say what should happen to each claim.",
        );
      }
      const seen = new Set<string>();
      const record: QuestionAnswer = {
        option: option ? { n: option.n, text: option.text } : null,
        decisions: [],
        undo: [],
        created: [],
      };
      const label = `Answered “${question.question.slice(0, 200)}”` +
        (option ? ` with option ${option.n}: ${option.text}` : "");
      for (const decision of decisions) {
        if (
          !question.claimIds.includes(decision.claimId) ||
          seen.has(decision.claimId)
        ) {
          throw new ClaimsError(
            "bad-answer",
            "An answer names each of the question's claims once at most.",
          );
        }
        seen.add(decision.claimId);
        const claim = this.#require(decision.claimId);
        let changes: ClaimFields;
        switch (decision.effect) {
          case "keep":
            changes = this.#confirmed(claim, decision.reach);
            break;
          case "withdraw":
            changes = { retracted: true };
            break;
          case "narrow": {
            // What the option picked drafted for this claim, if anything.
            const draft = option?.effects?.find((effect) =>
              effect.claimId === claim.id && effect.effect === "narrow" &&
              (effect.text !== undefined || effect.scope !== undefined)
            );
            const typed = decision.text?.replace(/\s+/g, " ").trim();
            const draftText = draft ? draft.text ?? claim.text : undefined;
            const draftScope = draft?.scope ?? claim.scope;
            const words = typed || draftText;
            const scope = decision.scope?.trim()
              ? parseScope(decision.scope)
              : draftScope;
            const edited = words !== draftText ||
              !sameScope(scope, draftScope);
            const drafter = option?.effectsBy ?? question.by;
            const narrowed = this.#createTyped(words ?? "", {
              scope,
              load: claim.load,
              kind: claim.kind,
              reach: decision.reach,
              context: `Answer to: ${question.question}`,
              replaces: claim.id,
              ...(draft
                ? {
                  drafted: {
                    by: drafter,
                    edited,
                    carry: claim,
                    note:
                      `Drafted by ${drafter} on option ${option?.n}: “${draftText}” for ${
                        scopeText(draftScope)
                      }. ${
                        edited
                          ? "Changed by you before applying."
                          : "Applied as shown."
                      }`,
                  },
                }
                : {}),
            }, by);
            record.created.push(narrowed.id);
            changes = { supersededBy: narrowed.id };
            break;
          }
          case "replace": {
            const other = decision.by && this.#store.claim(decision.by);
            if (!other || other.id === claim.id || isGone(other)) {
              throw new ClaimsError("no-claim", "No such claim to replace it.");
            }
            changes = { supersededBy: other.id };
            break;
          }
          default:
            throw new ClaimsError("bad-answer", "No such effect.");
        }
        const before: Record<string, unknown> = {};
        const after: Record<string, unknown> = {};
        for (const key of Object.keys(changes) as (keyof ClaimFields)[]) {
          if (JSON.stringify(claim[key]) === JSON.stringify(changes[key])) {
            continue;
          }
          before[key] = claim[key];
          after[key] = changes[key];
        }
        this.#store.amend(claim.id, changes, by, decision.effect, label);
        record.undo.push({
          claimId: claim.id,
          before,
          after,
          seq: this.#store.lastChange(claim.id),
        });
        record.decisions.push({
          claimId: claim.id,
          effect: decision.effect,
          ...(decision.effect === "replace" ? { by: decision.by } : {}),
          ...(decision.reach ? { reach: decision.reach } : {}),
        });
      }
      this.#store.settleQuestion(questionId, "answered", record, by);
      return { created: record.created };
    });
    this.#changed();
    return result;
  }

  /**
   * Takes an answer back: each claim it changed goes back to how it was,
   * where nothing has changed it since, a claim typed while answering is
   * withdrawn, and the question is open again.
   */
  reopen(questionId: string, by: string): void {
    const question = this.#store.question(questionId);
    if (!question) throw new ClaimsError("no-question", "No such question.");
    if (question.state === "open") return;
    this.#store.transaction(() => {
      const note = `Reopened “${question.question.slice(0, 200)}”`;
      for (const entry of question.answer?.undo ?? []) {
        const claim = this.#store.claim(entry.claimId);
        if (!claim) continue;
        // Changed since the answer (reworded, moved, released): it is no
        // longer the claim the answer was about, and stays as it is.
        if (this.#store.lastChange(claim.id) !== entry.seq) {
          this.#store.record(
            claim.id,
            by,
            "reopen",
            `${note}. Left as it is: it has changed since that answer.`,
          );
          continue;
        }
        const back: Record<string, unknown> = {};
        for (const key of Object.keys(entry.after) as (keyof ClaimFields)[]) {
          // An answer from before a field existed, or after it went.
          if (!(key in claim) || DERIVED.has(key)) continue;
          if (JSON.stringify(claim[key]) === JSON.stringify(entry.after[key])) {
            back[key] = entry.before[key];
          }
        }
        this.#store.amend(claim.id, back as ClaimFields, by, "reopen", note);
      }
      for (const id of question.answer?.created ?? []) {
        const claim = this.#store.claim(id);
        if (claim && !isGone(claim)) {
          this.#store.amend(id, { retracted: true }, by, "reopen", note);
        }
      }
      this.#store.reopenQuestion(questionId);
    });
    this.#changed();
  }

  /**
   * The human on how two claims bear on each other: stating a link (which is
   * then confirmed, theirs), or saying yes or no to one an agent suggested.
   */
  link(
    change:
      | { add: { from: string; type: LinkType; target: string; why?: string } }
      | { id: number; state: "confirmed" | "rejected" },
    by: string,
  ): ClaimLink {
    const link = this.#store.transaction(() => {
      if ("id" in change) {
        const link = this.#store.setLinkState(change.id, change.state, by);
        if (!link) throw new ClaimsError("no-link", "No such link.");
        return link;
      }
      const { from, type, target } = change.add;
      if (!LINK_TYPES.includes(type)) {
        throw new ClaimsError("bad-link", "No such kind of link.");
      }
      this.#require(from);
      this.#require(target);
      if (from === target) {
        throw new ClaimsError("bad-link", "A claim cannot link to itself.");
      }
      const added = this.#store.addLink({
        from,
        type,
        target,
        by,
        state: "confirmed",
        why: change.add.why?.trim().slice(0, MAX_NOTE) || null,
      });
      if (added) return added;
      // It was suggested already: the human stating it confirms it.
      const there = this.#store.links().find((link) =>
        link.type === type &&
        ((link.from === from && link.target === target) ||
          (link.from === target && link.target === from))
      )!;
      return this.#store.setLinkState(there.id, "confirmed", by)!;
    });
    this.#changed();
    return link;
  }

  /**
   * Something the human typed about a claim, a link, a question, a
   * resolution or a group of claims (a `cluster`, named by the claims'
   * `kind`). Kept as their words, and a reason for the gardener to look
   * again. On a claim, a question or a resolution, with agents on, it is
   * also put to an agent, whose reply is shown under it (`reply`).
   */
  addContext(target: ContextNote["target"], text: string, by: string) {
    const words = text.trim().slice(0, MAX_NOTE);
    if (!words) throw new ClaimsError("empty-note", "Write the note.");
    const exists = target.kind === "claim"
      ? this.#store.has(target.id)
      : target.kind === "link"
      ? this.#store.link(Number(target.id)) !== undefined
      : target.kind === "question"
      ? this.#store.question(target.id) !== undefined
      : target.kind === "resolution"
      ? this.#store.resolution(Number(target.id)) !== undefined
      : target.kind === "cluster" && target.id.length <= MAX_KIND;
    if (!exists) throw new ClaimsError("no-target", "Nothing to note that on.");
    const answering = this.#config.agents && ANSWERED.has(target.kind) &&
      this.#config.maxSayRunsPerDay > 0;
    const note = this.#store.transaction(() => {
      const note = this.#store.addContext({ target, text: words, by });
      if (target.kind === "claim") {
        this.#store.record(target.id, by, "context", words);
      }
      if (answering) this.#store.awaitReply(note.id);
      return note;
    });
    this.#changed();
    return { ...note, answering };
  }

  /**
   * The human's press on a drafted resolution: one alternative, applied
   * whole in one transaction, or the resolution set aside. This is the only
   * way an agent's drafted words become a claim. What is applied is what
   * the stored alternative drafted, change for change; `edits` may alter
   * the words and scope of a drafted `revise` or `add` and say what each
   * kept or new claim reaches, and nothing else. Refused when a claim it
   * names has changed since it was drafted: its words are then about a
   * record that is no longer there.
   */
  resolve(
    id: number,
    decision: {
      alternative?: number;
      edits?: ResolveEdit[];
      /** Put what the human typed in its thread under the changed claims. */
      quotes?: boolean;
      dismiss?: boolean;
    },
    by: string,
  ): { created: string[] } {
    const resolution = this.#store.resolution(id);
    if (!resolution) {
      throw new ClaimsError("no-resolution", "No such resolution.");
    }
    if (resolution.state === "applied" || resolution.state === "dismissed") {
      throw new ClaimsError("settled", "This resolution is already settled.");
    }
    if (resolution.state === "stale" || this.#moved(resolution)) {
      if (resolution.state === "open") {
        this.#store.settleResolution(id, "stale", null, HELM);
        this.#changed();
      }
      throw new ClaimsError(
        "stale",
        "A claim it names has changed since this was drafted. Nothing was applied.",
      );
    }
    if (decision.dismiss) {
      this.#store.settleResolution(id, "dismissed", null, by);
      this.#changed();
      return { created: [] };
    }
    const alternative = resolution.alternatives.find((alternative) =>
      alternative.n === decision.alternative
    );
    if (!alternative) {
      throw new ClaimsError("bad-resolution", "Say which alternative.");
    }
    const edits = new Map<number, ResolveEdit>();
    for (const edit of decision.edits ?? []) {
      const change = alternative.changes[edit.index];
      const drafts = change?.effect === "revise" || change?.effect === "add";
      if (
        !change || edits.has(edit.index) ||
        ((edit.text !== undefined || edit.scope !== undefined) && !drafts) ||
        (edit.reach !== undefined && change.effect === "withdraw")
      ) {
        throw new ClaimsError(
          "bad-resolution",
          "That is not a change this resolution drafted.",
        );
      }
      edits.set(edit.index, edit);
    }
    const said = decision.quotes === false ? [] : this.#saidFor(resolution);
    const result = this.#store.transaction(() => {
      const applied: AppliedChange[] = [];
      const created: string[] = [];
      const now = this.#now().toISOString();
      const label =
        `Resolution ${id}, alternative ${alternative.n}, drafted by ${resolution.by}` +
        (resolution.why ? `: ${resolution.why.slice(0, 300)}` : "");
      alternative.changes.forEach((change, index) => {
        const edit = edits.get(index);
        const claim = this.#require(change.claimId);
        const reach = edit?.reach;
        if (change.effect === "keep") {
          this.#store.amend(
            claim.id,
            this.#confirmed(claim, reach),
            by,
            "resolve",
            label,
          );
          applied.push({
            ...change,
            edited: false,
            ...(reach ? { reach } : {}),
          });
          return;
        }
        if (change.effect === "withdraw") {
          this.#store.amend(
            claim.id,
            { retracted: true },
            by,
            "resolve",
            label,
          );
          applied.push({ ...change, edited: false });
          return;
        }
        const draftText = change.text ?? claim.text;
        const draftScope = change.scope ?? claim.scope;
        const text = edit?.text === undefined
          ? draftText
          : this.#words(edit.text);
        const scope = edit?.scope === undefined
          ? draftScope
          : parseScope(edit.scope);
        const edited = text !== draftText || !sameScope(scope, draftScope);
        const note = `${label}. Drafted: “${draftText}” for ${
          scopeText(draftScope)
        }. ${edited ? "Changed by you before applying." : "Applied as shown."}`;
        let target = claim.id;
        if (change.effect === "add") {
          target = this.#createTyped(text, {
            scope,
            load: claim.load,
            kind: claim.kind,
            reach,
            context: null,
            drafted: { by: resolution.by, edited, carry: claim, note },
          }, by).id;
          created.push(target);
        } else {
          this.#words(text);
          this.#store.amend(
            claim.id,
            {
              text,
              scope: normalizeScope(scope),
              retracted: false,
              beside: null,
              integrity: "owner",
              confirmedAt: now,
              // New words, or the same words somewhere new: held until the
              // human says which kind they are, which the card asks.
              held: true,
              outward: null,
              flagged: claim.flagged || looksOutward(text) ||
                looksOutward(scope.when ?? ""),
              ...this.#reach(reach),
            },
            by,
            "resolve",
            note,
          );
        }
        for (const note of said) {
          this.#store.addSource({
            claimId: target,
            quote: note.text,
            stance: "for",
            context: "Typed about this in the claims view.",
            kind: "view",
            sessionId: null,
            messageRef: `note:${note.id}`,
            repo: null,
            statedAt: note.ts,
            attachedBy: by,
          });
        }
        applied.push({
          ...change,
          text,
          scope: normalizeScope(scope),
          edited,
          ...(change.effect === "add" ? { created: target } : {}),
          ...(reach ? { reach } : {}),
        });
      });
      // The clash it settled is no longer one.
      for (const link of this.#store.links()) {
        if (
          link.type === "conflictsWith" && link.state !== "rejected" &&
          resolution.claimIds.includes(link.from) &&
          resolution.claimIds.includes(link.target)
        ) this.#store.setLinkState(link.id, "rejected", by);
      }
      if (
        !this.#store.settleResolution(id, "applied", {
          n: alternative.n,
          changes: applied,
        }, by)
      ) throw new ClaimsError("settled", "This resolution is already settled.");
      return { created };
    });
    this.#changed();
    return result;
  }

  /** Whether a claim a resolution names is no longer what it was drafted about. */
  #moved(resolution: Resolution): boolean {
    return resolution.claimIds.some((id) => {
      const claim = this.#store.claim(id);
      return !claim || resolutionBasis(claim) !== resolution.basis[id];
    });
  }

  /** Open resolutions the record has moved on from are set aside as stale. */
  #sweepResolutions(): void {
    for (const resolution of this.#store.resolutions()) {
      if (resolution.state === "open" && this.#moved(resolution)) {
        this.#store.settleResolution(resolution.id, "stale", null, HELM);
      }
    }
  }

  /** What the human typed that a resolution was drafted in answer to. */
  #saidFor(resolution: Resolution): ContextNote[] {
    const reply = this.#store.replies().find((reply) =>
      reply.resolutionId === resolution.id
    );
    const note = reply && this.#store.contextNote(reply.noteId);
    return note ? [note] : [];
  }

  /**
   * Stores a checked draft as a resolution waiting for the human. One at a
   * time per set of claims, and none the human set aside while the claims
   * are still what they were then.
   */
  #draft(
    drafted: DraftedResolution,
    by: string,
    about: ContextNote["target"] | null,
  ): Resolution | undefined {
    const key = (ids: string[]) => [...ids].sort().join(" ");
    const basis: Record<string, string> = {};
    for (const id of drafted.claimIds) {
      const claim = this.#store.claim(id);
      if (!claim || isGone(claim)) return undefined;
      basis[id] = resolutionBasis(claim);
    }
    const same = this.#store.resolutions().filter((earlier) =>
      key(earlier.claimIds) === key(drafted.claimIds)
    );
    if (about) {
      // The human asked again: the newer draft takes the older one's place.
      for (const earlier of same) {
        if (earlier.state === "open") {
          this.#store.settleResolution(earlier.id, "stale", null, HELM);
        }
      }
    } else if (
      same.some((earlier) =>
        earlier.state === "open" ||
        (earlier.state === "dismissed" &&
          JSON.stringify(earlier.basis) === JSON.stringify(basis))
      )
    ) return undefined;
    return this.#store.addResolution({ ...drafted, by, about, basis });
  }

  /** The human's yes or no to a line a writer drafted for one claim. */
  decideWording(id: number, approve: boolean, by: string): void {
    const wording = this.#store.wording(id);
    if (!wording || !wording.line || wording.state !== "proposed") {
      throw new ClaimsError("no-wording", "No such wording waiting.");
    }
    if (approve) {
      const claim = this.#store.claim(wording.claimId);
      if (!claim || claimDigest(claim) !== wording.digest) {
        this.#store.setWording(id, "rejected", by);
        this.#changed();
        throw new ClaimsError(
          "stale",
          "The claim has changed since this line was drafted.",
        );
      }
    }
    this.#store.setWording(id, approve ? "approved" : "rejected", by);
    this.#changed();
  }

  /**
   * The human's yes or no to a change the gardener suggested. A yes goes
   * through the same paths as doing it by hand, with the same holds.
   */
  decideProposal(id: number, accept: boolean, by: string): void {
    const proposal = this.#store.proposal(id);
    if (!proposal || proposal.state !== "open") {
      throw new ClaimsError("no-proposal", "No such suggestion waiting.");
    }
    this.#store.transaction(() => {
      if (accept) this.#accept(proposal, by);
      else if (proposal.kind === "aside") {
        // Their no is their word that it is a claim: no agent asks again.
        const claim = this.#store.claim(proposal.claimId);
        if (claim && !isAside(claim)) {
          this.#store.amend(
            claim.id,
            { classBy: by },
            by,
            "reclaim",
            `Suggested by ${proposal.by} to set aside; you said it is a claim.`,
          );
        }
      }
      this.#store.settleProposal(id, accept ? "accepted" : "rejected", by);
    });
    this.#changed();
  }

  #accept(proposal: Proposal, by: string): void {
    const claim = this.#require(proposal.claimId);
    const note = `Suggested by ${proposal.by}: ${proposal.why}`;
    if (isGone(claim)) {
      throw new ClaimsError("stale", "That claim is no longer in play.");
    }
    if (proposal.kind === "aside") {
      if (!isAside(claim)) {
        this.#setAside(claim, proposal.class ?? "feature", by, note);
      }
    } else if (proposal.kind === "merge") {
      this.#update(claim, "supersede", {
        supersededBy: proposal.into ?? "",
        note,
      }, by);
    } else if (proposal.kind === "scope" && proposal.scope) {
      // The claim's own text, in a new place: held again until the human
      // says what it reaches there.
      // Only where it applies moves. A condition in words is the human's
      // to write: it is given to agents as a heading.
      const { when: _when, ...where } = proposal.scope;
      const scope = normalizeScope({
        ...where,
        ...(claim.scope.when ? { when: claim.scope.when } : {}),
      });
      if (sameScope(scope, claim.scope)) return;
      this.#store.amend(
        claim.id,
        { scope, held: true, outward: null },
        by,
        "edit",
        note,
      );
    } else if (proposal.kind === "load" && proposal.load) {
      this.#store.amend(claim.id, { load: proposal.load }, by, "edit", note);
    }
  }

  /** Switches the gardener's own runs on or off. */
  setGardener(on: boolean, _by: string): void {
    this.#store.setMeta("gardener", on ? "on" : "off");
    this.#changed(false);
  }

  /**
   * Loads the seed from `claims-seed` in the data directory, or from the
   * directory given. Every claim it brings is held: a load tells agents
   * nothing, and each claim is told only once the human affirms it.
   */
  async importSeed(from?: string): Promise<SeedResult> {
    const directory = from ?? this.#seedDir();
    const seed = directory && await readSeed(directory);
    if (!seed) {
      throw new ClaimsError(
        "no-seed",
        "There is no claims.json in the claims-seed directory.",
      );
    }
    const result = importSeed(this.#store, seed.claims, seed.questions, {
      maxOpenQuestions: this.#config.maxOpenQuestions,
    });
    this.#changed();
    return result;
  }

  // Capture

  /**
   * Queues a message the human typed into a session. The caller vouches for
   * that: it passes only the text of a prompt whose recorded origin is the
   * human. `context` is the end of the agent's turn the message answered.
   */
  capture(message: {
    sessionId: string;
    seq: number;
    typed: string;
    context: string | null;
    repo: string | null;
  }): void {
    if (!worthReading(message.typed)) return;
    // A set-aside item the human passed on to be built: read once already.
    if (message.typed.trimStart().startsWith(SENT_TAG)) return;
    this.#store.queueSteer({
      sessionId: message.sessionId,
      seq: message.seq,
      text: message.typed.slice(0, MAX_STEER_CHARS),
      context: message.context
        ? message.context.slice(-MAX_CONTEXT_CHARS)
        : null,
      repo: message.repo,
    });
    this.#scheduleExtract();
    this.#onChange(this.summary());
  }

  // Scheduling. A timer never throws, and a run that may not start now is
  // tried again when it may: at the end of the run in its way, or when the
  // day's budget has room.

  #since(): string {
    return new Date(this.#now().getTime() - DAY_MS).toISOString();
  }

  /** Milliseconds until the day's budget lets a run of this kind start. */
  #budgetWait(kind: ClaimsRun["kind"], tokens = 0): number {
    const spent = this.#store.runsSince(kind, this.#since());
    const full = spent.runs >= (this.#config[BUDGET[kind]] as number) ||
      (kind === "garden" &&
        spent.tokens + tokens > this.#config.maxGardenerTokensPerDay);
    if (!full) return 0;
    const oldest = Date.parse(spent.oldest ?? "");
    // With nothing spent and still no room, the budget is zero: a day is as
    // good a time as any to look again.
    return Number.isNaN(oldest)
      ? DAY_MS
      : Math.max(1_000, oldest + DAY_MS - this.#now().getTime());
  }

  #arm(kind: ClaimsRun["kind"], wait: number | null, run: () => unknown) {
    const timer = this.#timers[kind];
    if (timer !== null) clearTimeout(timer);
    this.#timers[kind] = null;
    if (wait === null || this.#stopped || !this.#config.agents) return;
    if (this.#held()) return;
    const armed = setTimeout(() => {
      this.#timers[kind] = null;
      try {
        run();
      } catch (error) {
        if (!(error instanceof ClaimsError)) {
          console.error(`helm: a claims ${kind} run failed to start`, error);
        } else if (error.code === "budget") {
          // No room today. Look again when there is.
          this.#guard("scheduling claims", () => this.#schedule());
        }
        // "busy": the end of the run in the way schedules everything again.
      }
    }, Math.min(Math.max(0, wait), 0x7fffffff));
    unref(armed);
    this.#timers[kind] = armed;
  }

  /** Arms the timed runs again: whatever held them has let go. */
  reschedule(): void {
    this.#guard("scheduling claims", () => this.#schedule());
  }

  #held(): boolean {
    return this.#isHeld();
  }

  #schedule(): void {
    this.#scheduleExtract();
    this.#scheduleWriter();
    this.#scheduleGardener();
    this.#scheduleSay();
  }

  #scheduleSay(): void {
    if (this.#store.waitingReplies() === 0) {
      return this.#arm("say", null, () => {});
    }
    this.#arm(
      "say",
      Math.max(
        0,
        this.#failedAt.say + 30_000 - this.#now().getTime(),
        this.#budgetWait("say"),
      ),
      () => this.reply(),
    );
  }

  #scheduleExtract(): void {
    const queued = this.#store.queuedCount();
    if (queued === 0) return this.#arm("extract", null, () => {});
    const now = this.#now().getTime();
    const delay = this.#config.extractDelayMinutes * 60_000;
    const oldest = Date.parse(this.#store.oldestQueued() ?? "");
    const due = (Number.isNaN(oldest) ? now : oldest) + delay;
    this.#arm(
      "extract",
      Math.max(
        queued >= this.#config.batchSize ? 0 : due - now,
        this.#failedAt.extract + delay - now,
        this.#budgetWait("extract"),
      ),
      () => this.extract(),
    );
  }

  #scheduleWriter(): void {
    const waiting = writerBatch(
      this.#store.claims({ sources: false, active: true }),
      this.#store.wordings(),
    ).length;
    if (waiting === 0) return this.#arm("wording", null, () => {});
    const delay = this.#config.writerDelaySeconds * 1000;
    this.#arm(
      "wording",
      Math.max(
        delay,
        this.#failedAt.wording + 10 * delay - this.#now().getTime(),
        this.#budgetWait("wording"),
      ),
      () => this.draftWordings(),
    );
  }

  #gardenerOff(): string | null {
    if (!this.#config.agents) return "helm is not set to run agents for claims";
    if (this.#store.meta("gardener") === "off") return "switched off";
    if (this.#config.maxGardenerRunsPerDay === 0) return "its budget is zero";
    return null;
  }

  /** When the gardener should next look, or null when it has no reason to. */
  #gardenerDue(): number | null {
    if (this.#gardenerOff()) return null;
    const now = this.#now().getTime();
    const dirty = Date.parse(this.#store.meta("gardener-dirty") ?? "");
    const last = Date.parse(this.#store.lastRun("garden")?.startedAt ?? "");
    const sweep = (Number.isNaN(last) ? this.#startedAt : last) +
      this.#config.gardenerSweepHours * 3_600_000;
    const delay = this.#config.gardenerDelayMinutes * 60_000;
    // A change waits for others; with none, the slow sweep.
    const due = Number.isNaN(dirty) ? sweep : Math.min(sweep, dirty + delay);
    return Math.max(
      due,
      this.#failedAt.garden + 4 * delay,
      now + this.#budgetWait("garden"),
    );
  }

  #scheduleGardener(): void {
    this.#gardenAt = this.#gardenerDue();
    this.#arm(
      "garden",
      this.#gardenAt === null ? null : this.#gardenAt - this.#now().getTime(),
      () => this.garden(),
    );
  }

  #gardenerStatus(): GardenerStatus {
    const spent = this.#store.runsSince("garden", this.#since());
    const off = this.#gardenerOff();
    return {
      enabled: off === null,
      off,
      lastRanAt: this.#store.lastRun("garden")?.startedAt ?? null,
      nextRunAt: off === null && this.#gardenAt !== null
        ? new Date(this.#gardenAt).toISOString()
        : null,
      runsToday: spent.runs,
      maxRunsPerDay: this.#config.maxGardenerRunsPerDay,
      tokensToday: spent.tokens,
      maxTokensPerDay: this.#config.maxGardenerTokensPerDay,
    };
  }

  // Reading typed messages

  /**
   * Has the extractor read one batch of queued messages now. Throws a
   * `ClaimsError` when it may not (agents off, the day's runs spent, a run
   * already going); what the run finds is in its record.
   */
  extract(): Promise<void> {
    this.#requireFree("extract");
    const batch: QueuedSteer[] = [];
    let chars = 0;
    for (const steer of this.#store.queuedSteers(this.#config.batchSize)) {
      chars += steer.text.length + (steer.context?.length ?? 0);
      if (batch.length > 0 && chars > this.#config.batchChars) break;
      batch.push(steer);
    }
    if (batch.length === 0) {
      throw new ClaimsError("nothing-queued", "No typed messages are waiting.");
    }
    const claims = this.#store.claims({ sources: false });
    // Every nudge in play, told or waiting, so a repeat lands under it; and
    // what the human sorted themself, as examples of where they draw the line.
    const shown = shownClaims(claims);
    const examples = sortedByHuman(claims);
    const ids = batch.map((steer) => steer.id);
    return this.#run("extract", {
      model: this.#config.extractModel,
      system: EXTRACTOR_SYSTEM,
      prompt: extractorPrompt(shown, batch, examples),
      title: `Claims: reading ${batch.length} typed messages`,
    }, {
      started: (runId) => this.#store.markSteers(ids, "running", runId),
      succeeded: (answer) => {
        const { findings, dropped } = readFindings(
          answer,
          batch,
          shown,
          claims.map((claim) => claim.text),
          examples,
        );
        const outcome = this.#store.transaction(() => {
          const counts = this.#record(findings);
          this.#store.markSteers(ids, "done", null);
          return counts;
        });
        if (outcome.proposed + outcome.sources > 0) this.#markDirty();
        return `Read ${batch.length} messages: ${outcome.proposed} proposed, ` +
          `${outcome.sources} quotes added, ${outcome.questions} questions` +
          (outcome.aside > 0
            ? `, ${outcome.aside} set aside as not a claim`
            : "") +
          (outcome.again > 0
            ? `, ${outcome.again} said again to an agent that had been told`
            : "") +
          (dropped.length > 0 ? `. Left out: ${dropped.join("; ")}` : "");
      },
      failed: () => {
        // Back in the queue for another run, a few times at most.
        const again = batch.filter((steer) => steer.attempts + 1 < MAX_ATTEMPTS)
          .map((steer) => steer.id);
        this.#store.markSteers(again, "queued", null);
        this.#store.markSteers(
          ids.filter((id) => !again.includes(id)),
          "failed",
          null,
        );
      },
    });
  }

  /** Writes down what the extractor found. Nothing here activates a claim. */
  #record(findings: ReturnType<typeof readFindings>["findings"]) {
    const counts = {
      proposed: 0,
      sources: 0,
      questions: 0,
      aside: 0,
      again: 0,
    };
    for (const finding of findings) {
      const { steer } = finding;
      const source = {
        quote: finding.quote,
        context: steer.context,
        kind: "typed" as const,
        sessionId: steer.sessionId,
        messageRef: String(steer.seq),
        repo: steer.repo,
        statedAt: steer.ts,
        attachedBy: EXTRACTOR,
      };
      if (finding.type === "evidence") {
        const claim = this.#store.claim(finding.claimId);
        // It was shown because it was in play, or because the human set it
        // aside themself. If it has since been withdrawn, or an agent set it
        // aside, a reading adds nothing under it.
        if (
          !claim || isGone(claim) || (isAside(claim) && !classedByHuman(claim))
        ) continue;
        // Said again to an agent that already had it: the line is not
        // working. Counted only for a claim agents are told, typed after
        // the human affirmed it, in a session whose record says it was given.
        const told = finding.stance === "for" && claim.active &&
          (claim.confirmedAt ?? "") < steer.ts &&
          this.#wasTold(steer.sessionId, claim.id);
        const added = this.#store.addSource({
          ...source,
          claimId: claim.id,
          // Nothing is argued with what is not a claim.
          stance: isAside(claim) ? "for" : finding.stance,
          told,
        });
        if (!added) continue;
        counts.sources++;
        if (told) counts.again++;
        // Words against a claim agents are held to do not change it. They
        // become a question, and the human's answer changes it. Against a
        // claim still waiting they only sink its card.
        if (finding.stance !== "against" || !claim.active) continue;
        const open = this.#store.questions().some((question) =>
          question.state === "open" && question.claimIds.includes(claim.id)
        );
        if (open || !this.#questionRoom()) continue;
        this.#store.createQuestion({
          id: `q-${claim.id}-${steer.id}`,
          rank: 0,
          claimIds: [claim.id],
          question:
            `You said something that seems to go against this claim. Does it still hold? “${claim.text}”`,
          options: [
            {
              n: 1,
              text: "It still holds as written",
              effects: [{ claimId: claim.id, effect: "keep" }],
            },
            {
              n: 2,
              text: "It no longer holds",
              effects: [{ claimId: claim.id, effect: "withdraw" }],
            },
          ],
          sides: [{
            label: "What you typed",
            quotes: [{ quote: finding.quote, date: steer.ts }],
          }],
          load: claim.load,
          by: EXTRACTOR,
        });
        counts.questions++;
        continue;
      }
      const claim = this.#store.write({
        id: claimId(finding.statement, (id) => this.#store.has(id)),
        text: finding.statement,
        kind: "",
        // Narrow by default: where it was said. Widening is the human's call.
        scope: steer.repo ? normalizeScope({ repos: [steer.repo] }) : {},
        load: finding.load,
        // A model's wording of what the human typed: read by nobody yet.
        integrity: "unscreened",
        author: EXTRACTOR,
        held: true,
        outward: null,
        flagged: finding.outward || looksOutward(finding.statement) ||
          looksOutward(finding.quote),
        notes: finding.everywhere && steer.repo
          ? "The words may mean this to hold everywhere, not only here."
          : null,
        // Not a nudge: on record with the quote, and set aside from the
        // start. It is never offered, asked about or shown to the gardener.
        class: finding.class,
        classBy: finding.class === "nudge" ? null : EXTRACTOR,
      }, EXTRACTOR);
      this.#store.addSource({ ...source, claimId: claim.id, stance: "for" });
      if (finding.class === "nudge") counts.proposed++;
      else counts.aside++;
    }
    return counts;
  }

  #questionRoom(): boolean {
    return this.#store.openQuestions() < this.#config.maxOpenQuestions;
  }

  // Wordings

  /**
   * Has the writer draft tighter lines for claims the human has confirmed.
   * A draft changes nothing a session is told until the human approves it.
   */
  draftWordings(): Promise<void> {
    this.#requireFree("wording");
    const batch = writerBatch(
      this.#store.claims({ sources: false, active: true }),
      this.#store.wordings(),
    );
    if (batch.length === 0) {
      throw new ClaimsError("nothing-to-word", "No claim is waiting for one.");
    }
    return this.#run("wording", {
      model: this.#config.writerModel,
      system: WRITER_SYSTEM,
      prompt: writerPrompt(batch),
      title: `Claims: drafting lines for ${batch.length} claims`,
    }, {
      started: () => {},
      succeeded: (answer) => {
        const { lines, dropped } = readWordings(answer, batch);
        const drafted = new Map(lines.map((item) => [item.claim.id, item]));
        this.#store.transaction(() => {
          for (const claim of batch) {
            // An empty line marks the claim as looked at, so the same words
            // are not sent to a writer twice.
            this.#store.addWording(
              claim.id,
              claimDigest(claim),
              drafted.get(claim.id)?.line ?? "",
            );
          }
        });
        return `Drafted ${lines.length} lines for ${batch.length} claims` +
          (dropped.length > 0 ? `. Left out: ${dropped.join("; ")}` : "");
      },
      failed: () => {},
    });
  }

  // The gardener

  /**
   * Has the gardener look at the claims most in doubt now. What it suggests
   * is stored as suggestions and questions for the human, and nothing else.
   */
  garden(): Promise<void> {
    const claims = this.#store.claims();
    const links = this.#store.links();
    // The most in doubt, and with each the claims it is likeliest to touch.
    const batch = gardenerBatch(
      claims,
      scoreClaims(claims, links, this.#now()),
      this.#config.gardenerBatchClaims,
      links,
    );
    const call = {
      model: this.#config.gardenerModel,
      system: GARDENER_SYSTEM,
      prompt: gardenerPrompt(
        batch,
        links,
        this.#store.context(),
        this.#store.questions(),
        sortedByHuman(claims),
      ),
      // One name for every pass, so each reads as the gardener.
      title: GARDENER_TITLE,
    };
    if (batch.length < 2) {
      throw new ClaimsError("nothing-to-tend", "There is too little to tend.");
    }
    this.#requireFree("garden", estimateTokens(call.system, call.prompt));
    // Whatever the human changes from here on is for the next pass.
    const dirty = this.#store.meta("gardener-dirty") ?? "";
    return this.#run("garden", call, {
      started: () => {},
      succeeded: (answer) => {
        const found = readSuggestions(
          answer,
          batch,
          this.#store.links(),
          this.#store.questions(),
          this.#store.claims({ sources: false }).map((claim) => claim.text),
        );
        const counts = this.#store.transaction(() => this.#suggest(found));
        if (this.#store.meta("gardener-dirty") === dirty) {
          this.#store.setMeta("gardener-dirty", "");
        }
        return `Looked at ${batch.length} claims: ${counts.resolutions} ` +
          `resolutions drafted, ${counts.affirm} claims to affirm next, ` +
          `${counts.links} links, ` +
          `${counts.changes} changes and ${counts.questions} questions ` +
          "suggested" +
          (counts.aside > 0
            ? `, ${counts.aside} set aside as not a claim`
            : "") +
          (counts.answers > 0
            ? `, ${counts.answers} answers to open questions read`
            : "") +
          (found.dropped.length > 0
            ? `. Left out: ${found.dropped.join("; ")}`
            : "");
      },
      failed: () => {},
    });
  }

  /**
   * Stores what the gardener suggested, as things waiting for the human.
   * This is all its answer can do: no claim's field is written here. A
   * drafted resolution is stored as a draft, and its words reach a claim
   * only through `resolve`, on the human's press.
   */
  #suggest(found: ReturnType<typeof readSuggestions>) {
    const counts = {
      links: 0,
      changes: 0,
      questions: 0,
      answers: 0,
      resolutions: 0,
      affirm: 0,
      aside: 0,
    };
    // What it takes for a feature request or a wish for a mechanism. A
    // claim nobody has affirmed, told to no agent, is set aside on its
    // word: that changes nothing agents are told, and one press brings it
    // back. For a claim the human affirmed it is only a suggestion, below.
    const suggestAside: typeof found.classes = [];
    for (const item of found.classes) {
      const claim = this.#store.claim(item.id);
      if (!claim || isGone(claim) || isAside(claim) || classedByHuman(claim)) {
        continue;
      }
      if (this.#mayClass(claim)) {
        this.#setAside(claim, item.class, GARDENER, item.why || null);
        counts.aside++;
      } else suggestAside.push(item);
    }
    let waitingResolutions =
      this.#store.resolutions().filter((resolution) =>
        resolution.state === "open"
      ).length;
    for (const drafted of found.resolutions) {
      if (waitingResolutions >= MAX_WAITING_RESOLUTIONS) break;
      if (this.#draft(drafted, GARDENER, null)) {
        counts.resolutions++;
        waitingResolutions++;
      }
    }
    for (const item of found.affirm) {
      const claim = this.#store.claim(item.id);
      if (!claim) continue;
      this.#store.recommend(claim.id, claimDigest(claim), item.why, GARDENER);
      counts.affirm++;
    }
    // What an answer would do is filled in for the human to read and change.
    // It decides nothing: only their press on the question does.
    for (const item of found.answers) {
      if (
        this.#store.suggestEffects(
          item.questionId,
          item.n,
          item.effects,
          GARDENER,
        )
      ) counts.answers++;
    }
    // What already waits for the human bounds what is added: a run cannot
    // pile suggestions up faster than they are read.
    let waitingLinks =
      this.#store.links().filter((link) => link.state === "proposed").length;
    const before = this.#store.proposals();
    let waitingChanges =
      before.filter((proposal) => proposal.state === "open").length;
    for (const link of found.links) {
      if (waitingLinks >= MAX_WAITING_LINKS) break;
      const added = this.#store.addLink({
        ...link,
        by: GARDENER,
        state: "proposed",
        why: link.why || null,
      });
      if (added) {
        counts.links++;
        waitingLinks++;
      }
    }
    const propose = (
      proposal: Pick<Proposal, "kind" | "claimId" | "why"> & Partial<Proposal>,
    ) => {
      if (waitingChanges >= MAX_WAITING_CHANGES) return;
      const claim = this.#store.claim(proposal.claimId);
      // One suggestion of a kind per claim at a time, and none of a kind
      // the human said no to until the claim itself has changed.
      const settled = before.some((earlier) =>
        earlier.kind === proposal.kind &&
        earlier.claimId === proposal.claimId &&
        (earlier.state === "open" ||
          (earlier.state === "rejected" &&
            (claim?.updatedAt ?? "") <= earlier.createdAt))
      );
      if (!claim || settled) return;
      before.push({
        id: 0,
        into: null,
        scope: null,
        load: null,
        ...proposal,
        by: GARDENER,
        state: "open",
        createdAt: "",
      });
      const added = this.#store.addProposal({
        into: null,
        scope: null,
        load: null,
        ...proposal,
        by: GARDENER,
      });
      if (added) {
        counts.changes++;
        waitingChanges++;
      }
    };
    for (const item of suggestAside) {
      propose({
        kind: "aside",
        claimId: item.id,
        class: item.class,
        why: item.why,
      });
    }
    for (const merge of found.merges) {
      propose({
        kind: "merge",
        claimId: merge.drop,
        into: merge.keep,
        why: merge.why,
      });
    }
    for (const item of found.scopes) {
      propose({
        kind: "scope",
        claimId: item.id,
        scope: item.scope,
        why: item.why,
      });
    }
    for (const item of found.loads) {
      propose({
        kind: "load",
        claimId: item.id,
        load: item.load,
        why: item.why,
      });
    }
    const open = new Set(
      this.#store.questions().filter((question) => question.state === "open")
        .map((question) => [...question.claimIds].sort().join(" ")),
    );
    for (const item of found.questions) {
      const key = [...item.claimIds].sort().join(" ");
      if (open.has(key) || !this.#questionRoom()) continue;
      open.add(key);
      const loads = item.claimIds.map((id) => this.#store.claim(id)?.load);
      this.#store.createQuestion({
        id: `g-${crypto.randomUUID().slice(0, 8)}`,
        rank: 0,
        claimIds: item.claimIds,
        question: item.question,
        options: item.options,
        sides: item.why
          ? [{ label: `Why it asks: ${item.why}`, quotes: [] }]
          : [],
        load: loads.includes("high")
          ? "high"
          : loads.includes("medium")
          ? "medium"
          : "low",
        by: GARDENER,
      });
      counts.questions++;
    }
    return counts;
  }

  // Replies to what the human typed about a claim

  /** What a note is about, and the claims that concerns. */
  #about(target: ContextNote["target"]): SayAbout | null {
    if (target.kind === "claim") {
      const claim = this.#store.claim(target.id);
      return claim
        ? { target, what: `the claim “${claim.text}”`, claimIds: [claim.id] }
        : null;
    }
    if (target.kind === "question") {
      const question = this.#store.question(target.id);
      return question
        ? {
          target,
          what: `the question “${question.question.slice(0, 400)}”`,
          claimIds: question.claimIds,
        }
        : null;
    }
    if (target.kind === "resolution") {
      const resolution = this.#store.resolution(Number(target.id));
      return resolution
        ? {
          target,
          what: `a drafted resolution: ${resolution.why}`,
          claimIds: resolution.claimIds,
        }
        : null;
    }
    return null;
  }

  /**
   * Has an agent answer the oldest note still waiting for a reply: one fresh
   * call, given the claim, its neighbours and the thread. What comes back is
   * a reply to show and perhaps a drafted resolution, and nothing else.
   */
  reply(): Promise<void> {
    const waiting = this.#store.waitingReply();
    if (!waiting) {
      throw new ClaimsError(
        "nothing-waiting",
        "No note is waiting for a reply.",
      );
    }
    const note = this.#store.contextNote(waiting.noteId);
    const about = note && this.#about(note.target);
    const claims = this.#store.claims();
    const links = this.#store.links();
    const byId = new Map(claims.map((claim) => [claim.id, claim]));
    const focus = (about?.claimIds ?? []).map((id) => byId.get(id))
      .filter((claim): claim is Claim => claim !== undefined && !isGone(claim));
    if (!note || !about || focus.length === 0) {
      this.#store.settleReply(
        waiting.id,
        "failed",
        "The claims this is about are no longer in play.",
        null,
      );
      this.#changed(false);
      throw new ClaimsError("no-target", "Nothing left to answer about.");
    }
    const shown = new Map(focus.map((claim) => [claim.id, claim]));
    for (const claim of focus) {
      for (const near of neighbours(claim, claims, links, SAY_NEIGHBOURS)) {
        if (shown.size < SAY_CLAIMS) shown.set(near.id, near);
      }
    }
    const batch = [...shown.values()];
    const call = {
      model: this.#config.gardenerModel,
      system: SAY_SYSTEM,
      prompt: sayPrompt(
        about,
        batch,
        links,
        threadOf(note.target, this.#store.context(), this.#store.replies()),
        note,
      ),
      title: `Claims: answering a note on a ${note.target.kind}`,
    };
    this.#requireFree("say");
    return this.#run("say", call, {
      started: () => this.#store.tryReply(waiting.id),
      succeeded: (answer) => {
        const read = readSay(
          answer,
          batch,
          claims.map((claim) => claim.text),
          focus.length === 1 ? focus[0].id : null,
        );
        const left = read.dropped ? [read.dropped] : [];
        const { drafted, outcome } = this.#store.transaction(() => {
          const drafted = read.resolution
            ? this.#draft(read.resolution, REPLY_AGENT, note.target)
            : undefined;
          let outcome: ReplyOutcome | null = read.withdrawOnly
            ? { kind: "no-drop" }
            : null;
          if (read.class) {
            outcome = this.#classFromReply(read.class, note);
            if (!outcome) left.push("a class for a claim you sorted yourself");
          }
          this.#store.settleReply(
            waiting.id,
            "answered",
            read.reply,
            drafted?.id ?? null,
            outcome,
          );
          return { drafted, outcome };
        });
        return "Answered a note" +
          (drafted ? ", and drafted a resolution" : "") +
          (outcome?.kind === "aside"
            ? ", and set the proposal aside as not a claim"
            : outcome?.kind === "suggested"
            ? ", and suggested setting the claim aside"
            : "") +
          (left.length > 0 ? `. Left out: ${left.join("; ")}` : "");
      },
      failed: () => {
        if (waiting.attempts + 1 >= MAX_SAY_ATTEMPTS) {
          this.#store.settleReply(waiting.id, "failed", null, null);
        }
      },
    });
  }

  /**
   * What the reply agent's class for the claim a note is about comes to,
   * under the one rule the gardener's class goes by (`#mayClass`). A
   * proposal nobody affirmed and no agent is told is set aside at once,
   * which changes nothing agents are told and which one press undoes. For
   * any other claim it is a suggestion card, and only the human's yes sets
   * it aside. Nothing at all for a claim they sorted themself, or one that
   * has gone or been set aside while the agent was reading.
   */
  #classFromReply(
    read: { id: string; class: Exclude<ClaimClass, "nudge"> },
    note: ContextNote,
  ): ReplyOutcome | null {
    const claim = this.#store.claim(read.id);
    if (!claim || isGone(claim) || isAside(claim) || classedByHuman(claim)) {
      return null;
    }
    const why = `Read from your note: “${note.text.slice(0, 300)}”`;
    if (this.#mayClass(claim)) {
      this.#setAside(claim, read.class, REPLY_AGENT, why);
      return { kind: "aside", claimId: claim.id, class: read.class };
    }
    const waiting = this.#store.proposals().some((proposal) =>
      proposal.state === "open" && proposal.kind === "aside" &&
      proposal.claimId === claim.id
    );
    const added = waiting || this.#store.addProposal({
      kind: "aside",
      claimId: claim.id,
      class: read.class,
      into: null,
      scope: null,
      load: null,
      why,
      by: REPLY_AGENT,
    });
    return added
      ? { kind: "suggested", claimId: claim.id, class: read.class }
      : null;
  }

  // Runs

  #requireFree(kind: ClaimsRun["kind"], tokens = 0): void {
    if (this.#stopped) throw new ClaimsError("stopped", "helm is stopping.");
    if (!this.#config.agents) {
      throw new ClaimsError(
        "agents-off",
        "This helm is not set to run agents for claims.",
      );
    }
    if (this.#running) {
      throw new ClaimsError("busy", "A claims run is already going.");
    }
    if (this.#budgetWait(kind, tokens) > 0) {
      throw new ClaimsError(
        "budget",
        "The day's budget for this is spent. It will go on when there is room.",
      );
    }
  }

  /**
   * Makes one call and settles it. The promise it returns never rejects:
   * whatever goes wrong is in the run's record, or at worst in the log.
   */
  #run(
    kind: ClaimsRun["kind"],
    call: Pick<AgentCall, "model" | "system" | "prompt" | "title">,
    on: {
      started(runId: string, sessionId: string): void;
      /** Returns a sentence on what came of it. A throw fails the run. */
      succeeded(answer: string): string;
      failed(): void;
    },
  ): Promise<void> {
    const runId = crypto.randomUUID();
    const estimate = estimateTokens(call.system, call.prompt);
    const work = (async () => {
      let recorded = false;
      try {
        const { sessionId, result } = this.#callAgent({
          ...call,
          kind,
          timeoutMs: this.#config.runTimeoutMinutes * 60_000,
        });
        // Recorded before the answer is awaited, so the day's count includes
        // a run that never comes back.
        this.#store.startRun({ id: runId, kind, sessionId });
        recorded = true;
        on.started(runId, sessionId);
        this.#onChange(this.summary());
        const answer = await result;
        const outcome = on.succeeded(answer.text);
        this.#store.finishRun(
          runId,
          "succeeded",
          outcome.slice(0, 1_000),
          answer.tokens > 0 ? answer.tokens : estimate,
        );
      } catch (error) {
        this.#failedAt[kind] = this.#now().getTime();
        const message = error instanceof Error ? error.message : String(error);
        this.#guard("recording a failed claims run", () => {
          if (!recorded) {
            this.#store.startRun({ id: runId, kind, sessionId: null });
          }
          // What it cost is not known. Counting the estimate keeps a run
          // that fails over and over inside the day's tokens.
          this.#store.finishRun(
            runId,
            error instanceof AgentStopped ? "stopped" : "failed",
            message.slice(0, 500),
            estimate,
          );
        });
        this.#guard("settling a failed claims run", () => on.failed());
      }
    })().catch((error) => console.error("helm: a claims run failed", error))
      .finally(() => {
        this.#running = null;
        if (!this.#stopped) this.#changed(false);
      });
    this.#running = work;
    return work;
  }
}
