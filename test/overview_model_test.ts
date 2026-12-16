import { assertEquals } from "@std/assert";
import {
  landingSummary,
  lastSaid,
  marked,
  newestReply,
  redline,
  rejectAfterSend,
  rejectDraft,
  statusLine,
  turnsAgo,
  ViewChoice,
} from "../src/client/overview-model.ts";
import { Transcript } from "../src/client/model.ts";
import type { EventRecord, SessionOverview } from "../src/host/types.ts";
import { claudeEvents } from "./fake-driver.ts";

class MemoryStorage {
  #items = new Map<string, string>();
  getItem(key: string) {
    return this.#items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.#items.set(key, value);
  }
}

Deno.test("each session opens on its overview until the chat is chosen for it", () => {
  const storage = new MemoryStorage() as unknown as Storage;
  const views = new ViewChoice(storage);
  assertEquals(views.of("a"), "overview");
  views.set("a", "chat");
  assertEquals(new ViewChoice(storage).of("a"), "chat");
  assertEquals(new ViewChoice(storage).of("b"), "overview");
  views.set("a", "overview");
  assertEquals(new ViewChoice(storage).of("a"), "overview");
});

const overview = (
  status: Partial<SessionOverview["status"]>,
): SessionOverview => ({
  sessionId: "s",
  status: {
    status: "idle",
    activity: null,
    working: [],
    counts: { working: 0, waiting: 0, listening: 0, idle: 0, error: 0 },
    ...status,
  },
  marks: [],
  latest: null,
  members: [],
  needs: [],
  assumptions: [],
});

Deno.test("the status line says what runs, and which session below runs it", () => {
  assertEquals(
    statusLine(overview({ status: "working", activity: "editing bus.ts" })),
    ["Working", "editing bus.ts"],
  );
  assertEquals(
    statusLine(overview({
      working: [
        { sessionId: "c", title: "tests", activity: "running deno task test" },
        { sessionId: "d", title: "docs", activity: null },
      ],
      counts: { working: 2, waiting: 0, listening: 0, idle: 3, error: 1 },
    })),
    [
      "Idle",
      "tests: running deno task test (and 1 more)",
      "below: 2 working, 3 done, 1 failed",
    ],
  );
  assertEquals(turnsAgo(0), "this turn");
  assertEquals(turnsAgo(1), "1 turn ago");
  assertEquals(turnsAgo(4), "4 turns ago");
});

Deno.test("a redline keeps shared paragraphs and marks the rest", () => {
  assertEquals(redline("A\n\nB\n\nC", "A\n\nB2\n\nC\n\nD"), [
    { kind: "same", text: "A" },
    { kind: "added", text: "B2" },
    { kind: "removed", text: "B" },
    { kind: "same", text: "C" },
    { kind: "added", text: "D" },
  ]);
});

Deno.test("the newest reply is the one streaming, else the newest whole one", () => {
  const transcript = new Transcript();
  let seq = 0;
  const add = (kind: string, native: unknown) =>
    transcript.add([{
      sessionId: "s",
      seq: ++seq,
      ts: "",
      source: "provider",
      kind,
      role: "assistant",
      text: null,
      toolName: null,
      toolUseId: null,
      parentToolUseId: null,
      native,
    } as EventRecord]);
  add("assistant", claudeEvents.assistant("First."));
  assertEquals(newestReply(transcript), {
    text: "First.",
    seq: 1,
    streaming: false,
  });
  add("delta", claudeEvents.delta("Second, so"));
  assertEquals(newestReply(transcript)?.streaming, true);
  assertEquals(newestReply(transcript)?.text, "Second, so");
});

Deno.test("a family's landing reads in one line", () => {
  const member = (state: string, pulls: string[] = []) => ({
    sessionId: "x",
    branch: "b",
    state,
    ahead: 0,
    pulls: pulls.map((state, number) => ({ state, number })),
  });
  assertEquals(
    landingSummary({
      sessionId: "s",
      checkedAt: "",
      members: [
        member("shared"),
        member("landed"),
        member("landed"),
        member("uncommitted", ["open"]),
      ],
    } as never),
    "2 landed, 1 uncommitted changes, 1 pull request open",
  );
});

Deno.test("the overview finds what the user said last, not helm's own words", () => {
  const transcript = new Transcript();
  let seq = 0;
  const add = (kind: string, native: unknown) =>
    transcript.add([{
      sessionId: "s",
      seq: ++seq,
      ts: "",
      source: "helm",
      kind,
      role: "user",
      text: null,
      toolName: null,
      toolUseId: null,
      parentToolUseId: null,
      native,
    } as EventRecord]);
  assertEquals(lastSaid(transcript), null);
  add("helm.prompt", { text: "Build it", origin: { kind: "human" } });
  add("helm.prompt", { text: "You were cut off", origin: { kind: "system" } });
  assertEquals(lastSaid(transcript), { text: "Build it", seq: 1 });
});

Deno.test("a reply a mark already shows is known as marked", () => {
  const overview = {
    marks: [{ label: "plan", source: { from: 10, to: 12, turnEnd: 13 } }],
  } as unknown as SessionOverview;
  assertEquals(marked(overview, 12), true);
  assertEquals(marked(overview, 13), true);
  assertEquals(marked(overview, 9), false);
  assertEquals(marked(overview, 14), false);
});

Deno.test("a reject is recorded only once the message saying why has gone", () => {
  const pending = { sessionId: "s", assumption: "a2" };
  // A failed send records nothing; the reject waits for the next try.
  assertEquals(rejectAfterSend(pending, "s", "No: Postgres.", false), null);
  // Nor does a message to another session, or one with nothing pending.
  assertEquals(rejectAfterSend(pending, "t", "No.", true), null);
  assertEquals(rejectAfterSend(null, "s", "No.", true), null);
  assertEquals(rejectAfterSend(pending, "s", "No: Postgres.", true), {
    kind: "settle-assumption",
    sessionId: "s",
    assumption: "a2",
    verdict: "reject",
    note: "No: Postgres.",
  });
});

Deno.test("the composer starts a reject from the agent's words, quoted", () => {
  assertEquals(rejectDraft("Use SQLite."), "> Use SQLite.\n\nNo: ");
  // What was typed already is kept.
  assertEquals(rejectDraft("Use SQLite.", "hm"), "> Use SQLite.\n\nNo: hm");
});
