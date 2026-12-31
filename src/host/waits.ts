/**
 * Self-park: a session waits on something outside it, and helm wakes it
 * when that happens (docs/self-park.md). Its agent calls `park_until` with
 * the conditions, any one of which wakes it; helm checks each as cheaply as
 * it can be checked, and wakes the session with a system prompt that says
 * which, and what showed it.
 *
 * Everything that must survive a restart is in the waiting session's log:
 * `helm.wait` begins a wait, `helm.wait-check` keeps a look worth keeping,
 * `helm.wait-end` ends one. What is in memory is a cache of the open waits,
 * read back at start. A wake that fired is owed until a wake prompt follows
 * it in the log.
 */

import type { EventRecord } from "./types.ts";
import {
  type ApprovalAsk,
  type ProviderId,
  type SendDraft,
  type StoredSession,
  WAIT_CHECK_KIND,
  WAIT_END_KIND,
  WAIT_KIND,
  type WaitCheckEvent,
  type WaitCondition,
  type WaitEndEvent,
  type WaitEndWhy,
  type WaitEvent,
  WAITING_ON_USER_KIND,
  type WaitingOnUserEvent,
  type WaitLimit,
  type WaitNetwork,
  type WaitOutdated,
  type WaitView,
  WAKE_REASON,
  workspaceOf,
} from "./types.ts";
import type { NewEvent, Store } from "./store.ts";
import { oneLine } from "../lines.ts";
import { standingApprovals } from "./attention.ts";
import { providerLabel, resumePrompt } from "./limit-stop.ts";
import { outdatedResumePrompt } from "./cli-update.ts";
import { networkResumePrompt } from "./network-stop.ts";
import { PROVIDERS } from "./providers.ts";
import { existsSync } from "node:fs";
import type { Runner, RunResult } from "./pulls.ts";
import { type CheckRunner, githubName } from "./lifecycle.ts";
import {
  helmActionText,
  helmCondition,
  helmHolds,
  type HelmState,
  waitsOnUser,
} from "./helm-actions.ts";

/** A refusal, worded for the agent that asked. */
export class WaitError extends Error {}

export interface SelfParkConfig {
  /** Off: no wait is watched or woken (a trial start's copy). */
  enabled: boolean;
  /** The model that judges free-text conditions. */
  judgeModel: string;
  /** Judge calls helm makes in a day, across every session. 0: none. */
  judgeCallsPerDay: number;
  /**
   * Readers of refs that are not GitHub's: a ref that matches one's pattern
   * is read for the judge by running its command. None by default.
   */
  refReaders: RefReader[];
  /**
   * Deployments an agent may wait on with `deployed`, by name: each a
   * command that says whether the deployment runs a given commit. None by
   * default. The user writes these; an agent only names one.
   */
  deployTargets: Record<string, DeployTarget>;
  /**
   * Releases an agent may wait on with `release` by name, so it need not
   * know the repository, tag pattern or build asset. None by default.
   */
  releaseTargets: Record<string, ReleaseTarget>;
}

/**
 * A named release to wait on: a published release of `repo` whose tag
 * matches `tag`, with an uploaded asset matching `asset` (both globs).
 */
export interface ReleaseTarget {
  repo: string;
  tag?: string;
  asset?: string;
  /** Whether a prerelease counts. */
  prerelease?: boolean;
}

/**
 * How helm learns whether a deployment runs a version that includes a
 * commit: it runs `check`, with `{commit}` replaced by the commit, in
 * `cwd`, no shell, no input. Exit 0: it does. An exit code in
 * `notYetExitCodes`: not yet. Anything else: the check is failing.
 */
export interface DeployTarget {
  /** The program and its arguments; `{commit}` is the commit asked about. */
  check: string[];
  /** Where it runs: an absolute directory, home if left out. */
  cwd?: string;
  /** How long one check may run. */
  timeoutSeconds: number;
  /** The exit codes that mean "not yet" rather than a failing check. */
  notYetExitCodes: number[];
}

/** A commit a `deployed` wait may name: 7 to 40 hex digits. */
export const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;

/**
 * How the judge reads a kind of ref helm does not know, such as a ticket in a
 * team's tracker: run `command`, with `{ref}` replaced by the ref, in `cwd`.
 * Its output is the evidence. The command must only read.
 */
export interface RefReader {
  /** What the ref is called, in the card's and the agent's words. */
  name: string;
  /** A regular expression; each match in a ref or the criteria is read. */
  pattern: string;
  /** The program and its arguments. A first word `deno` is helm's own. */
  command: string[];
  /**
   * A command that waits until the ref changes, pushed by its server, and
   * exits: 0 with what changed on stdout. `{ref}` is the ref; `{state}` a
   * file of helm's, one per wait, that it may keep what it has seen in.
   * Given, a `ref-changed` wait runs it instead of polling `command`.
   */
  follow?: string[];
  /** Where it runs; `~` is home. Left out, the session's directory. */
  cwd?: string;
}

export const DEFAULT_SELF_PARK_CONFIG: SelfParkConfig = {
  enabled: true,
  judgeModel: "sonnet",
  judgeCallsPerDay: 50,
  refReaders: [],
  deployTargets: {},
  releaseTargets: {},
};

/** What the judge is shown, at most. */
export const MAX_EVIDENCE = 8_000;
/** cant-tells in a row before the card says helm cannot see enough. */
export const BLIND_AFTER = 3;

export const MAX_CONDITIONS = 5;
export const MAX_SUMMARY = 80;
export const DEFAULT_DEADLINE_MS = 7 * 24 * 3600_000;
export const MAX_DEADLINE_MS = 14 * 24 * 3600_000;
/** How often time, deadlines and held wakes are looked at. */
export const TICK_MS = 15_000;
/** How often a wait on a page in helm's browser looks, between loads. */
export const BROWSER_LOOK_MS = 5_000;
const MAX_SELECTOR = 500;
/** How often pull requests, landings and commands are looked at. */
export const WATCH_MS = 10 * 60_000;
/** How long a waited-on command may run. */
export const COMMAND_TIMEOUT_MS = 60_000;
/** How often a `ref-changed` wait's reader is run again. */
export const REF_WATCH_MS = 5 * 60_000;
/** How long one run of a reader's `follow` may wait before it is run anew. */
export const FOLLOW_RUN_MS = 6 * 3600_000;
/** How much of a changed ref's output its wake carries, from the end. */
const REF_TAIL = 1500;
const MAX_ACTION = 300;
const MAX_COMMAND = 500;

/** The kinds this helm checks; the others are refused, saying so. */
const KINDS = new Set<WaitCondition["kind"]>([
  "time",
  "session",
  "user",
  "ci-green",
  "pr",
  "landed",
  "branch-landed",
  "command",
  "deployed",
  "release",
  "ref-changed",
  "text",
  "helm",
  "browser",
]);

/** The kinds the shared watch looks at every `WATCH_MS`. */
type Watched = Extract<
  WaitCondition,
  {
    kind:
      | "pr"
      | "landed"
      | "branch-landed"
      | "command"
      | "deployed"
      | "release"
      | "ref-changed";
  }
>;

/** One look at a condition the watch checks. */
interface Look {
  verdict: "met" | "not-yet" | "error";
  /** What showed it, or why not, in a line. */
  reason: string;
  at: string;
}

/** The limit gate's answer: who resumes now, and where the rest stand. */
export interface LimitGate {
  admit: string[];
  /** Each held one's place in its account's queue, from 1, and why held. */
  queued: Map<string, { position: number; held: string | null }>;
}

export interface WaitPort {
  store: Store;
  now(): number;
  newId(): string;
  /** Appends to a session's log and tells the pages. */
  append(sessionId: string, event: NewEvent): EventRecord;
  /** Whether the session's family is throttled: its wakes are held. */
  throttled(sessionId: string): boolean;
  /**
   * Of the usage-limit pauses that are due, which may resume now; the rest
   * stay paused, queued (docs/limit-stop.md, "Resuming a few at a time").
   * Left out, all of them.
   */
  limitGate?(due: { sessionId: string; wait: WaitEvent }[]): LimitGate;
  /** A usage-limit pause's place in its account's resume order, from 1. */
  limitPlace?(sessionId: string): number | null;
  /** What the resume ranker said of a usage-limit pause, if it ranked it. */
  limitRank?(
    sessionId: string,
  ): { reason: string | null; byHand: boolean } | null;
  /** Each tick, before the due pauses are gated: the queues' own upkeep. */
  limitTick?(): void;
  /**
   * Whether the machine has a network at all (docs/network-stop.md): a due
   * network pause is held while it has none. Null or left out: unknown, so
   * nothing is held.
   */
  online?(): boolean | null;
  /**
   * Whether quiet mode's demo is on (docs/quiet.md): no command or gh is
   * run for a wait, and no wait ends at its deadline, until it is off.
   */
  quiet?(): boolean;
  /**
   * Gives a session the wake prompt, recorded with origin reason `wake`, in
   * its command queue. Rejects if its agent could not be given it.
   */
  wake(sessionId: string, text: string): Promise<void>;
  /** A session's row changed where no status did. */
  changed(sessionId: string): void;
  /** Runs gh and git. */
  run: Runner;
  /** Runs a command a wait was approved with, and readers' follows. */
  check: CheckRunner;
  /**
   * Where a reader's `follow` keeps what it has seen, one file per wait,
   * so a change made while helm was down is told at the next run. Left
   * out, a directory of its own under the system's temporary one.
   */
  followDir?: string;
  /** The environment a session's commands get. */
  env(): Record<string, string>;
  /**
   * The red CI watch, which reads CI for `ci-green` waits on its own tick.
   * Left out, `ci-green` is refused.
   */
  ci?: {
    /** The repository named, its directory, and how its main stands. */
    of(
      session: StoredSession,
      repo?: string,
    ): Promise<
      { repo: string; root: string; state: "green" | "red" | "pending" | null }
    >;
    /** Looks at CI now. */
    poke(): void;
  };
  /**
   * What the user's actions in helm change, read for `helm` conditions.
   * Left out, `helm` is refused.
   */
  helm?: HelmState;
  /**
   * helm's browser, for `browser` conditions. Left out, `browser` is
   * refused.
   */
  browser?: {
    /** Whether the session holds the tab (a hold set aside counts). */
    holds(sessionId: string): boolean;
    /**
     * Whether the tab has an element matching `selector`, and its address;
     * null if that cannot be told now. Rejects on a selector Chrome
     * refuses.
     */
    look(
      sessionId: string,
      selector: string,
    ): Promise<{ found: boolean; url: string } | null>;
  };
  /**
   * The judge of free-text conditions: one tool-less call, whose answer is
   * its text. Left out, `text` is refused.
   */
  judge?: {
    config: SelfParkConfig;
    call(prompt: string, system: string, title: string): Promise<string>;
    /** Why no judge call may be made for the session now; null if one may. */
    held(sessionId: string): string | null;
    /** A ref, read by its reader's command, or why it cannot be read. */
    read(
      reader: RefReader,
      ref: string,
      cwd: string,
    ): Promise<{ text: string } | { problem: string }>;
  };
}

interface Open {
  seq: number;
  wait: WaitEvent;
}

interface Ended {
  seq: number;
  end: WaitEndEvent;
  wait: WaitEvent;
}

/** Whether a status is a turn at work, which a wake must not cut into. */
function busy(status: StoredSession["status"]): boolean {
  return status === "working" || status === "waiting" ||
    status === "listening";
}

function helmEvent(
  kind: string,
  text: string | null,
  native: unknown,
): NewEvent {
  return {
    source: "helm",
    kind,
    role: "system",
    text,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  };
}

/**
 * A time the agent gave: an ISO time, or a span from now such as `30m`,
 * `2h`, `3d`. Null if it is neither.
 */
export function parseWhen(value: unknown, now: number): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const span = /^\s*(\d+(?:\.\d+)?)\s*(m|min|h|d)\s*$/i.exec(value);
  if (span) {
    const unit = span[2].toLowerCase();
    const ms = unit === "d" ? 86_400_000 : unit === "h" ? 3_600_000 : 60_000;
    return now + Number(span[1]) * ms;
  }
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : at;
}

/** A time for people: "Thu 17 Dec 09:00". */
export function shortTime(iso: string): string {
  const date = new Date(iso);
  const day = date.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  const time = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${day.replace(",", "")} ${time}`;
}

/** What a condition waits on, in words. */
export function conditionText(
  condition: WaitCondition,
  titleOf: (sessionId: string) => string,
  dreamTitle?: (id: string) => string,
): string {
  switch (condition.kind) {
    case "time":
      return `it is ${shortTime(condition.at)}`;
    case "session":
      return condition.on === "archived"
        ? `${titleOf(condition.sessionId)} is archived`
        : `${titleOf(condition.sessionId)} ends a turn`;
    case "user":
      return condition.after
        ? `then you: ${condition.action}`
        : `you: ${condition.action}`;
    case "ci-green":
      return `CI on the newest commit of ${condition.repo}'s main is green`;
    case "pr":
      return condition.state === "any"
        ? `${condition.repo}#${condition.number} is merged or closed`
        : condition.state === "checks-done"
        ? `the checks of ${condition.repo}#${condition.number} have finished`
        : `${condition.repo}#${condition.number} is ${condition.state}`;
    case "landed":
      return `${condition.ref} has landed on ${condition.repo} ${condition.branch}`;
    case "branch-landed":
      return `${condition.repo}'s ${condition.branch} has landed on ` +
        condition.base;
    case "command":
      return `\`${condition.cmd}\` succeeds`;
    case "deployed":
      return `${condition.target} has deployed ${condition.commit.slice(0, 7)}`;
    case "release":
      return `${condition.target ? `${condition.target}: ` : ""}` +
        `${condition.repo} publishes a ${releaseWhat(condition)}`;
    case "ref-changed":
      return `${condition.ref} changes`;
    case "text":
      return condition.criteria;
    case "helm":
      return `you: ${helmActionText(condition, titleOf, dreamTitle)}`;
    case "browser":
      return `the page in helm's browser ${
        condition.present ? "has" : "has no"
      } \`${condition.selector}\`${
        condition.url ? ` on an address matching ${condition.url}` : ""
      }`;
  }
}

