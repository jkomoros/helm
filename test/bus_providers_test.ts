// A child of another provider than its parent's: a Claude lead asking a
// Gemini (Antigravity) or Codex session for a second opinion.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { StartInput } from "../src/host/driver.ts";
import type { BusTurn, ProviderId } from "../src/host/types.ts";
import { cwd, rig, settle } from "./bus-rig.ts";
import { acpEvents, codexEvents } from "./fake-driver.ts";

/** A rig offering Codex and Antigravity beside Claude. */
async function crossRig(sandbox = false) {
  const r = await rig({ sandbox, providers: ["codex", "antigravity"] });
  return {
    ...r,
    /** The user starts a session of `provider` in the rig's repository. */
    async trust(provider: ProviderId) {
      const receipt = await r.execute({
        kind: "start",
        trustDirectory: true,
        cwd,
        prompt: "hello",
        provider,
      });
      assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    },
    session: (id: string) => r.host.listSessions().find((s) => s.id === id)!,
    lastTurn: (id: string) =>
      r.host.eventsAfter(id, 0).findLast((e) => e.kind === "helm.bus.turn")
        ?.native as BusTurn | undefined,
  };
}

/** What the session's driver was started with. */
function started(
  calls: { method: string; id?: string; input?: unknown }[],
  id: string,
): StartInput {
  const call = calls.find((c) => c.method === "startSession" && c.id === id);
  assert(call, `no start for ${id}`);
  return call.input as StartInput;
}

Deno.test("a Claude lead starts a Gemini critic, whose final message comes back as its report", async () => {
  const r = await crossRig();
  const agy = r.other("antigravity");
  await r.trust("antigravity");
  const parent = await r.start();
  const child = await r.spawn(parent, {
    provider: "gemini",
    prompt: "critique the design",
  });
  const session = r.session(child);
  assertEquals(session.provider, "antigravity");
  assertEquals(session.profile, "~/.gemini");
  // The parent is in Claude's auto, and Antigravity has an auto as wide.
  assertEquals(session.mode, "auto");
  assertEquals(session.model, null);
  assertEquals(session.sandbox, false);
  const input = started(agy.calls, child);
  assertStringIncludes(input.text, "critique the design");
  // It has no bus tools, and is told its last word is its report.
  assertEquals(input.tools, undefined);
  assertStringIncludes(input.instructions ?? "", "delivered to that agent");
  assert(!(input.instructions ?? "").includes("spawn_session"));

  const waiting = r.driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  await settle();
  agy.emit(child, acpEvents.chunk("Two "));
  agy.emit(child, {
    ...acpEvents.update("agent_message_chunk", {
      messageId: "step-1",
      content: { type: "text", text: "Two flaws: X and Y." },
      _meta: { helm: { assembledFrom: 2 } },
    }),
  });
  agy.emit(child, acpEvents.ended());
  const outcome = await waiting;
  assertEquals(outcome.isError, false, outcome.text);
  assertStringIncludes(outcome.text, "Two flaws: X and Y.");
  assertEquals(r.lastTurn(child)?.outcome, "completed");
  await r.host.stop();
});

Deno.test("a Gemini critic's cut-off turn is reported as failed", async () => {
  const r = await crossRig();
  const agy = r.other("antigravity");
  await r.trust("antigravity");
  const parent = await r.start();
  const child = await r.spawn(parent, { provider: "antigravity" });
  agy.emit(child, acpEvents.ended("max_tokens"));
  await settle();
  assertEquals(r.lastTurn(child)?.outcome, "failed");
  await r.host.stop();
});

