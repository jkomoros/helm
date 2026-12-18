import { assert, assertEquals } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { foldActivity } from "../src/host/tasks.ts";
import type { SessionRecord } from "../src/host/types.ts";
import { claudeEvents, codexEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

async function rig(store = new Store(":memory:"), idleReleaseMinutes = 0) {
  const claude = new FakeDriver();
  const codex = new FakeDriver("codex");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [claude, codex],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: false,
      idleReleaseMinutes,
      resumeInterrupted: true,
    },
    newId: () => `id-${++next}-${crypto.randomUUID().slice(0, 4)}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  return {
    host,
    claude,
    codex,
    store,
    async start(provider: "claude" | "codex" = "claude") {
      const receipt = await host.execute({
        id: crypto.randomUUID(),
        kind: "start",
        provider,
        trustDirectory: true,
        issuedBy: "local",
        cwd,
        prompt: "hello",
      });
      return receipt.sessionId!;
    },
    session(id: string): SessionRecord {
      return host.listSessions().find((session) => session.id === id)!;
    },
    async stop() {
      await host.stop();
      store.close();
    },
  };
}

const tree = (session: SessionRecord) =>
  session.subagents.map((agent) =>
    `${agent.parentId ?? "-"}>${agent.id}:${agent.description}:${agent.state}`
  );

/** A Claude sub-agent started in the background, as Claude Code reports it. */
function startBackgroundAgent(
  driver: FakeDriver,
  id: string,
  call: string,
  task: string,
  description: string,
) {
  driver.emit(
    id,
    claudeEvents.toolUse("Agent", call, {
      description,
      prompt: "do it",
      run_in_background: true,
    }),
  );
  driver.emit(id, claudeEvents.backgroundTaskList([{ id: task, description }]));
  driver.emit(
    id,
    claudeEvents.taskStarted(task, call, description, {
      background: true,
      agent: true,
    }),
  );
  driver.emit(id, claudeEvents.toolResult(call, "Async agent launched"));
}

Deno.test("a sub-agent left running after the turn keeps the session at work", async () => {
  const { claude, start, session, stop } = await rig();
  const id = await start();
  claude.emit(id, claudeEvents.init());
  startBackgroundAgent(claude, id, "call-1", "task-1", "Build the tree");
  claude.emit(id, claudeEvents.result());
  // Its turn is over, but it is not idle.
  assertEquals(session(id).status, "listening");
  assertEquals(session(id).running, ["Build the tree"]);
  assertEquals(tree(session(id)), ["->call-1:Build the tree:running"]);

  claude.emit(
    id,
    claudeEvents.taskNotification("task-1", "call-1", "completed"),
  );
  claude.emit(id, claudeEvents.backgroundTaskList([]));
  assertEquals(session(id).running, []);
  assertEquals(session(id).status, "idle");
  assertEquals(tree(session(id)), ["->call-1:Build the tree:done"]);
  await stop();
});

Deno.test("sub-agents nest under the sub-agent that started them", async () => {
  const { claude, start, session, stop } = await rig();
  const id = await start();
  claude.emit(id, claudeEvents.toolUse("Agent", "a", { description: "Outer" }));
  claude.emit(
    id,
    claudeEvents.toolUse("Agent", "b", { description: "Middle" }, "a"),
  );
  claude.emit(
    id,
    claudeEvents.toolUse("Task", "c", { description: "Inner" }, "b"),
  );
  claude.emit(id, claudeEvents.toolUse("Bash", "d", { command: "ls" }, "c"));
  claude.emit(id, claudeEvents.toolResult("c", "inner done", "b"));
  assertEquals(tree(session(id)), [
    "->a:Outer:running",
    "a>b:Middle:running",
    "b>c:Inner:done",
  ]);
  claude.emit(id, {
    type: "user",
    parent_tool_use_id: "a",
    message: {
      role: "user",
      content: [{
        type: "tool_result",
        tool_use_id: "b",
        content: "no",
        is_error: true,
      }],
    },
  });
  assertEquals(session(id).subagents[1].state, "failed");
  await stop();
});

Deno.test("a turn's end stops what ran in it, but not what runs in the background", async () => {
  const { claude, start, session, stop } = await rig();
  const id = await start();
  claude.emit(id, claudeEvents.taskStarted("fg", "call-fg", "npm test"));
  startBackgroundAgent(claude, id, "call-bg", "bg", "Long job");
  // A command the background sub-agent runs in its own foreground.
  claude.emit(
    id,
    claudeEvents.taskStarted("nested", "call-n", "deno task test", {
      parentTask: "bg",
    }),
  );
  claude.emit(id, claudeEvents.result());
  assertEquals(session(id).running, ["Long job", "deno task test"]);
  await stop();
});

Deno.test("a restart records what it cut off, and tells a resumed turn", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-restart-" });
  try {
    const first = await rig(new Store(`${dir}/helm.db`));
    const id = await first.start();
    first.claude.emit(id, claudeEvents.init());
    first.claude.emit(id, claudeEvents.assistant("Starting it"));
    // Cut off mid-turn, with a sub-agent running in the background.
    startBackgroundAgent(first.claude, id, "call-1", "task-1", "Long job");
    await first.stop();

    const second = await rig(new Store(`${dir}/helm.db`));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const session = second.session(id);
    assertEquals(session.running, []);
    assertEquals(tree(session), ["->call-1:Long job:stopped"]);
    const stopped = second.host.eventsAfter(id, 0).filter((event) =>
      event.kind === "helm.tasks_stopped"
    );
    assertEquals(stopped.length, 1);
    const [call] = second.claude.calls;
    assert(call.method === "prompt");
    assert(call.input.text.includes("- Long job"));
    await second.stop();

    // The record stands: a third start finds nothing left to stop.
    const third = await rig(new Store(`${dir}/helm.db`));
    assertEquals(
      third.host.eventsAfter(id, 0).filter((event) =>
        event.kind === "helm.tasks_stopped"
      ).length,
      1,
    );
    assertEquals(tree(third.session(id)), ["->call-1:Long job:stopped"]);
    await third.stop();
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

/**
 * Two sessions cut off with a sub-agent running, one of them archived and at
 * rest, as a store left them; then helm starts again on that store.
 */
async function restartedWithArchived(dir: string) {
  const first = await rig(new Store(`${dir}/helm.db`));
  const live = await first.start();
  const archived = await first.start();
  for (const id of [live, archived]) {
    startBackgroundAgent(first.claude, id, `call-${id}`, `task-${id}`, "Job");
  }
  await first.stop();
  const store = new Store(`${dir}/helm.db`);
  store.updateSession(archived, { archived: true, status: "idle" }, {
    touch: false,
  });
  const second = await rig(store);
  const stopped = (id: string) =>
    second.host.eventsAfter(id, 0).filter((event) =>
      event.kind === "helm.tasks_stopped"
    );
  return { second, live, archived, stopped };
}

Deno.test("start leaves an archived session's fold, and its cut-off, until it is opened", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-restart-" });
  try {
    const { second, live, archived, stopped } = await restartedWithArchived(
      dir,
    );
    // The live session's cut-off is recorded at start, as before.
    assertEquals(stopped(live).length, 1);
    assertEquals(tree(second.session(live)), [`->call-${live}:Job:stopped`]);
    // The archived one is not folded: its row lists nothing yet.
    assertEquals(stopped(archived).length, 0);
    assertEquals(second.session(archived).subagents, []);
    assertEquals(second.session(archived).running, []);

    // Opened, it is folded: the cut-off is recorded once, and its row sent.
    const rows: SessionRecord[] = [];
    second.host.subscribe((notification) => {
      if (
        notification.type === "session" &&
        notification.session.id === archived
      ) rows.push(notification.session);
    });
    second.host.sessionOverview(archived);
    assertEquals(stopped(archived).length, 1);
    assertEquals(rows.length > 0, true);
    assertEquals(tree(rows.at(-1)!), [`->call-${archived}:Job:stopped`]);
    assertEquals(rows.at(-1)!.running, []);
    assertEquals(tree(second.session(archived)), [
      `->call-${archived}:Job:stopped`,
    ]);
    second.host.sessionOverview(archived);
    assertEquals(stopped(archived).length, 1);
    await second.stop();
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("unarchiving a session start skipped folds it, the cut-off first", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-restart-" });
  try {
    const { second, archived, stopped } = await restartedWithArchived(dir);
    await second.host.execute({
      id: crypto.randomUUID(),
      kind: "archive",
      issuedBy: "local",
      sessionId: archived,
      archived: false,
    });
    const [cutOff] = stopped(archived);
    assert(cutOff);
    assertEquals(stopped(archived).length, 1);
    // Recorded before anything newer: here, the unarchiving itself.
    const unarchived = second.host.eventsAfter(archived, 0).find((event) =>
      event.kind === "helm.archived"
    );
    assert(unarchived && unarchived.seq > cutOff.seq);
    assertEquals(second.session(archived).running, []);
    assertEquals(tree(second.session(archived)), [
      `->call-${archived}:Job:stopped`,
    ]);
    await second.stop();
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a provider process that ends takes its background work with it", async () => {
  const { claude, start, session, stop } = await rig();
  const id = await start();
  startBackgroundAgent(claude, id, "call-1", "task-1", "Long job");
  claude.emit(id, claudeEvents.result());
  claude.close(id);
  assertEquals(session(id).running, []);
  assertEquals(session(id).subagents[0].state, "stopped");
  await stop();
});

Deno.test("an idle session is not released while it has work running", async () => {
  const { host, claude, start, session, stop } = await rig(
    new Store(":memory:"),
    // Released 30 ms after going idle.
    0.0005,
  );
  const id = await start();
  startBackgroundAgent(claude, id, "call-1", "task-1", "Long job");
  claude.emit(id, claudeEvents.result());
  await new Promise((resolve) => setTimeout(resolve, 80));
  assertEquals(claude.calls.filter((c) => c.method === "release"), []);
  claude.emit(id, claudeEvents.taskNotification("task-1", "call-1", "failed"));
  assertEquals(session(id).subagents[0].state, "failed");
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert(claude.calls.some((c) => c.method === "release"));
  assertEquals(host.listSessions()[0].running, []);
  await stop();
});

Deno.test("Codex sub-agents are listed, nested, and followed to their end", async () => {
  const { codex, start, session, stop } = await rig();
  const id = await start("codex");
  const own = `thread-${id}`;
  const spawn = (
    thread: string,
    call: string,
    child: string,
    status = "completed",
  ) =>
    codexEvents.item(
      thread,
      status === "inProgress" ? "started" : "completed",
      {
        type: "collabAgentToolCall",
        id: call,
        tool: "spawnAgent",
        status,
        senderThreadId: thread,
        receiverThreadIds: [child],
        prompt: `Work for ${child}\nmore detail`,
        agentsStates: {},
      },
    );
  codex.emit(id, codexEvents.turnStarted(own));
  codex.emit(id, spawn(own, "spawn-1", "child", "inProgress"));
  codex.emit(id, spawn(own, "spawn-1", "child"));
  codex.emit(id, codexEvents.turnStarted("child"));
  codex.emit(id, spawn("child", "spawn-2", "grandchild"));
  codex.emit(id, codexEvents.turnStarted("grandchild"));
  codex.emit(id, codexEvents.turnCompleted(own));
  assertEquals(session(id).status, "listening");
  assertEquals(tree(session(id)), [
    "->spawn-1:Work for child:running",
    "spawn-1>spawn-2:Work for grandchild:running",
  ]);
  assertEquals(session(id).running.length, 2);
  codex.emit(id, codexEvents.turnCompleted("grandchild", "failed", "boom"));
  codex.emit(id, codexEvents.turnCompleted("child"));
  assertEquals(tree(session(id)), [
    "->spawn-1:Work for child:done",
    "spawn-1>spawn-2:Work for grandchild:failed",
  ]);
  assertEquals(session(id).running, []);
  assertEquals(session(id).status, "idle");
  await stop();
});

Deno.test("the fold reads the shapes Claude Code really writes", () => {
  // Abridged from a real log: the background list comes before the start.
  const events = [
    {
      kind: "assistant",
      toolName: "Agent",
      toolUseId: "toolu_1",
      parentToolUseId: null,
      native: {
        type: "assistant",
        message: {
          content: [{
            type: "tool_use",
            id: "toolu_1",
            name: "Agent",
            input: {
              description: "Sub-agent tree",
              run_in_background: true,
            },
          }],
        },
      },
    },
    {
      kind: "system.background_tasks_changed",
      native: {
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [{
          task_id: "a58",
          task_type: "local_agent",
          description: "Sub-agent tree",
        }],
      },
    },
    {
      kind: "system.task_started",
      native: {
        type: "system",
        subtype: "task_started",
        task_id: "a58",
        tool_use_id: "toolu_1",
        description: "Sub-agent tree",
        is_backgrounded: true,
        task_type: "local_agent",
      },
    },
    {
      kind: "system.task_updated",
      native: {
        type: "system",
        subtype: "task_updated",
        task_id: "a58",
        patch: { status: "completed", end_time: 1 },
      },
    },
  ].map((event, index) => ({
    seq: index + 1,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    ...event,
  }));
  const activity = foldActivity(events);
  assertEquals(activity.running(), []);
  assertEquals(activity.subagents(), [{
    id: "toolu_1",
    parentId: null,
    description: "Sub-agent tree",
    state: "done",
    seq: 1,
    messageable: true,
    promotedTo: null,
  }]);
});

Deno.test("finished sub-agents can be cleared from the sidebar, and kept so", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-clear-" });
  try {
    const first = await rig(new Store(`${dir}/helm.db`));
    const id = await first.start();
    const { claude } = first;
    claude.emit(id, claudeEvents.toolUse("Agent", "a", { description: "A" }));
    claude.emit(id, claudeEvents.toolResult("a", "done"));
    claude.emit(id, claudeEvents.toolUse("Agent", "b", { description: "B" }));
    const clear = (ids: string[], cleared = true, sessionId = id) =>
      first.host.execute({
        id: crypto.randomUUID(),
        kind: "clear-subagents",
        issuedBy: "local",
        sessionId,
        ids,
        cleared,
      });
    const cleared = (session: SessionRecord) =>
      session.subagents.filter((agent) => agent.cleared).map((a) => a.id);

    assertEquals((await clear(["a"])).status, "succeeded");
    // Twice is the same as once.
    assertEquals((await clear(["a"])).status, "succeeded");
    assertEquals(cleared(first.session(id)), ["a"]);
    // One still running, one unknown, a session unknown: refused, unchanged.
    assertEquals((await clear(["b"])).error?.code, "subagent-running");
    assertEquals((await clear(["zzz"])).error?.code, "no-subagent");
    assertEquals((await clear(["a"], true, "nope")).error?.code, "no-session");
    assertEquals(cleared(first.session(id)), ["a"]);
    // Nothing left the log.
    assert(
      first.host.eventsAfter(id, 0).some((event) => event.toolUseId === "a"),
    );
    await first.stop();

    const second = await rig(new Store(`${dir}/helm.db`));
    assertEquals(cleared(second.session(id)), ["a"]);
    const back = await second.host.execute({
      id: crypto.randomUUID(),
      kind: "clear-subagents",
      issuedBy: "local",
      sessionId: id,
      ids: ["a"],
      cleared: false,
    });
    assertEquals(back.status, "succeeded");
    assertEquals(cleared(second.session(id)), []);
    await second.stop();
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});
