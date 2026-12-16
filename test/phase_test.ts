import { assertEquals } from "@std/assert";
import { phaseChip, type RowFacts } from "../src/client/phase.ts";
import { OverviewFold, PHASE_CI_MS, phaseFacts } from "../src/host/overview.ts";
import type {
  EventRecord,
  HostNotification,
  MemberLanding,
  SessionPhase,
  SessionRecord,
} from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";

const idle: RowFacts = { status: "idle", needsShown: false };
const working: RowFacts = { status: "working", needsShown: false };
const asks: RowFacts = { status: "idle", needsShown: true };

const everything: SessionPhase = {
  pitch: { version: 2, decided: false },
  assumptions: 3,
  plan: { version: 1, done: 3, total: 7 },
  ci: { state: "failing", progress: "30/30", text: "1 failing: lint" },
  reached: "landed",
};

Deno.test("the phase chip goes by precedence", () => {
  const table: [string, SessionPhase | undefined, RowFacts, string | null][] = [
    ["nothing", undefined, idle, null],
    ["empty", {}, idle, null],
    ["a pitch it stopped on", everything, idle, "approve pitch v2"],
    [
      "assumptions, the pitch decided",
      { ...everything, pitch: { version: 2, decided: true } },
      idle,
      "3 assumptions open",
    ],
    ["one assumption", { assumptions: 1 }, idle, "1 assumption open"],
    // Working on past its pitch: the pitch drops to the bottom.
    ["assumptions while it works", everything, working, "3 assumptions open"],
    [
      "CI failing, while it works",
      { ...everything, assumptions: undefined },
      working,
      "CI failing",
    ],
    // The row already says it needs the user: no chip repeats it.
    ["the row asks already", everything, asks, "CI failing"],
    [
      "plan progress",
      { plan: everything.plan, ci: { ...everything.ci!, state: "pending" } },
      idle,
      "plan 3/7",
    ],
    [
      "CI running",
      {
        ci: { state: "pending", progress: "12/30", text: "checks 12/30" },
        reached: "landed",
      },
      idle,
      "CI 12/30",
    ],
    ["landed", { reached: "landed" }, idle, "landed"],
    ["deployed", { reached: "deployed" }, idle, "deployed"],
    [
      "a lifecycle outranks an open pitch it works past",
      { reached: "active", pitch: { version: 1, decided: false } },
      working,
      "active",
    ],
    [
      "a pitch not decided, while it works",
      { pitch: { version: 2, decided: false } },
      working,
      "pitch v2",
    ],
    [
      "a pitch not decided, the row asks already",
      { pitch: { version: 2, decided: false } },
      asks,
      "pitch v2",
    ],
    ["a decided pitch", { pitch: { version: 2, decided: true } }, idle, null],
  ];
  for (const [name, phase, row, want] of table) {
    assertEquals(phaseChip(phase, row)?.text ?? null, want, name);
  }
});

Deno.test("a chip's title gives the whole reason", () => {
  assertEquals(
    phaseChip(everything, idle)?.title,
    "Pitch v2 waits for your decision; 3 assumptions open",
  );
  assertEquals(
    phaseChip({ ci: everything.ci }, idle)?.title,
    "CI: 1 failing: lint",
  );
  assertEquals(
    phaseChip({ plan: everything.plan }, idle)?.title,
    "Plan v1: 3 of 7 done",
  );
  assertEquals(phaseChip({ ci: everything.ci }, idle)?.tone, "failed");
});

const mark = (seq: number, label: string, text: string): EventRecord =>
  ({
    seq,
    ts: "2026-01-01T00:00:00Z",
    kind: "helm.mark",
    native: {
      label,
      op: "mark",
      text,
      author: "agent",
      origin: { kind: "agent" },
      source: null,
    },
  }) as unknown as EventRecord;

