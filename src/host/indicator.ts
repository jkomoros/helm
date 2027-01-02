/**
 * The indicator: helm's state, told to a program of the user's as it
 * changes, so something outside the page can show it (an LED strip, a lamp,
 * a status bar segment).
 *
 * Why: the page shows helm's state only to someone looking at it. An
 * ambient light at the edge of vision says how busy helm is and whether
 * something waits on the user without a glance. helm stays generic here: it
 * knows no device. `indicator.command` in the config names a program; helm
 * starts it, writes newline-delimited JSON to its stdin, and starts it again
 * with a backoff if it ends. What a device shows is the program's business
 * (`scripts/sidepulse/` has one for a SidePulse LED strip).
 *
 * Two kinds of line:
 * - `{"type":"state", ...}`: the whole picture (`IndicatorState`), on start,
 *   on every change (debounced), and again to a program started afresh.
 * - `{"type":"event","name":...}`: a moment worth a flourish, derived by
 *   comparing one picture with the next (`indicatorEvents`), or told by helm
 *   (`stopping`, as it shuts down).
 *
 * Fields a program does not know it ignores, so the picture can grow.
 */

import {
  asksOfYou,
  lifecycleNeedsYou,
  quiet,
  waitingCount,
} from "../shared/attention.ts";
import { redWaiting } from "../shared/red-ci.ts";
import { foldedAsks } from "./folded-asks.ts";
import type { UpdateStatus } from "../shared/update.ts";
import type {
  BrowserHold,
  HeldAct,
  KeepAwakeStatus,
  ProfileLimit,
  QuietStatus,
  RedCiStatus,
  SessionRecord,
} from "./types.ts";
import type { SpareRun } from "./spare-run.ts";
import {
  type IndicatorKey,
  parseIndicatorKey,
} from "../shared/indicator-key.ts";

export interface IndicatorConfig {
  /** The program and its arguments, run with no shell. */
  command: string[];
  /**
   * A command that prints the light's key as JSON (`IndicatorKey` in
   * `src/shared/indicator-key.ts`), given the current picture on stdin.
   */
  key?: string[];
  cwd?: string;
}

export interface IndicatorState {
  type: "state";
  v: 1;
  /** ISO time of the picture. */
  at: string;
  /** Sessions not archived, by what they are doing. */
  sessions: {
    working: number;
    listening: number;
    idle: number;
    waiting: number;
    error: number;
    /** Parked by the user, or waiting on something of their own. */
    parked: number;
  };
  /** What waits on the user, counted as the page's tab counts it. */
  needsYou: {
    count: number;
    /** By kind: questions, acts held for approval, pitches and plans, CI failures. */
    asks: number;
    held: number;
    decisions: number;
    ciFailed: number;
    /** When the oldest and newest of them began to wait (ISO), or null. */
    oldestAt: string | null;
    newestAt: string | null;
  };
  /**
   * helm's own update: `offered` (passed its checks, not accepted),
   * `accepted` (happens once the orchestrator's sub-agents land),
   * `draining` (waiting for sessions mid-turn), `restarting` (going down
   * onto it now; the `stopping` event follows).
   */
  update: "none" | "offered" | "accepted" | "draining" | "restarting";
  /** The drain has gone on long enough for the page to offer Now. */
  updateStalled: boolean;
  quiet: { demo: boolean; lowBattery: number | null };
  /** Repositories whose main is red, and how many of them someone claimed. */
  redMain: {
    count: number;
    claimed: number;
    /** Of `claimed`, those a session of the user's is fixing. */
    fixing: number;
    /** When the oldest red no one is on went red (ISO), or null. */
    unclaimedSince: string | null;
    repos: string[];
  };
  /** Each account window's share used, 0 to 1, as providers report it. */
  quota: { profile: string; window: string; used: number }[];
  /** The highest share used of any window, 0 to 1. */
  quotaMax: number;
  /** Sessions flagged for burning quota suspiciously fast. */
  burn: number;
  /** Spare-quota runs going now. */
  spareRuns: number;
  keepAwake: { on: boolean; holding: boolean; locked: boolean | null } | null;
  /** The user has taken helm's browser over (and since when, ISO), or null. */
  browserHold: { since: string } | null;
}

