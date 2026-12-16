// A devil's-advocate review of the bus where it meets what landed around it:
// detach, the child-model rule, and families that mix providers. Each test
// here failed on the main it was written against. These are the findings on
// width across providers; the others are fixed on branches of their own.
import { assert, assertEquals } from "@std/assert";
import { DEFAULT_BUS_CONFIG, wider } from "../src/host/bus.ts";
import { AgentHost } from "../src/host/host.ts";
import { PROVIDERS } from "../src/host/providers.ts";
import { Store } from "../src/host/store.ts";
import type { ProviderId } from "../src/host/types.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";
import { cwd, settle } from "./bus-rig.ts";

/** A bus rig whose host also offers Antigravity. */
async function mixed(options: { defaultSandbox?: boolean } = {}) {
  const store = new Store(":memory:");
  const claude = new FakeDriver("claude");
  const agy = new FakeDriver("antigravity");
  const codex = new FakeDriver("codex");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [claude, agy, codex],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: options.defaultSandbox ?? true,
      idleReleaseMinutes: 0,
      nameSessions: false,
      bus: { ...DEFAULT_BUS_CONFIG },
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
    linkedWorktrees: () => [],
  });
  await host.start();
  let commands = 0;
  const execute = (command: Record<string, unknown>) =>
    host.execute(
      { id: `c-${++commands}`, issuedBy: "alice", ...command } as never,
    );
  const session = (id: string) => host.listSessions().find((s) => s.id === id)!;
  return {
    host,
    store,
    claude,
    agy,
    execute,
    session,
    async start(extra: Record<string, unknown> = {}) {
      const receipt = await execute({
        kind: "start",
        trustDirectory: true,
        cwd,
        prompt: "lead the work",
        ...extra,
      });
      assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
      return receipt.sessionId!;
    },
    async spawn(parent: string) {
      const before = new Set(store.listSessions().map((s) => s.id));
      const outcome = await claude.tool(parent, "spawn_session", {
        prompt: "do the part",
      });
      assertEquals(outcome.isError, false, outcome.text);
      return store.listSessions().find((s) => !before.has(s.id))!.id;
    },
    async move(sessionId: string, provider: ProviderId) {
      const receipt = await execute({
        kind: "move",
        sessionId,
        provider,
        trustDirectory: true,
      });
      assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    },
  };
}

/** How much a mode lets a session do unasked, by its own provider's table. */
const width = (s: { provider: ProviderId; mode: string }) =>
  PROVIDERS[s.provider].modes[s.mode]?.width ?? 99;

// Finding 1: a sandboxed parent's child moved to a provider with no sandbox
// switch keeps the parent's widest mode and loses its sandbox.
Deno.test({
  name:
    "review: a sandboxed parent's child moved to Antigravity is no wider than the parent",
  fn: async () => {
    const { host, store, session, start, spawn, move, claude } = await mixed();
    const parent = await start({ sandbox: true });
    const child = await spawn(parent);
    claude.emit(child, claudeEvents.result("done"));
    await settle();
    await move(child, "antigravity");
    const [p, c] = [session(parent), session(child)];
    assertEquals(p.sandbox, true);
    // Antigravity runs commands unconfined: the child is no narrower in
    // mode, and has lost the sandbox the parent still has.
    const narrower = width(c) < width(p);
    assert(
      c.sandbox || narrower,
      `child ${c.provider}/${c.mode} sandbox=${c.sandbox} under parent ` +
        `${p.provider}/${p.mode} sandbox=${p.sandbox}`,
    );
    // The bus agrees it is wider: the parent cannot steer it.
    const sent = await claude.tool(parent, "send_message", {
      to: child,
      text: "next part",
    });
    assertEquals(sent.isError, false, sent.text);
    await settle();
    assertEquals(store.undeliveredBus(child), []);
    await host.stop();
  },
});