Deno.test("a Codex child takes the widest Codex mode no wider than its parent's, and reports its answer", async () => {
  const r = await crossRig();
  const codex = r.other("codex");
  await r.trust("codex");
  const parent = await r.start();
  // Accept edits: Codex has no mode that edits and asks before commands,
  // so the child reads only.
  await r.execute({ kind: "set-mode", sessionId: parent, mode: "acceptEdits" });
  const child = await r.spawn(parent, { provider: "codex" });
  assertEquals(r.session(child).provider, "codex");
  assertEquals(r.session(child).mode, "read-only");
  const thread = `thread-${child}`;
  const waiting = r.driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  await settle();
  codex.emit(child, codexEvents.message(thread, "m1", "Looks right to me."));
  codex.emit(child, codexEvents.turnCompleted(thread));
  const outcome = await waiting;
  assertStringIncludes(outcome.text, "Looks right to me.");
  assertEquals(r.lastTurn(child)?.outcome, "completed");
  // A message to it is a bus message, given to the Codex driver.
  codex.calls = [];
  const sent = await r.driver.tool(parent, "send_message", {
    to: child,
    text: "and the tests?",
  });
  assertEquals(sent.isError, false, sent.text);
  await settle();
  const prompt = codex.calls.find((c) => c.method === "prompt");
  assertStringIncludes(JSON.stringify(prompt), "and the tests?");
  await r.host.stop();
});

Deno.test("a child of another provider is refused where it would be wider or costlier", async () => {
  const r = await crossRig();
  await r.trust("antigravity");
  const parent = await r.start();
  const refused = async (args: Record<string, unknown>, says: string) => {
    const outcome = await r.driver.tool(parent, "spawn_session", {
      prompt: "x",
      ...args,
    });
    assertEquals(outcome.isError, true, outcome.text);
    assertStringIncludes(outcome.text, says);
  };
  await refused({ provider: "mistral" }, "offers no provider");
  await refused(
    { provider: "gemini", model: "gemini-pro" },
    "default model",
  );
  assertEquals(
    r.host.listSessions().filter((s) => s.parentId === parent).length,
    0,
  );
  // No Codex session has run in the repository: its parent's trust of the
  // repository is enough.
  const codex = await r.spawn(parent, { provider: "codex" });
  assertEquals(r.session(codex).provider, "codex");
  // Naming its own provider is no change at all.
  const own = await r.spawn(parent, { provider: "claude" });
  assertEquals(r.session(own).provider, "claude");
  assertEquals(r.session(own).profile, r.session(parent).profile);
  await r.host.stop();
});

Deno.test("a sandboxed lead's child of another provider is held as a move holds it", async () => {
  const r = await crossRig(true);
  await r.trust("antigravity");
  await r.trust("codex");
  const parent = await r.start();
  assertEquals(r.session(parent).sandbox, true);
  // helm cannot sandbox Antigravity: it only plans.
  const gemini = await r.spawn(parent, { provider: "gemini" });
  assertEquals(r.session(gemini).mode, "plan");
  assertEquals(started(r.other("antigravity").calls, gemini).mode, "plan");
  // Codex's auto runs in Codex's own sandbox.
  const codex = await r.spawn(parent, { provider: "codex" });
  assertEquals(r.session(codex).mode, "auto");
  await r.host.stop();
});
Deno.test("every session with the bus is told which providers it may start", async () => {
  const r = await crossRig();
  const parent = await r.start();
  const input = started(r.driver.calls, parent);
  assertStringIncludes(input.instructions ?? "", '"antigravity" (Gemini)');
  assertStringIncludes(input.instructions ?? "", '"codex" (GPT)');
  const spawn = input.tools?.find((t) => t.name === "spawn_session");
  assertStringIncludes(JSON.stringify(spawn?.parameters), "provider");
  await r.host.stop();
  // Where helm offers only Claude, neither says a word of it.
  const alone = await rig({ sandbox: false });
  const lone = await alone.start();
  const plain = started(alone.driver.calls, lone);
  assert(!(plain.instructions ?? "").includes("other providers"));
  const tool = plain.tools?.find((t) => t.name === "spawn_session");
  assert(!JSON.stringify(tool?.parameters).includes('"provider"'));
  await alone.host.stop();
});