/**
 * Every event the pipe tells. `landed`: a change merged (lifecycle stage
 * `landed`). `shipped`: a change went further, deployed, active, or a stage
 * of the user's. `stopping`: helm is shutting down.
 */
export const INDICATOR_EVENTS = [
  "needs-you",
  "landed",
  "shipped",
  "ci-failed",
  "red-main",
  "red-main-claimed",
  "main-green",
  "update-offered",
  "burn",
  "session-error",
  "spare-start",
  "stopping",
] as const;

export type IndicatorEventName = typeof INDICATOR_EVENTS[number];

export interface IndicatorEvent {
  type: "event";
  name: IndicatorEventName;
  at: string;
  /** The session it is about, when one. */
  sessionId?: string;
  /** A line about it, when helm has one: "Change landed: #12". */
  text?: string;
  /** For a lifecycle event, its stage: "CI", "landed", "deployed"... */
  stage?: string;
}

export interface IndicatorInput {
  sessions: SessionRecord[];
  held: HeldAct[];
  update: UpdateStatus | null;
  draining: boolean;
  quiet: QuietStatus;
  redCi: RedCiStatus | null;
  limits: ProfileLimit[];
  spareRuns: SpareRun[];
  keepAwake: KeepAwakeStatus | null;
  /** The user's take-over of the browser, if there is one. */
  browserHold?: BrowserHold | null;
  now: number;
}

export function indicatorState(input: IndicatorInput): IndicatorState {
  const live = input.sessions.filter((s) => !s.archived && s.role !== "claims");
  const sessions = {
    working: 0,
    listening: 0,
    idle: 0,
    waiting: 0,
    error: 0,
    parked: 0,
  };
  for (const s of live) {
    if (quiet(s)) sessions.parked++;
    else sessions[s.status]++;
  }
  const heldBy = new Map<string, number>();
  for (const act of input.held) {
    heldBy.set(act.sessionId, (heldBy.get(act.sessionId) ?? 0) + 1);
  }
  // As the page's tab counts: an ask folded into a descendant's pitch is
  // counted there, once (folded-asks.ts), and an unclaimed red main counts.
  // The page's own filters (the grace after a turn, a quick pass) and its
  // demo zero are left to the program: `quiet.demo` says when to hush.
  // What waits on the agent's answer to the user's newer message is not
  // theirs yet (`asksOfYou`).
  const asking = live.map(asksOfYou);
  const folds = foldedAsks(asking);
  const byId = new Set(live.map((s) => s.id));
  const unfolded = asking.map((s) =>
    folds.has(s.id) && byId.has(folds.get(s.id)!) ? { ...s, asks: false } : s
  );
  const counted = unfolded.filter((s) => !quiet(s));
  const redOpen = input.redCi ? redWaiting(input.redCi).length : 0;
  const needsYou = {
    count: waitingCount(unfolded, (id) => heldBy.get(id) ?? 0) + redOpen,
    asks:
      counted.filter((s) =>
        s.asks && s.awaits?.kind !== "pitch" && s.awaits?.kind !== "plan"
      ).length,
    held: counted.reduce((n, s) => n + (heldBy.get(s.id) ?? 0), 0),
    decisions:
      counted.filter((s) =>
        s.asks && (s.awaits?.kind === "pitch" || s.awaits?.kind === "plan")
      ).length,
    ciFailed: counted.filter((s) => lifecycleNeedsYou(s.lifecycle)).length,
    ...waitSpan(counted, input.held),
  };
  const quota = input.limits
    .filter((l) => typeof l.utilization === "number")
    .map((l) => ({
      profile: l.profile,
      window: l.window,
      used: Math.round(l.utilization! * 1000) / 1000,
    }));
  const cards = input.redCi?.cards ?? [];
  const unclaimed = cards.filter((c) => c.state === "red").map((c) => c.since)
    .sort();
  return {
    type: "state",
    v: 1,
    at: new Date(input.now).toISOString(),
    sessions,
    needsYou,
    update: updateStage(input),
    updateStalled: input.update?.stalled === true,
    quiet: {
      demo: input.quiet.demo !== null && input.quiet.demo !== undefined,
      lowBattery: input.quiet.lowBattery ?? null,
    },
    redMain: {
      count: cards.length,
      claimed: cards.filter((c) => c.state !== "red").length,
      fixing: cards.filter((c) => c.state === "fixing").length,
      unclaimedSince: unclaimed[0] ?? null,
      repos: cards.map((c) => c.repo).sort(),
    },
    quota,
    quotaMax: quota.reduce((m, q) => Math.max(m, q.used), 0),
    burn: live.filter((s) => s.burn !== undefined).length,
    spareRuns: input.spareRuns.filter((r) => r.endedAt === null).length,
    keepAwake: input.keepAwake
      ? {
        on: input.keepAwake.on,
        holding: input.keepAwake.holding,
        locked: input.keepAwake.locked ?? null,
      }
      : null,
    browserHold: input.browserHold
      ? { since: new Date(input.browserHold.since).toISOString() }
      : null,
  };
}

