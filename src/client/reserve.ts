/**
 * Reserve profiles, in the page's lists: most of the time they act as if
 * they were not there. Every list of accounts leaves them out, behind one
 * muted line at its foot that shows them, greyed, when asked. What a session
 * already runs on is never hidden from that session's own views.
 */

/** The ones to list as usual, and the reserve ones kept back. */
export interface ReserveSplit<T> {
  everyday: T[];
  reserve: T[];
}

/**
 * Splits a list into the items shown as usual and the reserve ones, each in
 * its own order. `keep` is shown as usual even when it is a reserve one: the
 * account a session already runs on.
 */
export function splitReserve<T>(
  items: readonly T[],
  isReserve: (item: T) => boolean,
  keep?: (item: T) => boolean,
): ReserveSplit<T> {
  const everyday: T[] = [];
  const reserve: T[] = [];
  for (const item of items) {
    if (isReserve(item) && !keep?.(item)) reserve.push(item);
    else everyday.push(item);
  }
  return { everyday, reserve };
}

/** What the reserve accounts are listed under. */
export function reserveHeading(count: number): string {
  return `Reserve accounts (${count})`;
}

/** The muted line that shows or hides the reserve accounts. */
export function reserveToggleLabel(count: number, showing: boolean): string {
  return `${reserveHeading(count)} ${showing ? "⌄" : "›"}`;
}

/** A select's value for its "Reserve accounts" line, never a profile's. */
export const RESERVE_TOGGLE = "\u0000reserve";
