/**
 * Starts helm: the agent host, then the web server in front of it.
 */

import { join } from "node:path";
import { scheduleBackups } from "./src/backup/schedule.ts";
import { loadConfig } from "./src/config.ts";
import { AcpDriver } from "./src/host/acp-driver.ts";
import { ToolSocket } from "./src/host/tool-socket.ts";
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
  checkoutOf,
  deployedCommit,
  exportCommit,
  setCurrent,
} from "./src/deploy-dir.ts";
import { AgentHost } from "./src/host/host.ts";
import { readPower } from "./src/host/quiet.ts";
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
const config = loadConfig(projectDir);
// Read before anything slow, so a commit that lands during startup is noticed.
const running = deployedCommit(codeDir) ?? headCommit(projectDir);
const version = resolveVersion(running);
// launchd starts the deploy directory's `current`, not the checkout
// (scripts/launchd.sh). Then an update restarts onto exactly what passed.
const deploys = Deno.env.get("HELM_START") === "deploy";

Deno.mkdirSync(config.dataDir, { recursive: true });
const store = new Store(join(config.dataDir, "helm.db"));
const machines = new Machines(new Enrolment(config.dataDir));
// helm's own tools for Codex and Antigravity sessions, over a Unix socket.
const toolSocket = new ToolSocket();
await toolSocket.start();
// Made once the host is: until then helm's own "deployed" is not known.
const live: { deployer?: Deployer } = {};
const host = new AgentHost({
  store,
  machines,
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
        }),
      ]
      : []),
  ],
  // Called only once pages ask, by when the deployer exists.
  liveCommit: (): string | null => live.deployer?.liveCommit() ?? null,
  config: {
    ...config,
    helmDir: projectDir,
    // Port 0 is a trial start, on a copy of a database whose sessions belong
    // to the helm that is really running.
    resumeInterrupted: config.port !== 0,
    // A trial start's copy of the database is not the human's to look at.
    suggestTemplates: config.suggestTemplates && config.port !== 0,
    // Nor are its changes the trial's to watch and announce.
    lifecycleWatch: config.port !== 0
      ? config.lifecycleWatch
      : { ...config.lifecycleWatch, max: 0 },
    // Nor does a trial start spend quota reading that copy's queue.
    claims: {
      ...config.claims,
      agents: config.claims.agents && config.port !== 0,
    },
    // Nor wakes the copy's waiting sessions, or judges their waits.
    selfPark: { ...config.selfPark, enabled: config.port !== 0 },
    // A trial start's copy never removes a worktree the live helm serves.
    reapWorktrees: config.port !== 0,
    // Nor polls GitHub for red builds.
    redCi: {
      ...config.redCi,
      enabled: config.redCi.enabled && config.port !== 0,
    },
    // Nor reads the battery.
    quiet: config.port !== 0
      ? config.quiet
      : { ...config.quiet, lowBattery: 0 },
  },
  power: readPower,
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
  changes: (from, to) => commitSubjects(projectDir, from, to),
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
        // A crash then starts the page that is live.
        setCurrent(projectDir, commit);
        return assets.replace(files, commit);
      };
    },
  },
});
live.deployer = deployer;
// A trial start of a newer version has no business looking for one itself.
const unwatch = config.port === 0 ? () => {} : watchHead(projectDir, () => {
  host.inspectCheckout();
  deployer.consider();
});

const server = serve({
  host,
  machines,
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
if (config.port !== 0) deployer.consider();

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  unwatch();
  unwatchPage();
  clearInterval(checkoutTimer);
  await deployer.stop();
  machines.close();
  await server.stop();
  await host.stop();
  await toolSocket.stop();
  store.close();
  Deno.exit(0);
}
Deno.addSignalListener("SIGINT", stop);
Deno.addSignalListener("SIGTERM", stop);