/**
 * When what waits on the user began to: a session's last change for its
 * question or failed CI (its turn ended there), a held act's creation.
 */
function waitSpan(
  counted: SessionRecord[],
  held: HeldAct[],
): { oldestAt: string | null; newestAt: string | null } {
  const ids = new Set(counted.map((s) => s.id));
  const times = [
    ...counted.filter((s) =>
      s.asks || (s.busVets ?? 0) > 0 || lifecycleNeedsYou(s.lifecycle)
    ).map((s) => s.updatedAt),
    ...held.filter((a) => ids.has(a.sessionId)).map((a) => a.createdAt),
  ].filter(Boolean).sort();
  return { oldestAt: times[0] ?? null, newestAt: times.at(-1) ?? null };
}

function updateStage(input: IndicatorInput): IndicatorState["update"] {
  const u = input.update;
  if (u?.restarting) return "restarting";
  if (input.draining) return "draining";
  if (!u || u.problem !== null) return "none";
  return u.approved ? "accepted" : "offered";
}

/** The parts of a picture that say when it changed: all but the clock. */
export function sameState(a: IndicatorState, b: IndicatorState): boolean {
  return JSON.stringify({ ...a, at: "" }) === JSON.stringify({ ...b, at: "" });
}

/**
 * The moments between two pictures. Lifecycle notices are compared by
 * session and seq, so a notice already seen is not told twice.
 */
export function indicatorEvents(
  prev: IndicatorState,
  next: IndicatorState,
  notices: { before: Map<string, number>; sessions: SessionRecord[] },
  now: number,
): IndicatorEvent[] {
  const at = new Date(now).toISOString();
  const out: IndicatorEvent[] = [];
  if (next.needsYou.count > prev.needsYou.count) {
    out.push({ type: "event", name: "needs-you", at });
  }
  for (const s of notices.sessions) {
    const notice = s.lifecycle;
    if (!notice || s.archived) continue;
    const seen = notices.before.get(s.id);
    if (seen !== undefined && seen >= notice.seq) continue;
    out.push({
      type: "event",
      name: notice.failed
        ? "ci-failed"
        : notice.stage === "landed"
        ? "landed"
        : "shipped",
      at,
      sessionId: s.id,
      text: notice.text,
      stage: notice.stage,
    });
  }
  if (next.redMain.count > prev.redMain.count) {
    out.push({ type: "event", name: "red-main", at });
  } else if (prev.redMain.count > 0 && next.redMain.count === 0) {
    out.push({ type: "event", name: "main-green", at });
  }
  if (
    next.redMain.count > 0 && next.redMain.claimed > prev.redMain.claimed
  ) {
    out.push({ type: "event", name: "red-main-claimed", at });
  }
  if (next.update === "offered" && prev.update === "none") {
    out.push({ type: "event", name: "update-offered", at });
  }
  if (next.burn > prev.burn) out.push({ type: "event", name: "burn", at });
  if (next.sessions.error > prev.sessions.error) {
    out.push({ type: "event", name: "session-error", at });
  }
  if (next.spareRuns > prev.spareRuns) {
    out.push({ type: "event", name: "spare-start", at });
  }
  return out;
}

/** The newest lifecycle notice seen of each session, for the next compare. */
export function noticeSeqs(sessions: SessionRecord[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of sessions) {
    if (s.lifecycle) out.set(s.id, s.lifecycle.seq);
  }
  return out;
}

/** A running program: its stdin, and how it ends. */
export interface IndicatorChild {
  write(line: string): Promise<void>;
  /** Resolves when it exits. */
  exited: Promise<number>;
  kill(): void;
}

