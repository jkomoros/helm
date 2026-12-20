import { assert, assertEquals } from "@std/assert";
import {
  Indicator,
  type IndicatorChild,
  type IndicatorConfig,
  indicatorEvents,
  type IndicatorInput,
  indicatorKey,
  indicatorState,
  noticeSeqs,
} from "../src/host/indicator.ts";
import { indicatorConfig } from "../src/config.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { Command, SessionRecord } from "../src/host/types.ts";
import type { UpdateStatus } from "../src/web/protocol.ts";
import { FakeDriver } from "./fake-driver.ts";
import { tempRepo } from "./git-repo.ts";

const NOW = Date.parse("2026-01-05T12:00:00Z");

function session(over: Partial<SessionRecord>): SessionRecord {
  return {
    id: "s1",
    archived: false,
    status: "idle",
    parked: false,
    role: null,
    asks: false,
    ...over,
  } as SessionRecord;
}

function input(over: Partial<IndicatorInput> = {}): IndicatorInput {
  return {
    sessions: [],
    held: [],
    update: null,
    draining: false,
    quiet: { demo: null, lowBattery: null } as IndicatorInput["quiet"],
    redCi: null,
    limits: [],
    spareRuns: [],
    keepAwake: null,
    now: NOW,
    ...over,
  };
}

const offered = {
  commit: "abc",
  problem: null,
  changes: [],
  approved: false,
  waitingFor: [],
  canRestart: true,
} as unknown as UpdateStatus;

Deno.test("the picture counts sessions by status, parked apart, and what waits on the user", () => {
  const state = indicatorState(input({
    sessions: [
      session({ id: "a", status: "working" }),
      session({ id: "b", status: "working" }),
      session({
        id: "c",
        status: "idle",
        asks: true,
        updatedAt: "2026-01-05T11:00:00.000Z",
      }),
      session({
        id: "d",
        status: "idle",
        asks: true,
        awaits: { kind: "pitch" } as SessionRecord["awaits"],
      }),
      session({ id: "e", status: "idle", parked: true, asks: true }),
      session({ id: "f", status: "working", archived: true }),
      session({ id: "g", status: "working", role: "claims" }),
    ],
    held: [
      {
        id: "h1",
        sessionId: "a",
        createdAt: "2026-01-05T11:30:00.000Z",
      } as IndicatorInput["held"][number],
    ],
    limits: [
      {
        profile: "~/.claude",
        window: "five_hour",
        status: "allowed",
        utilization: 0.42,
        resetsAt: null,
        updatedAt: "",
      },
      {
        profile: "~/.codex",
        window: "seven_day",
        status: "allowed",
        utilization: null,
        resetsAt: null,
        updatedAt: "",
      },
    ],
    update: offered,
  }));
  assertEquals(state.sessions, {
    working: 2,
    listening: 0,
    idle: 2,
    waiting: 0,
    error: 0,
    parked: 1,
  });
  assertEquals(state.needsYou, {
    count: 3,
    asks: 1,
    held: 1,
    decisions: 1,
    ciFailed: 0,
    oldestAt: "2026-01-05T11:00:00.000Z",
    newestAt: "2026-01-05T11:30:00.000Z",
  });
  assertEquals(state.quota, [
    { profile: "~/.claude", window: "five_hour", used: 0.42 },
  ]);
  assertEquals(state.quotaMax, 0.42);
  assertEquals(state.update, "offered");
});

Deno.test("the update stage: restarting, then draining, win over the offer", () => {
  assertEquals(indicatorState(input()).update, "none");
  assertEquals(
    indicatorState(input({ update: { ...offered, approved: true } })).update,
    "accepted",
  );
  assertEquals(
    indicatorState(input({ update: { ...offered, problem: "lint" } })).update,
    "none",
  );
  assertEquals(
    indicatorState(input({ update: offered, draining: true })).update,
    "draining",
  );
  assertEquals(
    indicatorState(input({ update: { ...offered, restarting: true } }))
      .update,
    "restarting",
  );
});