// Finding 1b: moved back, the child takes the config's default sandbox, not
// the one it had or its parent's.
Deno.test({
  name:
    "review: a child moved to Antigravity and back keeps its parent's sandbox",
  fn: async () => {
    const { host, session, start, spawn, move, claude } = await mixed({
      defaultSandbox: false,
    });
    const parent = await start({ sandbox: true });
    const child = await spawn(parent);
    assertEquals(session(child).sandbox, true);
    claude.emit(child, claudeEvents.result("done"));
    await settle();
    await move(child, "antigravity");
    await move(child, "claude");
    assertEquals(session(parent).sandbox, true);
    assertEquals(session(child).sandbox, true);
    await host.stop();
  },
});

// Finding 2: narrowing a parent skips a descendant on a provider that does
// not offer the parent's new mode by name.
Deno.test({
  name:
    "review: narrowing a Claude parent narrows its Antigravity child as well",
  fn: async () => {
    const { host, execute, session, start, spawn, move, claude } = await mixed({
      defaultSandbox: false,
    });
    const parent = await start({ sandbox: false });
    const child = await spawn(parent);
    claude.emit(child, claudeEvents.result("done"));
    await settle();
    await move(child, "antigravity");
    assertEquals(session(child).mode, "auto");
    const narrowed = await execute({
      kind: "set-mode",
      sessionId: parent,
      mode: "acceptEdits",
    });
    assertEquals(narrowed.status, "succeeded");
    assert(
      width(session(child)) <= width(session(parent)),
      `child left in ${session(child).mode} under parent in ` +
        session(parent).mode,
    );
    await host.stop();
  },
});

// Finding 3: the bus's width table does not know Antigravity's
// `accept-edits` (or Codex's `full-access`), so it counts as the widest; a
// change to the parent's mode then "narrows" such a child by widening it.
Deno.test({
  name:
    "review: setting a parent's mode never widens an Antigravity child in accept-edits",
  fn: async () => {
    const { host, execute, session, start, spawn, move, claude } = await mixed({
      defaultSandbox: false,
    });
    const parent = await start({ sandbox: false });
    const child = await spawn(parent);
    claude.emit(child, claudeEvents.result("done"));
    await settle();
    await move(child, "antigravity");
    // The user narrows the child.
    const own = await execute({
      kind: "set-mode",
      sessionId: child,
      mode: "accept-edits",
    });
    assertEquals(own.status, "succeeded", JSON.stringify(own));
    // Then sets the parent's mode, to what it already was.
    await execute({ kind: "set-mode", sessionId: parent, mode: "auto" });
    assertEquals(session(child).mode, "accept-edits");
    await host.stop();
  },
});

// Finding 3b: the same table holds a parent's message to an Antigravity
// child in accept-edits for good, as if the child were wider.
Deno.test({
  name:
    "review: a parent's message reaches its Antigravity child in accept-edits",
  fn: async () => {
    const { host, store, execute, start, spawn, move, claude } = await mixed({
      defaultSandbox: false,
    });
    const parent = await start({ sandbox: false });
    const child = await spawn(parent);
    claude.emit(child, claudeEvents.result("done"));
    await settle();
    await move(child, "antigravity");
    await execute({ kind: "set-mode", sessionId: child, mode: "accept-edits" });
    const sent = await claude.tool(parent, "send_message", {
      to: child,
      text: "next part",
    });
    assertEquals(sent.isError, false, sent.text);
    await settle();
    assertEquals(store.undeliveredBus(child), []);
    await host.stop();
  },
});

// What the rule chosen for findings 1 and 1b means elsewhere.

