import { assertEquals } from "@std/assert";
import {
  countdown,
  heldLine,
  quietAlerts,
  quietHeld,
  quietPhase,
} from "../src/client/quiet-view.ts";
import type { SessionRecord, WaitView } from "../src/host/types.ts";

const MIN = 60_000;
/** A fake clock's noon, and a demo until 1pm with a 15-minute grace. */
const until = Date.UTC(2026, 0, 1, 13);
const demo = { until, endsAt: until + 15 * MIN, since: 0, setBy: "local" };

Deno.test("the banner grows louder as quiet's end nears", () => {
  const at = (ms: number) => quietPhase(demo, ms);
  assertEquals(at(until - 60 * MIN).stage, "calm");
  assertEquals(at(until - 10 * MIN - 1).stage, "calm");
  assertEquals(at(until - 10 * MIN).stage, "soon");
  assertEquals(at(until - 5 * MIN - 1).stage, "soon");
  assertEquals(at(until - 5 * MIN).stage, "near");
  assertEquals(at(until - MIN - 1).stage, "near");
  assertEquals(at(until - MIN).stage, "imminent");
  assertEquals(at(until - 1).left, 1);
  assertEquals(at(until - 1).over, false);
});

Deno.test("Demo over? is loud, and counts to the end of the grace", () => {
  const start = quietPhase(demo, until);
  assertEquals(start, { over: true, left: 15 * MIN, stage: "near" });
  assertEquals(quietPhase(demo, until + 14 * MIN).stage, "imminent");
  assertEquals(quietPhase(demo, until + 20 * MIN).left, 0);
});

Deno.test("countdown reads as a clock", () => {
  assertEquals(countdown(5 * MIN), "5:00");
  assertEquals(countdown(4 * MIN + 7_000), "4:07");
  assertEquals(countdown(1), "0:01");
  assertEquals(countdown(-5), "0:00");
  assertEquals(countdown(64 * MIN + 7_000), "1:04:07");
});

function session(
  id: string,
  wait?: Partial<WaitView>,
  archived = false,
): SessionRecord {
  return {
    id,
    archived,
    wait: wait
      ? {
        id: `w-${id}`,
        summary: "",
        parkedAt: "",
        deadline: "",
        user: false,
        conditions: [],
        next: null,
        ...wait,
      }
      : undefined,
  } as unknown as SessionRecord;
}

Deno.test("the banner says what waits to go on", () => {
  const quiet = {
    demo,
    lowBattery: null,
    held: [{ sessionId: "c", what: "xcodebuild" }],
  };
  const held = quietHeld(quiet, [
    session("a", {}),
    session("b", {}),
    session("d", { user: true }),
    session("e", {
      limit: { resumesAt: "", provider: "claude", profile: "p" },
    }),
    session("f", {}, true),
    session("g"),
  ]);
  assertEquals(held, { sessions: 2, builds: 1 });
  assertEquals(heldLine(held), "2 sessions and 1 build are waiting.");
  assertEquals(heldLine({ sessions: 1, builds: 0 }), "1 session is waiting.");
  assertEquals(heldLine({ sessions: 0, builds: 3 }), "3 builds are waiting.");
  assertEquals(heldLine({ sessions: 0, builds: 0 }), "");
});

Deno.test("quiet's end is notified five minutes before, and at Demo over?", () => {
  const alerts = quietAlerts(demo);
  assertEquals(alerts.map((a) => [a.id, a.at]), [
    ["quiet-soon", until - 5 * MIN],
    ["quiet-over", until],
  ]);
  assertEquals(alerts[1].title, "Demo over?");
});
