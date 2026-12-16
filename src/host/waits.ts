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
  type WaitView,
  WAKE_REASON,
} from "./types.ts";
import type { NewEvent, Store } from "./store.ts";
import { oneLine } from "../lines.ts";
import { existsSync } from "node:fs";
import type { Runner, RunResult } from "./pulls.ts";
import { type CheckRunner, githubName } from "./lifecycle.ts";

/** A refusal, worded for the agent that asked. */
export class WaitError extends Error {}

export const MAX_CONDITIONS = 5;
export const MAX_SUMMARY = 80;
export const DEFAULT_DEADLINE_MS = 7 * 24 * 3600_000;
export const MAX_DEADLINE_MS = 14 * 24 * 3600_000;
/** How often time, deadlines and held wakes are looked at. */
export const TICK_MS = 15_000;
/** How often pull requests, landings and commands are looked at. */
export const WATCH_MS = 10 * 60_000;
/** How long a waited-on command may run. */
export const COMMAND_TIMEOUT_MS = 60_000;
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
  "command",
]);

/** The kinds the shared watch looks at every `WATCH_MS`. */
type Watched = Extract<WaitCondition, { kind: "pr" | "landed" | "command" }>;

/** One look at a condition the watch checks. */
interface Look {
  verdict: "met" | "not-yet" | "error";
  /** What showed it, or why not, in a line. */
  reason: string;
  at: string;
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
   * Gives a session the wake prompt, recorded with origin reason `wake`, in
   * its command queue. Rejects if its agent could not be given it.
   */
  wake(sessionId: string, text: string): Promise<void>;
  /** A session's row changed where no status did. */
  changed(sessionId: string): void;
  /** Runs gh and git. */
  run: Runner;
  /** Runs a command a wait was approved with. */
  check: CheckRunner;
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
): string {
  switch (condition.kind) {
    case "time":
      return `it is ${shortTime(condition.at)}`;
    case "session":
      return condition.on === "archived"
        ? `${titleOf(condition.sessionId)} is archived`
        : `${titleOf(condition.sessionId)} ends a turn`;
    case "user":
      return `you: ${condition.action}`;
    case "ci-green":
      return `CI on ${condition.repo}'s main is green`;
    case "pr":
      return condition.state === "any"
        ? `${condition.repo}#${condition.number} is merged or closed`
        : `${condition.repo}#${condition.number} is ${condition.state}`;
    case "landed":
      return `${condition.ref} has landed on ${condition.repo} ${condition.branch}`;
    case "command":
      return `\`${condition.cmd}\` succeeds`;
    case "text":
      return condition.criteria;
  }
}

