import { assertEquals } from "@std/assert";
import {
  chimeFor,
  chimer,
  Coalescer,
  GATHER_MS,
  type Peer,
  QUIET_MS,
  watched,
} from "../src/client/sounds.ts";

Deno.test("a turn ending, a held act and an error chime; little else does", () => {
  assertEquals(chimeFor("working", "idle"), "done");
  assertEquals(chimeFor("working", "listening"), "done");
  assertEquals(chimeFor("waiting", "idle"), "done");
  assertEquals(chimeFor("working", "waiting"), "needs");
  assertEquals(chimeFor("idle", "waiting"), "needs");
  assertEquals(chimeFor("working", "error"), "error");
  assertEquals(chimeFor("idle", "working"), null);
  assertEquals(chimeFor("waiting", "working"), null);
  // A background task ending after the turn did is not news.
  assertEquals(chimeFor("listening", "idle"), null);
  assertEquals(chimeFor("listening", "working"), null);
  assertEquals(chimeFor("error", "idle"), null);
  assertEquals(chimeFor("idle", "idle"), null);
  assertEquals(chimeFor("waiting", "waiting"), null);
  // A session first seen, as on connecting, does not chime.
  assertEquals(chimeFor(undefined, "waiting"), null);
  assertEquals(chimeFor(undefined, "idle"), null);
});

const peer = (id: string, rest: Partial<Peer> = {}): Peer => ({
  id,
  audible: true,
  visible: false,
  focused: false,
  open: null,
  seen: 1000,
  ...rest,
});

Deno.test("a session open in a tab in sight and in focus is watched", () => {
  const now = 1000;
  const peers = [
    peer("a", { visible: true, focused: true, open: "s1" }),
    peer("b", { visible: false, focused: false, open: "s2" }),
    peer("c", { visible: true, focused: false, open: "s3" }),
  ];
  assertEquals(watched(peers, "s1", now), true);
  assertEquals(watched(peers, "s2", now), false);
  assertEquals(watched(peers, "s3", now), false);
  assertEquals(watched(peers, "s4", now), false);
  // A tab long silent is gone.
  assertEquals(watched(peers, "s1", now + 10_000), false);
});

Deno.test("one tab chimes: audible, then in sight, then focused, then lowest id", () => {
  const now = 1000;
  assertEquals(chimer([], now), null);
  assertEquals(chimer([peer("b"), peer("a")], now), "a");
  assertEquals(chimer([peer("a"), peer("b", { visible: true })], now), "b");
  assertEquals(
    chimer([peer("a", { visible: true }), peer("b", { focused: true })], now),
    "a",
  );
  assertEquals(
    chimer([
      peer("a", { audible: false, visible: true, focused: true }),
      peer("b"),
    ], now),
    "b",
  );
  assertEquals(
    chimer(
      [peer("a", { seen: 0, visible: true }), peer("b", { seen: 6000 })],
      7000,
    ),
    "b",
  );
});

Deno.test("a burst of chimes plays once, the weightiest", () => {
  const c = new Coalescer();
  assertEquals(c.add("done", 0), true);
  assertEquals(c.add("done", 100), false);
  assertEquals(c.add("needs", 200), false);
  assertEquals(c.due(GATHER_MS - 1), null);
  assertEquals(c.due(GATHER_MS), "needs");
  assertEquals(c.due(GATHER_MS + 10), null);
});

Deno.test("after a chime, no louder ones wait; a weightier one still plays", () => {
  const c = new Coalescer();
  c.add("done", 0);
  assertEquals(c.due(GATHER_MS), "done");
  // Another session finishing a second later.
  assertEquals(c.add("done", GATHER_MS + 1000), false);
  assertEquals(c.due(GATHER_MS + 2000), null);
  // One needing the human is not swallowed.
  assertEquals(c.add("needs", GATHER_MS + 1100), true);
  assertEquals(c.due(2 * GATHER_MS + 1100), "needs");
  // Once it is quiet again, a finish chimes.
  const later = 2 * GATHER_MS + 1100 + QUIET_MS;
  assertEquals(c.add("done", later), true);
  assertEquals(c.due(later + GATHER_MS), "done");
});
