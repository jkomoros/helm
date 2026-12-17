/**
 * What the machine's CPU is spent on, by session: which agents are running
 * something heavy (a test suite, a build), and what helm itself uses.
 *
 * One `ps` of every process, nothing per session: every 10 seconds while a
 * session works, else every minute. On a Mac with two thousand processes a
 * `ps` costs about a sixth of a second of CPU, nearly all of it in listing
 * them, so a narrower one would save little. The process tree is built from
 * it, and each process is put down to the session whose agent process it
 * descends from. A driver names its sessions' agent processes by pid where
 * it spawns them itself (Codex, ACP), or by a token its command line carries
 * as a flag's value where an SDK spawns them (Claude's `--session-id` or
 * `--resume`).
 *
 * A session is heavy once it has been over the threshold for `sustain`
 * samples in a row, so a burst does not flash a chip on its row. The page
 * is told only when what it shows would change.
 */

import { basename } from "node:path";
import type { LoadStatus, SessionLoad } from "./types.ts";
export type { LoadStatus, SessionLoad };

/** One row of `ps`. */
export interface Proc {
  pid: number;
  ppid: number;
  /** Percent of one core, as `ps` reports it. */
  cpu: number;
  /** Resident memory, in KiB. */
  rss: number;
  /** Seconds since it started. */
  seconds: number;
  args: string;
}

/** How a driver names the agent process of one of its live sessions. */
export interface AgentProcess {
  sessionId: string;
  pid?: number;
  /** A word on its command line that only this session's process has. */
  token?: string;
}

/** The `ps` call: every process, with what attribution needs. */
export const PS_ARGS = ["-Ao", "pid=,ppid=,pcpu=,rss=,etime=,args="];

/** `[[dd-]hh:]mm:ss` in seconds. */
export function parseEtime(text: string): number {
  const [days, clock] = text.includes("-")
    ? [Number(text.split("-")[0]), text.split("-")[1]]
    : [0, text];
  const parts = clock.split(":").map(Number);
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return days * 86400 + seconds;
}

export function parsePs(text: string): Proc[] {
  const procs: Proc[] = [];
  for (const line of text.split("\n")) {
    const match = line.match(
      /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+([\d:-]+)\s+(.*)$/,
    );
    if (!match) continue;
    procs.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      cpu: Number(match[3]),
      rss: Number(match[4]),
      seconds: parseEtime(match[5]),
      args: match[6],
    });
  }
  return procs;
}

const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "env", "timeout"]);
const RUNNERS = new Set([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "npx",
  "deno",
  "cargo",
  "go",
  "make",
  "gradle",
  "mvn",
  "swift",
  "xcodebuild",
  "uv",
  "poetry",
  "dotnet",
  "mix",
  "bundle",
  "rake",
]);
/** Subcommands worth naming after the runner: `npm run build`. */
const RUN_WORDS = new Set(["run", "exec", "x", "task"]);

/**
 * A short name for what a command is: "pytest", "deno test", "npm run
 * build", "vite". Null for one that says nothing of its own (a shell, a
 * bare interpreter running `-c`): it takes its parent's name instead.
 */
export function commandLabel(args: string): string | null {
  const words = args.split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const exe = basename(words[0]).replace(/^-/, "");
  if (SHELLS.has(exe)) return null;
  const rest = words.slice(1);
  if (/^python[\d.]*$/.test(exe) || exe === "node" || exe === "ruby") {
    const m = rest.indexOf("-m");
    if (m >= 0 && rest[m + 1]) return rest[m + 1];
    if (rest.includes("-c") || rest.includes("-e")) return null;
    const script = rest.find((word) => !word.startsWith("-"));
    if (!script) return null;
    const name = basename(script).replace(/\.(m?js|cjs|ts|py|rb)$/, "");
    // A package's bin script: `node_modules/vite/bin/vite.js` is vite.
    return name === "cli" || name === "index" || name === "main"
      ? basename(script.replace(/\/(bin|dist|lib)\/[^/]*$/, "")) || name
      : name;
  }
  if (RUNNERS.has(exe)) {
    const sub = rest.filter((word) => !word.startsWith("-"));
    if (sub.length === 0) return exe;
    if (RUN_WORDS.has(sub[0]) && sub[1]) {
      return `${exe} ${sub[0]} ${basename(sub[1])}`;
    }
    return `${exe} ${basename(sub[0])}`;
  }
  return exe;
}

