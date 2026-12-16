import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "node:path";
import { homedir } from "node:os";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { MoveCommand, MovedEvent } from "../src/host/types.ts";
import { claudeEvents, codexEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
const dataDir = Deno.makeTempDirSync({ prefix: "helm-test-data-" });
globalThis.addEventListener("unload", () => {
  Deno.removeSync(cwd);
  Deno.removeSync(dataDir, { recursive: true });
});

async function rig({ helmDir }: { helmDir?: string } = {}) {
  const store = new Store(":memory:");
  const claude = new FakeDriver("claude");
  const codex = new FakeDriver("codex");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [claude, codex],
    config: {
      profiles: ["~/.claude", "~/.claude-second"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      codexProfiles: ["~/.codex"],
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      nameSessions: false,
      dataDir,
      helmDir,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  let commands = 0;
  const execute = (
    command: { kind: string; [key: string]: unknown },
  ) =>
    host.execute(
      { id: `c-${++commands}`, issuedBy: "alice", ...command } as never,
    );
  return {
    host,
    store,
    claude,
    codex,
    execute,
    session: (id: string) =>
      host.listSessions().find((session) => session.id === id)!,
    kinds: (id: string) => host.eventsAfter(id, 0).map((event) => event.kind),
    /** A Claude session that has said one thing and ended its turn. */
    async idle(mode?: string) {
      const receipt = await execute({
        kind: "start",
        cwd,
        prompt: "fix the build",
        mode,
        trustDirectory: true,
      });
      const id = receipt.sessionId!;
      claude.emit(id, claudeEvents.init(mode));
      claude.emit(id, claudeEvents.assistant("It is fixed."));
      claude.emit(id, claudeEvents.result());
      return id;
    },
    move: (sessionId: string, to: Partial<MoveCommand>) =>
      execute({ kind: "move", sessionId, ...to }),
  };
}

Deno.test("an idle session moves to another profile and spends nothing until spoken to", async () => {
  const { host, claude, execute, session, kinds, idle, move } = await rig();
  const id = await idle();
  claude.calls = [];

  const receipt = await move(id, { profile: "~/.claude-second" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(receipt.result, { continued: false, carry: "record" });
  // What ran on the old account is ended; nothing is started on the new one.
  assertEquals(claude.calls.map((call) => call.method), ["release"]);
  assertEquals(session(id).profile, "~/.claude-second");
  assertEquals(session(id).provider, "claude");
  assertEquals(session(id).status, "idle");
  assertEquals(session(id).mode, "auto");
  assertEquals(session(id).sandbox, true);
  assertEquals(kinds(id).at(-1), "helm.moved");
  const moved = host.eventsAfter(id, 0).at(-1)!.native as MovedEvent;
  assertEquals(moved.from.profile, "~/.claude");
  assertEquals(moved.from.account?.email, "me@example.com");
  assertEquals(moved.to.profile, "~/.claude-second");
  assertEquals(moved.issuedBy, "alice");
  assertEquals(moved.interrupted, false);
  assertEquals(moved.carry, "record");

  // The next message starts a new provider session there, under an id of
  // its own, with helm's record of what came before.
  await execute({ kind: "prompt", sessionId: id, text: "now the tests" });
  const call = claude.calls.at(-1)!;
  assert(call.method === "startSession");
  assertEquals(call.input.configDir, join(homedir(), ".claude-second"));
  assert(call.input.providerSessionId);
  assert(call.input.providerSessionId !== id);
  assertStringIncludes(call.input.text, "## User\n\nfix the build");
  assertStringIncludes(call.input.text, "## Agent\n\nIt is fixed.");
  assert(call.input.text.endsWith("The user's message now:\n\nnow the tests"));
  // The whole record is kept where the agent can read it.
  const path = join(
    dataDir,
    "handoffs",
    id,
    `${kinds(id).indexOf("helm.moved") + 1}.md`,
  );
  assertStringIncludes(call.input.text, path);
  assertStringIncludes(Deno.readTextFileSync(path), "It is fixed.");
  // The log shows what the human wrote, not the record.
  assertEquals(host.eventsAfter(id, 0).at(-1)!.text, "now the tests");

  // Once the provider has the session, a message is only a message.
  claude.emit(id, claudeEvents.init());
  claude.emit(id, claudeEvents.result());
  claude.close(id);
  await execute({ kind: "prompt", sessionId: id, text: "and the docs" });
  const next = claude.calls.at(-1)!;
  assert(next.method === "prompt");
  assertEquals(next.input.text, "and the docs");
  assertEquals(
    next.options.resume.providerSessionId,
    call.input.providerSessionId,
  );
  await host.stop();
});

Deno.test("a session moved in mid-turn is carried on at once", async () => {
  const { host, claude, session, kinds, move, execute } = await rig();
  const receipt = await execute({
    kind: "start",
    cwd,
    prompt: "fix the build",
    trustDirectory: true,
  });
  const id = receipt.sessionId!;
  claude.emit(id, claudeEvents.init());
  claude.emit(id, claudeEvents.toolUse("Bash", "toolu_1", { command: "make" }));
  const asked = claude.ask(id, "Bash", { command: "make" });
  assertEquals(session(id).status, "waiting");
  claude.calls = [];

  const moved = await move(id, { profile: "~/.claude-second" });
  assertEquals(moved.result, { continued: true, carry: "record" });
  // The open request went with the process that made it.
  assertEquals((await asked).outcome, "deny");
  assertEquals(host.pendingHeldActs(), []);
  assertEquals(claude.calls.map((call) => call.method), [
    "release",
    "startSession",
  ]);
  const call = claude.calls[1];
  assert(call.method === "startSession");
  assertStringIncludes(call.input.text, "middle of a turn");
  assertStringIncludes(call.input.text, "- Bash: make");
  assert(call.input.text.endsWith("Carry on from where the record ends."));
  assertEquals(session(id).status, "working");
  assertEquals(
    (host.eventsAfter(id, 0).find((event) => event.kind === "helm.moved")!
      .native as MovedEvent).interrupted,
    true,
  );
  assert(!kinds(id).includes("helm.error"));
  await host.stop();
});

Deno.test("a session moves to another provider, once that provider is trusted there", async () => {
  const { host, store, claude, codex, session, idle, move, execute } =
    await rig();
  const id = await idle("default");
  const refused = await move(id, { provider: "codex", profile: "~/.codex" });
  assertEquals(refused.error?.code, "untrusted-directory");
  assertEquals(session(id).provider, "claude");

  const receipt = await move(id, {
    provider: "codex",
    profile: "~/.codex",
    trustDirectory: true,
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const moved = session(id);
  assertEquals(moved.provider, "codex");
  assertEquals(moved.profile, "~/.codex");
  // Claude was asking before each act; Codex's nearest mode is read-only.
  assertEquals(moved.mode, "read-only");
  // Codex confines by its mode, and names its own model.
  assertEquals(moved.sandbox, false);
  assertEquals(moved.model, null);
  assertEquals(codex.calls, []);

  await execute({ kind: "prompt", sessionId: id, text: "go on" });
  const call = codex.calls[0];
  assert(call.method === "startSession");
  assertEquals(call.input.providerSessionId, undefined);
  assertEquals(call.input.mode, "read-only");
  assertStringIncludes(call.input.text, "another provider's");
  assertStringIncludes(call.input.text, "It is fixed.");
  assertEquals(
    store.sessionResumeState(id)?.providerSessionId,
    `thread-${id}`,
  );
  // Its events are read as Codex's from here on, in the same log.
  codex.emit(id, codexEvents.message(`thread-${id}`, "m1", "Going on."));
  const last = host.eventsAfter(id, 0).at(-1)!;
  assertEquals([last.kind, last.text], ["assistant", "Going on."]);

  // Having left, Claude is still trusted in the directory it worked in.
  const again = await execute({ kind: "start", cwd, prompt: "another" });
  assertEquals(again.status, "succeeded", JSON.stringify(again));
  assertEquals(claude.calls.at(-1)!.method, "startSession");

  // And back: a new Claude session, since helm's id is taken there.
  codex.emit(id, codexEvents.turnCompleted(`thread-${id}`));
  assertEquals(
    (await move(id, { provider: "claude", profile: "~/.claude" })).status,
    "succeeded",
  );
  assertEquals(session(id).mode, "default");
  assertEquals(session(id).sandbox, true);
  await execute({ kind: "prompt", sessionId: id, text: "welcome back" });
  const back = claude.calls.at(-1)!;
  assert(back.method === "startSession");
  assert(back.input.providerSessionId);
  assert(back.input.providerSessionId !== id);
  assertStringIncludes(back.input.text, "Going on.");
  assertStringIncludes(back.input.text, "[Moved from Claude Code on");
  await host.stop();
});

Deno.test("a move that cannot be made changes nothing", async () => {
  const { host, claude, session, kinds, idle, move, execute } = await rig({
    helmDir: dataDir,
  });
  const id = await idle();
  claude.calls = [];
  const receipts = [
    await move(id, { profile: "~/.claude" }),
    await move(id, { profile: "~/.other" }),
    await move(id, { provider: "codex", profile: "~/.claude-second" }),
    await move("nope", { profile: "~/.claude-second" }),
  ];
  assertEquals(receipts.map((receipt) => receipt.error?.code), [
    "already-there",
    "bad-profile",
    "bad-profile",
    "no-session",
  ]);
  assertEquals(claude.calls, []);
  assertEquals(session(id).profile, "~/.claude");
  assert(!kinds(id).includes("helm.moved"));

  // The orchestrator works on helm with Claude's tools: it may change
  // account, not provider.
  const feedback = await execute({ kind: "feedback", text: "make it blue" });
  const orchestrator = feedback.sessionId!;
  claude.emit(orchestrator, claudeEvents.result());
  const across = await move(orchestrator, {
    provider: "codex",
    profile: "~/.codex",
    trustDirectory: true,
  });
  assertEquals(across.error?.code, "orchestrator-provider");
  const within = await move(orchestrator, { profile: "~/.claude-second" });
  assertEquals(within.status, "succeeded", JSON.stringify(within));
  await host.stop();
});

Deno.test("a start that fails after a move loses none of the record", async () => {
  const { host, claude, session, idle, move, execute } = await rig();
  const id = await idle();
  await move(id, { profile: "~/.claude-second" });
  claude.failNext = "not signed in";
  const failed = await execute({ kind: "prompt", sessionId: id, text: "one" });
  assertEquals(failed.status, "failed");
  assertEquals(session(id).status, "error");

  await execute({ kind: "prompt", sessionId: id, text: "two" });
  const call = claude.calls.at(-1)!;
  assert(call.method === "startSession");
  assertStringIncludes(call.input.text, "It is fixed.");
  assert(call.input.text.endsWith("The user's message now:\n\ntwo"));
  await host.stop();
});

Deno.test("a move stops what the session had running", async () => {
  const { host, claude, session, idle, move } = await rig();
  const id = await idle();
  claude.emit(
    id,
    claudeEvents.taskStarted("task-1", "t1", "watch the build", {
      background: true,
    }),
  );
  assertEquals(session(id).running, ["watch the build"]);
  await move(id, { profile: "~/.claude-second" });
  assertEquals(session(id).running, []);
  assertEquals(session(id).status, "idle");
  await host.stop();
});

Deno.test("where the provider can carry its transcript, the agent keeps its memory", async () => {
  const { host, claude, execute, session, idle, move } = await rig();
  const carried: unknown[] = [];
  claude.carrySession = (id, from, to) => {
    carried.push([id, from.configDir, from.providerSessionId, to]);
    return Promise.resolve(from.providerSessionId ?? id);
  };
  assertEquals(host.describe().providers.map((p) => p.carriesTranscript), [
    true,
    false,
  ]);
  const id = await idle();
  const receipt = await move(id, { profile: "~/.claude-second" });
  assertEquals(receipt.result, { continued: false, carry: "transcript" });
  const second = join(homedir(), ".claude-second");
  assertEquals(carried, [[id, undefined, undefined, second]]);

  // The first message there is the human's alone: the new session begins
  // as a continuation of the one carried over, under an id of its own.
  await execute({ kind: "prompt", sessionId: id, text: "now the tests" });
  const call = claude.calls.at(-1)!;
  assert(call.method === "startSession");
  assertEquals(call.input.text, "now the tests");
  assertEquals(call.input.continues, id);
  assert(call.input.providerSessionId !== id);
  assertEquals(call.input.configDir, second);

  // Moved on again, it is that session's transcript that is carried.
  claude.emit(id, claudeEvents.init());
  claude.emit(id, claudeEvents.result());
  await move(id, { profile: "~/.claude" });
  assertEquals(carried[1], [
    id,
    second,
    call.input.providerSessionId,
    undefined,
  ]);
  assertEquals(session(id).profile, "~/.claude");

  // To another provider there is no transcript to carry.
  claude.calls = [];
  const across = await move(id, {
    provider: "codex",
    profile: "~/.codex",
    trustDirectory: true,
  });
  assertEquals(across.result, { continued: false, carry: "record" });
  assertEquals(carried.length, 2);
  await host.stop();
});

Deno.test("a turn cut off by a move is carried on by an agent that remembers it", async () => {
  const { host, claude, execute, move } = await rig();
  claude.carrySession = (id) => Promise.resolve(id);
  const receipt = await execute({
    kind: "start",
    cwd,
    prompt: "fix the build",
    trustDirectory: true,
  });
  const id = receipt.sessionId!;
  claude.emit(id, claudeEvents.init());
  const moved = await move(id, { profile: "~/.claude-second" });
  assertEquals(moved.result, { continued: true, carry: "transcript" });
  const call = claude.calls.at(-1)!;
  assert(call.method === "startSession");
  assertEquals(call.input.continues, id);
  assertStringIncludes(call.input.text, "moved to another account");
  assert(!call.input.text.includes("<session-record>"));
  await host.stop();
});

Deno.test("an agent that cannot take up its transcript is started from the record", async () => {
  const { host, claude, execute, kinds, idle, move } = await rig();
  claude.carrySession = (id) => Promise.resolve(id);
  const id = await idle();
  await move(id, { profile: "~/.claude-second" });
  await execute({ kind: "prompt", sessionId: id, text: "one" });
  // The provider ends in error without having said anything.
  claude.close(id, "No conversation found");
  assert(kinds(id).includes("helm.carry_failed"));

  await execute({ kind: "prompt", sessionId: id, text: "two" });
  const call = claude.calls.at(-1)!;
  assert(call.method === "startSession");
  assertEquals(call.input.continues, undefined);
  assertStringIncludes(call.input.text, "<session-record>");
  assertStringIncludes(call.input.text, "It is fixed.");
  assert(call.input.text.endsWith("The user's message now:\n\ntwo"));
  await host.stop();
});

Deno.test("a transcript that cannot be carried leaves the move to the record", async () => {
  const { host, claude, execute, idle, move } = await rig();
  claude.carrySession = () => Promise.reject(new Error("disk full"));
  const id = await idle();
  const receipt = await move(id, { profile: "~/.claude-second" });
  assertEquals(receipt.result, { continued: false, carry: "record" });
  await execute({ kind: "prompt", sessionId: id, text: "go on" });
  const call = claude.calls.at(-1)!;
  assert(call.method === "startSession");
  assertStringIncludes(call.input.text, "<session-record>");
  await host.stop();
});