Deno.test("a sandboxed parent may not direct an Antigravity child the user set to auto", async () => {
  const { host, execute, session, start, spawn, move, claude } = await mixed();
  const parent = await start({ sandbox: true });
  const child = await spawn(parent);
  claude.emit(child, claudeEvents.result("done"));
  await settle();
  await move(child, "antigravity");
  // Antigravity has no sandbox switch, so only a mode that reads is narrow
  // enough under a sandboxed parent.
  assertEquals(session(child).mode, "plan");
  // The user may widen it; then it runs commands unasked and unconfined.
  await execute({ kind: "set-mode", sessionId: child, mode: "auto" });
  const sent = await claude.tool(parent, "send_message", {
    to: child,
    text: "next part",
  });
  assertEquals(sent.isError, true, sent.text);
  await host.stop();
});

Deno.test("a sandboxed parent's child moved to Codex keeps Codex's own sandbox", async () => {
  const { host, store, session, start, spawn, move, claude } = await mixed();
  const parent = await start({ sandbox: true });
  const child = await spawn(parent);
  claude.emit(child, claudeEvents.result("done"));
  await settle();
  await move(child, "codex");
  // Codex's auto runs commands in its own workspace sandbox: confined, so
  // no wider than sandboxed auto.
  assertEquals(session(child).mode, "auto");
  const sent = await claude.tool(parent, "send_message", {
    to: child,
    text: "next part",
  });
  assertEquals(sent.isError, false, sent.text);
  await settle();
  assertEquals(store.undeliveredBus(child), []);
  await host.stop();
});

Deno.test("a spawn under an Antigravity ancestor takes a mode its own provider offers", async () => {
  const { host, execute, session, start, spawn, move, claude } = await mixed({
    defaultSandbox: false,
  });
  const root = await start({ sandbox: false });
  const child = await spawn(root);
  claude.emit(root, claudeEvents.result("done"));
  await settle();
  await move(root, "antigravity");
  await execute({ kind: "set-mode", sessionId: root, mode: "accept-edits" });
  assertEquals(session(child).mode, "acceptEdits");
  // The user widens the child; its spawn is still held to the root.
  await execute({ kind: "set-mode", sessionId: child, mode: "auto" });
  const grandchild = await spawn(child);
  assertEquals(session(grandchild).provider, "claude");
  assertEquals(session(grandchild).mode, "acceptEdits");
  await host.stop();
});

// ---------------------------------------------------------------------------
// Devil's-advocate review of `bus-width` (the rule itself). Each test below
// fails on bus-width because of the finding it names, and is ignored until
// that finding is settled.

// Review finding A: `wider` lets an unsandboxed Claude session at width 2 or
// less count as no wider than a sandboxed one in the same mode. Claude's
// acceptEdits approves common filesystem commands (mkdir, touch, mv, cp, rm,
// sed) on its own, and in acceptEdits and default the user's settings allow
// rules run commands unasked too: unsandboxed, those run outside the sandbox
// the parent has. On main, a sandboxed sender never directed an unsandboxed
// child, whatever the width.
Deno.test({
  name:
    "review A: an unsandboxed Claude session in acceptEdits is wider than a sandboxed one",
  fn: () => {
    assert(
      wider(
        { provider: "claude", mode: "acceptEdits", sandbox: false },
        { provider: "claude", mode: "acceptEdits", sandbox: true },
      ),
    );
  },
});

// Finding A, reached: a root moved to Antigravity and back comes back
// sandboxed by default, over an unsandboxed child. The child is sandboxed in
// turn and its process closed, so its next turn starts in the sandbox; until
// then nothing it runs is unconfined.
Deno.test({
  name: "review A: a root sandboxed by a move sandboxes its child",
  fn: async () => {
    const { host, session, start, spawn, move, claude } = await mixed({
      defaultSandbox: true,
    });
    const root = await start({ sandbox: false });
    const child = await spawn(root);
    claude.emit(child, claudeEvents.result("done"));
    claude.emit(root, claudeEvents.result("done"));
    await settle();
    await move(root, "antigravity");
    claude.calls = [];
    await move(root, "claude");
    assertEquals(session(root).sandbox, true);
    assertEquals(session(child).sandbox, true);
    assert(!wider(session(child), session(root)));
    assert(
      claude.calls.some((c) => c.method === "release" && c.id === child),
      "the child's unsandboxed process was not closed",
    );
    await host.stop();
  },
});

