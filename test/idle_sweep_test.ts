// The idle sweep (docs/idle-sweep.md): which sessions it looks at, what its
// rules settle without a model, the one batch judgement, what it applies by
// itself, the one-nudge cap, Undo and Keep sticking, and the words of its
// item in Needs you.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  candidates,
  DEFAULT_IDLE_SWEEP_CONFIG,
  IDLE_SWEEP_KIND,
  IDLE_SWEEP_REASON,
  type IdleSweepStatus,
  judgePrompt,
  parseJudgement,
  ruleOf,
  settle,
  type SweepEvent,
  type SweepFacts,
  type SweepView,
} from "../src/host/idle-sweep.ts";
import {
  sweepHeadline,
  sweepRestLabel,
  sweepResult,
  sweepSections,
  sweepWaiting,
} from "../src/client/idle-sweep.ts";
import type { Runner } from "../src/host/pulls.ts";
import { claudeEvents } from "./fake-driver.ts";
import { cwd, rig } from "./bus-rig.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-06-01T00:00:00Z");

function view(id: string, over: Partial<SweepView> = {}): SweepView {
  return {
    id,
    parentId: null,
    title: id,
    provider: "claude",
    kind: "code",
    role: null,
    archived: false,
    status: "idle",
    lastActivity: NOW - 48 * HOUR,
    lastHuman: NOW - 48 * HOUR,
    waiting: false,
    held: false,
    timed: false,
    needsYou: null,
    unread: false,
    archiveAsked: null,
    lastSeq: 10,
    sweptSeq: null,
    ...over,
  };
}

function facts(id: string, over: Partial<SweepFacts> = {}): SweepFacts {
  return {
    ...view(id),
    idleMs: 48 * HOUR,
    goal: null,
    lastWords: "Done.",
    pulls: [],
    gate: null,
    notDone: null,
    liveBelow: [],
    nudged: false,
    canNudge: true,
    ...over,
  };
}

const ids = (list: SweepView[]) => list.map((one) => one.id).sort();

Deno.test("candidates: idle a day, untouched; the orchestrator never; its children head families of their own", () => {
  const found = candidates(
    [
      view("orch", { role: "orchestrator", lastActivity: NOW }),
      view("o-child", { parentId: "orch" }),
      view("fresh", { lastActivity: NOW - HOUR }),
      view("typed", { lastHuman: NOW - HOUR }),
      view("working", { status: "working" }),
      view("parked-wait", { waiting: true }),
      view("held", { held: true }),
      view("timed", { timed: true }),
      view("archived", { archived: true }),
      view("old"),
    ],
    NOW,
    24 * HOUR,
  );
  assertEquals(ids(found), ["o-child", "old"]);
});

Deno.test("candidates: the family is the unit; a child of a live root is not looked at", () => {
  const found = candidates(
    [
      view("root", { lastHuman: NOW - HOUR }),
      view("child", { parentId: "root" }),
      view("quiet-root"),
      view("quiet-child", { parentId: "quiet-root" }),
      view("busy-root"),
      view("busy-child", { parentId: "busy-root", status: "working" }),
    ],
    NOW,
    24 * HOUR,
  );
  assertEquals(ids(found), ["quiet-child", "quiet-root"]);
});

Deno.test("candidates: nothing new since the sweep's or the user's last word, not looked at again", () => {
  const found = candidates(
    [
      view("same", { lastSeq: 7, sweptSeq: 7 }),
      view("moved", { lastSeq: 9, sweptSeq: 7 }),
    ],
    NOW,
    24 * HOUR,
  );
  assertEquals(ids(found), ["moved"]);
});

Deno.test("rules: asked to be archived, an answered question, merged and clean archive; anything not clean goes on", () => {
  assertEquals(
    ruleOf(facts("a", { archiveAsked: "merged" }))?.verdict,
    "archive",
  );
  assertEquals(
    ruleOf(facts("q", { kind: "question" }))?.verdict,
    "archive",
  );
  assertEquals(ruleOf(facts("q", { kind: "question", unread: true })), null);
  assertEquals(
    ruleOf(facts("m", { pulls: [{ number: 4, state: "merged" }] }))?.line,
    "#4 merged, and nothing is left in its worktree",
  );
  assertEquals(
    ruleOf(
      facts("o", {
        pulls: [{ number: 4, state: "merged" }, { number: 5, state: "open" }],
      }),
    ),
    null,
  );
  assertEquals(
    ruleOf(facts("d", { archiveAsked: "x", notDone: "has 2 files" })),
    null,
  );
  assertEquals(
    ruleOf(facts("g", { archiveAsked: "x", gate: "#3 open" })),
    null,
  );
  // No pull request at all is the judge's to call.
  assertEquals(ruleOf(facts("n")), null);
});

