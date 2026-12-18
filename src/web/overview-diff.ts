/**
 * The change from one overview to the next, as the server sends it to a page
 * that already holds the first.
 *
 * Why: an orchestrator's overview is about 40 KB (mostly member reports and
 * mark text), and it changed on most of that session's events, so the page
 * was sent the whole of it several times a second while only a status line or
 * one member's report had moved (docs/perf.md, "Send the page less").
 *
 * The diff is shallow and generic, so it needs no change when the overview
 * grows a field: a top-level field that changed is sent whole, unless it is a
 * list whose items carry a unique key (`id`, `sessionId`, `seq` or `label`),
 * in which case only the new order and the items that changed are sent. A
 * page that cannot apply a diff (it lacks the base) asks for the whole
 * overview again; nothing is lost but bytes.
 */

/** A list sent as its order of keys and only the items that changed. */
export interface ListDiff {
  /** The field of each item that keys it. */
  key: string;
  /** Every item's key, in the new order. */
  order: string[];
  /** The items that are new or changed, by key. */
  items: Record<string, unknown>;
}

export interface OverviewDiff {
  /** Top-level fields set whole. */
  set?: Record<string, unknown>;
  /** Top-level lists patched item by item. */
  lists?: Record<string, ListDiff>;
  /** Top-level fields that are gone. */
  removed?: string[];
}

type Json = Record<string, unknown>;

const KEY_FIELDS = ["id", "sessionId", "seq", "label"];

const same = (a: unknown, b: unknown) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/** The field that keys every item of each list uniquely, if one does. */
function keyOf(lists: unknown[][]): string | null {
  for (const field of KEY_FIELDS) {
    const unique = lists.every((list) => {
      const seen = new Set<string>();
      for (const item of list) {
        if (!item || typeof item !== "object") return false;
        const value = (item as Json)[field];
        if (typeof value !== "string" && typeof value !== "number") {
          return false;
        }
        const key = String(value);
        if (seen.has(key)) return false;
        seen.add(key);
      }
      return true;
    });
    if (unique) return field;
  }
  return null;
}

/** What turns `before` into `after`; null when they are the same. */
export function diffOverview(
  before: object,
  after: object,
): OverviewDiff | null {
  const old = before as Json;
  const now = after as Json;
  const diff: OverviewDiff = {};
  for (const [field, value] of Object.entries(now)) {
    if (value === undefined) continue;
    const was = old[field];
    if (same(was, value)) continue;
    if (Array.isArray(value) && Array.isArray(was)) {
      const key = keyOf([was, value]);
      if (key) {
        const previous = new Map(
          was.map((item) => [String((item as Json)[key]), item]),
        );
        const items: Record<string, unknown> = {};
        const order = value.map((item) => {
          const id = String((item as Json)[key]);
          if (!same(previous.get(id), item)) items[id] = item;
          return id;
        });
        (diff.lists ??= {})[field] = { key, order, items };
        continue;
      }
    }
    (diff.set ??= {})[field] = value;
  }
  for (const [field, value] of Object.entries(old)) {
    if (value !== undefined && now[field] === undefined) {
      (diff.removed ??= []).push(field);
    }
  }
  return diff.set || diff.lists || diff.removed ? diff : null;
}

/**
 * `before` with `diff` applied, as a new object; items that did not change
 * are the same objects as before. Throws when `before` is not the overview
 * the diff was made from.
 */
export function patchOverview<T extends object>(
  before: T,
  diff: OverviewDiff,
): T {
  const next: Json = { ...before as Json };
  for (const field of diff.removed ?? []) delete next[field];
  Object.assign(next, diff.set ?? {});
  for (const [field, list] of Object.entries(diff.lists ?? {})) {
    const was = next[field];
    if (!Array.isArray(was)) throw new Error(`no list ${field} to patch`);
    const previous = new Map(
      was.map((item) => [String((item as Json)[list.key]), item]),
    );
    next[field] = list.order.map((id) => {
      if (Object.hasOwn(list.items, id)) return list.items[id];
      if (!previous.has(id)) throw new Error(`no ${field} item ${id}`);
      return previous.get(id);
    });
  }
  return next as T;
}
