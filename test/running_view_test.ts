import { assertEquals } from "@std/assert";
import { heavyRows, runningRows } from "../src/client/running-view.ts";
import { NOT_QUIET } from "../src/client/quiet-view.ts";
import type { LoadStatus, SessionRecord } from "../src/host/types.ts";

function session(
  id: string,
  status: SessionRecord["status"],
  extra: Partial<SessionRecord> = {},
): SessionRecord {
  return {
    id,
    title: id,
    status,
    archived: false,
    running: [],
    ...extra,
  } as unknown as SessionRecord;
}

const load: LoadStatus = {
  helm: { cpu: 20, rss: 100_000 },
  sessions: [
    { sessionId: "build", cpu: 310, rss: 1, label: "xcodebuild", heavy: true },
    { sessionId: "calm", cpu: 1, rss: 1, heavy: false },
  ],
};

Deno.test("Running lists what is at work, heaviest first, and nothing idle", () => {
  const sessions = [
    session("idle", "idle"),
    session("chat", "working"),
    session("build", "working"),
    session("calm", "idle"),
    session("shell", "idle", { running: ["npm run dev"] }),
    session("gone", "working", { archived: true }),
    session("held", "working"),
  ];
  const quiet = { ...NOT_QUIET, held: [{ sessionId: "held", what: "pytest" }] };
  const rows = runningRows(sessions, load, quiet);
  assertEquals(rows.map((row) => row.session.id), [
    "build",
    "held",
    "chat",
    "shell",
  ]);
  assertEquals(rows[0].load?.label, "xcodebuild");
  assertEquals(rows[1].held, "pytest");
  assertEquals(rows[3].turn, false);
  // Stop all heavy work takes the turns running something heavy or held.
  assertEquals(heavyRows(rows).map((row) => row.session.id), [
    "build",
    "held",
  ]);
});