Deno.test("settle: the gate, a dirty worktree, notes and a decision turn an archive into an ask", () => {
  const judged = {
    verdict: "archive" as const,
    line: "Done.",
    by: "judge" as const,
  };
  for (
    const over of [
      { gate: "helm could not read its pull requests (gh down)" },
      { notDone: "has 1 uncommitted file(s)" },
      { kind: "notes" as const },
    ]
  ) {
    assertEquals(settle(judged, facts("x", over)).verdict, "ask");
  }
  // One already in Needs you is not listed twice: left, with the reason.
  const waiting = settle(judged, facts("x", { needsYou: "decision" }));
  assertEquals(waiting.verdict, "leave");
  assertStringIncludes(waiting.line, "Already in Needs you");
  assertEquals(settle(judged, facts("x")).verdict, "archive");
  assertStringIncludes(
    settle(judged, facts("x", { gate: "#3 is open" })).line,
    "not archived: #3 is open",
  );
});

Deno.test("settle: a nudge goes once, to a top-level session on an account that can take it", () => {
  const nudge = {
    verdict: "nudge" as const,
    line: "Open the PR.",
    by: "judge" as const,
  };
  assertEquals(settle(nudge, facts("x")).verdict, "nudge");
  assertEquals(settle(nudge, facts("x", { nudged: true })).verdict, "ask");
  assertEquals(settle(nudge, facts("x", { parentId: "p" })).verdict, "ask");
  assertEquals(settle(nudge, facts("x", { canNudge: false })).verdict, "ask");
});

Deno.test("the judge: one prompt for the batch, its words fenced; unreadable verdicts are dropped", () => {
  const prompt = judgePrompt([facts("a", { title: "Fix lint" }), facts("b")]);
  assertStringIncludes(prompt, "<sessions>");
  assertStringIncludes(prompt, "## s1 · Fix lint");
  assertStringIncludes(prompt, "## s2 · b");
  const read = parseJudgement(
    JSON.stringify({
      verdicts: [
        { id: "s1", verdict: "nudge", line: "Open the PR." },
        { id: "s2", verdict: "delete", line: "x" },
        { id: "s9", verdict: "archive", line: "x" },
      ],
    }),
    2,
  );
  assertEquals([...read.keys()], [0]);
  assertEquals(read.get(0)?.verdict, "nudge");
  assertEquals(parseJudgement("no json here", 2).size, 0);
});

Deno.test("the item's words: only asks wait on the user", () => {
  const status: IdleSweepStatus = {
    enabled: true,
    running: false,
    lastRun: NOW,
    deferred: 2,
    rows: [
      row("a", "archived"),
      row("b", "nudged"),
      row("c", "ask"),
    ],
  };
  assertEquals(sweepHeadline(status), "1 needs you · tidied 2");
  assertEquals(sweepWaiting(status), true);
  assertStringIncludes(sweepResult(status), "2 more wait for the next sweep");
  const done = { ...status, rows: status.rows.slice(0, 2) };
  assertEquals(sweepWaiting(done), false);
  assertEquals(
    sweepHeadline({ ...status, rows: [row("c", "ask")] }),
    "1 idle session needs you",
  );
  assertEquals(sweepHeadline({ ...status, rows: [] }), null);
  assertEquals(sweepHeadline(done), "Tidied 2 idle sessions");
});

Deno.test("the item puts its asks first and folds the rest", () => {
  const status: IdleSweepStatus = {
    enabled: true,
    running: false,
    lastRun: NOW,
    deferred: 0,
    rows: [
      row("a", "archived"),
      row("b", "archived"),
      row("c", "ask"),
      { ...row("d", "ask"), state: "kept" as const },
      row("e", "ask"),
    ],
  };
  const { asks, rest } = sweepSections(status);
  assertEquals(asks.map((r) => r.sessionId), ["c", "e"]);
  assertEquals(rest.map((r) => r.sessionId), ["a", "b", "d"]);
  assertEquals(sweepRestLabel(rest), "Tidied 3");
  assertEquals(sweepRestLabel(rest.slice(0, 2)), "Archived 2");
  assertEquals(sweepHeadline(status), "2 need you · tidied 2");
});

function row(id: string, action: "archived" | "nudged" | "ask") {
  return {
    sessionId: id,
    title: id,
    action,
    line: "x",
    state: "open" as const,
    at: NOW,
  };
}

// Against the host, with the fake driver.

/** gh and git find nothing: no repository, no pull requests. */
const nothing: Runner = () =>
  Promise.resolve({ ok: false, stdout: "", stderr: "not a git repository" });

type Rig = Awaited<ReturnType<typeof rig>>;

async function settled() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
}

