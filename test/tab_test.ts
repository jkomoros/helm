import { assert, assertEquals } from "@std/assert";
import { dockLabel, heldIcon, tabTitle } from "../src/client/tab.ts";

Deno.test("the tab title says what is open and how much waits", () => {
  assertEquals(tabTitle({ kind: "list" }, 0), "helm");
  assertEquals(tabTitle({ kind: "list" }, 3), "(3) helm");
  assertEquals(tabTitle({ kind: "new" }, 0), "New session · helm");
  assertEquals(
    tabTitle({ kind: "session", title: "Fix scroll" }, 2),
    "(2) Fix scroll · helm",
  );
  const long = tabTitle({ kind: "session", title: "x".repeat(100) }, 0);
  assertEquals(long, `${"x".repeat(39)}… · helm`);
  assertEquals(
    tabTitle({ kind: "session", title: "  a\n b " }, 0),
    "a b · helm",
  );
});

Deno.test("the held icon is the icon with a dot", () => {
  const icon = heldIcon('<svg viewBox="0 0 32 32"><g/></svg>\n');
  assert(icon.startsWith('<svg viewBox="0 0 32 32"><g/><circle'));
  assert(icon.endsWith("</svg>"));
});

Deno.test("the Dock's pill counts what waits, and is gone at none", () => {
  assertEquals(dockLabel(0), "");
  assertEquals(dockLabel(-1), "");
  assertEquals(dockLabel(1), "1");
  assertEquals(dockLabel(99), "99");
  assertEquals(dockLabel(140), "99+");
});
