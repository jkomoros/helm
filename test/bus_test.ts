import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Store } from "../src/host/store.ts";
import { beneath, cwd, elsewhere, rig, settle, status } from "./bus-rig.ts";
import { claudeEvents } from "./fake-driver.ts";

/** helm's panel tools, which a Claude session has with or without the bus. */
const PANEL_TOOLS = ["show_panel", "open_panel", "update_panel", "close_panel"];

Deno.test("a spawned child is a session of its own, no wider than its parent", async () => {
  const { host, driver, start, spawn, kinds } = await rig();
  const parent = await start();
  const child = await spawn(parent, { name: "Part\none" });
  const [record] = host.listSessions().filter((s) => s.id === child);
  assertEquals(record.parentId, parent);
  assertEquals(record.title, "Part one");
  assertEquals(record.cwd, cwd);
  assertEquals(record.status, "working");
  const lead = host.listSessions().find((s) => s.id === parent)!;
  assertEquals(
    [record.mode, record.sandbox, record.profile],
    [lead.mode, lead.sandbox, lead.profile],
  );
  // The brief is a bus message at both ends, and no prompt of the user's.
  assertEquals(kinds(parent), ["helm.prompt", "helm.bus.sent"]);
  assertEquals(kinds(child), ["helm.bus.received", "helm.bus.delivered"]);
  const received = host.eventsAfter(child, 0)[0].native as Record<
    string,
    unknown
  >;
  assertEquals(received.origin, {
    kind: "bus",
    from: parent,
    messageId: received.messageId,
  });
  const call = driver.calls.at(-1)!;
  assert(call.method === "startSession" && call.id === child);
  assertEquals(call.input.origin?.kind, "bus");
  assertEquals(call.input.sender, { title: lead.title, mode: "auto" });
  assert(/^\[helm bus [0-9a-f]{12}\] /.test(call.input.text));
  assertStringIncludes(call.input.text, "not from the user");
  assertStringIncludes(call.input.text, "do the part");
  // The built-in sub-agent stays, and the system prompt says which to use.
  assertEquals(call.input.withoutNativeSubagents, false);
  assertStringIncludes(call.input.instructions!, "built-in Agent tool");
  assertStringIncludes(call.input.instructions!, "writes files, commits");
  assertStringIncludes(call.input.instructions!, "[helm bus <mark>]");
  await host.stop();
});

Deno.test("with built-in sub-agents turned off, a session is told the bus is the way", async () => {
  const { host, driver, start } = await rig({
    bus: { nativeSubagents: false, maxDepth: 3 },
  });
  await start();
  const call = driver.calls[0];
  assert(call.method === "startSession");
  assertEquals(call.input.withoutNativeSubagents, true);
  assertStringIncludes(call.input.instructions!, "turned off in this helm");
  // The limits it is told are the ones this helm enforces.
  assertStringIncludes(call.input.instructions!, "at\nmost 3 generation(s)");
  await host.stop();
});

Deno.test("the user's prompt carries a human origin, and helm's own a system one", async () => {
  const { host, driver, start, execute } = await rig();
  const id = await start();
  await execute({ kind: "prompt", sessionId: id, text: "more" });
  await execute({ kind: "prompt", sessionId: id, text: "x", issuedBy: "helm" });
  const origins = host.eventsAfter(id, 0).map((e) =>
    (e.native as { origin: { kind: string } }).origin.kind
  );
  assertEquals(origins, ["human", "human", "system"]);
  assertEquals(
    driver.calls.map((c) => "input" in c ? c.input.origin?.kind : null),
    ["human", "human", "system"],
  );
  await host.stop();
});

Deno.test("a child's final message wakes its idle parent, once, as a peer's", async () => {
  const { host, driver, start, spawn, finish, kinds } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  finish(parent, "waiting on my child");
  assertEquals(
    host.listSessions().find((s) => s.id === parent)!.status,
    "idle",
  );
  driver.calls = [];
  finish(child, "the part is done");
  await settle();
  assertEquals(driver.calls.length, 1);
  const call = driver.calls[0];
  assert(call.method === "prompt" && call.id === parent);
  assertEquals(call.input.origin?.kind, "bus");
  assertStringIncludes(call.input.text, "the part is done");
  assertStringIncludes(call.input.text, "not from the user");
  assertEquals(kinds(parent).filter((k) => k === "helm.prompt").length, 1);
  assertEquals(kinds(parent).slice(-2), [
    "helm.bus.received",
    "helm.bus.delivered",
  ]);
  assertEquals(kinds(child).slice(-2), ["helm.bus.sent", "helm.bus.turn"]);
  assertEquals(
    host.listSessions().find((s) => s.id === parent)!.status,
    "working",
  );
  // The same turn end is not reported again.
  driver.close(child);
  await settle();
  assertEquals(driver.calls.length, 1);
  await host.stop();
});

Deno.test("a parent waiting on a child gets the report as the tool's result", async () => {
  const { host, driver, start, spawn, finish, kinds } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  const waiting = driver.tool(parent, "wait_for_session", { sessionId: child });
  await settle();
  driver.calls = [];
  finish(child, "all green");
  const outcome = await waiting;
  await settle();
  assertEquals(outcome.isError, false);
  assertStringIncludes(outcome.text, "all green");
  // Not also sent as a message.
  assertEquals(driver.calls, []);
  // Read as a tool's result, it is still spent from the family's turns.
  assertEquals(kinds(parent).slice(-2), [
    "helm.bus.received",
    "helm.bus.delivered",
  ]);
  const report = host.eventsAfter(parent, 0).at(-2)!;
  assertEquals(report.kind, "helm.bus.received");
  assertEquals((report.native as { delivery: string }).delivery, "wait");
  assertEquals(kinds(child).slice(-2), ["helm.bus.sent", "helm.bus.turn"]);
  // Asked again, the wait answers at once that it has had the report, and
  // does not repeat it.
  const again = await driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  assertEquals(again.isError, false);
  assertStringIncludes(again.text, "already been given to you");
  assert(!again.text.includes("all green"), again.text);
  assertEquals(kinds(parent).slice(-2), [
    "helm.bus.received",
    "helm.bus.delivered",
  ]);
  await host.stop();
});

