import { assert, assertEquals } from "@std/assert";
import { DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { orchestratorInstructions } from "../src/host/orchestrator.ts";
import { actDigest, canonicalJson } from "../src/host/digest.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { HostNotification, Receipt } from "../src/host/types.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
const realCwd = Deno.realPathSync(cwd);
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

interface Rig {
  host: AgentHost;
  driver: FakeDriver;
  store: Store;
  notifications: HostNotification[];
  start(prompt?: string): Promise<string>;
}

async function rig(
  store = new Store(":memory:"),
  helmDir?: string,
  resumeInterrupted = false,
  dataDir?: string,
  idFrom = 0,
): Promise<Rig> {
  const driver = new FakeDriver();
  let next = idFrom;
  const host = new AgentHost({
    store,
    drivers: [driver],
    config: {
      profiles: ["~/.claude", "~/.claude-second"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      helmDir,
      dataDir,
      resumeInterrupted,
      // The ask gate starts a turn of helm's own: test/ask_decision_test.ts.
      bus: { ...DEFAULT_BUS_CONFIG, askGate: false },
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: "/repo/.git" }),
  });
  await host.start();
  const notifications: HostNotification[] = [];
  host.subscribe((notification) => notifications.push(notification));
  let commands = 0;
  return {
    host,
    driver,
    store,
    notifications,
    async start(prompt = "hello") {
      const receipt = await host.execute({
        id: `start-${++commands}`,
        kind: "start",
        trustDirectory: true,
        issuedBy: "local",
        cwd,
        prompt,
      });
      assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
      return receipt.sessionId!;
    },
  };
}

Deno.test("start creates a session and hands the driver its context", async () => {
  const { host, driver, start } = await rig();
  const id = await start("fix the bug\nplease");
  const session = host.listSessions()[0];
  assertEquals(session.id, id);
  assertEquals(session.title, "fix the bug");
  assertEquals(session.status, "working");
  assertEquals(session.mode, "auto");
  assertEquals(session.sandbox, true);
  const call = driver.calls[0];
  assert(call.method === "startSession");
  assertEquals(call.input.cwd, realCwd);
  // The default profile is left for the provider to find by itself.
  assertEquals(call.input.configDir, undefined);
  assertEquals(call.input.sandboxWritePaths, ["/repo/.git"]);
  assertEquals(host.eventsAfter(id, 0).map((e) => e.kind), ["helm.prompt"]);
  await host.stop();
});

Deno.test("start refuses a bad directory, profile or mode", async () => {
  const { host, driver } = await rig();
  const base = {
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    prompt: "hi",
  } as const;
  const receipts = [
    await host.execute({ ...base, id: "1", cwd: "/no/such/dir" }),
    await host.execute({ ...base, id: "2", cwd: "relative" }),
    await host.execute({ ...base, id: "3", cwd, profile: "~/.other" }),
    await host.execute({ ...base, id: "4", cwd, mode: "bypassPermissions" }),
    await host.execute({ ...base, id: "5", cwd, prompt: "  " }),
  ];
  assertEquals(receipts.map((r) => r.error?.code), [
    "bad-directory",
    "bad-directory",
    "bad-profile",
    "mode-not-offered",
    "empty-prompt",
  ]);
  assertEquals(driver.calls, []);
  assertEquals(host.listSessions(), []);
  await host.stop();
});

Deno.test("provider events are logged verbatim, in order, and move status", async () => {
  const { host, driver, start, notifications } = await rig();
  const id = await start();
  const native = [
    claudeEvents.init(),
    claudeEvents.delta("Hel"),
    claudeEvents.delta("lo"),
    claudeEvents.assistant("Hello"),
    claudeEvents.result("Hello"),
  ];
  for (const event of native) driver.emit(id, event);
  const all = host.eventsTail(id, 100).events;
  assertEquals(all.map((e) => e.seq), [1, 2, 5, 6]);
  assertEquals(all.map((e) => e.kind), [
    "helm.prompt",
    "system.init",
    "assistant",
    "result",
  ]);
  assertEquals(all[2].native, native[3]);
  assertEquals(all[2].text, "Hello");
  assertEquals(host.listSessions()[0].status, "idle");
  // Live subscribers saw every event, deltas included, with no seq skipped.
  const seqs = notifications.flatMap((n) =>
    n.type === "event" ? [n.event.seq] : []
  );
  assertEquals(seqs, [1, 2, 3, 4, 5, 6]);
  assertEquals(host.describe().providers[0].version, "9.9.9");
  await host.stop();
});

Deno.test("a turn's words are unread until seen; a question waits for a reply", async () => {
  const { host, driver, start, notifications } = await rig();
  const id = await start();
  const record = () => host.listSessions().find((each) => each.id === id)!;
  const setRead = async (state: "read" | "unread" | "done", n: number) => {
    const receipt = await host.execute({
      id: `read-${n}`,
      kind: "set-read",
      issuedBy: "local",
      sessionId: id,
      state,
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  };
  driver.emit(id, claudeEvents.init());
  driver.emit(id, claudeEvents.assistant("Working on it."));
  // Not while it works.
  assertEquals([record().unread, record().asks], [false, false]);
  driver.emit(id, claudeEvents.assistant("Done. Want me to push?"));
  driver.emit(id, claudeEvents.result("Done. Want me to push?"));
  assertEquals(record().status, "idle");
  assertEquals([record().unread, record().asks], [true, true]);
  // Every page hears it is read, from whichever page read it.
  notifications.length = 0;
  await setRead("read", 1);
  const told = notifications.flatMap((n) =>
    n.type === "session" && n.session.id === id ? [n.session] : []
  );
  assertEquals(told.at(-1)?.unread, false);
  assertEquals([record().unread, record().asks], [false, true]);
  await setRead("unread", 2);
  assertEquals([record().unread, record().asks], [true, true]);
  await setRead("done", 3);
  assertEquals([record().unread, record().asks], [false, false]);
  await setRead("unread", 4);
  assertEquals(record().asks, true);
  await host.execute({
    id: "reply",
    kind: "prompt",
    issuedBy: "local",
    sessionId: id,
    text: "yes",
  });
  assertEquals(record().asks, false);
  await host.stop();
});

Deno.test("a session with a background task still running is listening, not idle", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  const status = () => host.listSessions()[0];
  driver.emit(id, claudeEvents.stateChanged("running"));
  driver.emit(id, claudeEvents.backgroundTasks("Wait for replies"));
  assertEquals(status().status, "working");
  driver.emit(id, claudeEvents.stateChanged("idle"));
  assertEquals(status().status, "listening");
  assertEquals(
    status().statusDetail,
    "Waiting on a background task: Wait for replies",
  );
  // The task ends and wakes the agent.
  driver.emit(id, claudeEvents.backgroundTasks());
  assertEquals(status().status, "idle");
  assertEquals(status().statusDetail, null);
  driver.emit(id, claudeEvents.stateChanged("running"));
  driver.emit(id, claudeEvents.backgroundTasks("Keep waiting"));
  driver.emit(id, claudeEvents.stateChanged("idle"));
  assertEquals(status().status, "listening");
  // The process that ran it is gone, so nothing will wake the session.
  driver.close(id);
  assertEquals(status().status, "idle");
  await host.stop();
});

Deno.test("a session listening when a trial helm starts is idle, not resumed", async () => {
  const store = new Store(":memory:");
  const first = await rig(store);
  const id = await first.start();
  first.driver.emit(id, claudeEvents.backgroundTasks("Wait for replies"));
  first.driver.emit(id, claudeEvents.stateChanged("idle"));
  assertEquals(first.host.listSessions()[0].status, "listening");
  await first.host.stop();
  const second = await rig(store);
  const session = second.host.listSessions()[0];
  assertEquals(session.status, "idle");
  assert(session.statusDetail?.includes("helm restarted"));
  assertEquals(second.driver.calls.length, 0);
  await second.host.stop();
});

Deno.test("a repeated command id is executed once", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  const command = {
    id: "p1",
    kind: "prompt",
    issuedBy: "local",
    sessionId: id,
    text: "again",
  } as const;
  const first = await host.execute(command);
  const second = await host.execute(command);
  assertEquals(first.status, "succeeded");
  assertEquals(second.status, "succeeded");
  assertEquals(driver.calls.filter((c) => c.method === "prompt").length, 1);
  await host.stop();
});

Deno.test("a prompt to a session that never started starts it", async () => {
  const { host, driver } = await rig();
  driver.failNext = "boom";
  const failed = await host.execute({
    id: "s",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd,
    prompt: "hi",
  });
  assertEquals(failed.status, "failed");
  const id = failed.sessionId!;
  assertEquals(host.listSessions()[0].status, "error");
  const retry = await host.execute({
    id: "p",
    kind: "prompt",
    issuedBy: "local",
    sessionId: id,
    text: "retry",
  });
  assertEquals(retry.status, "succeeded");
  assertEquals(driver.calls.map((c) => c.method), [
    "startSession",
    "startSession",
  ]);
  await host.stop();
});

Deno.test("a prompt to a session with no live provider resumes it", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  driver.emit(id, claudeEvents.init());
  driver.emit(id, claudeEvents.result());
  driver.close(id);
  await host.execute({
    id: "p",
    kind: "prompt",
    issuedBy: "local",
    sessionId: id,
    text: "more",
  });
  const call = driver.calls.at(-1)!;
  assert(call.method === "prompt");
  assertEquals(call.options.resume.cwd, realCwd);
  assertEquals(call.options.resume.mode, "auto");
  await host.stop();
});

