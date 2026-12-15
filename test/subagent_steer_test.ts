import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type {
  Command,
  PromotedEvent,
  ProviderId,
  ToSubagentEvent,
} from "../src/host/types.ts";
import { claudeEvents, codexEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

type Sent = Command extends infer C
  ? C extends Command ? Omit<C, "id" | "issuedBy"> : never
  : never;

async function rig() {
  const store = new Store(":memory:");
  const claude = new FakeDriver("claude");
  const codex = new FakeDriver("codex");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [claude, codex],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      codexProfiles: ["~/.codex"],
      defaultCodexProfile: "~/.codex",
      defaultSandbox: false,
      idleReleaseMinutes: 0,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  let commands = 0;
  const send = (command: Sent) =>
    host.execute({
      id: `c-${++commands}`,
      issuedBy: "me@example.com",
      ...command,
    } as Command);
  return {
    host,
    store,
    claude,
    codex,
    send,
    async start(provider: ProviderId = "claude") {
      const receipt = await send({
        kind: "start",
        trustDirectory: true,
        cwd,
        prompt: "build the thing",
        title: "Lead",
        provider,
      });
      assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
      return receipt.sessionId!;
    },
    subagent(sessionId: string, id: string) {
      return host.listSessions().find((s) => s.id === sessionId)!.subagents
        .find((agent) => agent.id === id)!;
    },
  };
}

/** A Claude session whose agent has a background sub-agent at work. */
async function claudeWithSubagent() {
  const r = await rig();
  const id = await r.start();
  r.claude.emit(
    id,
    claudeEvents.toolUse("Agent", "call-1", {
      description: "Write the parser",
      prompt: "Write a parser for the config file.",
      run_in_background: true,
    }),
  );
  r.claude.emit(
    id,
    claudeEvents.taskStarted("agent-7", "call-1", "Write the parser", {
      background: true,
      agent: true,
    }),
  );
  r.claude.emit(
    id,
    claudeEvents.assistant("I read the grammar; starting on tokens.", "call-1"),
  );
  return { ...r, id };
}

Deno.test("a message to a Claude sub-agent goes through its session's agent, as the human's", async () => {
  const { host, claude, send, subagent, id } = await claudeWithSubagent();
  assertEquals(subagent(id, "call-1").messageable, true);
  const receipt = await send({
    kind: "message-subagent",
    sessionId: id,
    subagentId: "call-1",
    text: "Use a hand-written lexer.",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(receipt.result, { via: "parent" });
  const call = claude.calls.at(-1)!;
  assert(call.method === "prompt");
  assertEquals(call.id, id);
  assertStringIncludes(call.input.text, 'SendMessage to "agent-7"');
  assertStringIncludes(call.input.text, "Use a hand-written lexer.");
  // Kept in the sub-agent's own scope, as the human's.
  const event = host.eventsAfter(id, 0).at(-1)!;
  assertEquals(event.kind, "helm.to_subagent");
  assertEquals(event.parentToolUseId, "call-1");
  const native = event.native as ToSubagentEvent;
  assertEquals(native.origin, { kind: "human", issuedBy: "me@example.com" });
  assertEquals(native.via, "parent");
  // Not a prompt of the session's own, so a restart does not repeat it.
  assert(
    !host.eventsAfter(id, 0).some((e) =>
      e.kind === "helm.prompt" && e.text?.includes("lexer")
    ),
  );
  await host.stop();
});

Deno.test("a sub-agent Claude has not named cannot be sent a message", async () => {
  const { host, claude, send, start, subagent } = await rig();
  const id = await start();
  claude.emit(
    id,
    claudeEvents.toolUse("Agent", "call-1", { description: "Look around" }),
  );
  assertEquals(subagent(id, "call-1").messageable, false);
  const receipt = await send({
    kind: "message-subagent",
    sessionId: id,
    subagentId: "call-1",
    text: "hello",
  });
  assertEquals(receipt.error?.code, "not-messageable");
  await host.stop();
});

Deno.test("one sub-agent is stopped by its task id, and the session goes on", async () => {
  const { host, claude, send, id } = await claudeWithSubagent();
  const receipt = await send({
    kind: "stop-subagent",
    sessionId: id,
    subagentId: "call-1",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const call = claude.calls.at(-1)!;
  assert(call.method === "stopSubagent");
  assertEquals(call.address, { taskId: "agent-7" });
  assert(!claude.calls.some((c) => c.method === "cancel"));
  claude.emit(
    id,
    claudeEvents.taskNotification("agent-7", "call-1", "stopped"),
  );
  const again = await send({
    kind: "stop-subagent",
    sessionId: id,
    subagentId: "call-1",
  });
  assertEquals(again.error?.code, "not-running");
  await host.stop();
});

Deno.test("a running Claude sub-agent made a session carries on there from helm's record", async () => {
  const { host, claude, send, subagent, id } = await claudeWithSubagent();
  const receipt = await send({
    kind: "promote-subagent",
    sessionId: id,
    subagentId: "call-1",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const newId = receipt.result?.sessionId as string;
  assertEquals(receipt.result?.carry, "record");
  assertEquals(receipt.result?.continued, true);

  // The session's agent is told first, without a turn, then it is stopped.
  const quiet = claude.calls.find((c) =>
    c.method === "prompt" && c.id === id && c.input.quiet
  );
  assert(quiet?.method === "prompt");
  assertStringIncludes(quiet.input.text, "Do not restart it");
  assert(claude.calls.some((c) => c.method === "stopSubagent"));

  const session = host.listSessions().find((s) => s.id === newId)!;
  assertEquals(session.title, "Write the parser");
  assertEquals(session.cwd, Deno.realPathSync(cwd));
  assertEquals(session.status, "working");
  const first = host.eventsAfter(newId, 0)[0];
  assertEquals(first.kind, "helm.promoted");
  const promoted = first.native as PromotedEvent;
  assertEquals(promoted.from.sessionId, id);
  assertEquals(promoted.carry, "record");

  const started = claude.calls.find((c) =>
    c.method === "startSession" && c.id === newId
  );
  assert(started?.method === "startSession");
  assertStringIncludes(started.input.text, "Write a parser for the config");
  assertStringIncludes(started.input.text, "starting on tokens");
  assertStringIncludes(started.input.text, "Carry on with the task");

  // The old row points at the new session, and takes no more commands.
  assertEquals(subagent(id, "call-1").promotedTo, newId);
  assertEquals(subagent(id, "call-1").messageable, false);
  const after = await send({
    kind: "message-subagent",
    sessionId: id,
    subagentId: "call-1",
    text: "still there?",
  });
  assertEquals(after.error?.code, "promoted");
  await host.stop();
});

Deno.test("a finished sub-agent made a session spends nothing until spoken to", async () => {
  const { host, claude, send, id } = await claudeWithSubagent();
  claude.emit(
    id,
    claudeEvents.taskNotification("agent-7", "call-1", "completed"),
  );
  const before = claude.calls.length;
  const receipt = await send({
    kind: "promote-subagent",
    sessionId: id,
    subagentId: "call-1",
  });
  const newId = receipt.result?.sessionId as string;
  assertEquals(receipt.result?.continued, false);
  assertEquals(claude.calls.length, before);
  assertEquals(
    host.listSessions().find((s) => s.id === newId)?.status,
    "idle",
  );
  // Its parent's log has moved on by then; the record is as it was taken.
  claude.emit(id, claudeEvents.assistant("Later, on the main thread."));
  await send({ kind: "prompt", sessionId: newId, text: "Add tests too." });
  const started = claude.calls.at(-1)!;
  assert(started.method === "startSession" && started.id === newId);
  assertStringIncludes(started.input.text, "starting on tokens");
  assertStringIncludes(started.input.text, "The user's message now");
  assertStringIncludes(started.input.text, "Add tests too.");
  assert(!started.input.text.includes("Later, on the main thread"));
  await host.stop();
});

/** A Codex session whose agent has spawned a sub-agent thread. */
async function codexWithSubagent() {
  const r = await rig();
  const id = await r.start("codex");
  const thread = `thread-${id}`;
  r.codex.emit(id, codexEvents.turnStarted(thread));
  r.codex.emit(
    id,
    codexEvents.item(thread, "started", {
      type: "collabAgentToolCall",
      id: "spawn-1",
      tool: "spawnAgent",
      prompt: "Review the parser",
      receiverThreadIds: ["child"],
    }),
  );
  r.codex.emit(id, codexEvents.turnStarted("child", "turn-c"));
  return { ...r, id };
}

Deno.test("a Codex sub-agent's thread is messaged and stopped directly", async () => {
  const { host, codex, send, subagent, id } = await codexWithSubagent();
  assertEquals(subagent(id, "spawn-1").messageable, true);
  const receipt = await send({
    kind: "message-subagent",
    sessionId: id,
    subagentId: "spawn-1",
    text: "Look at error handling.",
  });
  assertEquals(receipt.result, { via: "direct" });
  const call = codex.calls.at(-1)!;
  assert(call.method === "messageSubagent");
  assertEquals(call.address, { threadId: "child" });
  assertEquals(call.text, "Look at error handling.");
  // Not given to the session's own agent.
  assert(!codex.calls.some((c) => c.method === "prompt"));

  await send({ kind: "stop-subagent", sessionId: id, subagentId: "spawn-1" });
  const stop = codex.calls.at(-1)!;
  assert(stop.method === "stopSubagent");
  assertEquals(stop.address, { threadId: "child" });
  await host.stop();
});

Deno.test("a Codex sub-agent made a session resumes its own thread", async () => {
  const { host, codex, send, store, id } = await codexWithSubagent();
  codex.emit(id, codexEvents.turnCompleted("child", "turn-c"));
  const receipt = await send({
    kind: "promote-subagent",
    sessionId: id,
    subagentId: "spawn-1",
  });
  const newId = receipt.result?.sessionId as string;
  assertEquals(receipt.result?.carry, "thread");
  assertEquals(store.sessionResumeState(newId)?.providerSessionId, "child");

  await send({ kind: "prompt", sessionId: newId, text: "Now fix them." });
  const first = codex.calls.at(-1)!;
  assert(first.method === "prompt" && first.id === newId);
  assertEquals(first.options.resume.providerSessionId, "child");
  assertStringIncludes(first.input.text, "made you a session of your own");
  assertStringIncludes(first.input.text, "Now fix them.");

  // Told once: after its first answer, messages go as they are.
  codex.emit(newId, codexEvents.turnCompleted("child"));
  await send({ kind: "prompt", sessionId: newId, text: "Thanks." });
  const second = codex.calls.at(-1)!;
  assert(second.method === "prompt");
  assertEquals(second.input.text, "Thanks.");
  await host.stop();
});
