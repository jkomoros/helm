import { assert, assertEquals } from "@std/assert";
import { Store } from "../src/host/store.ts";
import { planOfEvent, planOfTool, stepOf } from "../src/host/turn-progress.ts";
import {
  foldOverview,
  OVERVIEW_KINDS,
  TOOL_KINDS,
} from "../src/host/overview.ts";
import type {
  EventRecord,
  OverviewTurn,
  SessionOverview,
} from "../src/host/types.ts";
import {
  elapsed,
  overviewLayout,
  turnStats,
} from "../src/client/overview-model.ts";
import { rig, settle, status } from "./bus-rig.ts";
import { acpEvents, claudeEvents } from "./fake-driver.ts";

const ok = (output = "") => ({ output, ok: true });

Deno.test("a shell step says what it committed, opened, merged or tested", () => {
  const shell = (command: string) => ({
    name: "Bash",
    input: { command },
    text: null,
  });
  assertEquals(
    stepOf(
      shell('git add -A && git commit -m "Slice 1: extract" && git push'),
      ok("[slice-1 abc1234] Slice 1: extract\n 3 files changed"),
    ),
    {
      text: 'committed "Slice 1: extract"',
      sort: "git",
      commits: 1,
    },
  );
  assertEquals(
    stepOf(
      shell("gh pr create --base main --title x --body y"),
      ok("https://github.com/acme/app/pull/175\n"),
    )?.text,
    "opened PR #175",
  );
  assertEquals(
    stepOf(shell("gh pr merge 175 --squash"), ok())?.merged,
    [175],
  );
  assertEquals(
    stepOf(
      shell("deno task test"),
      ok("ok | 1806 passed (3 steps) | 0 failed (1m30s)"),
    )?.text,
    "ran deno task test: 1806 passed",
  );
  assertEquals(stepOf(shell("git push -u origin x"), ok())?.text, "pushed");
  // A commit in a chain whose later part failed still happened.
  assertEquals(
    stepOf(shell("git commit -m 'Fix' && git push"), {
      output: "[b 1234567] Fix\nrejected",
      ok: false,
    })?.commits,
    1,
  );
  // Looking is no step.
  assertEquals(
    stepOf({ name: "Read", input: { file_path: "/a/b.ts" }, text: null }, ok()),
    null,
  );
});

Deno.test("each provider's plan reads as one checklist", () => {
  assertEquals(
    planOfTool({
      name: "TodoWrite",
      input: {
        todos: [
          { content: "Read", status: "completed", activeForm: "Reading" },
          { content: "Write", status: "in_progress", activeForm: "Writing" },
          { content: "Land", status: "pending", activeForm: "Landing" },
        ],
      },
      text: null,
    }),
    [
      { text: "Read", state: "done" },
      { text: "Write", state: "doing" },
      { text: "Land", state: "todo" },
    ],
  );
  assertEquals(
    planOfTool({
      name: "update_steps",
      input: {
        steps: [
          { status: "done", title: "Inspect" },
          { status: "in_progress", title: "Slice 1" },
        ],
      },
      text: null,
    }),
    [{ text: "Inspect", state: "done" }, { text: "Slice 1", state: "doing" }],
  );
  const codex = {
    kind: "turn/plan/updated",
    native: {
      method: "turn/plan/updated",
      params: {
        turnId: "t",
        plan: [
          { step: "A", status: "completed" },
          { step: "B", status: "inProgress" },
        ],
      },
    },
  } as unknown as EventRecord;
  assertEquals(planOfEvent(codex), [
    { text: "A", state: "done" },
    { text: "B", state: "doing" },
  ]);
  const acp = {
    kind: "acp.plan",
    native: acpEvents.update("plan", {
      entries: [{ content: "C", status: "pending", priority: "high" }],
    }),
  } as unknown as EventRecord;
  assertEquals(planOfEvent(acp), [{ text: "C", state: "todo" }]);
});