const sweepEvents = (r: Rig, id: string) =>
  r.host.eventsAfter(id, 0).filter((e) => e.kind === IDLE_SWEEP_KIND).map(
    (e) => e.native as unknown as SweepEvent,
  );

const archived = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!.archived;

/** Runs a sweep from the menu, answering its judge with `verdicts`. */
async function sweep(
  r: Rig,
  verdicts?: (
    titles: string[],
  ) => { id: string; verdict: string; line: string }[],
) {
  const before = new Set(r.host.listSessions().map((s) => s.id));
  const done = r.execute({ kind: "idle-sweep", action: "run" });
  await settled();
  const judge = r.host.listSessions().find((s) =>
    !before.has(s.id) && s.role === "claims"
  );
  if (judge) {
    assert(verdicts, "the judge was asked, unexpectedly");
    const prompt = String(
      (r.host.eventsAfter(judge.id, 0).find((e) => e.kind === "helm.prompt")!
        .native as { text?: string }).text ?? "",
    );
    const titles = [...prompt.matchAll(/## s\d+ · ([^(]+) \(/g)].map((m) =>
      m[1].trim()
    );
    r.driver.emit(
      judge.id,
      claudeEvents.result(JSON.stringify({ verdicts: verdicts(titles) })),
    );
  } else assert(!verdicts, "the judge was not asked");
  const receipt = await done;
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  return r.host.describe().idleSweep;
}

async function idleRig() {
  return await rig({
    idleSweep: DEFAULT_IDLE_SWEEP_CONFIG,
    run: nothing,
  });
}

Deno.test("a sweep archives by rule what asked to be archived, with no model call, and Undo sticks", async () => {
  const r = await idleRig();
  const id = await r.start("fix the thing");
  r.finish(id, "Fixed.");
  await settled();
  const asked = await r.driver.tool(id, "request_archive", {
    reason: "the fix is merged",
  });
  assertEquals(asked.isError, false, asked.text);
  await settled();
  // Not a day yet: nothing is looked at.
  let status = await sweep(r);
  assertEquals(status.rows, []);
  r.clock.now += 25 * HOUR;
  status = await sweep(r);
  assertEquals(archived(r, id), true);
  assertEquals(status.rows.map((one) => [one.sessionId, one.action]), [[
    id,
    "archived",
  ]]);
  assertEquals(sweepEvents(r, id).map((e) => [e.action, e.by]), [[
    "archived",
    "rule",
  ]]);
  // Undo brings it back, and the next sweep leaves it.
  const undo = await r.execute({
    kind: "idle-sweep",
    action: "undo",
    target: id,
  });
  assertEquals(undo.status, "succeeded", JSON.stringify(undo));
  assertEquals(archived(r, id), false);
  r.clock.now += 25 * HOUR;
  await sweep(r);
  assertEquals(archived(r, id), false);
  assertEquals(sweepEvents(r, id).map((e) => e.action), ["archived", "undone"]);
  await r.host.stop();
});

Deno.test("the rest go to one judgement: archive, nudge once, ask, leave; Keep sticks", async () => {
  const r = await idleRig();
  const done = await r.start("done work");
  r.finish(done, "All finished, nothing left.");
  const stalled = await r.start("stalled work");
  r.finish(stalled, "Next I will open the pull request.");
  const unsure = await r.start("unsure work");
  r.finish(unsure, "Here are three options.");
  const waits = await r.start("waits on a release");
  r.finish(waits, "Waiting for the vendor's release.");
  await settled();
  r.clock.now += 25 * HOUR;
  const verdictOf: Record<string, [string, string]> = {
    "done work": ["archive", "Finished."],
    "stalled work": ["nudge", "Open the pull request."],
    "unsure work": ["ask", "Pick one of its three options."],
    "waits on a release": ["leave", "Waits on a vendor release."],
  };
  const answer = (titles: string[]) =>
    titles.map((title, index) => ({
      id: `s${index + 1}`,
      verdict: verdictOf[title][0],
      line: verdictOf[title][1],
    }));
  let status = await sweep(r, answer);
  await settled();
  assertEquals(archived(r, done), true);
  const nudges = r.host.eventsAfter(stalled, 0).filter((e) =>
    e.kind === "helm.prompt" &&
    (e.native as { origin?: { reason?: string } }).origin?.reason ===
      IDLE_SWEEP_REASON
  );
  assertEquals(nudges.length, 1);
  assertStringIncludes(nudges[0].text ?? "", "Open the pull request.");
  assertEquals(
    new Map(status.rows.map((one) => [one.sessionId, one.action])),
    new Map([[done, "archived"], [stalled, "nudged"], [unsure, "ask"]]),
  );
  assertEquals(sweepEvents(r, waits).map((e) => e.action), ["left"]);
  // The nudged one stops again; a second nudge becomes an ask.
  r.finish(stalled, "Still need to open it.");
  await settled();
  r.clock.now += 25 * HOUR;
  status = await sweep(r, (titles) => {
    // Only the session that moved is judged again.
    assertEquals(titles, ["stalled work"]);
    return [{ id: "s1", verdict: "nudge", line: "Open it." }];
  });
  const again = status.rows.find((one) => one.sessionId === stalled)!;
  assertEquals(again.action, "ask");
  assertStringIncludes(again.line, "nudged once already");
  // The earlier ask stays on the one item until answered.
  assert(status.rows.some((one) => one.sessionId === unsure));
  // Keep: left, and not asked again until it moves.
  const keep = await r.execute({
    kind: "idle-sweep",
    action: "keep",
    target: unsure,
  });
  assertEquals(keep.status, "succeeded", JSON.stringify(keep));
  r.clock.now += 25 * HOUR;
  await sweep(r);
  assertEquals(archived(r, unsure), false);
  // Clear puts the item away.
  await r.execute({ kind: "idle-sweep", action: "clear" });
  assertEquals(r.host.describe().idleSweep.rows, []);
  await r.host.stop();
});

Deno.test("never archives what is not clean, or a parent whose child stays live", async () => {
  const dirty = new Set<string>();
  const r = await rig({
    idleSweep: DEFAULT_IDLE_SWEEP_CONFIG,
    run: nothing,
    worktreeChanges: (dir) =>
      dirty.has(dir) ? { root: dir, files: ["a.ts"] } : null,
  });
  const parent = await r.start("lead");
  const child = await r.spawn(parent);
  r.finish(child, "Part done.");
  r.finish(parent, "All done.");
  await settled();
  // The child's report starts a turn of the parent's: it ends too.
  for (const id of [parent, child]) {
    if (r.host.listSessions().find((s) => s.id === id)!.status === "working") {
      r.finish(id, "All done.");
    }
  }
  await settled();
  r.clock.now += 25 * HOUR;
  const status = await sweep(r, (titles) =>
    titles.map((title, index) => ({
      id: `s${index + 1}`,
      // The judge would archive the parent and leave the child.
      verdict: title === "lead" ? "archive" : "leave",
      line: title === "lead" ? "Finished." : "Its parent's.",
    })));
  assertEquals(archived(r, parent), false);
  const row = status.rows.find((one) => one.sessionId === parent)!;
  assertEquals(row.action, "ask");
  assertStringIncludes(row.line, "sub-session");
  // Archive anyway is the user's.
  const anyway = await r.execute({
    kind: "idle-sweep",
    action: "archive",
    target: parent,
  });
  assertEquals(anyway.status, "succeeded", JSON.stringify(anyway));
  assertEquals(archived(r, parent), true);
  await r.host.stop();
});

Deno.test("the orchestrator is never looked at, and a page cannot run the sweep as helm", async () => {
  const r = await rig({
    idleSweep: DEFAULT_IDLE_SWEEP_CONFIG,
    run: nothing,
    helmDir: cwd,
  });
  const feedback = await r.execute({ kind: "feedback", text: "hi" });
  assertEquals(feedback.status, "succeeded", JSON.stringify(feedback));
  const orchestrator = feedback.sessionId!;
  r.finish(orchestrator, "Noted.");
  await settled();
  r.clock.now += 25 * HOUR;
  const status = await sweep(r);
  assertEquals(status.rows, []);
  assertEquals(archived(r, orchestrator), false);
  const byHelm = await r.host.execute({
    id: "c-helm",
    issuedBy: "helm",
    kind: "idle-sweep",
    action: "run",
  } as never);
  assertEquals(byHelm.status, "failed");
  await r.host.stop();
});

Deno.test("uncommitted work keeps even a session that asked from being archived", async () => {
  const r = await rig({
    idleSweep: DEFAULT_IDLE_SWEEP_CONFIG,
    run: nothing,
    worktreeChanges: (dir) => ({ root: dir, files: ["a.ts"] }),
  });
  const id = await r.start("half done");
  r.finish(id, "Done, I think.");
  await settled();
  await r.driver.tool(id, "request_archive", { reason: "done" });
  await settled();
  r.clock.now += 25 * HOUR;
  // No rule archives it: the judge is asked, and its archive is refused.
  const status = await sweep(r, () => [
    { id: "s1", verdict: "archive", line: "Finished." },
  ]);
  assertEquals(archived(r, id), false);
  const row = status.rows.find((one) => one.sessionId === id)!;
  assertEquals(row.action, "ask");
  assertStringIncludes(row.line, "uncommitted");
  await r.host.stop();
});
