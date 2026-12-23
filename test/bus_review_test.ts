// From a devil's-advocate review of the bus where it meets what landed around
// it: detach, and families that mix providers.
import { assert, assertEquals } from "@std/assert";
import { DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { ProviderId } from "../src/host/types.ts";
import {
  acpEvents,
  claudeEvents,
  codexEvents,
  FakeDriver,
} from "./fake-driver.ts";
import { cwd, rig, settle } from "./bus-rig.ts";

/** A bus rig whose host also offers Antigravity and Codex. */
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
    codex,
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

/** The reports a parent has been given, and the outcomes they carried. */
function reports(store: Store, parent: string, child: string) {
  const texts = store.eventsAfter(parent, 0).filter((e) =>
    e.kind === "helm.bus.received" &&
    (e.native as { type?: string }).type === "report"
  ).map((e) => (e.native as { text: string }).text);
  const outcomes = store.eventsAfter(child, 0).filter((e) =>
    e.kind === "helm.bus.sent" &&
    (e.native as { type?: string }).type === "report"
  ).map((e) => (e.native as { outcome?: string }).outcome);
  return { texts, outcomes };
}

// Finding 4: a child moved off Claude was reported without its answer: the
// bus read only Claude's event shapes for a turn's final text and outcome.
Deno.test("review: an Antigravity child's turn end is reported to its parent", async () => {
  const { host, start, spawn, move, claude, agy, store } = await mixed({
    defaultSandbox: false,
  });
  const parent = await start({ sandbox: false });
  const child = await spawn(parent);
  claude.emit(child, claudeEvents.result("first part"));
  claude.emit(parent, claudeEvents.result("waiting"));
  await settle();
  await move(child, "antigravity");
  const sent = await claude.tool(parent, "send_message", {
    to: child,
    text: "next part",
  });
  assertEquals(sent.isError, false, sent.text);
  await settle();
  // As the ACP driver hands it on: the chunks, then the whole message it
  // assembles from them, then the turn's end.
  agy.emit(child, acpEvents.chunk("second part "));
  agy.emit(
    child,
    acpEvents.update("agent_message_chunk", {
      messageId: "step-1",
      content: { type: "text", text: "second part done" },
      _meta: { helm: { assembledFrom: 2 } },
    }),
  );
  agy.emit(child, acpEvents.ended());
  await settle();
  assertEquals(reports(store, parent, child), {
    texts: ["first part", "second part done"],
    outcomes: ["completed", "completed"],
  });
  await host.stop();
});

Deno.test("review: an Antigravity child's answer is reported after a long run of acts", async () => {
  const { host, start, spawn, move, claude, agy, store } = await mixed({
    defaultSandbox: false,
  });
  const parent = await start({ sandbox: false });
  const child = await spawn(parent);
  claude.emit(child, claudeEvents.result("first part"));
  claude.emit(parent, claudeEvents.result("waiting"));
  await settle();
  await move(child, "antigravity");
  const sent = await claude.tool(parent, "send_message", {
    to: child,
    text: "next part",
  });
  assertEquals(sent.isError, false, sent.text);
  await settle();
  agy.emit(
    child,
    acpEvents.update("agent_message_chunk", {
      messageId: "step-1",
      content: { type: "text", text: "second part done" },
      _meta: { helm: { assembledFrom: 1 } },
    }),
  );
  // More acts after its words than the bus once looked back over.
  for (let i = 0; i < 150; i++) {
    agy.emit(child, acpEvents.command(`c${i}`, "true"));
  }
  agy.emit(child, acpEvents.ended());
  await settle();
  assertEquals(reports(store, parent, child).texts, [
    "first part",
    "second part done",
  ]);
  await host.stop();
});

Deno.test("review: a Codex child's turn end is reported to its parent", async () => {
  const { host, start, spawn, move, claude, codex, store } = await mixed({
    defaultSandbox: false,
  });
  const parent = await start({ sandbox: false });
  const child = await spawn(parent);
  claude.emit(child, claudeEvents.result("first part"));
  claude.emit(parent, claudeEvents.result("waiting"));
  await settle();
  await move(child, "codex");
  const sent = await claude.tool(parent, "send_message", {
    to: child,
    text: "next part",
  });
  assertEquals(sent.isError, false, sent.text);
  await settle();
  const thread = `thread-${child}`;
  codex.emit(child, codexEvents.turnStarted(thread));
  codex.emit(child, codexEvents.delta(thread, "m-1", "second "));
  codex.emit(child, codexEvents.message(thread, "m-1", "second part done"));
  // Reasoning is not what it said to its parent.
  codex.emit(child, codexEvents.reasoning(thread, "r-1", ["thinking it over"]));
  codex.emit(child, codexEvents.turnCompleted(thread));
  await settle();
  assertEquals(reports(store, parent, child), {
    texts: ["first part", "second part done"],
    outcomes: ["completed", "completed"],
  });
  await host.stop();
});

// Finding 5: the stop epoch is summed over the lineage as it is when the
// spawn lands, so detaching the child after the user stopped the family
// lets a spawn that was in flight through.
Deno.test({
  name:
    "review: a spawn in flight when the user stops the family starts nothing, though the spawner is then detached",
  fn: async () => {
    const { host, driver, store, start, execute } = await rig();
    // The model list is slow to come, so a spawn naming a model waits on it.
    let release = () => {};
    const slow = new Promise<void>((resolve) => release = resolve);
    const describe = driver.describeProfile.bind(driver);
    driver.describeProfile = async () => {
      await slow;
      return describe();
    };
    const parent = await start();
    // A child, made as a spawn makes it (a spawn here would wait on the
    // model list itself).
    const lead = store.session(parent)!;
    const child = "child-1";
    store.createSession({
      id: child,
      provider: lead.provider,
      title: "the part",
      cwd: lead.cwd,
      repoRoot: lead.repoRoot,
      profile: lead.profile,
      mode: lead.mode,
      model: null,
      sandbox: lead.sandbox,
      sandboxWritePaths: [],
      parentId: parent,
    } as never);
    await execute({ kind: "prompt", sessionId: child, text: "work" });
    const before = new Set(host.listSessions().map((s) => s.id));
    const spawning = driver.tool(child, "spawn_session", {
      prompt: "the grandchild's part",
      model: driver.models[0].id,
    });
    await settle();
    // Still in flight: nothing made yet.
    assertEquals(host.listSessions().filter((s) => !before.has(s.id)), []);
    // The user stops the whole family, then takes the child over.
    await execute({ kind: "interrupt", sessionId: parent });
    await settle();
    await execute({ kind: "detach-session", sessionId: child });
    release();
    const outcome = await spawning;
    await settle();
    assertEquals(outcome.isError, true, outcome.text);
    assertEquals(host.listSessions().filter((s) => !before.has(s.id)), []);
    await host.stop();
  },
});

// Checked and sound: a family that mixes providers still stops with its
// head. Kept as coverage; these pass.
for (const how of ["interrupt", "archive"] as const) {
  Deno.test(`review: ${how} on a Claude root stops its Antigravity grandchild`, async () => {
    const { host, start, spawn, move, claude, agy, execute, session } =
      await mixed({ defaultSandbox: false });
    const root = await start({ sandbox: false });
    const child = await spawn(root);
    const grandchild = await spawn(child);
    claude.emit(grandchild, claudeEvents.result("first part"));
    await settle();
    await move(grandchild, "antigravity");
    await execute({ kind: "prompt", sessionId: grandchild, text: "go on" });
    await settle();
    assertEquals(session(grandchild).status, "working");
    agy.calls = [];
    await execute(
      how === "interrupt"
        ? { kind: "interrupt", sessionId: root }
        // Archive with no choice keeps live work in view (#keepLiveWork);
        // the user's "all" stops it.
        : { kind: "archive", sessionId: root, archived: true, family: "all" },
    );
    await settle();
    // Once by an interrupt; "all" may stop it again as each above it is
    // archived.
    const cancels = agy.calls.filter((c) =>
      c.method === "cancel" && c.id === grandchild
    )
      .length;
    assert(how === "interrupt" ? cancels === 1 : cancels >= 1, `${cancels}`);
    await host.stop();
  });
}
