/**
 * Replays a session's own recent provider events into it, on a copy of a
 * real database with fake providers, as a page with that session open would
 * see them: what one busy session costs the host per event. See
 * perf-harness.ts for how to copy the database; never use the live one.
 *
 *   deno run -A --cpu-prof --cpu-prof-dir=/tmp/helm-perf/prof \
 *     scripts/perf-replay.ts /tmp/helm-perf <sessionId> [events]
 */

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../src/config.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { FakeDriver } from "../test/fake-driver.ts";
import { diffOverview } from "../src/web/overview-diff.ts";

const [dataDir, sessionId, countArg] = Deno.args;
if (!dataDir || !sessionId) {
  throw new Error("usage: perf-replay.ts <dataDir> <sessionId> [events]");
}
const count = Number(countArg ?? 300);
const helmDir = Deno.env.get("HELM_DIR") ??
  fileURLToPath(new URL("..", import.meta.url));
const path = join(dataDir, "helm.db");

// The events to play, read before helm opens the file.
const raw = new DatabaseSync(path, { readOnly: true });
// A copy made before the bodies were split keeps them in events.
const split = raw.prepare("PRAGMA table_info(events)").all()
  .every((column) => column.name !== "native");
const natives = raw.prepare(
  `SELECT native FROM events${
    split ? " JOIN event_bodies ON event_bodies.id = events.body" : ""
  } WHERE session_id = ? AND source = 'provider'
   ORDER BY seq DESC LIMIT ?`,
).all(sessionId, count).map((row) => JSON.parse(String(row.native)))
  .reverse();
raw.close();

const config = loadConfig(helmDir);
const store = new Store(path);
const claude = new FakeDriver("claude");
const host = new AgentHost({
  store,
  drivers: [claude, new FakeDriver("codex")],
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

// A page: the sidebar from hello, and this session open.
JSON.stringify(host.listSessions());
host.eventsTail(sessionId, 200);
let lastOverview: object = JSON.parse(
  JSON.stringify(host.sessionOverview(sessionId)),
);
// What the overviews would have cost as diffs (`overview-diff.ts`).
let diffBytes = 0;
let bytes = 0;
const kinds = new Map<string, number>();
const sizes = new Map<string, number>();
const last = new Map<string, string>();
let repeats = 0;
const sent = (type: string, value: unknown) => {
  const json = JSON.stringify(value);
  const key = type === "session"
    ? `session:${(value as { session: { id: string } }).session.id}`
    : type;
  if (last.get(key) === json) repeats++;
  last.set(key, json);
  const size = json.length;
  bytes += size;
  sizes.set(type, (sizes.get(type) ?? 0) + size);
};
host.subscribe((notification) => {
  kinds.set(notification.type, (kinds.get(notification.type) ?? 0) + 1);
  if (notification.type === "overview") {
    if (notification.sessionIds.includes(sessionId)) {
      const overview = JSON.parse(
        JSON.stringify(host.sessionOverview(sessionId)),
      );
      sent("overview", overview);
      const diff = diffOverview(lastOverview, overview);
      if (diff) diffBytes += JSON.stringify(diff).length;
      lastOverview = overview;
    }
  } else if (
    notification.type !== "event" ||
    notification.event.sessionId === sessionId
  ) {
    sent(notification.type, notification);
  }
});

const cpu = process.cpuUsage();
const start = performance.now();
for (const native of natives) {
  claude.emit(sessionId, native);
  // Let microtasks and timers queued by the event run, as the live loop does.
  await new Promise((resolve) => setTimeout(resolve, 0));
}
const wall = performance.now() - start;
const used = process.cpuUsage(cpu);
const ms = (used.user + used.system) / 1000;
console.log(
  `${natives.length} events: wall ${wall.toFixed(0)} ms, cpu ${
    ms.toFixed(0)
  } ms, ${(ms / natives.length).toFixed(2)} ms/event, sent ${
    (bytes / 1024).toFixed(0)
  } KiB (${repeats} sends repeat the last), ${
    JSON.stringify([...kinds])
  }, KiB by type ${
    JSON.stringify(
      [...sizes].map(([type, size]) => [type, Math.round(size / 1024)]),
    )
  }, overviews as diffs ${(diffBytes / 1024).toFixed(0)} KiB`,
);
await host.stop();
store.close();
Deno.exit(0);
