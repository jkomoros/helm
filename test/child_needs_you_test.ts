import { assertEquals } from "@std/assert";
import { rig, settle } from "./bus-rig.ts";

const asks = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!.asks;

Deno.test("a child's marked pitch waits on the user, once, until they decide it", async () => {
  const r = await rig();
  const parent = await r.start();
  r.finish(parent, "Started a child.");
  await settle();
  const child = await r.spawn(parent);
  await settle();
  await r.driver.tool(child, "mark_message", { label: "pitch" });
  r.finish(child, "The pitch.\n\nShould I build it now, or hold it?");
  await settle();
  // The report starts the parent's turn; it ends without relaying it.
  r.finish(parent, "Noted the child's pitch.");
  await settle();
  assertEquals(asks(r, child), true);
  assertEquals(asks(r, parent), false);
  // Words alone do not decide it: it waits on its card still.
  await r.execute({ kind: "prompt", sessionId: child, text: "build it" });
  await settle();
  assertEquals(asks(r, child), true);
  const mark = r.host.sessionOverview(child)!.marks.find((each) =>
    each.label === "pitch"
  )!;
  await r.execute({
    kind: "decide",
    sessionId: child,
    mark: mark.seq,
    verdict: "approve",
  });
  await settle();
  assertEquals(asks(r, child), false);
  await r.host.stop();
});

Deno.test("a child's question waits on the user once its parent has stopped working", async () => {
  const r = await rig();
  const parent = await r.start();
  r.finish(parent, "Started a child.");
  await settle();
  const child = await r.spawn(parent);
  await settle();
  r.finish(child, "Done the part. Should I also do the other part?");
  await settle();
  // The report runs the parent's turn: the question is its parent's first.
  assertEquals(
    r.host.listSessions().find((s) => s.id === parent)!.status,
    "working",
  );
  assertEquals(asks(r, child), false);
  r.finish(parent, "The child is done.");
  await settle();
  assertEquals(asks(r, child), true);
  assertEquals(asks(r, parent), false);
  await r.execute({ kind: "prompt", sessionId: child, text: "yes" });
  await settle();
  assertEquals(asks(r, child), false);
  await r.host.stop();
});