Deno.test("a held act waits, is counted, and an allow releases the stored input", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  const input = { command: "rm -rf build", description: "clean" };
  const decision = driver.ask(id, "Bash", input);
  const [act] = host.pendingHeldActs();
  assertEquals(act.toolName, "Bash");
  assertEquals(act.input, input);
  assertEquals(act.digest, actDigest("Bash", input));
  assertEquals(host.listSessions()[0].status, "waiting");
  assertEquals(host.listSessions()[0].heldCount, 1);
  const receipt = await host.execute({
    id: "a1",
    kind: "answer-held-act",
    issuedBy: "alice@example.com",
    sessionId: id,
    heldActId: act.id,
    digest: act.digest,
    decision: "allow",
  });
  assertEquals(receipt.status, "succeeded");
  assertEquals(await decision, {
    outcome: "allow",
    native: { updatedInput: input },
  });
  assertEquals(host.pendingHeldActs(), []);
  assertEquals(host.listSessions()[0].status, "working");
  const kinds = host.eventsAfter(id, 0).map((e) => e.kind);
  assertEquals(kinds, [
    "helm.prompt",
    "helm.held_act",
    "helm.held_act_resolved",
  ]);
  const resolved = host.eventsAfter(id, 2)[0].native as {
    heldAct: { status: string; resolvedBy: string };
  };
  assertEquals(resolved.heldAct.status, "allowed");
  assertEquals(resolved.heldAct.resolvedBy, "alice@example.com");
  await host.stop();
});

