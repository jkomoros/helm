// From a devil's-advocate review of `bus-detach-final`: what a parent is told
// when a child moved off Claude ends a turn. Each test here fails on that
// branch because of the finding it names.
import { assertEquals } from "@std/assert";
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
async function mixed() {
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
      defaultSandbox: false,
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
  const rig = {
    host,
    store,
    claude,
    agy,
    codex,
    /** A Claude root and a child of it moved to `provider`, idle. */
    async family(provider: ProviderId) {
      const start = await execute({
        kind: "start",
        trustDirectory: true,
        cwd,
        prompt: "lead the work",
        sandbox: false,
      });
      assertEquals(start.status, "succeeded", JSON.stringify(start));
      const parent = start.sessionId!;
      const before = new Set(store.listSessions().map((s) => s.id));
      const spawned = await claude.tool(parent, "spawn_session", {
        prompt: "do the part",
      });
      assertEquals(spawned.isError, false, spawned.text);
      const child = store.listSessions().find((s) => !before.has(s.id))!.id;
      claude.emit(child, claudeEvents.result("first part"));
      claude.emit(parent, claudeEvents.result("waiting"));
      await settle();
      const moved = await execute({
        kind: "move",
        sessionId: child,
        provider,
        trustDirectory: true,
      });
      assertEquals(moved.status, "succeeded", JSON.stringify(moved));
      return { parent, child };
    },
    async send(parent: string, child: string, text: string) {
      const sent = await claude.tool(parent, "send_message", {
        to: child,
        text,
      });
      assertEquals(sent.isError, false, sent.text);
      await settle();
    },
  };
  return rig;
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

const said = (text: string, messageId = "step-1") =>
  acpEvents.update("agent_message_chunk", {
    messageId,
    content: { type: "text", text },
    _meta: { helm: { assembledFrom: 1 } },
  });

// Finding 1: a Codex or Antigravity turn that ends saying nothing (an error,
// a cancel, only acts) is reported with the text of an earlier turn, as if it
// were this turn's answer. The scan for the last thing said does not stop at
// the turn's start. On main this read "(no final message; the turn ended:
// ...)", since the scan saw only Claude's shapes.
Deno.test({
  name:
    "review(final): an Antigravity turn that fails saying nothing is not reported with the turn before's answer",
  fn: async () => {
    const { host, store, agy, family, send } = await mixed();
    const { parent, child } = await family("antigravity");
    await send(parent, child, "second part");
    agy.emit(child, said("second part done"));
    agy.emit(child, acpEvents.ended());
    await settle();
    await send(parent, child, "third part");
    agy.emit(child, acpEvents.failed("quota exhausted"));
    await settle();
    const { texts, outcomes } = reports(store, parent, child);
    assertEquals(outcomes, ["completed", "completed", "failed"]);
    assertEquals(texts.length, 3);
    assertEquals(texts[2].includes("second part done"), false, texts[2]);
    await host.stop();
  },
});

Deno.test({
  name:
    "review(final): a Codex turn that fails saying nothing is not reported with the turn before's answer",
  fn: async () => {
    const { host, store, codex, family, send } = await mixed();
    const { parent, child } = await family("codex");
    const thread = `thread-${child}`;
    await send(parent, child, "second part");
    codex.emit(child, codexEvents.turnStarted(thread));
    codex.emit(child, codexEvents.message(thread, "m-1", "second part done"));
    codex.emit(child, codexEvents.turnCompleted(thread));
    await settle();
    await send(parent, child, "third part");
    codex.emit(child, codexEvents.turnStarted(thread, "turn-2"));
    codex.emit(
      child,
      codexEvents.turnCompleted(thread, "failed", "usage limit reached"),
    );
    await settle();
    const { texts, outcomes } = reports(store, parent, child);
    assertEquals(outcomes, ["completed", "completed", "failed"]);
    assertEquals(texts.length, 3);
    assertEquals(texts[2].includes("second part done"), false, texts[2]);
    await host.stop();
  },
});

// Finding 2: a Codex sub-agent's thread ending after the session's own turn
// ended is read as the session's turn end: the parent gets a second report of
// the same turn, carrying the sub-agent's outcome. `#outcome` (and the turn
// end it settles) takes the newest "result" whoever's it is; the host marks a
// sub-agent's events with `parentToolUseId`, which the text scan heeds and
// these do not.
Deno.test({
  name:
    "review(final): a Codex sub-agent ending after its session's turn does not report that turn again",
  fn: async () => {
    const { host, store, codex, family, send } = await mixed();
    const { parent, child } = await family("codex");
    const thread = `thread-${child}`;
    const sub = `thread-sub-${child}`;
    await send(parent, child, "second part");
    codex.emit(child, codexEvents.threadStarted(thread));
    codex.emit(child, codexEvents.turnStarted(thread));
    codex.emit(child, codexEvents.threadStarted(sub, "gpt-fake", thread));
    codex.emit(child, codexEvents.turnStarted(sub));
    codex.emit(child, codexEvents.message(thread, "m-1", "second part done"));
    codex.emit(child, codexEvents.turnCompleted(thread));
    await settle();
    // The sub-agent it left running is cut off afterwards.
    codex.emit(child, codexEvents.turnCompleted(sub, "interrupted"));
    await settle();
    assertEquals(reports(store, parent, child), {
      texts: ["first part", "second part done"],
      outcomes: ["completed", "completed"],
    });
    await host.stop();
  },
});

// Finding 3 (minor): an ACP content chunk that is not text (an image) is
// taken as the turn's answer, as "[image]", over the words before it.
Deno.test({
  name:
    "review(final): an Antigravity image after its answer does not replace the answer",
  fn: async () => {
    const { host, store, agy, family, send } = await mixed();
    const { parent, child } = await family("antigravity");
    await send(parent, child, "second part");
    agy.emit(child, said("here is the chart"));
    agy.emit(
      child,
      acpEvents.update("agent_message_chunk", {
        messageId: "step-2",
        content: { type: "image", data: "AAAA", mimeType: "image/png" },
      }),
    );
    agy.emit(child, acpEvents.ended());
    await settle();
    const { texts } = reports(store, parent, child);
    assertEquals(texts[1], "here is the chart");
    await host.stop();
  },
});

// Second review, of the reworked branch (4a12f9e).

/** The texts of the reports a parent has been given, in the bus rig. */
function reportTexts(store: Store, parent: string): string[] {
  return store.eventsAfter(parent, 0).filter((e) =>
    e.kind === "helm.bus.received" &&
    (e.native as { type?: string }).type === "report"
  ).map((e) => (e.native as { text: string }).text);
}

// Finding 4: a turn whose process ends in error reports the turn before's
// answer under the error. With the session in error, `#finalText` skips its
// early return for a newer `helm.error`, and reads the newest own `result`,
// which is the earlier turn's, without checking it is in this turn.
Deno.test({
  name:
    "review(final 2): a turn that crashes saying nothing is not reported with the turn before's answer",
  fn: async () => {
    const { host, store, driver, start, spawn, finish } = await rig();
    const parent = await start();
    const child = await spawn(parent);
    finish(child, "first part");
    finish(parent, "waiting");
    await settle();
    const sent = await driver.tool(parent, "send_message", {
      to: child,
      text: "second part",
    });
    assertEquals(sent.isError, false, sent.text);
    await settle();
    driver.close(child, "the process exited");
    await settle();
    const texts = reportTexts(store, parent);
    assertEquals(texts.length, 2, JSON.stringify(texts));
    assertEquals(texts[1].includes("first part"), false, texts[1]);
    await host.stop();
  },
});

// Finding 5: a turn cut off by a restart leaves no turn end, so the next turn
// reads back across it: a turn after the restart that says nothing was
// reported with what the cut-off turn had said, as its own final message.
// Fixed by labelling those words as said before the restart.
Deno.test({
  name:
    "review(final 2): a turn after a restart that says nothing reports the cut-off turn's words as said before the restart",
  fn: async () => {
    const store = new Store(":memory:");
    const before = await rig({ store });
    const parent = await before.start();
    const child = await before.spawn(parent);
    before.finish(child, "first part");
    before.finish(parent, "waiting");
    await settle();
    const sent = await before.driver.tool(parent, "send_message", {
      to: child,
      text: "second part",
    });
    assertEquals(sent.isError, false, sent.text);
    await settle();
    before.driver.emit(child, claudeEvents.assistant("half way through"));
    await settle();
    await before.host.stop();

    const after = await rig({ store });
    await settle();
    // The user wakes the parent, which hands the child more.
    await after.execute({ kind: "prompt", sessionId: parent, text: "go on" });
    await settle();
    const again = await after.driver.tool(parent, "send_message", {
      to: child,
      text: "third part",
    });
    assertEquals(again.isError, false, again.text);
    await settle();
    after.driver.emit(child, {
      type: "result",
      subtype: "error_during_execution",
    });
    await settle();
    const texts = reportTexts(store, parent);
    assertEquals(texts.length, 2, JSON.stringify(texts));
    // Told, but as what the cut-off turn said, not as this turn's answer.
    assertEquals(
      texts[1],
      "(nothing said since helm restarted; before that it said:)\n\n" +
        "half way through",
    );
    await after.host.stop();
  },
});

// Suspicion of the same class: an Antigravity turn the user stops, then
// prompts again at once. The ACP driver drops the stopped turn's response
// (another turn has begun), so no turn end parts the two.
Deno.test("review(final 2): an Antigravity turn stopped and prompted again at once is not reported with the stopped turn's words", async () => {
  const { host, store, agy, family, send } = await mixed();
  const { parent, child } = await family("antigravity");
  await send(parent, child, "second part");
  agy.emit(child, said("half way through"));
  await settle();
  const stopped = await host.execute(
    {
      id: "stop-1",
      issuedBy: "alice",
      kind: "interrupt",
      sessionId: child,
    } as never,
  );
  assertEquals(stopped.status, "succeeded", JSON.stringify(stopped));
  await send(parent, child, "third part");
  agy.emit(child, acpEvents.ended());
  await settle();
  const { texts } = reports(store, parent, child);
  assertEquals(
    texts.at(-1),
    "(nothing said since it was stopped; before that it said:)\n\n" +
      "half way through",
  );
  await host.stop();
});