Deno.test("the facts come from the fold and the cached landing", () => {
  const fold = new OverviewFold();
  assertEquals(phaseFacts(fold, null), null);
  fold.apply(mark(1, "pitch", "Do it."));
  fold.apply(mark(2, "plan", "1. a\n2. b"));
  assertEquals(phaseFacts(fold, null), {
    pitch: { version: 1, decided: false },
    plan: { version: 1, done: 0, total: 2 },
  });
  const landing = {
    sessionId: "s",
    state: "committed",
    branch: "b",
    pulls: [{
      branch: "b",
      state: "open",
      checks: "pending",
      passed: 10,
      failed: 2,
      pending: 18,
    }],
    lifecycle: [
      { name: "PR", state: "pending", detail: "#1 open" },
      { name: "CI", state: "pending", detail: "checks 12/30" },
      { name: "landed", state: "pending", detail: null },
    ],
  } as unknown as MemberLanding;
  const at = "2026-01-01T00:00:00Z";
  const soon = Date.parse(at) + 60_000;
  assertEquals(phaseFacts(new OverviewFold(), landing, at, soon), {
    ci: { state: "pending", progress: "12/30", text: "checks 12/30" },
    checkedAt: at,
  });
  // CI seen long ago is not shown as now, nor a closed pull request's.
  assertEquals(
    phaseFacts(new OverviewFold(), landing, at, soon + PHASE_CI_MS),
    null,
  );
  const closed = {
    ...landing,
    pulls: [{ ...landing.pulls[0], state: "closed" }],
  } as MemberLanding;
  assertEquals(phaseFacts(new OverviewFold(), closed, at, soon), null);
  const shipped = {
    ...landing,
    lifecycle: [
      { name: "CI", state: "done", detail: "30 passed" },
      { name: "landed", state: "done", detail: null },
      { name: "deployed", state: "done", detail: null },
      { name: "active", state: "pending", detail: null },
    ],
  } as unknown as MemberLanding;
  assertEquals(phaseFacts(new OverviewFold(), shipped, at, soon), {
    reached: "deployed",
    checkedAt: at,
  });
});

Deno.test("the pushed phase stays in step with marks, progress, decisions and assumptions", async () => {
  const r = await rig();
  const id = await r.start();
  const pushed: SessionRecord[] = [];
  const stop = r.host.subscribe((note: HostNotification) => {
    if (note.type === "session" && note.session.id === id) {
      pushed.push(note.session);
    }
  });
  const last = () => pushed.at(-1)?.phase;
  const listed = () => r.host.listSessions().find((s) => s.id === id)!.phase;

  await r.driver.tool(id, "mark_message", { label: "plan" });
  r.finish(id, "1. Read\n2. Write\n3. Land");
  await settle();
  assertEquals(last()?.plan, { version: 1, done: 0, total: 3 });
  assertEquals(last(), listed());

  await r.execute({ kind: "prompt", sessionId: id, text: "go" });
  await r.driver.tool(id, "mark_progress", { label: "plan", done: [1, 2] });
  await settle();
  assertEquals(last()?.plan, { version: 1, done: 2, total: 3 });

  await r.driver.tool(id, "note_assumption", { text: "Keep it small." });
  await settle();
  assertEquals(last()?.assumptions, 1);

  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "Pitch: do the thing.");
  await settle();
  assertEquals(last()?.pitch, { version: 1, decided: false });
  const pitch = r.host.sessionOverview(id)!.marks
    .find((each) => each.label === "pitch")!;
  const decided = await r.host.execute({
    id: crypto.randomUUID(),
    issuedBy: "alice",
    kind: "decide",
    sessionId: id,
    mark: pitch.seq,
    verdict: "approve",
  } as never);
  assertEquals(decided.status, "succeeded", JSON.stringify(decided));
  await settle();
  assertEquals(last()?.pitch, { version: 1, decided: true });
  // Every plan item done: the plan no longer shows.
  await r.execute({ kind: "prompt", sessionId: id, text: "finish" });
  await r.driver.tool(id, "mark_progress", { label: "plan", done: [1, 2, 3] });
  await settle();
  assertEquals(last()?.plan, undefined);
  assertEquals(last(), listed());
  stop();
  // A page that comes back is pushed the next change, even one back to
  // what an earlier page was last sent.
  const again: SessionRecord[] = [];
  const stopAgain = r.host.subscribe((note: HostNotification) => {
    if (note.type === "session" && note.session.id === id) {
      again.push(note.session);
    }
  });
  await r.driver.tool(id, "note_assumption", { text: "Another." });
  await settle();
  assertEquals(again.at(-1)?.phase?.assumptions, 2);
  stopAgain();
  await r.host.stop();
});