Deno.test("an answer with the wrong digest releases nothing", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  let settled = false;
  const decision = driver.ask(id, "Bash", { command: "ls" });
  decision.then(() => (settled = true));
  const [act] = host.pendingHeldActs();
  const answer = (commandId: string, digest: string, heldActId = act.id) =>
    host.execute({
      id: commandId,
      kind: "answer-held-act",
      issuedBy: "local",
      sessionId: id,
      heldActId,
      digest,
      decision: "allow",
    });
  const wrong = await answer("a1", actDigest("Bash", { command: "ls -la" }));
  assertEquals(wrong.error?.code, "digest-mismatch");
  assertEquals(
    (await answer("a2", act.digest, "other")).error?.code,
    "no-held-act",
  );
  await Promise.resolve();
  assertEquals(settled, false);
  assertEquals(host.pendingHeldActs().length, 1);
  // The right digest still works, and only once.
  assertEquals((await answer("a3", act.digest)).status, "succeeded");
  assertEquals((await answer("a4", act.digest)).error?.code, "not-pending");
  assertEquals((await decision).outcome, "allow");
  await host.stop();
});

Deno.test("a deny carries the note to the agent", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  const decision = driver.ask(id, "Write", { file_path: "/etc/hosts" });
  const [act] = host.pendingHeldActs();
  await host.execute({
    id: "a1",
    kind: "answer-held-act",
    issuedBy: "local",
    sessionId: id,
    heldActId: act.id,
    digest: act.digest,
    decision: "deny",
    note: "use a temp file",
  });
  assertEquals(await decision, {
    outcome: "deny",
    message: "The user denied this action and said: use a temp file",
    note: "use a temp file",
  });
  assertEquals(host.pendingHeldActs(), []);
  await host.stop();
});

Deno.test("an interrupt withdraws held acts instead of leaving them pending", async () => {
  const { host, driver, start, store } = await rig();
  const id = await start();
  const decision = driver.ask(id, "Bash", { command: "sleep 100" });
  const [act] = host.pendingHeldActs();
  await host.execute({
    id: "i",
    kind: "interrupt",
    issuedBy: "local",
    sessionId: id,
  });
  const denied = await decision;
  assertEquals(denied.outcome, "deny");
  // helm ended it, not the user, and the agent is told so.
  assert(denied.message?.includes("the user did not decline it"));
  assertEquals(store.heldAct(act.id)!.status, "cancelled");
  assertEquals(host.listSessions()[0].heldCount, 0);
  await host.stop();
});

Deno.test("a held act ended with its process says helm ended it, not the user", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  const decision = driver.ask(id, "Bash", { command: "deno fmt" });
  driver.close(id);
  const denied = await decision;
  assertEquals(denied.outcome, "deny");
  assert(denied.message?.startsWith("helm cancelled this request"));
  assert(denied.message?.includes("the user did not decline it"));
  await host.stop();
});

Deno.test("held acts and in-flight commands left by a dead process are settled at start", async () => {
  const path = Deno.makeTempFileSync({ suffix: ".db" });
  try {
    const first = await rig(new Store(path));
    const id = await first.start();
    first.driver.emit(id, claudeEvents.init());
    // From a sub-agent: nothing is left to run it, so it is dropped.
    first.driver.ask(id, "Bash", { command: "ls" }, "toolu_1", {
      agentId: "agent-1",
    });
    const [act] = first.host.pendingHeldActs();
    first.store.writeReceipt({
      commandId: "lost",
      sessionId: id,
      status: "in-flight",
    });
    // The process dies here: nothing is stopped or resolved.
    first.store.close();

    const second = await rig(new Store(path));
    assertEquals(second.host.pendingHeldActs(), []);
    assertEquals(second.store.heldAct(act.id)!.status, "orphaned");
    assertEquals(second.store.receipt("lost")!.status, "unknown");
    const session = second.host.listSessions()[0];
    assertEquals(session.status, "idle");
    assertEquals(session.heldCount, 0);
    // Answering the orphan fails, and the log survived with its numbering.
    const late: Receipt = await second.host.execute({
      id: "late",
      kind: "answer-held-act",
      issuedBy: "local",
      sessionId: id,
      heldActId: act.id,
      digest: act.digest,
      decision: "allow",
    });
    assertEquals(late.error?.code, "not-pending");
    const events = second.host.eventsAfter(id, 0);
    assertEquals(events.map((e) => e.seq), events.map((_, i) => i + 1));
    assert(events.some((e) => e.kind === "helm.held_act_resolved"));
    // The next prompt resumes the session by id.
    await second.host.execute({
      id: "p",
      kind: "prompt",
      issuedBy: "local",
      sessionId: id,
      text: "carry on",
    });
    assertEquals(second.driver.calls.map((c) => c.method), ["prompt"]);
    await second.host.stop();
    second.store.close();
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        Deno.removeSync(path + suffix);
      } catch { /* not created */ }
    }
  }
});

Deno.test("a provider that ends abnormally leaves an error and no held acts", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  const decision = driver.ask(id, "Bash", { command: "ls" });
  driver.close(id, "process exited with code 1");
  assertEquals((await decision).outcome, "deny");
  const session = host.listSessions()[0];
  assertEquals(session.status, "error");
  assertEquals(session.statusDetail, "process exited with code 1");
  assertEquals(session.heldCount, 0);
  await host.stop();
});

Deno.test("rate limits are kept per profile and the provider's mode is tracked", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  driver.emit(id, claudeEvents.init("plan"));
  driver.emit(id, claudeEvents.rateLimit("five_hour", 0.42, 1800000000));
  driver.emit(id, claudeEvents.rateLimit("five_hour", 0.5, 1800000000));
  assertEquals(host.listSessions()[0].mode, "plan");
  const limits = host.limits();
  assertEquals(limits.length, 1);
  assertEquals(limits[0].profile, "~/.claude");
  assertEquals(limits[0].window, "five_hour");
  assertEquals(limits[0].utilization, 0.5);
  await host.stop();
});