Deno.test("events come from comparing pictures, and a notice is told once", () => {
  const before = indicatorState(input());
  const notice = {
    seq: 7,
    text: "Change landed: #12",
    stage: "landed",
    failed: false,
  };
  const sessions = [
    session({ id: "a", status: "idle", asks: true, lifecycle: notice }),
  ];
  const after = indicatorState(input({
    sessions,
    update: offered,
    redCi: {
      cards: [{ repo: "acme/app", state: "red" }],
      off: [],
    } as unknown as IndicatorInput["redCi"],
  }));
  const names = (events: { name: string }[]) => events.map((e) => e.name);
  const events = indicatorEvents(before, after, {
    before: new Map(),
    sessions,
  }, NOW);
  assertEquals(names(events), [
    "needs-you",
    "landed",
    "red-main",
    "update-offered",
  ]);
  assertEquals(events[1].text, "Change landed: #12");
  // A later stage of the same change ships; a notice already seen is not
  // told again; main going green is.
  const deployed = [
    session({
      id: "a",
      status: "idle",
      asks: true,
      lifecycle: { ...notice, seq: 8, stage: "deployed" },
    }),
  ];
  const shipped = indicatorEvents(after, after, {
    before: noticeSeqs(sessions),
    sessions: deployed,
  }, NOW);
  assertEquals(names(shipped), ["shipped"]);
  assertEquals(shipped[0].stage, "deployed");
  const green = indicatorState(input({ sessions, update: offered }));
  assertEquals(
    names(indicatorEvents(after, green, {
      before: noticeSeqs(sessions),
      sessions,
    }, NOW)),
    ["main-green"],
  );
});

class FakeChild implements IndicatorChild {
  lines: Record<string, unknown>[] = [];
  killed = false;
  #exit!: (code: number) => void;
  exited = new Promise<number>((resolve) => this.#exit = resolve);
  write(line: string): Promise<void> {
    this.lines.push(JSON.parse(line));
    return Promise.resolve();
  }
  kill(): void {
    this.killed = true;
    this.#exit(0);
  }
  die(): void {
    this.#exit(1);
  }
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.test("the pipe sends the picture on start and on change only, restarts a program that ends, and says it is stopping", async () => {
  const children: FakeChild[] = [];
  let current = input();
  const indicator = new Indicator({
    config: { command: ["strip"] },
    input: () => current,
    spawn: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    debounceMs: 1,
    tickMs: 60_000,
    heartbeatMs: 0,
    backoffMs: 5,
  });
  indicator.start();
  assertEquals(children[0].lines.map((l) => l.type), ["state"]);

  indicator.poke();
  await tick(10);
  assertEquals(
    children[0].lines.map((l) => l.type),
    ["state", "state"],
    "no change: only the heartbeat, the same picture again",
  );

  current = input({ sessions: [session({ status: "idle", asks: true })] });
  indicator.poke();
  await tick(10);
  assertEquals(
    children[0].lines.slice(2).map((l) => l.name ?? l.type),
    ["needs-you", "state"],
  );

  children[0].die();
  await tick(30);
  assertEquals(children.length, 2, "started again");
  const fresh = children[1].lines[0] as { type: string; needsYou: unknown };
  assertEquals(fresh.type, "state");
  assertEquals((fresh.needsYou as { count: number }).count, 1);

  await indicator.stop();
  assertEquals(children[1].lines.at(-1)?.name, "stopping");
  assert(children[1].killed);
});

Deno.test("indicator config: a list of words, ~ expanded, unknown keys refused", () => {
  assertEquals(indicatorConfig(undefined), null);
  const home = Deno.env.get("HOME");
  assertEquals(indicatorConfig({ command: ["deno", "~/strip.ts"] }), {
    command: ["deno", `${home}/strip.ts`],
  });
  for (const bad of [{ command: "strip" }, { command: [] }, { cmd: ["x"] }]) {
    let threw = false;
    try {
      indicatorConfig(bad);
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(bad));
  }
});

Deno.test("the host tells the indicator its sessions, and that it is stopping", async () => {
  const app = tempRepo("app");
  const store = new Store(":memory:", () => new Date(NOW));
  const child = new FakeChild();
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [new FakeDriver()],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: false,
      idleReleaseMinutes: 0,
      nameSessions: false,
      worktreesRoot: app.worktreesRoot,
      indicator: { command: ["strip"] },
    },
    indicatorSpawn: () => child,
    newId: () => `id-${++next}`,
  });
  await host.start();
  const started = await host.execute({
    id: "c1",
    issuedBy: "local",
    kind: "start",
    cwd: app.dir,
    prompt: "hello",
    trustDirectory: true,
  } as Command);
  assertEquals(started.status, "succeeded", JSON.stringify(started));
  const total = () => {
    const states = child.lines.filter((l) => l.type === "state");
    const s = states.at(-1)?.sessions as Record<string, number> | undefined;
    return s ? Object.values(s).reduce((a, b) => a + b, 0) : 0;
  };
  for (let i = 0; i < 100 && total() === 0; i++) await tick(20);
  assertEquals(total(), 1);
  await host.stop();
  assertEquals(child.lines.at(-1)?.name, "stopping");
  assert(child.killed);
});