Deno.test("narrowing the lead narrows its children of other providers to their own modes", async () => {
  const r = await crossRig();
  await r.trust("codex");
  await r.trust("antigravity");
  const parent = await r.start();
  const codex = await r.spawn(parent, { provider: "codex" });
  const gemini = await r.spawn(parent, { provider: "gemini" });
  const setMode = async (mode: string) => {
    const receipt = await r.execute({
      kind: "set-mode",
      sessionId: parent,
      mode,
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  };
  await setMode("acceptEdits");
  assertEquals(r.session(codex).mode, "read-only");
  assertEquals(r.session(gemini).mode, "accept-edits");
  assert(
    r.other("codex").calls.some((c) =>
      c.method === "setMode" && c.id === codex
    ),
  );
  await setMode("plan");
  assertEquals(r.session(gemini).mode, "plan");
  // Widening the lead widens nobody below it.
  await setMode("auto");
  assertEquals(r.session(codex).mode, "read-only");
  assertEquals(r.session(gemini).mode, "plan");
  await r.host.stop();
});

Deno.test("a lead under a sandboxed session starts a child of another provider only planning", async () => {
  const r = await crossRig(true);
  await r.trust("antigravity");
  const lead = await r.start();
  const middle = await r.spawn(lead);
  // However the middle session lost its switch, the lead above has it.
  r.store.updateSession(middle, { sandbox: false }, { touch: false });
  const gemini = await r.spawn(middle, { provider: "gemini" });
  assertEquals(r.session(gemini).mode, "plan");
  await r.host.stop();
});

Deno.test("a Codex child can review its Claude parent's pitch", async () => {
  const r = await crossRig();
  const codex = r.other("codex");
  await r.trust("codex");
  const parent = await r.start();
  await r.driver.tool(parent, "mark_message", { label: "pitch" });
  r.finish(parent, "The pitch.");
  await settle();
  await r.execute({ kind: "prompt", sessionId: parent, text: "attack it" });
  const child = await r.spawn(parent, { provider: "codex", reviews: "pitch" });
  await settle();
  const thread = `thread-${child}`;
  codex.emit(child, codexEvents.message(thread, "m1", "It breaks on a move."));
  codex.emit(child, codexEvents.turnCompleted(thread));
  await settle();
  const [review] = r.host.sessionOverview(parent)!.marks[0].reviews;
  assertEquals(review.sessionId, child);
  assertEquals(review.state, "done");
  assertEquals(review.report?.text, "It breaks on a move.");
  await r.host.stop();
});

Deno.test("where its driver can carry them, a Gemini or Codex child has helm's tools, named in its own words", async () => {
  const r = await crossRig();
  for (const provider of ["antigravity", "codex"] as const) {
    r.other(provider).source.capabilities.sessionTools = true;
  }
  await r.trust("antigravity");
  await r.trust("codex");
  const parent = await r.start();
  for (
    const [provider, own, not] of [
      ["antigravity", "invoke_subagent", "spawn_agent"],
      ["codex", "spawn_agent", "invoke_subagent"],
    ] as const
  ) {
    const child = await r.spawn(parent, { provider, prompt: "help" });
    const input = started(r.other(provider).calls, child);
    const names = (input.tools ?? []).map((tool) => tool.name);
    for (const name of ["spawn_session", "send_message", "show_panel"]) {
      assert(names.includes(name), `${provider} lacks ${name}`);
    }
    const text = input.instructions ?? "";
    assertStringIncludes(text, "Working with other agents in helm");
    assertStringIncludes(text, own);
    assert(!text.includes(not));
    assert(!text.includes("built-in Agent tool"));
    // With no origin field, it is told how to tell the user's words apart.
    assertStringIncludes(text, "reaches you as the user's turn");
    assert(!text.includes("delivered to that agent"));
  }
  await r.host.stop();
});
