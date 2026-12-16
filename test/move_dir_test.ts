import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "node:path";
import { AgentHost, type HostConfig } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { MovedEvent } from "../src/host/types.ts";
import { claudeEvents, codexEvents, FakeDriver } from "./fake-driver.ts";

// Real directories: a move and a regroup name directories that must exist.
const root = Deno.realPathSync(Deno.makeTempDirSync({ prefix: "helm-dir-" }));
const app = join(root, "app");
const other = join(root, "other");
const otherSub = join(other, "src");
const helm = join(root, "helm");
for (const dir of [app, otherSub, helm]) {
  Deno.mkdirSync(dir, { recursive: true });
}
const dataDir = Deno.makeTempDirSync({ prefix: "helm-test-data-" });
globalThis.addEventListener("unload", () => {
  Deno.removeSync(root, { recursive: true });
  Deno.removeSync(dataDir, { recursive: true });
});

/** A directory's repository: `other/src` belongs to `other`. */
function resolveRepo(dir: string) {
  return {
    repoRoot: dir.startsWith(`${other}/`) ? other : dir,
    externalGitDir: null,
  };
}

const config: HostConfig = {
  profiles: ["~/.claude", "~/.claude-second"],
  defaultProfile: "~/.claude",
  defaultMode: "auto",
  codexProfiles: ["~/.codex"],
  defaultSandbox: true,
  idleReleaseMinutes: 0,
  nameSessions: false,
  dataDir,
  helmDir: helm,
};

async function rig(store = new Store(":memory:")) {
  const claude = new FakeDriver("claude");
  const codex = new FakeDriver("codex");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [claude, codex],
    config,
    newId: () => `id-${++next}`,
    resolveRepo,
  });
  await host.start();
  let commands = 0;
  const execute = (command: { kind: string; [key: string]: unknown }) =>
    host.execute(
      { id: `c-${++commands}`, issuedBy: "alice", ...command } as never,
    );
  const session = (id: string) =>
    host.listSessions().find((each) => each.id === id)!;
  const lastMoved = (id: string) =>
    host.eventsAfter(id, 0).findLast((event) => event.kind === "helm.moved")!;
  return {
    host,
    store,
    claude,
    codex,
    execute,
    session,
    lastMoved,
    /** A session of `provider` in `cwd` that has said one thing. */
    async idle(provider: "claude" | "codex" = "claude", cwd = app) {
      const receipt = await execute({
        kind: "start",
        cwd,
        provider,
        prompt: "fix the build",
        trustDirectory: true,
      });
      const id = receipt.sessionId!;
      if (provider === "claude") {
        claude.emit(id, claudeEvents.init());
        claude.emit(id, claudeEvents.assistant("It is fixed."));
        claude.emit(id, claudeEvents.result());
      } else {
        const thread = `thread-${id}`;
        codex.emit(id, codexEvents.threadStarted(thread));
        codex.emit(id, codexEvents.message(thread, "m1", "It is fixed."));
        codex.emit(id, codexEvents.turnCompleted(thread));
      }
      return id;
    },
  };
}

