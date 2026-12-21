import { assert, assertEquals } from "@std/assert";
import { HELD_WHY } from "../src/host/types.ts";
import { attachedHref } from "../src/client/sent-files.ts";
import {
  backgroundWait,
  foldedMembers,
  heldStart,
  landingPulls,
  landingSummary,
  lastSaid,
  liftedMark,
  marked,
  newestReply,
  openPulls,
  overviewLayout,
  redline,
  statusLine,
  turnsAgo,
  ViewChoice,
  waitingOnTitle,
} from "../src/client/overview-model.ts";
import { pendingMarkOf, Transcript } from "../src/shared/model.ts";
import type {
  EventRecord,
  OverviewMark,
  OverviewMember,
  PullSummary,
  SessionOverview,
} from "../src/host/types.ts";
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
  goal: null,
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
    "2 landed, 1 with uncommitted changes, 1 pull request open",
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
  // A message with a file: the overview is given the file, to show it.
  add("helm.prompt", {
    text: "Look at this (saved to /x/1-shot.png)",
    typed: "Look at this",
    attachments: [{ name: "shot.png", ref: "s/1-shot.png" }],
    origin: { kind: "human" },
  });
  assertEquals(lastSaid(transcript), {
    text: "Look at this",
    seq: 3,
    files: [{ name: "shot.png", ref: "s/1-shot.png" }],
  });
  // A file sent alone, with nothing typed, is still what the user said.
  add("helm.prompt", {
    text: "(saved to /x/2-notes.txt)",
    typed: "",
    attachments: [{ name: "notes.txt", ref: "s/2-notes.txt" }],
    origin: { kind: "human" },
  });
  assertEquals(lastSaid(transcript), {
    text: "",
    seq: 4,
    files: [{ name: "notes.txt", ref: "s/2-notes.txt" }],
  });
});

