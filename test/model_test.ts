import { assert, assertEquals } from "@std/assert";
import {
  normalizeClaudeEvent,
  normalizeCodexEvent,
} from "../src/host/normalize.ts";
import type { EventRecord } from "../src/host/types.ts";
import {
  busGist,
  MAIN_SCOPE,
  toolSummary,
  Transcript,
} from "../src/shared/model.ts";
import { claudeEvents, codexEvents } from "./fake-driver.ts";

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
    { type: "text", text: "Hello", name: "", index: 0 },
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

Deno.test("a page joining mid-thinking shows the thinking chip, not chat text", () => {
  const transcript = new Transcript();
  // The block's start is not in what the page got: only its deltas.
  transcript.add(log(
    claudeEvents.thinkingDelta("Let me look at "),
    claudeEvents.thinkingDelta("the model."),
  ));
  assertEquals(
    transcript.draft(MAIN_SCOPE).map(({ type }) => type),
    ["thinking"],
  );
});

Deno.test("a page joining mid tool input shows a pending tool, not chat text", () => {
  const transcript = new Transcript();
  transcript.add(log(
    claudeEvents.inputDelta('{"command": "ls', 1),
    claudeEvents.inputDelta(' -la"}', 1),
  ));
  assertEquals(
    transcript.draft(MAIN_SCOPE).map(({ type }) => type),
    ["tool"],
  );
  // The next block begins: a new chip, not more of the last one.
  transcript.add(
    log(
      claudeEvents.stream({ type: "content_block_stop", index: 1 }),
      claudeEvents.stream({
        type: "content_block_start",
        index: 2,
        content_block: { type: "text", text: "" },
      }),
      claudeEvents.stream({
        type: "content_block_delta",
        index: 2,
        delta: { type: "text_delta", text: "Done." },
      }),
    ).map((e) => ({ ...e, seq: e.seq + 2 })),
  );
  assertEquals(
    transcript.draft(MAIN_SCOPE).map(({ type, text }) => ({ type, text })),
    [{ type: "tool", text: '{"command": "ls -la"}' }, {
      type: "text",
      text: "Done.",
    }],
  );
});