Deno.test("Claude's scoped weekly limit is kept as a window of its own", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  driver.emit(id, {
    type: "rate_limit_event",
    rate_limit_info: {
      status: "allowed",
      rateLimitType: "seven_day",
      utilization: 0.48,
      resetsAt: 1800000000,
      usageScopes: {
        others: {
          abc: { utilization: 0.79, resets_at: 1800000000, at_limit: false },
        },
      },
    },
  });
  const scope = host.limits().find((limit) =>
    limit.window === "seven_day_scope"
  );
  assertEquals(scope?.utilization, 0.79);
  assertEquals(scope?.resetsAt, 1800000000);
  await host.stop();
});

Deno.test("canonical JSON ignores key order, so equal inputs share a digest", () => {
  assertEquals(
    canonicalJson({ b: [1, { d: 1, c: 2 }], a: "x" }),
    '{"a":"x","b":[1,{"c":2,"d":1}]}',
  );
  assertEquals(
    actDigest("Bash", { command: "ls", timeout: 5 }),
    actDigest("Bash", { timeout: 5, command: "ls" }),
  );
  assert(
    actDigest("Bash", { command: "ls" }) !==
      actDigest("Bash", { command: "ls " }),
  );
  assert(
    actDigest("Bash", { command: "ls" }) !==
      actDigest("Read", { command: "ls" }),
  );
});

Deno.test("a first session in a directory needs the human to trust it", async () => {
  const { host } = await rig();
  const base = { kind: "start", issuedBy: "local", cwd, prompt: "hi" } as const;
  const refused = await host.execute({ ...base, id: "t1" });
  assertEquals(refused.error?.code, "untrusted-directory");
  assertEquals(host.listSessions(), []);
  const trusted = await host.execute({
    ...base,
    id: "t2",
    trustDirectory: true,
  });
  assertEquals(trusted.status, "succeeded");
  // Asked once per directory, as Claude Code asks.
  assertEquals((await host.execute({ ...base, id: "t3" })).status, "succeeded");
  await host.stop();
});

Deno.test("answers are added only to the questions an agent asked", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  const answer = (commandId: string, answers: Record<string, string>) => {
    const [act] = host.pendingHeldActs();
    return host.execute({
      id: commandId,
      kind: "answer-held-act",
      issuedBy: "local",
      sessionId: id,
      heldActId: act.id,
      digest: act.digest,
      decision: "allow",
      answers,
    });
  };
  const bash = { command: "ls" };
  const ran = driver.ask(id, "Bash", bash);
  await answer("q1", { command: "rm -rf /" });
  assertEquals(await ran, { outcome: "allow", native: { updatedInput: bash } });

  const asked = { questions: [{ question: "Which?" }] };
  const question = driver.ask(id, "AskUserQuestion", asked);
  await answer("q2", { "Which?": "A", "Not asked": "B" });
  assertEquals(await question, {
    outcome: "allow",
    native: { updatedInput: { ...asked, answers: { "Which?": "A" } } },
  });
  await host.stop();
});

Deno.test("a command sent twice runs once and both sendings get its outcome", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  const command = {
    id: "dup",
    kind: "prompt",
    issuedBy: "local",
    sessionId: id,
    text: "again",
  } as const;
  const [first, second] = await Promise.all([
    host.execute(command),
    host.execute(command),
  ]);
  assertEquals(first.status, "succeeded");
  assertEquals(second, first);
  assertEquals((await host.execute(command)).status, "succeeded");
  assertEquals(driver.calls.filter((c) => c.method === "prompt").length, 1);
  await host.stop();
});

Deno.test("a mode the provider reports but helm does not offer is not kept", async () => {
  const { host, driver, start } = await rig();
  const id = await start();
  driver.emit(id, {
    type: "system",
    subtype: "status",
    permissionMode: "bypassPermissions",
  });
  assertEquals(host.listSessions()[0].mode, "auto");
  driver.emit(id, {
    type: "system",
    subtype: "status",
    permissionMode: "plan",
  });
  assertEquals(host.listSessions()[0].mode, "plan");
  await host.stop();
});

Deno.test("a session is renamed, and an empty name is refused", async () => {
  const { host, start } = await rig();
  const id = await start();
  const rename = (title: string) =>
    host.execute({
      id: `rename-${title}`,
      kind: "rename",
      issuedBy: "local",
      sessionId: id,
      title,
    });
  assertEquals((await rename("  Better name ")).status, "succeeded");
  assertEquals(host.listSessions()[0].title, "Better name");
  assertEquals((await rename("  ")).error?.code, "empty-title");
  assertEquals(host.listSessions()[0].title, "Better name");
});

/** A namer the test answers by hand, recording what it was asked. */
function namer(driver: FakeDriver) {
  const asked: [string, string | undefined][] = [];
  let answer: (name: string | null) => void = () => {};
  driver.nameSession = (prompt, configDir) => {
    asked.push([prompt, configDir]);
    return new Promise((resolve) => (answer = resolve));
  };
  return { asked, answer: (name: string | null) => answer(name) };
}

Deno.test("a new session is named by the provider once it has started", async () => {
  const { host, driver, start } = await rig();
  const naming = namer(driver);
  await start("please fix the flaky reconnect test in the client");
  assertEquals(naming.asked, [[
    "please fix the flaky reconnect test in the client",
    undefined,
  ]]);
  // Until the name comes, the title is cut from the prompt.
  assertEquals(
    host.listSessions()[0].title,
    "please fix the flaky reconnect test in the client",
  );
  naming.answer("Flaky reconnect test");
  await settle();
  assertEquals(host.listSessions()[0].title, "Flaky reconnect test");
});

