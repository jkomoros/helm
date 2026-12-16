/**
 * Starts helm: the agent host, then the web server in front of it.
 */

import { join } from "node:path";
import { scheduleBackups } from "./src/backup/schedule.ts";
import { loadConfig } from "./src/config.ts";
import { AcpDriver } from "./src/host/acp-driver.ts";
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
import { AgentHost } from "./src/host/host.ts";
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

const projectDir = import.meta.dirname!;
const CHECKOUT_INTERVAL_MS = 15_000;
const config = loadConfig(projectDir);
const version = resolveVersion(projectDir);
// Read before anything slow, so a commit that lands during startup is noticed.
const running = headCommit(projectDir);

Deno.mkdirSync(config.dataDir, { recursive: true });
const store = new Store(join(config.dataDir, "helm.db"));
const machines = new Machines(new Enrolment(config.dataDir));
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
        }),
      ]
      : []),
    // As is Antigravity.
    ...(config.antigravityExecutable
      ? [
        new AcpDriver({
          agent: ANTIGRAVITY,
          executable: config.antigravityExecutable,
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
    // Nor does a trial start spend quota reading that copy's queue.
    claims: {
      ...config.claims,
      agents: config.claims.agents && config.port !== 0,
    },
  },
});
await host.start();
// What is out of place in this checkout is looked for now and then, and
// whenever its commit moves; the pages are told when that changes.
host.inspectCheckout();
const checkoutTimer = setInterval(
  () => host.inspectCheckout(),
  CHECKOUT_INTERVAL_MS,
);

const assets = new PageAssets(await buildPage(projectDir), version);
const deployer: Deployer = new Deployer({
  host,
  running,
  supervised: isSupervised(),
  automatic: config.updateAutomatically,
  head: () => headCommit(projectDir),
  changes: (from, to) => commitSubjects(projectDir, from, to),
  dirty: () => {
    const checkout = host.inspectCheckout();
    return checkout && describeCheckout(checkout);
  },
  preflight: () =>
    preflightCheckout({
      projectDir,
      copyDatabase: (path) => store.copyTo(path),
    }),
  // launchd starts helm again when it exits.
  restart: () => void stop(),
  // An update to the page alone is served from this process, unrestarted.
  page: {
    only: async (from, to) =>
      pageOnly(
        await changedFiles(projectDir, from, to),
        await serverModules(projectDir),
      ),
    preflight: () => checkCheckout(projectDir),
    build: async () => {
      const files = await buildPage(projectDir);
      return () => assets.replace(files, headCommit(projectDir));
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
  ? watchPage(projectDir, assets, () => headCommit(projectDir))
  : () => {};
console.log("helm: open it on this machine with `deno task open`.");
if (config.allowedLogins.length === 0) {
  console.log(
    "helm: no allowedLogins configured, so only this machine can use it.",
  );
}
if (config.backupRemote) {
  scheduleBackups(projectDir, config.backupIntervalMinutes);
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
  deployer.stop();
  machines.close();
  await server.stop();
  await host.stop();
  store.close();
  Deno.exit(0);
}
Deno.addSignalListener("SIGINT", stop);
Deno.addSignalListener("SIGTERM", stop);
