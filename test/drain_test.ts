/**
 * Draining for an Update when idle (docs/deploy-dir.md, "Draining"): no turn
 * starts by itself while the restart waits, and what is held is given after
 * it, or at once when the update is called off.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { rig, settle, status } from "./bus-rig.ts";
import type { AgentHost } from "../src/host/host.ts";

const held = (host: AgentHost, id: string) =>
  host.listSessions().find((s) => s.id === id)!.held;

const prompted = (
  calls: { method: string; id?: string }[],
  id: string,
) => calls.some((call) => call.method === "prompt" && call.id === id);

Deno.test("a bus message to an idle session is held while draining, and given when it is called off", async () => {
  const { host, driver, start, spawn, finish } = await rig();
  const parent = await start();
  const child = await spawn(parent);
  finish(child, "done");
  await settle();
  assertEquals(status(host, child), "idle");
  host.setDraining(true);
  driver.calls = [];
  const sent = await driver.tool(parent, "send_message", {
    to: child,
    text: "one more thing",
  });
  assertEquals(sent.isError, false, sent.text);
  assertStringIncludes(sent.text, "about to restart onto an update");
  await settle();
  assert(!prompted(driver.calls, child), "held while draining");
  assertEquals(status(host, child), "idle");
  // Its row says it is held, and why, rather than a bare Idle.
  assertEquals(held(host, child), "draining");
  // A message into a running turn starts no new work: it goes through.
  const up = await driver.tool(child, "send_message", {
    to: "parent",
    text: "a note",
  });
  assertEquals(up.isError, false, up.text);
  // Called off: what was held is given at once.
  host.setDraining(false);
  await settle();
  assert(prompted(driver.calls, child), "given once the drain ends");
  assertEquals(status(host, child), "working");
  assertEquals(held(host, child), undefined);
  await host.stop();
});

Deno.test("a new child's brief is held while draining, and given after a restart", async () => {
  const first = await rig();
  const parent = await first.start();
  first.host.setDraining(true);
  const child = await first.spawn(parent);
  await settle();
  assert(
    !first.driver.calls.some((call) =>
      (call.method === "prompt" || call.method === "startSession") &&
      call.id === child
    ),
    "the brief is held",
  );
  assertEquals(status(first.host, child), "idle");
  assertEquals(held(first.host, child), "draining");
  await first.host.stop();
  // The next start is not draining: it gives what is owed.
  const second = await rig({ store: first.store });
  await settle();
  assert(
    second.driver.calls.some((call) =>
      (call.method === "prompt" || call.method === "startSession") &&
      call.id === child
    ),
    "given after the restart",
  );
  assertEquals(held(second.host, child), undefined);
  await second.host.stop();
});