/** The figures of one sample, before the sustain is applied. */
export interface Sample {
  helm: { cpu: number; rss: number };
  sessions: Map<string, Omit<SessionLoad, "sessionId" | "heavy">>;
}

/** helm's process tree, with each session's agent processes found in it. */
export interface ProcessTree {
  byPid: Map<number, Proc>;
  children: Map<number, Proc[]>;
  /** Each agent process's pid, to its session. */
  owner: Map<number, string>;
}

/** The tree of `procs`, and which of helm's descendants are agents. */
export function processTree(
  procs: Proc[],
  helmPid: number,
  agents: AgentProcess[],
): ProcessTree {
  const byPid = new Map(procs.map((proc) => [proc.pid, proc]));
  const children = new Map<number, Proc[]>();
  for (const proc of procs) {
    const list = children.get(proc.ppid);
    if (list) list.push(proc);
    else children.set(proc.ppid, [proc]);
  }
  // helm's descendants, to look for agent processes among.
  const under: Proc[] = [];
  const stack = [...(children.get(helmPid) ?? [])];
  while (stack.length) {
    const proc = stack.pop()!;
    under.push(proc);
    stack.push(...(children.get(proc.pid) ?? []));
  }
  const tokens = agents.filter((agent) => agent.token).map((agent) => ({
    sessionId: agent.sessionId,
    // As a flag's value, so a command that only mentions the id is not it.
    pattern: new RegExp(`(^|\\s)--[\\w-]+[= ]${escape(agent.token!)}(\\s|$)`),
  }));
  const owner = new Map<number, string>();
  for (const proc of under) {
    const agent = agents.find((agent) => agent.pid === proc.pid) ??
      tokens.find((token) => token.pattern.test(proc.args));
    if (agent) owner.set(proc.pid, agent.sessionId);
  }
  return { byPid, children, owner };
}

/**
 * Puts each of helm's descendants down to a session. `helmPid`: the server.
 * A process outside helm's tree is not counted, nor one under helm that no
 * session owns (helm's own git, gh, probes).
 */
