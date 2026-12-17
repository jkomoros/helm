/**
 * Quiet mode: the user is giving a demo ("quiet until 15:30"), or the
 * battery is low, and helm and its agents keep still.
 *
 * One state for the whole of helm, kept in one row so that it survives a
 * restart, and pushed to every page. Demo quiet is the user's alone to set
 * and end; it runs to `until`, then on for `graceMinutes` more while the
 * banner asks "Demo over?", so that a demo that runs long is not met by
 * everything that waited. Low battery is read from macOS (`pmset`) and only
 * slows what drains the battery here.
 *
 * What quiet holds is decided where each thing starts (docs/quiet.md); this
 * module owns the state, the clock, and the reading of a shell command as
 * heavy or disruptive, which the command guard asks during a demo.
 */

import type { QuietStatus } from "./types.ts";
export type { QuietStatus };
import type { DatabaseSync } from "node:sqlite";
import { basename } from "node:path";
import { tokenize } from "./guard.ts";

export interface QuietConfig {
  /** Minutes demo quiet stays on past its `until`, asking "Demo over?". */
  graceMinutes: number;
  /** Battery percentage at or under which helm slows down; 0: never. */
  lowBattery: number;
  /** More commands held in a demo: a prefix of words, e.g. "npm run build". */
  heavy: string[];
  /** Commands let through that would otherwise be held, e.g. "make lint". */
  light: string[];
}

export const DEFAULT_QUIET_CONFIG: QuietConfig = {
  graceMinutes: 15,
  lowBattery: 30,
  heavy: [],
  light: [],
};

