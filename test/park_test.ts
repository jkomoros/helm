import { assert, assertEquals } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { Command, ParkedEvent } from "../src/host/types.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-park-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

async function rig(
  options: { store?: Store; now?: () => number } = {},
) {
  const driver = new FakeDriver();
  let next = 0;
  const host = new AgentHost({
    store: options.store ?? new Store(":memory:"),
    ...(options.now ? { now: options.now } : {}),
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: "/repo/.git" }),
  });
  await host.start();
  let commands = 0;
  const run = async (command: Record<string, unknown>) => {
    const receipt = await host.execute(
      { id: `c-${++commands}`, issuedBy: "local", ...command } as Command,
    );
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    return receipt;
  };
  const receipt = await run({
    kind: "start",
    trustDirectory: true,
    cwd,
    prompt: "hello",
  });
  const id = receipt.sessionId!;
  const parked = () => host.listSessions().find((s) => s.id === id)!.parked;
  const park = (value: boolean, minutes?: number) =>
    run({
      kind: "set-parked",
      sessionId: id,
      parked: value,
      ...(minutes ? { minutes } : {}),
    });
  const parks = () =>
    host.eventsAfter(id, 0).filter((e) => e.kind === "helm.parked").map((e) =>
      e.native as unknown as ParkedEvent
    );
  /** Ends the turn the agent is on, with these words. */
  const endTurn = (words: string) => {
    driver.emit(id, claudeEvents.assistant(words));
    driver.emit(id, claudeEvents.result(words));
  };
  driver.emit(id, claudeEvents.init());
  return { host, driver, id, run, parked, park, parks, endTurn };
}

Deno.test("park and unpark round trip, logged each time", async () => {
  const { host, parked, park, parks, endTurn } = await rig();
  endTurn("Done. Push it?");
  assertEquals(parked(), false);
  await park(true);
  assertEquals(parked(), true);
  // Its question is kept while parked.
  assertEquals(host.listSessions()[0].asks, true);
  await park(true);
  await park(false);
  assertEquals(parked(), false);
  assertEquals(parks(), [
    { parked: true, issuedBy: "local", why: "user" },
    { parked: false, issuedBy: "local", why: "user" },
  ]);
  await host.stop();
});

Deno.test("only the user parks", async () => {
  const { host, id } = await rig();
  const receipt = await host.execute({
    id: "agent",
    kind: "set-parked",
    issuedBy: "session:other",
    sessionId: id,
    parked: true,
  });
  assertEquals(receipt.error?.code, "not-the-user");
  await host.stop();
});

Deno.test("a new held act unparks it, as something new", async () => {
  const { host, driver, id, parked, park, parks } = await rig();
  await park(true);
  driver.ask(id, "Bash", { command: "ls" });
  assertEquals(parked(), false);
  assertEquals(parks().at(-1)?.why, "new");
  await host.stop();
});

Deno.test("a turn ending on a question unparks; one ending without does not", async () => {
  const { host, run, id, parked, park, parks, endTurn } = await rig();
  await park(true);
  endTurn("All done.");
  assertEquals(parked(), true);
  // New words while parked: unread, still parked.
  assertEquals(host.listSessions()[0].unread, true);
  // Opening it to read does not unpark it.
  await run({ kind: "set-read", sessionId: id, state: "read" });
  assertEquals(parked(), true);
  // Something else starts a turn on it (as another session's message would).
  await run({ kind: "prompt", sessionId: id, text: "more", issuedBy: "helm" });
  assertEquals(parked(), true);
  endTurn("Shall I push?");
  assertEquals(parked(), false);
  assertEquals(parks().at(-1)?.why, "new");
  await host.stop();
});

Deno.test("a user message unparks it, as replied", async () => {
  const { host, run, id, parked, park, parks, endTurn } = await rig();
  endTurn("Push it?");
  await park(true);
  await run({ kind: "prompt", sessionId: id, text: "not yet" });
  assertEquals(parked(), false);
  assertEquals(parks().at(-1), {
    parked: false,
    issuedBy: "helm",
    why: "replied",
  });
  await host.stop();
});

Deno.test("archive clears the park, and unarchive does not bring it back", async () => {
  const { host, run, id, parked, park, parks, endTurn } = await rig();
  endTurn("Done.");
  await park(true);
  await run({ kind: "archive", sessionId: id, archived: true });
  assertEquals(parked(), false);
  assertEquals(parks().at(-1)?.why, "archived");
  await run({ kind: "archive", sessionId: id, archived: false });
  assertEquals(parked(), false);
  // An archived session cannot be parked.
  await run({ kind: "archive", sessionId: id, archived: true });
  const receipt = await host.execute({
    id: "park-archived",
    kind: "set-parked",
    issuedBy: "local",
    sessionId: id,
    parked: true,
  });
  assertEquals(receipt.error?.code, "archived");
  await host.stop();
});

