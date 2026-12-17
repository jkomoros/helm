/**
 * How the sidebar groups and sorts its top-level rows: by where each
 * intention stands (Moving / Open / …), by project (repository), or in one
 * list; and within each group by recent activity, name or when made. A view
 * preference kept per browser, not a config flag. Needs you, the pinned
 * sessions and the archived are outside this: they are listed as ever.
 */

import { parkedLast } from "./attention.ts";
import { BUCKET_LABEL, type IntentionBucket } from "./intentions.ts";

export type RailGroup = "state" | "project" | "none";
export type RailSort = "recent" | "name" | "created";

export interface RailView {
  group: RailGroup;
  sort: RailSort;
}

export const RAIL_GROUPS: readonly RailGroup[] = ["state", "project", "none"];
export const RAIL_SORTS: readonly RailSort[] = ["recent", "name", "created"];

export const GROUP_LABEL: Record<RailGroup, string> = {
  state: "By state",
  project: "By project",
  none: "No groups",
};

export const SORT_LABEL: Record<RailSort, string> = {
  recent: "Recent activity",
  name: "Name",
  created: "Created",
};

/** Short words for the control's own face. */
export const GROUP_SHORT: Record<RailGroup, string> = {
  state: "State",
  project: "Project",
  none: "Flat",
};

export const SORT_SHORT: Record<RailSort, string> = {
  recent: "Recent",
  name: "Name",
  created: "Created",
};

export const DEFAULT_VIEW: RailView = { group: "state", sort: "recent" };

const KEY = "helm.rail-view";

/** Reads a stored view, falling back field by field to the default. */
export function parseView(raw: string | null): RailView {
  try {
    const value = raw ? JSON.parse(raw) : null;
    return {
      group: RAIL_GROUPS.includes(value?.group)
        ? value.group
        : DEFAULT_VIEW.group,
      sort: RAIL_SORTS.includes(value?.sort) ? value.sort : DEFAULT_VIEW.sort,
    };
  } catch {
    return { ...DEFAULT_VIEW };
  }
}

/** This browser's view. */
export function loadView(): RailView {
  try {
    return parseView(localStorage.getItem(KEY));
  } catch {
    return { ...DEFAULT_VIEW };
  }
}

export function saveView(view: RailView): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(view));
  } catch {
    // Storage refused: the view lasts as long as the page.
  }
}

/** The grouping after `group`, for the key that cycles them. */
export function nextGroup(group: RailGroup): RailGroup {
  return RAIL_GROUPS[(RAIL_GROUPS.indexOf(group) + 1) % RAIL_GROUPS.length];
}

interface Sortable {
  id: string;
  title: string;
  updatedAt: string;
  createdAt: string;
  parked?: boolean;
}

/** Sessions in a sort's order, the parked last whatever the sort. */
export function sortRows<T extends Sortable>(
  rows: readonly T[],
  sort: RailSort,
): T[] {
  const compare = (a: T, b: T): number =>
    sort === "name"
      ? a.title.localeCompare(b.title, undefined, {
        sensitivity: "base",
        numeric: true,
      }) || b.updatedAt.localeCompare(a.updatedAt)
      : sort === "created"
      ? b.createdAt.localeCompare(a.createdAt)
      : b.updatedAt.localeCompare(a.updatedAt);
  return parkedLast(
    [...rows].sort((a, b) => compare(a, b) || a.id.localeCompare(b.id)),
  );
}

export interface RailSection<T> {
  /** Stable, for the section's class and keyed rendering. */
  key: string;
  /** The heading; none for the one flat list. */
  label: string | null;
  /** A tooltip for the heading: a project's whole path. */
  title?: string;
  /** Whether the rows in it already say which repository they are in. */
  named: boolean;
  rows: T[];
}

function baseName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

const BUCKET_ORDER: IntentionBucket[] = ["moving", "open", "stalled", "done"];

/**
 * The sidebar's top-level rows (not Needs you, pinned or archived) as
 * sections, for a view. `bucketOf` says where a row's intention stands.
 */
export function railSections<T extends Sortable & { group: string }>(
  rows: readonly T[],
  view: RailView,
  bucketOf: (row: T) => IntentionBucket,
): RailSection<T>[] {
  if (view.group === "none") {
    return rows.length > 0
      ? [{
        key: "all",
        label: null,
        named: false,
        rows: sortRows(rows, view.sort),
      }]
      : [];
  }
  if (view.group === "project") {
    const byGroup = new Map<string, T[]>();
    for (const row of rows) {
      byGroup.set(row.group, [...(byGroup.get(row.group) ?? []), row]);
    }
    const sections = [...byGroup].map(([group, list]) => ({
      key: `project:${group}`,
      label: baseName(group),
      title: group,
      named: true,
      rows: sortRows(list, view.sort),
    }));
    // Projects in the same order as their rows: the most recent project
    // first, by name A to Z, or the newest made first.
    const field = view.sort === "created" ? "createdAt" : "updatedAt";
    return sections.sort((a, b) =>
      (view.sort === "name"
        ? a.label.localeCompare(b.label, undefined, { sensitivity: "base" })
        : latest(b.rows, field).localeCompare(latest(a.rows, field))) ||
      a.key.localeCompare(b.key)
    );
  }
  const buckets = new Map<IntentionBucket, T[]>();
  for (const row of rows) {
    const bucket = bucketOf(row);
    buckets.set(bucket, [...(buckets.get(bucket) ?? []), row]);
  }
  return BUCKET_ORDER.filter((each) => buckets.has(each)).map((each) => ({
    key: each,
    label: BUCKET_LABEL[each],
    named: false,
    rows: sortRows(buckets.get(each)!, view.sort),
  }));
}

function latest(
  rows: readonly Sortable[],
  field: "updatedAt" | "createdAt",
): string {
  return rows.reduce((max, row) => row[field] > max ? row[field] : max, "");
}