export type IndicatorSpawn = (config: IndicatorConfig) => IndicatorChild;

const BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 60_000;
/** A run that lasted this long resets the backoff. */
const HEALTHY_MS = 30_000;
const DEBOUNCE_MS = 1_000;
/** How often the picture is taken even when nothing notified. */
const TICK_MS = 5_000;
/**
 * An unchanged picture is sent again this often, so a program can tell a
 * quiet helm from a dead one.
 */
const HEARTBEAT_MS = 30_000;

/** The real spawn, for a test that runs a process. */
export const processSpawnForTest = (config: IndicatorConfig) =>
  processSpawn(config);

function processSpawn(config: IndicatorConfig): IndicatorChild {
  const [cmd, ...args] = config.command;
  const child = new Deno.Command(cmd, {
    args,
    ...(config.cwd ? { cwd: config.cwd } : {}),
    stdin: "piped",
    stdout: "null",
    stderr: "inherit",
  }).spawn();
  const writer = child.stdin.getWriter();
  const encoder = new TextEncoder();
  // Its stdin is closed when it exits, whoever ended it: a pipe left open
  // across restarts would leak a file descriptor each time.
  const exited = child.status.then((s) => s.code);
  exited.finally(() => writer.abort().catch(() => {}));
  return {
    write: (line) => writer.write(encoder.encode(line + "\n")),
    exited,
    kill: () => {
      try {
        writer.close().catch(() => {});
        child.kill("SIGTERM");
      } catch { /* gone */ }
    },
  };
}

export interface IndicatorOptions {
  config: IndicatorConfig;
  /** Takes the picture: called on every change and on a tick. */
  input: () => IndicatorInput;
  spawn?: IndicatorSpawn;
  log?: (line: string) => void;
  debounceMs?: number;
  tickMs?: number;
  heartbeatMs?: number;
  backoffMs?: number;
}

/**
 * Keeps the program running and tells it the picture. `poke()` on any
 * change; the picture is compared with the last, and only a change is sent.
 */
export class Indicator {
  #o: IndicatorOptions;
  #spawn: IndicatorSpawn;
  #child: IndicatorChild | null = null;
  #last: IndicatorState | null = null;
  #sentAt = 0;
  #inFlight = 0;
  #notices = new Map<string, number>();
  #debounce: ReturnType<typeof setTimeout> | null = null;
  #tick: ReturnType<typeof setInterval> | null = null;
  #retry: ReturnType<typeof setTimeout> | null = null;
  #backoff: number;
  #stopped = false;

  constructor(options: IndicatorOptions) {
    this.#o = options;
    this.#spawn = options.spawn ?? processSpawn;
    this.#backoff = options.backoffMs ?? BACKOFF_MS;
  }

  start(): void {
    this.#run();
    this.#tick = setInterval(() => this.#take(), this.#o.tickMs ?? TICK_MS);
  }

  /** Something changed: take the picture soon. */
  poke(): void {
    if (this.#stopped || this.#debounce !== null) return;
    this.#debounce = setTimeout(() => {
      this.#debounce = null;
      this.#take();
    }, this.#o.debounceMs ?? DEBOUNCE_MS);
  }

