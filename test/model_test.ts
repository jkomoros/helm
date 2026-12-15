import { assert, assertEquals } from "@std/assert";
import { normalizeClaudeEvent } from "../src/host/normalize.ts";
import type { EventRecord } from "../src/host/types.ts";
import { MAIN_SCOPE, toolSummary, Transcript } from "../src/client/model.ts";
import { claudeEvents } from "./fake-driver.ts";

/** Numbers provider events the way the host's log does. */
function log(...natives: unknown[]): EventRecord[] {
  return natives.map((native, index) => ({
    sessionId: "s",
    seq: index + 1,
    ts: "2026-01-01T00:00:00.000Z",
    source: "provider",
    ...normalizeClaudeEvent(native),
    native,
  }));
}

const prompt = (text: string): EventRecord => ({
  sessionId: "s",
  seq: 0,
  ts: "",
  source: "helm",
  kind: "helm.prompt",
  role: "user",
  text,
  toolName: null,
  toolUseId: null,
  parentToolUseId: null,
  native: { text, issuedBy: "local" },
});

Deno.test("streaming text is a draft until the complete message replaces it", () => {
  const transcript = new Transcript();
  const events = log(
    claudeEvents.delta("Hel"),
    claudeEvents.delta("lo"),
    claudeEvents.assistant("Hello"),
  );
  transcript.add(events.slice(0, 2), true);
  assertEquals(transcript.draft(MAIN_SCOPE), [
    { type: "text", text: "Hello", name: "" },
  ]);
  assertEquals(transcript.items(MAIN_SCOPE), []);
  transcript.add(events.slice(2), true);
  assertEquals(transcript.draft(MAIN_SCOPE), []);
  assertEquals(
    transcript.items(MAIN_SCOPE).map((item) => [item.type, item.seq]),
    [["text", 3]],
  );
});

Deno.test("a tool call collects its result and keeps unchanged items identical", () => {
  const transcript = new Transcript();
  const events = log(
    claudeEvents.assistant("Looking"),
    claudeEvents.toolUse("Bash", "t1", { command: "ls -la\necho done" }),
    claudeEvents.toolResult("t1", "a.txt"),
    claudeEvents.result(),
  );
  transcript.add(events.slice(0, 2), true);
  const before = transcript.items(MAIN_SCOPE);
  assert(before[1].type === "tool");
  assertEquals(before[1].result, null);
  transcript.add(events.slice(2), true);
  const after = transcript.items(MAIN_SCOPE);
  assertEquals(after.map((item) => item.type), ["text", "tool", "note"]);
  assert(after[1].type === "tool");
  assertEquals(after[1].result?.text, "a.txt");
  // The text did not change, so it is the same object and is not re-rendered.
  assert(after[0] === before[0]);
  assert(after[1] !== before[1]);
  assertEquals(toolSummary("Bash", after[1].input), "ls -la");
});

Deno.test("a sub-agent's messages live under its parent's tool call", () => {
  const transcript = new Transcript();
  transcript.add(
    log(
      claudeEvents.toolUse("Task", "t9", { description: "survey the repo" }),
      claudeEvents.assistant("child says hi", "t9"),
      claudeEvents.delta("child draft", "t9"),
      claudeEvents.delta("main draft"),
    ),
    true,
  );
  const main = transcript.items(MAIN_SCOPE);
  assertEquals(main.length, 1);
  assert(main[0].type === "tool");
  assertEquals(main[0].childCount, 1);
  assertEquals(transcript.items("t9").map((item) => item.type), ["text"]);
  assertEquals(transcript.draft("t9")[0].text, "child draft");
  assertEquals(transcript.draft(MAIN_SCOPE)[0].text, "main draft");
});

Deno.test("a live event that skips ahead is refused so the page can catch up", () => {
  const transcript = new Transcript();
  const events = log(
    claudeEvents.assistant("one"),
    claudeEvents.assistant("two"),
    claudeEvents.assistant("three"),
  );
  assertEquals(transcript.add([events[0]], true), true);
  assertEquals(transcript.add([events[2]], true), false);
  assertEquals(transcript.lastSeq, 1);
  // The catch-up answer is not live, and may itself skip replaced deltas.
  assertEquals(transcript.add(events.slice(1)), true);
  assertEquals(transcript.lastSeq, 3);
  // Receiving an event twice changes nothing.
  transcript.add(events);
  assertEquals(transcript.items(MAIN_SCOPE).length, 3);
});

Deno.test("an older page is placed before what is already held", () => {
  const transcript = new Transcript();
  const events = log(
    claudeEvents.assistant("one"),
    claudeEvents.assistant("two"),
    claudeEvents.assistant("three"),
  );
  transcript.add(events.slice(2));
  assertEquals(transcript.firstSeq, 3);
  transcript.add(events.slice(0, 2));
  assertEquals(transcript.firstSeq, 1);
  assertEquals(transcript.items(MAIN_SCOPE).map((item) => item.seq), [1, 2, 3]);
});

Deno.test("2,000 events build once and are not rebuilt by a streaming delta", () => {
  const transcript = new Transcript();
  const natives: unknown[] = [];
  for (let i = 0; i < 1000; i++) {
    natives.push(
      claudeEvents.toolUse("Read", `t${i}`, { file_path: `/f${i}` }),
    );
    natives.push(claudeEvents.toolResult(`t${i}`, "contents"));
  }
  const events = log(...natives);
  transcript.add([{ ...prompt("go"), seq: 0 }]);
  transcript.add(events);
  const items = transcript.items(MAIN_SCOPE);
  assertEquals(items.length, 1001);
  transcript.add(
    log(claudeEvents.delta("x")).map((e) => ({ ...e, seq: 2001 })),
    true,
  );
  assert(transcript.items(MAIN_SCOPE) === items);
});

Deno.test("a model switch is noted once, in helm's words", () => {
  const transcript = new Transcript();
  const echo = {
    type: "user",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content:
        "<local-command-stdout>Set model to `small-1`</local-command-stdout>",
    },
  };
  const switched: EventRecord = {
    ...prompt("Model: Small 1"),
    seq: 2,
    kind: "helm.model",
    role: "system",
  };
  transcript.add([...log(echo), switched]);
  const items = transcript.items(MAIN_SCOPE);
  assertEquals(items.length, 1);
  assertEquals("text" in items[0] && items[0].text, "Model: Small 1");
});
