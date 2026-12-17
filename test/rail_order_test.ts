import { assertEquals } from "@std/assert";
import {
  DEFAULT_VIEW,
  nextGroup,
  parseView,
  railSections,
  sortRows,
} from "../src/client/rail-order.ts";
import type { IntentionBucket } from "../src/client/intentions.ts";

interface Row {
  id: string;
  title: string;
  group: string;
  updatedAt: string;
  createdAt: string;
  parked?: boolean;
  bucket: IntentionBucket;
  kind?: "notes";
}

const at = (minute: number) =>
  new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

const row = (
  id: string,
  over: Partial<Row> & { updated: number; created: number },
): Row => ({
  id,
  title: over.title ?? id,
  group: over.group ?? "/code/app",
  updatedAt: at(over.updated),
  createdAt: at(over.created),
  parked: over.parked,
  bucket: over.bucket ?? "open",
});

const rows: Row[] = [
  row("a", { title: "Banana", updated: 5, created: 1, group: "/code/app" }),
  row("b", {
    title: "apple",
    updated: 9,
    created: 2,
    group: "/code/site",
    bucket: "moving",
  }),
  row("c", { title: "Cherry", updated: 7, created: 3, group: "/code/app" }),
  row("d", {
    title: "Date",
    updated: 8,
    created: 4,
    group: "/code/site",
    parked: true,
  }),
];

const ids = (list: Row[]) => list.map((each) => each.id);

Deno.test("a stored view is read field by field, the default where unknown", () => {
  assertEquals(parseView(null), DEFAULT_VIEW);
  assertEquals(parseView("not json"), DEFAULT_VIEW);
  assertEquals(parseView('{"group":"project"}'), {
    group: "project",
    sort: "recent",
  });
  assertEquals(parseView('{"group":"bogus","sort":"name"}'), {
    group: "state",
    sort: "name",
  });
});

Deno.test("the grouping key cycles state, project, none", () => {
  assertEquals(nextGroup("state"), "project");
  assertEquals(nextGroup("project"), "none");
  assertEquals(nextGroup("none"), "state");
});

Deno.test("each sort orders its rows, the parked last", () => {
  assertEquals(ids(sortRows(rows, "recent")), ["b", "c", "a", "d"]);
  assertEquals(ids(sortRows(rows, "name")), ["b", "a", "c", "d"]);
  assertEquals(ids(sortRows(rows, "created")), ["c", "b", "a", "d"]);
});

Deno.test("by state: the buckets in their order, each sorted", () => {
  const sections = railSections(
    rows,
    { group: "state", sort: "recent" },
    (each) => each.bucket,
  );
  assertEquals(sections.map((each) => each.label), ["Moving", "Open"]);
  assertEquals(ids(sections[1].rows), ["c", "a", "d"]);
  assertEquals(sections.every((each) => !each.named), true);
});

Deno.test("by project: a section per repository, which names its rows", () => {
  const recent = railSections(
    rows,
    { group: "project", sort: "recent" },
    (each) => each.bucket,
  );
  assertEquals(recent.map((each) => each.label), ["site", "app"]);
  assertEquals(recent.map((each) => each.title), ["/code/site", "/code/app"]);
  assertEquals(ids(recent[0].rows), ["b", "d"]);
  assertEquals(recent.every((each) => each.named), true);
  const byName = railSections(
    rows,
    { group: "project", sort: "name" },
    (each) => each.bucket,
  );
  assertEquals(byName.map((each) => each.label), ["app", "site"]);
  assertEquals(ids(byName[0].rows), ["a", "c"]);
});

Deno.test("none: one list with no heading", () => {
  const sections = railSections(
    rows,
    { group: "none", sort: "created" },
    (each) => each.bucket,
  );
  assertEquals(sections.length, 1);
  assertEquals(sections[0].label, null);
  assertEquals(ids(sections[0].rows), ["c", "b", "a", "d"]);
  assertEquals(
    railSections([], { group: "none", sort: "recent" }, () => "open"),
    [],
  );
});

Deno.test("those only waiting sink below those at work, above the parked", () => {
  const list: Row[] = [
    row("w", { updated: 9, created: 1, bucket: "moving" }),
    row("x", { updated: 5, created: 2, bucket: "moving" }),
    row("y", { updated: 7, created: 3, bucket: "moving" }),
    row("v", { updated: 3, created: 4, bucket: "moving" }),
    row("p", { updated: 8, created: 5, bucket: "moving", parked: true }),
  ];
  const waiting = (each: Row) => each.id === "w" || each.id === "v";
  assertEquals(ids(sortRows(list, "recent", waiting)), [
    "y",
    "x",
    "w",
    "v",
    "p",
  ]);
  for (const group of ["state", "project", "none"] as const) {
    const [section] = railSections(
      list,
      { group, sort: "recent" },
      (each) => each.bucket,
      waiting,
    );
    assertEquals(ids(section.rows), ["y", "x", "w", "v", "p"]);
  }
});

Deno.test("notes sessions gather under Ideas by state, and mark their project", () => {
  const notes: Row[] = [
    row("x", { updated: 9, created: 1, group: "/code/app" }),
    {
      ...row("n1", { updated: 3, created: 1, group: "/code/notes" }),
      kind: "notes",
    },
    {
      ...row("n2", { updated: 7, created: 2, group: "/code/notes" }),
      kind: "notes",
    },
  ];
  const byState = railSections(
    notes,
    { group: "state", sort: "recent" },
    (r) => r.bucket,
  );
  assertEquals(byState.map((s) => s.key), ["open", "ideas"]);
  assertEquals(byState[1].label, "Ideas");
  assertEquals(byState[1].notes, true);
  assertEquals(byState[1].rows.map((r) => r.id), ["n2", "n1"]);
  const byProject = railSections(
    notes,
    { group: "project", sort: "recent" },
    (r) => r.bucket,
  );
  assertEquals(
    byProject.map((s) => [s.label, s.notes ?? false]),
    [["app", false], ["notes", true]],
  );
  const flat = railSections(
    notes,
    { group: "none", sort: "recent" },
    (r) => r.bucket,
  );
  assertEquals(flat[0].rows.map((r) => r.id), ["x", "n2", "n1"]);
});
