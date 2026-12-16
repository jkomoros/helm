// Second devil's-advocate pass over `bus-report-once` (head 9a54961). Each
// test here failed on that head because of the finding it names; the fix
// made them pass.
import { assert, assertEquals } from "@std/assert";
import { rig, settle, status } from "./bus-rig.ts";

// Finding 3: `#take` waits on a delivery in flight, and then takes what is
// owed, without asking whether the turn that called it is still running.
// `#wait` throws when the caller's turn ends while it blocks on a live
// child ("cancelled"); `#take`'s await has no such check. If the user stops
// the parent while it waits, and the delivery then fails, the wait marks
// the report delivered (via "wait") into a tool call whose turn is over:
// the agent never reads it, and no flush gives it again, since the ledger
// says it was had. It is given zero times.
Deno.test({
  name:
    "review: a report a wait takes after the caller's turn has ended is still given",
  fn: async () => {
    const { host, driver, start, spawn, finish, execute, store } = await rig();
    const parent = await start();
    const child = await spawn(parent);
    let fail!: (error: Error) => void;
    const failing = new Promise<void>((_, reject) => fail = reject);
    driver.gate = () => failing;
    finish(child, "LOST-REPORT");
    await settle();
    // The report is on its way into the parent's turn; the parent waits.
    const keep = setTimeout(() => {}, 10_000);
    const waiting = driver.tool(parent, "wait_for_session", {
      sessionId: child,
      timeoutSeconds: 5,
    });
    await settle();
    driver.gate = null;
    // The user stops the parent; its turn is over.
    const stopped = await execute({ kind: "interrupt", sessionId: parent });
    assertEquals(stopped.status, "succeeded", JSON.stringify(stopped));
    // Its provider ends the turn.
    finish(parent, "stopped");
    await settle();
    assert(status(host, parent) !== "working", status(host, parent));
    // Only then does the delivery fail.
    fail(new Error("the provider could not take it"));
    const result = await waiting;
    // The wait takes nothing into a tool call whose turn has ended.
    assert(result.isError, result.text);
    assert(!result.text.includes("LOST-REPORT"), result.text);
    clearTimeout(keep);
    await settle();
    // The agent never read that wait's result: the report must still be
    // owed, or have been given as a message.
    // The user starts the parent's next turn, which flushes what it owes.
    await execute({ kind: "prompt", sessionId: parent, text: "go on" });
    await settle();
    // The first try, which failed, does not count.
    const given = driver.calls.filter((c) =>
      c.id === parent && c.method === "prompt" &&
      JSON.stringify(c).includes("LOST-REPORT")
    ).length > 1;
    const owed = store.undeliveredBus(parent).some((e) =>
      JSON.stringify(e.native).includes("LOST-REPORT")
    );
    assert(given || owed, "the report was marked had, and never given");
    await host.stop();
  },
});

// Finding 4: a wait that makes a fresh report while an older report of the
// same child is still on its way, and runs out of time on it, returns the
// fresh one as "its final message" and says nothing of the older one, which
// then arrives as a message after it. The parent reads the child's newest
// word first and its stale one last, as if it were the newest; the doc and
// `#take` promise reports oldest first.
Deno.test({
  name:
    "review: a fresh report a wait makes does not overtake an older one still on its way",
  fn: async () => {
    const { host, driver, start, spawn, finish, clock } = await rig();
    const parent = await start();
    const child = await spawn(parent);
    // Deliveries to the parent are slow; to the child, quick.
    let open!: () => void;
    const opened = new Promise<void>((resolve) => open = resolve);
    driver.gate = () =>
      driver.calls.at(-1)?.id === parent ? opened : Promise.resolve();
    finish(child, "OLD-REPORT");
    await settle();
    // The parent sets the child going again, and waits on it.
    clock.now += 61_000;
    const sent = await driver.tool(parent, "send_message", {
      to: child,
      text: "once more",
    });
    assertEquals(sent.isError, false, sent.text);
    await settle();
    assertEquals(status(host, child), "working");
    const keep = setTimeout(() => {}, 10_000);
    const waiting = driver.tool(parent, "wait_for_session", {
      sessionId: child,
      timeoutSeconds: 1,
    });
    await settle();
    finish(child, "NEW-REPORT");
    const wait = await waiting;
    clearTimeout(keep);
    open();
    driver.gate = null;
    await settle();
    // Read in the order the parent's agent got them.
    const seen = [
      ...driver.calls.filter((c) => c.id === parent && c.method === "prompt")
        .map((c) => JSON.stringify(c)),
    ];
    const oldAt = seen.findIndex((t) => t.includes("OLD-REPORT"));
    assert(oldAt >= 0);
    // OLD-REPORT reached the agent only after the wait's result gave it
    // NEW-REPORT, and the wait said nothing of it.
    assert(
      wait.text.includes("OLD-REPORT") ||
        !wait.text.includes("NEW-REPORT"),
      wait.text,
    );
    await host.stop();
  },
});

// Finding 5: `give` skips an item a wait has taken only if it is not in
// `again`. After a restart, `again` holds every report given or owed since
// the parent last spoke, so an owed report is in it too, and is exempt from
// the check. While an earlier one is being given again, a wait in the
// resumed turn takes the owed report; `give` then reaches it, skips the
// check, and gives it as a message as well. Finding 1, on the restart path.
Deno.test({
  name:
    "review: after a restart, a report a wait takes while the re-give runs is not given again",
  fn: async () => {
    const { Store } = await import("../src/host/store.ts");
    const store = new Store(":memory:");
    const before = await rig({ store, bus: { unattendedTurns: 3 } });
    const parent = await before.start();
    const a = await before.spawn(parent);
    const b = await before.spawn(parent);
    // A's report reaches the parent's turn and spends the last turn; B's is
    // held. The parent says nothing more before helm stops.
    before.finish(a, "REPORT-A");
    await settle();
    before.finish(b, "REPORT-B");
    await settle();
    const toParent = (d: typeof before.driver, text: string) =>
      d.calls.filter((c) =>
        c.id === parent && c.method === "prompt" &&
        JSON.stringify(c).includes(text)
      );
    assertEquals(toParent(before.driver, "REPORT-A").length, 1);
    assertEquals(toParent(before.driver, "REPORT-B"), []);
    await before.host.stop();

    // A slow provider holds the repeat of A's report.
    let open!: () => void;
    const opened = new Promise<void>((resolve) => open = resolve);
    const slowA = (d: typeof before.driver) => () =>
      JSON.stringify(d.calls.at(-1)).includes("REPORT-A")
        ? opened
        : Promise.resolve();
    const after = await rig({ store, resume: true });
    after.driver.gate = slowA(after.driver);
    await settle();
    // A's report is being given again; B's, owed, waits behind it.
    assertEquals(toParent(after.driver, "REPORT-A").length, 1);
    // The resumed parent waits on B and takes its report.
    await settle();
    const wait = await after.driver.tool(parent, "wait_for_session", {
      sessionId: b,
    });
    open();
    after.driver.gate = null;
    await settle();
    const viaMessage = toParent(after.driver, "REPORT-B").length;
    // B's report reached the agent once: as the wait's result, or as a
    // message, not both.
    assertEquals(
      (wait.text.includes("REPORT-B") ? 1 : 0) + viaMessage,
      1,
      wait.text,
    );
    await after.host.stop();
  },
});