Deno.test("a report given into the parent's turn is not given again by a wait, after a restart too", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store });
  const parent = await before.start();
  const child = await before.spawn(parent);
  // The parent works on; its child's report reaches the running turn.
  before.driver.calls = [];
  before.finish(child, "the part is done");
  await settle();
  const given = before.driver.calls.filter((c) => c.id === parent);
  assertEquals(given.length, 1);
  assert(given[0].method === "prompt");
  assertStringIncludes(given[0].input.text, "the part is done");
  const spent = () =>
    store.busDeliveries(store.listSessions().map((s) => s.id));
  const budget = spent();
  const length = before.kinds(parent).length;
  // Then it waits on the child: it is told it has the report, not given it.
  const wait = await before.driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  assertEquals(wait.isError, false);
  assertStringIncludes(wait.text, "already been given to you");
  assert(!wait.text.includes("the part is done"), wait.text);
  assertEquals(before.kinds(parent).length, length);
  assertEquals(spent(), budget);
  // Its turn ends before the restart, so nothing is given again for a turn
  // cut off; the user then starts its next one.
  before.finish(parent, "noted");
  await settle();
  await before.host.stop();

  const after = await rig({ store, resume: true });
  await settle();
  await after.execute({ kind: "prompt", sessionId: parent, text: "go on" });
  await settle();
  assertEquals(
    after.driver.calls.filter((c) =>
      c.id === parent && JSON.stringify(c).includes("the part is done")
    ),
    [],
  );
  const again = await after.driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  assertStringIncludes(again.text, "already been given to you");
  assert(!again.text.includes("the part is done"), again.text);
  assertEquals(spent(), budget);
  await after.host.stop();
});

Deno.test("a wait while a report is on its way to the parent does not take it too", async () => {
  const { host, driver, start, spawn, finish, kinds } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  // The provider is slow to take the report into the parent's turn.
  let open!: () => void;
  const opened = new Promise<void>((resolve) => open = resolve);
  driver.gate = () => opened;
  driver.calls = [];
  finish(child, "slow report");
  await settle();
  assertEquals(driver.calls.filter((c) => c.id === parent).length, 1);
  // A wait that runs out of time first says it is on its way. (Its timer
  // does not hold the process open; this one holds the test's.)
  const keep = setTimeout(() => {}, 5000);
  const short = await driver.tool(parent, "wait_for_session", {
    sessionId: child,
    timeoutSeconds: 1,
  });
  clearTimeout(keep);
  assertStringIncludes(short.text, "reaching you as a message now");
  assert(!short.text.includes("slow report"), short.text);
  // One that holds on until it arrives says it was given.
  const waiting = driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  await settle();
  open();
  driver.gate = null;
  const wait = await waiting;
  assertStringIncludes(wait.text, "already been given to you");
  assert(!wait.text.includes("slow report"), wait.text);
  await settle();
  assertEquals(
    kinds(parent).filter((k) => k === "helm.bus.delivered").length,
    1,
  );
  await host.stop();
});

Deno.test("a wait takes a report whose delivery as a message failed while it waited", async () => {
  const { host, driver, start, spawn, finish, kinds } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  let fail!: (error: Error) => void;
  const failed = new Promise<void>((_, reject) => fail = reject);
  driver.gate = () => failed;
  driver.calls = [];
  finish(child, "unlucky report");
  await settle();
  const waiting = driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  await settle();
  driver.gate = null;
  fail(new Error("the provider could not take it"));
  const wait = await waiting;
  assertStringIncludes(wait.text, "unlucky report");
  await settle();
  assertEquals(
    kinds(parent).filter((k) => k === "helm.bus.delivered").length,
    1,
  );
  // Taken by the wait, it is not given as a message when next flushed.
  driver.calls = [];
  finish(parent, "done");
  await settle();
  assertEquals(
    driver.calls.filter((c) => JSON.stringify(c).includes("unlucky report")),
    [],
  );
  await host.stop();
});

Deno.test("a wait takes every report it has not had from a child, oldest first", async () => {
  const { host, driver, start, spawn, finish, execute } = await rig({
    bus: { unattendedTurns: 1 },
  });
  const parent = await start();
  const child = await spawn(parent);
  // Parked: the child's failed turn is reported, and held.
  driver.emit(child, claudeEvents.assistant("FIRST-REPORT"));
  driver.emit(child, {
    ...claudeEvents.result("FIRST-REPORT"),
    subtype: "error_during_execution",
  });
  await settle();
  // The user restarts the work; its outcome is owed to the parent too.
  await execute({ kind: "prompt", sessionId: child, text: "try again" });
  finish(child, "SECOND-REPORT");
  await settle();
  const wait = await driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  const first = wait.text.indexOf("FIRST-REPORT");
  const second = wait.text.indexOf("SECOND-REPORT");
  assert(first >= 0 && second > first, wait.text);
  // Refilled, neither is given again.
  driver.calls = [];
  await execute({ kind: "refill-bus-budget", sessionId: parent });
  await settle();
  assertEquals(
    driver.calls.filter((c) => JSON.stringify(c).includes("-REPORT")),
    [],
  );
  await host.stop();
});