// Review finding B: a spawn sandboxes its child when a session above has
// helm's switch on (`.sandbox`), not when one above is confined. A move
// sandboxes on `confined` (the doc: "sandboxed if any session above it is
// confined"). So a Claude session spawned under an ancestor confined by
// Codex's own sandbox starts unsandboxed, where moved there it would be
// sandboxed. Under the branch's rule it is narrowed to acceptEdits instead,
// which finding A shows is not narrow enough.
Deno.test({
  name:
    "review B: a spawn under a Codex-confined ancestor is sandboxed, as a move would be",
  fn: async () => {
    const { host, session, start, spawn, move, claude } = await mixed({
      defaultSandbox: false,
    });
    const root = await start({ sandbox: false });
    const child = await spawn(root);
    claude.emit(child, claudeEvents.result("done"));
    claude.emit(root, claudeEvents.result("done"));
    await settle();
    await move(root, "codex");
    assertEquals(session(root).mode, "auto");
    const grandchild = await spawn(child);
    assertEquals(session(grandchild).provider, "claude");
    assertEquals(session(grandchild).sandbox, true);
    await host.stop();
  },
});

// Finding A, by Codex: a root moved to Codex's auto is confined by Codex's
// sandbox, so its Claude child is sandboxed, not only narrowed.
Deno.test("review A: a root moved to Codex sandboxes its Claude child", async () => {
  const { host, session, start, spawn, move, claude } = await mixed({
    defaultSandbox: false,
  });
  const root = await start({ sandbox: false });
  const child = await spawn(root);
  claude.emit(root, claudeEvents.result("done"));
  await settle();
  await move(root, "codex");
  assertEquals(session(root).mode, "auto");
  assertEquals(session(child).sandbox, true);
  assert(!wider(session(child), session(root)));
  await host.stop();
});

// ---------------------------------------------------------------------------
// Second pass of the devil's-advocate review, on bus-width 9986699. Each test
// below fails on that commit because of the finding it names.

// Review finding C: `#narrowFamily` closes a descendant's process first and
// records its sandbox and mode only afterwards, and it does so outside the
// session's command queue. A prompt that reaches the descendant while its
// process is being closed starts a new process from the old record:
// unsandboxed, in the old mode, under a root that is now confined. Here the
// fake's release closes whatever is live, so the turn is only started and
// then cut off. The real Claude driver is worse: `release` closes the
// process it found when called, and a prompt that finds it closing opens a
// new one from the context it was given (`prompt` in claude-driver.ts), which
// nothing then closes. The record says sandboxed; the process is not.
Deno.test({
  name:
    "review C: a prompt during the narrowing does not start the child unsandboxed",
  fn: async () => {
    const { host, session, execute, start, spawn, claude } = await mixed({
      defaultSandbox: false,
    });
    const root = await start({ sandbox: false });
    const child = await spawn(root);
    claude.emit(child, claudeEvents.result("done"));
    claude.emit(root, claudeEvents.result("done"));
    await settle();
    // Closing a real process takes a while; this one waits to be told.
    let closed!: () => void;
    const closing = new Promise<void>((resolve) => (closed = resolve));
    const release = claude.release.bind(claude);
    claude.release = async (id: string) => {
      if (id === child) await closing;
      return release(id);
    };
    claude.calls = [];
    const moving = execute({
      kind: "move",
      sessionId: root,
      provider: "codex",
      trustDirectory: true,
    });
    await settle();
    // The user types to the child while helm is closing its process.
    const typed = execute({ kind: "prompt", sessionId: child, text: "go on" });
    await settle();
    closed();
    await moving;
    await typed;
    await settle();
    assertEquals(session(root).provider, "codex");
    assertEquals(session(child).sandbox, true);
    for (const call of claude.calls) {
      if (call.id !== child) continue;
      if (call.method === "prompt") {
        assertEquals(call.options.resume.sandbox, true, "prompted unsandboxed");
      }
      if (call.method === "startSession") {
        assertEquals(call.input.sandbox, true, "started unsandboxed");
      }
    }
    // And whatever process it has now runs in the sandbox it is recorded in:
    // if one is live, it was started after the record changed.
    const live = claude.isLive(child);
    const last = claude.calls.filter((c) => c.id === child).at(-1);
    assert(
      !live || last?.method !== "release",
      "a live process outlived the release",
    );
    await host.stop();
  },
});

