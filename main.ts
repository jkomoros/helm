/**
 * Starts helm: the agent host, then the web server in front of it.
 */

import { join } from "node:path";
import { scheduleBackups } from "./src/backup/schedule.ts";
import {
  codexPlaces,
  configPath,
  loadConfig,
  usualPlaces,
} from "./src/config.ts";
import { configFingerprint, watchConfig } from "./src/config-watch.ts";
import { AcpDriver } from "./src/host/acp-driver.ts";
import { ToolSocket } from "./src/host/tool-socket.ts";
import { Keeper } from "./src/keeper/client.ts";
import { Browser } from "./src/browser/browser.ts";
import { ANTIGRAVITY } from "./src/host/antigravity.ts";
import { ClaudeDriver } from "./src/host/claude-driver.ts";
import { CodexDriver } from "./src/host/codex-driver.ts";
import {
  changedFiles,
  checkCheckout,
  commitSubjects,
  Deployer,
  describeCheckout,
  isSupervised,
  preflightCheckout,
  watchHead,
} from "./src/deploy.ts";
import {
  archiveCommit,
  checkoutOf,
  deployedCommit,
  exportCommit,
  runningCommit,
  setCurrent,
} from "./src/deploy-dir.ts";
import { cliPort, newestBinary } from "./src/host/cli-update.ts";
import { AgentHost } from "./src/host/host.ts";
import { Upstream, type UpstreamStatus } from "./src/upstream.ts";
import { readPower, readScreenLocked } from "./src/host/power.ts";
import { caffeinate } from "./src/host/keep-awake.ts";
import { runPs } from "./src/host/load.ts";
import { watchLoop } from "./src/host/loop-watch.ts";
import { Store } from "./src/host/store.ts";
import { Enrolment } from "./src/machines/enrolment.ts";
import { Machines } from "./src/machines/machines.ts";
import { headCommit, headWatch, resolveVersion } from "./src/version.ts";
import { loadLocalKey } from "./src/web/auth.ts";
import { predatesConfinement, TokenStore } from "./src/web/tokens.ts";
import {
  buildPage,
  PageAssets,
  pageOnly,
  serverModules,
  watchPage,
} from "./src/web/assets.ts";
import { serve } from "./src/web/server.ts";

// The code this process runs: helm's checkout, or a copy of one commit in its
// deploy directory (docs/deploy-dir.md). Everything else (the config, the
// data, the guard, the commits landed) is the checkout's.
const codeDir = import.meta.dirname!;
const projectDir = checkoutOf(codeDir);
const CHECKOUT_INTERVAL_MS = 15_000;
const config = loadConfig(projectDir);
// What it was as this process read it, to notice a change helm would apply
// only by restarting.
const configStarted = configFingerprint(configPath(projectDir));
// Read before anything slow, so a commit that lands during startup is noticed.
const running = runningCommit(codeDir);
const version = resolveVersion(running);
// launchd starts the deploy directory's `current`, not the checkout
// (scripts/launchd.sh). Then an update restarts onto exactly what passed.
const deploys = Deno.env.get("HELM_START") === "deploy";
// The checkout's commit, kept to hand: it is asked for on every session's
// notification, and running git for each asking stopped everything else
// (`headWatch`). Read again when the checkout moves, and on a timer behind
// that in case the watch missed it.
const head = headWatch(projectDir);

// Whatever holds the event loop holds every page: the log says when, and
// what, if it is known (`loop-watch.ts`).
const unwatchLoop = watchLoop();
Deno.mkdirSync(config.dataDir, { recursive: true });
const store = new Store(join(config.dataDir, "helm.db"));
const enrolment = new Enrolment(config.dataDir);
const machines = new Machines(enrolment);
// Started only when a session first uses it; a trial start has none.
const browser = config.browser.enabled && config.port !== 0
  ? new Browser(config.browser)
  : undefined;
// A trial start of new code (`preflightCheckout` in `deploy.ts`).
const trial = config.port === 0;
// helm's own tools for Codex and Antigravity sessions, over a loopback
// socket. On the port the last helm had, so that the processes the keeper
// kept find it again.
const toolSocket = new ToolSocket();
const toolPortFile = join(config.dataDir, "tools.port");
await toolSocket.start(trial ? 0 : readPort(toolPortFile));
if (!trial) Deno.writeTextFileSync(toolPortFile, String(toolSocket.port));
// Runs agent processes so that they outlive a restart (docs/keeper.md).
// Never for a trial start: what it keeps is the running helm's.
const keeper = config.keeper && !trial ? new Keeper(config.dataDir) : undefined;
// Made once the host is: until then helm's own "deployed" is not known.
const live: { deployer?: Deployer } = {};
// Fetches origin's main and fast-forwards a clean checkout onto it, so an
// install where no session lands anything still sees what landed elsewhere.
// A trial start leaves that to the helm that is running.
const upstream: Upstream | null = !trial && config.upstreamCheckSeconds > 0
  ? new Upstream({
    dir: projectDir,
    held: (): boolean => {
      const quiet = host.quiet();
      return quiet.demo || quiet.lowBattery;
    },
  })
  : null;