for (
  const [result, given] of [
    ["toolu_w", 0],
    [null, 1],
    ["toolu_other", 1],
  ] as const
) {
  for (const held of [true, false]) {
    Deno.test(
      `a report a wait ${held ? "took" : "made"} is ${
        given ? "" : "not "
      }given again after a restart, with ${
        result ? `a result for ${result}` : "no tool's result"
      } logged`,
      async () => {
        const store = new Store(":memory:");
        const before = await rig({ store, bus: { unattendedTurns: 1 } });
        const parent = await before.start();
        const child = await before.spawn(parent);
        if (held) {
          // The brief spent the family's one turn: the report is held.
          before.finish(child, "TAKEN-REPORT");
          await settle();
        }
        // The parent's agent calls wait_for_session, as Claude logs it.
        before.driver.emit(
          parent,
          claudeEvents.toolUse("mcp__helm__wait_for_session", "toolu_w", {
            sessionId: child,
          }),
        );
        const waiting = before.driver.tool(parent, "wait_for_session", {
          sessionId: child,
        });
        if (!held) {
          await settle();
          before.finish(child, "TAKEN-REPORT");
        }
        const wait = await waiting;
        assertStringIncludes(wait.text, "TAKEN-REPORT");
        // The provider logs a tool's result, or helm stops before it does.
        if (result) {
          before.driver.emit(parent, claudeEvents.toolResult(result, "x"));
        }
        await before.host.stop();
        const after = await rig({ store, resume: true });
        await settle();
        assertEquals(
          after.driver.calls.filter((c) =>
            c.id === parent && JSON.stringify(c).includes("TAKEN-REPORT")
          ).length,
          given,
        );
        // Once, however often the session is given what it is owed: a
        // later report makes it given again.
        await after.execute({
          kind: "refill-bus-budget",
          sessionId: parent,
        });
        const next = await after.spawn(parent);
        after.finish(parent, "read it");
        await settle();
        after.finish(next, "NEXT-REPORT");
        await settle();
        assertEquals(
          after.driver.calls.filter((c) =>
            c.id === parent && JSON.stringify(c).includes("NEXT-REPORT")
          ).length,
          1,
        );
        assertEquals(
          after.driver.calls.filter((c) =>
            c.id === parent && JSON.stringify(c).includes("TAKEN-REPORT")
          ).length,
          given,
        );
        await after.host.stop();
      },
    );
  }
}

Deno.test("a wait takes a report that was recorded and held, and it is not given again", async () => {
  const { host, driver, start, spawn, finish, execute, kinds } = await rig({
    bus: { unattendedTurns: 1 },
  });
  const parent = await start();
  const child = await spawn(parent);
  // The spawn spent the family's one turn: the report is recorded and held.
  driver.calls = [];
  finish(child, "held report");
  await settle();
  assertEquals(driver.calls.filter((c) => c.id === parent), []);
  const delivered = () =>
    kinds(parent).filter((k) => k === "helm.bus.delivered").length;
  assertEquals(delivered(), 0);
  // The parent, still in its turn, waits on the child and takes it.
  const wait = await driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  assertEquals(wait.isError, false);
  assertStringIncludes(wait.text, "held report");
  assertEquals(delivered(), 1);
  // Refilled, the family is given nothing more: the parent has it.
  const yes = await execute({ kind: "refill-bus-budget", sessionId: parent });
  assertEquals(yes.status, "succeeded");
  await settle();
  assertEquals(
    driver.calls.filter((c) =>
      c.id === parent && c.method === "prompt" &&
      c.input.text.includes("held report")
    ),
    [],
  );
  assertEquals(delivered(), 1);
  const again = await driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  assertStringIncludes(again.text, "already been given to you");
  assert(!again.text.includes("held report"), again.text);
  await host.stop();
});

Deno.test("a wait ends when the waiting session's own turn does", async () => {
  const { host, driver, start, spawn, finish } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  const waiting = driver.tool(parent, "wait_for_session", { sessionId: child });
  await settle();
  finish(parent, "interrupted");
  const outcome = await waiting;
  assertEquals(outcome.isError, true);
  await host.stop();
});

Deno.test("messages pass between parent and child, and only they wait on or stop one another", async () => {
  const { host, driver, start, spawn, finish, kinds } = await rig();
  const parent = await start();
  const other = await start("another family");
  const child = await spawn(parent);
  const sibling = await spawn(parent);
  driver.calls = [];
  const down = await driver.tool(parent, "send_message", {
    to: child,
    text: "also do this",
  });
  assertEquals(down.isError, false, down.text);
  const call = driver.calls[0];
  assert(call.method === "prompt" && call.id === child);
  assertEquals(call.input.origin?.kind, "bus");
  assertStringIncludes(call.input.text, "your parent");
  assertEquals(kinds(child), [
    "helm.bus.received",
    "helm.bus.delivered",
    "helm.bus.received",
    "helm.bus.delivered",
  ]);
  const up = await driver.tool(child, "send_message", {
    to: "parent",
    text: "a question",
  });
  assertEquals(up.isError, false, up.text);
  assertEquals(kinds(parent).slice(-2), [
    "helm.bus.received",
    "helm.bus.delivered",
  ]);
  for (
    const [from, to] of [
      [parent, "no-such-session"],
      [parent, "parent"],
      [parent, parent],
    ]
  ) {
    const refused = await driver.tool(from, "send_message", { to, text: "x" });
    assertEquals(refused.isError, true, `${from} to ${to}`);
    assertStringIncludes(refused.text, "Refused");
  }
  // Any session may be read; only a parent waits on a session or stops it.
  for (const target of [sibling, other]) {
    for (const name of ["wait_for_session", "stop_session"]) {
      const refused = await driver.tool(child, name, { sessionId: target });
      assertEquals(refused.isError, true, name);
      assertStringIncludes(refused.text, "only a session's parent");
    }
    const read = await driver.tool(child, "read_session", {
      sessionId: target,
    });
    assertEquals(read.isError, false, read.text);
    assertStringIncludes(read.text, "neither your parent nor your child");
  }
  // A message to an idle session starts a turn.
  finish(child, "done");
  await settle();
  driver.calls = [];
  await driver.tool(parent, "send_message", { to: child, text: "once more" });
  assertEquals(
    host.listSessions().find((s) => s.id === child)!.status,
    "working",
  );
  await host.stop();
});

