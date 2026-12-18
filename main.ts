/**
 * Starts helm: the agent host, then the web server in front of it.
 */

import { join } from "node:path";
import { scheduleBackups } from "./src/backup/schedule.ts";
import { loadConfig } from "./src/config.ts";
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
  checkPage,
  commitSubjects,
  Deployer,
  describeCheckout,
  isSupervised,
  preflightCheckout,
  watchHead,
} from "./src/deploy.ts";
import {
  archiveCommit,
  becomeGood,
  checkoutOf,
  deployedCommit,
  exportCommit,
  goodDeploy,
  markGood,
  readRolledBack,
  runningCommit,
  setCurrent,
} from "./src/deploy-dir.ts";
import { AgentHost } from "./src/host/host.ts";
import { readPower, readScreenLocked } from "./src/host/power.ts";
import { caffeinate } from "./src/host/keep-awake.ts";
import { runPs } from "./src/host/load.ts";
import { Store } from "./src/host/store.ts";
import { Enrolment } from "./src/machines/enrolment.ts";
import { Machines } from "./src/machines/machines.ts";
import { headCommit, resolveVersion } from "./src/version.ts";
import { loadLocalKey } from "./src/web/auth.ts";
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
/** How long a restarted commit stays up before it counts as good. */
const HEALTHY_AFTER_MS = 10 * 60_000;
const config = loadConfig(projectDir);
// Read before anything slow, so a commit that lands during startup is noticed.
const running = runningCommit(codeDir);
const version = resolveVersion(running);
// launchd starts the deploy directory's `current`, not the checkout
// (scripts/launchd.sh). Then an update restarts onto exactly what passed.
const deploys = Deno.env.get("HELM_START") === "deploy";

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
const host = new AgentHost({
  store,
  machines,
  browser,
  drivers: [
    new ClaudeDriver({
      executable: config.claudeExecutable,
      allowBypassPermissions: config.allowBypassPermissions,
      // No session edits the checkout helm runs from.
      guardDir: projectDir,
    }),
    // Codex is offered only where its CLI is installed.
    ...(config.codexExecutable
      ? [
        new CodexDriver({
          executable: config.codexExecutable,
          allowBypassPermissions: config.allowBypassPermissions,
          tools: toolSocket,
        }),
      ]
      : []),
    // As is Antigravity.
    ...(config.antigravityExecutable
      ? [
        new AcpDriver({
          agent: ANTIGRAVITY,
          executable: config.antigravityExecutable,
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
  checkoutHead: () => headCommit(projectDir),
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
});
await host.start();
// What is out of place in this checkout is looked for now and then, and
// whenever its commit moves; the pages are told when that changes.
host.inspectCheckout();
const checkoutTimer = setInterval(
  () => host.inspectCheckout(),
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
  head: () => headCommit(projectDir),
  // A commit launchd went back from is held back until main moves past it.
  rolledBack: trial ? null : readRolledBack(projectDir),
  changes: (from, to) => commitSubjects(projectDir, from, to),
  checkout: projectDir,
  dirty: () => {
    const checkout = host.inspectCheckout();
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
        // A crash then starts the page that is live. It runs the same server
        // code as this process, so it is as good as this is; its boot.sh is
        // not taken, never having started anything.
        setCurrent(projectDir, commit);
        const deployed = deployedCommit(codeDir);
        if (deployed && goodDeploy(projectDir) === deployed) {
          markGood(projectDir, commit, { script: false });
        }
        return assets.replace(files, commit);
      };
    },
  },
});
live.deployer = deployer;
// A trial start of a newer version has no business looking for one itself.
const unwatch = trial ? () => {} : watchHead(projectDir, () => {
  host.inspectCheckout();
  deployer.consider();
});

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
  localKey: loadLocalKey(config.dataDir),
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

// Started from a copy, this commit becomes the one launchd goes back to once
// it has served its page and stayed up (docs/design/update-rollback.md).
const deployed = deployedCommit(codeDir);
if (deploys && deployed && !trial) {
  void becomeGood({
    check: () =>
      checkPage(config.port).catch((error) =>
        `The page did not answer: ${error}`
      ),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    afterMs: HEALTHY_AFTER_MS,
    good: () => {
      if (stopping) return;
      try {
        markGood(projectDir, deployed);
      } catch (error) {
        console.error("helm: marking this commit good failed", error);
      }
    },
    fail: (problem) => {
      // Already good: a slow first answer is not a reason to go down.
      if (goodDeploy(projectDir) === deployed) {
        console.error(`helm: its own page did not answer: ${problem}`);
        return;
      }
      // A start that failed: launchd counts it, and goes back after a few.
      console.error(
        `helm: ${deployed.slice(0, 7)} does not serve its page: ${problem}`,
      );
      Deno.exit(3);
    },
  });
}

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  unwatch();
  unwatchPage();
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
