import type { CliPort } from "../src/host/cli-update.ts";
import type { InstanceIdentity } from "../src/shared/instance.ts";
import type { UpdateStatus } from "../src/web/protocol.ts";
import type { CheckRunner } from "../src/host/lifecycle.ts";
import type { SelfParkConfig } from "../src/host/waits.ts";
import { assertEquals } from "@std/assert";
import { type BusConfig, DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { AgentHost, type HostOptions } from "../src/host/host.ts";
import type {
  LifecycleChecker,
  LifecycleConfig,
} from "../src/host/lifecycle.ts";
import { PullFinder, type Runner } from "../src/host/pulls.ts";
import type { RedCiConfig } from "../src/host/red-ci.ts";
import type { IdleSweepConfig } from "../src/host/idle-sweep.ts";
import { Store } from "../src/host/store.ts";
import type { CoordinatorConfig } from "../src/host/coordinator.ts";
import type { ProviderId } from "../src/host/types.ts";
import type { Machines } from "../src/machines/machines.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

export const cwd = Deno.realPathSync(
  Deno.makeTempDirSync({ prefix: "helm-bus-" }),
);
export const beneath = `${cwd}/beneath`;
Deno.mkdirSync(beneath);
export const elsewhere = Deno.realPathSync(
  Deno.makeTempDirSync({ prefix: "helm-bus-other-" }),
);
/** Two linked worktrees of the rig's repository, as git would lay them out. */
export const worktrees = ["old", "new"].map((name) => {
  const dir = Deno.realPathSync(
    Deno.makeTempDirSync({ prefix: `helm-bus-wt-${name}-` }),
  );
  Deno.writeTextFileSync(`${dir}/.git`, `gitdir: ${cwd}/.git/worktrees/x\n`);
  return dir;
});
globalThis.addEventListener("unload", () => {
  for (const dir of worktrees) Deno.removeSync(dir, { recursive: true });
  Deno.removeSync(cwd, { recursive: true });
  Deno.removeSync(elsewhere);
});

export interface Options {
  store?: Store;
  /** Whether the machine has a network. Left out, unknown. */
  online?: () => boolean | null;
  /** This helm's name, mark and colour from the config. */
  instance?: InstanceIdentity;
  bus?: Partial<BusConfig>;
  sandbox?: boolean;
  resume?: boolean;
  /** A trial start of new code (`trial` in `HostConfig`). */
  trial?: boolean;
  /** The worktrees the repository lists, read afresh at each asking. */
  linkedWorktrees?: () => string[];
  helmDir?: string;
  /** Where worktrees helm makes go, when the repository has none yet. */
  worktreesRoot?: string;
  /** Providers offered beside Claude, each with a driver of its own. */
  providers?: ProviderId[];
  /** What a linked worktree holds uncommitted. Left out, nothing anywhere. */
  worktreeChanges?: (dir: string) => { root: string; files: string[] } | null;
  /** Runs git and gh for landing and pull requests. Left out, for real. */
  run?: Runner;
  /** The lifecycle's checks after landing, and what runs them. */
  lifecycle?: LifecycleConfig;
  checker?: LifecycleChecker;
  liveCommit?: () => string | null;
  checkoutHead?: () => string | null;
  updateStatus?: () => UpdateStatus | null;
  /** Sessions' own waits and their judge. */
  selfPark?: SelfParkConfig;
  /** Runs the commands waits were approved with. */
  waitCheck?: CheckRunner;
  /** The resource coordinator. Left out, off. */
  coordinator?: CoordinatorConfig;
  /** The lifecycle watch's bounds. Left out, the default. */
  lifecycleWatch?: { max: number; tellAgent: boolean };
  /** The red CI watch. Left out, off. */
  redCi?: RedCiConfig;
  /** The idle sweep. Left out, off. */
  idleSweep?: IdleSweepConfig;
  /** Claude's profiles. Left out, `~/.claude` alone. */
  profiles?: string[];
  /** The user's other machines. Left out, none. */
  machines?: Machines;
  /** A fake `ps` and signal sender for the load watch and quiet's hold. */
  load?: {
    ps: () => Promise<string>;
    pid: number;
    signal: (pid: number, signal: "SIGSTOP" | "SIGCONT") => void;
  };
  /** Looks at the providers' binaries and updates them. Left out, none. */
  cli?: CliPort;
  /** helm.config.json for `propose_config_change`. Left out, refused. */
  configChange?: HostOptions["configChange"];
  /** Per-repository settings, as the config's `repos`. */
  repos?: Record<string, { worktree?: boolean; kind?: "code" | "notes" }>;
  /** helm's browser. Left out, none. */
  browser?: HostOptions["browser"];
  /** Where files attached to messages are kept; left out, none are. */
  dataDir?: string;
  /** How a new session's id is made; left out, `id-1`, `id-2` and on. */
  newId?: () => string;
}

export async function rig(options: Options = {}) {
  const clock = { now: Date.parse("2026-01-01T00:00:00Z") };
  const store = options.store ??
    new Store(":memory:", () => new Date(clock.now));
  const driver = new FakeDriver();
  const others = new Map(
    (options.providers ?? []).map((id) => [id, new FakeDriver(id)]),
  );
  let next = store.listSessions().length * 100;
  const host = new AgentHost({
    store,
    drivers: [driver, ...others.values()],
    config: {
      profiles: options.profiles ?? ["~/.claude"],
      defaultProfile: options.profiles?.[0] ?? "~/.claude",
      defaultMode: "auto",
      defaultSandbox: options.sandbox ?? true,
      idleReleaseMinutes: 0,
      resumeInterrupted: options.resume ?? false,
      ...(options.trial ? { trial: true } : {}),
      // The ask gate starts a turn of helm's own: on only where a test asks.
      bus: { ...DEFAULT_BUS_CONFIG, askGate: false, ...options.bus },
      ...(options.helmDir ? { helmDir: options.helmDir } : {}),
      ...(options.dataDir ? { dataDir: options.dataDir } : {}),
      ...(options.coordinator ? { coordinator: options.coordinator } : {}),
      ...(options.selfPark ? { selfPark: options.selfPark } : {}),
      ...(options.lifecycle ? { lifecycle: options.lifecycle } : {}),
      ...(options.lifecycleWatch
        ? { lifecycleWatch: options.lifecycleWatch }
        : {}),
      ...(options.redCi ? { redCi: options.redCi } : {}),
      ...(options.instance ? { instance: options.instance } : {}),
      ...(options.idleSweep ? { idleSweep: options.idleSweep } : {}),
      ...(options.repos ? { repos: options.repos } : {}),
      ...(options.worktreesRoot
        ? { worktreesRoot: options.worktreesRoot }
        : {}),
    },
    newId: options.newId ?? (() => `id-${++next}`),
    resolveRepo: (dir) =>
      worktrees.includes(dir)
        ? { repoRoot: cwd, externalGitDir: `${cwd}/.git` }
        : { repoRoot: dir.startsWith(cwd) ? cwd : dir, externalGitDir: null },
    linkedWorktrees: options.linkedWorktrees ?? (() => []),
    worktreeChanges: options.worktreeChanges ?? (() => null),
    now: () => clock.now,
    online: options.online ?? (() => null),
    ...(options.run
      ? {
        run: options.run,
        pulls: new PullFinder(options.run, () => clock.now),
      }
      : {}),
    ...(options.checker ? { lifecycle: options.checker } : {}),
    ...(options.liveCommit ? { liveCommit: options.liveCommit } : {}),
    ...(options.checkoutHead ? { checkoutHead: options.checkoutHead } : {}),
    ...(options.updateStatus ? { updateStatus: options.updateStatus } : {}),
    ...(options.waitCheck ? { waitCheck: options.waitCheck } : {}),
    ...(options.machines ? { machines: options.machines } : {}),
    ...(options.load ? { load: options.load } : {}),
    ...(options.cli ? { cli: options.cli } : {}),
    ...(options.configChange ? { configChange: options.configChange } : {}),
    ...(options.browser ? { browser: options.browser } : {}),
  });
  await host.start();
  // Unlike across rigs on one store: a receipt answers a repeated command id.
  let commands = next;
  const execute = (command: Record<string, unknown>) =>
    host.execute(
      { id: `c-${++commands}`, issuedBy: "alice", ...command } as never,
    );
  return {
    host,
    driver,
    /** The driver of a provider offered beside Claude. */
    other: (id: ProviderId) => others.get(id)!,
    store,
    clock,
    execute,
    async start(prompt = "lead the work") {
      const receipt = await execute({
        kind: "start",
        trustDirectory: true,
        cwd,
        prompt,
      });
      assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
      return receipt.sessionId!;
    },
    /** Spawns a child of `parent` and returns its id. */
    async spawn(parent: string, args: Record<string, unknown> = {}) {
      const before = new Set(store.listSessions().map((s) => s.id));
      const outcome = await driver.tool(parent, "spawn_session", {
        prompt: "do the part",
        ...args,
      });
      assertEquals(outcome.isError, false, outcome.text);
      return store.listSessions().find((s) => !before.has(s.id))!.id;
    },
    /** A session's turn ends with `text`. */
    finish(id: string, text: string) {
      driver.emit(id, claudeEvents.assistant(text));
      driver.emit(id, claudeEvents.result(text));
    },
    kinds: (id: string) => host.eventsAfter(id, 0).map((e) => e.kind),
  };
}

/**
 * Waits for what takes real time, such as git making a worktree for a
 * session helm starts by itself: until `done`, or fails after `ms`.
 */
export async function until(done: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Lets queued deliveries run. */
export async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

export const status = (host: AgentHost, id: string) =>
  host.listSessions().find((s) => s.id === id)!.status;