  /** helm is stopping: say so, then end the program. */
  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    for (const t of [this.#debounce, this.#retry]) {
      if (t !== null) clearTimeout(t);
    }
    if (this.#tick !== null) clearInterval(this.#tick);
    const child = this.#child;
    this.#child = null;
    if (!child) return;
    // A program that stopped reading must not hold helm's shutdown up.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.#send(child, {
        type: "event",
        name: "stopping",
        at: new Date().toISOString(),
      }),
      new Promise((resolve) => timer = setTimeout(resolve, 1_000)),
    ]);
    clearTimeout(timer);
    child.kill();
  }

  #take(): void {
    if (this.#stopped) return;
    let input: IndicatorInput;
    try {
      input = this.#o.input();
    } catch (error) {
      this.#o.log?.(`indicator: could not take the picture: ${error}`);
      return;
    }
    const next = indicatorState(input);
    const prev = this.#last;
    // A notice that shipped changes no count, so events are worked out
    // before the picture is compared: a landing alone is still told.
    const events = prev
      ? indicatorEvents(
        prev,
        next,
        { before: this.#notices, sessions: input.sessions },
        input.now,
      )
      : [];
    if (prev && events.length === 0 && sameState(prev, next)) {
      const heartbeat = this.#o.heartbeatMs ?? HEARTBEAT_MS;
      if (this.#child && Date.now() - this.#sentAt >= heartbeat) {
        this.#sentAt = Date.now();
        void this.#send(this.#child, { ...prev, at: next.at });
      }
      this.#notices = noticeSeqs(input.sessions);
      return;
    }
    this.#notices = noticeSeqs(input.sessions);
    this.#last = next;
    const child = this.#child;
    if (!child) return;
    // Events first, then the picture after them, so a flourish can end on it.
    for (const e of events) void this.#send(child, e);
    this.#sentAt = Date.now();
    void this.#send(child, next);
  }

  async #send(child: IndicatorChild, line: object): Promise<void> {
    // A program that stopped reading must not make helm hold every line
    // for it: past a few unwritten, pictures are dropped (the next one says
    // it all again) and only events and the stop still queue, also capped.
    const isState = (line as { type?: string }).type === "state";
    if (this.#inFlight >= (isState ? 4 : 32)) return;
    this.#inFlight++;
    try {
      await child.write(JSON.stringify(line));
    } catch {
      // It ended; #run's exit handler restarts it.
    } finally {
      this.#inFlight--;
    }
  }

  #run(): void {
    if (this.#stopped) return;
    let child: IndicatorChild;
    try {
      child = this.#spawn(this.#o.config);
    } catch (error) {
      this.#o.log?.(`indicator: could not start: ${error}`);
      this.#again();
      return;
    }
    this.#child = child;
    this.#inFlight = 0;
    const started = Date.now();
    // A program started afresh is told the whole picture at once.
    if (this.#last) void this.#send(child, this.#last);
    else this.#take();
    child.exited.then((code) => {
      if (this.#child !== child) return;
      this.#child = null;
      if (this.#stopped) return;
      if (Date.now() - started >= HEALTHY_MS) {
        this.#backoff = this.#o.backoffMs ?? BACKOFF_MS;
      }
      this.#o.log?.(`indicator: program exited (${code}); starting it again`);
      this.#again();
    }, () => {});
  }

  #again(): void {
    if (this.#stopped) return;
    const wait = this.#backoff;
    this.#backoff = Math.min(this.#backoff * 2, MAX_BACKOFF_MS);
    this.#retry = setTimeout(() => {
      this.#retry = null;
      this.#run();
    }, wait);
  }
}

/** Runs a key command: the picture on its stdin, the key from its stdout. */
export type IndicatorKeyRun = (
  config: IndicatorConfig,
  state: IndicatorState,
) => Promise<string>;

const KEY_TIMEOUT_MS = 30_000;

async function processKeyRun(
  config: IndicatorConfig,
  state: IndicatorState,
): Promise<string> {
  const [cmd, ...args] = config.key!;
  const child = new Deno.Command(cmd, {
    args,
    ...(config.cwd ? { cwd: config.cwd } : {}),
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  // A program that hangs must not leave the page waiting, or a process behind.
  const timer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch { /* gone */ }
  }, KEY_TIMEOUT_MS);
  try {
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(JSON.stringify(state) + "\n"))
      .catch(() => {});
    await writer.close().catch(() => {});
    const out = await child.output();
    if (!out.success) {
      const err = new TextDecoder().decode(out.stderr).trim().split("\n")
        .at(-1);
      throw new Error(
        `the key command failed (exit ${out.code})${err ? `: ${err}` : ""}`,
      );
    }
    return new TextDecoder().decode(out.stdout);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The light's key, from the config's `indicator.key` command, with which of
 * its entries the light shows now. Throws, saying why, when there is none or
 * the command fails.
 */
export async function indicatorKey(
  config: IndicatorConfig | null,
  state: IndicatorState,
  run: IndicatorKeyRun = processKeyRun,
): Promise<IndicatorKey> {
  if (!config?.key) {
    throw new Error("The config's indicator names no key command.");
  }
  const text = await run(config, state);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("The key command did not print JSON.");
  }
  return parseIndicatorKey(raw);
}