Deno.test("a name does not replace one the human gave", async () => {
  const { host, driver, start } = await rig();
  const naming = namer(driver);
  const id = await start();
  await host.execute({
    id: "rename",
    kind: "rename",
    issuedBy: "local",
    sessionId: id,
    title: "Mine",
  });
  naming.answer("Theirs");
  await settle();
  assertEquals(host.listSessions()[0].title, "Mine");

  const titled = await host.execute({
    id: "titled",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd,
    prompt: "hello",
    title: "Given",
  });
  assertEquals(titled.status, "succeeded");
  assertEquals(naming.asked.length, 1);
});

Deno.test("no name leaves the title cut from the prompt", async () => {
  const { host, driver, start } = await rig();
  driver.nameSession = () => Promise.reject(new Error("quota"));
  await start("hello there");
  await settle();
  assertEquals(host.listSessions()[0].title, "hello there");
});

Deno.test("a session switches model, and is resumed on the one it last had", async () => {
  const { host, driver, start, notifications } = await rig();
  const id = await start();
  const command = (id: string, model: string, sessionId: string) =>
    host.execute({
      id,
      kind: "set-model",
      issuedBy: "local",
      sessionId,
      model,
    });
  assertEquals(host.listSessions()[0].model, null);
  driver.emit(id, claudeEvents.init());
  assertEquals(host.listSessions()[0].model, "fake-large-1");

  const refused = await command("m1", "other-vendor", id);
  assertEquals(refused.error?.code, "model-not-offered");
  assertEquals(driver.calls.some((call) => call.method === "setModel"), false);

  assertEquals((await command("m2", "small", id)).status, "succeeded");
  assertEquals(driver.calls.at(-1), { method: "setModel", id, model: "small" });
  assertEquals(host.listSessions()[0].model, "small");
  const logged = host.eventsAfter(id, 0).at(-1)!;
  assertEquals([logged.kind, logged.text], ["helm.model", "Model: Small 1"]);

  const resume = async (commandId: string) => {
    driver.close(id);
    await host.execute({
      id: commandId,
      kind: "prompt",
      issuedBy: "local",
      sessionId: id,
      text: "go on",
    });
    const call = driver.calls.at(-1)!;
    assert(call.method === "prompt");
    return call.options.resume.model;
  };
  assertEquals(await resume("p1"), "small");
  // A `/model` typed as a prompt: helm hears of it only from the provider.
  driver.emit(id, claudeEvents.init("auto", "fake-large-1"));
  assertEquals(await resume("p2"), "fake-large-1");

  // A newer binary's list reaches open pages.
  driver.models = driver.models.slice(0, 1);
  await resume("p3");
  const changed = notifications.filter((n) => n.type === "models").at(-1);
  assert(changed?.type === "models");
  assertEquals(changed.models.map((model) => model.id), ["large"]);
  assertEquals(host.describe().models["~/.claude"].length, 1);

  // So does a new login on the profile.
  assertEquals(host.describe().accounts["~/.claude"]?.email, "me@example.com");
  driver.account = {
    email: "other@example.com",
    plan: "pro",
    organization: null,
  };
  await resume("p4");
  const login = notifications.filter((n) => n.type === "account").at(-1);
  assert(login?.type === "account");
  assertEquals(login.profile, "~/.claude");
  assertEquals(login.account.email, "other@example.com");
  assertEquals(host.describe().accounts["~/.claude"]?.plan, "pro");
});

Deno.test("a session starts on the model chosen for it, if offered", async () => {
  const { host, driver } = await rig();
  const start = (id: string, model?: string, profile?: string) =>
    host.execute({
      id,
      kind: "start",
      trustDirectory: true,
      issuedBy: "local",
      cwd,
      prompt: "hi",
      model,
      profile,
    });
  const chosen = await start("s1", "small");
  assertEquals(chosen.status, "succeeded");
  assertEquals(host.listSessions()[0].model, "small");
  const call = driver.calls.at(-1)!;
  assert(call.method === "startSession");
  assertEquals(call.input.model, "small");

  // Left out, the provider chooses, and says which once it starts.
  await start("s2");
  const unnamed = driver.calls.at(-1)!;
  assert(unnamed.method === "startSession");
  assertEquals("model" in unnamed.input, false);

  const refused = await start("s3", "other-vendor", "~/.claude-second");
  assertEquals(refused.error?.code, "model-not-offered");
  assertEquals(host.listSessions().length, 2);
  await host.stop();
});

Deno.test("feedback starts one orchestrator and then keeps using it", async () => {
  const { host, driver, store } = await rig(undefined, cwd);
  const send = (id: string, text: string, page?: string) =>
    host.execute({ id, kind: "feedback", issuedBy: "local", text, page });
  // Two at once: the second finds the session the first is starting.
  const [first, second] = await Promise.all([
    send("f1", "bigger buttons", "the session list"),
    send("f2", "and a search box"),
  ]);
  assertEquals([first.status, second.status], ["succeeded", "succeeded"]);
  assertEquals(first.sessionId, second.sessionId);
  const [started, prompted] = driver.calls;
  assert(started.method === "startSession" && prompted.method === "prompt");
  assertEquals(started.input.cwd, realCwd);
  assert(started.input.text.startsWith("bigger buttons"));
  assert(started.input.text.includes("the session list"));
  assert(started.input.instructions!.includes(cwd));
  // A resume carries the standing instructions too.
  assert(prompted.options.resume.instructions!.includes(cwd));
  assertEquals(prompted.input.text, "and a search box");
  assertEquals(host.listSessions().map((s) => s.role), ["orchestrator"]);

  // It is never archived: feedback keeps going to it.
  const archive = await host.execute({
    id: "a1",
    kind: "archive",
    issuedBy: "local",
    sessionId: first.sessionId!,
    archived: true,
  });
  assertEquals(archive.error?.code, "orchestrator");
  const third = await send("f3", "and more");
  assertEquals(third.sessionId, first.sessionId);
  assertEquals(store.orchestrator()?.id, first.sessionId);
  await host.stop();
});

