import { assertEquals } from "@std/assert";
import {
  clockWithDay,
  PARK_FOR,
  parkedAhead,
  parkedUntilLabel,
  parkRolledBack,
} from "../src/client/park-time.ts";

Deno.test("the lengths offered, shortest first", () => {
  assertEquals(PARK_FOR.map((each) => each.minutes), [
    30,
    60,
    300,
    1440,
    10080,
  ]);
});

Deno.test("the end of a park reads as a time, a day or a date", () => {
  // Local times, so the test holds in any zone.
  const now = new Date(2026, 0, 5, 15, 0); // a Monday
  const at = (days: number, hour: number, minute = 0) =>
    new Date(2026, 0, 5 + days, hour, minute).toISOString();
  const label = (until: string) => parkedUntilLabel(until, now, "en-US");
  assertEquals(label(at(0, 15, 40)), "3:40 PM");
  assertEquals(label(at(1, 9)), "tomorrow 9:00 AM");
  assertEquals(label(at(2, 15)), "Wed 3:00 PM");
  assertEquals(label(at(7, 15)), "Jan 12");
});

Deno.test("a park is drawn at once, before helm answers", () => {
  const now = Date.parse("2026-01-05T15:00:00.000Z");
  const row = {
    id: "a",
    title: "A",
    parked: false,
    parkedUntil: null as string | null,
  };
  assertEquals(parkedAhead(row, true, undefined, now), {
    ...row,
    parked: true,
    parkedUntil: null,
  });
  assertEquals(
    parkedAhead(row, true, 30, now).parkedUntil,
    "2026-01-05T15:30:00.000Z",
  );
  // Unparking clears its end.
  const parked = { ...row, parked: true, parkedUntil: "2026-01-05T16:00Z" };
  assertEquals(parkedAhead(parked, false, undefined, now), row);
});

Deno.test("a refused park is put back, unless helm's row has come", () => {
  const before = { id: "a", parked: false, parkedUntil: null as string | null };
  const ahead = parkedAhead(before, true, 30, 0);
  // Still as drawn ahead: back to what it was.
  assertEquals(parkRolledBack(ahead, ahead, before), before);
  // helm sent a row of its own since: it stands.
  const sent = { ...before, parked: true, parkedUntil: "1970-01-01T00:31Z" };
  assertEquals(parkRolledBack(sent, ahead, before), null);
});

Deno.test("a spare window's reset names its day unless it is today", () => {
  // A Friday afternoon; the weekly window resets Sunday 9 AM.
  const now = new Date(2026, 11, 18, 15, 0).getTime();
  const at = (days: number, hour: number) =>
    new Date(2026, 11, 18 + days, hour).getTime();
  const say = (ms: number) => clockWithDay(ms, now, "en-US");
  assertEquals(say(at(0, 21)), "9:00 PM");
  assertEquals(say(at(1, 9)), "tomorrow 9:00 AM");
  assertEquals(say(at(2, 9)), "Sun 9:00 AM");
});