Deno.test("a landing alone, which changes no count, is still told, once", async () => {
  const child = new FakeChild();
  const notice = {
    seq: 9,
    text: "Change landed: #3",
    stage: "landed",
    failed: false,
  };
  let current = input({ sessions: [session({ id: "a" })] });
  const indicator = new Indicator({
    config: { command: ["strip"] },
    input: () => current,
    spawn: () => child,
    debounceMs: 1,
    tickMs: 60_000,
    heartbeatMs: 60_000,
  });
  indicator.start();
  current = input({ sessions: [session({ id: "a", lifecycle: notice })] });
  indicator.poke();
  await tick(10);
  indicator.poke();
  await tick(10);
  assertEquals(
    child.lines.filter((l) => l.type === "event").map((l) => l.name),
    ["landed"],
  );
  await indicator.stop();
});

Deno.test("a program that stops reading is not sent more than a few pictures", async () => {
  const stuck: IndicatorChild & { lines: string[] } = {
    lines: [],
    write(line) {
      this.lines.push(line);
      return new Promise(() => {}); // never drains
    },
    exited: new Promise(() => {}),
    kill() {},
  };
  let n = 0;
  const indicator = new Indicator({
    config: { command: ["strip"] },
    input: () => input({ now: NOW + ++n }), // a new `at`, same picture
    spawn: () => stuck,
    debounceMs: 1,
    tickMs: 60_000,
    heartbeatMs: 0,
  });
  indicator.start();
  for (let i = 0; i < 20; i++) {
    indicator.poke();
    await tick(3);
  }
  assert(stuck.lines.length <= 4, `${stuck.lines.length} lines queued`);
  await indicator.stop();
});

Deno.test("the real spawn closes the program's stdin when it exits by itself", async () => {
  const child = (await import("../src/host/indicator.ts")).processSpawnForTest({
    command: ["sh", "-c", "exit 3"],
  });
  assertEquals(await child.exited, 3);
  await tick(20);
  // Writing after it ended fails rather than queueing on an open pipe.
  let failed = false;
  try {
    await child.write("{}");
  } catch {
    failed = true;
  }
  assert(failed);
});

Deno.test("indicator config: an optional key command, ~ expanded", () => {
  const home = Deno.env.get("HOME");
  assertEquals(
    indicatorConfig({ command: ["strip"], key: ["deno", "~/key.ts"] }),
    { command: ["strip"], key: ["deno", `${home}/key.ts`] },
  );
  let threw = false;
  try {
    indicatorConfig({ command: ["strip"], key: [] });
  } catch {
    threw = true;
  }
  assert(threw);
});

const KEY_JSON = {
  v: 1,
  device: "lamp",
  lights: 1,
  frameMs: 50,
  entries: [{
    id: "calm",
    kind: "ambient",
    title: "All is well",
    look: "a steady blue",
    trigger: "nothing waits on you",
    frames: ["0000FF"],
  }],
  active: ["calm", "unknown"],
};

Deno.test("the key comes from the key command, given the picture, and is checked", async () => {
  let given: Record<string, unknown> | null = null;
  const key = await indicatorKey(
    { command: ["strip"], key: ["key"] },
    indicatorState(input()),
    (_config, state) => {
      given = state as unknown as Record<string, unknown>;
      return Promise.resolve(JSON.stringify(KEY_JSON));
    },
  );
  assertEquals(given!.type, "state");
  assertEquals(key.entries[0].title, "All is well");
  assertEquals(key.active, ["calm"], "an id it does not list is dropped");
  for (
    const [config, out] of [
      [{ command: ["strip"] }, "{}"],
      [{ command: ["strip"], key: ["key"] }, "not json"],
      [
        { command: ["strip"], key: ["key"] },
        JSON.stringify({ ...KEY_JSON, lights: 2 }),
      ],
    ] as [IndicatorConfig, string][]
  ) {
    let threw = false;
    try {
      await indicatorKey(
        config,
        indicatorState(input()),
        () => Promise.resolve(out),
      );
    } catch {
      threw = true;
    }
    assert(threw, out);
  }
});

Deno.test("a real key command runs with the picture on stdin", async () => {
  const dir = Deno.makeTempDirSync();
  const script = `${dir}/key.ts`;
  Deno.writeTextFileSync(
    script,
    `const s = JSON.parse(await new Response(Deno.stdin.readable).text());
     const k = ${JSON.stringify(KEY_JSON)};
     k.active = s.sessions.working === 0 ? ["calm"] : [];
     console.log(JSON.stringify(k));`,
  );
  const key = await indicatorKey(
    { command: ["strip"], key: [Deno.execPath(), "run", script] },
    indicatorState(input()),
  );
  assertEquals(key.active, ["calm"]);
  Deno.removeSync(dir, { recursive: true });
});