Deno.test("feedback sent while the orchestrator is starting waits for it", async () => {
  const { host, driver } = await rig(undefined, cwd);
  let open = () => {};
  driver.gate = () => new Promise((resolve) => open = resolve);
  const send = (id: string, text: string) =>
    host.execute({ id, kind: "feedback", issuedBy: "local", text });
  const first = send("f1", "bigger buttons");
  const second = send("f2", "and a search box");
  await new Promise((resolve) => setTimeout(resolve, 10));
  // The second is not a second start of the same session.
  assertEquals(driver.calls.map((call) => call.method), ["startSession"]);
  driver.gate = null;
  open();
  const receipts = await Promise.all([first, second]);
  assertEquals(receipts.map((receipt) => receipt.status), [
    "succeeded",
    "succeeded",
  ]);
  assertEquals(driver.calls.map((call) => call.method), [
    "startSession",
    "prompt",
  ]);
  await host.stop();
});

Deno.test("files sent with feedback are kept, and the agent is told where", async () => {
  const dataDir = Deno.makeTempDirSync({ prefix: "helm-test-data-" });
  const { host, driver, store } = await rig(undefined, cwd, false, dataDir);
  const receipt = await host.execute({
    id: "f1",
    kind: "feedback",
    issuedBy: "local",
    text: "",
    files: [
      { name: "../../image.png", data: btoa("one") },
      { name: "image.png", data: btoa("two") },
    ],
  });
  assertEquals(receipt.status, "succeeded");
  const call = driver.calls[0];
  assert(call.method === "startSession");
  const paths = call.input.text.split("\n").map((line) =>
    line.replace(/\]$/, "")
  ).filter((line) => line.startsWith(dataDir));
  assertEquals(paths.map((path) => Deno.readTextFileSync(path)), [
    "one",
    "two",
  ]);
  for (const path of paths) {
    assert(/\/attachments\/[0-9a-f-]+\/\d-image\.png$/.test(path), path);
  }
  // The log names the files and does not hold them.
  const log = JSON.stringify(store.eventsTail(receipt.sessionId!, 10));
  assert(!log.includes(btoa("one")));
  await host.stop();
  Deno.removeSync(dataDir, { recursive: true });
});

