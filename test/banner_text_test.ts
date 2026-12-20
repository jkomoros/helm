import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  checkoutText,
  cliText,
  failingTests,
  failureFixer,
  failureText,
  updateText,
} from "../src/shared/banner-text.ts";
import type { SessionRecord } from "../src/host/types.ts";
import type { UpdateFailure, UpdateStatus } from "../src/web/protocol.ts";

const base: UpdateStatus = {
  commit: "abc",
  problem: null,
  changes: ["Fix a thing", "Add a thing"],
  approved: false,
  waitingFor: [],
  canRestart: true,
};

Deno.test("the bubble names sessions mid-turn by provider", () => {
  const text = updateText({
    ...base,
    midTurn: { claude: 2, antigravity: 9 },
  });
  assert(text.about.some((line) => line.includes("(9 Antigravity, 2 Claude)")));
});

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
      { midTurn: { antigravity: 9, claude: 2 } },
      "Update ready · 11 sessions mid-turn",
    ],
    [
      { approved: true, whenIdle: true, midTurn: { claude: 1 } },
      "Holding new work · 1 still running",
    ],
    [
      {
        approved: true,
        whenIdle: true,
        midTurn: { claude: 2 },
        draining: ["A", "B"],
        stalled: true,
      },
      "Still not idle · 2 sessions running",
    ],
    [{ approved: true, whenIdle: true }, "Restarting…"],
    [
      { checking: true, approved: true, waitingFor: ["A"] },
      "Checking newer code",
    ],
    [{ canRestart: false }, "Restart helm to update"],
    [{ problem: "tests failed" }, "Update abc failed its checks"],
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

const DENO_TEST_OUTPUT = `deno task test failed
running 3 tests from ./test/a_test.ts
one ... ok
two ... FAILED (5ms)

 ERRORS 

two => ./test/a_test.ts:10:6
error: AssertionError: Values are not equal.

 FAILURES 

two => ./test/a_test.ts:10:6
three => ./test/b_test.ts:4:6

FAILED | 1 passed | 2 failed (1s)
`;

Deno.test("the failing tests come from the FAILURES section", () => {
  assertEquals(failingTests(DENO_TEST_OUTPUT), ["two", "three"]);
});

Deno.test("without FAILURES, the errors the checker printed", () => {
  assertEquals(
    failingTests(
      "deno task check failed\nTS2322 [ERROR]: Type 'a' is not 'b'.\n" +
        "    at file:///x.ts:1:1\nerror: Type checking failed.",
    ),
    ["TS2322 [ERROR]: Type 'a' is not 'b'.", "error: Type checking failed."],
  );
  assertEquals(failingTests("The new code exited in a trial start."), []);
});

const failure: UpdateFailure = {
  commit: "ccccccc1234",
  title: "Bigger buttons",
  problem: DENO_TEST_OUTPUT,
  at: Date.parse("2026-01-01T10:00:00Z"),
  fixer: "orch",
  running: "aaaaaaa9999",
};

const session = (
  id: string,
  extra: Partial<SessionRecord> = {},
): SessionRecord =>
  ({
    id,
    title: id,
    parentId: null,
    archived: false,
    createdAt: "2026-01-01T09:00:00Z",
    ...extra,
  }) as SessionRecord;

Deno.test("a failed update's fixer is the session handed it, or its first child since", () => {
  const orch = session("orch");
  assertEquals(failureFixer(failure, [orch])?.id, "orch");
  // Started before the failure: other work.
  const before = session("before", { parentId: "orch" });
  const first = session("first", {
    parentId: "orch",
    createdAt: "2026-01-01T10:01:00Z",
  });
  const later = session("later", {
    parentId: "orch",
    createdAt: "2026-01-01T10:05:00Z",
  });
  assertEquals(
    failureFixer(failure, [orch, later, before, first])?.id,
    "first",
  );
  // Archived, or never handed: nobody has it, and Fix it shows.
  assertEquals(failureFixer(failure, [{ ...orch, archived: true }]), null);
  assertEquals(failureFixer({ ...failure, fixer: null }, [orch]), null);
});

Deno.test("a failed update's bubble names the commit and what still runs", () => {
  const alone = failureText(failure, null);
  assert(alone.about[0].includes("“Bigger buttons” (ccccccc)"));
  assert(alone.about[1].includes("aaaaaaa"));
  assertEquals(alone.tests, ["two", "three"]);
  const offered = failureText(failure, "bbbbbbb5555");
  assertEquals(
    offered.about[1],
    "The running version is aaaaaaa; what passed (bbbbbbb) is still offered.",
  );
});

Deno.test("a CLI too old: the version, what is needed, and the binary helm runs", () => {
  const alert = {
    provider: "claude" as const,
    agent: "Claude Code",
    executable: "/home/alice/.local/bin/claude",
    resolved: "/home/alice/.local/share/claude/versions/2.1.353",
    version: "2.1.353",
    running: "2.1.207",
    required: "2.1.280",
    text: "Claude Code 2.1.207 does not support this model",
    sessions: 3,
    update: "claude update",
    updating: false,
  };
  const text = cliText(alert);
  assertEquals(
    text.label,
    "Claude Code 2.1.207 is too old: needs 2.1.280+ · 3 sessions paused",
  );
  const about = text.about.join(" ");
  assertStringIncludes(about, "/home/alice/.local/bin/claude");
  assertStringIncludes(about, "started before the binary changed");
  assertStringIncludes(about, "claude update");
  const none = cliText({ ...alert, provider: "claude", update: null });
  assertStringIncludes(none.about.join(" "), "the way it was installed");
});

Deno.test("a restart onto the running code says why, in its own words", () => {
  const restart: UpdateStatus = { ...base, changes: [], restart: "asked" };
  assertEquals(updateText(restart).label, "Restart helm?");
  assertEquals(
    updateText({ ...restart, midTurn: { claude: 2 } }).label,
    "Restart helm? · 2 sessions mid-turn",
  );
  const config = updateText({ ...restart, restart: "config" });
  assertEquals(config.label, "Config changed: restart to apply");
  assertStringIncludes(config.about[0], "helm.config.json");
  assertEquals(
    updateText({ ...restart, restart: "config", configError: "bad JSON" })
      .label,
    "Config changed, but would not load",
  );
  assertEquals(
    updateText({
      ...restart,
      approved: true,
      whenIdle: true,
      midTurn: { claude: 1 },
      draining: ["Busy"],
    }).label,
    "Holding new work · 1 still running",
  );
  assertEquals(
    updateText({ ...restart, approved: true, restarting: true }).label,
    "Restarting…",
  );
});
