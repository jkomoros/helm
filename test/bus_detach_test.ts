// Taking a bus child over: the user makes a session another one started a
// session of their own, as they can a provider's sub-agent.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { PROMOTED_KIND, type PromotedEvent } from "../src/host/types.ts";
import { rig, settle, status } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const session = (host: Rig["host"], id: string) =>
  host.listSessions().find((s) => s.id === id)!;

function given(driver: Rig["driver"], id: string): string[] {
  return driver.calls.flatMap((call) =>
    call.id === id && (call.method === "prompt") ? [call.input.text] : []
  );
}

Deno.test("a detached child has no parent, and the session that started it is told once", async () => {
  const { host, driver, start, spawn, finish, execute } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  finish(parent, "waiting on my child");
  await settle();
  driver.calls = [];
  const receipt = await execute({ kind: "detach-session", sessionId: child });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  await settle();
  assertEquals(session(host, child).parentId, null);
  // The same record a sub-agent made a session carries.
  const promoted = host.eventsAfter(child, 0).find((e) =>
    e.kind === PROMOTED_KIND
  )!.native as PromotedEvent;
  assertEquals(promoted.from.sessionId, parent);
  assertEquals(promoted.issuedBy, "alice");
  assertEquals(promoted.interrupted, false);
  // The parent, idle, is told in helm's words and no agent's.
  const told = given(driver, parent);
  assertEquals(told.length, 1);
  assert(/^\[helm bus [0-9a-f]{12}\] From helm/.test(told[0]));
  assertStringIncludes(told[0], "no longer your child");
  assertEquals(told[0].split("\n").length, 1);
  // The child, in its turn, is told it changed hands.
  const heard = given(driver, child);
  assertEquals(heard.length, 1);
  assertStringIncludes(heard[0], "you answer to the user directly");
  // It was not stopped.
  assertEquals(status(host, child), "working");
  assertEquals(driver.calls.filter((c) => c.method === "cancel"), []);
  await host.stop();
});

Deno.test("a detached child's later turns are reported to nobody", async () => {
  const { host, driver, start, spawn, finish, execute, kinds } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  finish(parent, "idle");
  await execute({ kind: "detach-session", sessionId: child });
  await settle();
  finish(parent, "understood");
  await settle();
  driver.calls = [];
  const before = kinds(parent).length;
  finish(child, "the part is done");
  await settle();
  await execute({ kind: "prompt", sessionId: child, text: "and now this" });
  finish(child, "that too");
  await settle();
  assertEquals(kinds(parent).length, before);
  assertEquals(given(driver, parent), []);
  assert(!kinds(child).includes("helm.bus.sent"));
  // The parent can no longer reach it, and is told why.
  for (
    const [tool, args] of [
      ["send_message", { to: child, text: "status?" }],
      ["wait_for_session", { sessionId: child }],
      ["stop_session", { sessionId: child }],
    ] as const
  ) {
    const refused = await driver.tool(parent, tool, args);
    assertEquals(refused.isError, true, tool);
  }
  // Nor is it stopped with the parent's family.
  await execute({ kind: "prompt", sessionId: child, text: "keep going" });
  driver.calls = [];
  await execute({ kind: "interrupt", sessionId: parent });
  await settle();
  assertEquals(
    driver.calls.filter((c) => c.method === "cancel" && c.id === child),
    [],
  );
  await host.stop();
});

Deno.test("a parent waiting on a child that is detached stops waiting, and is not told twice", async () => {
  const { host, driver, start, spawn, finish, execute } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  const waiting = driver.tool(parent, "wait_for_session", { sessionId: child });
  await settle();
  driver.calls = [];
  await execute({ kind: "detach-session", sessionId: child });
  const outcome = await waiting;
  assertEquals(outcome.isError, false, outcome.text);
  assertStringIncludes(outcome.text, "no longer your child");
  await settle();
  // The wait's result was the telling; nothing follows it, nor when the
  // child ends its own turn.
  assertEquals(given(driver, parent), []);
  finish(child, "done, for the user");
  await settle();
  assertEquals(given(driver, parent), []);
  await host.stop();
});

Deno.test("what a parent sent and the child had not had is never given once it is detached", async () => {
  const { host, driver, start, spawn, finish, execute } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  finish(child, "first part done");
  await settle();
  // The user is driving the child's turn, so the parent's message is held.
  await execute({ kind: "prompt", sessionId: child, text: "do it my way" });
  const sent = await driver.tool(parent, "send_message", {
    to: child,
    text: "drop everything",
  });
  assertEquals(sent.isError, false, sent.text);
  await settle();
  assert(
    !given(driver, child).some((text) => text.includes("drop everything")),
  );
  driver.calls = [];
  await execute({ kind: "detach-session", sessionId: child });
  await settle();
  finish(child, "done my way");
  await settle();
  assert(
    !given(driver, child).some((text) => text.includes("drop everything")),
  );
  // Its own children's reports still reach it.
  const grandchild = await spawn(child);
  finish(grandchild, "below is done");
  await settle();
  assert(given(driver, child).some((text) => text.includes("below is done")));
  await host.stop();
});

Deno.test("only the user detaches, and only a session another one started", async () => {
  const { host, start, spawn, execute } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  const byAgent = await execute({
    kind: "detach-session",
    sessionId: child,
    issuedBy: `session:${parent}`,
  });
  assertEquals(byAgent.status, "failed");
  assertEquals(session(host, child).parentId, parent);
  const root = await execute({ kind: "detach-session", sessionId: parent });
  assertEquals(root.status, "failed");
  await host.stop();
});
