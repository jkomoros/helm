// Archiving a session that has live sessions below it: the page asks, and
// the archive command carries the answer (`ArchiveCommand.family`). And the
// helm orchestrator is never archived, whoever asks.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { parseClientMessage } from "../src/web/protocol.ts";
import { cwd, rig, settle, status } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const session = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

/** A parent, a working child of it, and a grandchild of that child. */
async function family(r: Rig) {
  const parent = await r.start();
  const child = await r.spawn(parent);
  const grandchild = await r.spawn(child);
  r.finish(parent, "waiting on my child");
  await settle();
  return { parent, child, grandchild };
}

Deno.test("archiving it and all: every live session below is archived, and the receipt names them for Undo", async () => {
  const r = await rig();
  const { parent, child, grandchild } = await family(r);
  assertEquals(status(r.host, grandchild), "working");
  const receipt = await r.execute({
    kind: "archive",
    sessionId: parent,
    archived: true,
    family: "all",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(
    new Set(receipt.result?.archivedIds as string[]),
    new Set([parent, child, grandchild]),
  );
  for (const id of [parent, child, grandchild]) {
    assertEquals(session(r, id).archived, true, id);
  }
  // The family stays a family: Undo brings each back where it was.
  assertEquals(session(r, child).parentId, parent);
  for (const id of receipt.result?.archivedIds as string[]) {
    await r.execute({ kind: "archive", sessionId: id, archived: false });
  }
  for (const id of [parent, child, grandchild]) {
    assertEquals(session(r, id).archived, false, id);
  }
  await r.host.stop();
});

Deno.test("archiving just this one: its live children become the user's own and go on working", async () => {
  const r = await rig();
  const { parent, child, grandchild } = await family(r);
  r.driver.calls = [];
  const receipt = await r.execute({
    kind: "archive",
    sessionId: parent,
    archived: true,
    family: "only",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(receipt.result?.archivedIds, [parent]);
  await settle();
  assertEquals(session(r, parent).archived, true);
  // The child is the user's own now, not stopped; its own child stays its.
  assertEquals(session(r, child).archived, false);
  assertEquals(session(r, child).parentId, null);
  assertEquals(session(r, grandchild).parentId, child);
  assertEquals(status(r.host, child), "working");
  assertEquals(
    r.driver.calls.filter((c) => c.method === "cancel").map((c) => c.id),
    [],
  );
  // And the bus is open to it: nothing above it is archived.
  const listed = await r.driver.tool(child, "list_sessions", {});
  assertEquals(listed.isError, false, listed.text);
  await r.host.stop();
});

Deno.test("an archive with no family given puts the family at rest away, and makes work in hand the user's own", async () => {
  const r = await rig();
  const { parent, child, grandchild } = await family(r);
  // The child is at rest; the grandchild under it still works.
  r.finish(child, "handed out");
  await settle();
  const receipt = await r.execute({
    kind: "archive",
    sessionId: parent,
    archived: true,
  });
  assertEquals(receipt.status, "succeeded");
  assertEquals(receipt.result?.archivedIds, [parent]);
  // The topmost live session above the work is detached, with it.
  assertEquals(session(r, child).parentId, null);
  assertEquals(session(r, child).archived, false);
  assertEquals(session(r, grandchild).parentId, child);

  // With nothing in hand, the family is put away as before.
  const quiet = await family(r);
  // Bottom up: a report wakes the session above it.
  r.finish(quiet.grandchild, "done");
  await settle();
  r.finish(quiet.child, "done");
  await settle();
  await r.execute({ kind: "archive", sessionId: quiet.parent, archived: true });
  assertEquals(session(r, quiet.child).parentId, quiet.parent);
  assertEquals(session(r, quiet.child).archived, false);
  await r.host.stop();
});

/** A rig whose feedback starts the helm orchestrator. */
async function withOrchestrator() {
  const r = await rig({ helmDir: cwd });
  const receipt = await r.execute({ kind: "feedback", text: "bigger buttons" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const id = receipt.sessionId!;
  assertEquals(session(r, id).role, "orchestrator");
  return { r, id };
}

Deno.test("the helm orchestrator cannot be archived, from the page or over the bus", async () => {
  const { r, id } = await withOrchestrator();
  const refused = await r.execute({
    kind: "archive",
    sessionId: id,
    archived: true,
  });
  assertEquals(refused.status, "failed");
  assertEquals(refused.error?.code, "orchestrator");
  assertEquals(session(r, id).archived, false);
  // Nor with its family.
  const all = await r.execute({
    kind: "archive",
    sessionId: id,
    archived: true,
    family: "all",
  });
  assertEquals(all.error?.code, "orchestrator");
  // It does not ask to be archived, nor hand its work off.
  const ask = await r.driver.tool(id, "request_archive", { reason: "done" });
  assertEquals(ask.isError, true);
  assertStringIncludes(ask.text, "never archived");
  assertEquals(session(r, id).archiveRequest, null);
  const handoff = await r.driver.tool(id, "propose_handoff", {
    to: "any-session",
    reason: "it owns this",
  });
  assertEquals(handoff.isError, true);
  assertStringIncludes(handoff.text, "hands nothing off");
  await r.host.stop();
});

Deno.test("an orchestrator archived before this rule can be brought back", async () => {
  const { r, id } = await withOrchestrator();
  r.store.updateSession(id, { archived: true }, { touch: false });
  const receipt = await r.execute({
    kind: "archive",
    sessionId: id,
    archived: false,
  });
  assertEquals(receipt.status, "succeeded");
  assert(!session(r, id).archived);
  await r.host.stop();
});

Deno.test("the page's archive carries the family choice, and nothing else", () => {
  const parse = (command: Record<string, unknown>) =>
    parseClientMessage(
      JSON.stringify({
        type: "command",
        command: { id: "c1", kind: "archive", sessionId: "s1", ...command },
      }),
      "alice",
    ) as unknown as { command: Record<string, unknown> };
  assertEquals(
    parse({ archived: true, family: "all" }).command.family,
    "all",
  );
  assertEquals("family" in parse({ archived: true }).command, false);
  let threw = false;
  try {
    parse({ archived: true, family: "some" });
  } catch {
    threw = true;
  }
  assert(threw);
});