// Each provider's CLI: the one the config names, else the newest installed.
const [claudeExecutable, codexExecutable, antigravityExecutable] = await Promise
  .all([
    config.claudeExecutable ?? newestBinary(usualPlaces("claude")),
    config.codexExecutable ?? newestBinary(codexPlaces()),
    config.antigravityExecutable ?? newestBinary(usualPlaces("agy")),
  ]);
const host = new AgentHost({
  store,
  machines,
  browser,
  drivers: [
    new ClaudeDriver({
      executable: claudeExecutable ?? "claude",
      allowBypassPermissions: config.allowBypassPermissions,
      // No session edits the checkout helm runs from.
      guardDir: projectDir,
    }),
    // Codex is offered only where its CLI is installed.
    ...(codexExecutable
      ? [
        new CodexDriver({
          executable: codexExecutable,
          allowBypassPermissions: config.allowBypassPermissions,
          tools: toolSocket,
        }),
      ]
      : []),
    // As is Antigravity.
    ...(antigravityExecutable
      ? [
        new AcpDriver({
          agent: ANTIGRAVITY,
          executable: antigravityExecutable,
          tools: toolSocket,
          keeper,
        }),
      ]
      : []),
  ],
  // Called only once pages ask, by when the deployer exists.
  liveCommit: (): string | null => live.deployer?.liveCommit() ?? null,
  liveOffer: () => live.deployer?.status() ?? null,
  updateStatus: () => live.deployer?.status() ?? null,
  deployCheck: () => live.deployer?.checkUnderway() ?? null,
  checkoutHead: head.commit,
  // Each provider's binary, looked at for a version too old or updated
  // under helm; its own update command run on the user's tap.
  cli: cliPort({
    claude: claudeExecutable ?? "claude",
    codex: codexExecutable,
    antigravity: antigravityExecutable,
  }),
  upstream: (): UpstreamStatus | null => upstream?.status() ?? null,
  lookUpstream: (): void => void upstream?.nudge(),
  config: {
    ...config,
    helmDir: projectDir,
    // Port 0 is a trial start, on a copy of a database whose sessions belong
    // to the helm that is really running: it serves pages and does nothing
    // else (`trial` in `HostConfig`).
    trial,
    resumeInterrupted: !trial,
  },
  power: readPower,
  keepAwake: {
    hold: (display) => caffeinate(Deno.pid, display),
    locked: readScreenLocked,
  },
  load: { ps: runPs, pid: Deno.pid },
  // Agents propose changes to the config; the user's Apply writes them,
  // backed up into the data directory, never beside the config.
  configChange: {
    file: configPath(projectDir),
    backupDir: join(config.dataDir, "config-backups"),
    baseDir: projectDir,
    restart: (now) =>
      live.deployer?.restartForConfig(now) ?? "helm is still starting",
  },
});
await host.start();
// What is out of place in this checkout is looked for now and then, and
// whenever its commit moves; the pages are told when that changes.
// Neither holds the event loop while git runs.
host.lookAtCheckout();
const checkoutTimer = setInterval(
  async () => {
    const before = head.commit();
    // A move the watch missed is still acted on.
    if (await head.refresh() !== before) live.deployer?.consider();
    host.lookAtCheckout();
  },
  CHECKOUT_INTERVAL_MS,
);

const assets = new PageAssets(await buildPage(codeDir), version);
// A commit's copy, made once; the copies running are never pruned.
const copy = (commit: string, signal?: AbortSignal) =>
  exportCommit(projectDir, commit, {
    keep: [deployedCommit(codeDir), live.deployer?.liveCommit() ?? null],
    signal,
  });