Deno.test("the parked column is added to an older database", () => {
  const path = Deno.makeTempFileSync({ suffix: ".db" });
  const before = new Store(path);
  before.database.exec("ALTER TABLE sessions DROP COLUMN parked_until");
  before.database.exec("ALTER TABLE sessions DROP COLUMN parked");
  before.close();
  const db = new Store(path);
  db.createSession({
    id: "old",
    provider: "claude",
    title: "old",
    cwd: "/tmp",
    repoRoot: "/tmp",
    profile: "~/.claude",
    mode: "auto",
    sandbox: true,
    sandboxWritePaths: [],
  });
  assertEquals(db.session("old")!.parked, false);
  assertEquals(db.session("old")!.parkedUntil, null);
  assertEquals(db.updateSession("old", { parked: true })!.parked, true);
  db.close();
  Deno.removeSync(path);
});

Deno.test("set-parked is validated", () => {
  const parse = (raw: Record<string, unknown>) =>
    parseClientMessage(
      JSON.stringify({
        type: "command",
        command: { id: "c1", ...raw },
      }),
      "me",
    );
  const ok = parse({ kind: "set-parked", sessionId: "s1", parked: true });
  assert(ok.type === "command" && ok.command.kind === "set-parked");
  assertEquals(ok.command.parked, true);
  const timed = parse({
    kind: "set-parked",
    sessionId: "s1",
    parked: true,
    minutes: 30,
  });
  assert(timed.type === "command" && timed.command.kind === "set-parked");
  assertEquals(timed.command.minutes, 30);
  for (
    const bad of [
      { parked: false, minutes: 30 },
      { parked: true, minutes: 0 },
      { parked: true, minutes: 1.5 },
      { parked: true, minutes: "30" },
      { parked: true, minutes: 31 * 24 * 60 },
    ]
  ) {
    let threw = false;
    try {
      parse({ kind: "set-parked", sessionId: "s1", ...bad });
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(bad));
  }
  for (const parked of [undefined, "yes", 1]) {
    let threw = false;
    try {
      parse({ kind: "set-parked", sessionId: "s1", parked });
    } catch {
      threw = true;
    }
    assert(threw, `parked: ${parked}`);
  }
});

Deno.test("a park for a while ends by itself, without a word to the agent", async () => {
  let now = Date.parse("2026-01-05T15:00:00Z");
  const { host, driver, id, parked, park, parks, endTurn } = await rig({
    now: () => now,
  });
  endTurn("Push it?");
  await park(true, 30);
  const session = () => host.listSessions().find((s) => s.id === id)!;
  assertEquals(parked(), true);
  assertEquals(session().parkedUntil, "2026-01-05T15:30:00.000Z");
  assertEquals(parks().at(-1)?.until, "2026-01-05T15:30:00.000Z");
  const calls = driver.calls.length;
  now += 29 * 60_000;
  host.unparkDue();
  assertEquals(parked(), true);
  now += 60_000;
  host.unparkDue();
  assertEquals(parked(), false);
  assertEquals(session().parkedUntil ?? null, null);
  assertEquals(parks().at(-1), {
    parked: false,
    issuedBy: "helm",
    why: "time",
  });
  // Its question is still there, and the agent was told nothing.
  assertEquals(session().asks, true);
  assertEquals(driver.calls.slice(calls), []);
  await host.stop();
});

Deno.test("parking again changes the while; parking until new clears it", async () => {
  const now = Date.parse("2026-01-05T15:00:00Z");
  const { host, id, park, parks } = await rig({ now: () => now });
  const until = () => host.listSessions().find((s) => s.id === id)!.parkedUntil;
  await park(true, 60);
  await park(true, 60);
  await park(true, 24 * 60);
  assertEquals(until(), "2026-01-06T15:00:00.000Z");
  await park(true);
  assertEquals(until() ?? null, null);
  assertEquals(parks().length, 3);
  await host.stop();
});

Deno.test("something new still unparks a park for a while early", async () => {
  const now = Date.parse("2026-01-05T15:00:00Z");
  const { host, driver, id, parked, park, parks } = await rig({
    now: () => now,
  });
  await park(true, 7 * 24 * 60);
  driver.ask(id, "Bash", { command: "ls" });
  assertEquals(parked(), false);
  assertEquals(parks().at(-1)?.why, "new");
  assertEquals(
    host.listSessions().find((s) => s.id === id)!.parkedUntil ?? null,
    null,
  );
  await host.stop();
});

Deno.test("a park for a while outlasts a restart, and ends at start if due", async () => {
  const path = Deno.makeTempFileSync({ suffix: ".db" });
  let now = Date.parse("2026-01-05T15:00:00Z");
  const first = await rig({ store: new Store(path), now: () => now });
  await first.park(true, 60);
  await first.host.stop();
  // Back up before its time: still parked.
  now += 30 * 60_000;
  const second = new AgentHost({
    store: new Store(path),
    drivers: [new FakeDriver()],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
    },
    now: () => now,
  });
  await second.start();
  const parkedIn = (host: AgentHost) =>
    host.listSessions().find((s) => s.id === first.id)!.parked;
  assertEquals(parkedIn(second), true);
  await second.stop();
  // Back up after it: unparked at start.
  now += 31 * 60_000;
  const third = new AgentHost({
    store: new Store(path),
    drivers: [new FakeDriver()],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
    },
    now: () => now,
  });
  await third.start();
  assertEquals(parkedIn(third), false);
  await third.stop();
  Deno.removeSync(path);
});
