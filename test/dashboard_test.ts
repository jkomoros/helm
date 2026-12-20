import { assertEquals } from "@std/assert";
import {
  planProgress,
  recentLine,
  recentSessions,
  ScreenWake,
  workingLine,
  workingSessions,
} from "../src/client/dashboard-view.ts";
import { turnGlance } from "../src/host/overview.ts";
import type { SessionRecord } from "../src/host/types.ts";

const NOW = Date.parse("2026-01-02T12:00:00Z");

function session(changes: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: "s1",
    provider: "claude",
    title: "Fix it",
    cwd: "/code/app",
    repoRoot: "/code/app",
    groupRoot: null,
    group: "/code/app",
    unread: false,
    asks: false,
    parked: false,
    profile: "~/.claude",
    mode: "auto",
    model: "large",
    sandbox: false,
    status: "idle",
    statusDetail: null,
    createdAt: "2026-01-02T10:00:00Z",
    updatedAt: "2026-01-02T11:00:00Z",
    archived: false,
    lastSeq: 0,
    heldCount: 0,
    role: null,
    parentId: null,
    overage: null,
    archiveRequest: null,
    instructions: null,
    makesTemplates: false,
    templateId: null,
    running: [],
    subagents: [],
    context: null,
    ...changes,
  };
}

Deno.test("turnGlance cuts a running turn to its newest step and plan", () => {
  assertEquals(turnGlance(null), null);
  assertEquals(turnGlance(null, "running ls"), { now: "running ls", steps: 0 });
  assertEquals(
    turnGlance({
      startedAt: "t0",
      plan: null,
      steps: [],
      more: 0,
      commits: 0,
      files: 0,
      opened: [],
      merged: [],
    }),
    null,
  );
  assertEquals(
    turnGlance({
      startedAt: "t0",
      plan: [
        { text: "Read", state: "done" },
        { text: "Build the view", state: "doing" },
        { text: "Land", state: "todo" },
      ],
      steps: [
        { seq: 9, at: "t2", text: "ran deno task test", failed: true },
        { seq: 5, at: "t1", text: "edited app.ts" },
      ],
      more: 4,
      commits: 0,
      files: 1,
      opened: [],
      merged: [],
    }),
    {
      startedAt: "t0",
      step: { text: "ran deno task test", at: "t2", failed: true },
      plan: { done: 1, total: 3, doing: "Build the view" },
      steps: 6,
    },
  );
});

Deno.test("workingLine prefers the turn's step, then what runs, then the goal", () => {
  const step = { text: "editing app.ts", at: "t" };
  assertEquals(
    workingLine(session({ phase: { turn: { step, steps: 1 } } })),
    "editing app.ts",
  );
  assertEquals(
    workingLine(session({
      phase: { turn: { now: "running deno task test", step, steps: 1 } },
    })),
    "running deno task test",
  );
  assertEquals(
    workingLine(session({
      phase: { turn: { plan: { done: 0, total: 2, doing: "Plan" }, steps: 0 } },
    })),
    "Plan",
  );
  assertEquals(
    workingLine(session({ running: ["deno task test"] })),
    "deno task test",
  );
  assertEquals(workingLine(session({ running: ["a", "b"] })), "2 running");
  assertEquals(
    workingLine(session({ phase: { goal: "Ship the dashboard" } })),
    "Ship the dashboard",
  );
  assertEquals(workingLine(session()), "working");
});

Deno.test("planProgress reads the todo list, else the marked plan", () => {
  assertEquals(planProgress(session()), null);
  assertEquals(
    planProgress(
      session({ phase: { plan: { version: 1, done: 2, total: 5 } } }),
    ),
    "2/5",
  );
  assertEquals(
    planProgress(session({
      phase: {
        plan: { version: 1, done: 2, total: 5 },
        turn: { plan: { done: 3, total: 4 }, steps: 2 },
      },
    })),
    "3/4",
  );
});

Deno.test("workingSessions lists live sessions at work, newest first", () => {
  const list = workingSessions([
    session({ id: "a", status: "working", updatedAt: "2026-01-02T10:00:00Z" }),
    session({
      id: "b",
      status: "idle",
      running: ["watch"],
      updatedAt: "2026-01-02T11:00:00Z",
    }),
    session({ id: "c", status: "idle" }),
    session({ id: "d", status: "working", archived: true }),
  ]);
  assertEquals(list.map((each) => each.id), ["b", "a"]);
});

Deno.test("recentSessions keeps what landed or answered today, not what needs you", () => {
  const list = recentSessions(
    [
      session({ id: "unread", unread: true }),
      session({
        id: "landed",
        phase: { reached: "landed" },
        updatedAt: "2026-01-02T11:30:00Z",
      }),
      session({ id: "plain" }),
      session({ id: "needs", unread: true }),
      session({ id: "old", unread: true, updatedAt: "2025-12-30T00:00:00Z" }),
      session({ id: "busy", unread: true, status: "working" }),
    ],
    new Set(["needs"]),
    NOW,
  );
  assertEquals(list.map((each) => each.id), ["landed", "unread"]);
  assertEquals(recentLine(list[0]), "landed");
  assertEquals(recentLine(list[1]), "new reply");
});

Deno.test("ScreenWake holds the screen while wanted, and says when it cannot", async () => {
  const released: number[] = [];
  let made = 0;
  const api = {
    request: () => {
      const id = ++made;
      const listeners: (() => void)[] = [];
      const sentinel = {
        released: false,
        release: () => {
          sentinel.released = true;
          released.push(id);
          for (const each of listeners) each();
          return Promise.resolve();
        },
        addEventListener: (_: "release", listener: () => void) => {
          listeners.push(listener);
        },
      };
      return Promise.resolve(sentinel);
    },
  };
  let changes = 0;
  const wake = new ScreenWake(() => changes++, api);
  wake.want(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEquals(wake.state, "on");
  wake.want(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEquals(wake.state, "off");
  assertEquals(released, [1]);
  assertEquals(changes, 2);

  const none = new ScreenWake(() => {}, undefined);
  none.want(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEquals(none.state, "unsupported");

  const refusing = new ScreenWake(() => {}, {
    request: () => Promise.reject(new Error("NotAllowedError")),
  });
  refusing.want(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEquals(refusing.state, "refused");
});