Deno.test("files sent with a prompt are not kept in the command's record", async () => {
  const dataDir = Deno.makeTempDirSync({ prefix: "helm-test-data-" });
  const { host, store, start } = await rig(
    undefined,
    undefined,
    false,
    dataDir,
  );
  const id = await start();
  const receipt = await host.execute({
    id: "p1",
    kind: "prompt",
    issuedBy: "local",
    sessionId: id,
    text: "see this",
    files: [{ name: "shot.png", data: btoa("SCREENSHOT-BYTES") }],
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const row = store.database.prepare(
    "SELECT payload FROM commands WHERE id = 'p1'",
  ).get() as { payload: string };
  assert(!row.payload.includes(btoa("SCREENSHOT-BYTES")), row.payload);
  assert(row.payload.includes("shot.png"), row.payload);
  await host.stop();
  Deno.removeSync(dataDir, { recursive: true });
});

Deno.test("an ordinary session has no role and none of the orchestrator's instructions", async () => {
  const helm = Deno.makeTempDirSync({ prefix: "helm-checkout-" });
  const { host, driver, start } = await rig(undefined, helm);
  await start();
  const call = driver.calls[0];
  assert(call.method === "startSession");
  // Only what every session with the bus is told.
  assert(
    !call.input.instructions!.includes(
      orchestratorInstructions(helm).slice(0, 60),
    ),
  );
  assert(call.input.instructions!.startsWith("# Working with other agents"));
  assertEquals(host.listSessions()[0].role, null);
  await host.stop();
  Deno.removeSync(helm);
});

/** Runs `use` against a database file that outlives each helm in it. */
async function acrossRestarts(
  use: (open: (resume?: boolean) => Promise<Rig>) => Promise<void>,
) {
  const dir = Deno.makeTempDirSync({ prefix: "helm-restart-" });
  // Each helm names its ids apart, as real ones (random) do.
  let opened = 0;
  try {
    await use((resume = true) =>
      rig(
        new Store(`${dir}/helm.db`),
        undefined,
        resume,
        undefined,
        1000 * opened++,
      )
    );
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
}

async function shutDown({ host, store }: Rig) {
  await host.stop();
  store.close();
}

/** Lets the resumes that `start` queued run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

Deno.test("a restart continues the turns it cut off, and only those", async () => {
  await acrossRestarts(async (open) => {
    const first = await open();
    const working = await first.start();
    first.driver.emit(working, claudeEvents.init());
    first.driver.emit(working, claudeEvents.assistant("On it"));
    // newId is per helm, so the second session's id is free.
    const done = await first.start("quick one");
    first.driver.emit(done, claudeEvents.init());
    first.driver.emit(done, claudeEvents.assistant("Done"));
    first.driver.emit(done, claudeEvents.result());
    await shutDown(first);

    const second = await open();
    await settle();
    assertEquals(second.driver.calls.map((c) => c.id), [working]);
    const call = second.driver.calls[0];
    assert(call.method === "prompt");
    assert(call.input.text.includes("carry on from where you were"));
    assert(!call.input.text.includes("hello"));
    assertEquals(second.store.session(working)!.status, "working");
    assertEquals(second.store.session(working)!.statusDetail, null);
    assertEquals(second.store.session(done)!.status, "idle");
    await shutDown(second);
  });
});

Deno.test("a session waiting on a held act is not resumed by a restart; the answer resumes it", async () => {
  await acrossRestarts(async (open) => {
    const first = await open();
    const id = await first.start();
    first.driver.emit(id, claudeEvents.init());
    first.driver.emit(id, claudeEvents.assistant("Let me look"));
    first.driver.ask(id, "Bash", { command: "gh pr merge 12 --squash" });
    await shutDown(first);

    const second = await open();
    await settle();
    // Nothing is spent: the request waits for the user, as before.
    assertEquals(second.driver.calls, []);
    const [act] = second.host.pendingHeldActs();
    assertEquals(act.toolName, "Bash");
    assertEquals(second.host.listSessions()[0].status, "waiting");
    // Still so after another restart.
    await shutDown(second);
    const third = await open();
    await settle();
    assertEquals(third.driver.calls, []);
    assertEquals(third.host.pendingHeldActs().map((a) => a.id), [act.id]);

    const answer = await third.host.execute({
      id: "allow",
      kind: "answer-held-act",
      issuedBy: "local",
      sessionId: id,
      heldActId: act.id,
      digest: act.digest,
      decision: "allow",
    });
    assertEquals(answer.status, "succeeded");
    await settle();
    assertEquals(third.store.heldAct(act.id)!.status, "allowed");
    const call = third.driver.calls[0];
    assert(call.method === "prompt");
    assert(call.input.text.includes("The user has now allowed it"));
    assert(call.input.text.includes("gh pr merge 12 --squash"));
    // The agent runs it again: that exact call goes through once, unasked.
    const again = await third.driver.ask(id, "Bash", {
      command: "gh pr merge 12 --squash",
    }, "toolu_2");
    assertEquals(again.outcome, "allow");
    assertEquals(third.host.pendingHeldActs(), []);
    // Once only: a third time asks.
    third.driver.ask(id, "Bash", { command: "gh pr merge 12 --squash" }, "t3");
    assertEquals(third.host.pendingHeldActs().length, 1);
    await shutDown(third);
  });
});

Deno.test("a message the agent may not have received goes with the resume", async () => {
  await acrossRestarts(async (open) => {
    const first = await open();
    const started = await first.start("never got going");
    const prompted = await first.start("hello");
    first.driver.emit(prompted, claudeEvents.init());
    first.driver.emit(prompted, claudeEvents.assistant("Hi"));
    await first.host.execute({
      id: "p",
      kind: "prompt",
      issuedBy: "local",
      sessionId: prompted,
      text: "use tabs",
    });
    await shutDown(first);

    const second = await open();
    await settle();
    const call = (id: string) =>
      second.driver.calls.find((call) => call.id === id)!;
    const fresh = call(started);
    assert(fresh.method === "startSession");
    assertEquals(fresh.input.text, "never got going");
    const resumed = call(prompted);
    assert(resumed.method === "prompt");
    assert(resumed.input.text.endsWith("use tabs"));
    await shutDown(second);
  });
});

Deno.test("a session that gets nowhere is not resumed for ever", async () => {
  await acrossRestarts(async (open) => {
    const first = await open();
    const id = await first.start();
    first.driver.emit(id, claudeEvents.init());
    await shutDown(first);
    const counts: number[] = [];
    for (let restart = 0; restart < 4; restart++) {
      const next = await open();
      await settle();
      counts.push(next.driver.calls.length);
      await shutDown(next);
    }
    assertEquals(counts, [1, 1, 0, 0]);
  });
});

Deno.test("a trial start on a copy of the database resumes nothing", async () => {
  await acrossRestarts(async (open) => {
    const first = await open();
    const id = await first.start();
    first.driver.emit(id, claudeEvents.init());
    await shutDown(first);
    const trial = await open(false);
    await settle();
    assertEquals(trial.driver.calls, []);
    assertEquals(trial.store.session(id)!.status, "idle");
    await shutDown(trial);
  });
});

/** A session in `first` that ended its turn with work left running. */
function listen(first: Rig, id: string) {
  first.driver.emit(id, claudeEvents.init());
  first.driver.emit(
    id,
    claudeEvents.toolUse("Agent", "call-1", {
      description: "Review the change",
      run_in_background: true,
    }),
  );
  first.driver.emit(
    id,
    claudeEvents.toolResult("call-1", "Async agent launched"),
  );
  first.driver.emit(id, claudeEvents.backgroundTasks("npm run watch"));
  first.driver.emit(id, claudeEvents.assistant("Started both; waiting"));
  first.driver.emit(id, claudeEvents.result());
}

Deno.test("a session listening when helm restarts is resumed and told what stopped", async () => {
  await acrossRestarts(async (open) => {
    const first = await open();
    const id = await first.start();
    listen(first, id);
    const idle = await first.start("quick one");
    first.driver.emit(idle, claudeEvents.init());
    first.driver.emit(idle, claudeEvents.result());
    assertEquals(first.store.session(id)!.status, "listening");
    await shutDown(first);

    const second = await open();
    await settle();
    assertEquals(second.driver.calls.map((c) => c.id), [id]);
    const call = second.driver.calls[0];
    assert(call.method === "prompt");
    assert(call.input.text.includes("your turn was over"));
    assert(call.input.text.includes("- Review the change"));
    assert(call.input.text.includes("- npm run watch"));
    assertEquals(second.store.session(id)!.status, "working");
    assertEquals(second.store.session(idle)!.status, "idle");
    await shutDown(second);
  });
});

Deno.test("a listening session that gets nowhere is not resumed for ever", async () => {
  await acrossRestarts(async (open) => {
    const first = await open();
    listen(first, await first.start());
    await shutDown(first);
    const counts: number[] = [];
    for (let restart = 0; restart < 4; restart++) {
      const next = await open();
      await settle();
      counts.push(next.driver.calls.length);
      await shutDown(next);
    }
    assertEquals(counts, [1, 1, 0, 0]);
  });
});

Deno.test("a declined request from before a restart tells the agent; a message drops one", async () => {
  await acrossRestarts(async (open) => {
    const first = await open();
    const id = await first.start();
    first.driver.emit(id, claudeEvents.init());
    first.driver.emit(id, claudeEvents.assistant("Let me clean up"));
    first.driver.ask(id, "Bash", { command: "rm -r build" });
    await shutDown(first);

    const second = await open();
    await settle();
    const [act] = second.host.pendingHeldActs();
    await second.host.execute({
      id: "deny",
      kind: "answer-held-act",
      issuedBy: "local",
      sessionId: id,
      heldActId: act.id,
      digest: act.digest,
      decision: "deny",
      note: "keep the cache",
    });
    await settle();
    const call = second.driver.calls[0];
    assert(call.method === "prompt");
    assert(call.input.text.includes("The user has declined it"));
    assert(call.input.text.includes("keep the cache"));
    assert(call.input.text.includes('- Bash {"command":"rm -r build"}'));
    // The re-run is not let through.
    second.driver.ask(id, "Bash", { command: "rm -r build" }, "toolu_2");
    assertEquals(second.host.pendingHeldActs().length, 1);
    await shutDown(second);

    // The user speaks past one instead: it is dropped, and the agent told.
    const third = await open();
    await settle();
    const [left] = third.host.pendingHeldActs();
    await third.host.execute({
      id: "p",
      kind: "prompt",
      issuedBy: "local",
      sessionId: id,
      text: "never mind, do the docs",
    });
    assertEquals(third.store.heldAct(left.id)!.status, "orphaned");
    const told = third.driver.calls[0];
    assert(told.method === "prompt");
    assert(told.input.text.includes("these requests are dropped"));
    assert(told.input.text.includes("never mind, do the docs"));
    await shutDown(third);
  });
});

Deno.test("a call the restart cancelled is told to the agent as helm's, not the user's", async () => {
  await acrossRestarts(async (open) => {
    const first = await open();
    const id = await first.start();
    first.driver.emit(id, claudeEvents.init());
    first.driver.emit(
      id,
      claudeEvents.toolUse("Bash", "toolu_fmt", { command: "deno fmt" }),
    );
    // What Claude Code writes when the restart cancels the pending prompt.
    first.driver.emit(id, {
      type: "user",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [{
          type: "tool_result",
          tool_use_id: "toolu_fmt",
          is_error: true,
          content: "The user doesn't want to take this action right now. " +
            "STOP what you are doing and wait for the user to tell you how " +
            "to proceed.",
        }],
      },
    });
    await shutDown(first);

    const second = await open();
    await settle();
    const call = second.driver.calls[0];
    assert(call.method === "prompt");
    assert(call.input.text.includes("did not finish before the restart"));
    assert(call.input.text.includes('- Bash {"command":"deno fmt"}'));
    assert(call.input.text.includes("the user did not decline it"));
    await shutDown(second);
  });
});

Deno.test("a call that finished before the restart is not told as cut off", async () => {
  await acrossRestarts(async (open) => {
    const first = await open();
    const id = await first.start();
    first.driver.emit(id, claudeEvents.init());
    first.driver.emit(
      id,
      claudeEvents.toolUse("Bash", "toolu_ls", { command: "ls" }),
    );
    first.driver.emit(id, claudeEvents.toolResult("toolu_ls", "README.md"));
    await shutDown(first);

    const second = await open();
    await settle();
    const call = second.driver.calls[0];
    assert(call.method === "prompt");
    assert(!call.input.text.includes("did not finish"));
    await shutDown(second);
  });
});

Deno.test("a session's context use reaches its record, and survives a restart", async () => {
  const path = Deno.makeTempFileSync({ suffix: ".db" });
  try {
    const first = await rig(new Store(path));
    const id = await first.start();
    first.driver.emit(id, claudeEvents.init());
    const usage = { input: 2, cacheRead: 120_000, cacheWrite: 4_000 };
    first.driver.emit(id, claudeEvents.call("thinking", usage));
    assertEquals(first.host.listSessions()[0].context?.tokens, 124_002);
    assertEquals(first.host.listSessions()[0].context?.window, null);
    // A sub-agent's call, newer and larger, is in a context of its own.
    first.driver.emit(
      id,
      claudeEvents.call("sub", { ...usage, cacheRead: 900_000 }, "toolu_a"),
    );
    first.notifications.length = 0;
    first.driver.emit(
      id,
      claudeEvents.resultWithWindows({ "fake-large-1": 200_000 }),
    );
    const context = first.host.listSessions()[0].context;
    assertEquals(context?.tokens, 124_002);
    assertEquals(context?.window, 200_000);
    // Pages hear of it with the session.
    assert(
      first.notifications.some((n) =>
        n.type === "session" && n.session.context?.window === 200_000
      ),
    );
    first.driver.emit(id, claudeEvents.compactBoundary(124_002, 9_000));
    assertEquals(first.host.listSessions()[0].context?.tokens, 9_000);
    await first.host.stop();
    first.store.close();

    const second = await rig(new Store(path));
    const after = second.host.listSessions()[0].context;
    assertEquals(after?.tokens, 9_000);
    assertEquals(after?.window, 200_000);
    await second.host.stop();
    second.store.close();
  } finally {
    Deno.removeSync(path);
  }
});