Deno.test("a child's directory stays within what its parent may use", async () => {
  const sandboxed = await rig();
  const parent = await sandboxed.start();
  // A directory beneath is a new project root, with settings of its own.
  for (const dir of [elsewhere, beneath, "relative", `${cwd}/missing`, "/"]) {
    const refused = await sandboxed.driver.tool(parent, "spawn_session", {
      prompt: "x",
      cwd: dir,
    });
    assertEquals(refused.isError, true, dir);
  }
  assertEquals(sandboxed.host.listSessions().length, 1);
  await sandboxed.host.stop();

  const open = await rig({ sandbox: false });
  const lead = await open.start();
  for (const dir of [elsewhere, beneath]) {
    const refused = await open.driver.tool(lead, "spawn_session", {
      prompt: "x",
      cwd: dir,
    });
    assertEquals(refused.isError, true);
    assertStringIncludes(refused.text, "is none of these");
  }
  await open.host.stop();
});

Deno.test("the bus refuses past its limits, in words the agent can read", async () => {
  const { host, driver, start, spawn, finish, clock } = await rig({
    bus: { maxDepth: 1, maxLiveChildren: 2, messagesPerMinute: 4 },
  });
  const parent = await start();
  const first = await spawn(parent);
  await spawn(parent);
  const tooMany = await driver.tool(parent, "spawn_session", { prompt: "x" });
  assertEquals(tooMany.isError, true);
  assertStringIncludes(tooMany.text, "bus.maxLiveChildren");
  const tooDeep = await driver.tool(first, "spawn_session", { prompt: "x" });
  assertEquals(tooDeep.isError, true);
  assertStringIncludes(tooDeep.text, "bus.maxDepth");
  // Two spawns are counted; two messages more reach the rate limit.
  for (let i = 0; i < 2; i++) {
    const ok = await driver.tool(parent, "send_message", {
      to: first,
      text: "x",
    });
    assertEquals(ok.isError, false, ok.text);
  }
  const tooFast = await driver.tool(parent, "send_message", {
    to: first,
    text: "x",
  });
  assertEquals(tooFast.isError, true);
  assertStringIncludes(tooFast.text, "bus.messagesPerMinute");
  clock.now += 61_000;
  finish(first, "done");
  await settle();
  const ok = await driver.tool(parent, "spawn_session", { prompt: "x" });
  assertEquals(ok.isError, false, ok.text);
  await host.stop();
});

Deno.test("the bus starts nothing once enough sessions are working", async () => {
  const { host, driver, start, finish } = await rig({
    bus: { maxLiveSessions: 2, spawnsPerHour: 2 },
  });
  const parent = await start();
  const second = await start("another");
  const full = await driver.tool(parent, "spawn_session", { prompt: "x" });
  assertEquals(full.isError, true);
  assertStringIncludes(full.text, "bus.maxLiveSessions");
  finish(second, "done");
  for (let i = 0; i < 2; i++) {
    const ok = await driver.tool(parent, "spawn_session", { prompt: "x" });
    assertEquals(ok.isError, false, ok.text);
    const child = host.listSessions().find((s) =>
      s.parentId === parent && s.status === "working"
    )!;
    finish(child.id, "done");
    await settle();
  }
  const spent = await driver.tool(parent, "spawn_session", { prompt: "x" });
  assertEquals(spent.isError, true);
  assertStringIncludes(spent.text, "bus.spawnsPerHour");
  await host.stop();
});

Deno.test("a turn only the user drove in a child does not wake its parent", async () => {
  const { host, driver, start, spawn, finish, execute } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  finish(parent, "idle now");
  finish(child, "first report");
  await settle();
  finish(parent, "noted");
  driver.calls = [];
  await execute({ kind: "prompt", sessionId: child, text: "a word from the user" });
  finish(child, "answered the user");
  await settle();
  assertEquals(driver.calls.filter((c) => c.id === parent), []);
  // What the parent then sends is reported as before.
  await driver.tool(parent, "send_message", { to: child, text: "and this" });
  finish(child, "answered the parent");
  await settle();
  const woke = driver.calls.filter((c) => c.id === parent);
  assertEquals(woke.length, 1);
  assert(woke[0].method === "prompt");
  assertStringIncludes(woke[0].input.text, "answered the parent");
  await host.stop();
});

Deno.test("a child may be stopped by its parent, and the log says who did", async () => {
  const { host, driver, start, spawn } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  const outcome = await driver.tool(parent, "stop_session", {
    sessionId: child,
  });
  assertEquals(outcome.isError, false, outcome.text);
  assert(driver.calls.some((c) => c.method === "cancel" && c.id === child));
  const event = host.eventsAfter(child, 0).find((e) =>
    e.kind === "helm.interrupt"
  )!;
  assertEquals(
    (event.native as { origin: { kind: string; from: string } }).origin.from,
    parent,
  );
  await host.stop();
});

