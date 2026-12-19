import { assert, assertEquals } from "@std/assert";
import { heldView } from "../src/client/held-model.ts";
import { MAIN_SCOPE, Transcript } from "../src/shared/model.ts";
import { acpAct } from "../src/host/acp.ts";
import { dialectOf } from "../src/host/dialect.ts";
import { AgentHost } from "../src/host/host.ts";
import { PROVIDERS } from "../src/host/providers.ts";
import { Store } from "../src/host/store.ts";
import type { ProviderId, StartCommand } from "../src/host/types.ts";
import {
  acpEvents,
  claudeEvents,
  codexEvents,
  FakeDriver,
} from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

async function rig() {
  const store = new Store(":memory:");
  const claude = new FakeDriver("claude");
  const codex = new FakeDriver("codex");
  const agy = new FakeDriver("antigravity");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [claude, codex, agy],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      nameSessions: false,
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
    agy,
    session: () => host.listSessions()[0],
    async start(extra: Partial<StartCommand> = {}): Promise<string> {
      const receipt = await host.execute({
        id: `c-${++commands}`,
        kind: "start",
        trustDirectory: true,
        issuedBy: "local",
        cwd,
        prompt: "hello",
        provider: "antigravity",
        ...extra,
      });
      assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
      return receipt.sessionId!;
    },
    move: (sessionId: string, provider: ProviderId) =>
      host.execute({
        id: `c-${++commands}`,
        kind: "move",
        sessionId,
        provider,
        trustDirectory: true,
        issuedBy: "local",
      }),
  };
}

Deno.test("Antigravity is offered as a provider with one login", async () => {
  const { host } = await rig();
  const provider = host.describe().providers[2];
  assertEquals(provider.label, "Antigravity");
  assertEquals(provider.profiles, ["~/.gemini"]);
  assertEquals(provider.defaultMode, "auto");
  assertEquals(provider.resumesElsewhere, false);
  assertEquals(provider.sandbox, false);
  assert(provider.confinement);
  await host.stop();
});

Deno.test("an Antigravity turn moves status, model, mode, context and limits", async () => {
  const { host, store, agy, session, start } = await rig();
  agy.readUsage = () =>
    Promise.resolve({
      limits: [{
        window: "five-hour",
        usedPercent: 25,
        resetsAt: "2026-12-16T03:28:44Z",
        status: "allowed",
      }],
      native: null,
    });
  const id = await start();
  assertEquals(
    store.sessionResumeState(id)?.providerSessionId,
    `thread-${id}`,
  );
  agy.emit(id, acpEvents.initialized("1.5.31"));
  agy.emit(id, acpEvents.opened("gemini-fast"));
  agy.emit(id, acpEvents.usage(0));
  assertEquals(session().context, null);
  agy.emit(id, acpEvents.chunk("Hi"));
  assertEquals(session().status, "working");
  assertEquals(session().model, "gemini-fast");
  agy.emit(id, acpEvents.usage(10022));
  assertEquals(session().context?.tokens, 10022);
  assertEquals(session().context?.window, 1048576);
  agy.emit(
    id,
    acpEvents.update("current_mode_update", {
      currentModeId: "plan",
    }),
  );
  assertEquals(session().mode, "plan");
  agy.emit(id, acpEvents.ended());
  assertEquals(session().status, "idle");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const [limit] = host.limits();
  assertEquals(
    [limit.profile, limit.window, limit.utilization, limit.resetsAt],
    ["~/.gemini", "five_hour", 0.25, 1797391724],
  );
  // What the store reads back after a restart says the same.
  const events = store.contextEvents(id);
  assert(events.some((event) => event.kind === "acp.usage_update"));
  assertEquals(host.describe().providers[2].version, "1.5.31");
  await host.stop();
});

Deno.test("a session keeps its mode's caution across providers", async () => {
  const { host, session, start, move } = await rig();
  const arrives = async (from: ProviderId, mode: string, to: ProviderId) => {
    const id = await start({ provider: from, mode });
    const receipt = await move(id, to);
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    return host.listSessions().find((each) => each.id === id)!.mode;
  };
  assertEquals(await arrives("claude", "plan", "antigravity"), "default");
  assertEquals(
    await arrives("claude", "acceptEdits", "antigravity"),
    "accept-edits",
  );
  assertEquals(await arrives("claude", "auto", "antigravity"), "auto");
  assertEquals(await arrives("codex", "read-only", "antigravity"), "default");
  assertEquals(
    await arrives("antigravity", "accept-edits", "claude"),
    "acceptEdits",
  );
  assertEquals(await arrives("antigravity", "default", "codex"), "read-only");
  assert(session());
  await host.stop();
});