const deployer: Deployer = new Deployer({
  host,
  running,
  supervised: isSupervised(),
  automatic: config.updateAutomatically,
  deploys,
  head: head.commit,
  headNow: () => headCommit(projectDir),
  changes: (from, to) => commitSubjects(projectDir, from, to),
  checkout: projectDir,
  dirty: async () => {
    const checkout = await host.lookAtCheckout();
    return checkout && describeCheckout(checkout);
  },
  preflight: async (commit, signal) =>
    preflightCheckout({
      projectDir: await copy(commit, signal),
      checkout: projectDir,
      copyDatabase: (path) => store.copyTo(path),
      signal,
    }),
  // launchd starts helm again when it exits, on `current`.
  // A demo or a low battery holds updates: no tests, no restart.
  held: () => {
    const quiet = host.quiet();
    return quiet.demo || quiet.lowBattery;
  },
  // While a restart waits on turns to end, no new one starts by itself.
  drain: (on) => host.setDraining(on),
  // Antigravity's turns run on under the keeper: a restart costs them nothing.
  survives: (session) =>
    keeper !== undefined && session.provider === "antigravity",
  restart: (commit) => {
    setCurrent(projectDir, commit);
    void stop();
  },
  // launchd starts `current` again, which is what runs now.
  relaunch: () => void stop(),
  // An update to the page alone is served from this process, unrestarted.
  page: {
    only: async (from, to) =>
      pageOnly(
        await changedFiles(projectDir, from, to),
        await serverModules(await copy(to)),
      ),
    preflight: async (commit, signal) =>
      checkCheckout(await copy(commit, signal), signal),
    build: async (commit) => {
      const files = await buildPage(await copy(commit));
      return () => {
        // A crash then starts the page that is live.
        setCurrent(projectDir, commit);
        return assets.replace(files, commit);
      };
    },
  },
});
live.deployer = deployer;
// A trial start of a newer version has no business looking for one itself.
const unwatch = trial ? () => {} : watchHead(projectDir, async () => {
  await head.refresh();
  host.lookAtCheckout();
  deployer.consider();
});
// A change to the config is offered as a restart, never reloaded in place.
const unwatchConfig = trial ? () => {} : watchConfig(
  configPath(projectDir),
  configStarted,
  () => loadConfig(projectDir),
  (state) => deployer.configChanged(state.changed, state.error),
);
// A fast-forward moves the checkout, which `watchHead` hears; what it found
// out about origin goes to the checkout's banner.
upstream?.subscribe(() => void host.lookAtCheckout());
const stopUpstream = upstream?.start(config.upstreamCheckSeconds * 1000) ??
  (() => {});

const tokens = new TokenStore(config.dataDir);
// A token minted before tokens were confined to directories started
// sessions anywhere and now starts none: say so, with what mends it.
for (const token of tokens.list().filter(predatesConfinement)) {
  console.warn(
    `helm: API token ${token.id} ("${token.name}") was minted before tokens ` +
      `were confined to directories, and can no longer start or move a ` +
      `session. Name its directories: \`deno task token confine ${token.id} ` +
      `--dir <path>\` (docs/api-tokens.md).`,
  );
}
const server = serve({
  host,
  machines: {
    authenticate: (name, key) => machines.authenticate(name, key),
    attach: (name, socket) => machines.attach(name, socket),
    enrol: (code) => enrolment.enrol(code),
    source: () => archiveCommit(projectDir, running),
  },
  updates: deployer,
  port: config.port,
  allowedLogins: config.allowedLogins,
  allowedOrigins: config.allowedOrigins,
  localKey: loadLocalKey(config.dataDir),
  tokens,
  assets,
});
// `deno task dev`: the process restarts on a change to its own code, and
// the page is rebuilt in place on a change to the page's.
const unwatchPage = Deno.args.includes("--dev")
  ? watchPage(codeDir, assets, () => headCommit(codeDir))
  : () => {};
console.log("helm: open it on this machine with `deno task open`.");
if (config.allowedLogins.length === 0) {
  console.log(
    "helm: no allowedLogins configured, so only this machine can use it.",
  );
}
if (config.backupRemote) {
  scheduleBackups(projectDir, config.backupIntervalMinutes, () => {
    const quiet = host.quiet();
    return quiet.demo || quiet.lowBattery;
  });
}

// One may have landed while this was starting.
if (!trial) deployer.consider();

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  unwatch();
  unwatchConfig();
  stopUpstream();
  unwatchPage();
  unwatchLoop();
  clearInterval(checkoutTimer);
  await deployer.stop();
  machines.close();
  await browser?.close();
  await server.stop();
  await host.stop();
  await toolSocket.stop();
  store.close();
  Deno.exit(0);
}
Deno.addSignalListener("SIGINT", stop);
Deno.addSignalListener("SIGTERM", stop);

/** A port written down by an earlier helm, or 0 for any. */
function readPort(path: string): number {
  try {
    const port = Number(Deno.readTextFileSync(path).trim());
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : 0;
  } catch {
    return 0;
  }
}
