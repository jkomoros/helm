import { assert, assertEquals } from "@std/assert";
import {
  isSwitchKey,
  moveSelection,
  rankSessions,
  type Switchable,
} from "../src/client/switch-rank.ts";
import { keycapText } from "../src/client/shortcuts.ts";

let clock = 0;
const session = (
  id: string,
  title: string,
  over: Partial<Switchable> = {},
): Switchable => ({
  id,
  title,
  cwd: "/code/helm",
  repoRoot: "/code/helm",
  updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString(),
  archived: false,
  parentId: null,
  ...over,
});

const ids = (hits: { session: Switchable }[]) => hits.map((h) => h.session.id);

Deno.test("an empty query lists live sessions, most lately active first", () => {
  const sessions = [
    session("a", "Alpha"),
    session("b", "Beta"),
    session("c", "Gone", { archived: true }),
  ];
  assertEquals(ids(rankSessions(sessions, "", false)), ["b", "a"]);
});

Deno.test("exact, then prefix, then word start, then anywhere; ties by activity", () => {
  const sessions = [
    session("inside", "Rerunner"),
    session("word", "Fix the run loop"),
    session("prefix", "Runtime check"),
    session("exact", "run"),
    session("prefix2", "Run the tests"),
  ];
  assertEquals(ids(rankSessions(sessions, "Run", false)), [
    "exact",
    "prefix2",
    "prefix",
    "word",
    "inside",
  ]);
});

Deno.test("every word must match, across title, directory, repo and goal", () => {
  const sessions = [
    session("a", "Fix sidebar", { cwd: "/code/worktrees/helm/cmdk" }),
    session("b", "Fix sidebar", {
      repoRoot: "/code/other",
      cwd: "/code/other",
    }),
    session("c", "Unrelated", { phase: { goal: "A quick switcher" } }),
  ];
  assertEquals(ids(rankSessions(sessions, "fix cmdk", false)), ["a"]);
  assertEquals(ids(rankSessions(sessions, "  SWITCHER ", false)), ["c"]);
  assertEquals(ids(rankSessions(sessions, "other", false)), ["b"]);
  assertEquals(ids(rankSessions(sessions, "nothing like it", false)), []);
});

Deno.test("archived sessions show only once settled, below every live one", () => {
  const sessions = [
    session("old", "deploy", { archived: true }),
    session("kid", "deploy child", { archived: false, parentId: "old" }),
    session("live", "Something about deploy"),
  ];
  // A live session an archived one started is live, not put away with it.
  assertEquals(ids(rankSessions(sessions, "deploy", false)), ["kid", "live"]);
  const all = rankSessions(sessions, "deploy", true);
  // The exact title match is archived, so it still comes after the live.
  assertEquals(ids(all), ["kid", "live", "old"]);
  assertEquals(all.map((h) => h.archived), [false, false, true]);
});

Deno.test("a parent loop does not hang", () => {
  const sessions = [
    session("a", "A", { parentId: "b" }),
    session("b", "B", { parentId: "a" }),
  ];
  assertEquals(rankSessions(sessions, "", true).length, 2);
});

Deno.test("the list is capped", () => {
  const sessions = Array.from({ length: 80 }, (_, i) => session(`s${i}`, "x"));
  assertEquals(rankSessions(sessions, "x", true).length, 50);
});

Deno.test("⌘K on a Mac, Ctrl-K elsewhere, nothing else", () => {
  const press = (over: Partial<Parameters<typeof isSwitchKey>[0]>) => ({
    key: "k",
    code: "KeyK",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  });
  assert(isSwitchKey(press({ metaKey: true }), true));
  assert(!isSwitchKey(press({ ctrlKey: true }), true));
  assert(isSwitchKey(press({ ctrlKey: true }), false));
  assert(!isSwitchKey(press({ metaKey: true }), false));
  assert(!isSwitchKey(press({}), true));
  assert(!isSwitchKey(press({ metaKey: true, shiftKey: true }), true));
  assert(!isSwitchKey(press({ metaKey: true, key: "j", code: "KeyJ" }), true));
  // Another layout: the key at K's place.
  assert(isSwitchKey(press({ metaKey: true, key: "л" }), true));
});

Deno.test("selection wraps round", () => {
  assertEquals(moveSelection(0, -1, 3), 2);
  assertEquals(moveSelection(2, 1, 3), 0);
  assertEquals(moveSelection(0, 1, 0), -1);
});

Deno.test("help shows the switcher's chord as ⌘K", () => {
  assertEquals(keycapText("switch", true), "⌘K");
  assertEquals(keycapText("switch", false), "CtrlK");
});