Deno.test("a delta of another kind than its block's start does not join it", () => {
  const transcript = new Transcript();
  transcript.add(log(
    claudeEvents.stream({
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "" },
    }),
    claudeEvents.thinkingDelta("hmm"),
    // The thinking block's stop and the tool's start went missing.
    claudeEvents.inputDelta('{"a"', 1),
  ));
  assertEquals(
    transcript.draft(MAIN_SCOPE).map(({ type }) => type),
    ["thinking", "tool"],
  );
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

/** Numbers Codex notifications the way the host's log does. */
function codexLog(...natives: unknown[]): EventRecord[] {
  return natives.map((native, index) => ({
    sessionId: "s",
    seq: index + 1,
    ts: "2026-01-01T00:00:00.000Z",
    source: "provider",
    ...normalizeCodexEvent(native),
    native,
  }));
}

Deno.test("a Codex turn reads as text, thinking, tool calls and its end", () => {
  const t = "thread-1";
  const transcript = new Transcript();
  transcript.add(codexLog(
    codexEvents.item(t, "started", {
      type: "userMessage",
      id: "u1",
      content: [{ type: "text", text: "hi" }],
    }),
    codexEvents.item(t, "completed", {
      type: "userMessage",
      id: "u1",
      content: [{ type: "text", text: "hi" }],
    }),
    codexEvents.reasoning(t, "r1", ["Looking at the files"]),
    codexEvents.command(t, "started", "c1", "ls -la"),
    codexEvents.command(t, "completed", "c1", "ls -la", "a\nb\n", 0),
    codexEvents.command(t, "started", "c2", "false"),
    codexEvents.command(t, "completed", "c2", "false", "", 1),
    codexEvents.fileChange(t, "started", "p1", "/work/a.ts"),
    codexEvents.fileChange(t, "completed", "p1", "/work/a.ts", "declined"),
    codexEvents.message(t, "m1", "All **done**."),
    codexEvents.turnCompleted(t),
  ));
  const items = transcript.items(MAIN_SCOPE);
  // The user's own words are helm's prompt event, not repeated here.
  assertEquals(items.map((item) => item.type), [
    "thinking",
    "tool",
    "tool",
    "tool",
    "text",
    "note",
  ]);
  const [thinking, ls, fails, edit, text, done] = items;
  assert(thinking.type === "thinking");
  assertEquals(thinking.text, "Looking at the files");
  assert(ls.type === "tool" && fails.type === "tool" && edit.type === "tool");
  assertEquals(ls.name, "Shell");
  assertEquals(toolSummary(ls.name, ls.input), "ls -la");
  assertEquals(ls.input, { command: "ls -la", cwd: "/work" });
  assertEquals(ls.result, { seq: 5, text: "a\nb\n", isError: false });
  assertEquals(fails.result?.isError, true);
  assertEquals(fails.result?.text, "[exit code 1]");
  assertEquals(edit.name, "Edit");
  assertEquals(toolSummary(edit.name, edit.input), "/work/a.ts");
  assertEquals(edit.result?.isError, true);
  assert(text.type === "text");
  assertEquals(text.text, "All **done**.");
  assert(done.type === "note");
  assertEquals(done.text, "Done in 3s");
});

Deno.test("a Codex message streams as a draft until the item completes", () => {
  const t = "thread-1";
  const transcript = new Transcript();
  const events = codexLog(
    codexEvents.reasoningDelta(t, "r1", "Hmm"),
    codexEvents.delta(t, "m1", "Hel"),
    codexEvents.delta(t, "m1", "lo"),
    {
      method: "item/commandExecution/outputDelta",
      params: { threadId: t, itemId: "c1", delta: "noise" },
    },
    codexEvents.message(t, "m1", "Hello"),
  );
  transcript.add(events.slice(0, 4), true);
  assertEquals(
    transcript.draft(MAIN_SCOPE).map(({ type, text }) => ({ type, text })),
    [{ type: "thinking", text: "Hmm" }, { type: "text", text: "Hello" }],
  );
  transcript.add(events.slice(4), true);
  assertEquals(transcript.draft(MAIN_SCOPE), []);
  assertEquals(transcript.items(MAIN_SCOPE).map((item) => item.type), [
    "text",
  ]);
});

Deno.test("a Codex turn that fails, stops or retries says so", () => {
  const t = "thread-1";
  const notes = (...natives: unknown[]) => {
    const transcript = new Transcript();
    transcript.add(codexLog(...natives));
    return transcript.items(MAIN_SCOPE).map((item) =>
      item.type === "note" ? [item.tone, item.text] : item.type
    );
  };
  assertEquals(notes(codexEvents.turnCompleted(t, "interrupted")), [
    ["muted", "Turn stopped"],
  ]);
  assertEquals(
    notes(
      codexEvents.error(t, "stream disconnected", true),
      codexEvents.error(t, "usage limit reached"),
      codexEvents.turnCompleted(t, "failed", "usage limit reached"),
    ),
    [
      ["muted", "stream disconnected (retrying)"],
      ["error", "usage limit reached"],
      ["error", "Turn ended: usage limit reached"],
    ],
  );
  assertEquals(
    notes(codexEvents.item(t, "completed", {
      type: "contextCompaction",
      id: "x",
    })),
    [["muted", "Earlier conversation was compacted"]],
  );
});

Deno.test("Codex's auto-review says in the log what it allowed and refused", () => {
  const t = "thread-1";
  const review = (status: string, action: unknown, extra = {}) => ({
    method: "item/autoApprovalReview/completed",
    params: {
      threadId: t,
      turnId: "turn-1",
      reviewId: `r-${status}`,
      targetItemId: null,
      startedAtMs: 1,
      completedAtMs: 2,
      decisionSource: "agent",
      action,
      review: { status, ...extra },
    },
  });
  const transcript = new Transcript();
  const events = codexLog(
    review("approved", {
      type: "command",
      command: "git commit -m x",
      cwd: "/work",
      source: "shell",
    }, { riskLevel: "low", rationale: "A local commit." }),
    review("denied", {
      type: "networkAccess",
      host: "example.com",
      port: 443,
      protocol: "https",
      target: "example.com:443",
    }, { riskLevel: "high", rationale: null }),
    review("approved", {
      type: "mcpToolCall",
      server: "helm",
      toolName: "browser_click",
    }),
    review("inProgress", { type: "command", command: "ls" }),
    { method: "guardianWarning", params: { threadId: t, message: "Careful." } },
  );
  assertEquals(
    events[0].text,
    "Codex's auto-review allowed “git commit -m x” (low risk): A local commit.",
  );
  transcript.add(events);
  assertEquals(
    transcript.items(MAIN_SCOPE).map((item) =>
      item.type === "note" ? [item.tone, item.text] : item.type
    ),
    [
      [
        "muted",
        "Codex's auto-review allowed “git commit -m x” (low risk): A local commit.",
      ],
      [
        "error",
        "Codex's auto-review refused network access to example.com (high risk)",
      ],
      ["muted", "Codex's auto-review allowed the helm tool browser_click"],
      ["error", "Careful."],
    ],
  );
});

Deno.test("Codex notifications normalize to the kinds Claude's share", () => {
  const t = "thread-1";
  const kinds = [
    codexEvents.delta(t, "m1", "x"),
    codexEvents.message(t, "m1", "x"),
    codexEvents.reasoning(t, "r1", ["y"]),
    codexEvents.command(t, "started", "c1", "ls"),
    codexEvents.command(t, "completed", "c1", "ls", "out", 0),
    codexEvents.turnCompleted(t),
    codexEvents.rateLimits(5),
    codexEvents.error(t, "bad"),
    codexEvents.turnStarted(t),
    { method: "mcpServer/startupStatus/updated", params: {} },
  ].map((event) => {
    const view = normalizeCodexEvent(event);
    return [view.kind, view.role, view.toolName, view.toolUseId, view.text];
  });
  assertEquals(kinds, [
    ["delta", "assistant", null, "m1", null],
    ["assistant", "assistant", null, null, "x"],
    ["assistant", "assistant", null, null, "y"],
    ["tool_use", "assistant", "Shell", "c1", "ls"],
    ["tool_result", "tool", "Shell", "c1", "out"],
    ["result", "system", null, null, "completed"],
    ["rate_limit", "system", null, null, null],
    ["error", "system", null, null, "bad"],
    ["turn/started", "system", null, null, null],
    ["mcpServer/startupStatus/updated", "system", null, null, null],
  ]);
});

Deno.test("bus messages are items of their own, never the user's", () => {
  const transcript = new Transcript();
  const bus = (
    seq: number,
    kind: string,
    native: Record<string, unknown>,
  ): EventRecord => ({
    sessionId: "s",
    seq,
    ts: "",
    source: "helm",
    kind,
    role: kind === "helm.bus.received" ? "user" : "system",
    text: String(native.text),
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  });
  transcript.add([
    bus(1, "helm.bus.sent", {
      messageId: "m1",
      type: "spawn",
      to: "c1",
      toTitle: "Part one",
      text: "do the part",
    }),
    bus(2, "helm.bus.received", {
      messageId: "m2",
      type: "report",
      from: "c1",
      fromTitle: "Part one",
      text: "done",
      origin: { kind: "bus", from: "c1", messageId: "m2" },
      delivery: "wait",
    }),
    // Bookkeeping the transcript does not draw.
    bus(3, "helm.bus.delivered", { messageId: "m2", text: "" }),
    bus(4, "helm.bus.turn", { ended: 2, text: "" }),
    bus(5, "helm.bus.received", {
      messageId: "m3",
      type: "message",
      from: "p0",
      fromTitle: "Lead",
      text: "so hold the release",
      relay: {
        of: { sessionId: "p0", seq: 4 },
        text: "Wait for the audit.",
        chosen: { from: 1, to: 1 },
        saidBy: "alice",
        saidAt: "2026-01-01T00:00:00.000Z",
        saidTo: { sessionId: "p0", title: "Lead", cwd: "/x", repoRoot: "/x" },
        answering: null,
        via: [{ sessionId: "p0", title: "Lead" }],
      },
      origin: { kind: "relay", of: { sessionId: "p0", seq: 4 }, from: "p0" },
      delivery: "prompt",
    }),
    bus(6, "helm.bus.parked", { spent: 30, allowance: 30, text: "" }),
    {
      ...bus(7, "helm.prompt", {
        text: "helm restarted",
        issuedBy: "helm",
        origin: { kind: "system", reason: "resume" },
      }),
      role: "user",
    },
  ], false);
  const items = transcript.items(MAIN_SCOPE);
  assertEquals(items.map((item) => item.type), [
    "bus",
    "bus",
    "bus",
    "bus-parked",
    "helm",
  ]);
  // The user's words helm carried are kept apart from the agent's own.
  assert(items[2].type === "bus");
  assertEquals(items[2].text, "so hold the release");
  assertEquals(items[2].relay, {
    text: "Wait for the audit.",
    chosen: { from: 1, to: 1 },
    saidBy: "alice",
    saidAt: "2026-01-01T00:00:00.000Z",
    saidTo: "p0",
    saidToTitle: "Lead",
    via: ["Lead"],
  });
  // The card asks for a refill until one is given.
  assert(items[3].type === "bus-parked" && items[3].open);
  transcript.add(
    [bus(8, "helm.bus.refilled", { baseline: 30, text: "" })],
    false,
  );
  const after = transcript.items(MAIN_SCOPE)[3];
  assert(after.type === "bus-parked" && !after.open);
  assertEquals(items[0], {
    type: "bus",
    key: "1",
    seq: 1,
    direction: "out",
    message: "spawn",
    peer: "c1",
    peerTitle: "Part one",
    text: "do the part",
    messageId: "m1",
    delivery: null,
    withheld: false,
    relay: null,
  });
  assert(items[1].type === "bus");
  assertEquals(
    [items[1].direction, items[1].message, items[1].delivery],
    ["in", "report", "wait"],
  );
});

/** A ledger event in a root's log. */
function ledger(
  seq: number,
  kind: string,
  native: Record<string, unknown> = {},
) {
  return {
    sessionId: "s",
    seq,
    ts: "",
    source: "helm",
    kind,
    role: "system",
    text: null,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  } as EventRecord;
}

const notes = (transcript: Transcript) =>
  transcript.items(MAIN_SCOPE).flatMap((item) =>
    item.type === "note" ? [item.text] : []
  );

Deno.test("a refill notes that sub-agents may go on only when it lets a parked family go", () => {
  const quiet = new Transcript();
  quiet.add([ledger(1, "helm.bus.refilled", { baseline: 4 })], false);
  assertEquals(notes(quiet), []);

  const released = new Transcript();
  released.add([
    ledger(1, "helm.bus.parked", { spent: 3, allowance: 3 }),
    ledger(2, "helm.bus.refilled", { baseline: 3 }),
    ledger(3, "helm.bus.refilled", { baseline: 5 }),
  ], false);
  assertEquals(notes(released), [
    "Sub-agents may go on: you gave them more turns",
  ]);
  const card = released.items(MAIN_SCOPE)[0];
  assert(card.type === "bus-parked" && !card.open);
});

Deno.test("a chatter stop is a note naming both sessions", () => {
  const transcript = new Transcript();
  transcript.add([
    ledger(1, "helm.bus.chatter", {
      from: "a",
      fromTitle: "Lead",
      to: "b",
      toTitle: "Critic",
      messages: 6,
      last: "m6",
    }),
  ], false);
  assertEquals(notes(transcript), [
    "Lead and Critic were stopped: 6 messages between them with no work in between",
  ]);
});

Deno.test("a folded bus message shows its first sentence, plainly", () => {
  assertEquals(
    busGist("Done. Landed abc123 on main.\nMore detail here."),
    "Done.",
  );
  assertEquals(busGist("\n\n## Summary\n\nAll **tests** pass"), "Summary");
  assertEquals(busGist("- first item\n- second"), "first item");
  assertEquals(busGist("---\nReal start"), "Real start");
  assertEquals(
    busGist("Version 1.5 shipped today"),
    "Version 1.5 shipped today",
  );
  assertEquals(busGist(""), "");
  const long = busGist("word ".repeat(100), 40);
  assertEquals(long.length, 40);
  assert(long.endsWith("…"));
});

Deno.test("a reject shows what the user typed, or that they said nothing", () => {
  const transcript = new Transcript();
  const framed = "[helm: the user rejects your assumption a1: “x”.]";
  transcript.add([
    {
      ...prompt(framed),
      seq: 1,
      native: {
        text: framed,
        issuedBy: "local",
        typed: "Use y.",
        rejects: "a1",
      },
    },
    {
      ...prompt(framed),
      seq: 2,
      native: { text: framed, issuedBy: "local", typed: "", rejects: "a2" },
    },
  ]);
  const said = transcript.items(MAIN_SCOPE)
    .flatMap((item) => item.type === "user" ? [item.text] : []);
  assertEquals(said, ["Use y.", "(Rejected a2, saying nothing more.)"]);
});