export function attribute(
  procs: Proc[],
  helmPid: number,
  agents: AgentProcess[],
): Sample {
  const { byPid, children, owner } = processTree(procs, helmPid, agents);
  const helm = byPid.get(helmPid);
  const sample: Sample = {
    helm: { cpu: helm?.cpu ?? 0, rss: helm?.rss ?? 0 },
    sessions: new Map(),
  };
  for (const [rootPid, sessionId] of owner) {
    const root = byPid.get(rootPid)!;
    // An agent process under another's is counted with its own session.
    if (sample.sessions.has(sessionId)) continue;
    let cpu = 0;
    let rss = 0;
    // Each label's CPU, and its longest-running process.
    const groups = new Map<
      string,
      { cpu: number; seconds: number; command: string }
    >();
    const walk: { proc: Proc; label: string | null }[] = [{
      proc: root,
      label: null,
    }];
    while (walk.length) {
      const { proc, label: inherited } = walk.pop()!;
      cpu += proc.cpu;
      rss += proc.rss;
      const label = proc === root ? null : commandLabel(proc.args) ?? inherited;
      if (label) {
        const group = groups.get(label);
        if (group) {
          group.cpu += proc.cpu;
          if (proc.seconds > group.seconds) {
            group.seconds = proc.seconds;
            group.command = proc.args;
          }
        } else {
          groups.set(label, {
            cpu: proc.cpu,
            seconds: proc.seconds,
            command: proc.args,
          });
        }
      }
      for (const child of children.get(proc.pid) ?? []) {
        if (owner.has(child.pid)) continue;
        walk.push({ proc: child, label });
      }
    }
    const top = [...groups.entries()].sort((a, b) => b[1].cpu - a[1].cpu)[0];
    sample.sessions.set(sessionId, {
      cpu: round(cpu),
      rss,
      ...(top && top[1].cpu >= 1
        ? {
          label: top[0],
          command: top[1].command.slice(0, 300),
          seconds: top[1].seconds,
        }
        : {}),
    });
  }
  return sample;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

export interface LoadConfig {
  /** Percent of a core a session is heavy over. */
  threshold: number;
  /** Samples in a row over it before it is. */
  sustain: number;
}

export const DEFAULT_LOAD_CONFIG: LoadConfig = { threshold: 50, sustain: 2 };

/**
 * Keeps the sustain across samples, and says whether the page should hear.
 */
export class LoadTracker {
  #config: LoadConfig;
  #over = new Map<string, number>();
  #status: LoadStatus = { helm: { cpu: 0, rss: 0 }, sessions: [] };
  #shown = "";

  constructor(config: LoadConfig = DEFAULT_LOAD_CONFIG) {
    this.#config = config;
  }

  status(): LoadStatus {
    return this.#status;
  }

  /** Takes a sample; true when the page should be told. */
  take(sample: Sample): boolean {
    const over = new Map<string, number>();
    const sessions: SessionLoad[] = [];
    for (const [sessionId, load] of sample.sessions) {
      const count = load.cpu >= this.#config.threshold
        ? (this.#over.get(sessionId) ?? 0) + 1
        : 0;
      if (count) over.set(sessionId, count);
      sessions.push({
        sessionId,
        ...load,
        heavy: count >= this.#config.sustain,
      });
    }
    this.#over = over;
    sessions.sort((a, b) => b.cpu - a.cpu);
    this.#status = { helm: sample.helm, sessions };
    // What the page shows, coarsely: heavy rows with their label and a CPU
    // to the nearest 25%, and the machine line to the nearest 10%.
    const shown = JSON.stringify([
      Math.round(sample.helm.cpu / 10),
      Math.round(sessions.reduce((sum, s) => sum + s.cpu, 0) / 25),
      sessions.filter((s) => s.heavy).map((s) => [
        s.sessionId,
        s.label,
        Math.round(s.cpu / 25),
      ]),
    ]);
    if (shown === this.#shown) return false;
    this.#shown = shown;
    return true;
  }
}

export interface LoadWatchOptions {
  helmPid: number;
  /** Every live agent process, from every driver. */
  agents(): AgentProcess[];
  /** Whether any session is working now: then the watch samples often. */
  busy(): boolean;
  /** Runs `ps` with `PS_ARGS` and gives its output: `runPs`. */
  ps(): Promise<string>;
  changed(status: LoadStatus): void;
  /** Each sample's processes and agents, for quiet's hold to look at. */
  sampled?(procs: Proc[], agents: AgentProcess[]): void;
  config?: LoadConfig;
  /** Milliseconds between samples while busy, and while not. */
  busyMs?: number;
  idleMs?: number;
}

export async function runPs(): Promise<string> {
  const output = await new Deno.Command("ps", {
    args: PS_ARGS,
    stdout: "piped",
    stderr: "null",
  }).output();
  return new TextDecoder().decode(output.stdout);
}

/**
 * Samples every `busyMs` while a session is working or something was heavy
 * last time, else every `idleMs`: a session left idle can still have a
 * server or a watcher running.
 */
export class LoadWatch {
  #options: LoadWatchOptions;
  #tracker: LoadTracker;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;
  #lastAt = 0;

  constructor(options: LoadWatchOptions) {
    this.#options = options;
    this.#tracker = new LoadTracker(options.config);
  }

  status(): LoadStatus {
    return this.#tracker.status();
  }

  start(): void {
    this.#stopped = false;
    this.#schedule();
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
  }

  #schedule(): void {
    if (this.#stopped) return;
    const busyMs = this.#options.busyMs ?? 10_000;
    this.#timer = setTimeout(async () => {
      const idleMs = this.#options.idleMs ?? 60_000;
      const status = this.#tracker.status();
      const hot = status.sessions.some((s) => s.cpu > 5) ||
        status.helm.cpu > 50;
      if (
        this.#options.busy() || hot || Date.now() - this.#lastAt >= idleMs
      ) {
        try {
          await this.tick();
        } catch (error) {
          console.error("helm: the load watch failed", error);
        }
      }
      this.#schedule();
    }, busyMs);
  }

  /** One sample now. */
  async tick(): Promise<void> {
    this.#lastAt = Date.now();
    const text = await this.#options.ps();
    const procs = parsePs(text);
    const agents = this.#options.agents();
    const sample = attribute(procs, this.#options.helmPid, agents);
    this.#options.sampled?.(procs, agents);
    if (this.#tracker.take(sample)) {
      this.#options.changed(this.#tracker.status());
    }
  }
}