Deno.test("a session is listed under another group, and back under its own", async () => {
  const { host, execute, session, idle, claude } = await rig();
  const id = await idle();
  const elsewhere = await idle("claude", otherSub);
  assertEquals(session(id).group, app);
  assertEquals(session(elsewhere).group, other);
  claude.calls = [];

  // An existing group.
  let receipt = await execute({
    kind: "set-group",
    sessionId: id,
    group: other,
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(receipt.result, { group: other });
  assertEquals(session(id).group, other);
  assertEquals(session(id).groupRoot, other);
  // Only the listing changed: it works where it did, and nothing ran.
  assertEquals(session(id).cwd, app);
  assertEquals(session(id).repoRoot, app);
  assertEquals(claude.calls, []);
  assert(!host.eventsAfter(id, 0).some((event) => event.kind === "helm.moved"));

  // A typed directory stands for its repository.
  receipt = await execute({
    kind: "set-group",
    sessionId: elsewhere,
    group: helm,
  });
  assertEquals(session(elsewhere).group, helm);
  receipt = await execute({
    kind: "set-group",
    sessionId: id,
    group: `${otherSub}/`,
  });
  assertEquals(session(id).group, other);

  // Its own repository, or null, is no override.
  await execute({ kind: "set-group", sessionId: id, group: app });
  assertEquals(session(id).groupRoot, null);
  assertEquals(session(id).group, app);
  await execute({ kind: "set-group", sessionId: elsewhere, group: null });
  assertEquals(session(elsewhere).group, other);

  const refused = [
    await execute({ kind: "set-group", sessionId: "nope", group: other }),
    await execute({ kind: "set-group", sessionId: id, group: "relative/dir" }),
    await execute({
      kind: "set-group",
      sessionId: id,
      group: join(root, "gone"),
    }),
  ];
  assertEquals(refused.map((each) => each.error?.code), [
    "no-session",
    "bad-directory",
    "bad-directory",
  ]);
  assertEquals(session(id).group, app);
  await host.stop();
});

Deno.test("a chosen group survives a restart", async () => {
  const path = join(dataDir, "group.db");
  const first = await rig(new Store(path));
  const id = await first.idle();
  await first.execute({ kind: "set-group", sessionId: id, group: other });
  await first.host.stop();
  first.store.close();

  const second = await rig(new Store(path));
  assertEquals(second.session(id).group, other);
  assertEquals(second.session(id).repoRoot, app);
  await second.host.stop();
  second.store.close();
});

Deno.test("a Claude session moves to another directory and keeps its memory", async () => {
  const { host, claude, execute, session, lastMoved, idle } = await rig();
  const carried: unknown[] = [];
  claude.carrySession = (id, from, toConfigDir, toCwd) => {
    carried.push([id, from.cwd, from.configDir, toConfigDir, toCwd]);
    return Promise.resolve(from.providerSessionId ?? id);
  };
  const id = await idle();
  await execute({ kind: "set-group", sessionId: id, group: helm });
  claude.calls = [];

  // A repository Claude has not worked in needs a yes.
  const refused = await execute({ kind: "move", sessionId: id, cwd: otherSub });
  assertEquals(refused.error?.code, "untrusted-directory");
  assertStringIncludes(refused.error!.message, other);
  assertEquals(session(id).cwd, app);
  assertEquals(carried, []);

  const receipt = await execute({
    kind: "move",
    sessionId: id,
    cwd: otherSub,
    trustDirectory: true,
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(receipt.result, { continued: false, carry: "transcript" });
  assertEquals(claude.calls.map((call) => call.method), ["release"]);
  // Same profile, same provider: the transcript goes to the new directory.
  assertEquals(carried, [[id, app, undefined, undefined, otherSub]]);
  const moved = session(id);
  assertEquals(moved.cwd, otherSub);
  assertEquals(moved.repoRoot, other);
  // It is listed where it now works.
  assertEquals(moved.groupRoot, null);
  assertEquals(moved.group, other);
  assertEquals(moved.profile, "~/.claude");
  assertEquals(moved.mode, "auto");
  assertEquals(moved.status, "idle");
  const event = lastMoved(id);
  assertEquals(event.text, `Moved from ${app} to ${otherSub}`);
  const native = event.native as MovedEvent;
  assertEquals([native.from.cwd, native.from.repoRoot], [app, app]);
  assertEquals([native.to.cwd, native.to.repoRoot], [otherSub, other]);
  assertEquals(native.carry, "transcript");

  // The next message starts it in the new directory as a continuation,
  // told where it now is.
  await execute({ kind: "prompt", sessionId: id, text: "now the tests" });
  const call = claude.calls.at(-1)!;
  assert(call.method === "startSession");
  assertEquals(call.input.cwd, otherSub);
  assertEquals(call.input.continues, id);
  assert(call.input.providerSessionId && call.input.providerSessionId !== id);
  assertStringIncludes(call.input.text, "moved to another directory");
  assertStringIncludes(call.input.text, `now ${otherSub}; it was ${app}`);
  assert(call.input.text.endsWith("The user's message now:\n\nnow the tests"));

  // Claude is still trusted where it worked before, and now where it works.
  const back = await execute({ kind: "start", cwd: app, prompt: "again" });
  assertEquals(back.status, "succeeded", JSON.stringify(back));
  const there = await execute({ kind: "start", cwd: other, prompt: "and" });
  assertEquals(there.status, "succeeded", JSON.stringify(there));
  await host.stop();
});

Deno.test("a directory move that cannot carry the transcript hands over helm's record", async () => {
  const { host, claude, execute, idle } = await rig();
  const id = await idle();
  // Into a repository Claude knows already: no question.
  await idle("claude", other);
  const receipt = await execute({ kind: "move", sessionId: id, cwd: other });
  assertEquals(receipt.result, { continued: false, carry: "record" });
  await execute({ kind: "prompt", sessionId: id, text: "go on" });
  const call = claude.calls.at(-1)!;
  assert(call.method === "startSession");
  assertEquals(call.input.cwd, other);
  assertStringIncludes(call.input.text, `in ${app}; it has been moved`);
  assertStringIncludes(call.input.text, `in ${other}.`);
  assertStringIncludes(call.input.text, "Your working directory is not");
  assertStringIncludes(call.input.text, "It is fixed.");
  await host.stop();
});

Deno.test("a Claude session moved in mid-turn is carried on at once in the new directory", async () => {
  const { host, claude, execute, session, idle } = await rig();
  claude.carrySession = (id) => Promise.resolve(id);
  await idle("claude", other);
  const receipt = await execute({
    kind: "start",
    cwd: app,
    prompt: "fix the build",
    trustDirectory: true,
  });
  const id = receipt.sessionId!;
  claude.emit(id, claudeEvents.init());
  const asked = claude.ask(id, "Bash", { command: "make" });
  assertEquals(session(id).status, "waiting");
  claude.calls = [];

  const moved = await execute({ kind: "move", sessionId: id, cwd: other });
  assertEquals(moved.result, { continued: true, carry: "transcript" });
  assertEquals((await asked).outcome, "deny");
  assertEquals(host.pendingHeldActs(), []);
  assertEquals(claude.calls.map((call) => call.method), [
    "release",
    "startSession",
  ]);
  const call = claude.calls[1];
  assert(call.method === "startSession");
  assertEquals(call.input.cwd, other);
  assertStringIncludes(call.input.text, "moved to another directory while");
  assertStringIncludes(call.input.text, `now ${other}`);
  assertEquals(session(id).status, "working");
  await host.stop();
});

Deno.test("a Codex session moved to another directory resumes its own thread there", async () => {
  const { host, store, codex, execute, session, lastMoved, idle } = await rig();
  const id = await idle("codex");
  const thread = store.sessionResumeState(id)!.providerSessionId;
  assertEquals(thread, `thread-${id}`);
  // Codex has its own trust: Claude's sessions in `other` do not count.
  await idle("claude", other);
  const refused = await execute({ kind: "move", sessionId: id, cwd: other });
  assertEquals(refused.error?.code, "untrusted-directory");
  codex.calls = [];

  const receipt = await execute({
    kind: "move",
    sessionId: id,
    cwd: other,
    trustDirectory: true,
  });
  assertEquals(receipt.result, { continued: false, carry: "thread" });
  assertEquals(codex.calls.map((call) => call.method), ["release"]);
  // The same thread, still started.
  assertEquals(store.sessionResumeState(id)?.providerSessionId, thread);
  assertEquals(store.sessionResumeState(id)?.providerStarted, true);
  assertEquals(session(id).cwd, other);
  assertEquals((lastMoved(id).native as MovedEvent).continues, null);

  // The next message resumes the thread with the new directory, and tells
  // the agent; once it has answered, a message is only a message.
  await execute({ kind: "prompt", sessionId: id, text: "go on" });
  const call = codex.calls.at(-1)!;
  assert(call.method === "prompt");
  assertEquals(call.options.resume.cwd, other);
  assertEquals(call.options.resume.providerSessionId, thread);
  assertStringIncludes(call.input.text, `now ${other}; it was ${app}`);
  assert(call.input.text.endsWith("The user's message now:\n\ngo on"));
  codex.emit(id, codexEvents.turnCompleted(thread!));
  codex.close(id);
  await execute({ kind: "prompt", sessionId: id, text: "and more" });
  const next = codex.calls.at(-1)!;
  assert(next.method === "prompt");
  assertEquals(next.input.text, "and more");
  await host.stop();
});

Deno.test("a Codex session moved in mid-turn carries on at once in the new directory", async () => {
  const { host, codex, execute, session } = await rig();
  const receipt = await execute({
    kind: "start",
    cwd: app,
    provider: "codex",
    prompt: "fix the build",
    trustDirectory: true,
  });
  const id = receipt.sessionId!;
  codex.emit(id, codexEvents.threadStarted(`thread-${id}`));
  codex.emit(id, codexEvents.turnStarted(`thread-${id}`));
  assertEquals(session(id).status, "working");
  codex.calls = [];
  const moved = await execute({
    kind: "move",
    sessionId: id,
    cwd: other,
    trustDirectory: true,
  });
  assertEquals(moved.result, { continued: true, carry: "thread" });
  assertEquals(codex.calls.map((call) => call.method), ["release", "prompt"]);
  const call = codex.calls[1];
  assert(call.method === "prompt");
  assertEquals(call.options.resume.cwd, other);
  assertStringIncludes(call.input.text, "while you were working");
  assertEquals(session(id).status, "working");
  await host.stop();
});

Deno.test("the orchestrator may be regrouped but not moved out of helm's checkout", async () => {
  const { host, claude, execute, session } = await rig();
  const feedback = await execute({ kind: "feedback", text: "make it blue" });
  const id = feedback.sessionId!;
  claude.emit(id, claudeEvents.result());
  const moved = await execute({
    kind: "move",
    sessionId: id,
    cwd: app,
    trustDirectory: true,
  });
  assertEquals(moved.error?.code, "orchestrator-directory");
  assertEquals(session(id).cwd, helm);
  const grouped = await execute({
    kind: "set-group",
    sessionId: id,
    group: app,
  });
  assertEquals(grouped.status, "succeeded", JSON.stringify(grouped));
  assertEquals(session(id).group, app);
  await host.stop();
});

Deno.test("a directory move that cannot be made changes nothing", async () => {
  const { host, claude, execute, session, idle } = await rig();
  const id = await idle();
  claude.calls = [];
  const receipts = [
    await execute({ kind: "move", sessionId: id, cwd: app }),
    await execute({ kind: "move", sessionId: id, cwd: "relative" }),
    await execute({ kind: "move", sessionId: id, cwd: join(root, "gone") }),
    await execute({ kind: "move", sessionId: "nope", cwd: other }),
  ];
  assertEquals(receipts.map((each) => each.error?.code), [
    "already-there",
    "bad-directory",
    "bad-directory",
    "no-session",
  ]);
  assertEquals(claude.calls, []);
  assertEquals(session(id).cwd, app);
  await host.stop();
});
