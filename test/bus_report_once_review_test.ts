// Devil's-advocate review of `bus-report-once` (item 2: a report is given to
// the parent's agent once). Each test here failed on that branch because of
// the finding it names; the fix made them pass.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { rig, settle } from "./bus-rig.ts";

// Finding 1: `give` walks a snapshot of what the parent is owed. While it
// awaits the first delivery, a wait takes a later report in the snapshot
// (`#take` sees it neither delivered nor in `#giving`), and then `#give`
// delivers that same report again: it is acked, so counted, so not held.
Deno.test({
  name:
    "review: a report taken by a wait while an earlier one is on its way is not given again",
  fn: async () => {
    const { host, driver, start, spawn, finish, execute } = await rig({
      bus: { unattendedTurns: 2 },
    });
    const parent = await start();
    const a = await spawn(parent);
    const b = await spawn(parent);
    // The two briefs spent the family's turns: both reports are held.
    finish(a, "REPORT-A");
    finish(b, "REPORT-B");
    await settle();
    const toParent = (text: string) =>
      driver.calls.filter((c) =>
        c.id === parent && c.method === "prompt" &&
        c.input.text.includes(text)
      );
    assertEquals(toParent("REPORT-A"), []);
    assertEquals(toParent("REPORT-B"), []);
    // The user gives the allowance back; the provider is slow to take the
    // first report into the parent's running turn.
    let open!: () => void;
    const opened = new Promise<void>((resolve) => open = resolve);
    driver.gate = () => opened;
    const yes = await execute({ kind: "refill-bus-budget", sessionId: parent });
    assertEquals(yes.status, "succeeded");
    await settle();
    assertEquals(toParent("REPORT-A").length, 1);
    // Meanwhile the parent, in its turn, waits on B and takes its report.
    const wait = await driver.tool(parent, "wait_for_session", {
      sessionId: b,
    });
    assertStringIncludes(wait.text, "REPORT-B");
    open();
    driver.gate = null;
    await settle();
    // B's report reached the agent as the wait's result: it must not also
    // arrive as a message.
    assertEquals(toParent("REPORT-B"), []);
    await host.stop();
  },
});

// Finding 2: `#take` and the wait's answer read only the child's newest
// `helm.bus.turn`. A turn the user alone drove settles with no report, so a
// report still owed from the turn before (held while the family is parked)
// is neither taken nor named: the wait says the child has no report for the
// parent at all, which is false, and the doc says a held report is taken.
Deno.test({
  name:
    "review: a wait after a turn the user drove still takes the held report before it",
  fn: async () => {
    const { host, driver, start, spawn, finish, execute } = await rig({
      bus: { unattendedTurns: 1 },
    });
    const parent = await start();
    const child = await spawn(parent);
    // The brief spent the family's one turn: the report is held.
    finish(child, "HELD-REPORT");
    await settle();
    // The user types to the child; that turn is theirs and reports nothing.
    const typed = await execute({
      kind: "prompt",
      sessionId: child,
      text: "one more thing",
    });
    assertEquals(typed.status, "succeeded", JSON.stringify(typed));
    finish(child, "answered the user");
    await settle();
    const wait = await driver.tool(parent, "wait_for_session", {
      sessionId: child,
    });
    assert(!wait.text.includes("has no report for you"), wait.text);
    assertStringIncludes(wait.text, "HELD-REPORT");
    // Asked again, it is one already had, though the newest turn reported
    // nothing.
    const again = await driver.tool(parent, "wait_for_session", {
      sessionId: child,
    });
    assertStringIncludes(again.text, "already been given to you");
    assert(!again.text.includes("HELD-REPORT"), again.text);
    await host.stop();
  },
});