/** What the power source says: null on a Mac without a battery. */
export interface Power {
  onBattery: boolean;
  percent: number;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS quiet (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  until INTEGER NOT NULL,
  since INTEGER NOT NULL,
  set_by TEXT NOT NULL
)`;

/** How often the clock and the battery are looked at. */
const TICK_MS = 15_000;
const POWER_MS = 60_000;

export interface QuietOptions {
  db: DatabaseSync;
  config: QuietConfig;
  now?: () => number;
  /** Reads the power source. Left out, nothing is read. */
  power?: () => Promise<Power | null>;
  /** Quiet changed: tell the pages. `ended` when a demo just ended. */
  changed: (status: QuietStatus, ended: boolean) => void;
}

export class Quiet {
  readonly #options: QuietOptions;
  readonly #now: () => number;
  #demo: QuietStatus["demo"] = null;
  #battery: number | null = null;
  #timer: ReturnType<typeof setInterval> | undefined;
  #lastPower = 0;
  #noBattery = false;

  constructor(options: QuietOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    options.db.exec(SCHEMA);
    const row = options.db.prepare(
      "SELECT until, since, set_by FROM quiet WHERE id = 1",
    ).get() as { until: number; since: number; set_by: string } | undefined;
    if (row) {
      this.#demo = {
        until: row.until,
        endsAt: row.until + this.#grace(),
        since: row.since,
        setBy: row.set_by,
      };
    }
  }

  get config(): QuietConfig {
    return this.#options.config;
  }

  start(): void {
    this.tick();
    this.#timer = setInterval(() => this.tick(), TICK_MS);
    if (typeof this.#timer === "object") this.#timer.unref?.();
    else Deno.unrefTimer(this.#timer);
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  status(): QuietStatus {
    return { demo: this.#demo, lowBattery: this.#battery };
  }

  /** A demo holds now. */
  demo(): boolean {
    return this.#demo !== null && this.#now() < this.#demo.endsAt;
  }

  /** helm should spare the battery now. */
  lowBattery(): boolean {
    return this.#battery !== null;
  }

  /** When the demo began, or null: what the user typed since is theirs. */
  demoSince(): number | null {
    return this.demo() ? this.#demo!.since : null;
  }

  /** Starts a demo, or moves its end. */
  set(until: number, setBy: string): void {
    const since = this.demo() ? this.#demo!.since : this.#now();
    this.#options.db.prepare(
      `INSERT INTO quiet (id, until, since, set_by) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET until = excluded.until,
         set_by = excluded.set_by`,
    ).run(until, since, setBy);
    this.#demo = { until, endsAt: until + this.#grace(), since, setBy };
    this.#options.changed(this.status(), false);
  }

  /** Ends a demo now. */
  end(): void {
    if (this.#demo === null) return;
    this.#options.db.prepare("DELETE FROM quiet WHERE id = 1").run();
    this.#demo = null;
    this.#options.changed(this.status(), true);
  }

  /** Ends a demo that has run out, and reads the battery now and then. */
  tick(): void {
    if (this.#demo !== null && this.#now() >= this.#demo.endsAt) this.end();
    const { power } = this.#options;
    if (
      !power || this.#noBattery || this.#options.config.lowBattery <= 0 ||
      this.#now() - this.#lastPower < POWER_MS
    ) return;
    this.#lastPower = this.#now();
    power().then((read) => {
      if (read === null) {
        // A Mac with no battery: nothing to read again.
        this.#noBattery = true;
        return;
      }
      const low = read.onBattery &&
          read.percent <= this.#options.config.lowBattery
        ? read.percent
        : null;
      if (low === this.#battery) return;
      // A change of a point or two while low is not news.
      const news = (low === null) !== (this.#battery === null);
      this.#battery = low;
      if (news) this.#options.changed(this.status(), false);
    }).catch(() => {});
  }

  #grace(): number {
    return this.#options.config.graceMinutes * 60_000;
  }
}

/** Reads macOS's power source; null where there is no battery. */
export async function readPower(): Promise<Power | null> {
  const output = await new Deno.Command("pmset", {
    args: ["-g", "batt"],
    stdout: "piped",
    stderr: "null",
  }).output();
  if (!output.success) return null;
  return parsePower(new TextDecoder().decode(output.stdout));
}

export function parsePower(text: string): Power | null {
  const percent = text.match(/(\d+)%/);
  if (!percent) return null;
  return {
    onBattery: /Now drawing from 'Battery Power'/.test(text),
    percent: Number(percent[1]),
  };
}

// Heavy and disruptive commands

/** Task runners: any of their tasks is heavy, but the light ones. */
const RUNNERS: Record<string, string[]> = {
  deno: ["task", "test", "bench", "compile", "run"],
  npm: ["test", "run", "start", "exec", "ci", "install", "i"],
  pnpm: ["test", "run", "start", "exec", "install", "i", "dev", "build"],
  yarn: ["test", "run", "start", "install", "dev", "build"],
  bun: ["test", "run", "install", "dev", "build"],
  cargo: ["build", "test", "run", "bench", "install"],
  go: ["build", "test", "run", "install"],
  swift: ["build", "test", "run"],
  dotnet: ["build", "test", "run"],
  gradle: [],
  mvn: [],
  brew: ["install", "upgrade", "reinstall"],
  gh: ["browse"],
  xcrun: ["simctl"],
};

/** Commands that are heavy, or open windows or make sound, whatever follows. */
const ALWAYS = new Set([
  "make",
  "xcodebuild",
  "docker",
  "docker-compose",
  "podman",
  "pytest",
  "jest",
  "vitest",
  "playwright",
  "npx",
  "bunx",
  "pnpx",
  "webpack",
  "vite",
  "next",
  "flutter",
  "gradlew",
  "open",
  "osascript",
  "say",
  "afplay",
]);

/** Interpreters a script is run by. */
const INTERPRETERS = /^(python[\d.]*|node|ruby|perl)$/;
/** A script's name that says it builds, tests or packages. */
const WORK_SCRIPT =
  /build|test|archive|bundle|compile|xcode|gradle|package|release|notari[sz]e/i;

/** Task names that are light wherever they run: checks, not work. */
const LIGHT_TASKS =
  /^(check|lint|fmt|format|typecheck|tsc|version|--version|-v|help|--help|list|ls|outdated|why)$/;

/**
 * The first part of a shell command that is heavy or disruptive, as the
 * user would see it ("deno task test"), or null. Each simple command is read
 * on its own, after the wrappers that run it (`env`, `time`, `nice`).
 */
export function heavyCommand(
  command: string,
  config: Pick<QuietConfig, "heavy" | "light"> = DEFAULT_QUIET_CONFIG,
): string | null {
  for (const raw of simpleCommands(command)) {
    const found = heavySimple(unwrapped(raw), config);
    if (found) return found;
  }
  return null;
}

/** The words of each simple command of a shell line. */
function simpleCommands(command: string): string[][] {
  let tokens;
  try {
    tokens = tokenize(command);
  } catch {
    tokens = tokenize(command, true);
  }
  let words: string[] = [];
  const simple: string[][] = [];
  for (const token of tokens) {
    if (token.type === "word") words.push(token.value);
    else if (token.type === "op") {
      if (words.length > 0) simple.push(words);
      words = [];
    }
  }
  if (words.length > 0) simple.push(words);
  return simple;
}

// Commands that change systems elsewhere

/** Remote shells and copies, and installers: any use changes something. */
const ELSEWHERE_ALWAYS = new Set([
  "ssh",
  "scp",
  "sftp",
  "mosh",
  "softwareupdate",
  "installer",
  "ansible-playbook",
  "vercel",
]);

/** Tools whose first verbs (as words, in order) change a remote system. */
const ELSEWHERE_VERBS: Record<string, string[]> = {
  kubectl: [
    "apply",
    "rollout",
    "delete",
    "create",
    "replace",
    "patch",
    "scale",
    "set",
    "edit",
    "exec",
    "cp",
  ],
  helm: ["upgrade", "install", "uninstall", "rollback"],
  terraform: ["apply", "destroy", "import"],
  tofu: ["apply", "destroy", "import"],
  pulumi: ["up", "destroy"],
  fly: ["deploy"],
  flyctl: ["deploy"],
  firebase: ["deploy"],
  netlify: ["deploy"],
  wrangler: ["deploy", "publish"],
  railway: ["up"],
  heroku: ["deploy"],
  brew: ["install", "upgrade", "reinstall", "uninstall"],
  mas: ["install", "upgrade"],
  launchctl: ["load", "unload", "bootstrap", "bootout", "kickstart"],
  npm: ["publish"],
  cargo: ["publish"],
};

/** `gh` subcommands that change what others run. */
const GH_ELSEWHERE = /^(workflow run|release (create|upload|edit|delete))$/;

/** Cloud CLIs: any of these verbs anywhere among their words. */
const CLOUD_CLIS = new Set(["gcloud", "az", "aws", "doctl"]);
const CLOUD_VERBS =
  /^(deploy|ssh|scp|create|delete|update|start|stop|restart|reset|reboot|apply|upload|sync|cp|mv|rm|send-command|terminate-instances|run-instances|(update|create|delete|put|start|stop|reboot)-.+)$/;

/**
 * The first part of a shell command that changes a system other than this
 * checkout, as the user would see it ("gcloud compute ssh"), or null: a
 * remote shell or copy, a deploy, a cluster or cloud change, an install or
 * upgrade of software. During a demo, nothing should change what is being
 * shown. The config's `light` list lets one through.
 */
export function elsewhereCommand(
  command: string,
  config: Pick<QuietConfig, "light"> = DEFAULT_QUIET_CONFIG,
): string | null {
  for (const raw of simpleCommands(command)) {
    const found = elsewhereSimple(unwrapped(raw), config);
    if (found) return found;
  }
  return null;
}

function elsewhereSimple(
  words: string[],
  config: Pick<QuietConfig, "light">,
): string | null {
  if (words.length === 0) return null;
  const name = basename(words[0]);
  const line = [name, ...words.slice(1)].join(" ");
  const starts = (prefix: string) =>
    line === prefix.trim() || line.startsWith(`${prefix.trim()} `);
  if (config.light.some(starts)) return null;
  if (name === "bash" || name === "sh" || name === "zsh") {
    const index = words.indexOf("-c");
    return index > 0 && words[index + 1] !== undefined
      ? elsewhereCommand(words[index + 1], config)
      : null;
  }
  const args = words.slice(1).filter((word) => !word.startsWith("-"));
  if (ELSEWHERE_ALWAYS.has(name)) {
    // `ssh -V`, `vercel --version`: asking a tool about itself.
    const only = words.length === 2 ? words[1] : "";
    if (LIGHT_TASKS.test(only) || only === "-V") return null;
    return name;
  }
  // rsync to or from a host; a local copy is not elsewhere.
  if (name === "rsync") {
    return args.some((arg) => /^[^/]*:/.test(arg)) ? name : null;
  }
  if (name === "gh") {
    const verb = args.slice(0, 2).join(" ");
    return GH_ELSEWHERE.test(verb) ? `gh ${verb}` : null;
  }
  if (CLOUD_CLIS.has(name)) {
    const at = args.findIndex((arg) => CLOUD_VERBS.test(arg));
    return at < 0 ? null : [name, ...args.slice(0, at + 1)].join(" ");
  }
  const verbs = ELSEWHERE_VERBS[name];
  if (verbs && args[0] !== undefined && verbs.includes(args[0])) {
    return `${name} ${args[0]}`;
  }
  return null;
}

function heavySimple(
  words: string[],
  config: Pick<QuietConfig, "heavy" | "light">,
): string | null {
  if (words.length === 0) return null;
  const name = basename(words[0]);
  const named = [name, ...words.slice(1)];
  const line = named.join(" ");
  // As named, or as typed: `./scripts/test.sh` as well as `test.sh`.
  const typed = words.join(" ");
  const starts = (prefix: string) =>
    [line, typed].some((each) =>
      each === prefix.trim() || each.startsWith(`${prefix.trim()} `)
    );
  if (config.light.some(starts)) return null;
  const mine = config.heavy.find(starts);
  if (mine) return mine.trim();
  if (name === "bash" || name === "sh" || name === "zsh") {
    const index = words.indexOf("-c");
    if (index > 0 && words[index + 1] !== undefined) {
      return heavyCommand(words[index + 1], config);
    }
    // A script file run by a shell: what it does is not known.
    const script = words.slice(1).find((word) => !word.startsWith("-"));
    return script ? `${name} ${script}` : null;
  }
  if (ALWAYS.has(name)) return named.slice(0, 2).join(" ");
  // A script run by its path (`./scripts/test.sh`, `apple/scripts/build.sh`)
  // or by an interpreter (`python3 tools/build.py`): its name says.
  const script = words[0].includes("/")
    ? words[0]
    : INTERPRETERS.test(name)
    ? words.slice(1).find((word) => !word.startsWith("-"))
    : undefined;
  if (script !== undefined && WORK_SCRIPT.test(basename(script))) {
    return [INTERPRETERS.test(name) ? name : null, script].filter(Boolean)
      .join(" ");
  }
  const verbs = RUNNERS[name];
  if (verbs === undefined) return null;
  const args = words.slice(1).filter((word) => !word.startsWith("-"));
  const verb = args[0];
  if (verb === undefined) return null;
  // `gradle` and `mvn`: any task.
  if (verbs.length === 0) {
    return LIGHT_TASKS.test(verb) ? null : `${name} ${verb}`;
  }
  if (!verbs.includes(verb)) return null;
  // `deno task check`, `npm run lint`: the task's own name decides.
  const task = verb === "task" || verb === "run" || verb === "exec"
    ? args[1]
    : undefined;
  if (task !== undefined && LIGHT_TASKS.test(task)) return null;
  // `deno run` of a script is heavy only as a task; a bare one is often a
  // small tool.
  if (name === "deno" && verb === "run") return null;
  return [name, verb, ...(task ? [task] : [])].join(" ");
}

/** The command after leading assignments and the wrappers that run it. */
function unwrapped(words: string[]): string[] {
  let rest = words;
  for (;;) {
    while (rest.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0])) {
      rest = rest.slice(1);
    }
    const name = rest[0] && basename(rest[0]);
    if (
      name === "env" || name === "command" || name === "time" ||
      name === "nohup" || name === "exec" || name === "nice" ||
      name === "builtin" || name === "caffeinate" || name === "taskpolicy" ||
      name === "sudo"
    ) {
      rest = rest.slice(1);
      while (rest[0]?.startsWith("-")) {
        // `nice -n 10`, `taskpolicy -c background`: an option's value too.
        const option = rest[0];
        rest = rest.slice(1);
        if (/^-[ncuUgh]$/.test(option)) rest = rest.slice(1);
      }
      continue;
    }
    return rest;
  }
}

/** "15:30": a time of day as the user's machine shows it. */
export function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * The command guard's answer to a heavy command, or one that changes a
 * system elsewhere, during a demo.
 */
export function deferredText(
  what: string,
  until: number,
  kind: "heavy" | "elsewhere" = "heavy",
): string {
  const at = new Date(until).toISOString();
  const why = kind === "heavy"
    ? "is heavy or may open windows or make sound"
    : "changes a system elsewhere (a remote machine, a deployment or " +
      "installed software), and nothing being demoed may change";
  return `helm's resource coordinator: deferred. The user is giving a demo ` +
    `until ${clockTime(until)}, and \`${what}\` ${why}. ` +
    `Do not run it, nor work around this with another ` +
    `command that does the same. Do what you can without it; then call ` +
    `park_until with {"kind": "time", "at": "${at}"} and end your turn, ` +
    `saying what is left. You will be woken after the demo.`;
}

/** The note on a heavy command while the battery is low. */
export function lowBatteryNote(what: string, percent: number): string {
  return `helm: the battery is at ${percent}% and not charging. \`${what}\` ` +
    `is heavy: run it only if it is needed now, and then at low priority ` +
    `(prefix it with \`taskpolicy -b\`).`;
}