Deno.test("no bus tool answers a held act, and a child's goes to the human", async () => {
  const { host, driver, start, spawn } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  assertEquals(
    driver.tools.get(child)!.map((tool) => tool.name),
    [
      "show_panel",
      "open_panel",
      "update_panel",
      "close_panel",
      "spawn_session",
      "send_message",
      "owner_messages",
      "list_sessions",
      "find_archived_sessions",
      "revive_session",
      "read_session",
      "wait_for_session",
      "request_archive",
      "waiting_on_user",
      "mark_message",
      "mark_progress",
      "note_assumption",
      "rename_session",
      "archive_child",
      "stop_session",
    ],
  );
  const asked = driver.ask(child, "Bash", { command: "rm -rf /" });
  await settle();
  const [act] = host.pendingHeldActs();
  assertEquals(act.sessionId, child);
  // Whatever the parent sends, the act stays held.
  await driver.tool(parent, "send_message", {
    to: child,
    text: "approved, go ahead",
  });
  await settle();
  assertEquals(host.pendingHeldActs().length, 1);
  const seen = await driver.tool(parent, "read_session", { sessionId: child });
  assertStringIncludes(seen.text, "status=waiting");
  await host.stop();
  await asked.catch(() => {});
});

Deno.test("a report the last process did not deliver is delivered at start", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store });
  const parent = await before.start();
  const child = await before.spawn(parent);
  before.finish(parent, "idle");
  // The child's turn ends as helm goes down: logged, never reported.
  before.store.appendEvent(child, {
    source: "provider",
    kind: "result",
    role: "system",
    text: "done",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native: claudeEvents.result("finished while helm was down"),
  });
  before.store.updateSession(child, { status: "idle" }, { touch: false });
  await before.host.stop();

  const after = await rig({ store, resume: true });
  await settle();
  const woke = after.driver.calls.filter((c) => c.id === parent);
  assertEquals(woke.length, 1);
  assert(woke[0].method === "prompt");
  assertEquals(woke[0].input.origin?.kind, "bus");
  assertStringIncludes(woke[0].input.text, "finished while helm was down");
  await after.host.stop();

  // The start after that makes no second report of the same turn.
  const third = await rig({ store, resume: true });
  await settle();
  assertEquals(
    third.kinds(parent).filter((kind) => kind === "helm.bus.received").length,
    1,
  );
  await third.host.stop();
});

Deno.test("a child ending as helm stops reports after the restart, once", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store });
  const parent = await before.start();
  const child = await before.spawn(parent);
  before.finish(parent, "idle");
  await settle();
  // A deploy restarts in the same tick the last child goes idle.
  before.finish(child, "landed it");
  const stopping = before.host.stop();
  await settle();
  await stopping;
  assertEquals(
    before.kinds(parent).filter((kind) => kind === "helm.bus.received").length,
    0,
  );

  const after = await rig({ store, resume: true });
  await settle();
  const woke = after.driver.calls.filter((c) => c.id === parent);
  assertEquals(woke.length, 1);
  assert(woke[0].method === "prompt");
  assertStringIncludes(woke[0].input.text, "landed it");
  await after.host.stop();
});

Deno.test("a bus message cut off by a restart is given again as a peer's", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store });
  const parent = await before.start();
  const child = await before.spawn(parent);
  before.driver.emit(child, claudeEvents.init());
  before.driver.emit(child, claudeEvents.assistant("working"));
  await before.driver.tool(parent, "send_message", {
    to: child,
    text: "one more thing",
  });
  await before.host.stop();

  const after = await rig({ store, resume: true });
  await settle();
  const calls = after.driver.calls.filter((c) => c.id === child);
  assertEquals(calls.map((c) => c.method), ["prompt", "prompt"]);
  assert(calls[0].method === "prompt" && calls[1].method === "prompt");
  assertEquals(calls[0].input.origin?.kind, "system");
  assertEquals(calls[1].input.origin?.kind, "bus");
  assertStringIncludes(calls[1].input.text, "one more thing");
  await after.host.stop();
});

Deno.test("with the bus off, a session has no bus tools and keeps its sub-agents", async () => {
  const { host, driver, start } = await rig({ bus: { enabled: false } });
  const id = await start();
  const call = driver.calls[0];
  assert(call.method === "startSession");
  // A panel is not the bus's: it is offered either way.
  assertEquals(call.input.tools?.map((tool) => tool.name), PANEL_TOOLS);
  assertEquals(call.input.withoutNativeSubagents, undefined);
  assertEquals(call.input.instructions, undefined);
  assertEquals(driver.tools.get(id)!.map((tool) => tool.name), PANEL_TOOLS);
  await host.stop();
});

Deno.test("a family that spends its turns is parked until the user refills it", async () => {
  const { host, driver, start, spawn, finish, execute, clock, kinds } =
    await rig({ bus: { unattendedTurns: 3 } });
  const parent = await start();
  const child = await spawn(parent);
  finish(parent, "idle");
  const say = () => {
    clock.now += 61_000;
    return driver.tool(parent, "send_message", { to: child, text: "thanks" });
  };
  // The spawn was one turn; two messages more and the allowance is gone,
  // however slowly they come.
  assertEquals((await say()).isError, false);
  assertEquals((await say()).isError, false);
  const spent = await say();
  assertEquals(spent.isError, true);
  assertStringIncludes(spent.text, "bus.unattendedTurns");
  // The user is told, once, on the session they started.
  await say();
  assertEquals(kinds(parent).filter((k) => k === "helm.bus.parked").length, 1);
  // A report is a turn too: it is recorded and held, and wakes nobody.
  driver.calls = [];
  finish(child, "done");
  await settle();
  assertEquals(driver.calls, []);
  assertEquals(status(host, parent), "idle");
  // Typing to the child does not hand the family its turns back.
  await execute({ kind: "prompt", sessionId: child, text: "go on" });
  finish(child, "went on");
  await settle();
  assertEquals((await say()).isError, true);
  // No agent, and not helm, can refill.
  for (const issuedBy of [`session:${parent}`, "helm"]) {
    const no = await execute({
      kind: "refill-bus-budget",
      sessionId: parent,
      issuedBy,
    });
    assertEquals(no.status, "failed");
  }
  assertEquals(status(host, parent), "idle");
  // The user's tap does, and what was held is then given.
  driver.calls = [];
  const yes = await execute({ kind: "refill-bus-budget", sessionId: child });
  assertEquals(yes.status, "succeeded");
  await settle();
  const told = driver.calls.filter((c) => c.id === parent);
  assertEquals(told.length, 1);
  assert(told[0].method === "prompt");
  assertStringIncludes(told[0].input.text, "done");
  assertEquals((await say()).isError, false);
  await host.stop();
});