// Claude's plan mode reads only, but allow rules may still run commands
// there; the switch exists, so such a child is sandboxed with the rest.
Deno.test("a Claude child in plan is sandboxed when its root becomes confined", async () => {
  const { host, execute, session, start, spawn, move, claude } = await mixed({
    defaultSandbox: false,
  });
  const root = await start({ sandbox: false });
  const child = await spawn(root);
  claude.emit(root, claudeEvents.result("done"));
  claude.emit(child, claudeEvents.result("done"));
  await settle();
  await execute({ kind: "set-mode", sessionId: child, mode: "plan" });
  await move(root, "codex");
  assertEquals(session(child).mode, "plan");
  assertEquals(session(child).sandbox, true);
  await host.stop();
});

// ---------------------------------------------------------------------------
// Third pass of the devil's-advocate review, on bus-width d992b42.

// Review finding D: a spawn gives its child's brief through `bus.give`
// directly, outside the child's command queue, so the narrowing that
// `#narrowFamily` queues for the child does not wait for the start. If the
// parent is narrowed while the child's agent is starting, the start goes on
// with the context read before (the old mode). The queued `setMode` then
// finds no live session: Antigravity's driver answers "succeeded, not live"
// while a start is in flight (`#set` in acp-driver.ts, no `sessionId` yet),
// and this fake answers "succeeded" as well. The agent runs wider than its
// record and its log say. (Claude's own start registers its process at once,
// so for a Claude child the queued work reaches the process; this one is an
// Antigravity child, which a Claude parent can now start.)
Deno.test({
  name:
    "review D: a child whose start is in flight when its parent is narrowed does not start wide",
  fn: async () => {
    const { host, store, session, execute, start, claude, agy } = await mixed({
      defaultSandbox: false,
    });
    // An Antigravity session has run here once: the user's own start.
    const first = await start({ provider: "antigravity" });
    agy.emit(first, claudeEvents.result("done"));
    const parent = await start({ sandbox: false });
    let opened!: () => void;
    const opening = new Promise<void>((resolve) => (opened = resolve));
    agy.gate = () => opening;
    const before = new Set(store.listSessions().map((s) => s.id));
    const spawning = claude.tool(parent, "spawn_session", {
      prompt: "do the part",
      provider: "antigravity",
    });
    await settle();
    const child = store.listSessions().find((s) => !before.has(s.id))?.id;
    assert(child, "the spawn did not reach the start");
    assertEquals(session(child).mode, "auto");
    // As Antigravity's driver does, a mode set before the agent is up
    // reaches nothing.
    const reached: string[] = [];
    const setMode = agy.setMode.bind(agy);
    agy.setMode = (id: string, mode: string) => {
      if (id === child && agy.isLive(id)) reached.push(mode);
      return setMode(id, mode);
    };
    // The user narrows the parent while the child's agent is starting.
    const narrowed = await execute({
      kind: "set-mode",
      sessionId: parent,
      mode: "default",
    });
    assertEquals(narrowed.status, "succeeded", JSON.stringify(narrowed));
    assertEquals(session(child).mode, "default");
    agy.gate = null;
    opened();
    const spawned = await spawning;
    assertEquals(spawned.isError, false, spawned.text);
    await settle();
    // What the agent runs in: the mode it started in, unless a setMode
    // reached it once it was up.
    const calls = agy.calls.filter((c) => c.id === child);
    const started = calls.find((c) => c.method === "startSession") as {
      input: { mode: string };
    };
    const running = reached.at(-1) ?? started.input.mode;
    assertEquals(running, session(child).mode, JSON.stringify(calls));
    await host.stop();
  },
});

