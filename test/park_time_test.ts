import { assertEquals } from "@std/assert";
import { PARK_FOR, parkedUntilLabel } from "../src/client/park-time.ts";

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
