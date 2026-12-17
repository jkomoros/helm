/**
 * Serves the page from a host on a copy of a real database, with fake
 * providers: for profiling the page in a browser without the live helm, its
 * data or any quota. See perf-harness.ts for how to copy the database.
 *
 *   deno run -A scripts/perf-serve.ts /tmp/helm-perf [port]
 *
 * prints the address to open, local key included.
 */

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "../test/fake-driver.ts";

const dataDir = Deno.args[0];
const port = Number(Deno.args[1] ?? 4799);
if (!dataDir) throw new Error("usage: perf-serve.ts <dataDir> [port]");
const helmDir = Deno.env.get("HELM_DIR") ??
  fileURLToPath(new URL("..", import.meta.url));
const codeDir = join(import.meta.dirname!, "..");

const config = loadConfig(helmDir);
const store = new Store(join(dataDir, "helm.db"));
const host = new AgentHost({
  store,
  drivers: [new FakeDriver("claude"), new FakeDriver("codex")],
  config: {
    ...config,
    dataDir,
    helmDir,
    resumeInterrupted: false,
    suggestTemplates: false,
    lifecycleWatch: { ...config.lifecycleWatch, max: 0 },
    claims: { ...config.claims, agents: false },
    selfPark: { ...config.selfPark, enabled: false },
    reapWorktrees: false,
    redCi: { ...config.redCi, enabled: false },
  },
});
await host.start();
serve({
  host,
  port,
  allowedLogins: [],
  localKey: loadLocalKey(dataDir),
  assets: new PageAssets(await buildPage(codeDir), "perf"),
});
console.log(`http://127.0.0.1:${port}/#key=${loadLocalKey(dataDir)}`);
