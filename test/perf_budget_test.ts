import { assert, assertEquals } from "@std/assert";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { AgentHost } from "../src/host/host.ts";
import { type NewEvent, Store } from "../src/host/store.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";
import { rig, settle } from "./bus-rig.ts";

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

/**
 * What a sweep over every session costs on logs full of tool output: the
 * host's start, the sessions' list, and the bus's lookups for each, with a
 * page cache too small to hold the bodies. With the bodies in `events` this
 * read them all: about 700 ms of CPU. Split out
 * (docs/design/event-bodies.md), about 300. The bound sits between.
 */
const SWEEP_BUDGET_MS = 500;

Deno.test("a sweep of every session reads no tool output", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-perf-sweep-" });
  const path = `${dir}/helm.db`;
  let store = new Store(path);
  const sessions = 30;
  for (let s = 0; s < sessions; s++) {
    const id = `s${s}`;
    store.createSession({
      id,
      provider: "claude",
      title: id,
      cwd: dir,
      repoRoot: dir,
      profile: "~/.claude",
      mode: "auto",
      sandbox: true,
      sandboxWritePaths: [],
    });
    store.appendEvents(
      Array.from(
        { length: 300 },
        (_, i): [string, NewEvent] =>
          i % 30 === 0
            ? [
              id,
              bus("helm.bus.received", {
                messageId: `${id}-m${i}`,
                delivery: "prompt",
              }),
            ]
            : i % 30 === 1
            ? [id, bus("helm.bus.delivered", { messageId: `${id}-m${i - 1}` })]
            : [id, {
              source: "provider",
              kind: i % 3 === 0 ? "assistant" : "tool_result",
              role: i % 3 === 0 ? "assistant" : "user",
              text: i % 3 === 0 ? `step ${i}` : null,
              toolName: null,
              toolUseId: `toolu_${i}`,
              parentToolUseId: null,
              native: { type: "user", bulk: BULK, i },
            }],
      ),
    );
  }
  store.close();
  const raw = new DatabaseSync(path);
  raw.exec("ANALYZE");
  raw.close();

  store = new Store(path);
  // Too small to keep the bodies: each sweep reads what it walks.
  store.database.exec("PRAGMA cache_size = -2048");
  const driver = new FakeDriver();
  const host = new AgentHost({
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
  const cpu = process.cpuUsage();
  await host.start();
  for (let pass = 0; pass < 5; pass++) {
    host.listSessions();
    for (let s = 0; s < sessions; s++) {
      store.undeliveredBus(`s${s}`);
      store.busVetsOpen(`s${s}`);
      store.busVetAsked(`s${s}`, `s${s}-m0`);
    }
  }
  const used = process.cpuUsage(cpu);
  const ms = (used.user + used.system) / 1000;
  await host.stop();
  store.close();
  Deno.removeSync(dir, { recursive: true });
  assert(
    ms < SWEEP_BUDGET_MS,
    `${ms.toFixed(0)} ms of CPU, over ${SWEEP_BUDGET_MS}`,
  );
});

/**
 * What a family costs: an orchestrator with several children, talking over
 * the bus as a real one does (briefs down, reports up, a peer's message held
 * for the user's yes), played turn by turn on long logs. The bus looks at
 * every member of a family on each change of one of them (lineage, reports,
 * vets, the burn watch), so a cost per member that grows with its log shows
 * up here multiplied. Loose against a slow machine, tight against a walk.
 */
const FAMILY_BUDGET_MS_PER_EVENT = 10;
const CHILDREN = 5;

Deno.test("an orchestrator and its children talking over the bus cost little CPU per event", async () => {
  const { host, driver, store, clock, execute, start, spawn, finish } =
    await rig({
      bus: { unattendedTurns: 100_000, messagesPerMinute: 1000 },
    });
  const lead = await start("lead the work");
  const children: string[] = [];
  for (let i = 0; i < CHILDREN; i++) {
    children.push(await spawn(lead, { prompt: `part ${i}` }));
  }
  finish(lead, "briefed");
  for (const child of children) finish(child, "started");
  await settle();
  // The first child only reads: its word to a sibling waits on the user.
  await execute({ kind: "set-mode", sessionId: children[0], mode: "plan" });
  // Long logs, mostly tool output, the orchestrator's longest.
  for (
    const [id, length] of [lead, ...children].map((id, i) =>
      [id, i === 0 ? 3000 : 800] as const
    )
  ) {
    store.appendEvents(
      Array.from({ length }, (_, i) => [id, {
        source: "provider",
        kind: i % 3 === 0 ? "assistant" : "tool_result",
        role: i % 3 === 0 ? "assistant" : "user",
        text: i % 3 === 0 ? `step ${i}` : null,
        toolName: null,
        toolUseId: `toolu_h${i}`,
        parentToolUseId: null,
        native: { type: "user", bulk: BULK, i },
      }]),
    );
  }
  host.subscribe(() => {});
  host.listSessions();
  host.sessionOverview(lead);

  let events = 0;
  const work = async (id: string, turn: string) => {
    for (
      const event of [
        claudeEvents.stateChanged("running"),
        claudeEvents.assistant(`Working on ${turn}.`),
        claudeEvents.toolUse("Bash", `toolu_${turn}`, { command: "ls" }),
        claudeEvents.toolResult(`toolu_${turn}`, BULK),
      ]
    ) {
      driver.emit(id, event);
      events++;
      await settle();
    }
  };
  // A turn ends as the provider says so: its result, then idle.
  const end = (id: string, text: string) => {
    finish(id, text);
    driver.emit(id, claudeEvents.stateChanged("idle"));
    events += 3;
  };
  const rounds = 6;
  const cpu = process.cpuUsage();
  for (let round = 0; round < rounds; round++) {
    clock.now += 5 * 60_000;
    // The orchestrator works, then briefs each child.
    await work(lead, `lead-${round}`);
    for (const child of children) {
      const sent = await driver.tool(lead, "send_message", {
        to: child,
        text: `round ${round}: next part`,
      });
      assert(!sent.isError, sent.text);
    }
    end(lead, `briefed round ${round}`);
    await settle();
    // Each child works its brief and reports; one word between siblings is
    // held for the user, who lets it pass.
    for (const [i, child] of children.entries()) {
      await work(child, `c${i}-${round}`);
      if (i === 0) {
        const held = await driver.tool(child, "send_message", {
          to: children[1],
          text: `round ${round}: a note for you`,
        });
        assert(!held.isError, held.text);
        const vet = store.lastEventOfKind(children[1], "helm.bus.vet");
        if (vet) {
          const yes = await execute({
            kind: "vet-bus-message",
            sessionId: children[1],
            messageId: (vet.native as { messageId: string }).messageId,
            allow: true,
          });
          assert(yes.status === "succeeded", JSON.stringify(yes));
        }
      }
      end(child, `round ${round}: part ${i} done`);
      await settle();
    }
    // The orchestrator takes the reports.
    await work(lead, `lead-${round}-reports`);
    end(lead, `round ${round} reviewed`);
    await settle();
  }
  const used = process.cpuUsage(cpu);
  const perEvent = (used.user + used.system) / 1000 / events;
  console.log(
    `family: ${events} events, ${perEvent.toFixed(2)} ms of CPU per event`,
  );
  // The traffic was real: briefs given, reports taken, a word vetted.
  const reports = store.eventsOfKinds(lead, ["helm.bus.received"], 0).length;
  const vetted = store.eventsOfKinds(children[1], ["helm.bus.vetted"], 0)
    .length;
  assert(reports >= rounds * CHILDREN, `${reports} reports`);
  assertEquals(vetted, rounds);
  await host.stop();
  assert(
    perEvent < FAMILY_BUDGET_MS_PER_EVENT,
    `${
      perEvent.toFixed(2)
    } ms of CPU per event, over ${FAMILY_BUDGET_MS_PER_EVENT}`,
  );
});
