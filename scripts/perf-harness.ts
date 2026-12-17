/**
 * Profiles helm's host on a copy of a real database, with fake providers, so
 * no agent runs and no quota is spent. Never point it at the live data
 * directory: copy the database first, read-only, with
 *
 *   sqlite3 "file:<helm>/data/helm.db?mode=ro" ".backup /tmp/helm-perf/helm.db"
 *
 * then
 *
 *   deno run -A --cpu-prof --cpu-prof-dir=/tmp/helm-perf/prof \
 *     scripts/perf-harness.ts /tmp/helm-perf [idleSeconds]
 *
 * It times what a page asks for when it connects and switches sessions, then
 * leaves the host idle for `idleSeconds` and reports the CPU it burnt.
 */

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { loadConfig } from "../src/config.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { FakeDriver } from "../test/fake-driver.ts";

const dataDir = Deno.args[0];
const idleSeconds = Number(Deno.args[1] ?? 30);
if (!dataDir) throw new Error("usage: perf-harness.ts <dataDir> [idleSeconds]");
const helmDir = Deno.env.get("HELM_DIR") ??
  fileURLToPath(new URL("..", import.meta.url));

const time = <T>(label: string, run: () => T): T => {
  const start = performance.now();
  const result = run();
  console.log(`${label}: ${(performance.now() - start).toFixed(1)} ms`);
  return result;
};
const timeAsync = async <T>(label: string, run: () => Promise<T>) => {
  const start = performance.now();
  const result = await run();
  console.log(`${label}: ${(performance.now() - start).toFixed(1)} ms`);
  return result;
};

const config = loadConfig(helmDir);
const store = time("open store", () => new Store(join(dataDir, "helm.db")));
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
await timeAsync("host.start", () => host.start());

let notifications = 0;
const kinds = new Map<string, number>();
host.subscribe((notification) => {
  notifications++;
  kinds.set(notification.type, (kinds.get(notification.type) ?? 0) + 1);
});

const sessions = time("listSessions", () => host.listSessions());
console.log(`sessions listed: ${sessions.length}`);
time("hello payload", () =>
  JSON.stringify({
    description: host.describe(),
    sessions: host.listSessions(),
    held: host.pendingHeldActs(),
    panels: host.openPanels(),
    limits: host.limits(),
    claims: host.claimsSummary(),
  }).length);

// A switch to each live session, as the page does it.
const live = sessions.filter((session) => !session.archived).slice(0, 30);
const per: { id: string; ms: number }[] = [];
const switchStart = performance.now();
for (const session of live) {
  const start = performance.now();
  host.eventsTail(session.id, 200);
  host.sessionOverview(session.id);
  per.push({ id: session.id, ms: performance.now() - start });
}
console.log(
  `switch (eventsTail+overview) x${live.length}: ${
    (performance.now() - switchStart).toFixed(1)
  } ms; slowest ${
    per.sort((a, b) => b.ms - a.ms).slice(0, 5).map((p) =>
      `${p.id.slice(0, 8)}=${p.ms.toFixed(0)}`
    ).join(", ")
  }`,
);
const detailsStart = performance.now();
for (const session of live.slice(0, 10)) {
  await host.sessionDetails(session.id, false).catch(() => null);
}
console.log(
  `sessionDetails x${Math.min(10, live.length)}: ${
    (performance.now() - detailsStart).toFixed(1)
  } ms`,
);

const cpuStart = process.cpuUsage();
const wallStart = performance.now();
await new Promise((resolve) => setTimeout(resolve, idleSeconds * 1000));
const wall = performance.now() - wallStart;
{
  const end = process.cpuUsage(cpuStart);
  const cpu = (end.user + end.system) / 1000;
  console.log(
    `idle ${idleSeconds}s: cpu ${cpu.toFixed(0)} ms (${
      (100 * cpu / wall).toFixed(1)
    }%), notifications ${notifications} ${JSON.stringify([...kinds])}`,
  );
}
await host.stop();
store.close();
Deno.exit(0);