// Review finding E: `#move` is queued for the session it moves, but it reads
// the session and fits its mode and sandbox before it awaits (closing the
// old process, carrying the transcript), and writes them back after. A
// narrowing of a session above it that lands in that gap records the moved
// session narrow, and the move then writes its earlier, wider choice over
// it. The narrowing's own queued work, behind the move, then calls the old
// provider's driver, and the record is never put right.
Deno.test({
  name:
    "review E: narrowing a parent while its child is being moved leaves the child no wider",
  fn: async () => {
    const { host, session, execute, start, spawn, claude } = await mixed({
      defaultSandbox: false,
    });
    const parent = await start({ sandbox: false });
    const child = await spawn(parent);
    claude.emit(child, claudeEvents.result("done"));
    claude.emit(parent, claudeEvents.result("done"));
    await settle();
    // Closing the child's Claude process takes a while.
    let closed!: () => void;
    const closing = new Promise<void>((resolve) => (closed = resolve));
    const release = claude.release.bind(claude);
    claude.release = async (id: string) => {
      if (id === child) await closing;
      return release(id);
    };
    const moving = execute({
      kind: "move",
      sessionId: child,
      provider: "antigravity",
      trustDirectory: true,
    });
    await settle();
    // Meanwhile the user narrows the parent. (Its receipt waits on the
    // child's queue, so behind the move.)
    const narrowing = execute({
      kind: "set-mode",
      sessionId: parent,
      mode: "default",
    });
    await settle();
    assertEquals(session(child).mode, "default");
    closed();
    const narrowed = await narrowing;
    assertEquals(narrowed.status, "succeeded", JSON.stringify(narrowed));
    const moved = await moving;
    assertEquals(moved.status, "succeeded", JSON.stringify(moved));
    await settle();
    const [p, c] = [session(parent), session(child)];
    assertEquals(c.provider, "antigravity");
    assert(
      !wider(c, p),
      `child ${c.provider}/${c.mode} under parent ${p.provider}/${p.mode}`,
    );
    await host.stop();
  },
});

// Sandboxed under a confined session, in a mode that asks before commands,
// a session's commands are not let through for running in the sandbox.
Deno.test("a sandboxed child in default under a sandboxed parent starts with sandboxed commands asking", async () => {
  const { host, execute, session, start, spawn, claude } = await mixed();
  const parent = await start({ sandbox: true });
  const child = await spawn(parent);
  claude.emit(child, claudeEvents.result("done"));
  claude.emit(parent, claudeEvents.result("done"));
  await settle();
  await execute({ kind: "set-mode", sessionId: parent, mode: "default" });
  await settle();
  assertEquals(session(child).mode, "default");
  claude.calls = [];
  await execute({ kind: "prompt", sessionId: child, text: "go on" });
  await settle();
  const started = claude.calls.find((c) =>
    c.id === child && (c.method === "startSession" || c.method === "prompt")
  ) as
    | { method: "startSession"; input: { sandboxAsks?: boolean } }
    | { method: "prompt"; options: { resume: { sandboxAsks?: boolean } } }
    | undefined;
  assert(started, JSON.stringify(claude.calls));
  const asks = started.method === "startSession"
    ? started.input.sandboxAsks
    : started.options.resume.sandboxAsks;
  assertEquals(asks, true);
  await host.stop();
});