/** How helm checks a condition, in words: for the agent and the card. */
export function conditionHow(
  condition: WaitCondition,
  readers: string[] = [],
  followed: string[] = [],
): string {
  switch (condition.kind) {
    case "time":
      return "by helm's clock, within a minute";
    case "session":
      return "seen at once, as helm sees every session's status";
    case "user":
      return condition.after
        ? "not the user's until another condition here is met: Needs you " +
          "does not list it until then, and that wake is your cue to ask " +
          "them; their reply ends the wait either way"
        : "Needs you shows the action; the user's reply wakes it";
    case "ci-green":
      return "the checks of main's newest commit, on the red CI watch's " +
        "tick (every 5 minutes); pending or red is not green";
    case "pr":
      return condition.state === "checks-done"
        ? "gh pr view, every 10 minutes; a pull request with no checks at " +
          "all wakes you only when it merges or closes"
        : "gh pr view, every 10 minutes";
    case "landed":
      return "git fetch, then merge-base --is-ancestor, every 10 minutes " +
        "(a squash merge is not an ancestor: wait on its pr instead)";
    case "branch-landed":
      return "gh, every 10 minutes: a pull request from the branch merged " +
        "(a squash too), or the branch's tip, read anew each time as it " +
        `moves, an ancestor of ${condition.base}; the branch deleted ` +
        "after either still counts";
    case "command":
      return `run in ${condition.cwd} every 10 minutes, for at most ` +
        `${COMMAND_TIMEOUT_MS / 1000}s; exit 0 wakes it`;
    case "deployed":
      return `${condition.target}'s configured check, every 10 minutes`;
    case "ref-changed":
      if (followed.includes(condition.reader)) {
        return `the ${condition.reader} reader follows it, told by its ` +
          "server of each change, no polling; a change wakes you, with what " +
          "changed";
      }
      return `helm runs the ${condition.reader} reader every ` +
        `${REF_WATCH_MS / 60_000} minutes; any change in what it prints ` +
        "wakes you, with its newest lines";
    case "release":
      return "gh release list, every 10 minutes, one look per repository " +
        "however many sessions wait on it" +
        (condition.asset ? ", then gh release view for its assets" : "") +
        (condition.after && !condition.since
          ? `; ${condition.after} is no release helm could read, so a tag ` +
            "counts as newer by its version numbers"
          : condition.after
          ? `; newer means published after ${condition.after}`
          : "; newer means published after you parked");
    case "text":
      return `a judge model reads, every ${condition.everyHours}h: the ` +
        `pull requests and issues${
          readers.map((name) => ` and ${name}`).join("")
        } you named, commits on ` +
        "main since you parked, and messages you receive. It cannot read " +
        "web pages, Slack or email; name what it should read in refs";
    case "helm":
      return "seen as soon as the user does it in helm; Needs you shows it";
    case "browser":
      return "looked at in the tab each time a page loads, and every " +
        `${BROWSER_LOOK_MS / 1000} s, also while the user holds the browser`;
  }
}

/** The watch of every session's own wait. */
export class WaitWatch {
  readonly #port: WaitPort;
  readonly #open = new Map<string, Open>();
  /** Each session's newest ended wait, for the owed wake and the deadline. */
  readonly #ended = new Map<string, Ended>();
  /** Wakes being given now, so a tick does not give one twice. */
  readonly #waking = new Set<string>();
  /** Each watched branch's newest tip seen, by repository and branch. */
  readonly #tips = new Map<string, string>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #browserTimer: ReturnType<typeof setInterval> | undefined;
  /** A look at waits on the browser's page under way, so they do not pile. */
  #browserLooking: Promise<void> | null = null;
  #ticking: Promise<void> | null = null;
  #again: Promise<void> | null = null;
  /** When the shared watch last looked; 0 for never. */
  #watchedAt = 0;
  /** When `ref-changed` readers last ran; 0 for never. */
  #refsWatchedAt = 0;
  /** Readers' follows running now, by wait id and index. */
  readonly #following = new Map<string, AbortController>();
  /** When a follow that failed may be run again, by wait id and index. */
  readonly #followRetry = new Map<string, number>();
  #followTemp: string | null = null;
  /** Stopped: no follow is started, even by a tick already under way. */
  #stopped = false;
  /** Follows whose leftovers from an earlier helm were stopped. */
  readonly #reaped = new Set<string>();
  /** Due usage-limit pauses held in their account's queue, as last gated. */
  #queued = new Map<string, { position: number; held: string | null }>();
  /** Due network pauses held because the machine has no network. */
  #offline = new Set<string>();
  /** The newest look at each watched condition, by wait id and index. */
  readonly #looks = new Map<string, Look>();
  /** Each condition's error as last written to the log. */
  readonly #logged = new Map<string, string>();
  /** gh cannot be used: missing, or logged out. Said once, on the card. */
  #problem: string | null = null;
  /** A configured ref reader's last failure, said on the card. */
  #readerProblem: string | null = null;
  /** This watch look's gh reads of releases, by their arguments. */
  #ghCache: Map<string, Promise<RunResult>> | null = null;
  /** Free-text conditions being judged now, by wait id and index. */
  readonly #judging = new Map<string, Promise<void>>();
  /** When each judge call of the last day was made. */
  #judgeCalls: number[] = [];
  #names = new Map<string, string | null>();

