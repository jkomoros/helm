import { assertEquals } from "@std/assert";
import {
  isRouteKey,
  routeChoices,
  type Routed,
} from "../src/client/quick-route-model.ts";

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