// The user's mode change is done once the family's record is: it does not
// wait behind a child's slow move.
Deno.test("a parent's set-mode does not wait on a child's queue", async () => {
  const { host, session, execute, start, spawn, claude } = await mixed({
    defaultSandbox: false,
  });
  const parent = await start({ sandbox: false });
  const child = await spawn(parent);
  claude.emit(child, claudeEvents.result("done"));
  claude.emit(parent, claudeEvents.result("done"));
  await settle();
  let closed!: () => void;
  const closing = new Promise<void>((resolve) => (closed = resolve));
  const release = claude.release.bind(claude);
  claude.release = async (id: string) => {
    if (id === child) await closing;
    return release(id);
  };
  const moving = execute({
    kind: "move",
    sessionId: child,
    provider: "antigravity",
    trustDirectory: true,
  });
  await settle();
  let done = false;
  const narrowing = execute({
    kind: "set-mode",
    sessionId: parent,
    mode: "default",
  }).then((receipt) => {
    done = true;
    return receipt;
  });
  await settle();
  assert(done, "the parent's set-mode waited on its child's move");
  assertEquals(session(child).mode, "default");
  closed();
  assertEquals((await narrowing).status, "succeeded");
  assertEquals((await moving).status, "succeeded");
  await host.stop();
});

// ---------------------------------------------------------------------------
// Final pass of the devil's-advocate review, on bus-width 53169ce.

// Review finding F: `#narrowFamily` skips a descendant that is neither wider
// nor needs its sandbox turned on, before it asks `#sandboxAsks`. So a
// sandboxed child already in `plan`, whose process was started when its
// sandboxed commands went ahead unasked, keeps that process when the session
// above it becomes confined and reads only (Codex `read-only`). The restart
// that `sandboxAsks` exists for never comes: the child's sandboxed Bash still
// runs unasked, writing where the root may not.
Deno.test({
  name:
    "review F: a sandboxed plan child under a root narrowed to read-only runs with sandboxed commands asking",
  fn: async () => {
    const { host, session, execute, start, spawn, move, claude } = await mixed({
      defaultSandbox: true,
    });
    const root = await start({ sandbox: true });
    const child = await spawn(root);
    assertEquals(session(child).sandbox, true);
    claude.emit(child, claudeEvents.result("done"));
    claude.emit(root, claudeEvents.result("done"));
    await settle();
    // The user puts the child in plan; its process stays up.
    const planned = await execute({
      kind: "set-mode",
      sessionId: child,
      mode: "plan",
    });
    assertEquals(planned.status, "succeeded", JSON.stringify(planned));
    await move(root, "codex");
    const narrowed = await execute({
      kind: "set-mode",
      sessionId: root,
      mode: "read-only",
    });
    assertEquals(narrowed.status, "succeeded", JSON.stringify(narrowed));
    await settle();
    assertEquals(session(root).mode, "read-only");
    // The process the child has now was started with sandboxAsks, or it has
    // none.
    const calls = claude.calls.filter((c) => c.id === child);
    const lastStart = calls.findLastIndex((c) => c.method === "startSession");
    const lastRelease = calls.findLastIndex((c) => c.method === "release");
    const live = claude.isLive(child) && lastRelease < lastStart;
    const started = calls[lastStart] as { input: { sandboxAsks?: boolean } };
    assert(
      !live || started.input.sandboxAsks === true,
      "the child's process still lets sandboxed commands through unasked",
    );
    await host.stop();
  },
});

// Finding F, directly: the user sets a sandboxed child under a sandboxed
// parent to plan; the process it had let sandboxed commands through, so it
// is closed, and the next starts with them asking.
Deno.test("setting a sandboxed child under a confined parent to plan restarts it with sandboxed commands asking", async () => {
  const { host, execute, start, spawn, claude } = await mixed();
  const parent = await start({ sandbox: true });
  const child = await spawn(parent);
  claude.emit(child, claudeEvents.result("done"));
  await settle();
  assert(claude.isLive(child));
  claude.calls = [];
  await execute({ kind: "set-mode", sessionId: child, mode: "plan" });
  await settle();
  assert(
    claude.calls.some((c) => c.method === "release" && c.id === child),
    JSON.stringify(claude.calls),
  );
  await execute({ kind: "prompt", sessionId: child, text: "go on" });
  await settle();
  const started = claude.calls.find((c) =>
    c.id === child && (c.method === "startSession" || c.method === "prompt")
  ) as
    | { method: "startSession"; input: { sandboxAsks?: boolean } }
    | { method: "prompt"; options: { resume: { sandboxAsks?: boolean } } }
    | undefined;
  assert(started, JSON.stringify(claude.calls));
  assertEquals(
    started.method === "startSession"
      ? started.input.sandboxAsks
      : started.options.resume.sandboxAsks,
    true,
  );
  await host.stop();
});

