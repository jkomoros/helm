import { assertEquals } from "@std/assert";
import { familyOf, type FamilySession } from "../src/client/family.ts";

let clock = 0;
function session(
  id: string,
  parentId: string | null = null,
  more: Partial<FamilySession> = {},
): FamilySession {
  return {
    id,
    title: id,
    parentId,
    archived: false,
    createdAt: new Date(++clock).toISOString(),
    ...more,
  };
}

function map(...all: FamilySession[]): Map<string, FamilySession> {
  return new Map(all.map((one) => [one.id, one]));
}

const ids = (list: FamilySession[]) => list.map((one) => one.id);

// root ─ a ─ a1
//      ├ b
//      ├ c (archived)
//      └ d
const tree = map(
  session("root"),
  session("a", "root"),
  session("b", "root"),
  session("c", "root", { archived: true }),
  session("d", "root"),
  session("a1", "a"),
  session("other"),
);

Deno.test("a root the user started, with nothing under it, has no strip", () => {
  assertEquals(familyOf("other", tree), null);
  assertEquals(familyOf("missing", tree), null);
});

Deno.test("a root shows its live children; archived ones are counted", () => {
  const family = familyOf("root", tree)!;
  assertEquals(family.ancestors, []);
  assertEquals(ids(family.children), ["a", "b", "d"]);
  assertEquals(ids(family.archivedChildren), ["c"]);
  assertEquals(family.siblings, []);
});

Deno.test("a child shows its parent, its siblings and its own children", () => {
  const family = familyOf("a", tree)!;
  assertEquals(ids(family.ancestors), ["root"]);
  assertEquals(ids(family.siblings), ["b", "d"]);
  assertEquals(family.archivedSiblings.length, 1);
  assertEquals(ids(family.children), ["a1"]);
});

Deno.test("a grandchild's breadcrumb runs root first", () => {
  const family = familyOf("a1", tree)!;
  assertEquals(ids(family.ancestors), ["root", "a"]);
  assertEquals(family.siblings, []);
  assertEquals(family.children, []);
});

Deno.test("archived ancestors stay in the breadcrumb", () => {
  // A live session under an archived parent: the real lineage is shown.
  const sessions = map(
    session("gone", null, { archived: true }),
    session("live", "gone"),
    session("sib", "gone"),
  );
  const family = familyOf("live", sessions)!;
  assertEquals(ids(family.ancestors), ["gone"]);
  assertEquals(family.ancestors[0].archived, true);
  assertEquals(ids(family.siblings), ["sib"]);
});

Deno.test("an adopted session is its heir's child, among the heir's", () => {
  // Adoption rewrites parentId (bus.adopt): the heir is the parent now.
  const sessions = map(
    session("old", null, { archived: true }),
    session("heir"),
    session("own", "heir"),
    session("adopted", "heir"),
  );
  const family = familyOf("adopted", sessions)!;
  assertEquals(ids(family.ancestors), ["heir"]);
  assertEquals(ids(family.siblings), ["own"]);
  assertEquals(familyOf("old", sessions), null);
});

Deno.test("a team's root has the team above it and its teammates beside", () => {
  const sessions = map(
    session("t1", null, { teamId: "T" }),
    session("t2", null, { teamId: "T" }),
    session("t3", null, { teamId: "T", archived: true }),
    session("t1child", "t1"),
    session("solo"),
  );
  const teams = [{ id: "T", title: "Night run" }];
  const family = familyOf("t1", sessions, teams)!;
  assertEquals(family.team, { id: "T", title: "Night run" });
  assertEquals(ids(family.siblings), ["t2"]);
  assertEquals(family.archivedSiblings.length, 1);
  assertEquals(ids(family.children), ["t1child"]);
  // Below a team's root, the team still heads the breadcrumb.
  const below = familyOf("t1child", sessions, teams)!;
  assertEquals(below.team?.title, "Night run");
  assertEquals(ids(below.ancestors), ["t1"]);
  // A team the page does not list (ended) is no parent.
  assertEquals(familyOf("solo", sessions, teams), null);
  assertEquals(familyOf("t1", sessions, [])?.team, null);
});

Deno.test("a parent the page does not have ends the walk, without siblings", () => {
  const sessions = map(session("x", "unknown"), session("y", "unknown"));
  assertEquals(familyOf("x", sessions), null);
});

Deno.test("a cycle in the data does not hang", () => {
  const sessions = map(session("p", "q"), session("q", "p"));
  const family = familyOf("p", sessions)!;
  assertEquals(ids(family.ancestors), ["q"]);
});
