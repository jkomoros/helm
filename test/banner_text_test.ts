import { assert, assertEquals } from "@std/assert";
import { checkoutText, updateText } from "../src/client/banner-text.ts";
import type { UpdateStatus } from "../src/web/protocol.ts";

const base: UpdateStatus = {
  commit: "abc",
  problem: null,
  changes: ["Fix a thing", "Add a thing"],
  approved: false,
  waitingFor: [],
  canRestart: true,
};

Deno.test("each update state has a short label, the rest in the bubble", () => {
  const cases: [Partial<UpdateStatus>, string][] = [
    [{}, "Update ready"],
    [{ waitingFor: ["A", "B"] }, "Update ready"],
    [{ approved: true, waitingFor: ["A"] }, "Update after 1 sub-agent"],
    [
      { approved: true, waitingFor: ["A", "B"] },
      "Update after 2 sub-agents",
    ],
    [{ approved: true }, "Restarting…"],
    [{ approved: true, now: true, waitingFor: ["A"] }, "Restarting…"],
    [
      { approved: true, now: true, restarting: true, waitingFor: ["A"] },
      "Restarting…",
    ],
    [
      { checking: true, approved: true, now: true, waitingFor: ["A"] },
      "Restarting after the check",
    ],
    [{ checking: true }, "Checking newer code"],
    [
      { checking: true, approved: true, waitingFor: ["A"] },
      "Checking newer code",
    ],
    [{ canRestart: false }, "Restart helm to update"],
    [{ problem: "tests failed" }, "Update failed its checks"],
    [
      { dirty: true, problem: "M a.ts" },
      "Update blocked: checkout has changes",
    ],
  ];
  for (const [change, label] of cases) {
    const text = updateText({ ...base, ...change });
    assertEquals(text.label, label);
    assert(text.label.length <= 40, text.label);
  }
});

Deno.test("the bubble keeps what the old banner said", () => {
  const ready = updateText({ ...base, waitingFor: ["Copy buttons"] });
  assert(
    ready.about.join(" ").includes("once the orchestrator's sub-agent lands"),
  );
  assert(ready.about.join(" ").includes("“Copy buttons”"));
  assert(ready.about.join(" ").includes("Other sessions continue after it"));
  assertEquals(ready.list, base.changes);

  const now = updateText({ ...base, waitingFor: [] });
  assert(now.about[0].includes("restarts helm now"));

  const waits = updateText({ ...base, approved: true, waitingFor: ["A"] });
  assert(waits.about.join(" ").includes("Now restarts it at once"));

  const pressed = updateText({
    ...base,
    approved: true,
    now: true,
    waitingFor: ["A"],
  });
  assert(pressed.about[0].includes("restarts at once, stopping “A”"));

  const failed = updateText({ ...base, problem: "one\ntwo" });
  assertEquals(failed.list, ["one", "two"]);
  assert(failed.about[0].includes("stays on this version"));
});

Deno.test("the checkout banner puts who, where and the files in the bubble", () => {
  const text = checkoutText({
    dir: "/x",
    branch: "feature",
    home: "main",
    files: [
      { path: "a.ts", status: " M", sessionId: "s1" },
      { path: "b.ts", status: "??", sessionId: null },
    ],
    sessions: [{ id: "s1", title: "Work" }],
  }, true);
  assertEquals(text.label, "Checkout has stray changes");
  const about = text.about.join(" ");
  assert(about.includes("on feature, not main"));
  assert(about.includes("From “Work”"));
  assert(about.includes("An update waits"));
  assert(about.includes("Nothing is discarded"));
  assertEquals(text.list, ["M a.ts (Work)", "?? b.ts"]);
  assertEquals(text.listHeading, "2 files");

  const home = checkoutText({
    dir: "/x",
    branch: "main",
    home: "main",
    files: [],
    sessions: [],
  }, false);
  assert(!home.about.join(" ").includes("not main"));
  assert(!home.about.join(" ").includes("update"));
});
