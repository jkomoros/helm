import { assert, assertEquals } from "@std/assert";
import { join } from "node:path";
import { homedir } from "node:os";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { StartCommand } from "../src/host/types.ts";
import { codexEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

async function rig(
  { codex = true, helmDir }: { codex?: boolean; helmDir?: string } = {},
) {
  const store = new Store(":memory:");
  const claude = new FakeDriver("claude");
  const codexDriver = new FakeDriver("codex");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: codex ? [claude, codexDriver] : [claude],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      codexProfiles: ["~/.codex", "~/.codex-work"],
      defaultCodexProfile: "~/.codex",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      helmDir,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  let commands = 0;
  return {
    host,
    store,
    claude,
    codex: codexDriver,
    async start(extra: Partial<StartCommand> = {}) {
      return await host.execute({
        id: `start-${++commands}`,
        kind: "start",
        trustDirectory: true,
        issuedBy: "local",
        cwd,
        prompt: "hello",
        provider: "codex",
        ...extra,
      });
    },
  };
}

Deno.test("a Codex session is named by Claude", async () => {
  const { host, claude, start } = await rig();
  const asked: string[] = [];
  claude.nameSession = (prompt) => {
    asked.push(prompt);
    return Promise.resolve("Greeting");
  };
  const receipt = await start();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEquals(asked, ["hello"]);
  assertEquals(
    host.listSessions().find((s) => s.id === receipt.sessionId)?.title,
    "Greeting",
  );
  await host.stop();
});

Deno.test("Codex is offered beside Claude, with its own profiles and modes", async () => {
  const { host } = await rig();
  const [claude, codex] = host.describe().providers;
  assertEquals(claude.id, "claude");
  assertEquals(claude.sandbox, true);
  assertEquals(codex.id, "codex");
  assertEquals(codex.label, "Codex");
  assertEquals(codex.profiles, ["~/.codex", "~/.codex-work"]);
  assertEquals(codex.defaultProfile, "~/.codex");
  assertEquals(codex.modes.map((mode) => mode.label), ["Read only", "Auto"]);
  assertEquals(codex.defaultMode, "auto");
  assertEquals(codex.sandbox, false);
  await host.stop();
});

Deno.test("a Codex session starts on Codex, and keeps the thread id it is given", async () => {
  const { host, store, claude, codex, start } = await rig();
  const receipt = await start({ sandbox: true });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const id = receipt.sessionId!;
  const session = host.listSessions()[0];
  assertEquals(session.provider, "codex");
  assertEquals(session.profile, "~/.codex");
  assertEquals(session.mode, "auto");
  // Codex's mode carries its sandbox; helm's switch does not apply.
  assertEquals(session.sandbox, false);
  assertEquals(claude.calls, []);
  const call = codex.calls[0];
  assert(call.method === "startSession");
  assertEquals(call.input.configDir, undefined);
  assertEquals(call.input.mode, "auto");
  assertEquals(store.sessionResumeState(id)?.providerSessionId, `thread-${id}`);
  await host.stop();
});

Deno.test("a Codex session names a non-default home; Claude's choices are refused", async () => {
  const { host, codex, start } = await rig();
  const work = await start({ profile: "~/.codex-work", mode: "read-only" });
  assertEquals(work.status, "succeeded");
  const call = codex.calls[0];
  assert(call.method === "startSession");
  assertEquals(call.input.configDir, join(homedir(), ".codex-work"));
  assertEquals(call.input.mode, "read-only");
  assertEquals((await start({ mode: "plan" })).error?.code, "mode-not-offered");
  assertEquals(
    (await start({ profile: "~/.claude" })).error?.code,
    "bad-profile",
  );
  // Full access is offered only by the config, which this rig does not set.
  assertEquals(
    (await start({ mode: "full-access" })).error?.code,
    "mode-not-offered",
  );
  await host.stop();
});

Deno.test("a Codex session resumes by its thread id", async () => {
  const { host, codex, start } = await rig();
  const id = (await start()).sessionId!;
  codex.emit(id, codexEvents.turnCompleted(`thread-${id}`));
  codex.close(id);
  const receipt = await host.execute({
    id: "p1",
    kind: "prompt",
    issuedBy: "local",
    sessionId: id,
    text: "again",
  });
  assertEquals(receipt.status, "succeeded");
  const call = codex.calls.at(-1)!;
  assert(call.method === "prompt");
  assertEquals(call.options.resume.providerSessionId, `thread-${id}`);
  await host.stop();
});

Deno.test("Codex events are logged verbatim and move status and model", async () => {
  const { host, codex, start } = await rig();
  const id = (await start()).sessionId!;
  const thread = `thread-${id}`;
  const native = [
    codexEvents.threadStarted(thread, "gpt-6-astra"),
    codexEvents.turnStarted(thread),
    codexEvents.command(thread, "started", "c1", "ls"),
    codexEvents.command(thread, "completed", "c1", "ls", "a\nb\n", 0),
    codexEvents.delta(thread, "m1", "o"),
    codexEvents.message(thread, "m1", "ok"),
    codexEvents.turnCompleted(thread),
  ];
  native.slice(0, 2).forEach((event) => codex.emit(id, event));
  assertEquals(host.listSessions()[0].status, "working");
  assertEquals(host.listSessions()[0].model, "gpt-6-astra");
  assertEquals(host.describe().providers[1].version, "0.99.0");
  native.slice(2).forEach((event) => codex.emit(id, event));
  assertEquals(host.listSessions()[0].status, "idle");
  const events = host.eventsAfter(id, 0).filter((e) => e.source === "provider");
  // The delta is gone: the finished message replaced it.
  assertEquals(events.map((e) => e.kind), [
    "thread/started",
    "turn/started",
    "tool_use",
    "tool_result",
    "assistant",
    "result",
  ]);
  assertEquals(events[2].toolName, "Shell");
  assertEquals(events[2].toolUseId, "c1");
  assertEquals(events.map((e) => e.native), [
    ...native.slice(0, 4),
    ...native.slice(5),
  ]);
  await host.stop();
});

Deno.test("a Codex sub-agent's events go under the call that started it", async () => {
  const { host, codex, start } = await rig();
  const id = (await start()).sessionId!;
  const thread = `thread-${id}`;
  codex.emit(id, codexEvents.turnStarted(thread));
  codex.emit(
    id,
    codexEvents.item(thread, "started", {
      type: "collabAgentToolCall",
      id: "spawn-1",
      tool: "spawnAgent",
      receiverThreadIds: ["child"],
    }),
  );
  codex.emit(id, codexEvents.message("child", "m1", "child says"));
  codex.emit(id, codexEvents.turnCompleted("child"));
  const [message, ended] = host.eventsAfter(id, 0).slice(-2);
  assertEquals(message.parentToolUseId, "spawn-1");
  assertEquals(ended.parentToolUseId, "spawn-1");
  // The sub-agent finishing is not the session finishing.
  assertEquals(host.listSessions()[0].status, "working");
  await host.stop();
});

Deno.test("a Codex approval is a held act, and a denial's note is passed on", async () => {
  const { host, codex, start } = await rig();
  const id = (await start()).sessionId!;
  const decision = codex.ask(id, "Shell", { command: "rm -rf build" }, "c1");
  const [act] = host.pendingHeldActs();
  assertEquals(act.toolName, "Shell");
  assertEquals(host.listSessions()[0].status, "waiting");
  const receipt = await host.execute({
    id: "a1",
    kind: "answer-held-act",
    issuedBy: "local",
    sessionId: id,
    heldActId: act.id,
    digest: act.digest,
    decision: "deny",
    note: "not that",
  });
  assertEquals(receipt.status, "succeeded");
  assertEquals((await decision).note, "not that");
  assertEquals((await decision).outcome, "deny");
  await host.stop();
});

Deno.test("Codex rate limits are kept under its profile, named as Claude's", async () => {
  const { host, codex, start } = await rig();
  const id = (await start()).sessionId!;
  codex.emit(id, codexEvents.rateLimits(9));
  codex.emit(id, codexEvents.rateLimits(30, 300, 1797000000));
  // The weekly rate is the forecast's, tested in forecast_test.ts.
  const limits = host.limits().map((
    { updatedAt: _, rate: _r, spendable: _s, ...limit },
  ) => limit);
  assertEquals(limits, [
    {
      profile: "~/.codex",
      window: "five_hour",
      status: "allowed",
      utilization: 0.3,
      resetsAt: 1797000000,
    },
    {
      profile: "~/.codex",
      window: "seven_day",
      status: "allowed",
      utilization: 0.09,
      resetsAt: 1797887925,
    },
  ]);
  await host.stop();
});

Deno.test("trusting a directory for Claude does not trust it for Codex", async () => {
  const { host, start } = await rig();
  assertEquals((await start({ provider: "claude" })).status, "succeeded");
  const refused = await start({ trustDirectory: false });
  assertEquals(refused.error?.code, "untrusted-directory");
  assertEquals((await start()).status, "succeeded");
  // Now Codex has worked there, it is not asked again.
  assertEquals((await start({ trustDirectory: false })).status, "succeeded");
  await host.stop();
});

Deno.test("the orchestrator runs on Claude even with Codex offered", async () => {
  const { host, claude, codex } = await rig({ helmDir: cwd });
  const receipt = await host.execute({
    id: "f1",
    kind: "feedback",
    issuedBy: "local",
    text: "make it blue",
  });
  assertEquals(receipt.status, "succeeded");
  assertEquals(host.listSessions()[0].provider, "claude");
  assertEquals(claude.calls[0].method, "startSession");
  assertEquals(codex.calls, []);
  await host.stop();
});

Deno.test("Codex is refused where it is not installed", async () => {
  const { host, start } = await rig({ codex: false });
  assertEquals(host.describe().providers.map((p) => p.id), ["claude"]);
  assertEquals((await start()).error?.code, "provider-not-offered");
  await host.stop();
});

Deno.test("a Codex session's context use reaches its record, its own thread's only", async () => {
  const { host, codex, start } = await rig();
  const id = (await start()).sessionId!;
  const thread = `thread-${id}`;
  codex.emit(id, codexEvents.threadStarted(thread));
  codex.emit(id, codexEvents.turnStarted(thread));
  codex.emit(id, codexEvents.tokenUsage(thread, 50_000, 258_400));
  codex.emit(id, codexEvents.tokenUsage("child", 200_000, 258_400));
  const context = host.listSessions()[0].context;
  assertEquals(context?.tokens, 50_000);
  assertEquals(context?.window, 258_400);
  await host.stop();
});

Deno.test("Always allow saves a rule, and the rule allows the next such command unasked", async () => {
  const { host, store, codex, claude, start } = await rig();
  const id = (await start()).sessionId!;
  const first = codex.ask(id, "Shell", {
    command: `cd ${cwd} && deno task -q tool mention a`,
  }, "c1");
  const [act] = host.pendingHeldActs();
  const answer = (extra: Record<string, unknown>) =>
    host.execute({
      id: `a-${Math.random()}`,
      kind: "answer-held-act",
      issuedBy: "local",
      sessionId: id,
      heldActId: act.id,
      digest: act.digest,
      decision: "allow",
      ...extra,
    });
  // A rule that is more than plain words is refused, and nothing released.
  const bad = await answer({
    allowRule: { prefix: "deno; rm", directory: null },
  });
  assertEquals(bad.error?.code, "bad-rule");
  assertEquals(host.pendingHeldActs().length, 1);
  // One an agent sends is refused too.
  const agent = await answer({
    issuedBy: "session:other",
    allowRule: { prefix: "deno task -q tool", directory: null },
  });
  assertEquals(agent.error?.code, "bad-rule");
  assertEquals(store.allowRules(), []);
  const good = await answer({
    allowRule: { prefix: " deno  task -q tool ", directory: `${cwd}/` },
  });
  assertEquals(good.status, "succeeded", JSON.stringify(good));
  assertEquals((await first).outcome, "allow");
  const [rule] = host.describe().allowRules;
  assertEquals(rule.prefix, "deno task -q tool");
  assertEquals(rule.directory, cwd);
  assertEquals(rule.provider, "codex");

  // The next such command runs unasked, and the log says which rule let it.
  const second = await codex.ask(id, "Shell", {
    command: "deno task -q tool mention b",
    cwd,
  }, "c2");
  assertEquals(second.outcome, "allow");
  assertEquals(host.pendingHeldActs(), []);
  const resolved = host.eventsAfter(id, 0).filter((event) =>
    event.kind === "helm.held_act_resolved"
  ).at(-1)!;
  const held = (resolved.native as { heldAct: Record<string, unknown> })
    .heldAct;
  assertEquals(held.status, "allowed");
  assertEquals(held.resolvedBy, "rule “deno task -q tool”");
  assertEquals(held.toolUseId, "c2");

  // What it does not cover is asked, as before.
  for (
    const [command, at] of [
      ["deno task -q tool; rm -rf ~", cwd],
      ["deno task -q tool $(id)", cwd],
      ["deno task -q toolX", cwd],
      ["deno task -q tool", "/elsewhere"],
    ]
  ) {
    codex.ask(id, "Shell", { command, cwd: at }, `c-${command}`);
    assertEquals(host.pendingHeldActs().length, 1, command);
    const [pending] = host.pendingHeldActs();
    await host.execute({
      id: `d-${command}`,
      kind: "answer-held-act",
      issuedBy: "local",
      sessionId: id,
      heldActId: pending.id,
      digest: pending.digest,
      decision: "deny",
    });
  }

  // A Claude session is never allowed by a rule, nor can it save one.
  const claudeId = (await start({ provider: "claude" })).sessionId!;
  claude.ask(claudeId, "Shell", { command: "deno task -q tool", cwd });
  const [claudeAct] = host.pendingHeldActs();
  assertEquals(claudeAct.sessionId, claudeId);
  const refused = await host.execute({
    id: "c-rule",
    kind: "answer-held-act",
    issuedBy: "local",
    sessionId: claudeId,
    heldActId: claudeAct.id,
    digest: claudeAct.digest,
    decision: "allow",
    allowRule: { prefix: "deno", directory: null },
  });
  assertEquals(refused.error?.code, "bad-rule");

  // Only the user removes a rule; then the command is asked again.
  const byAgent = await host.execute({
    id: "r0",
    kind: "remove-allow-rule",
    issuedBy: "session:other",
    ruleId: rule.id,
  });
  assertEquals(byAgent.error?.code, "not-the-user");
  const removed = await host.execute({
    id: "r1",
    kind: "remove-allow-rule",
    issuedBy: "local",
    ruleId: rule.id,
  });
  assertEquals(removed.status, "succeeded");
  assertEquals(host.describe().allowRules, []);
  codex.ask(id, "Shell", { command: "deno task -q tool", cwd }, "c3");
  assertEquals(
    host.pendingHeldActs().filter((each) => each.sessionId === id).length,
    1,
  );
  await host.stop();
});
