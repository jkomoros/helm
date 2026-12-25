/**
 * Checks that a page's connection stays answered while helm is busy: the
 * shape that made pages drop on 2026-12-25 (docs/perf.md). An orchestrator
 * and its children all work at once, on a helm with many sessions, while an
 * update that passed its checks waits for them to finish. A page's socket,
 * held by a thread of its own so that its clock is not helm's, pings and
 * sends a command over and over, and times each answer.
 *
 * It runs a throwaway host in memory with fake providers (no agent, no
 * quota), the real server and the real updater, wired as main.ts wires them.
 *
 *   deno run -A scripts/load-check.ts [seconds] [children] [sessions]
 *
 * Exits 1 if a ping took longer than a page waits before it gives its socket
 * up (`PROBE_MS`), or the answers were slow on the whole.
 */

import { Deployer } from "../src/deploy.ts";
import { PROBE_MS } from "../src/client/connection.ts";
import { PageAssets } from "../src/web/assets.ts";
import { serve } from "../src/web/server.ts";
import { rig, settle } from "../test/bus-rig.ts";
import { claudeEvents } from "../test/fake-driver.ts";
import { tempRepo } from "../test/git-repo.ts";
import { headWatch } from "../src/version.ts";

const SECONDS = Number(Deno.args[0] ?? 10);
const CHILDREN = Number(Deno.args[1] ?? 12);
const SESSIONS = Number(Deno.args[2] ?? 250);
/** One provider event, from one of the children in turn, this often. */
const EVENT_EVERY_MS = 10;
/** The median answer must come this fast. */
const MEDIAN_BUDGET_MS = 250;

const repo = tempRepo("helm");
const { host, driver, start, spawn } = await rig({
  bus: { unattendedTurns: 100_000, messagesPerMinute: 1000 },
});

// Sessions at rest, as a helm long in use has: each is a row to report.
const resting: string[] = [];
for (let i = 0; i < SESSIONS; i++) resting.push(await start(`old work ${i}`));
for (const id of resting) {
  driver.emit(id, claudeEvents.result("done"));
}
await settle();
const lead = await start("lead the work");
const children: string[] = [];
for (let i = 0; i < CHILDREN; i++) {
  children.push(await spawn(lead, { prompt: `part ${i}` }));
}
await settle();

// The updater, as main.ts has it: the checkout's commit is what a watch of
// it last read.
const head = headWatch(repo.dir);
const state = { restarts: 0 };
const deployer: Deployer = new Deployer({
  host,
  running: "0".repeat(40),
  supervised: true,
  automatic: false,
  deploys: true,
  head: head.commit,
  changes: () => ["A change"],
  checkout: repo.dir,
  dirty: () => null,
  preflight: () => Promise.resolve(null),
  restart: () => void state.restarts++,
  relaunch: () => {},
});
const server = serve({
  host,
  updates: deployer,
  port: 0,
  allowedLogins: ["alice@example.com"],
  assets: new PageAssets({
    script: "",
    styles: "",
    favicon: "<svg></svg>",
    touchIcon: new Uint8Array(),
  }, "load-check"),
});
// An update passes its checks, and is agreed to for when helm is idle: it
// waits on the children, which never finish here.
deployer.consider();
for (let i = 0; i < 200 && !deployer.status()?.commit; i++) await settle();
const offered = deployer.status();
if (!offered || offered.problem) {
  throw new Error(`no update on offer: ${JSON.stringify(offered)}`);
}
deployer.approve(offered.commit, true, false, true);

// The page, on a thread of its own.
const page = new Worker(
  URL.createObjectURL(
    new Blob([`
    self.onmessage = ({ data }) => {
      const { base, sessionId, lead } = data;
      const socket = new WebSocket("ws://" + base + "/ws", {
        headers: {
          origin: "http://" + base,
          "tailscale-user-login": "alice@example.com",
        },
      });
      const pings = [], commands = [];
      let pingAt = 0, commandAt = 0, n = 0, timer;
      const ping = () => {
        if (pingAt) return;
        pingAt = performance.now();
        socket.send(JSON.stringify({ type: "ping" }));
      };
      const command = () => {
        if (commandAt) return;
        commandAt = performance.now();
        socket.send(JSON.stringify({ type: "command", command: {
          id: "load-" + (++n), kind: "rename", sessionId, title: "t" + n,
        } }));
      };
      socket.onopen = () => {
        socket.send(JSON.stringify({ type: "open", sessionId: lead }));
        timer = setInterval(() => { ping(); command(); }, 100);
      };
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.type === "pong" && pingAt) {
          pings.push(performance.now() - pingAt);
          pingAt = 0;
        }
        if (message.type === "receipt" && commandAt) {
          commands.push(performance.now() - commandAt);
          commandAt = 0;
        }
      };
      self.addEventListener("message", ({ data }) => {
        if (data !== "stop") return;
        clearInterval(timer);
        // One still unanswered counts for as long as it has waited.
        if (pingAt) pings.push(performance.now() - pingAt);
        if (commandAt) commands.push(performance.now() - commandAt);
        socket.close();
        self.postMessage({ pings, commands });
      });
    };
  `], { type: "text/javascript" }),
  ),
  { type: "module" },
);
page.postMessage({
  base: `127.0.0.1:${server.port}`,
  sessionId: resting[0] ?? lead,
  lead,
});
await new Promise((resolve) => setTimeout(resolve, 300));

// The load: every child at work, each call's usage moving its row.
let events = 0;
const until = performance.now() + SECONDS * 1000;
while (performance.now() < until) {
  const child = children[events % children.length];
  driver.emit(
    child,
    claudeEvents.call(`step ${events}`, {
      input: 1000 + events,
      cacheRead: 10 * events,
      cacheWrite: 0,
    }),
  );
  events++;
  await new Promise((resolve) => setTimeout(resolve, EVENT_EVERY_MS));
}

const timed = new Promise<{ pings: number[]; commands: number[] }>(
  (resolve) => (page.onmessage = ({ data }) => resolve(data)),
);
page.postMessage("stop");
const { pings, commands } = await timed;
page.terminate();

const shape = (times: number[]) => {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return {
    n: sorted.length,
    median: at(0.5),
    p95: at(0.95),
    max: sorted.at(-1) ?? 0,
  };
};
const show = (name: string, times: number[]) => {
  const { n, median, p95, max } = shape(times);
  console.log(
    `${name}: ${n} answered, median ${median.toFixed(0)} ms, ` +
      `p95 ${p95.toFixed(0)} ms, slowest ${max.toFixed(0)} ms`,
  );
};
console.log(
  `${SESSIONS} sessions at rest, ${CHILDREN} children working, an update ` +
    `waiting: ${events} provider events in ${SECONDS} s ` +
    `(${(events / SECONDS).toFixed(0)}/s; ${1000 / EVENT_EVERY_MS}/s asked)`,
);
show("ping", pings);
show("command", commands);
const dropped = pings.filter((ms) => ms > PROBE_MS).length;
console.log(
  dropped > 0
    ? `FAIL: ${dropped} ping(s) took longer than the ${PROBE_MS} ms a page ` +
      "waits before it drops its socket"
    : `no ping took longer than the ${PROBE_MS} ms a page waits`,
);
const slow = shape(pings).median > MEDIAN_BUDGET_MS ||
  shape(commands).median > MEDIAN_BUDGET_MS;
if (slow) {
  console.log(`FAIL: the median answer took over ${MEDIAN_BUDGET_MS} ms`);
}

await deployer.stop();
await server.stop();
await host.stop();
repo.remove();
Deno.exit(dropped > 0 || slow || pings.length === 0 ? 1 : 0);
