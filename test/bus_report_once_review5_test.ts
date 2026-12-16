// Fifth devil's-advocate pass over `bus-report-once` (head 5748464), on
// `Bus.#waitCall`. Each test here failed on that head because of the
// finding it names; naming no call when more than one could be it fixed it.
import { assertEquals, assertStringIncludes } from "@std/assert";
import { Store } from "../src/host/store.ts";
import { claudeEvents } from "./fake-driver.ts";
import { rig, settle } from "./bus-rig.ts";

// Finding 10: `#waitCall` ties a take to the newest unanswered, unclaimed
// wait call on the child. Two waits on one child made in one step run in
// the order they were called, so the first to run, which takes the report,
// is tied to the second call's id, and the second, which takes nothing, to
// the first's. When only the second call's result is logged before helm
// stops, the report counts as read though the result that carried it
// never reached the log: it is given zero times. (A wait that times out
// takes no id, so one beside it with a longer wait can be tied to the
// timed-out call the same way.)
Deno.test({
  name:
    "review: of two waits on one child in one step, the report is tied to the call that took it",
  fn: async () => {
    const store = new Store(":memory:");
    const before = await rig({ store, bus: { unattendedTurns: 1 } });
    const parent = await before.start();
    const child = await before.spawn(parent);
    // The brief spent the family's one turn: the report is held.
    before.finish(child, "THE-REPORT");
    await settle();
    for (const id of ["toolu_1", "toolu_2"]) {
      before.driver.emit(
        parent,
        claudeEvents.toolUse("mcp__helm__wait_for_session", id, {
          sessionId: child,
        }),
      );
    }
    // The first call runs first and takes the report; the second has none.
    const first = await before.driver.tool(parent, "wait_for_session", {
      sessionId: child,
    });
    assertStringIncludes(first.text, "THE-REPORT");
    const second = await before.driver.tool(parent, "wait_for_session", {
      sessionId: child,
    });
    assertStringIncludes(second.text, "already been given to you");
    // Only the second call's result reaches the log; then helm stops.
    before.driver.emit(parent, claudeEvents.toolResult("toolu_2", "none"));
    await before.host.stop();

    const after = await rig({ store, resume: true });
    await settle();
    const given = after.driver.calls.filter((c) =>
      c.id === parent && JSON.stringify(c).includes("THE-REPORT")
    ).length;
    // toolu_1's result, which carried it, was never logged.
    assertEquals(given, 1);
    await after.host.stop();
  },
});

Deno.test("review: a wait beside one that timed out is not tied to the timed-out call", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store, bus: { unattendedTurns: 2 } });
  const parent = await before.start();
  const child = await before.spawn(parent);
  for (const id of ["toolu_long", "toolu_short"]) {
    before.driver.emit(
      parent,
      claudeEvents.toolUse("mcp__helm__wait_for_session", id, {
        sessionId: child,
      }),
    );
  }
  // The short wait runs out of time; the child still works.
  const keep = setTimeout(() => {}, 5000);
  const short = await before.driver.tool(parent, "wait_for_session", {
    sessionId: child,
    timeoutSeconds: 1,
  });
  clearTimeout(keep);
  assertStringIncludes(short.text, "is still");
  // The long one takes the report when the child ends its turn.
  const long = before.driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  await settle();
  before.finish(child, "THE-REPORT");
  assertStringIncludes((await long).text, "THE-REPORT");
  // Only the timed-out call's result reaches the log; then helm stops.
  before.driver.emit(parent, claudeEvents.toolResult("toolu_short", "late"));
  await before.host.stop();

  const after = await rig({ store, resume: true });
  await settle();
  assertEquals(
    after.driver.calls.filter((c) =>
      c.id === parent && JSON.stringify(c).includes("THE-REPORT")
    ).length,
    1,
  );
  await after.host.stop();
});