Deno.test("a working Claude session's overview shows its todo list, steps and counts", async () => {
  const store = new Store(":memory:");
  const first = await rig({ store });
  const id = await first.start();
  const { driver } = first;
  driver.emit(
    id,
    claudeEvents.toolUse("TodoWrite", "todo-1", {
      todos: [
        { content: "Write the fold", status: "completed", activeForm: "W" },
        { content: "Land it", status: "in_progress", activeForm: "L" },
      ],
    }),
  );
  driver.emit(id, claudeEvents.toolResult("todo-1", "ok"));
  for (const [tool, file] of [["e1", "/w/src/a.ts"], ["e2", "/w/src/b.ts"]]) {
    driver.emit(id, claudeEvents.toolUse("Edit", tool, { file_path: file }));
    driver.emit(id, claudeEvents.toolResult(tool, "ok"));
  }
  driver.emit(
    id,
    claudeEvents.toolUse("Bash", "c1", {
      command: 'git commit -am "Add the fold"',
    }),
  );
  driver.emit(id, claudeEvents.toolResult("c1", "[fold 1a2b3c4] Add the fold"));
  driver.emit(
    id,
    claudeEvents.toolUse("Bash", "c2", { command: "gh pr create --fill" }),
  );
  driver.emit(
    id,
    claudeEvents.toolResult("c2", "https://github.com/acme/app/pull/12"),
  );
  driver.emit(
    id,
    claudeEvents.toolUse("Bash", "c3", { command: "deno task test" }),
  );
  await settle();

  const check = (turn: OverviewTurn | null | undefined) => {
    assert(turn, "a working session has its turn's progress");
    assertEquals(turn.plan, [
      { text: "Write the fold", state: "done" },
      { text: "Land it", state: "doing" },
    ]);
    assertEquals(turn.steps.map((step) => step.text), [
      "opened PR #12",
      'committed "Add the fold"',
      "edited a.ts, b.ts",
    ]);
    assertEquals(
      [turn.commits, turn.files, turn.opened, turn.merged, turn.more],
      [1, 2, [12], [], 0],
    );
    assert(turn.startedAt);
  };
  const overview = first.host.sessionOverview(id)!;
  check(overview.turn);
  assertEquals(overview.status.activity, "running deno task test");

  // Rebuilt from the log as after a restart, mid-turn: the same.
  const log = first.host.eventsAfter(id, 0);
  const kinds = new Set(OVERVIEW_KINDS);
  const tools = new Set(TOOL_KINDS);
  check(
    foldOverview(
      log.filter((event) => kinds.has(event.kind)),
      log.filter((event) => tools.has(event.kind)),
    ).turn.view(),
  );
  await first.host.stop();
  const second = await rig({ store });

  await second.host.stop();
});

Deno.test("an Antigravity session with no plan still shows its steps", async () => {
  const r = await rig({ providers: ["antigravity"] });
  const receipt = await r.execute({
    kind: "start",
    trustDirectory: true,
    cwd: Deno.cwd(),
    prompt: "go",
    provider: "antigravity",
  });
  const id = receipt.sessionId!;
  const agy = r.other("antigravity");
  agy.emit(id, acpEvents.command("k1", 'git commit -m "Slice 2a"'));
  agy.emit(
    id,
    acpEvents.command("k1", 'git commit -m "Slice 2a"', "completed", {
      text: "[slice-2a 9f8e7d6] Slice 2a",
      exit: 0,
    }),
  );
  agy.emit(id, acpEvents.command("k2", "deno task check"));
  agy.emit(
    id,
    acpEvents.command("k2", "deno task check", "completed", {
      text: "error: TS2322",
      exit: 1,
    }),
  );
  await settle();
  const turn = r.host.sessionOverview(id)!.turn!;
  assert(turn);
  assertEquals(turn.plan, null);
  assertEquals(turn.steps.map((step) => [step.text, !!step.failed]), [
    ["ran deno task check", true],
    ['committed "Slice 2a"', false],
  ]);
  assertEquals(turn.commits, 1);
  // The turn ends: nothing of it is shown.
  agy.emit(id, acpEvents.ended());
  await settle();
  assertEquals(status(r.host, id), "idle");
  assertEquals(r.host.sessionOverview(id)!.turn, undefined);
  await r.host.stop();
});

Deno.test("turn stats read as a line, and a stale reply folds while a turn runs", () => {
  assertEquals(elapsed(45_000), "45s");
  assertEquals(elapsed(65 * 60_000), "1h 05m");
  const now = Date.parse("2026-01-01T01:00:00Z");
  assertEquals(
    turnStats({
      startedAt: "2026-01-01T00:18:00Z",
      plan: null,
      steps: [],
      more: 0,
      commits: 3,
      files: 12,
      opened: [175, 176],
      merged: [175],
    }, now),
    [
      "42m so far",
      "3 commits",
      "12 files changed",
      "opened #176",
      "merged #175",
    ],
  );
  const overview = {
    sessionId: "s",
    status: { status: "working", activity: null, working: [], counts: {} },
    marks: [],
    latest: { seq: 10, text: "Should we start?", at: "", turnsAgo: 0 },
    replies: [
      { end: 10, seq: 10, text: "Should we start?", at: "", turnsAgo: 0 },
    ],
    members: [],
    needs: [],
    assumptions: [],
    goal: null,
    turn: {
      startedAt: null,
      plan: null,
      steps: [],
      more: 0,
      commits: 0,
      files: 0,
      opened: [],
      merged: [],
    },
  } as unknown as SessionOverview;
  const working = overviewLayout(overview, null, null, "working");
  assertEquals(working.previous, true);
  assertEquals(working.sections[0], "progress");
  // Something said this turn is current, not the turn before's.
  const said = overviewLayout(
    overview,
    { text: "Slice 1 landed.", seq: 20, streaming: false },
    null,
    "working",
  );
  assertEquals(said.reply?.text, "Slice 1 landed.");
  assertEquals(said.replies.length, 2);
  // Nor is one the user has not read folded away by a turn that starts.
  const unread = overviewLayout(
    {
      ...overview,
      replies: [{ ...overview.replies![0], unread: true }],
    },
    null,
    null,
    "working",
  );
  assertEquals(unread.previous, false);
  const idle = overviewLayout(overview, null, null, "idle");
  assertEquals([idle.previous, idle.sections.includes("progress")], [
    false,
    false,
  ]);
});