// ---------------------------------------------------------------------------
// Confirming pass of the devil's-advocate review, on bus-width 305c490.

// Review finding G: `#deliver` records what a process was started with only
// when the driver reports nothing live. Claude's driver still reports a
// closing process as live (`isLive` is `#live.has`), and a prompt that finds
// it closing opens a new process from the context it is given. An idle
// release runs outside the session's queue (`#scheduleRelease`), so a prompt
// can meet it. The new process then runs under the old process's record in
// `#startedAsks`. If the old one was started with sandboxed commands asking
// and the new one without, `#asksStale` later reads "asks" and the new
// process is never restarted when they must ask again.
Deno.test({
  name:
    "review G: a process opened while the last one closed is restarted when sandboxed commands must ask",
  fn: async () => {
    const { host, session, execute, start, spawn, move, claude } = await mixed({
      defaultSandbox: true,
    });
    const root = await start({ sandbox: true });
    const child = await spawn(root);
    claude.emit(child, claudeEvents.result("done"));
    claude.emit(root, claudeEvents.result("done"));
    await settle();
    // In plan under a sandboxed root its sandboxed commands ask: helm closes
    // the process started without that, and the next prompt opens one with.
    await execute({ kind: "set-mode", sessionId: child, mode: "plan" });
    await execute({ kind: "prompt", sessionId: child, text: "look" });
    claude.emit(child, claudeEvents.result("done"));
    await settle();
    assert(claude.isLive(child));
    // The root moves where nothing confines it: they need not ask now.
    await move(root, "antigravity");
    // As Claude's driver does: a closing process still counts as live, and
    // a prompt that meets it opens a new process once it has gone.
    const opened: { sandboxAsks?: boolean }[] = [];
    let closed!: () => void;
    const closing = new Promise<void>((resolve) => (closed = resolve));
    let isClosing = false;
    const release = claude.release.bind(claude);
    claude.release = async (id: string) => {
      if (id !== child) return release(id);
      claude.calls.push({ method: "release", id });
      isClosing = true;
      await closing;
      isClosing = false;
      claude.close(id);
    };
    const prompt = claude.prompt.bind(claude);
    claude.prompt = async (id, input, options) => {
      if (id !== child || !isClosing) return prompt(id, input, options);
      claude.calls.push({ method: "prompt", id, input, options });
      await closing;
      await settle();
      opened.push({ sandboxAsks: options.resume.sandboxAsks });
      claude.live.add(id);
      return { status: "succeeded" };
    };
    // helm's idle timer lets the process go; the user types meanwhile.
    const idle = claude.release(child);
    const typed = execute({ kind: "prompt", sessionId: child, text: "more" });
    await settle();
    closed();
    await idle;
    assertEquals((await typed).status, "succeeded");
    claude.emit(child, claudeEvents.result("done"));
    await settle();
    assertEquals(opened.length, 1);
    assert(!opened[0].sandboxAsks, "the new process lets them through");
    assert(claude.isLive(child));
    // The root comes back sandboxed: they must ask again.
    claude.calls = [];
    await move(root, "claude");
    assertEquals(session(root).sandbox, true);
    await settle();
    assert(
      claude.calls.some((c) => c.method === "release" && c.id === child),
      "the process that lets sandboxed commands through was kept",
    );
    await host.stop();
  },
});