Deno.test("what a family has spent survives a restart, and typing to its root refills it", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store, bus: { unattendedTurns: 2 } });
  const parent = await before.start();
  const child = await before.spawn(parent);
  await before.driver.tool(parent, "send_message", { to: child, text: "x" });
  before.finish(child, "done");
  before.finish(parent, "idle");
  await settle();
  await before.host.stop();

  const after = await rig({ store, bus: { unattendedTurns: 2 } });
  await after.execute({ kind: "prompt", sessionId: child, text: "hello" });
  const spent = await after.driver.tool(child, "send_message", {
    to: "parent",
    text: "more",
  });
  assertEquals(spent.isError, true);
  assertStringIncludes(spent.text, "bus.unattendedTurns");
  await after.execute({ kind: "prompt", sessionId: parent, text: "carry on" });
  await settle();
  const ok = await after.driver.tool(child, "send_message", {
    to: "parent",
    text: "more",
  });
  assertEquals(ok.isError, false, ok.text);
  await after.host.stop();
});

Deno.test("plan mode directs nobody, a narrowed parent narrows its family, and an archived one sends nothing", async () => {
  const { host, driver, start, spawn, execute } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  const grandchild = await spawn(child);
  const mode = (id: string) =>
    host.listSessions().find((s) => s.id === id)!.mode;
  await execute({ kind: "set-mode", sessionId: parent, mode: "default" });
  // Narrowing the parent narrows every session it started.
  assertEquals([mode(child), mode(grandchild)], ["default", "default"]);
  // Sandboxed under a sandboxed parent, in a mode that asks before
  // commands, its sandboxed commands must now ask too: its process is
  // closed and starts again so, rather than told the mode as it runs.
  await settle();
  assert(
    driver.calls.some((c) => c.method === "release" && c.id === grandchild),
  );
  // Widening it again widens nobody else.
  await execute({ kind: "set-mode", sessionId: parent, mode: "auto" });
  assertEquals(mode(child), "default");
  // A child the user made wider than its parent takes direction from the user.
  await execute({ kind: "set-mode", sessionId: parent, mode: "default" });
  await execute({ kind: "set-mode", sessionId: child, mode: "auto" });
  const wider = await driver.tool(parent, "send_message", {
    to: child,
    text: "edit the files",
  });
  assertEquals(wider.isError, true);
  assertStringIncludes(wider.text, "only the user may direct it");

  await execute({ kind: "set-mode", sessionId: parent, mode: "plan" });
  assertEquals(mode(child), "plan");
  for (
    const [name, args] of [
      ["spawn_session", { prompt: "more" }],
      ["send_message", { to: child, text: "edit the files" }],
    ] as const
  ) {
    const refused = await driver.tool(parent, name, args);
    assertEquals(refused.isError, true);
    assertStringIncludes(refused.text, "plan mode");
  }
  // The child still reaches its parent, and the parent can still stop it.
  const up = await driver.tool(child, "send_message", {
    to: "parent",
    text: "a question",
  });
  assertEquals(up.isError, false, up.text);
  const stopped = await driver.tool(parent, "stop_session", {
    sessionId: child,
  });
  assertEquals(stopped.isError, false, stopped.text);

  await execute({ kind: "set-mode", sessionId: parent, mode: "auto" });
  await execute({ kind: "archive", sessionId: parent, archived: true });
  for (
    const [from, name, args] of [
      [parent, "spawn_session", { prompt: "more" }],
      [parent, "send_message", { to: child, text: "more" }],
      [child, "send_message", { to: grandchild, text: "more" }],
      [grandchild, "send_message", { to: "parent", text: "more" }],
    ] as const
  ) {
    const outcome = await driver.tool(from, name, args);
    assertEquals(outcome.isError, true);
    assertStringIncludes(outcome.text, "archived");
  }
  await host.stop();
});

/** A call the claims engine has at work: archived, with no parent. */
function claimsCall(store: Store, id: string) {
  store.createSession({
    id,
    provider: "claude",
    title: "a call for claims",
    cwd,
    repoRoot: cwd,
    profile: "~/.claude",
    mode: "default",
    sandbox: false,
    sandboxWritePaths: [],
    role: "claims",
  });
  store.updateSession(id, { status: "working", archived: true });
}

Deno.test("a call helm makes for its claims does not fill the room for a spawn", async () => {
  const { host, driver, start, store } = await rig({
    bus: { maxLiveSessions: 2 },
  });
  const parent = await start();
  claimsCall(store, "claims-1");
  claimsCall(store, "claims-2");
  // The parent and its first child make two, the limit; the claims calls
  // working beside them take no place.
  const spawned = await driver.tool(parent, "spawn_session", { prompt: "x" });
  assertEquals(spawned.isError, false, spawned.text);
  const full = await driver.tool(parent, "spawn_session", { prompt: "y" });
  assertEquals(full.isError, true);
  assertStringIncludes(full.text, "bus.maxLiveSessions");
  await host.stop();
});