  /** The judge's configured ref readers. */
  #readers(): RefReader[] {
    return this.#port.judge?.config.refReaders ?? [];
  }

  /** Their names, for the agent's and the card's words. */
  #readerNames(): string[] {
    return this.#readers().map((reader) => reader.name);
  }

  /** The names of the readers that follow, rather than being polled. */
  #followedNames(): string[] {
    return this.#readers().flatMap((reader) =>
      reader.follow ? [reader.name] : []
    );
  }

  /** The reader that follows a ref-changed condition, if its reader can. */
  #follower(condition: WaitCondition): RefReader | null {
    if (condition.kind !== "ref-changed") return null;
    const reader = this.#readers().find((each) =>
      each.name === condition.reader
    );
    return reader?.follow ? reader : null;
  }

  constructor(port: WaitPort) {
    this.#port = port;
  }

  /** Reads open waits back from the logs and starts the clock. */
  start(): void {
    this.load();
    this.#timer = setInterval(() => this.tick(), TICK_MS);
    if (typeof this.#timer === "number") Deno.unrefTimer(this.#timer);
    this.#browserTimer = setInterval(
      () => this.browserMoved(),
      BROWSER_LOOK_MS,
    );
    if (typeof this.#browserTimer === "number") {
      Deno.unrefTimer(this.#browserTimer);
    }
    // What fell due while helm was down fires on the first tick.
    queueMicrotask(() => this.tick());
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    clearInterval(this.#browserTimer);
    this.#browserTimer = undefined;
    this.#stopped = true;
    for (const key of [...this.#following.keys()]) this.#stopFollow(key);
  }

  /** Rebuilds the cache from the logs. */
  load(): void {
    const { store } = this.#port;
    this.#open.clear();
    this.#ended.clear();
    for (const session of store.listSessions()) {
      const begun = store.lastEventOfKind(session.id, WAIT_KIND);
      if (!begun) continue;
      const wait = begun.native as WaitEvent;
      const ended = store.lastEventOfKind(session.id, WAIT_END_KIND);
      if (!ended || ended.seq < begun.seq) {
        if (!session.archived) {
          this.#open.set(session.id, { seq: begun.seq, wait });
        }
        continue;
      }
      const end = ended.native as WaitEndEvent;
      // The wait the end ended, which is the newest one begun before it.
      this.#ended.set(session.id, { seq: ended.seq, end, wait });
    }
  }

  /** A session's open wait, if any. */
  openOf(sessionId: string): WaitEvent | null {
    return this.#open.get(sessionId)?.wait ?? null;
  }

  /**
   * What a parked session is told when a turn starts that its wait did not
   * start (a bus message, a restart's resume): what it still waits on, so
   * it drops a step that is done or stale. Such a turn leaves the wait
   * standing, and a step of the user's outside helm stays listed for them
   * until they reply, press Done, or the agent drops it. Null when nothing
   * of the agent's own stands (a usage-limit pause is helm's).
   */
  standingNote(sessionId: string): string | null {
    const wait = this.openOf(sessionId);
    if (!wait || wait.limit || wait.outdated || wait.network) return null;
    const { store } = this.#port;
    const titleOf = (id: string) => store.session(id)?.title ?? id;
    return [
      `You are still parked (park_until, since ${
        shortTime(wait.parkedAt)
      }) for: ${wait.summary}. This turn did not end that wait. Its ` +
      "conditions:",
      ...wait.conditions.map((condition) =>
        `- ${
          conditionText(condition, titleOf, this.#dreamTitle)
            .replace(/^(then )?you: /, "$1the user: ")
        }`
      ),
      ...(wait.conditions.some(waitsOnUser)
        ? [
          "A step of the user's stays listed for them under Needs you " +
          "until they reply, press Done, or you drop it.",
        ]
        : []),
      "If any of these is done or no longer needed, call park_until again " +
      "without it, or with conditions [] to stop waiting; otherwise leave " +
      "the wait as it is.",
    ].join("\n");
  }

  /** Whether a session's open wait waits on the user. */
  waitsOnUser(sessionId: string): boolean {
    const open = this.#open.get(sessionId);
    if (!open) return false;
    if (
      open.wait.conditions.some(waitsOnUser)
    ) return true;
    // The judge said it needs the user, and has not said otherwise since.
    return open.wait.conditions.some((each, index) =>
      each.kind === "text" &&
      this.#judged(sessionId, open, index).at(-1)?.verdict === "needs-user"
    );
  }

  /** The judge's looks at one of a wait's conditions, oldest first. */
  #judged(sessionId: string, open: Open, index: number): WaitCheckEvent[] {
    return this.#port.store.eventsOfKinds(
      sessionId,
      [WAIT_CHECK_KIND],
      open.seq,
    ).map((event) => event.native as WaitCheckEvent)
      .filter((check) =>
        check.id === open.wait.id && check.condition === index &&
        check.verdict !== "error"
      );
  }

  /** When a wait's free-text condition is next judged. */
  #judgeDue(sessionId: string, open: Open, index: number): number {
    const condition = open.wait.conditions[index] as { everyHours: number };
    // A failed look counts too, so a failing judge is not called again at once.
    const last = this.#port.store.eventsOfKinds(
      sessionId,
      [WAIT_CHECK_KIND],
      open.seq,
    ).map((event) => event.native as WaitCheckEvent)
      .findLast((check) =>
        check.id === open.wait.id && check.condition === index
      )?.at ?? open.wait.parkedAt;
    return Date.parse(last) + condition.everyHours * 3_600_000;
  }

  /**
   * The wait that ended at its deadline, with the user not having spoken
   * or said done since: a card in Needs you.
   */
  deadlineOf(
    sessionId: string,
    since: { doneSeq: number; lastPromptSeq: number },
  ): { summary: string; days: number } | null {
    if (this.#open.has(sessionId)) return null;
    const ended = this.#ended.get(sessionId);
    if (!ended || ended.end.why !== "deadline") return null;
    if (ended.seq <= since.doneSeq || ended.seq <= since.lastPromptSeq) {
      return null;
    }
    const days = Math.max(
      1,
      Math.round(
        (Date.parse(ended.wait.deadline) - Date.parse(ended.wait.parkedAt)) /
          86_400_000,
      ),
    );
    return { summary: ended.wait.summary, days };
  }

  /** A session's open wait, as its row and overview show it. */
  view(session: StoredSession): WaitView | undefined {
    // A wake that fired and is held shows as the wait it ended, quiet.
    const owed = this.#owedOf(session.id);
    const open = this.#open.get(session.id) ??
      (owed ? this.#ended.get(session.id) : undefined);
    if (!open) return undefined;
    const { store } = this.#port;
    const { wait } = open;
    const begun = owed ? 0 : open.seq;
    const checks = store.eventsOfKinds(session.id, [WAIT_CHECK_KIND], begun)
      .map((event) => event.native as WaitCheckEvent)
      .filter((check) => check.id === wait.id);
    const titleOf = (id: string) => store.session(id)?.title ?? id;
    const times = wait.conditions.flatMap((each) =>
      each.kind === "time" ? [each.at] : []
    ).sort();
    return {
      id: wait.id,
      summary: wait.summary,
      parkedAt: wait.parkedAt,
      deadline: wait.deadline,
      user: !owed &&
        wait.conditions.some(waitsOnUser),
      conditions: wait.conditions.map((condition, index) => {
        const logged = checks.findLast((check) => check.condition === index);
        const looked = this.#looks.get(`${wait.id}:${index}`);
        const last = looked && (!logged || looked.at >= logged.at)
          ? looked
          : logged;
        return {
          kind: condition.kind,
          text: conditionText(condition, titleOf, this.#dreamTitle),
          how: conditionHow(
            condition,
            this.#readerNames(),
            this.#followedNames(),
          ),
          ...(last
            ? {
              last: { verdict: last.verdict, reason: last.reason, at: last.at },
            }
            : {}),
        };
      }),
      next: [
        ...times,
        ...(wait.conditions.some((each) =>
            each.kind === "ref-changed" && !this.#follower(each)
          )
          ? [
            new Date(
              Math.max(this.#refsWatchedAt, Date.parse(wait.parkedAt)) +
                REF_WATCH_MS,
            ).toISOString(),
          ]
          : []),
        ...(wait.conditions.some((each) =>
            isWatched(each) && !this.#follower(each)
          )
          ? [
            new Date(
              Math.max(this.#watchedAt, Date.parse(wait.parkedAt)) + WATCH_MS,
            ).toISOString(),
          ]
          : []),
        ...(owed
          ? []
          : wait.conditions.flatMap((each, index) =>
            each.kind === "text"
              ? [new Date(this.#judgeDue(session.id, open as Open, index))
                .toISOString()]
              : []
          )),
      ].sort()[0] ?? null,
      ...(owed ? { owed } : {}),
      ...(wait.limit
        ? {
          limit: {
            resumesAt: wait.limit.resumesAt,
            provider: wait.limit.provider,
            profile: wait.limit.profile,
            ...(this.#queued.has(session.id)
              ? { queued: this.#queued.get(session.id)! }
              : {}),
            ...(this.#port.limitPlace?.(session.id)
              ? { place: this.#port.limitPlace(session.id)! }
              : {}),
            ...(this.#port.limitRank?.(session.id)
              ? { rank: this.#port.limitRank(session.id)! }
              : {}),
          },
        }
        : {}),
      ...(wait.network
        ? {
          network: {
            resumesAt: wait.network.resumesAt,
            attempt: wait.network.attempt,
            offline: this.#offline.has(session.id),
          },
        }
        : {}),
      ...(this.#problemOf(session.id, owed ? null : open as Open)
        ? { problem: this.#problemOf(session.id, open as Open)! }
        : {}),
    };
  }

  /** What helm cannot do for a wait, said on its card. */
  #problemOf(sessionId: string, open: Open | null): string | null {
    if (!open) return null;
    const { wait } = open;
    const problems: string[] = [];
    if (
      this.#problem &&
      wait.conditions.some((each) =>
        each.kind === "pr" || each.kind === "ci-green" ||
        each.kind === "text" || each.kind === "release" ||
        each.kind === "branch-landed"
      )
    ) problems.push(this.#problem);
    if (
      this.#readerProblem &&
      wait.conditions.some((each) =>
        each.kind === "text" &&
        readerRefs(this.#readers(), [...each.refs, each.criteria]).length > 0
      )
    ) problems.push(this.#readerProblem);
    for (const [index, each] of wait.conditions.entries()) {
      if (
        each.kind !== "deployed" && each.kind !== "ref-changed" &&
        each.kind !== "branch-landed"
      ) continue;
      const look = this.#looks.get(`${wait.id}:${index}`);
      if (look?.verdict === "error") problems.push(look.reason);
    }
    for (const [index, each] of wait.conditions.entries()) {
      if (each.kind !== "text") continue;
      const recent = this.#judged(sessionId, open, index).slice(-BLIND_AFTER);
      if (
        recent.length === BLIND_AFTER &&
        recent.every((check) => check.verdict === "cant-tell")
      ) {
        problems.push("helm can't see enough: Wake now or add a link");
      }
    }
    return problems.length > 0 ? problems.join("; ") : null;
  }

  /**
   * helm's own pause of a session a usage limit cut off: a wait whose one
   * condition is the time it resumes, replacing any wait of the agent's
   * (the agent's turn did not end by its choice). Its wake is the carry-on
   * prompt; a message from the user ends it as any wait.
   */
  pauseForLimit(session: StoredSession, limit: WaitLimit): void {
    const now = this.#port.now();
    if (this.#open.has(session.id)) this.end(session.id, "replaced");
    const wait: WaitEvent = {
      id: this.#port.newId(),
      conditions: [{ kind: "time", at: limit.resumesAt }],
      summary: "Paused by its usage limit",
      // A day past the resume: a wake held longer than that asks the user.
      deadline: new Date(
        Math.max(Date.parse(limit.resumesAt), now) + 86_400_000,
      ).toISOString(),
      parkedAt: new Date(now).toISOString(),
      cwd: session.cwd,
      limit,
    };
    const record = this.#port.append(
      session.id,
      helmEvent(
        WAIT_KIND,
        `Paused by ${
          providerLabel(limit.provider)
        }'s usage limit: helm resumes it at ` +
          `${shortTime(limit.resumesAt)}. ${limit.text}`,
        wait,
      ),
    );
    this.#open.set(session.id, { seq: record.seq, wait });
    this.#port.changed(session.id);
  }

  /**
   * helm's own pause of a session a lost network connection cut off
   * (docs/network-stop.md): a wait whose one condition is the time it
   * resumes, replacing any wait of the agent's. It waits on helm, not on
   * the user. Its wake is the carry-on prompt; a message from the user ends
   * it as any wait.
   */
  pauseForNetwork(session: StoredSession, network: WaitNetwork): void {
    const now = this.#port.now();
    // A park of the agent's own it replaces is named in the resume prompt,
    // so the agent parks again rather than think it still waits.
    const before = this.#open.get(session.id)?.wait;
    const dropped = network.dropped ?? before?.network?.dropped ??
      (before && !before.limit && !before.outdated && !before.network
        ? before.summary
        : undefined);
    if (dropped !== undefined) network = { ...network, dropped };
    if (this.#open.has(session.id)) this.end(session.id, "replaced");
    const wait: WaitEvent = {
      id: this.#port.newId(),
      conditions: [{ kind: "time", at: network.resumesAt }],
      summary: "Cut off by the network",
      // A day past the resume, as for a limit; also while it is held
      // offline, so a probe that reads offline wrongly cannot hold it for
      // ever.
      deadline: new Date(
        Math.max(Date.parse(network.resumesAt), now) + 86_400_000,
      ).toISOString(),
      parkedAt: new Date(now).toISOString(),
      cwd: session.cwd,
      network,
    };
    const record = this.#port.append(
      session.id,
      helmEvent(
        WAIT_KIND,
        `Cut off by the network: helm resumes it when the connection is ` +
          `back, from ${shortTime(network.resumesAt)}. ${network.text}`,
        wait,
      ),
    );
    this.#open.set(session.id, { seq: record.seq, wait });
    this.#port.changed(session.id);
  }

  /**
   * The newest pause for the network, open or ended: null when the newest
   * wait is not one.
   */
  lastNetwork(sessionId: string): WaitNetwork | null {
    return (this.#open.get(sessionId)?.wait ??
      this.#ended.get(sessionId)?.wait)?.network ?? null;
  }

  /**
   * helm's own pause of a session whose provider's CLI was too old for its
   * turn (docs/cli-update.md): a wait whose one condition is the binary on
   * disk changing from `was`, replacing any wait of the agent's. It does not
   * wait on the user: one banner asks for the update. Its wake is the
   * carry-on prompt; a message from the user ends it as any wait.
   */
  pauseForOutdated(
    session: StoredSession,
    outdated: WaitOutdated,
    was: string,
  ): void {
    const now = this.#port.now();
    if (this.#open.has(session.id)) this.end(session.id, "replaced");
    const agent = PROVIDERS[outdated.provider as ProviderId]?.agent ??
      outdated.provider;
    const wait: WaitEvent = {
      id: this.#port.newId(),
      conditions: [{
        kind: "helm",
        action: "cli-updated",
        subject: outdated.provider,
        was,
      }],
      summary: `Paused until ${agent} is updated`,
      // A week: past that, the user is asked, as for any wait.
      deadline: new Date(now + 7 * 86_400_000).toISOString(),
      parkedAt: new Date(now).toISOString(),
      cwd: session.cwd,
      outdated,
    };
    const record = this.#port.append(
      session.id,
      helmEvent(
        WAIT_KIND,
        `Paused: ${agent}${
          outdated.running ? ` ${outdated.running}` : ""
        } is too old for this turn. helm resumes it once ${agent} is ` +
          `updated. ${outdated.text}`,
        wait,
      ),
    );
    this.#open.set(session.id, { seq: record.seq, wait });
    this.#port.changed(session.id);
  }

  /** The newest pause for a CLI too old, open or ended; null if not one. */
  lastOutdated(sessionId: string): WaitOutdated | null {
    return (this.#open.get(sessionId)?.wait ??
      this.#ended.get(sessionId)?.wait)?.outdated ?? null;
  }

  /** The open pauses for a CLI too old. */
  outdatedPauses(): { sessionId: string; wait: WaitEvent }[] {
    return [...this.#open].flatMap(([sessionId, { wait }]) =>
      wait.outdated ? [{ sessionId, wait }] : []
    );
  }

  /**
   * The newest pause for a usage limit, open or ended, for the backoff of
   * the next: null when the newest wait is not one.
   */
  lastLimit(sessionId: string): WaitLimit | null {
    return (this.#open.get(sessionId)?.wait ??
      this.#ended.get(sessionId)?.wait)?.limit ?? null;
  }

  /**
   * The agent's `park_until`: begins a wait, replacing any open one, or
   * with no conditions ends the open one. Returns the honest reply.
   */
  async park(
    caller: StoredSession,
    args: Record<string, unknown>,
    options: {
      approvedCommand?: boolean;
      send?: SendDraft;
      approve?: ApprovalAsk;
    } = {},
  ): Promise<string> {
    let raw = args.conditions;
    // A client whose schema flattened the list may send it as JSON text.
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        // Refused below.
      }
    }
    if (!Array.isArray(raw)) {
      throw new WaitError(
        "conditions must be a list: [] to stop waiting, or 1 to " +
          `${MAX_CONDITIONS} conditions.`,
      );
    }
    const now = this.#port.now();
    if (raw.length === 0) {
      // Standing Approve cards outlive their wait (a reply ends the wait,
      // not a card), so stopping takes them back too.
      const cards = standingApprovals(this.#port.store.attention(caller.id))
        .filter((each) => each.state === "open");
      const acts = cards.map((each) => `“${each.act}”`).join(", ");
      const tookBack = cards.length === 0
        ? ""
        : cards.length === 1
        ? ` Took back your Approve card for ${acts}: it is no longer in ` +
          `Needs you.`
        : ` Took back your ${cards.length} Approve cards, for ${acts}: none ` +
          `is in Needs you any more.`;
      if (tookBack) {
        this.#port.append(
          caller.id,
          helmEvent(
            WAITING_ON_USER_KIND,
            `Took back: ${
              cards.map((each) => `Approve: ${each.act}`).join("; ")
            }`,
            { action: "", withdrawn: true } satisfies WaitingOnUserEvent,
          ),
        );
        this.#port.changed(caller.id);
      }
      const open = this.#open.get(caller.id);
      if (!open) {
        return tookBack
          ? tookBack.trim()
          : "You were not waiting on anything. Nothing changed.";
      }
      this.end(caller.id, "cleared", { issuedBy: `session:${caller.id}` });
      return `Stopped waiting for: ${open.wait.summary}.${tookBack}`;
    }
    if (raw.length > MAX_CONDITIONS) {
      throw new WaitError(`At most ${MAX_CONDITIONS} conditions.`);
    }
    const conditions: WaitCondition[] = [];
    for (const [index, each] of raw.entries()) {
      conditions.push(
        await this.#condition(caller, each, index, now, options),
      );
    }
    // A hand-over's park keeps the hand-over's card, with its Take over: a
    // condition that writes a card of its own would replace it.
    if (
      conditions.some((each) =>
        each.kind === "helm" && each.action === "browser-returned" &&
        each.subject
      ) &&
      conditions.some((each) =>
        waitsOnUser(each) &&
        !(each.kind === "helm" && each.action === "browser-returned")
      )
    ) {
      throw new WaitError(
        "browser-returned already waits on the user, with the Take over " +
          "card of your hand-over. Park on it alone, or beside conditions " +
          "that do not ask the user.",
      );
    }
    const gate = conditions.some((each) => each.kind !== "user");
    if (
      !gate && conditions.some((each) => each.kind === "user" && each.after)
    ) {
      throw new WaitError(
        "A user step with after: true comes after another condition, so " +
          "give one (the release, the merge) beside it.",
      );
    }
    const summary = oneLine(String(args.summary ?? "")).trim();
    if (!summary) {
      throw new WaitError(
        "Give a summary: what you wait for, in a few words, for the user's " +
          "sidebar.",
      );
    }
    let deadline = now + DEFAULT_DEADLINE_MS;
    if (args.deadline !== undefined && args.deadline !== null) {
      const at = parseWhen(args.deadline, now);
      if (at === null || at <= now) {
        throw new WaitError(
          "deadline must be a time to come: an ISO time, or a span such as " +
            "`3d` or `12h`.",
        );
      }
      if (at > now + MAX_DEADLINE_MS) {
        throw new WaitError("deadline may be at most 14 days away (`14d`).");
      }
      deadline = at;
    }
    const replaced = this.#open.get(caller.id);
    const titleOf = (id: string) => this.#port.store.session(id)?.title ?? id;
    // One already true: nothing to wait for.
    const standing: string[] = [];
    for (const condition of conditions) {
      // Its baseline was read just now: there is nothing new to see.
      if (condition.kind === "ref-changed") continue;
      const look = await this.#lookAt(caller, condition);
      // How CI stands now, pending or red, is said with the park.
      if (condition.kind === "ci-green" && look?.verdict === "not-yet") {
        standing.push(look.reason);
      }
      if (look?.verdict !== "met") continue;
      if (replaced) this.end(caller.id, "replaced");
      return `Not parked: ${
        conditionText(condition, titleOf, this.#dreamTitle)
      } already (${look.reason}). Go ahead.${
        replaced ? " Your earlier wait is ended." : ""
      }`;
    }
    if (replaced) this.end(caller.id, "replaced");
    const wait: WaitEvent = {
      id: this.#port.newId(),
      conditions,
      summary: summary.slice(0, MAX_SUMMARY),
      deadline: new Date(deadline).toISOString(),
      parkedAt: new Date(now).toISOString(),
      cwd: caller.cwd,
    };
    const user = conditions.find((each) =>
      each.kind === "user" && waitsOnUser(each)
    ) as Extract<WaitCondition, { kind: "user" }> | undefined;
    const [inHelm] = conditions.flatMap((each) =>
      each.kind === "helm" && waitsOnUser(each) ? [each] : []
    );
    // Needs you lists it with the action, as `waiting_on_user` does. A
    // hand-over of the browser (`browser_hand_over`) wrote its own, with
    // its Take over, which a card of the park's would replace.
    const action = user?.action ??
      (inHelm && inHelm.action !== "browser-returned"
        ? capital(helmActionText(inHelm, titleOf, this.#dreamTitle))
        : null);
    if (action) {
      this.#port.append(
        caller.id,
        helmEvent(
          WAITING_ON_USER_KIND,
          `Waiting on you: ${action}`,
          {
            action,
            // Earlier Approve cards stand beside this one.
            stacks: true,
            ...(options.send ? { send: options.send } : {}),
            ...(options.approve ? { approve: options.approve } : {}),
            // Its card shows the item, with Accept and Drop.
            ...(!user && inHelm?.action === "dream-accepted"
              ? { dream: inHelm.subject! }
              : {}),
            // A question whose body is a page: its card names the panel.
            ...(!user && inHelm?.action === "panel-sent"
              ? { panel: inHelm.subject! }
              : {}),
          } satisfies WaitingOnUserEvent,
        ),
      );
    }
    const record = this.#port.append(
      caller.id,
      helmEvent(WAIT_KIND, `Parked until: ${wait.summary}`, wait),
    );
    this.#open.set(caller.id, { seq: record.seq, wait });
    this.#port.changed(caller.id);
    // A follow starts now, so its first read is the baseline of the park.
    if (!this.#port.quiet?.()) this.#follow(now);
    // A condition already true fires on the next look, not inside the call.
    queueMicrotask(() => this.tick());
    if (conditions.some((each) => each.kind === "ci-green")) {
      this.#port.ci?.poke();
    }
    return [
      `${replaced ? "Replaced your wait. " : ""}Parked until: ${wait.summary}.`,
      ...standing.map((each) => `Now: ${each}.`),
      "Any one of these wakes you, with a prompt that says which:",
      ...conditions.map((condition) =>
        `- ${conditionText(condition, titleOf, this.#dreamTitle)}: ${
          conditionHow(condition, this.#readerNames(), this.#followedNames())
        }.`
      ),
      `If none has happened by ${shortTime(wait.deadline)}, the user is ` +
      "asked what to do; you are not woken.",
      "A message from the user ends this wait; messages from other " +
      "sessions do not. End your turn now, and do not poll.",
      ...(gate &&
          conditions.some((each) =>
            each.kind === "user" && !each.after &&
            /^(once|when|after)\b/i.test(each.action)
          )
        ? [
          "Your user step reads as one they cannot do until something else " +
          "happens, yet it lists you in Needs you now. If so, park again " +
          "with after: true on it, or on the other conditions alone: " +
          "the wake is your cue to ask them.",
        ]
        : []),
    ].join("\n");
  }

  async #condition(
    caller: StoredSession,
    raw: unknown,
    index: number,
    now: number,
    options: { approvedCommand?: boolean },
  ): Promise<WaitCondition> {
    const where = `conditions[${index}]`;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new WaitError(`${where} must be an object with a kind.`);
    }
    const fields = raw as Record<string, unknown>;
    const kind = String(fields.kind ?? "") as WaitCondition["kind"];
    if (!KINDS.has(kind)) {
      throw new WaitError(
        `${where}: helm does not check kind "${kind}". It checks: ` +
          `${[...KINDS].join(", ")}.`,
      );
    }
    switch (kind) {
      case "time": {
        const at = parseWhen(fields.at, now);
        if (at === null) {
          throw new WaitError(
            `${where}: at must be an ISO time or a span such as \`30m\`, ` +
              "`2h` or `1d`.",
          );
        }
        return { kind, at: new Date(at).toISOString() };
      }
      case "session": {
        const id = String(fields.sessionId ?? "");
        const target = this.#port.store.session(id);
        if (!target || workspaceOf(target) !== workspaceOf(caller)) {
          throw new WaitError(`${where}: there is no session ${id}.`);
        }
        if (id === caller.id) {
          throw new WaitError(`${where}: a session cannot wait on itself.`);
        }
        const on = fields.on ?? "turn-ends";
        if (on !== "turn-ends" && on !== "archived") {
          throw new WaitError(`${where}: on must be turn-ends or archived.`);
        }
        return { kind, sessionId: id, on, sinceSeq: target.lastSeq };
      }
      case "user": {
        const action = oneLine(String(fields.action ?? "")).trim()
          .slice(0, MAX_ACTION);
        if (!action) {
          throw new WaitError(`${where}: say what the user is to do.`);
        }
        return fields.after === true ? { kind, action, after: true } : {
          kind,
          action,
        };
      }
      case "ci-green": {
        if (!this.#port.ci) {
          throw new WaitError(
            `${where}: the red CI watch is off in this helm, so nothing ` +
              "would see CI go green.",
          );
        }
        if (fields.branch !== undefined && fields.branch !== null) {
          throw new WaitError(
            `${where}: ci-green watches the default branch only; for a ` +
              "pull request's checks, wait on the pr.",
          );
        }
        const repo = typeof fields.repo === "string" ? fields.repo : undefined;
        const ci = await this.#port.ci.of(caller, repo);
        return { kind, repo: ci.repo, root: ci.root };
      }
      case "pr": {
        const number = Number(fields.number);
        if (!Number.isInteger(number) || number <= 0) {
          throw new WaitError(`${where}: number must be a pull request's.`);
        }
        const state = fields.state ?? "merged";
        if (
          state !== "merged" && state !== "closed" && state !== "any" &&
          state !== "checks-done"
        ) {
          throw new WaitError(
            `${where}: state must be merged, closed (without merging), ` +
              "any, or checks-done (every check on its head finished).",
          );
        }
        const repo = await this.#repo(caller, fields.repo, where);
        return { kind, repo, number, state };
      }
      case "landed": {
        const ref = String(fields.ref ?? "").trim();
        if (!ref || ref.startsWith("-") || /\s/.test(ref)) {
          throw new WaitError(`${where}: ref must be a commit or a branch.`);
        }
        const own = await this.#name(caller.repoRoot);
        const repo = await this.#repo(caller, fields.repo, where);
        if (repo !== own) {
          throw new WaitError(
            `${where}: landed is read in this session's own repository ` +
              `(${own ?? "which has no GitHub origin"}); for another, wait ` +
              "on its pr.",
          );
        }
        const head = await this.#port.run(
          "git",
          ["rev-parse", "--abbrev-ref", "origin/HEAD"],
          caller.repoRoot,
        );
        const branch = head.ok
          ? head.stdout.trim().replace(/^origin\//, "") || "main"
          : "main";
        return { kind, repo, ref, branch };
      }
      case "branch-landed":
        return await this.#branchCondition(caller, fields, where, now);
      case "command": {
        if (!options.approvedCommand) {
          throw new WaitError(
            `${where}: a command runs only as the user approved it: use ` +
              "park_until_command, which asks permission, for a wait with " +
              "a command.",
          );
        }
        const cmd = String(fields.cmd ?? "").trim();
        if (!cmd || cmd.length > MAX_COMMAND) {
          throw new WaitError(
            `${where}: cmd must be a command of at most ${MAX_COMMAND} ` +
              "characters.",
          );
        }
        return { kind, cmd, cwd: caller.cwd };
      }
      case "deployed": {
        const targets = this.#deployTargets();
        const names = Object.keys(targets);
        if (names.length === 0) {
          throw new WaitError(
            `${where}: this helm has no deployment targets configured ` +
              "(selfPark.deployTargets in helm.config.json), so nothing " +
              "would see a deploy. Ask the user to add one, or wait on the " +
              "pr or the landing instead.",
          );
        }
        const target = String(fields.target ?? "").trim();
        if (!Object.hasOwn(targets, target)) {
          throw new WaitError(
            `${where}: target must be one of the configured deployments: ` +
              `${names.join(", ")}.`,
          );
        }
        const commit = String(fields.commit ?? "").trim();
        if (!COMMIT_PATTERN.test(commit)) {
          throw new WaitError(
            `${where}: commit must be a commit's sha, 7 to 40 hex digits.`,
          );
        }
        return { kind, target, commit: commit.toLowerCase() };
      }
      case "release":
        return await this.#releaseCondition(caller, fields, where, now);
      case "ref-changed":
        return await this.#refCondition(caller, fields, where);
      case "text": {
        if (!this.#port.judge || this.#port.judge.config.judgeCallsPerDay < 1) {
          throw new WaitError(
            `${where}: this helm has no judge for free text ` +
              "(selfPark.judgeCallsPerDay is 0); use a kind it checks.",
          );
        }
        const criteria = String(fields.criteria ?? "").trim();
        if (!criteria || criteria.length > 1000) {
          throw new WaitError(
            `${where}: criteria must say, in at most 1000 characters, what ` +
              "would let you go on.",
          );
        }
        const refs = fields.refs === undefined ? [] : fields.refs;
        if (
          !Array.isArray(refs) || refs.length > 10 ||
          refs.some((ref) => typeof ref !== "string" || ref.length > 300)
        ) {
          throw new WaitError(
            `${where}: refs must be at most 10 links or names: a GitHub ` +
              "pull request or issue (URL, owner/name#n, #n)" +
              this.#readerNames().map((name) => ` or ${name}`).join("") +
              ".",
          );
        }
        const every = fields.every === undefined ? 6 : Number(fields.every);
        if (!Number.isFinite(every) || every < 1 || every > 24) {
          throw new WaitError(`${where}: every must be 1 to 24 hours.`);
        }
        return {
          kind,
          criteria,
          refs: (refs as string[]).map((ref) => ref.trim()).filter(Boolean),
          everyHours: every,
        };
      }
      case "helm": {
        if (!this.#port.helm) {
          throw new WaitError(
            `${where}: this helm does not watch for actions in it.`,
          );
        }
        const made = helmCondition(this.#port.helm, caller, fields, where);
        if ("refused" in made) throw new WaitError(made.refused);
        return made;
      }
      case "browser":
        return await this.#browserCondition(caller, fields, where);
      default:
        throw new WaitError(`${where}: helm does not check kind "${kind}".`);
    }
  }

  async #browserCondition(
    caller: StoredSession,
    fields: Record<string, unknown>,
    where: string,
  ): Promise<WaitCondition> {
    const browser = this.#port.browser;
    if (!browser) {
      throw new WaitError(`${where}: this helm has no browser.`);
    }
    const selector = typeof fields.selector === "string"
      ? fields.selector.trim()
      : "";
    if (!selector || selector.length > MAX_SELECTOR) {
      throw new WaitError(
        `${where}: selector must be a CSS selector of 1 to ${MAX_SELECTOR} ` +
          "characters, such as `#account-menu`.",
      );
    }
    if (fields.present !== undefined && typeof fields.present !== "boolean") {
      throw new WaitError(`${where}: present must be true or false.`);
    }
    const url = fields.url === undefined || fields.url === null
      ? undefined
      : typeof fields.url === "string" && fields.url.trim()
      ? fields.url.trim()
      : null;
    if (url === null || (url && url.length > MAX_SELECTOR)) {
      throw new WaitError(
        `${where}: url must be a part of the address, or a glob with *.`,
      );
    }
    if (!browser.holds(caller.id)) {
      throw new WaitError(
        `${where}: you do not hold helm's browser. Open the page with ` +
          "browser_navigate first; a wait on the page looks at the tab you " +
          "hold.",
      );
    }
    try {
      await browser.look(caller.id, selector);
    } catch (error) {
      throw new WaitError(
        `${where}: Chrome does not take \`${selector}\` as a CSS selector` +
          `${error instanceof Error ? ` (${oneLine(error.message)})` : ""}.`,
      );
    }
    return {
      kind: "browser",
      selector,
      present: fields.present !== false,
      ...(url ? { url } : {}),
    };
  }

  /**
   * The tab moved, or the browser's own clock ticked: waits on the page
   * look now. One look at a time; a look asked meanwhile is the one under
   * way.
   */
  browserMoved(): Promise<void> {
    if (this.#browserLooking) return this.#browserLooking;
    if (
      ![...this.#open.values()].some(({ wait }) =>
        wait.conditions.some((each) => each.kind === "browser")
      )
    ) return Promise.resolve();
    this.#browserLooking = (async () => {
      for (const [sessionId, { wait }] of [...this.#open]) {
        await this.#checkBrowser(sessionId, wait);
      }
    })().catch((error) => console.error("helm: a browser wait failed", error))
      .finally(() => this.#browserLooking = null);
    return this.#browserLooking;
  }

  /** A wait's conditions on the browser's page, looked at; fires the first met. */
  async #checkBrowser(sessionId: string, wait: WaitEvent): Promise<boolean> {
    const session = this.#port.store.session(sessionId);
    if (!session) return false;
    for (const [index, each] of wait.conditions.entries()) {
      if (each.kind !== "browser") continue;
      const look = await this.#lookAt(session, each);
      if (look?.verdict !== "met") continue;
      if (this.#open.get(sessionId)?.wait.id !== wait.id) return true;
      this.#fire(sessionId, index, look.reason);
      return true;
    }
    return false;
  }

  /** The repository a condition names, or the session's own. */
  async #repo(
    caller: StoredSession,
    raw: unknown,
    where: string,
  ): Promise<string> {
    const named = typeof raw === "string" && raw.trim()
      ? raw.trim()
      : await this.#name(caller.repoRoot);
    if (!named || !/^[\w.-]+\/[\w.-]+$/.test(named)) {
      throw new WaitError(
        typeof raw === "string" && raw.trim()
          ? `${where}: "${raw}" is not a GitHub owner/name.`
          : `${where}: this session's repository has no GitHub origin; ` +
            "name one as repo: owner/name.",
      );
    }
    return named;
  }

  /** A `branch-landed` condition: the branch must be on GitHub now. */
  async #branchCondition(
    caller: StoredSession,
    fields: Record<string, unknown>,
    where: string,
    now: number,
  ): Promise<WaitCondition> {
    const branch = String(fields.branch ?? "").trim()
      .replace(/^origin\//, "");
    if (!BRANCH_PATTERN.test(branch)) {
      throw new WaitError(`${where}: branch must be a branch's name.`);
    }
    const repo = await this.#repo(caller, fields.repo, where);
    const root = caller.repoRoot;
    const base = await this.#port.run(
      "gh",
      ["api", `repos/${repo}`, "--jq", ".default_branch"],
      root,
    );
    if (!base.ok || !base.stdout.trim()) {
      throw new WaitError(
        `${where}: gh could not read ${repo}: ${firstLine(base)}`,
      );
    }
    const tip = await this.#tipOf(repo, branch, root);
    if (tip === null) {
      throw new WaitError(`${where}: ${repo} has no branch ${branch}.`);
    }
    if ("problem" in tip) {
      throw new WaitError(
        `${where}: gh could not read ${branch}: ${tip.problem}`,
      );
    }
    return {
      kind: "branch-landed",
      repo,
      branch,
      base: base.stdout.trim(),
      tip: tip.sha,
      since: new Date(now).toISOString(),
    };
  }

  /** A branch's tip on GitHub; null if it has no such branch. */
  async #tipOf(
    repo: string,
    branch: string,
    root: string,
  ): Promise<{ sha: string } | { problem: string; result: RunResult } | null> {
    const result = await this.#port.run(
      "gh",
      ["api", `repos/${repo}/branches/${branch}`, "--jq", ".commit.sha"],
      root,
    );
    if (result.ok && result.stdout.trim()) {
      return { sha: result.stdout.trim() };
    }
    if (/\b404\b|Not Found|Branch not found/i.test(result.stderr)) return null;
    return { problem: firstLine(result), result };
  }

  /** One look at a `branch-landed`: three gh calls at most. */
  async #lookAtBranch(
    session: StoredSession,
    condition: Extract<WaitCondition, { kind: "branch-landed" }>,
    look: (verdict: Look["verdict"], reason: string) => Look,
  ): Promise<Look | null> {
    const { repo, branch, base } = condition;
    const root = session.repoRoot;
    const key = `${repo}|${branch}`;
    const listed = await this.#port.run("gh", [
      "pr",
      "list",
      "-R",
      repo,
      "--head",
      branch,
      "--state",
      "merged",
      "--json",
      "number,title,mergedAt,headRefOid",
      "--limit",
      "20",
    ], root);
    if (this.#unusable(listed)) return null;
    if (!listed.ok) {
      return look("error", `gh pr list failed: ${firstLine(listed)}`);
    }
    let merged: GhMergedPr[];
    try {
      merged = JSON.parse(listed.stdout);
      if (!Array.isArray(merged)) throw new Error("not a list");
    } catch {
      return look("error", "gh pr list gave no JSON");
    }
    const tip = await this.#tipOf(repo, branch, root);
    if (tip && "problem" in tip) {
      if (this.#unusable(tip.result)) return null;
      return look("error", `gh could not read ${branch}: ${tip.problem}`);
    }
    // The branch moves: what it last pointed at is what must land.
    const last = tip?.sha ?? this.#tips.get(key) ?? condition.tip;
    if (tip) this.#tips.set(key, tip.sha);
    const pr = merged.find((each) =>
      each.headRefOid === last ||
      (each.mergedAt &&
        Date.parse(each.mergedAt) >= Date.parse(condition.since))
    );
    if (pr) {
      return look(
        "met",
        `${repo}#${pr.number} "${pr.title}" from ${branch} is merged`,
      );
    }
    const compared = await this.#port.run("gh", [
      "api",
      `repos/${repo}/compare/${base}...${last}?per_page=1`,
      "--jq",
      ".status",
    ], root);
    if (this.#unusable(compared)) return null;
    const status = compared.ok ? compared.stdout.trim() : "";
    if (status === "behind" || status === "identical") {
      return look(
        "met",
        `${branch}'s tip ${last.slice(0, 7)} is on ${repo} ${base}`,
      );
    }
    if (!tip) {
      return look(
        "error",
        `${branch} was deleted from ${repo} without landing on ${base}`,
      );
    }
    if (!compared.ok) {
      return look("error", `gh api compare failed: ${firstLine(compared)}`);
    }
    return look(
      "not-yet",
      `${branch} (${last.slice(0, 7)}) is not on ${repo} ${base} yet`,
    );
  }

  async #name(root: string): Promise<string | null> {
    if (this.#names.has(root)) return this.#names.get(root)!;
    const origin = await this.#port.run(
      "git",
      ["remote", "get-url", "origin"],
      root,
    );
    const name = origin.ok ? githubName(origin.stdout) : null;
    this.#names.set(root, name);
    return name;
  }

  /** Ends a session's open wait, if it has one. Returns whether it did. */
  end(
    sessionId: string,
    why: WaitEndWhy,
    extra: Omit<WaitEndEvent, "id" | "why"> = {},
  ): boolean {
    const open = this.#open.get(sessionId);
    if (!open) return false;
    const end: WaitEndEvent = { id: open.wait.id, why, ...extra };
    const record = this.#port.append(
      sessionId,
      helmEvent(WAIT_END_KIND, endText(open.wait, end), end),
    );
    this.#open.delete(sessionId);
    this.#ended.set(sessionId, { seq: record.seq, end, wait: open.wait });
    this.#unfollow(open.wait);
    this.#port.changed(sessionId);
    return true;
  }

  /**
   * The user sent the session a message: that ends its wait. Returns the
   * summary of the wait it ended, for the line that tells the agent.
   */
  userSpoke(sessionId: string, issuedBy: string): string | null {
    const open = this.#open.get(sessionId);
    if (!open) return null;
    this.end(sessionId, "user", { issuedBy });
    return open.wait.summary;
  }

  /** The user said done: that ends a wait on them. */
  userDone(sessionId: string, issuedBy: string): void {
    if (this.waitsOnUser(sessionId)) {
      this.end(sessionId, "cleared", { issuedBy });
    }
  }

  /** The session was archived: its wait ends, and waits on it may fire. */
  archived(sessionId: string): void {
    this.end(sessionId, "archived");
    this.#sessionMoved(sessionId);
  }

  /** A session's status changed: waits on it may fire, and its own wake. */
  statusChanged(session: StoredSession): void {
    this.#sessionMoved(session.id);
    if (!busy(session.status)) this.#giveOwed(session.id);
  }

  /** The user's buttons on the wait's card and its deadline. */
  async command(
    sessionId: string,
    action: "check" | "wake" | "stop",
    issuedBy: string,
  ): Promise<void> {
    const open = this.#open.get(sessionId);
    const ended = this.#ended.get(sessionId);
    switch (action) {
      case "check":
        this.#watchedAt = 0;
        this.#refsWatchedAt = 0;
        if (open) {
          for (const [index, each] of open.wait.conditions.entries()) {
            if (each.kind === "text") this.#judge(sessionId, open, index);
          }
        }
        if (
          open?.wait.conditions.some((each) => each.kind === "ci-green")
        ) this.#port.ci?.poke();
        await this.tick();
        return;
      case "stop":
        this.end(sessionId, "cleared", { issuedBy });
        return;
      case "wake": {
        const wait = open?.wait ??
          (ended?.end.why === "deadline" ? ended.wait : null);
        if (!wait) return;
        if (open) this.end(sessionId, "user", { issuedBy });
        if (wait.limit) {
          await this.#port.wake(
            sessionId,
            resumePrompt(wait.limit.provider, true),
          );
          return;
        }
        if (wait.outdated) {
          await this.#port.wake(
            sessionId,
            outdatedResumePrompt(wait.outdated.provider, null, true),
          );
          return;
        }
        if (wait.network) {
          await this.#port.wake(
            sessionId,
            networkResumePrompt(
              wait.network.provider,
              true,
              wait.network.dropped,
            ),
          );
          return;
        }
        await this.#port.wake(
          sessionId,
          `Woken by the user, before anything you waited on happened${
            open ? "" : " (your wait reached its deadline)"
          }. You parked for: ${wait.summary}`,
        );
        return;
      }
    }
  }

  /**
   * One look at every open wait, and at every wake held. Never two at once:
   * asked during one, it looks once more after it.
   */
  tick(): Promise<void> {
    if (this.#ticking) {
      return this.#again ??= this.#ticking.then(() => {
        this.#again = null;
        return this.tick();
      });
    }
    this.#ticking = this.#tick()
      .catch((error) => console.error("helm: the wait watch failed", error))
      .finally(() => this.#ticking = null);
    return this.#ticking;
  }

  async #tick(): Promise<void> {
    const now = this.#port.now();
    const due = (wait: WaitEvent) =>
      wait.conditions.findIndex((each) =>
        each.kind === "time" && Date.parse(each.at) <= now
      );
    // Usage-limit pauses that fell due resume a few at a time.
    this.#port.limitTick?.();
    const held = this.#gateLimits(due);
    for (const id of this.#gateNetwork(due)) held.add(id);
    for (const [sessionId, { wait }] of [...this.#open]) {
      const index = due(wait);
      if (index >= 0 && held.has(sessionId)) {
        if (
          wait.network && Date.parse(wait.deadline) <= now &&
          !this.#port.quiet?.()
        ) this.end(sessionId, "deadline");
        continue;
      }
      if (index >= 0) {
        const { at } = wait.conditions[index] as { at: string };
        this.#fire(sessionId, index, `it is ${shortTime(at)}`);
        continue;
      }
      if (this.#checkSessions(sessionId)) continue;
      if (await this.#checkHelm(sessionId, wait)) continue;
      if (await this.#checkBrowser(sessionId, wait)) continue;
      if (Date.parse(wait.deadline) <= now && !this.#port.quiet?.()) {
        this.end(sessionId, "deadline");
      }
    }
    if (now - this.#watchedAt >= WATCH_MS && !this.#port.quiet?.()) {
      this.#watchedAt = now;
      this.#refsWatchedAt = now;
      try {
        await this.#watch();
      } finally {
        this.#ghCache = null;
      }
    } else if (
      now - this.#refsWatchedAt >= REF_WATCH_MS && !this.#port.quiet?.()
    ) {
      // Readers run more often than the rest of the watch.
      this.#refsWatchedAt = now;
      try {
        await this.#watch((condition) => condition.kind === "ref-changed");
      } finally {
        this.#ghCache = null;
      }
    }
    if (!this.#port.quiet?.()) this.#follow(now);
    for (const [sessionId, open] of [...this.#open]) {
      for (const [index, each] of open.wait.conditions.entries()) {
        if (each.kind !== "text") continue;
        if (this.#judgeDue(sessionId, open, index) <= now) {
          this.#judge(sessionId, open, index);
        }
      }
    }
    for (const sessionId of this.#ended.keys()) this.#giveOwed(sessionId);
  }

  /**
   * Asks the limit gate which due usage-limit pauses may resume now, and
   * keeps where the rest stand for their rows. Returns those held.
   */
  #gateLimits(due: (wait: WaitEvent) => number): Set<string> {
    const pending = [...this.#open].flatMap(([sessionId, { wait }]) =>
      wait.limit && due(wait) >= 0 ? [{ sessionId, wait }] : []
    );
    const gate = this.#port.limitGate && pending.length > 0
      ? this.#port.limitGate(pending)
      : { admit: pending.map(({ sessionId }) => sessionId), queued: new Map() };
    const before = this.#queued;
    this.#queued = gate.queued;
    for (const id of new Set([...before.keys(), ...gate.queued.keys()])) {
      const was = before.get(id);
      const is = gate.queued.get(id);
      if (was?.position !== is?.position || was?.held !== is?.held) {
        this.#port.changed(id);
      }
    }
    const admitted = new Set(gate.admit);
    return new Set(
      pending.flatMap(({ sessionId }) =>
        admitted.has(sessionId) ? [] : [sessionId]
      ),
    );
  }

  /**
   * The due network pauses held because the machine has no network; their
   * rows say so. Returns those held.
   */
  #gateNetwork(due: (wait: WaitEvent) => number): Set<string> {
    const pending = [...this.#open].flatMap(([sessionId, { wait }]) =>
      wait.network && due(wait) >= 0 ? [sessionId] : []
    );
    const offline = pending.length > 0 && this.#port.online?.() === false;
    const held = new Set(offline ? pending : []);
    const before = this.#offline;
    // Set before the rows are told, so they read the new hold.
    this.#offline = held;
    for (const id of new Set([...before, ...held])) {
      if (before.has(id) !== held.has(id)) this.#port.changed(id);
    }
    return new Set(held);
  }

  /** Every open usage-limit pause. */
  openLimits(): { sessionId: string; wait: WaitEvent }[] {
    return [...this.#open].flatMap(([sessionId, { wait }]) =>
      wait.limit ? [{ sessionId, wait }] : []
    );
  }

  /** The usage-limit pauses held in a queue now, with their places. */
  limitQueue(): Map<string, { position: number; held: string | null }> {
    return new Map(this.#queued);
  }

  /** The user did something in helm: waits on it look at once. */
  helmMoved(): void {
    for (const { wait } of this.#open.values()) {
      if (wait.conditions.some((each) => each.kind === "helm")) {
        void this.tick();
        return;
      }
    }
  }

  /** A wait's actions in helm, looked at; fires the first done. */
  async #checkHelm(sessionId: string, wait: WaitEvent): Promise<boolean> {
    const session = this.#port.store.session(sessionId);
    if (!session) return false;
    for (const [index, each] of wait.conditions.entries()) {
      if (each.kind !== "helm") continue;
      const look = await this.#lookAt(session, each);
      if (look?.verdict !== "met") continue;
      if (this.#open.get(sessionId)?.wait.id !== wait.id) return true;
      this.#fire(sessionId, index, look.reason);
      return true;
    }
    return false;
  }

  /** The title of what a `helm` condition names: a dream, or a panel. */
  #dreamTitle = (id: string) =>
    this.#port.helm?.dream(id)?.title ??
      this.#port.helm?.panel?.(id)?.title ?? id;

  /**
   * Whether a session's wait asks the user to answer this panel: its open
   * wait, or the one that reached its deadline, which they may still answer.
   */
  asksPanel(sessionId: string, panelId: string): boolean {
    const ended = this.#ended.get(sessionId);
    const wait = this.#open.get(sessionId)?.wait ??
      (ended?.end.why === "deadline" ? ended.wait : undefined);
    return wait?.conditions.some((each) =>
      each.kind === "helm" && each.action === "panel-sent" &&
      each.subject === panelId
    ) ?? false;
  }

  /**
   * One look at every pull request, landing and command open waits name,
   * each once however many wait on it; what is met fires.
   */
  async #watch(only?: (condition: Watched) => boolean): Promise<void> {
    const groups = new Map<
      string,
      { condition: Watched; waiters: [sessionId: string, index: number][] }
    >();
    // One read of a repository's releases serves every wait on it.
    this.#ghCache = new Map();
    for (const [sessionId, { wait }] of this.#open) {
      for (const [index, condition] of wait.conditions.entries()) {
        if (!isWatched(condition) || (only && !only(condition))) continue;
        if (this.#follower(condition)) continue;
        const key = watchKey(condition);
        const group = groups.get(key) ?? { condition, waiters: [] };
        group.waiters.push([sessionId, index]);
        groups.set(key, group);
      }
    }
    for (const { condition, waiters } of groups.values()) {
      const session = this.#port.store.session(waiters[0][0]);
      if (!session) continue;
      const look = await this.#lookAt(session, condition);
      if (!look) continue;
      for (const [sessionId, index] of waiters) {
        const open = this.#open.get(sessionId);
        if (!open) continue;
        const key = `${open.wait.id}:${index}`;
        this.#looks.set(key, look);
        if (look.verdict === "met") {
          this.#fire(sessionId, index, look.reason);
          continue;
        }
        // An error is kept in the log once, not at every look.
        if (look.verdict === "error" && this.#logged.get(key) !== look.reason) {
          this.#logged.set(key, look.reason);
          this.#record(sessionId, open.wait, index, look);
        }
        this.#port.changed(sessionId);
      }
    }
  }

  /** Keeps a look in the waiting session's log. */
  #record(sessionId: string, wait: WaitEvent, index: number, look: Look) {
    const check: WaitCheckEvent = {
      id: wait.id,
      condition: index,
      verdict: look.verdict,
      reason: look.reason,
      at: look.at,
    };
    this.#port.append(
      sessionId,
      helmEvent(WAIT_CHECK_KIND, `Checked: ${look.reason}`, check),
    );
  }

  /**
   * One look at a condition that is looked at, not seen: ci-green, pr,
   * landed, command. Null for the others, and when gh cannot be used.
   */
  async #lookAt(
    session: StoredSession,
    condition: WaitCondition,
  ): Promise<Look | null> {
    const at = new Date(this.#port.now()).toISOString();
    const look = (verdict: Look["verdict"], reason: string): Look => ({
      verdict,
      reason: oneLine(reason).slice(0, 300),
      at,
    });
    switch (condition.kind) {
      case "browser": {
        const browser = this.#port.browser;
        // Nothing is to come on a tab the session no longer holds.
        if (!browser?.holds(session.id)) {
          return look(
            "met",
            "you no longer hold helm's browser, so its page is not looked at",
          );
        }
        const seen = await browser.look(session.id, condition.selector)
          .catch(() => null);
        if (!seen) return null;
        if (condition.url && !urlMatches(condition.url, seen.url)) return null;
        if (seen.found !== condition.present) return null;
        const site = siteOfUrl(seen.url);
        return look(
          "met",
          `the page${site ? ` on ${site}` : ""} ${
            condition.present ? "has" : "has no"
          } \`${condition.selector}\``,
        );
      }
      case "ci-green": {
        // Main's newest commit, not the last finished run: right after a
        // merge, that is the commit before's.
        const ci = await this.#port.ci?.of(session, condition.repo)
          .catch(() => null);
        if (!ci?.state) return null;
        return look(
          ci.state === "green" ? "met" : "not-yet",
          `CI on the newest commit of ${condition.repo}'s main is ${ci.state}`,
        );
      }
      case "pr": {
        const result = await this.#port.run("gh", [
          "pr",
          "view",
          String(condition.number),
          "-R",
          condition.repo,
          "--json",
          condition.state === "checks-done"
            ? "state,title,statusCheckRollup"
            : "state,title",
        ], session.repoRoot);
        if (this.#unusable(result)) return null;
        if (!result.ok) {
          return look("error", `gh pr view failed: ${firstLine(result)}`);
        }
        let state = "";
        let title = "";
        let rollup: unknown = [];
        try {
          const parsed = JSON.parse(result.stdout);
          state = String(parsed.state ?? "");
          title = String(parsed.title ?? "");
          rollup = parsed.statusCheckRollup ?? [];
        } catch {
          return look("error", "gh pr view gave no JSON");
        }
        if (condition.state === "checks-done" && state === "OPEN") {
          const checks = checksOf(rollup);
          const said = `${condition.repo}#${condition.number} "${title}": ` +
            checks.line;
          return look(checks.done ? "met" : "not-yet", said);
        }
        const met = condition.state === "merged"
          ? state === "MERGED"
          : condition.state === "checks-done"
          ? state === "MERGED" || state === "CLOSED"
          : condition.state === "closed"
          ? state === "CLOSED"
          : state === "MERGED" || state === "CLOSED";
        const said = `${condition.repo}#${condition.number} "${title}" is ` +
          state.toLowerCase();
        return look(met ? "met" : "not-yet", said);
      }
      case "landed": {
        const root = session.repoRoot;
        const fetched = await this.#port.run(
          "git",
          ["fetch", "--quiet", "origin", condition.branch],
          root,
        );
        if (!fetched.ok) {
          return look("error", `git fetch failed: ${firstLine(fetched)}`);
        }
        const ancestor = await this.#port.run("git", [
          "merge-base",
          "--is-ancestor",
          condition.ref,
          `origin/${condition.branch}`,
        ], root);
        if (ancestor.ok) {
          return look(
            "met",
            `${condition.ref} is on origin/${condition.branch}`,
          );
        }
        return ancestor.stderr.trim()
          ? look("error", `git merge-base: ${firstLine(ancestor)}`)
          : look(
            "not-yet",
            `${condition.ref} is not on origin/` +
              condition.branch,
          );
      }
      case "command": {
        const cwd = existsSync(condition.cwd)
          ? condition.cwd
          : session.repoRoot;
        const outcome = await this.#port.check(
          ["/bin/sh", "-c", condition.cmd],
          {
            cwd,
            env: this.#port.env(),
            timeoutMs: COMMAND_TIMEOUT_MS,
          },
        );
        const said = outcome.stdout.trim().split("\n")[0] ?? "";
        if (outcome.code === 0) {
          return look(
            "met",
            `\`${condition.cmd}\` exited 0${said ? `: ${said}` : ""}`,
          );
        }
        if (outcome.timedOut) {
          return look("error", `\`${condition.cmd}\` timed out`);
        }
        if (outcome.error) return look("error", outcome.error);
        return look(
          "not-yet",
          `\`${condition.cmd}\` exited ${outcome.code ?? "on a signal"}${
            said ? `: ${said}` : ""
          }`,
        );
      }
      case "release":
        return await this.#lookAtRelease(session, condition, look);
      case "branch-landed":
        return await this.#lookAtBranch(session, condition, look);
      case "ref-changed": {
        const reader = this.#readers().find((each) =>
          each.name === condition.reader
        );
        if (!reader || !this.#port.judge) {
          return look(
            "error",
            `check failing: the ${condition.reader} reader is no longer ` +
              "configured",
          );
        }
        const got = await this.#port.judge.read(
          reader,
          condition.ref,
          condition.cwd,
        );
        if ("problem" in got) {
          return look("error", `check failing: ${got.problem}`);
        }
        if (await digestOf(got.text) === condition.digest) {
          return look("not-yet", `${condition.ref} is unchanged`);
        }
        // The wake carries the newest lines, not one clipped line.
        return {
          verdict: "met",
          reason: `${condition.ref} changed. The end of what ` +
            `${reader.name} prints now:\n${lastLines(got.text, REF_TAIL)}`,
          at,
        };
      }
      case "deployed": {
        const target = this.#deployTargets()[condition.target];
        if (!target) {
          return look(
            "error",
            `check failing: ${condition.target} is no longer configured`,
          );
        }
        const outcome = await this.#port.check(
          target.check.map((word) =>
            word.replaceAll("{commit}", condition.commit)
          ),
          {
            cwd: target.cwd && existsSync(target.cwd)
              ? target.cwd
              : Deno.env.get("HOME") ?? "/",
            env: this.#port.env(),
            timeoutMs: target.timeoutSeconds * 1000,
          },
        );
        const short = condition.commit.slice(0, 7);
        if (outcome.code === 0) {
          return look(
            "met",
            `${condition.target} runs a version with ${short}`,
          );
        }
        if (
          outcome.code !== null &&
          target.notYetExitCodes.includes(outcome.code)
        ) {
          return look(
            "not-yet",
            `${condition.target} does not run ${short} yet`,
          );
        }
        const why = outcome.timedOut
          ? `timed out after ${target.timeoutSeconds}s`
          : outcome.error ??
            (tail(outcome.stderr ?? "") || tail(outcome.stdout) ||
              `exited ${outcome.code ?? "on a signal"}`);
        return look("error", `check failing: ${why}`);
      }
      case "helm": {
        if (!this.#port.helm) return null;
        const shown = await helmHolds(this.#port.helm, session, condition);
        return shown ? look("met", shown) : null;
      }
      default:
        return null;
    }
  }

  /** The configured deployments `deployed` may name. */
  #deployTargets(): Record<string, DeployTarget> {
    return this.#port.judge?.config.deployTargets ?? {};
  }

  #releaseTargets(): Record<string, ReleaseTarget> {
    return this.#port.judge?.config.releaseTargets ?? {};
  }

  /** The configured releases' names, for the agent's tool. */
  releaseTargetNames(): string[] {
    return Object.keys(this.#releaseTargets());
  }

  /** gh, run once per watch look for the same arguments. */
  #gh(args: string[], cwd: string): Promise<RunResult> {
    const key = args.join("\0");
    const cached = this.#ghCache?.get(key);
    if (cached) return cached;
    const ran = this.#port.run("gh", args, cwd);
    this.#ghCache?.set(key, ran);
    return ran;
  }

  /** A release condition from the agent's fields, or a target's. */
  async #releaseCondition(
    caller: StoredSession,
    fields: Record<string, unknown>,
    where: string,
    now: number,
  ): Promise<WaitCondition> {
    const text = (value: unknown) =>
      typeof value === "string" && value.trim() ? value.trim() : null;
    const named = text(fields.target);
    let base: ReleaseTarget | null = null;
    if (named) {
      const targets = this.#releaseTargets();
      if (!Object.hasOwn(targets, named)) {
        const names = Object.keys(targets);
        throw new WaitError(
          names.length > 0
            ? `${where}: target must be one of the configured releases: ` +
              `${names.join(", ")}.`
            : `${where}: this helm has no release targets configured ` +
              "(selfPark.releaseTargets in helm.config.json); name the " +
              "repo, tag and asset instead.",
        );
      }
      base = targets[named];
      for (const key of ["repo", "tag", "asset"]) {
        if (fields[key] !== undefined) {
          throw new WaitError(
            `${where}: target ${named} sets the ${key}; give only after ` +
              "(and prerelease) with a target.",
          );
        }
      }
    }
    const repo = base
      ? base.repo
      : await this.#repo(caller, fields.repo, where);
    const tag = base ? base.tag ?? null : text(fields.tag);
    const asset = base ? base.asset ?? null : text(fields.asset);
    const after = text(fields.after);
    for (
      const [name, value] of [["tag", tag], ["asset", asset], [
        "after",
        after,
      ]] as const
    ) {
      if (value && (value.length > 200 || value.startsWith("-"))) {
        throw new WaitError(`${where}: ${name} is not a tag or a name.`);
      }
    }
    const prerelease = typeof fields.prerelease === "boolean"
      ? fields.prerelease
      : base?.prerelease ?? false;
    let since: string | null = new Date(now).toISOString();
    if (after) {
      since = null;
      const viewed = await this.#port.run("gh", [
        "release",
        "view",
        after,
        "-R",
        repo,
        "--json",
        "publishedAt",
      ], caller.repoRoot);
      if (viewed.ok) {
        try {
          const at = Date.parse(JSON.parse(viewed.stdout).publishedAt);
          if (!Number.isNaN(at)) since = new Date(at).toISOString();
        } catch { /* no date: versions are compared */ }
      }
    }
    return {
      kind: "release",
      repo,
      tag,
      asset,
      after,
      since,
      prerelease,
      target: named,
    };
  }

  /** One look at a repository's releases, for a release condition. */
  async #lookAtRelease(
    session: StoredSession,
    condition: Extract<WaitCondition, { kind: "release" }>,
    look: (verdict: Look["verdict"], reason: string) => Look,
  ): Promise<Look | null> {
    const listed = await this.#gh([
      "release",
      "list",
      "-R",
      condition.repo,
      "--limit",
      String(RELEASE_LIMIT),
      "--json",
      "tagName,name,isDraft,isPrerelease,publishedAt",
    ], session.repoRoot);
    if (this.#unusable(listed)) return null;
    if (!listed.ok) {
      return look("error", `gh release list failed: ${firstLine(listed)}`);
    }
    let releases: GhRelease[];
    try {
      releases = JSON.parse(listed.stdout);
      if (!Array.isArray(releases)) throw new Error("not a list");
    } catch {
      return look("error", "gh release list gave no JSON");
    }
    const found = newReleases(condition, releases);
    const said = (release: GhRelease, url: string, asset?: string) =>
      `${condition.repo} published ${release.tagName}${
        release.name && release.name !== release.tagName
          ? ` "${release.name}"`
          : ""
      }${release.isPrerelease ? " (a prerelease)" : ""}${
        asset ? `, with ${asset} uploaded` : ""
      }: ${url}`;
    const pageOf = (release: GhRelease) =>
      `https://github.com/${condition.repo}/releases/tag/` +
      encodeURIComponent(release.tagName);
    if (!condition.asset) {
      return found[0]
        ? look("met", said(found[0], pageOf(found[0])))
        : look("not-yet", `no ${releaseWhat(condition)} yet`);
    }
    const pattern = globPattern(condition.asset);
    for (const release of found.slice(0, ASSET_LOOKS)) {
      const viewed = await this.#gh([
        "release",
        "view",
        release.tagName,
        "-R",
        condition.repo,
        "--json",
        "assets,url",
      ], session.repoRoot);
      if (this.#unusable(viewed)) return null;
      if (!viewed.ok) {
        return look("error", `gh release view failed: ${firstLine(viewed)}`);
      }
      let assets: { name?: string; state?: string }[] = [];
      let url = pageOf(release);
      try {
        const parsed = JSON.parse(viewed.stdout);
        if (Array.isArray(parsed.assets)) assets = parsed.assets;
        if (typeof parsed.url === "string" && parsed.url) url = parsed.url;
      } catch {
        return look("error", "gh release view gave no JSON");
      }
      const shipped = assets.find((each) =>
        typeof each?.name === "string" && pattern.test(each.name) &&
        each.state === "uploaded"
      );
      if (shipped) return look("met", said(release, url, shipped.name));
    }
    return look(
      "not-yet",
      found.length > 0
        ? `${found[0].tagName} is out, but no ${condition.asset} is ` +
          "uploaded to it yet"
        : `no ${releaseWhat(condition)} yet`,
    );
  }

  /**
   * Starts the follow of every open ref-changed wait whose reader follows,
   * unless it runs already or failed lately. Its exit with output fires
   * the wait; a run that waited its time out, or exited with nothing, is
   * run again on the next tick; a failing one is said on the card and run
   * again after `REF_WATCH_MS`.
   */
  #follow(now: number): void {
    if (this.#stopped) return;
    for (const [sessionId, { wait }] of this.#open) {
      for (const [index, condition] of wait.conditions.entries()) {
        const reader = this.#follower(condition);
        if (!reader || condition.kind !== "ref-changed") continue;
        const key = `${wait.id}:${index}`;
        if (this.#following.has(key)) continue;
        if ((this.#followRetry.get(key) ?? 0) > now) continue;
        const controller = new AbortController();
        this.#following.set(key, controller);
        const state = this.#statePath(wait.id, index);
        // One left by a helm that crashed would read the same state file,
        // and could take a change as seen that this one is then not told.
        const reaped = this.#reaped.has(key)
          ? Promise.resolve()
          : this.#kill(state).then(() => void this.#reaped.add(key));
        const command = reader.follow!.map((word, at) =>
          at === 0 && word === "deno"
            ? Deno.execPath()
            : word.replaceAll("{ref}", condition.ref)
              .replaceAll("{state}", state)
        );
        const cwd = reader.cwd ? homeOf(reader.cwd) : condition.cwd;
        reaped.then(() =>
          controller.signal.aborted
            ? { code: null, stdout: "", timedOut: false }
            : this.#port.check(command, {
              cwd: existsSync(cwd) ? cwd : Deno.env.get("HOME") ?? "/",
              env: this.#port.env(),
              timeoutMs: FOLLOW_RUN_MS,
              signal: controller.signal,
            })
        ).then((outcome) => {
          if (this.#following.get(key) === controller) {
            this.#following.delete(key);
          }
          if (controller.signal.aborted) return;
          if (this.#open.get(sessionId)?.wait.id !== wait.id) return;
          const at = new Date(this.#port.now()).toISOString();
          if (outcome.code === 0 && outcome.stdout.trim()) {
            this.#fire(
              sessionId,
              index,
              `${condition.ref} changed. What ${reader.name} says ` +
                `changed:\n${lastLines(outcome.stdout, REF_TAIL)}`,
            );
            return;
          }
          if (outcome.timedOut || outcome.code === 0) {
            this.#looks.delete(key);
            // Exited saying nothing: not again at once, lest it spin.
            if (!outcome.timedOut) {
              this.#followRetry.set(key, this.#port.now() + 60_000);
            }
            return;
          }
          const why = outcome.error ??
            (tail(outcome.stderr ?? "") || tail(outcome.stdout) ||
              `exited ${outcome.code ?? "on a signal"}`);
          const look: Look = {
            verdict: "error",
            reason: oneLine(
              `check failing: ${reader.name}: following ${condition.ref} ` +
                `failed: ${why}`,
            ).slice(0, 300),
            at,
          };
          this.#looks.set(key, look);
          this.#followRetry.set(key, this.#port.now() + REF_WATCH_MS);
          if (this.#logged.get(key) !== look.reason) {
            this.#logged.set(key, look.reason);
            this.#record(sessionId, wait, index, look);
          }
          this.#port.changed(sessionId);
        }).catch((error) =>
          console.error("helm: following a ref failed", error)
        );
      }
    }
  }

  /** Stops an ended wait's follows, and drops what they had seen. */
  #unfollow(wait: WaitEvent): void {
    for (const [index, condition] of wait.conditions.entries()) {
      if (condition.kind !== "ref-changed") continue;
      const key = `${wait.id}:${index}`;
      this.#stopFollow(key);
      this.#followRetry.delete(key);
      const state = this.#statePath(wait.id, index);
      for (const path of [state, `${state}.lock`]) {
        try {
          Deno.removeSync(path);
        } catch { /* never made */ }
      }
    }
  }

  /**
   * Stops a follow: its process, and any process under it (a `deno task`
   * or a shell's worker), found by its state file in their arguments.
   */
  #stopFollow(key: string): void {
    const controller = this.#following.get(key);
    if (!controller) return;
    controller.abort();
    this.#following.delete(key);
    const [waitId, index] = [
      key.slice(0, key.lastIndexOf(":")),
      key.slice(key.lastIndexOf(":") + 1),
    ];
    void this.#kill(this.#statePath(waitId, Number(index)));
  }

  /** Stops every process whose arguments name a follow's state file. */
  async #kill(state: string): Promise<void> {
    await this.#port.check(
      ["pkill", "-f", "--", state.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")],
      { cwd: "/", env: this.#port.env(), timeoutMs: 10_000 },
    ).catch(() => {});
  }

  /** The file a wait's follow keeps what it has seen in. */
  #statePath(waitId: string, index: number): string {
    let dir = this.#port.followDir;
    if (!dir) {
      this.#followTemp ??= Deno.makeTempDirSync({ prefix: "helm-follow-" });
      dir = this.#followTemp;
    } else {
      Deno.mkdirSync(dir, { recursive: true });
    }
    return `${dir}/${waitId.replace(/[^\w.-]/g, "_")}-${index}.seen`;
  }

  /** Follows running now: for tests. */
  followingCount(): number {
    return this.#following.size;
  }

  /** The configured ref readers, for the agent's tool. */
  refReaderList(): { name: string; pattern: string }[] {
    return this.#readers().map(({ name, pattern }) => ({ name, pattern }));
  }

  /**
   * A ref-changed condition: the ref must be one a configured reader
   * reads, and it is read now, for the baseline the watch compares with.
   */
  async #refCondition(
    caller: StoredSession,
    fields: Record<string, unknown>,
    where: string,
  ): Promise<WaitCondition> {
    const readers = this.#readers();
    const judge = this.#port.judge;
    if (readers.length === 0 || !judge) {
      throw new WaitError(
        `${where}: this helm has no ref readers configured ` +
          "(selfPark.refReaders in helm.config.json), so nothing would " +
          "see the ref change. Ask the user to add one, or use a kind it " +
          "checks.",
      );
    }
    const ref = String(fields.ref ?? "").trim();
    const found = ref.length <= 300
      ? readerRefs(readers, [ref]).find((each) => each.ref === ref)
      : undefined;
    if (!found) {
      throw new WaitError(
        `${where}: ref must be one a configured reader reads, whole: ${
          readers.map((each) => `${each.name} (/${each.pattern}/)`)
            .join(", ")
        }.`,
      );
    }
    const got = await judge.read(found.reader, ref, caller.cwd);
    if ("problem" in got) {
      throw new WaitError(
        `${where}: helm could not read ${ref} to start from (${got.problem}), ` +
          "so it is not parked.",
      );
    }
    return {
      kind: "ref-changed",
      ref,
      reader: found.reader.name,
      digest: await digestOf(got.text),
      cwd: caller.cwd,
    };
  }

  /** The configured deployments' names, for the agent's tool. */
  deployTargetNames(): string[] {
    return Object.keys(this.#deployTargets());
  }

  /** Judges a free-text condition, unless held, over budget or under way. */
  #judge(sessionId: string, open: Open, index: number): void {
    const judge = this.#port.judge;
    const key = `${open.wait.id}:${index}`;
    if (!judge || this.#judging.has(key) || judge.held(sessionId)) return;
    const now = this.#port.now();
    this.#judgeCalls = this.#judgeCalls.filter((at) => at > now - 86_400_000);
    if (this.#judgeCalls.length >= judge.config.judgeCallsPerDay) return;
    this.#judgeCalls.push(now);
    const run = this.#runJudge(sessionId, open, index)
      .catch((error) => console.error("helm: judging a wait failed", error))
      .finally(() => this.#judging.delete(key));
    this.#judging.set(key, run);
  }

  /** Every judge call under way, done: for tests. */
  async settled(): Promise<void> {
    while (this.#judging.size > 0) {
      await Promise.all([...this.#judging.values()]);
    }
  }

  async #runJudge(sessionId: string, open: Open, index: number) {
    const judge = this.#port.judge!;
    const session = this.#port.store.session(sessionId);
    if (!session) return;
    const condition = open.wait.conditions[index] as Extract<
      WaitCondition,
      { kind: "text" }
    >;
    const evidence = await this.#evidence(session, open, index, condition);
    let answer: JudgeAnswer;
    try {
      answer = parseJudge(
        await judge.call(
          judgePrompt(condition.criteria, evidence),
          JUDGE_SYSTEM,
          `Wait judge: ${session.title}`.slice(0, 120),
        ),
      );
    } catch (error) {
      answer = {
        verdict: "error",
        reason: `the judge failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
    // Ended meanwhile: the answer is for nobody.
    if (this.#open.get(sessionId)?.wait.id !== open.wait.id) return;
    // "met" stands only on words helm showed it, word for word.
    if (
      answer.verdict === "met" &&
      !(answer.quote && squash(evidence).includes(squash(answer.quote)))
    ) {
      answer = {
        verdict: "not-yet",
        reason: `its quote is not in what helm showed it (${answer.reason})`,
      };
    }
    const at = new Date(this.#port.now()).toISOString();
    const check: WaitCheckEvent = {
      id: open.wait.id,
      condition: index,
      verdict: answer.verdict,
      ...(answer.quote ? { quote: answer.quote.slice(0, 500) } : {}),
      reason: oneLine(answer.reason).slice(0, 300),
      at,
    };
    this.#port.append(
      sessionId,
      helmEvent(
        WAIT_CHECK_KIND,
        `Checked: ${check.verdict} — ${check.reason}`,
        check,
      ),
    );
    if (answer.verdict === "met") {
      this.#fire(
        sessionId,
        index,
        `${check.reason} — “${oneLine(answer.quote!).slice(0, 300)}”`,
      );
      return;
    }
    if (answer.verdict === "needs-user") {
      this.#port.append(
        sessionId,
        helmEvent(
          WAITING_ON_USER_KIND,
          `Waiting on you: ${check.reason}`,
          {
            action: `the judge of its wait asks you: ${check.reason}`,
            stacks: true,
          } satisfies WaitingOnUserEvent,
        ),
      );
    }
    this.#port.changed(sessionId);
  }

  /** What the judge is shown, at most `MAX_EVIDENCE` characters. */
  async #evidence(
    session: StoredSession,
    open: Open,
    index: number,
    condition: Extract<WaitCondition, { kind: "text" }>,
  ): Promise<string> {
    const { store } = this.#port;
    const parts: string[] = [];
    const add = (title: string, body: string, cap: number) => {
      if (body.trim()) parts.push(`== ${title} ==\n${clip(body.trim(), cap)}`);
    };
    const now = new Date(this.#port.now()).toISOString();
    add(
      "When it parked",
      `Parked at ${open.wait.parkedAt}. Now ${now}.`,
      200,
    );
    // Its words as it parked: the first it said after the call, else before.
    const said = store.eventsOfKinds(session.id, ["assistant"], open.seq)
      .find((event) => event.parentToolUseId === null && event.text) ??
      store.newestOfKinds(session.id, ["assistant"], open.seq, 10)
        .find((event) => event.parentToolUseId === null && event.text);
    add("Its words when it parked", said?.text ?? "", 1000);
    const before = this.#judged(session.id, open, index).at(-1);
    if (before) {
      add(
        "The previous verdict",
        `${before.verdict} at ${before.at}: ${before.reason}`,
        400,
      );
    }
    const own = await this.#name(session.repoRoot);
    const { github, read, other } = refsIn(
      [...condition.refs, condition.criteria],
      own,
      this.#readers(),
    );
    for (const { repo, number } of github.slice(0, 5)) {
      add(`${repo}#${number}`, await this.#issue(session, repo, number), 1500);
    }
    for (const { reader, ref } of read.slice(0, 3)) {
      const got = await this.#port.judge!.read(reader, ref, session.cwd);
      if ("problem" in got) {
        this.#readerProblem = got.problem;
        add(ref, `helm could not read it: ${got.problem}`, 300);
      } else {
        this.#readerProblem = null;
        add(ref, keepEnds(got.text, 1800), 1800);
      }
    }
    if (other.length > 0) {
      add(
        "Links helm cannot read",
        other.slice(0, 5).join("\n"),
        500,
      );
    }
    const messages = store.eventsOfKinds(
      session.id,
      ["helm.bus.received"],
      open.seq,
    ).flatMap((event) => event.text ? [event.text] : []).slice(-10);
    add("Messages it received since", messages.join("\n---\n"), 1500);
    add(
      "Commits on main since it parked",
      await this.#commits(session, open.wait.parkedAt),
      1200,
    );
    return clip(parts.join("\n\n"), MAX_EVIDENCE);
  }

  /** A pull request or issue, as gh shows it: title, state, body, comments. */
  async #issue(
    session: StoredSession,
    repo: string,
    number: number,
  ): Promise<string> {
    const fields = ["--json", "title,state,body,comments"];
    let result = await this.#port.run(
      "gh",
      ["pr", "view", String(number), "-R", repo, ...fields],
      session.repoRoot,
    );
    if (this.#unusable(result)) {
      return `helm could not read it: ${this.#problem}`;
    }
    if (!result.ok) {
      result = await this.#port.run(
        "gh",
        ["issue", "view", String(number), "-R", repo, ...fields],
        session.repoRoot,
      );
    }
    if (!result.ok) return `helm could not read it: ${firstLine(result)}`;
    try {
      const view = JSON.parse(result.stdout);
      const comments = Array.isArray(view.comments) ? view.comments : [];
      return [
        `${view.title ?? ""} [${view.state ?? ""}]`,
        clip(String(view.body ?? ""), 600),
        ...comments.slice(-5).map((comment: Record<string, unknown>) =>
          `- ${
            (comment.author as { login?: string } | undefined)?.login ?? "?"
          }: ${clip(String(comment.body ?? ""), 300)}`
        ),
      ].join("\n");
    } catch {
      return "helm could not read it: gh gave no JSON";
    }
  }

  /** The one-line log of main's commits since a time. */
  async #commits(session: StoredSession, since: string): Promise<string> {
    const root = session.repoRoot;
    const head = await this.#port.run(
      "git",
      ["rev-parse", "--abbrev-ref", "origin/HEAD"],
      root,
    );
    if (!head.ok) return "";
    const branch = head.stdout.trim().replace(/^origin\//, "") || "main";
    await this.#port.run("git", ["fetch", "--quiet", "origin", branch], root);
    const log = await this.#port.run("git", [
      "log",
      "--format=%h %s (%an)",
      `--since=${since}`,
      "-n",
      "30",
      `origin/${branch}`,
    ], root);
    return log.ok ? log.stdout : "";
  }

  /** gh is missing or logged out: said once, and tried again next time. */
  #unusable(result: RunResult): boolean {
    if (result.ok) {
      this.#problem = null;
      return false;
    }
    const why = /No such file|ENOENT|command not found|Failed to spawn/i
        .test(result.stderr)
      ? "the gh CLI is not installed"
      : /auth login|not logged/i.test(result.stderr)
      ? "gh is not logged in"
      : null;
    if (!why) return false;
    this.#problem = why;
    return true;
  }

  /** The repositories open `ci-green` waits name, for the red CI watch. */
  ciWaited(): { repo: string; root: string }[] {
    return [...this.#open.values()].flatMap(({ wait }) =>
      wait.conditions.flatMap((each) =>
        each.kind === "ci-green" ? [{ repo: each.repo, root: each.root }] : []
      )
    );
  }

  /** The red CI watch saw `repo`'s main green: its waits fire. */
  ciGreen(repo: string): void {
    for (const [sessionId, { wait }] of [...this.#open]) {
      const index = wait.conditions.findIndex((each) =>
        each.kind === "ci-green" && each.repo === repo
      );
      if (index >= 0) {
        this.#fire(
          sessionId,
          index,
          `CI on the newest commit of ${repo}'s main is green`,
        );
      }
    }
  }

  /** Waits on a session that moved: archived, or a turn of its ended. */
  #sessionMoved(targetId: string): void {
    for (const [sessionId, { wait }] of [...this.#open]) {
      if (
        wait.conditions.some((each) =>
          each.kind === "session" && each.sessionId === targetId
        )
      ) this.#checkSessions(sessionId);
    }
  }

  /** Fires a wait's first `session` condition that is met; whether one was. */
  #checkSessions(sessionId: string): boolean {
    const open = this.#open.get(sessionId);
    if (!open) return false;
    const { store } = this.#port;
    for (const [index, condition] of open.wait.conditions.entries()) {
      if (condition.kind !== "session") continue;
      const target = store.session(condition.sessionId);
      const title = target?.title ?? condition.sessionId;
      if (!target || target.archived) {
        this.#fire(sessionId, index, `${title} is archived`);
        return true;
      }
      if (condition.on !== "turn-ends" || busy(target.status)) continue;
      const ended = store.eventsOfKinds(
        target.id,
        ["result", "helm.error"],
        condition.sinceSeq,
        Number.MAX_SAFE_INTEGER,
        1,
      );
      if (ended.length === 0) continue;
      const words = store.eventsOfKinds(
        target.id,
        ["assistant"],
        condition.sinceSeq,
      ).findLast((event) => event.parentToolUseId === null && event.text);
      const said = words?.text ? oneLine(words.text).slice(0, 300) : "";
      this.#fire(
        sessionId,
        index,
        `${title} ended a turn${said ? `, saying: “${said}”` : ""}`,
      );
      return true;
    }
    return false;
  }

  /** A condition was met: the wait ends, and the wake is owed. */
  #fire(sessionId: string, index: number, evidence: string): void {
    if (!this.end(sessionId, "fired", { condition: index, evidence })) return;
    this.#giveOwed(sessionId);
  }

  /** Why a fired wake has not been given yet; null if none is owed. */
  #owedOf(sessionId: string): string | null {
    if (!this.#owes(sessionId)) return null;
    const session = this.#port.store.session(sessionId);
    if (!session) return null;
    if (this.#port.throttled(sessionId)) {
      return "the family is throttled; it wakes when that is lifted";
    }
    if (busy(session.status)) return "it wakes when its turn ends";
    return null;
  }

  /** Whether a session's newest wait fired and no wake has followed. */
  #owes(sessionId: string): boolean {
    const ended = this.#ended.get(sessionId);
    if (!ended || ended.end.why !== "fired") return false;
    return !this.#port.store.eventsOfKinds(
      sessionId,
      ["helm.prompt"],
      ended.seq,
    ).some((event) =>
      (event.native as { origin?: { reason?: string } } | null)?.origin
        ?.reason === WAKE_REASON
    );
  }

  /** Gives a session the wake it is owed, when nothing holds it. */
  #giveOwed(sessionId: string): void {
    if (this.#waking.has(sessionId) || !this.#owes(sessionId)) return;
    const session = this.#port.store.session(sessionId);
    if (!session || session.archived) return;
    if (busy(session.status) || session.overage === "held") return;
    if (this.#port.throttled(sessionId)) return;
    const { end, wait } = this.#ended.get(sessionId)!;
    const condition = wait.conditions[end.condition ?? 0];
    const titleOf = (id: string) => this.#port.store.session(id)?.title ?? id;
    const what = condition
      ? conditionText(condition, titleOf, this.#dreamTitle)
      : "a condition";
    const text = wait.limit
      ? resumePrompt(wait.limit.provider, false)
      : wait.network
      ? networkResumePrompt(
        wait.network.provider,
        false,
        wait.network.dropped,
      )
      : wait.outdated
      ? outdatedResumePrompt(
        wait.outdated.provider,
        this.#port.helm?.cli?.(wait.outdated.provider)?.version ?? null,
        false,
      )
      : `Woken: ${what} — ${end.evidence ?? "met"}. You parked ` +
        `for: ${wait.summary}`;
    this.#waking.add(sessionId);
    this.#port.wake(sessionId, text)
      .catch((error) => {
        // Never silently: the user sees it, under Needs you.
        const why = error instanceof Error ? error.message : String(error);
        this.#port.append(
          sessionId,
          helmEvent(
            WAITING_ON_USER_KIND,
            `helm could not wake it: ${why}`,
            {
              action: `helm could not wake it (${
                oneLine(why).slice(0, 200)
              }): send it a message to carry on`,
              stacks: true,
            } satisfies WaitingOnUserEvent,
          ),
        );
        this.#port.changed(sessionId);
      })
      .finally(() => this.#waking.delete(sessionId));
  }
}

/** The configured readers' compiled patterns; a bad pattern is left out. */
function compiled(readers: RefReader[]): [RefReader, RegExp][] {
  return readers.flatMap((reader): [RefReader, RegExp][] => {
    try {
      return [[reader, new RegExp(reader.pattern, "g")]];
    } catch {
      return [];
    }
  });
}

/** Each match of a reader's pattern in the texts, once, in order. */
export function readerRefs(
  readers: RefReader[],
  texts: string[],
): { reader: RefReader; ref: string }[] {
  const found = new Map<string, { reader: RefReader; ref: string }>();
  for (const [reader, pattern] of compiled(readers)) {
    for (const text of texts) {
      for (const match of text.matchAll(pattern)) {
        if (match[0] && !found.has(match[0])) {
          found.set(match[0], { reader, ref: match[0] });
        }
      }
    }
  }
  return [...found.values()];
}

/** What the refs and criteria name: GitHub numbers, readers' refs, links. */
export function refsIn(
  texts: string[],
  own: string | null,
  readers: RefReader[] = [],
): {
  github: { repo: string; number: number }[];
  read: { reader: RefReader; ref: string }[];
  other: string[];
} {
  const github = new Map<string, { repo: string; number: number }>();
  const read = readerRefs(readers, texts);
  const other = new Set<string>();
  const addGithub = (repo: string, number: string) =>
    github.set(`${repo}#${number}`, { repo, number: Number(number) });
  for (const text of texts) {
    let rest = text;
    for (
      const match of text.matchAll(
        /https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)\S*/g,
      )
    ) {
      addGithub(match[1], match[2]);
      rest = rest.replace(match[0], " ");
    }
    for (const { ref } of read) rest = rest.replaceAll(ref, " ");
    for (const match of rest.matchAll(/https?:\/\/\S+/g)) other.add(match[0]);
    rest = rest.replace(/https?:\/\/\S+/g, " ");
    for (const match of rest.matchAll(/\b([\w.-]+\/[\w.-]+)#(\d+)\b/g)) {
      addGithub(match[1], match[2]);
      rest = rest.replace(match[0], " ");
    }
    if (own) {
      for (const match of rest.matchAll(/(?:^|[\s(])#(\d+)\b/g)) {
        addGithub(own, match[1]);
      }
    }
  }
  return {
    github: [...github.values()],
    read,
    other: [...other],
  };
}

interface JudgeAnswer {
  verdict: WaitCheckEvent["verdict"];
  quote?: string;
  reason: string;
}

export const JUDGE_SYSTEM =
  `You decide whether something an agent is waiting for has happened, from
evidence helm gathered. You have no tools: judge only from the evidence given.
Answer with one JSON object and nothing else:
{"verdict": "met" | "not-yet" | "cant-tell" | "needs-user", "quote": "...", "reason": "..."}
- "met": the evidence shows it has happened. "quote" must be words copied
  exactly from the evidence that show it.
- "not-yet": the evidence shows it has not happened yet.
- "cant-tell": the evidence does not say either way.
- "needs-user": it cannot happen without the user deciding or doing something.
"reason" is one short sentence for the user. When in doubt, it is not "met".`;

function judgePrompt(criteria: string, evidence: string): string {
  return `The agent is waiting until: ${criteria}\n\nEvidence:\n\n${evidence}`;
}

/** The judge's answer, read leniently; anything unreadable is cant-tell. */
export function parseJudge(text: string): JudgeAnswer {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  try {
    const parsed = JSON.parse(json ?? "");
    const verdict = ["met", "not-yet", "cant-tell", "needs-user"].includes(
        parsed.verdict,
      )
      ? parsed.verdict as JudgeAnswer["verdict"]
      : "cant-tell";
    return {
      verdict,
      ...(typeof parsed.quote === "string" && parsed.quote.trim()
        ? { quote: parsed.quote.trim() }
        : {}),
      reason: typeof parsed.reason === "string" && parsed.reason.trim()
        ? parsed.reason.trim()
        : "the judge gave no reason",
    };
  } catch {
    return { verdict: "cant-tell", reason: "the judge's answer was not JSON" };
  }
}

/** Whitespace made one space, for comparing a quote with the evidence. */
function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function clip(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/** The start and the end of a long text: a ticket's title and newest words. */
function keepEnds(text: string, length: number): string {
  if (text.length <= length) return text;
  const head = Math.floor(length / 3);
  return `${text.slice(0, head)}\n…\n${
    text.slice(text.length - (length - head - 3))
  }`;
}

/**
 * Whether every check on a pull request's head has finished, from `gh pr
 * view --json statusCheckRollup`: check runs by their status, commit
 * statuses by their state. None at all is not done: right after a push the
 * new head's checks may not have been registered yet.
 */
export function checksOf(rollup: unknown): { done: boolean; line: string } {
  const list = Array.isArray(rollup) ? rollup : [];
  let pending = 0;
  const failed: string[] = [];
  let passed = 0;
  for (const each of list) {
    if (!each || typeof each !== "object") continue;
    const check = each as Record<string, unknown>;
    const name = String(check.name ?? check.context ?? "a check");
    if (typeof check.status === "string") {
      if (check.status !== "COMPLETED") pending++;
      else if (
        ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(String(check.conclusion))
      ) passed++;
      else failed.push(name);
    } else {
      const state = String(check.state ?? "");
      if (state === "PENDING" || state === "EXPECTED" || state === "") {
        pending++;
      } else if (state === "SUCCESS") passed++;
      else failed.push(name);
    }
  }
  const total = pending + passed + failed.length;
  if (total === 0) return { done: false, line: "no checks on its head yet" };
  if (pending > 0) {
    return {
      done: false,
      line: `${pending} of ${total} checks still running`,
    };
  }
  return {
    done: true,
    line: failed.length > 0
      ? `checks finished, ${failed.length} failed: ${
        failed.slice(0, 5).join(", ")
      }${failed.length > 5 ? ", …" : ""}`
      : `checks finished, all ${passed} green`,
  };
}

/** Whether the shared watch looks at a condition. */
function isWatched(condition: WaitCondition): condition is Watched {
  return condition.kind === "pr" || condition.kind === "landed" ||
    condition.kind === "branch-landed" || condition.kind === "command" ||
    condition.kind === "deployed" ||
    condition.kind === "release" || condition.kind === "ref-changed";
}

/** What makes two conditions one look: kind, repository and target. */
function watchKey(condition: Watched): string {
  switch (condition.kind) {
    case "pr":
      return `pr|${condition.repo}|${condition.number}|${condition.state}`;
    case "landed":
      return `landed|${condition.repo}|${condition.ref}|${condition.branch}`;
    case "branch-landed":
      return `branch-landed|${condition.repo}|${condition.branch}|` +
        `${condition.base}|${condition.tip}|${condition.since}`;
    case "command":
      return `command|${condition.cwd}|${condition.cmd}`;
    case "deployed":
      return `deployed|${condition.target}|${condition.commit}`;
    case "ref-changed":
      return `ref-changed|${condition.reader}|${condition.ref}|` +
        `${condition.cwd}|${condition.digest}`;
    case "release":
      return `release|${condition.repo}|${condition.tag}|${condition.asset}|` +
        `${condition.after}|${condition.since}|${condition.prerelease}`;
  }
}

/** A merged pull request, as `gh pr list --json` gives it. */
interface GhMergedPr {
  number: number;
  title: string;
  mergedAt?: string | null;
  headRefOid?: string;
}

/** A branch name a `branch-landed` wait may give. */
const BRANCH_PATTERN = /^(?!-)(?!.*\.\.)[\w./-]+$/;

/** A release, as `gh release list --json` gives it. */
export interface GhRelease {
  tagName: string;
  name?: string;
  isDraft?: boolean;
  isPrerelease?: boolean;
  publishedAt?: string | null;
}

/** How many of a repository's newest releases are read. */
const RELEASE_LIMIT = 50;
/** How many new releases' assets are looked at, newest first. */
const ASSET_LOOKS = 5;

/** What a release condition waits for, after "publishes a". */
function releaseWhat(
  condition: Extract<WaitCondition, { kind: "release" }>,
): string {
  return `${condition.prerelease ? "release or prerelease" : "release"}${
    condition.tag ? ` tagged ${condition.tag}` : ""
  }${condition.after ? ` newer than ${condition.after}` : ""}${
    condition.asset ? `, with ${condition.asset} uploaded` : ""
  }`;
}

/** A glob (`*` any run, `?` one character) as a whole-name pattern. */
/** A `browser` wait's `url`: a glob with `*` for the whole address, else a part of it. */
export function urlMatches(pattern: string, url: string): boolean {
  if (!pattern.includes("*")) return url.includes(pattern);
  // Only `*` is a wildcard: an address's `?` is its own.
  const body = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*");
  return new RegExp(`^${body}$`).test(url);
}

/** The scheme and host of an address, never its path or query. */
function siteOfUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

export function globPattern(glob: string): RegExp {
  const body = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*").replaceAll("?", ".");
  return new RegExp(`^${body}$`);
}

/**
 * Compares two tags by the numbers in them, in order (`v1.10` > `v1.9`),
 * then as text. Above 0 when `a` is the newer.
 */
export function compareVersions(a: string, b: string): number {
  const numbers = (tag: string) => (tag.match(/\d+/g) ?? []).map(Number);
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? -1) - (y[i] ?? -1);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

/**
 * The releases a release condition counts, newest first, before its asset
 * is looked at: published, matching, and newer than `after`.
 */
export function newReleases(
  condition: Extract<WaitCondition, { kind: "release" }>,
  releases: GhRelease[],
): GhRelease[] {
  const pattern = condition.tag ? globPattern(condition.tag) : null;
  const since = condition.since ? Date.parse(condition.since) : null;
  return releases.filter((each) => {
    if (typeof each?.tagName !== "string" || each.isDraft) return false;
    if (each.isPrerelease && !condition.prerelease) return false;
    if (pattern && !pattern.test(each.tagName)) return false;
    if (each.tagName === condition.after) return false;
    if (since !== null) {
      const at = Date.parse(each.publishedAt ?? "");
      return !Number.isNaN(at) && at > since;
    }
    return condition.after !== null &&
      compareVersions(each.tagName, condition.after) > 0;
  }).sort((a, b) =>
    (Date.parse(b.publishedAt ?? "") || 0) -
      (Date.parse(a.publishedAt ?? "") || 0) ||
    compareVersions(b.tagName, a.tagName)
  );
}

/**
 * What a reader printed, as compared: a SHA-384 of it, trailing
 * whitespace on each line and at the end left out.
 */
export async function digestOf(text: string): Promise<string> {
  const plain = text.split("\n").map((line) => line.trimEnd()).join("\n")
    .trimEnd();
  const hash = await crypto.subtle.digest(
    "SHA-384",
    new TextEncoder().encode(plain),
  );
  return [...new Uint8Array(hash)]
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A configured directory, `~` made home. */
function homeOf(path: string): string {
  return path === "~" || path.startsWith("~/")
    ? `${Deno.env.get("HOME") ?? ""}${path.slice(1)}`
    : path;
}

/** The end of a text, at most `length` characters, cut at a line. */
function lastLines(text: string, length: number): string {
  const trimmed = text.trimEnd();
  if (trimmed.length <= length) return trimmed;
  const cut = trimmed.slice(trimmed.length - length);
  const start = cut.indexOf("\n");
  return `…\n${start >= 0 ? cut.slice(start + 1) : cut}`;
}

/** The last non-empty line of what a check said, for a card. */
function tail(text: string): string {
  return text.trim().split("\n").map((line) => line.trim()).filter(Boolean)
    .at(-1)?.slice(0, 200) ?? "";
}

function firstLine(result: RunResult): string {
  return (result.stderr.trim() || result.stdout.trim()).split("\n")[0] ||
    "no output";
}

/** The transcript's quiet line for a wait's end. */
function endText(wait: WaitEvent, end: WaitEndEvent): string {
  switch (end.why) {
    case "fired":
      return `Woke: ${end.evidence ?? "a condition was met"}`;
    case "user":
      return `Stopped waiting for: ${wait.summary} (the user)`;
    case "deadline":
      return `Nothing it waited on happened by its deadline: ${wait.summary}`;
    case "replaced":
      return `Stopped waiting for: ${wait.summary} (waits on something else)`;
    case "cleared":
      return `Stopped waiting for: ${wait.summary}`;
    case "archived":
      return `Stopped waiting for: ${wait.summary} (archived)`;
  }
}

/** A line begun with a capital. */
function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
