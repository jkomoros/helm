import { assertEquals } from "@std/assert";
import { type ContextEvent, foldContext } from "../src/host/context.ts";
import { contextGauge } from "../src/client/session-model.ts";
import { MOVED_KIND } from "../src/host/types.ts";
import { normalizeEvent } from "../src/host/normalize.ts";
import { claudeEvents, codexEvents } from "./fake-driver.ts";

let clock = 0;

/** An event as the log holds it; a Codex sub-agent's is put under its call. */
function event(
  provider: "claude" | "codex",
  native: unknown,
  parent: string | null = null,
): ContextEvent {
  const view = normalizeEvent(provider, native);
  return {
    ts: new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock)).toISOString(),
    kind: view.kind,
    parentToolUseId: parent ?? view.parentToolUseId,
    native,
  };
}

const claude = (native: unknown) => event("claude", native);
const codex = (native: unknown, parent: string | null = null) =>
  event("codex", native, parent);
const fold = (provider: "claude" | "codex", events: ContextEvent[]) =>
  foldContext(provider, events).summary();
const tokens = (input: number, cacheRead: number, cacheWrite: number) => ({
  input,
  cacheRead,
  cacheWrite,
});

Deno.test("Claude's context is the newest main-thread call's input, cache read and cache written", () => {
  const summary = fold("claude", [
    claude(claudeEvents.call("a", tokens(5, 1000, 200))),
    claude(claudeEvents.call("b", tokens(2, 1200, 300))),
    // A sub-agent's call is in a context of its own.
    claude(claudeEvents.call("sub", tokens(2, 90_000, 0), "toolu_agent")),
    // A message no model call made.
    claude({
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        model: "<synthetic>",
        content: [],
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    }),
  ]);
  assertEquals(summary?.tokens, 1502);
  // No turn has ended, so the window is not known yet.
  assertEquals(summary?.window, null);
});

Deno.test("Claude's window comes from the result's modelUsage for the model in use", () => {
  const summary = fold("claude", [
    claude(claudeEvents.call("a", tokens(2, 150_000, 10_000))),
    claude(claudeEvents.resultWithWindows({
      "fake-large-1": 200_000,
      "fake-small-1": 1_000_000,
    })),
  ]);
  assertEquals(summary?.tokens, 160_002);
  assertEquals(summary?.window, 200_000);
  assertEquals(contextGauge(summary!)?.percent, 80);
  assertEquals(contextGauge(summary!)?.level, "warn");
});

Deno.test("Claude's window follows a change of model, once the provider reports it", () => {
  const events = [
    claude(claudeEvents.call("a", tokens(2, 100_000, 0))),
    claude(claudeEvents.resultWithWindows({ "fake-large-1": 200_000 })),
    claude(claudeEvents.call("b", tokens(2, 100_000, 0), null, "fake-huge-1")),
  ];
  assertEquals(fold("claude", events)?.window, null);
  events.push(claude(claudeEvents.resultWithWindows({
    "fake-large-1": 200_000,
    "fake-huge-1[1m]": 1_000_000,
  })));
  assertEquals(fold("claude", events)?.window, 1_000_000);
});

Deno.test("a Claude compaction drops the context to what it left", () => {
  const before = [
    claude(claudeEvents.call("a", tokens(2, 190_000, 5_000))),
    claude(claudeEvents.resultWithWindows({ "fake-large-1": 200_000 })),
  ];
  assertEquals(contextGauge(fold("claude", before))?.level, "full");
  const said = fold("claude", [
    ...before,
    claude(claudeEvents.compactBoundary(195_002, 12_000)),
  ]);
  assertEquals(said?.tokens, 12_000);
  assertEquals(said?.window, 200_000);
  // Without a figure it is unknown until the next call, which gives one.
  const unsaid = [...before, claude(claudeEvents.compactBoundary(195_002))];
  assertEquals(fold("claude", unsaid)?.tokens, null);
  assertEquals(
    contextGauge(fold("claude", unsaid))?.label,
    "context compacted",
  );
  unsaid.push(claude(claudeEvents.call("c", tokens(2, 15_000, 1_000))));
  assertEquals(fold("claude", unsaid)?.tokens, 16_002);
  assertEquals(contextGauge(fold("claude", unsaid))?.percent, 8);
});

Deno.test("a move leaves the context unknown until the new agent's first call", () => {
  const events = [
    claude(claudeEvents.call("a", tokens(2, 100_000, 0))),
    claude(claudeEvents.resultWithWindows({ "fake-large-1": 200_000 })),
    {
      ts: new Date().toISOString(),
      kind: MOVED_KIND,
      parentToolUseId: null,
      native: {},
    },
  ];
  assertEquals(fold("claude", events), null);
  events.push(claude(claudeEvents.call("b", tokens(2, 30_000, 0))));
  // The window is the model's, as it was reported before.
  assertEquals(fold("claude", events)?.window, 200_000);
});

Deno.test("Codex's context is the last call's tokens against the window it reports", () => {
  const thread = "thread-1";
  const events = [
    codex(codexEvents.tokenUsage(thread, 40_000, 258_400)),
    codex(codexEvents.tokenUsage(thread, 62_000, 258_400)),
    // A sub-agent's thread, which the host puts under its call.
    codex(codexEvents.tokenUsage("child", 240_000, 258_400), "spawn-1"),
  ];
  assertEquals(fold("codex", events)?.tokens, 62_000);
  assertEquals(fold("codex", events)?.window, 258_400);
  assertEquals(contextGauge(fold("codex", events))?.percent, 24);
  // A compaction leaves it unknown, until the next usage drops it.
  events.push(codex(codexEvents.item(thread, "completed", {
    type: "contextCompaction",
    id: "cc-1",
  })));
  assertEquals(fold("codex", events)?.tokens, null);
  assertEquals(fold("codex", events)?.window, 258_400);
  events.push(codex(codexEvents.tokenUsage(thread, 9_000, 258_400)));
  assertEquals(fold("codex", events)?.tokens, 9_000);
});

Deno.test("Codex without a reported window shows tokens alone", () => {
  const summary = fold("codex", [
    codex(codexEvents.tokenUsage("t", 81_466, null)),
  ]);
  assertEquals(summary?.window, null);
  assertEquals(contextGauge(summary)?.label, "81k context");
  assertEquals(contextGauge(summary)?.percent, null);
});

Deno.test("the gauge names the exact figures and warns near the top", () => {
  const at = (tokens: number) =>
    contextGauge({ tokens, window: 1_000_000, updatedAt: "" })!;
  assertEquals(at(300_000).label, "30% context");
  assertEquals(at(300_000).level, "ok");
  assertEquals(at(300_000).title, "300,000 of 1,000,000 tokens in context");
  assertEquals(at(800_000).level, "warn");
  assertEquals(at(950_000).level, "full");
  assertEquals(at(1_200_000).percent, 100);
  assertEquals(contextGauge(null), null);
});
