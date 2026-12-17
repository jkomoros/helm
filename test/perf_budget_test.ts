import { assert } from "@std/assert";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { AgentHost } from "../src/host/host.ts";
import { type NewEvent, Store } from "../src/host/store.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

/**
 * What one busy session costs the host per provider event, on a long log of
 * bulky tool output: the shape that took helm to a whole core on 2026-12-16,
 * when a lookup by kind walked the session's whole log (docs/perf.md). Then
 * this cost tens of milliseconds an event; now about one. The bound is loose
 * against a slow machine, tight against a walk of the log.
 */
const BUDGET_MS_PER_EVENT = 10;
const LOG_EVENTS = 6000;
const BULK = "x".repeat(8_000);

const bus = (kind: string, native: Record<string, unknown>): NewEvent => ({
  source: "helm",
  kind,
  role: "system",
  text: null,
  toolName: null,
  toolUseId: null,
  parentToolUseId: null,
  native,
});

Deno.test("a busy session on a long log costs little CPU per event", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-perf-" });
  const path = `${dir}/helm.db`;
  const driver = new FakeDriver();
  const make = (store: Store) =>
    new AgentHost({
      store,
      drivers: [driver],
      config: {
        profiles: ["~/.claude"],
        defaultProfile: "~/.claude",
        defaultMode: "auto",
        defaultSandbox: true,
        idleReleaseMinutes: 0,
      },
      resolveRepo: (cwd) => ({ repoRoot: cwd, externalGitDir: null }),
    });
  let store = new Store(path);
  let host = make(store);
  await host.start();
  const receipt = await host.execute({
    id: "start",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd: Deno.cwd(),
    prompt: "work",
  });
  const id = receipt.sessionId!;
  // A long history: mostly tool output, as a real session's is, and bus
  // messages it was given.
  store.appendEvents(
    Array.from({ length: 200 }, (_, i) =>
      [
        [
          id,
          bus("helm.bus.received", { messageId: `m${i}`, delivery: "prompt" }),
        ],
        [id, bus("helm.bus.delivered", { messageId: `m${i}` })],
      ] as [string, NewEvent][]).flat(),
  );
  store.appendEvents(
    Array.from({ length: LOG_EVENTS }, (_, i) => [id, {
      source: "provider",
      kind: i % 3 === 0 ? "assistant" : "tool_result",
      role: i % 3 === 0 ? "assistant" : "user",
      text: i % 3 === 0 ? `step ${i}` : null,
      toolName: null,
      toolUseId: `toolu_${i}`,
      parentToolUseId: null,
      native: { type: "user", bulk: BULK, i },
    }]),
  );
  await host.stop();
  store.close();
  // As a file helm has run on a while: its statistics are those of now.
  const raw = new DatabaseSync(path);
  raw.exec("ANALYZE");
  raw.close();
  store = new Store(path);
  host = make(store);
  await host.start();
  host.subscribe(() => {});
  host.listSessions();
  host.sessionOverview(id);

  const turns = 20;
  let events = 0;
  const cpu = process.cpuUsage();
  for (let turn = 0; turn < turns; turn++) {
    const batch = [
      claudeEvents.stateChanged("running"),
      claudeEvents.assistant(`Turn ${turn}.`),
      claudeEvents.toolUse("Bash", `toolu_t${turn}`, { command: "ls" }),
      claudeEvents.toolResult(`toolu_t${turn}`, BULK),
      claudeEvents.result(`Done ${turn}.`),
      claudeEvents.stateChanged("idle"),
    ];
    for (const event of batch) {
      driver.emit(id, event);
      events++;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  const used = process.cpuUsage(cpu);
  const perEvent = (used.user + used.system) / 1000 / events;
  await host.stop();
  store.close();
  Deno.removeSync(dir, { recursive: true });
  assert(
    perEvent < BUDGET_MS_PER_EVENT,
    `${perEvent.toFixed(2)} ms of CPU per event, over ${BUDGET_MS_PER_EVENT}`,
  );
});
