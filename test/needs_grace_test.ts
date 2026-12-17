import { assertEquals } from "@std/assert";
import { NEEDS_GRACE_MS, NeedsGrace } from "../src/client/needs-grace.ts";

/** A clock and timers the test moves by hand. */
function fakeTime() {
  let now = 1_000_000;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    timers: {
      set(run: () => void, ms: number) {
        timers.set(next, { at: now + ms, run });
        return next++;
      },
      clear(id: number) {
        timers.delete(id);
      },
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = until;
    },
    pending: () => timers.size,
  };
}

Deno.test("a session counts as needing you only after the grace, and leaves at once", () => {
  const time = fakeTime();
  const told: string[][] = [];
  const grace = new NeedsGrace((ids) => told.push(ids), time.timers, time.now);
  grace.observe(["a"]);
  assertEquals(grace.settled("a"), false);
  time.advance(NEEDS_GRACE_MS - 1);
  assertEquals(grace.settled("a"), false);
  assertEquals(told, []);
  time.advance(1);
  assertEquals(grace.settled("a"), true);
  assertEquals(told, [["a"]]);
  // Still needing: told once only.
  grace.observe(["a"]);
  time.advance(NEEDS_GRACE_MS * 2);
  assertEquals(told, [["a"]]);
  // Gone: out at once.
  grace.observe([]);
  assertEquals(grace.settled("a"), false);
  assertEquals(time.pending(), 0);
});

Deno.test("a session that needs you briefly never counts or chimes", () => {
  const time = fakeTime();
  const told: string[][] = [];
  const grace = new NeedsGrace((ids) => told.push(ids), time.timers, time.now);
  grace.observe(["a"]);
  time.advance(3000);
  grace.observe([]);
  time.advance(NEEDS_GRACE_MS * 2);
  assertEquals(told, []);
  assertEquals(grace.settled("a"), false);
  // Back again: the grace starts over, from when it came back.
  grace.observe(["a"]);
  time.advance(NEEDS_GRACE_MS - 1);
  assertEquals(grace.settled("a"), false);
  time.advance(1);
  assertEquals(told, [["a"]]);
});

Deno.test("each session has its own grace", () => {
  const time = fakeTime();
  const told: string[][] = [];
  const grace = new NeedsGrace((ids) => told.push(ids), time.timers, time.now);
  grace.observe(["a"]);
  time.advance(5000);
  grace.observe(["a", "b"]);
  time.advance(3000);
  assertEquals([grace.settled("a"), grace.settled("b")], [true, false]);
  time.advance(5000);
  assertEquals([grace.settled("a"), grace.settled("b")], [true, true]);
  assertEquals(told, [["a"], ["b"]]);
});

Deno.test("what a page is handed when it connects counts at once, unheard", () => {
  const time = fakeTime();
  const told: string[][] = [];
  const grace = new NeedsGrace((ids) => told.push(ids), time.timers, time.now);
  grace.observe(["a"], true);
  assertEquals(grace.settled("a"), true);
  time.advance(NEEDS_GRACE_MS * 2);
  assertEquals(told, []);
  // One that comes to need you after it still waits its grace.
  grace.observe(["a", "b"]);
  assertEquals(grace.settled("b"), false);
});
