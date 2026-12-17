import { assertEquals } from "@std/assert";
import { Store } from "../src/host/store.ts";
import {
  intentionBucket,
  intentionPrompt,
  sinceItems,
  STALLED_MS,
  workingBelow,
} from "../src/client/intentions.ts";
import type { SessionOverview, SessionRecord } from "../src/host/types.ts";

Deno.test("a visit starts where the one before ended, after a gap", () => {
  const store = new Store(":memory:");
  store.createSession({
    id: "s",
    provider: "claude",
    title: "s",
    cwd: "/tmp/s",
    repoRoot: "/tmp/s",
    profile: "~/.claude",
    mode: "auto",
    sandbox: true,
    sandboxWritePaths: [],
  });
  const at = (minutes: number) =>
    new Date(Date.UTC(2026, 11, 16, 9, minutes)).toISOString();
  store.recordVisit("s", at(0));
  assertEquals(store.session("s")!.visitFrom, null);
  // Looking again within the gap is the same visit.
  store.recordVisit("s", at(10));
  assertEquals(store.session("s")!.visitFrom, null);
  assertEquals(store.session("s")!.visitAt, at(10));
  // Back after a while: since starts where the last look was.
  store.recordVisit("s", at(55));
  assertEquals(store.session("s")!.visitFrom, at(10));
  store.recordVisit("s", at(56));
  assertEquals(store.session("s")!.visitFrom, at(10));
  store.close();
});

Deno.test("the first prompt carries the how only when given", () => {
  assertEquals(intentionPrompt(" Ship it ", "  "), "Ship it");
  assertEquals(
    intentionPrompt("Ship it", "Use the bus"),
    "Ship it\n\nHow (context from me):\nUse the bus",
  );
});

function overview(parts: Partial<SessionOverview>): SessionOverview {
  return {
    sessionId: "root",
    status: {
      status: "idle",
      activity: null,
      working: [],
      counts: { working: 0, waiting: 0, listening: 0, idle: 0, error: 0 },
    },
    marks: [],
    latest: null,
    members: [],
    needs: [],
    assumptions: [],
    goal: null,
    ...parts,
  };
}

Deno.test("since lists what happened after the last visit, oldest first", () => {
  const from = "2026-12-16T09:00:00.000Z";
  const items = sinceItems(
    overview({
      marks: [
        {
          seq: 9,
          label: "pitch",
          version: 2,
          text: "…",
          author: "agent",
          origin: "agent",
          source: null,
          at: "2026-12-16T10:00:00.000Z",
          turnsAgo: 0,
          previous: null,
          decision: null,
        } as unknown as SessionOverview["marks"][number],
      ],
      members: [
        {
          sessionId: "old",
          parentId: "root",
          title: "Old worker",
          depth: 1,
          status: "idle",
          statusDetail: null,
          archived: false,
          activity: null,
          report: null,
          startedAt: "2026-12-16T08:00:00.000Z",
        },
        {
          sessionId: "new",
          parentId: "root",
          title: "Critic",
          depth: 1,
          status: "idle",
          statusDetail: null,
          archived: false,
          activity: null,
          report: {
            text: "done",
            at: "2026-12-16T09:30:00.000Z",
            outcome: "failed",
          },
          startedAt: "2026-12-16T09:10:00.000Z",
        },
      ],
    }),
    from,
  );
  assertEquals(items.map((each) => each.text), [
    "Started Critic",
    "Failed: Critic",
    "New pitch v2",
  ]);
  assertEquals(sinceItems(overview({}), null), []);
});

function record(parts: Partial<SessionRecord>): SessionRecord {
  return {
    id: "s",
    status: "idle",
    updatedAt: new Date().toISOString(),
    archiveRequest: null,
    ...parts,
  } as SessionRecord;
}

Deno.test("an intention's bucket follows what its family is doing", () => {
  const now = Date.now();
  assertEquals(intentionBucket(record({ status: "working" }), false), "moving");
  assertEquals(intentionBucket(record({}), true), "moving");
  assertEquals(intentionBucket(record({}), false), "open");
  assertEquals(
    intentionBucket(
      record({ updatedAt: new Date(now - STALLED_MS - 1).toISOString() }),
      false,
      now,
    ),
    "stalled",
  );
  assertEquals(
    intentionBucket(
      record({ status: "working", phase: { reached: "landed" } }),
      true,
    ),
    "done",
  );
});

Deno.test("working below looks through generations", () => {
  const tree: Record<string, SessionRecord[]> = {
    a: [record({ id: "b" })],
    b: [record({ id: "c", status: "working" })],
  };
  assertEquals(workingBelow("a", (id) => tree[id] ?? []), true);
  assertEquals(workingBelow("c", (id) => tree[id] ?? []), false);
});