Deno.test("a session moved off Antigravity takes its conversation along", async () => {
  const { host, claude, agy, start, move } = await rig();
  const id = await start();
  agy.emit(id, acpEvents.chunk("The answer "));
  agy.emit(id, {
    ...acpEvents.update("agent_message_chunk", {
      messageId: "step-1",
      content: { type: "text", text: "The answer is 42" },
      _meta: { helm: { assembledFrom: 2 } },
    }),
  });
  agy.emit(id, acpEvents.command("c1", "cat notes"));
  agy.emit(
    id,
    acpEvents.command("c1", "cat notes", "completed", {
      text: "remember the milk",
      exit: 0,
    }),
  );
  agy.emit(id, acpEvents.ended());
  await move(id, "claude");
  await host.execute({
    id: "next",
    kind: "prompt",
    sessionId: id,
    text: "go on",
    issuedBy: "local",
  });
  const call = claude.calls.find((each) => each.method === "startSession");
  assert(call?.method === "startSession");
  for (const said of ["The answer is 42", "cat notes", "remember the milk"]) {
    assert(call.input.text.includes(said), said);
  }
  await host.stop();
});

Deno.test("the transcript draws an Antigravity session", async () => {
  const { host, agy, start } = await rig();
  const id = await start();
  agy.emit(id, acpEvents.chunk("Think", "step-1", true));
  const transcript = new Transcript();
  transcript.add(host.eventsAfter(id, 0));
  assertEquals(
    transcript.draft(MAIN_SCOPE).map((block) => [block.type, block.text]),
    [["thinking", "Think"]],
  );
  agy.emit(id, acpEvents.command("c1", "false"));
  agy.emit(
    id,
    acpEvents.command("c1", "false", "failed", { text: "no", exit: 1 }),
  );
  agy.emit(id, acpEvents.ended("cancelled"));
  agy.emit(id, acpEvents.failed("out of quota"));
  const whole = new Transcript();
  whole.add(host.eventsAfter(id, 0));
  const items = whole.items(MAIN_SCOPE);
  const tool = items.find((item) => item.type === "tool");
  assert(tool?.type === "tool");
  assertEquals([tool.name, tool.input.command], ["Shell", "false"]);
  assertEquals([tool.result?.text, tool.result?.isError], ["no", true]);
  assertEquals(
    items.flatMap((item) => item.type === "note" ? [item.text] : []),
    ["Turn stopped", "Turn ended: out of quota"],
  );
  await host.stop();
});

Deno.test("an Antigravity edit is held as the diff it is, with where it leads", () => {
  const call = {
    toolCallId: "e1",
    name: "edit_file",
    kind: "edit",
    locations: [{ path: "/private/tmp/a.txt" }],
    rawInput: { Path: "/tmp/a.txt", Replacement: "bye", Target: "hi", All: 1 },
    content: [
      { type: "diff", path: "/tmp/a.txt", oldText: "hi", newText: "bye" },
    ],
  };
  const act = acpAct(call)!;
  assertEquals(act.input, {
    file_path: "/tmp/a.txt",
    old_string: "hi",
    new_string: "bye",
    resolved_path: "/private/tmp/a.txt",
    All: 1,
  });
  assertEquals(heldView({ toolName: act.name, input: act.input }).kind, "edit");
  const created = acpAct({
    ...call,
    content: [{ type: "diff", path: "/tmp/a.txt", newText: "new" }],
  })!;
  assertEquals(
    heldView({ toolName: created.name, input: created.input }).kind,
    "write",
  );
});

Deno.test("an event's shape says whose it is", () => {
  assertEquals(dialectOf(claudeEvents.result()), "claude");
  assertEquals(dialectOf(codexEvents.turnStarted("t")), "codex");
  for (
    const event of [
      acpEvents.opened(),
      acpEvents.initialized(),
      acpEvents.chunk("x"),
      acpEvents.ended(),
      acpEvents.failed("x"),
    ]
  ) assertEquals(dialectOf(event), "acp");
  assertEquals(dialectOf({ text: "helm's own" }), null);
});

Deno.test("every mode a session can arrive in is one the provider has", () => {
  for (const facts of Object.values(PROVIDERS)) {
    for (const mode of [facts.defaultMode, ...Object.values(facts.arrival)]) {
      assert(facts.modes[mode], `${facts.label} ${mode}`);
      assert(facts.modes[mode].width < 4);
    }
  }
});
