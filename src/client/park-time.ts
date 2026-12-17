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
