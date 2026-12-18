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

/**
 * Says of a row that it only waits on something outside (CI, a merge, a
 * time): it has a wait, and neither it nor anything below it is working.
 */
export type WaitingOnly<T> = (row: T) => boolean;

/**
 * Sessions in a sort's order, whatever the sort: those at work first, then
 * those that only wait on something outside, then the parked.
 */
export function sortRows<T extends Sortable>(
  rows: readonly T[],
  sort: RailSort,
  waitingOnly: WaitingOnly<T> = () => false,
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
  const sorted = parkedLast(
    [...rows].sort((a, b) => compare(a, b) || a.id.localeCompare(b.id)),
  );
  const waits = (row: T) => !row.parked && waitingOnly(row);
  return [...sorted.filter((row) => !waits(row)), ...sorted.filter(waits)]
    .sort((a, b) => Number(!!a.parked) - Number(!!b.parked));
}

export interface RailSection<T> {
  /** Stable, for the section's class and keyed rendering. */
  key: string;
  /** Its rows are notes and ideas, not code: drawn with the Ideas mark. */
  notes?: boolean;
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

/** The heading of the section that gathers notes sessions by state. */
export const IDEAS_LABEL = "Ideas";

/**
 * The sidebar's top-level rows (not Needs you, pinned or archived) as
 * sections, for a view. `bucketOf` says where a row's intention stands;
 * `waitingOnly` sinks those that only wait below those at work.
 */
export function railSections<
  T extends Sortable & { group: string; kind?: "notes" | "question" },
>(
  rows: readonly T[],
  view: RailView,
  bucketOf: (row: T) => IntentionBucket,
  waitingOnly: WaitingOnly<T> = () => false,
): RailSection<T>[] {
  if (view.group === "none") {
    return rows.length > 0
      ? [{
        key: "all",
        label: null,
        named: false,
        rows: sortRows(rows, view.sort, waitingOnly),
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
      ...(list.every((row) => row.kind === "notes") ? { notes: true } : {}),
      rows: sortRows(list, view.sort, waitingOnly),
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
  // Notes and ideas are not work moving to land: they have a section of
  // their own, below the work's.
  const ideas = rows.filter((row) => row.kind === "notes");
  const buckets = new Map<IntentionBucket, T[]>();
  for (const row of rows) {
    if (row.kind === "notes") continue;
    const bucket = bucketOf(row);
    buckets.set(bucket, [...(buckets.get(bucket) ?? []), row]);
  }
  const sections: RailSection<T>[] = BUCKET_ORDER.filter((each) =>
    buckets.has(each)
  ).map((each) => ({
    key: each,
    label: BUCKET_LABEL[each],
    named: false,
    rows: sortRows(buckets.get(each)!, view.sort, waitingOnly),
  }));
  if (ideas.length > 0) {
    sections.push({
      key: "ideas",
      label: IDEAS_LABEL,
      named: false,
      notes: true,
      rows: sortRows(ideas, view.sort, waitingOnly),
    });
  }
  return sections;
}

function latest(
  rows: readonly Sortable[],
  field: "updatedAt" | "createdAt",
): string {
  return rows.reduce((max, row) => row[field] > max ? row[field] : max, "");
}