Deno.test("an attached image is asked for by its ref; another file is not", () => {
  assertEquals(
    attachedHref({ name: "a b.png", ref: "s/1-a b.png" }),
    "/attachments/s/1-a%20b.png",
  );
  assertEquals(attachedHref({ name: "n.txt", ref: "s/2-n.txt" }), undefined);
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

Deno.test("archived members fold, unless a live one hangs below them", () => {
  const member = (
    sessionId: string,
    depth: number,
    archived: boolean,
  ): OverviewMember => ({
    sessionId,
    parentId: "root",
    title: sessionId,
    depth,
    status: "idle",
    statusDetail: null,
    archived,
    activity: null,
    report: null,
  });
  const folded = foldedMembers([
    member("a", 1, true),
    member("a1", 2, true),
    member("b", 1, true),
    member("b1", 2, false),
    member("c", 1, false),
    member("d", 1, true),
  ]);
  assertEquals([...folded].sort(), ["a", "a1", "d"]);
});

Deno.test("a session held unstarted shows who proposed it, where, and its brief, until answered", () => {
  const event = (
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
    text: String(native.text ?? ""),
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  });
  const transcript = new Transcript();
  assertEquals(heldStart(transcript), null);
  transcript.add([
    event(1, "helm.bus.received", {
      messageId: "m1",
      type: "spawn",
      from: "p0",
      fromTitle: "Lead",
      text: "Fix the date parser.",
      delivery: "prompt",
    }),
    event(2, "helm.bus.vet", {
      messageId: "m1",
      from: "p0",
      fromTitle: "Lead",
      senderMode: "default",
      receiverMode: "default",
      proposed: "~/Code/app",
    }),
  ], false);
  assertEquals(heldStart(transcript), {
    messageId: "m1",
    from: "p0",
    fromTitle: "Lead",
    proposed: "~/Code/app",
    brief: "Fix the date parser.",
  });
  // Answered, nothing is held any more.
  transcript.add([
    event(3, "helm.bus.vetted", { messageId: "m1", allow: true }),
  ], false);
  assertEquals(heldStart(transcript), null);
});

Deno.test("a peer's message held for the user's yes is no held start", () => {
  const transcript = new Transcript();
  transcript.add([{
    sessionId: "s",
    seq: 1,
    ts: "",
    source: "helm",
    kind: "helm.bus.vet",
    role: "system",
    text: "",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native: { messageId: "m1", from: "p0", fromTitle: "Peer" },
  }], false);
  assertEquals(heldStart(transcript), null);
});

Deno.test("a listening session's status line says what it waits on", () => {
  const listening = overview({ status: "listening" });
  assertEquals(
    statusLine(
      listening,
      "Waiting on a background task: cd ~/Code/app && gh pr checks 123 --watch",
    ),
    ["Waiting on CI", "PR #123"],
  );
  assertEquals(
    statusLine(listening, "Waiting on a background task: gh run watch 99"),
    ["Waiting on CI"],
  );
  assertEquals(
    statusLine(listening, "Waiting on a background task: cd /tmp && npm test"),
    ["Waiting on a background task", "npm test"],
  );
  assertEquals(
    backgroundWait(
      "Waiting on 2 background tasks: gh pr checks 7 --watch; sleep 60",
    ),
    ["Waiting on CI", "PR #7", "and 1 more background task"],
  );
  assertEquals(
    backgroundWait("Waiting on 3 background tasks: a; b; c"),
    ["Waiting on 3 background tasks"],
  );
  // Without a detail it says what it always did.
  assertEquals(statusLine(listening), ["Listening"]);
  assertEquals(statusLine(listening, "something else"), ["Listening"]);
  // Only a listening session's detail is read so.
  assertEquals(
    statusLine(overview({}), "Waiting on a background task: gh pr checks 1"),
    ["Idle"],
  );
});

Deno.test("the status's tooltip names the wait in short, then whole", () => {
  const detail = "Waiting on a background task: gh pr checks 5 --watch";
  assertEquals(
    waitingOnTitle(detail),
    `Waiting on CI · PR #5\n${detail}`,
  );
  assertEquals(
    waitingOnTitle(null, {
      summary: "PR #5 merged",
      conditions: [{ text: "acme/app#5 merges" }],
    }),
    "Parked until: PR #5 merged\n· acme/app#5 merges",
  );
  assertEquals(waitingOnTitle(null), null);
});

const pull = (
  number: number,
  state: PullSummary["state"],
  updatedAt: string,
): PullSummary => ({
  number,
  title: `change ${number}`,
  url: `https://github.com/acme/app/pull/${number}`,
  repo: "acme/app",
  branch: null,
  state,
  review: null,
  conflicting: false,
  checks: "pending",
  passed: 0,
  failed: 0,
  pending: 1,
  updatedAt,
});

Deno.test("Work lists the session's own open pull requests, newest first", () => {
  const landing = {
    sessionId: "s",
    checkedAt: "2026-01-01T00:00:00Z",
    members: [{
      sessionId: "s",
      branch: null,
      state: "shared" as const,
      ahead: 0,
      pulls: [
        pull(1, "open", "2026-01-01T00:00:00Z"),
        pull(2, "merged", "2026-01-03T00:00:00Z"),
        pull(3, "draft", "2026-01-02T00:00:00Z"),
      ],
    }, {
      sessionId: "child",
      branch: null,
      state: "nothing" as const,
      ahead: 0,
      pulls: [pull(4, "open", "2026-01-04T00:00:00Z")],
    }],
  };
  assertEquals(openPulls(landing, "s").map((each) => each.number), [3, 1]);
  assertEquals(openPulls(null, "s"), []);
});

Deno.test("with no mark open, the newest closed one stays in view", () => {
  const mark = (seq: number) => ({ seq } as OverviewMark);
  assertEquals(liftedMark([], [mark(3), mark(7)], [])?.seq, 7);
  // One still open is what shows.
  assertEquals(liftedMark([mark(9)], [mark(7)], []), null);
  // The user dismissed a newer one: they put it away.
  assertEquals(liftedMark([], [mark(7)], [mark(8)]), null);
  assertEquals(liftedMark([], [mark(7)], [mark(2)])?.seq, 7);
  assertEquals(liftedMark([], [], []), null);
});

Deno.test("a marked message streams into its card, and settles there without moving", () => {
  const transcript = new Transcript();
  let seq = 10;
  const add = (kind: string, native: unknown) =>
    transcript.add([{
      sessionId: "s",
      seq: ++seq,
      ts: "",
      source: kind.startsWith("helm.") ? "helm" : "provider",
      kind,
      role: "assistant",
      text: null,
      toolName: null,
      toolUseId: null,
      parentToolUseId: null,
      native,
    } as EventRecord]);
  const pitch1 = {
    seq: 1,
    label: "pitch",
    version: 1,
    text: "Old pitch.",
    source: { from: 0, to: 0 },
  } as OverviewMark;
  let shown: SessionOverview = { ...overview({}), marks: [pitch1] };
  const layout = () =>
    overviewLayout(
      shown,
      newestReply(transcript),
      null,
      "working",
      transcript.pendingMark(),
    );
  add("assistant", claudeEvents.assistant("Let me mark it."));
  assertEquals(layout().writing, null);
  assertEquals(layout().reply?.text, "Let me mark it.");
  add("helm.mark.requested", { label: "pitch" });
  // Called, nothing said since: an empty card, the words before it below.
  assertEquals(layout().writing?.text, "");
  assertEquals(layout().writing?.version, 2);
  assertEquals(layout().reply?.text, "Let me mark it.");
  add("delta", claudeEvents.delta("## The pitch\nWe should"));
  // Streaming: in the card, and not again as the latest reply.
  assertEquals(layout().writing?.text, "## The pitch\nWe should");
  assertEquals(layout().writing?.streaming, true);
  assertEquals(layout().reply, null);
  assertEquals(layout().sections.includes("marks"), true);
  add("assistant", claudeEvents.assistant("## The pitch\nWe should."));
  add("result", { type: "result", subtype: "success" });
  // The turn ended before helm marked it: still the card, now whole.
  assertEquals(layout().writing?.text, "## The pitch\nWe should.");
  assertEquals(layout().writing?.streaming, false);
  assertEquals(layout().reply, null);
  add("helm.mark", { label: "pitch", op: "mark", request: 12 });
  // Marked, but the overview has not caught up: the card stays.
  assertEquals(layout().writing?.text, "## The pitch\nWe should.");
  shown = {
    ...shown,
    marks: [{
      ...pitch1,
      seq: 16,
      version: 2,
      text: "## The pitch\nWe should.",
      source: { from: 14, to: 14, turnEnd: 15 },
    }],
  };
  assertEquals(layout().writing, null);
  assertEquals(layout().reply, null);
});

Deno.test("a mark the turn could not settle, or one replaced since, is not being written", () => {
  const event = (seq: number, kind: string, native: unknown) =>
    ({ seq, kind, native }) as EventRecord;
  assertEquals(
    pendingMarkOf([
      event(1, "helm.mark.requested", { label: "plan" }),
      event(2, "helm.mark.refused", { request: 1, label: "plan" }),
    ]),
    null,
  );
  // Marked, then unmarked by the user before the page caught up.
  assertEquals(
    pendingMarkOf([
      event(1, "helm.mark.requested", { label: "plan" }),
      event(2, "helm.mark", { label: "plan", request: 1 }),
      event(3, "helm.mark", { label: "plan", op: "unmark" }),
    ]),
    null,
  );
  // Marked, and the user has typed since: long settled.
  assertEquals(
    pendingMarkOf([
      event(1, "helm.mark.requested", { label: "plan" }),
      event(2, "helm.mark", { label: "plan", request: 1 }),
      event(3, "helm.prompt", { text: "ok" }),
    ]),
    null,
  );
  assertEquals(
    pendingMarkOf([
      event(1, "helm.mark.requested", { label: "report" }),
      event(2, "assistant", {}),
    ]),
    { request: 1, label: "report", settled: null },
  );
});

Deno.test("the status line says when a watched pull request's checks fail or pass", () => {
  const listening = overview({ status: "listening" });
  const detail =
    "Waiting on a background task: cd ~/Code/app && gh pr checks 123 --watch";
  const with_ = (
    checks: PullSummary["checks"],
    state: PullSummary["state"] = "open",
  ) => [{ ...pull(123, state, ""), checks }];
  assertEquals(statusLine(listening, detail, with_("failing")), [
    "Listening",
    "PR #123 checks failing",
  ]);
  assertEquals(statusLine(listening, detail, with_("passing")), [
    "Listening",
    "PR #123 checks passing",
  ]);
  assertEquals(statusLine(listening, detail, with_("none", "merged")), [
    "Listening",
    "PR #123 merged",
  ]);
  // Pending checks, or a pull request the landing lacks: as before.
  assertEquals(statusLine(listening, detail, with_("pending")), [
    "Waiting on CI",
    "PR #123",
  ]);
  assertEquals(
    statusLine(listening, detail, [{
      ...pull(7, "open", ""),
      checks: "failing",
    }]),
    ["Waiting on CI", "PR #123"],
  );
  assertEquals(statusLine(listening, detail), ["Waiting on CI", "PR #123"]);
  // More background tasks are still counted.
  assertEquals(
    statusLine(
      listening,
      "Waiting on 2 background tasks: gh pr checks 123 --watch; sleep 60",
      with_("failing"),
    ),
    ["Listening", "PR #123 checks failing", "and 1 more background task"],
  );
});

Deno.test("a prwatch-style watch, or a PR's URL, names the pull request by repository", () => {
  const listening = overview({ status: "listening" });
  const prwatch =
    "Waiting on a background task: ~/Code/usable-git/prwatch acme/app#12 --expect HEAD --once --for 7000";
  assertEquals(statusLine(listening, prwatch), [
    "Waiting on CI",
    "acme/app#12",
  ]);
  assertEquals(
    backgroundWait(
      "Waiting on a background task: gh pr checks https://github.com/acme/app/pull/12 --watch",
    ),
    ["Waiting on CI", "acme/app#12"],
  );
  assertEquals(
    backgroundWait("Waiting on a background task: prwatch #12 --once"),
    ["Waiting on CI", "PR #12"],
  );
  // A watch by branch name is CI, of no pull request the page can name.
  assertEquals(
    backgroundWait(
      "Waiting on a background task: gh pr checks feature --watch",
    ),
    ["Waiting on CI"],
  );
  // The landing's word on that repository's pull request, and no other's.
  const failing = { ...pull(12, "open", ""), checks: "failing" as const };
  assertEquals(statusLine(listening, prwatch, [failing]), [
    "Listening",
    "acme/app#12 checks failing",
  ]);
  assertEquals(
    statusLine(listening, prwatch, [{ ...failing, repo: "acme/other" }]),
    ["Waiting on CI", "acme/app#12"],
  );
});

Deno.test("the status line's pull requests are the whole landing's, the session's own first", () => {
  const landing = {
    sessionId: "s",
    checkedAt: "2026-01-01T00:00:00Z",
    members: [{
      sessionId: "child",
      branch: null,
      state: "nothing" as const,
      ahead: 0,
      pulls: [pull(4, "open", "")],
    }, {
      sessionId: "s",
      branch: null,
      state: "shared" as const,
      ahead: 0,
      pulls: [pull(1, "open", "")],
    }],
  };
  assertEquals(landingPulls(landing, "s").map((each) => each.number), [1, 4]);
  assertEquals(landingPulls(null, "s"), []);
  // So a watch on a child's pull request reads its checks too.
  const listening = overview({ status: "listening" });
  assertEquals(
    statusLine(
      listening,
      "Waiting on a background task: gh pr checks 4 --watch",
      landingPulls(landing, "s").map((each) =>
        each.number === 4 ? { ...each, checks: "passing" as const } : each
      ),
    ),
    ["Listening", "PR #4 checks passing"],
  );
});

Deno.test("a held session's status line says it is held, and why", () => {
  assertEquals(
    statusLine(overview({ status: "idle" }), null, [], "draining"),
    [HELD_WHY.draining.text],
  );
  assert(HELD_WHY.draining.text.startsWith("Held: helm restarts"));
});
