/**
 * Starts helm: the agent host, then the web server in front of it.
 */

import { join } from "node:path";
import { scheduleBackups } from "./src/backup/schedule.ts";
import { loadConfig } from "./src/config.ts";
import { ClaudeDriver } from "./src/host/claude-driver.ts";
import { CodexDriver } from "./src/host/codex-driver.ts";
import {
  commitSubjects,
  Deployer,
  isSupervised,
  preflightCheckout,
  watchHead,
} from "./src/deploy.ts";
import { AgentHost } from "./src/host/host.ts";
import { Store } from "./src/host/store.ts";
import { headCommit, resolveVersion } from "./src/version.ts";
import { loadLocalKey } from "./src/web/auth.ts";
import { bundleClient } from "./src/web/bundle.ts";
import { serve } from "./src/web/server.ts";

const projectDir = import.meta.dirname!;
const config = loadConfig(projectDir);
const version = resolveVersion(projectDir);
// Read before anything slow, so a commit that lands during startup is noticed.
const running = headCommit(projectDir);

Deno.mkdirSync(config.dataDir, { recursive: true });
const store = new Store(join(config.dataDir, "helm.db"));
const host = new AgentHost({
  store,
  drivers: [
    new ClaudeDriver({
      executable: config.claudeExecutable,
      allowBypassPermissions: config.allowBypassPermissions,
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
  ],
  config: {
    ...config,
    helmDir: projectDir,
    // Port 0 is a trial start, on a copy of a database whose sessions belong
    // to the helm that is really running.
    resumeInterrupted: config.port !== 0,
  },
});
await host.start();

const [script, styles, favicon, touchIcon] = await Promise.all([
  bundleClient(join(projectDir, "src/client/main.ts")),
  Deno.readTextFile(join(projectDir, "src/client/styles.css")),
  Deno.readTextFile(join(projectDir, "src/web/favicon.svg")),
  Deno.readFile(join(projectDir, "src/web/apple-touch-icon.png")),
]);
const deployer = new Deployer({
  host,
  running,
  supervised: isSupervised(),
  automatic: config.updateAutomatically,
  head: () => headCommit(projectDir),
  changes: (commit) =>
    running ? commitSubjects(projectDir, running, commit) : [],
  preflight: () =>
    preflightCheckout({
      projectDir,
      copyDatabase: (path) => store.copyTo(path),
    }),
  // launchd starts helm again when it exits.
  restart: () => void stop(),
});
// A trial start of a newer version has no business looking for one itself.
const unwatch = config.port === 0
  ? () => {}
  : watchHead(projectDir, () => deployer.consider());

const server = serve({
  host,
  updates: deployer,
  port: config.port,
  allowedLogins: config.allowedLogins,
  localKey: loadLocalKey(config.dataDir),
  version,
  script,
  styles,
  favicon,
  touchIcon,
});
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
  deployer.stop();
  await server.stop();
  await host.stop();
  store.close();
  Deno.exit(0);
}
Deno.addSignalListener("SIGINT", stop);
Deno.addSignalListener("SIGTERM", stop);