Deno.test("a call helm makes for its claims does not fill the room for a wake", async () => {
  const { host, driver, start, spawn, finish, execute, store, clock } =
    await rig({ bus: { maxLiveSessions: 2 } });
  const parent = await start();
  const child = await spawn(parent);
  finish(child, "done");
  await settle();
  finish(parent, "noted");
  await settle();
  await execute({ kind: "prompt", sessionId: parent, text: "go on" });
  claimsCall(store, "claims-1");
  claimsCall(store, "claims-2");
  // Waking the idle child makes two, the limit.
  clock.now += 61_000;
  const woken = await driver.tool(parent, "send_message", {
    to: child,
    text: "once more",
  });
  assertEquals(woken.isError, false, woken.text);
  assertEquals(status(host, child), "working");
  await host.stop();
});

Deno.test("spawns asked for side by side and idle children woken do not pass the limits", async () => {
  const { host, driver, start, spawn, finish, clock } = await rig({
    bus: { maxLiveChildren: 1, maxLiveSessions: 50 },
  });
  const parent = await start();
  const outcomes = await Promise.all(
    [1, 2, 3].map((n) =>
      driver.tool(parent, "spawn_session", {
        prompt: `part ${n}`,
        model: "small",
      })
    ),
  );
  assertEquals(outcomes.filter((o) => !o.isError).length, 1);
  const [first] = host.listSessions().filter((s) => s.parentId === parent);
  finish(first.id, "done");
  await settle();
  clock.now += 61_000;
  const second = await spawn(parent);
  const woken = await driver.tool(parent, "send_message", {
    to: first.id,
    text: "go again",
  });
  assertEquals(woken.isError, true);
  assertStringIncludes(woken.text, "bus.maxLiveChildren");
  assertEquals(status(host, second), "working");
  await host.stop();
});

Deno.test("work the user restarted after it was cut short is reported", async () => {
  const { host, driver, start, spawn, finish, execute } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  finish(parent, "ending my turn");
  await execute({ kind: "interrupt", sessionId: child });
  driver.emit(child, { type: "result", subtype: "error_during_execution" });
  await settle();
  finish(parent, "the child was stopped");
  driver.calls = [];
  await execute({ kind: "prompt", sessionId: child, text: "carry on" });
  finish(child, "ALL DONE");
  await settle();
  const told = driver.calls.filter((c) => c.id === parent);
  assertEquals(told.length, 1);
  assert(told[0].method === "prompt");
  assertStringIncludes(told[0].input.text, "ALL DONE");
  // That report was of finished work, so a further turn of the user's own
  // is not the parent's business.
  finish(parent, "noted");
  driver.calls = [];
  await execute({ kind: "prompt", sessionId: child, text: "and thanks" });
  finish(child, "welcome");
  await settle();
  assertEquals(driver.calls.filter((c) => c.id === parent).length, 0);
  await host.stop();
});

Deno.test("a wait takes the report once when idle is said before the result", async () => {
  const { host, driver, start, spawn } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  const state = (s: string) => ({
    type: "system",
    subtype: "session_state_changed",
    state: s,
  });
  driver.emit(child, state("running"));
  const waiting = driver.tool(parent, "wait_for_session", { sessionId: child });
  await settle();
  driver.calls = [];
  driver.emit(child, claudeEvents.assistant("all green"));
  driver.emit(child, state("idle"));
  driver.emit(child, claudeEvents.result("all green"));
  const outcome = await waiting;
  await settle();
  assertStringIncludes(outcome.text, "all green");
  assertEquals(driver.calls.filter((c) => c.id === parent).length, 0);
  const reports = host.eventsAfter(parent, 0).filter((e) =>
    e.kind === "helm.bus.received" &&
    (e.native as { type: string }).type === "report"
  );
  assertEquals(reports.length, 1);
  assertEquals((reports[0].native as { delivery: string }).delivery, "wait");
  await host.stop();
});

const toSession = (
  driver: Awaited<ReturnType<typeof rig>>["driver"],
  id: string,
) =>
  driver.calls.filter((c) => c.id === id).map((c) =>
    "input" in c ? c.input.text : c.method
  );

Deno.test("a report whose delivery failed is given when the session next runs", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store });
  const parent = await before.start();
  const child = await before.spawn(parent);
  before.driver.emit(parent, claudeEvents.init());
  before.finish(parent, "idle");
  before.driver.failing = "provider could not resume";
  before.finish(child, "THE RESULT");
  await settle();
  assertEquals(status(before.host, parent), "error");
  // Recorded, and not marked as given.
  assertEquals(
    before.kinds(parent).filter((k) => k === "helm.bus.delivered").length,
    0,
  );
  await before.host.stop();

  // The next start gives it, with or without resuming cut-off turns.
  const after = await rig({ store });
  await settle();
  const told = toSession(after.driver, parent);
  assertEquals(told.length, 1);
  assertStringIncludes(told[0], "THE RESULT");
  // Once.
  await after.execute({ kind: "prompt", sessionId: parent, text: "status?" });
  await settle();
  assertEquals(toSession(after.driver, parent).slice(1), ["status?"]);
  await after.host.stop();
});

Deno.test("what an archived session is owed is held, and given when it is unarchived", async () => {
  const { host, driver, start, spawn, finish, execute } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  finish(parent, "idle");
  await execute({ kind: "archive", sessionId: parent, archived: true });
  await settle();
  // Archiving stopped the child. The user has it finish the work after all.
  driver.emit(child, { type: "result", subtype: "error_during_execution" });
  await settle();
  await execute({ kind: "prompt", sessionId: child, text: "finish up" });
  const up = await driver.tool(child, "send_message", {
    to: "parent",
    text: "x",
  });
  assertEquals(up.isError, true);
  driver.calls = [];
  finish(child, "FINISHED AFTER ALL");
  await settle();
  // Recorded for the parent, and not given while it is archived.
  assertEquals(toSession(driver, parent), []);
  await execute({ kind: "archive", sessionId: parent, archived: false });
  await settle();
  const told = toSession(driver, parent);
  assertEquals(told.length, 1);
  assertStringIncludes(told[0], "FINISHED AFTER ALL");
  await host.stop();
});