/** How helm checks a condition, in words: for the agent and the card. */
export function conditionHow(condition: WaitCondition): string {
  switch (condition.kind) {
    case "time":
      return "by helm's clock, within a minute";
    case "session":
      return "seen at once, as helm sees every session's status";
    case "user":
      return "Needs you shows the action; the user's reply wakes it";
    case "ci-green":
      return "gh run list, on the red CI watch's tick (every 5 minutes)";
    case "pr":
      return "gh pr view, every 10 minutes";
    case "landed":
      return "git fetch, then merge-base --is-ancestor, every 10 minutes " +
        "(a squash merge is not an ancestor: wait on its pr instead)";
    case "command":
      return `run in ${condition.cwd} every 10 minutes, for at most ` +
        `${COMMAND_TIMEOUT_MS / 1000}s; exit 0 wakes it`;
    case "text":
      return `a judge reads the evidence every ${condition.everyHours}h`;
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
  #timer: ReturnType<typeof setInterval> | undefined;
  #ticking: Promise<void> | null = null;
  #again: Promise<void> | null = null;
  /** When the shared watch last looked; 0 for never. */
  #watchedAt = 0;
  /** The newest look at each watched condition, by wait id and index. */
  readonly #looks = new Map<string, Look>();
  /** Each condition's error as last written to the log. */
  readonly #logged = new Map<string, string>();
  /** gh cannot be used: missing, or logged out. Said once, on the card. */
  #problem: string | null = null;
  #names = new Map<string, string | null>();

  constructor(port: WaitPort) {
    this.#port = port;
  }

  /** Reads open waits back from the logs and starts the clock. */
  start(): void {
    this.load();
    this.#timer = setInterval(() => this.tick(), TICK_MS);
    if (typeof this.#timer === "number") Deno.unrefTimer(this.#timer);
    // What fell due while helm was down fires on the first tick.
    queueMicrotask(() => this.tick());
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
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

  /** Whether a session's open wait waits on the user. */
  waitsOnUser(sessionId: string): boolean {
    return this.#open.get(sessionId)?.wait.conditions.some((each) =>
      each.kind === "user"
    ) ?? false;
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
      user: !owed && wait.conditions.some((each) => each.kind === "user"),
      conditions: wait.conditions.map((condition, index) => {
        const logged = checks.findLast((check) => check.condition === index);
        const looked = this.#looks.get(`${wait.id}:${index}`);
        const last = looked && (!logged || looked.at >= logged.at)
          ? looked
          : logged;
        return {
          kind: condition.kind,
          text: conditionText(condition, titleOf),
          how: conditionHow(condition),
          ...(last
            ? {
              last: { verdict: last.verdict, reason: last.reason, at: last.at },
            }
            : {}),
        };
      }),
      next: times[0] ??
        (wait.conditions.some((each) => isWatched(each))
          ? new Date(
            Math.max(this.#watchedAt, Date.parse(wait.parkedAt)) + WATCH_MS,
          ).toISOString()
          : null),
      ...(owed ? { owed } : {}),
      ...(this.#problem &&
          wait.conditions.some((each) =>
            each.kind === "pr" || each.kind === "ci-green"
          )
        ? { problem: this.#problem }
        : {}),
    };
  }

  /**
   * The agent's `park_until`: begins a wait, replacing any open one, or
   * with no conditions ends the open one. Returns the honest reply.
   */
  async park(
    caller: StoredSession,
    args: Record<string, unknown>,
    options: { approvedCommand?: boolean } = {},
  ): Promise<string> {
    const raw = args.conditions;
    if (!Array.isArray(raw)) {
      throw new WaitError(
        "conditions must be a list: [] to stop waiting, or 1 to " +
          `${MAX_CONDITIONS} conditions.`,
      );
    }
    const now = this.#port.now();
    if (raw.length === 0) {
      const open = this.#open.get(caller.id);
      if (!open) return "You were not waiting on anything. Nothing changed.";
      this.end(caller.id, "cleared", { issuedBy: `session:${caller.id}` });
      return `Stopped waiting for: ${open.wait.summary}.`;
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
    // One already true: nothing to wait for.
    for (const condition of conditions) {
      const look = await this.#lookAt(caller, condition);
      if (look?.verdict !== "met") continue;
      if (replaced) this.end(caller.id, "replaced");
      const titleOf = (id: string) => this.#port.store.session(id)?.title ?? id;
      return `Not parked: ${
        conditionText(condition, titleOf)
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
    const user = conditions.find((each) => each.kind === "user");
    if (user) {
      // Needs you lists it with the action, as `waiting_on_user` does.
      this.#port.append(
        caller.id,
        helmEvent(WAITING_ON_USER_KIND, `Waiting on you: ${user.action}`, {
          action: user.action,
        }),
      );
    }
    const record = this.#port.append(
      caller.id,
      helmEvent(WAIT_KIND, `Parked until: ${wait.summary}`, wait),
    );
    this.#open.set(caller.id, { seq: record.seq, wait });
    this.#port.changed(caller.id);
    // A condition already true fires on the next look, not inside the call.
    queueMicrotask(() => this.tick());
    if (conditions.some((each) => each.kind === "ci-green")) {
      this.#port.ci?.poke();
    }
    const titleOf = (id: string) => this.#port.store.session(id)?.title ?? id;
    return [
      `${replaced ? "Replaced your wait. " : ""}Parked until: ${wait.summary}.`,
      "Any one of these wakes you, with a prompt that says which:",
      ...conditions.map((condition) =>
        `- ${conditionText(condition, titleOf)}: ${conditionHow(condition)}.`
      ),
      `If none has happened by ${shortTime(wait.deadline)}, the user is ` +
      "asked what to do; you are not woken.",
      "A message from the user ends this wait; messages from other " +
      "sessions do not. End your turn now, and do not poll.",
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
        if (!target) {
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
        return { kind, action };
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
        if (state !== "merged" && state !== "closed" && state !== "any") {
          throw new WaitError(
            `${where}: state must be merged, closed (without merging) or ` +
              "any.",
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
      default:
        throw new WaitError(`${where}: helm does not check kind "${kind}".`);
    }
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
    for (const [sessionId, { wait }] of [...this.#open]) {
      const index = wait.conditions.findIndex((each) =>
        each.kind === "time" && Date.parse(each.at) <= now
      );
      if (index >= 0) {
        const { at } = wait.conditions[index] as { at: string };
        this.#fire(sessionId, index, `it is ${shortTime(at)}`);
        continue;
      }
      if (this.#checkSessions(sessionId)) continue;
      if (Date.parse(wait.deadline) <= now) {
        this.end(sessionId, "deadline");
      }
    }
    if (now - this.#watchedAt >= WATCH_MS) {
      this.#watchedAt = now;
      await this.#watch();
    }
    for (const sessionId of this.#ended.keys()) this.#giveOwed(sessionId);
  }

  /**
   * One look at every pull request, landing and command open waits name,
   * each once however many wait on it; what is met fires.
   */
  async #watch(): Promise<void> {
    const groups = new Map<
      string,
      { condition: Watched; waiters: [sessionId: string, index: number][] }
    >();
    for (const [sessionId, { wait }] of this.#open) {
      for (const [index, condition] of wait.conditions.entries()) {
        if (!isWatched(condition)) continue;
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
      case "ci-green": {
        const ci = await this.#port.ci?.of(session, condition.repo)
          .catch(() => null);
        return ci?.state === "green"
          ? look("met", `main of ${condition.repo} is green on CI`)
          : null;
      }
      case "pr": {
        const result = await this.#port.run("gh", [
          "pr",
          "view",
          String(condition.number),
          "-R",
          condition.repo,
          "--json",
          "state,title",
        ], session.repoRoot);
        if (this.#unusable(result)) return null;
        if (!result.ok) {
          return look("error", `gh pr view failed: ${firstLine(result)}`);
        }
        let state = "";
        let title = "";
        try {
          const parsed = JSON.parse(result.stdout);
          state = String(parsed.state ?? "");
          title = String(parsed.title ?? "");
        } catch {
          return look("error", "gh pr view gave no JSON");
        }
        const met = condition.state === "merged"
          ? state === "MERGED"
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
      default:
        return null;
    }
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
        this.#fire(sessionId, index, `main of ${repo} is green on CI`);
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
    const what = condition ? conditionText(condition, titleOf) : "a condition";
    const text = `Woken: ${what} — ${end.evidence ?? "met"}. You parked ` +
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
            },
          ),
        );
        this.#port.changed(sessionId);
      })
      .finally(() => this.#waking.delete(sessionId));
  }
}

/** Whether the shared watch looks at a condition. */
function isWatched(condition: WaitCondition): condition is Watched {
  return condition.kind === "pr" || condition.kind === "landed" ||
    condition.kind === "command";
}

/** What makes two conditions one look: kind, repository and target. */
function watchKey(condition: Watched): string {
  switch (condition.kind) {
    case "pr":
      return `pr|${condition.repo}|${condition.number}|${condition.state}`;
    case "landed":
      return `landed|${condition.repo}|${condition.ref}|${condition.branch}`;
    case "command":
      return `command|${condition.cwd}|${condition.cmd}`;
  }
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
