import { assert, assertEquals } from "@std/assert";
import { DEFAULT_COORDINATOR_CONFIG } from "../src/host/coordinator.ts";
import { Store } from "../src/host/store.ts";
import { claudeEvents } from "./fake-driver.ts";
import { rig } from "./bus-rig.ts";

const coordinator = { ...DEFAULT_COORDINATOR_CONFIG, hotBurn: 1000 };

async function settle() {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
}

type Rig = Awaited<ReturnType<typeof rig>>;

const reasons = (r: Rig, id: string) =>
  r.host.eventsAfter(id, 0).filter((e) => e.kind === "helm.prompt").map((e) =>
    (e.native as { origin: { reason?: string } }).origin.reason
  );

/** A child spends, and the judge calls it wasteful twice: throttled. */
async function throttled(r: Rig, root: string, child: string) {
  for (
    const [input, reason] of [[1200, "Looping."], [2400, "Still."]] as const
  ) {
    r.driver.emit(
      child,
      claudeEvents.call("x", {
        input,
        cacheRead: 0,
        cacheWrite: 0,
      }),
    );
    await settle();
    const judge = r.host.listSessions().filter((s) =>
      s.role === "claims" && s.title.startsWith("Coordinator:")
    ).sort((a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3))).at(-1)!;
    r.driver.emit(
      judge.id,
      claudeEvents.result(JSON.stringify({ verdict: "wasteful", reason })),
    );
    await settle();
  }
  assertEquals(
    r.host.listSessions().find((s) => s.id === root)!.burn?.throttled,
    true,
  );
}

Deno.test("a child's spend counts to its root; the throttle stops and holds the family", async () => {
  const r = await rig({ coordinator });
  const root = await r.start();
  const child = await r.spawn(root);
  await throttled(r, root, child);
  // Both were stopped.
  assert(r.kinds(child).includes("helm.interrupt"));
  assert(r.kinds(root).includes("helm.interrupt"));
  r.finish(child, "stopped");
  r.finish(root, "stopped");
  await settle();
  // The child's report is held, and a spawn is refused.
  assert(!r.kinds(root).includes("helm.bus.delivered"));
  const spawn = await r.driver.tool(root, "spawn_session", { prompt: "more" });
  assertEquals(spawn.isError, true);

  // Lifted: each stopped session is told to carry on.
  await r.execute({ kind: "refill-bus-budget", sessionId: root });
  await settle();
  assertEquals(
    reasons(r, child).filter((x) => x === "coordinator-release").length,
    1,
  );
  assertEquals(
    reasons(r, root).filter((x) => x === "coordinator-release").length,
    1,
  );
  // The child's "carry on" turn is owed to its parent as a report.
  r.finish(child, "finished the part");
  await settle();
  assert(r.kinds(root).includes("helm.bus.delivered"));
  await r.host.stop();
});

Deno.test("a session the throttle stopped is not resumed after a restart", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store, coordinator, resume: true });
  const root = await before.start();
  const child = await before.spawn(root);
  await throttled(before, root, child);
  // Stopped, but its turn had not ended when helm stopped.
  assertEquals(store.session(child)!.status, "working");
  await before.host.stop();
  const after = await rig({ store, coordinator, resume: true });
  await settle();
  assertEquals(store.session(child)!.status, "idle");
  assert(!after.kinds(child).includes("helm.resumed"));
  assertEquals(
    after.host.listSessions().find((s) => s.id === root)!.burn?.throttled,
    true,
  );
  await after.host.stop();
});