Deno.test("the user stopping or archiving a session stops what it started, and that is not reported", async () => {
  const { host, driver, start, spawn, finish, execute } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  const grandchild = await spawn(child);
  finish(parent, "ending my turn");
  await settle();
  driver.calls = [];
  await execute({ kind: "interrupt", sessionId: parent });
  await settle();
  assertEquals(
    driver.calls.filter((c) => c.method === "cancel").map((c) => c.id).sort(),
    [parent, child, grandchild].sort(),
  );
  const origin = host.eventsAfter(grandchild, 0).find((e) =>
    e.kind === "helm.interrupt"
  )!.native as { issuedBy: string; origin: { kind: string; reason: string } };
  assertEquals(origin.issuedBy, "helm");
  assertEquals(origin.origin, { kind: "system", reason: "family-stopped" });
  // Their turns end, cut short; nobody above is woken to send them again.
  driver.calls = [];
  for (const id of [grandchild, child]) {
    driver.emit(id, { type: "result", subtype: "error_during_execution" });
    await settle();
  }
  assertEquals(driver.calls, []);
  assertEquals(status(host, parent), "idle");
  assertEquals(status(host, child), "idle");

  // Archiving does the same to a family at work.
  await execute({ kind: "prompt", sessionId: parent, text: "again" });
  await driver.tool(parent, "send_message", { to: child, text: "again" });
  driver.calls = [];
  await execute({ kind: "archive", sessionId: parent, archived: true });
  await settle();
  assertEquals(
    driver.calls.filter((c) => c.method === "cancel").map((c) => c.id),
    [child],
  );
  await host.stop();
});

Deno.test("a parent neither cuts into nor stops a turn the user started in its child", async () => {
  const { host, driver, start, spawn, finish, execute } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  finish(child, "first report");
  await settle();
  await execute({ kind: "prompt", sessionId: child, text: "a word from the user" });
  driver.calls = [];
  const held = await driver.tool(parent, "send_message", {
    to: child,
    text: "drop that and do this",
  });
  assertEquals(held.isError, false, held.text);
  assertStringIncludes(held.text, "held");
  assertEquals(toSession(driver, child), []);
  const stop = await driver.tool(parent, "stop_session", { sessionId: child });
  assertEquals(stop.isError, true);
  assertStringIncludes(stop.text, "only the user stops it");
  // The user's turn ends; then the parent's message starts one of its own.
  finish(child, "answered the user");
  await settle();
  const given = toSession(driver, child);
  assertEquals(given.length, 1);
  assertStringIncludes(given[0], "drop that and do this");
  assertEquals(toSession(driver, parent), []);
  // That turn the bus drove, so it is reported.
  finish(child, "did this");
  await settle();
  assertStringIncludes(toSession(driver, parent)[0], "did this");
  await host.stop();
});

Deno.test("a restart reports no turn twice and none that was the user's alone", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store });
  const parent = await before.start();
  const child = await before.spawn(parent);
  before.driver.emit(child, claudeEvents.init());
  before.finish(parent, "idle");
  before.finish(child, "first report");
  await settle();
  before.finish(parent, "noted");
  await before.execute({ kind: "prompt", sessionId: child, text: "from the user" });
  before.finish(child, "PRIVATE ANSWER TO ALICE");
  await settle();
  // The parent gives the child more work, and helm stops mid-turn.
  await before.driver.tool(parent, "send_message", {
    to: child,
    text: "do more",
  });
  before.finish(parent, "waiting for my child");
  await before.host.stop();
  for (let i = 0; i < 4; i++) {
    const again = await rig({ store, resume: true });
    await settle();
    assertEquals(
      toSession(again.driver, parent).filter((text) =>
        text.includes("PRIVATE ANSWER")
      ),
      [],
    );
    await again.host.stop();
  }
});

Deno.test("a report a wait takes in a turn the user drove does not make that turn reportable", async () => {
  const { host, driver, start, spawn, finish, execute } = await rig();
  const root = await start();
  const middle = await spawn(root);
  const below = await spawn(middle);
  finish(middle, "set my child going");
  await settle();
  finish(root, "noted");
  await settle();
  // The user talks to the middle session, which waits on its own child.
  await execute({ kind: "prompt", sessionId: middle, text: "how is it?" });
  const waiting = driver.tool(middle, "wait_for_session", { sessionId: below });
  await settle();
  finish(below, "BELOW-DONE");
  const wait = await waiting;
  assertStringIncludes(wait.text, "BELOW-DONE");
  driver.calls = [];
  finish(middle, "ANSWER-TO-THE-USER");
  await settle();
  // That turn was the user's: the root is not woken with its answer.
  assertEquals(
    driver.calls.filter((c) =>
      c.id === root && JSON.stringify(c).includes("ANSWER-TO-THE-USER")
    ),
    [],
  );
  await host.stop();
});

Deno.test("with resume off, a report a wait took and the agent never read is given at the next start", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store, bus: { unattendedTurns: 1 } });
  const parent = await before.start();
  const child = await before.spawn(parent);
  before.finish(child, "UNREAD-REPORT");
  await settle();
  const wait = await before.driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  assertStringIncludes(wait.text, "UNREAD-REPORT");
  await before.host.stop();
  const after = await rig({ store, resume: false });
  await settle();
  assertEquals(
    after.driver.calls.filter((c) =>
      c.id === parent && JSON.stringify(c).includes("UNREAD-REPORT")
    ).length,
    1,
  );
  await after.host.stop();
});
