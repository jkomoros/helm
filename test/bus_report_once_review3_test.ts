// Third devil's-advocate pass over `bus-report-once` (head 13e77c4). Each
// test here fails on that head because of the finding it names, and is
// marked `ignore` so the suite still passes.
import { assertEquals } from "@std/assert";
import { Store } from "../src/host/store.ts";
import { claudeEvents } from "./fake-driver.ts";
import { rig, settle } from "./bus-rig.ts";

// Finding 6: `#owed` gives a taken report again after a restart only if it
// is in `again`. But `again` is read back from the end of the log to the
// agent's last `assistant` event, and the agent's call to wait_for_session
// is itself an `assistant` event (a tool_use), logged before the wait takes
// anything. A report held before that call (parked, say) is older than the
// call, so it is never in `again`. If helm stops after the wait took it and
// before the tool's result was logged, the ledger says it was had, it is
// not owed, and nothing gives it again: the agent never had it.
Deno.test({
  name:
    "review: a held report a wait took is given again when a restart cuts the wait off",
  fn: async () => {
    const store = new Store(":memory:");
    const before = await rig({ store, bus: { unattendedTurns: 1 } });
    const parent = await before.start();
    const child = await before.spawn(parent);
    // The brief spent the family's one turn: the report is held.
    before.finish(child, "TAKEN-REPORT");
    await settle();
    // The parent's agent calls wait_for_session, as Claude logs it.
    before.driver.emit(
      parent,
      claudeEvents.toolUse("mcp__helm__wait_for_session", "toolu_wait", {
        sessionId: child,
      }),
    );
    const wait = await before.driver.tool(parent, "wait_for_session", {
      sessionId: child,
    });
    assertEquals(wait.text.includes("TAKEN-REPORT"), true, wait.text);
    // helm stops before the tool's result reaches the provider's log.
    await before.host.stop();

    const after = await rig({ store, resume: true });
    await settle();
    const given = after.driver.calls.filter((c) =>
      c.id === parent && JSON.stringify(c).includes("TAKEN-REPORT")
    ).length;
    // The agent never read the wait's result: it must be given again.
    assertEquals(given, 1);
    await after.host.stop();
  },
});
