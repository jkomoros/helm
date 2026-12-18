import { assertEquals } from "@std/assert";
import {
  isRouteKey,
  localMatches,
  routeChoices,
  type Routed,
} from "../src/client/quick-route-model.ts";
import type { SessionRecord } from "../src/host/types.ts";

const press = (over: Partial<Parameters<typeof isRouteKey>[0]>) => ({
  key: "",
  code: "",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

Deno.test("⌘J and ⌘N open the quick router on a Mac", () => {
  assertEquals(isRouteKey(press({ key: "j", metaKey: true }), true), true);
  assertEquals(isRouteKey(press({ key: "n", metaKey: true }), true), true);
  // A layout whose J key types something else still has the key.
  assertEquals(
    isRouteKey(press({ key: "о", code: "KeyJ", metaKey: true }), true),
    true,
  );
  assertEquals(isRouteKey(press({ key: "j" }), true), false);
  assertEquals(
    isRouteKey(press({ key: "n", metaKey: true, shiftKey: true }), true),
    false,
  );
  assertEquals(isRouteKey(press({ key: "j", ctrlKey: true }), true), false);
});

Deno.test("Ctrl-J opens it off a Mac, and Ctrl-N stays the browser's", () => {
  assertEquals(isRouteKey(press({ key: "j", ctrlKey: true }), false), true);
  assertEquals(isRouteKey(press({ key: "n", ctrlKey: true }), false), false);
  assertEquals(isRouteKey(press({ key: "j", metaKey: true }), false), false);
});

const routed = (over: Partial<Routed>): Routed => ({
  text: "the build broke",
  via: "agent",
  why: null,
  picks: [],
  proposed: null,
  ...over,
});

Deno.test("an answer with sessions offers each, then a new one", () => {
  assertEquals(
    routeChoices(routed({
      picks: [
        { sessionId: "a", reason: "it owns CI" },
        { sessionId: "b", reason: "" },
      ],
    })),
    [
      { kind: "send", sessionId: "a", reason: "it owns CI" },
      { kind: "send", sessionId: "b", reason: "" },
      { kind: "new" },
    ],
  );
});

Deno.test("an answer with no session offers to start or to edit", () => {
  assertEquals(
    routeChoices(routed({
      proposed: { cwd: "~/Code/app", title: "Fix CI", reason: "new work" },
    })),
    [{ kind: "start" }, { kind: "edit" }],
  );
});

const NOW = Date.parse("2026-03-10T12:00:00Z");

function session(
  id: string,
  title: string,
  fields: Partial<SessionRecord> = {},
): SessionRecord {
  return {
    id,
    title,
    cwd: "/home/alice/Code/app",
    repoRoot: "/home/alice/Code/app",
    groupRoot: null,
    role: null,
    archived: false,
    status: "idle",
    updatedAt: "2026-03-10T10:00:00Z",
    ...fields,
  } as SessionRecord;
}

const ci = session("ci", "Fix the flaky CI build", {
  updatedAt: "2026-03-10T11:00:00Z",
});
const login = session("login", "Login page redesign", {
  phase: { goal: "A calmer sign-in form" } as SessionRecord["phase"],
});
const site = session("site", "Blog post draft", {
  cwd: "/home/alice/Code/site",
  repoRoot: "/home/alice/Code/site",
});
const claims = session("claims", "Login claims", { role: "claims" });
const all = [ci, login, site, claims];
const ids = (found: SessionRecord[]) => found.map((each) => each.id);

Deno.test("a few words match sessions as the switcher does", () => {
  assertEquals(ids(localMatches("login", all, NOW)), ["login"]);
  assertEquals(ids(localMatches("calmer", all, NOW)), ["login"]);
  assertEquals(ids(localMatches("site", all, NOW)), ["site"]);
});

Deno.test("a sentence of news matches by shared words", () => {
  assertEquals(
    ids(localMatches("the build on main broke again, flaky as ever", all, NOW)),
    ["ci"],
  );
});

Deno.test("nothing typed, a link alone, or no word in common: no matches", () => {
  assertEquals(localMatches("", all, NOW), []);
  assertEquals(localMatches("   ", all, NOW), []);
  assertEquals(
    localMatches("https://github.com/acme/app/pull/12", all, NOW),
    [],
  );
  assertEquals(localMatches("quarterly taxes", all, NOW), []);
});

Deno.test("helm's own agents are never matched", () => {
  assertEquals(ids(localMatches("claims", all, NOW)), []);
});
