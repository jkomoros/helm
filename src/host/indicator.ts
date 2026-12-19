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

import { lifecycleNeedsYou, quiet, waitingCount } from "../client/attention.ts";
import type { UpdateStatus } from "../web/protocol.ts";
import type {
  HeldAct,
  KeepAwakeStatus,
  ProfileLimit,
  QuietStatus,
  RedCiStatus,
  SessionRecord,
} from "./types.ts";
import type { SpareRun } from "./spare-run.ts";

export interface IndicatorConfig {
  /** The program and its arguments, run with no shell. */
  command: string[];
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
  };
  /**
   * helm's own update: `offered` (passed its checks, not accepted),
   * `accepted` (happens once the orchestrator's sub-agents land),
   * `draining` (waiting for sessions mid-turn), `restarting`.
   */
  update: "none" | "offered" | "accepted" | "draining" | "restarting";
  quiet: { demo: boolean; lowBattery: number | null };
  /** Repositories whose main is red, and how many of them someone claimed. */
  redMain: { count: number; claimed: number; repos: string[] };
  /** Each account window's share used, 0 to 1, as providers report it. */
  quota: { profile: string; window: string; used: number }[];
  /** The highest share used of any window, 0 to 1. */
  quotaMax: number;
  /** Sessions flagged for burning quota suspiciously fast. */
  burn: number;
  /** Spare-quota runs going now. */
  spareRuns: number;
  keepAwake: { on: boolean; holding: boolean } | null;
}

export type IndicatorEventName =
  | "needs-you"
  | "landed"
  | "ci-failed"
  | "red-main"
  | "main-green"
  | "update-offered"
  | "burn"
  | "stopping";

export interface IndicatorEvent {
  type: "event";
  name: IndicatorEventName;
  at: string;
  /** The session it is about, when one. */
  sessionId?: string;
  /** A line about it, when helm has one: "Change landed: #12". */
  text?: string;
}

export interface IndicatorInput {
  sessions: SessionRecord[];
  held: HeldAct[];
  update: UpdateStatus | null;
  draining: boolean;
  restarting: boolean;
  quiet: QuietStatus;
  redCi: RedCiStatus | null;
  limits: ProfileLimit[];
  spareRuns: SpareRun[];
  keepAwake: KeepAwakeStatus | null;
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
  const counted = live.filter((s) => !quiet(s));
  const needsYou = {
    count: waitingCount(live, (id) => heldBy.get(id) ?? 0),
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
  };
  const quota = input.limits
    .filter((l) => typeof l.utilization === "number")
    .map((l) => ({
      profile: l.profile,
      window: l.window,
      used: Math.round(l.utilization! * 1000) / 1000,
    }));
  const cards = input.redCi?.cards ?? [];
  return {
    type: "state",
    v: 1,
    at: new Date(input.now).toISOString(),
    sessions,
    needsYou,
    update: updateStage(input),
    quiet: {
      demo: input.quiet.demo !== null && input.quiet.demo !== undefined,
      lowBattery: input.quiet.lowBattery ?? null,
    },
    redMain: {
      count: cards.length,
      claimed: cards.filter((c) => c.state !== "red").length,
      repos: cards.map((c) => c.repo).sort(),
    },
    quota,
    quotaMax: quota.reduce((m, q) => Math.max(m, q.used), 0),
    burn: live.filter((s) => s.burn !== undefined).length,
    spareRuns: input.spareRuns.filter((r) => r.endedAt === null).length,
    keepAwake: input.keepAwake
      ? { on: input.keepAwake.on, holding: input.keepAwake.holding }
      : null,
  };
}

function updateStage(input: IndicatorInput): IndicatorState["update"] {
  if (input.restarting) return "restarting";
  if (input.draining) return "draining";
  const u = input.update;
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
      name: notice.failed ? "ci-failed" : "landed",
      at,
      sessionId: s.id,
      text: notice.text,
    });
  }
  if (next.redMain.count > prev.redMain.count) {
    out.push({ type: "event", name: "red-main", at });
  } else if (prev.redMain.count > 0 && next.redMain.count === 0) {
    out.push({ type: "event", name: "main-green", at });
  }
  if (next.update === "offered" && prev.update === "none") {
    out.push({ type: "event", name: "update-offered", at });
  }
  if (next.burn > prev.burn) out.push({ type: "event", name: "burn", at });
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
const DEBOUNCE_MS = 250;
/** How often the picture is taken even when nothing notified. */
const TICK_MS = 5_000;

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
  return {
    write: (line) => writer.write(encoder.encode(line + "\n")),
    exited: child.status.then((s) => s.code),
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
    await this.#send(child, {
      type: "event",
      name: "stopping",
      at: new Date().toISOString(),
    });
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
    if (prev && sameState(prev, next)) return;
    const events = prev
      ? indicatorEvents(
        prev,
        next,
        { before: this.#notices, sessions: input.sessions },
        input.now,
      )
      : [];
    this.#notices = noticeSeqs(input.sessions);
    this.#last = next;
    const child = this.#child;
    if (!child) return;
    // Events first, then the picture after them, so a flourish can end on it.
    for (const e of events) void this.#send(child, e);
    void this.#send(child, next);
  }

  async #send(child: IndicatorChild, line: object): Promise<void> {
    try {
      await child.write(JSON.stringify(line));
    } catch {
      // It ended; #run's exit handler restarts it.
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
