/**
 * Parking for a while: the lengths the menu offers, and how the end of one
 * reads on a row and in the pane head. See docs/parking.md, "Park for a
 * while".
 */

/** The lengths offered, shortest first. */
export const PARK_FOR: { label: string; minutes: number }[] = [
  { label: "30 minutes", minutes: 30 },
  { label: "1 hour", minutes: 60 },
  { label: "5 hours", minutes: 5 * 60 },
  { label: "1 day", minutes: 24 * 60 },
  { label: "1 week", minutes: 7 * 24 * 60 },
];

/**
 * When a park ends, as the user reads it: the time alone today ("3:40 PM"),
 * "tomorrow 9:00 AM", the weekday and time within the week ("Tue 3:40 PM"),
 * else the date ("Jan 12").
 */
export function parkedUntilLabel(
  until: string,
  now: Date = new Date(),
  locale?: string,
): string {
  const end = new Date(until);
  const time = end.toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
  });
  const day = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(end) - day(now)) / 86_400_000);
  if (days <= 0) return time;
  if (days === 1) return `tomorrow ${time}`;
  if (days < 7) {
    return `${end.toLocaleDateString(locale, { weekday: "short" })} ${time}`;
  }
  return end.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

/**
 * A moment in epoch ms, read as `parkedUntilLabel` reads a park's end: the
 * time alone only when it is today, so a reset on Sunday morning is not read
 * as tomorrow's.
 */
export function clockWithDay(
  ms: number,
  now: number = Date.now(),
  locale?: string,
): string {
  return parkedUntilLabel(new Date(ms).toISOString(), new Date(now), locale);
}

/** What of a row a park changes. */
interface Parkable {
  parked: boolean;
  parkedUntil?: string | null;
}

/**
 * The row as the page draws it the moment the user parks or unparks it,
 * before helm answers: the answer can be seconds behind a busy page, and
 * the user took a row that did not move for a park that did not happen.
 */
export function parkedAhead<T extends Parkable>(
  session: T,
  parked: boolean,
  minutes?: number,
  now: number = Date.now(),
): T {
  return {
    ...session,
    parked,
    parkedUntil: parked && minutes
      ? new Date(now + minutes * 60_000).toISOString()
      : null,
  };
}

/**
 * After a park helm refused: the row with the park it had before, or null
 * when the row has moved on since the page drew it ahead (helm sent a row
 * of its own), which then stands.
 */
export function parkRolledBack<T extends Parkable>(
  current: T,
  ahead: Parkable,
  before: Parkable,
): T | null {
  if (
    current.parked !== ahead.parked ||
    (current.parkedUntil ?? null) !== (ahead.parkedUntil ?? null)
  ) return null;
  return {
    ...current,
    parked: before.parked,
    parkedUntil: before.parkedUntil ?? null,
  };
}
