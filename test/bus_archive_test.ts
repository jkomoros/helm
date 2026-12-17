// A session asks to be archived: its parent may do it for the user, if the
// session is done and clean, and otherwise the user is offered a button.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type {
  ArchivedEvent,
  ArchiveRequestEvent,
  ProviderId,
} from "../src/host/types.ts";
import { cwd, rig, settle } from "./bus-rig.ts";
import { codexEvents } from "./fake-driver.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const session = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

/** The steps of a session's archive request, as its log has them. */
const steps = (r: Rig, id: string) =>
  r.host.eventsAfter(id, 0)
    .filter((e) => e.kind === "helm.archive.request")
    .map((e) => (e.native as ArchiveRequestEvent).action);

const archivedEvents = (r: Rig, id: string) =>
  r.host.eventsAfter(id, 0)
    .filter((e) => e.kind === "helm.archived")
    .map((e) => e.native as ArchivedEvent);

/** A parent, idle, and a child of it that asked to be archived and finished. */
async function asked(r: Rig, reason = "the fix is merged") {
  const parent = await r.start();
  const child = await r.spawn(parent);
  r.finish(parent, "waiting on my child");
  const outcome = await r.driver.tool(child, "request_archive", { reason });
  assertEquals(outcome.isError, false, outcome.text);
  assertStringIncludes(outcome.text, "your parent");
  return { parent, child };
}

Deno.test("a session the user started asks, and the user is offered it once its turn ends", async () => {
  const r = await rig();
  const id = await r.start();
  const outcome = await r.driver.tool(id, "request_archive", {
    reason: "all landed\nand pushed",
  });
  assertEquals(outcome.isError, false, outcome.text);
  assertStringIncludes(outcome.text, "the user is offered a button");
  const request = session(r, id).archiveRequest!;
  assertEquals([request.to, request.reason], ["user", "all landed and pushed"]);
  r.finish(id, "done");
  await settle();
  assertEquals(session(r, id).archiveRequest?.to, "user");
  // The user archives it: the request is closed, and the log says it was asked.
  const receipt = await r.execute({
    kind: "archive",
    sessionId: id,
    archived: true,
  });
  assertEquals(receipt.status, "succeeded");
  assertEquals(session(r, id).archived, true);
  assertEquals(session(r, id).archiveRequest, null);
  assertEquals(steps(r, id), ["requested"]);
  assertEquals(archivedEvents(r, id), [
    { archived: true, issuedBy: "alice", requested: true },
  ]);
  // Asked again once archived, it is told so.
  const again = await r.driver.tool(id, "request_archive", { reason: "x" });
  assertEquals(again.isError, true);
  assertStringIncludes(again.text, "archived already");
  // Unarchiving is logged too.
  await r.execute({ kind: "archive", sessionId: id, archived: false });
  assertEquals(archivedEvents(r, id).at(-1), {
    archived: false,
    issuedBy: "alice",
    requested: false,
  });
  await r.host.stop();
});

Deno.test("the user may turn a request down, and the log keeps both", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "request_archive", { reason: "done" });
  r.finish(id, "done");
  const receipt = await r.execute({
    kind: "dismiss-archive-request",
    sessionId: id,
  });
  assertEquals(receipt.status, "succeeded");
  assertEquals(session(r, id).archiveRequest, null);
  assertEquals(session(r, id).archived, false);
  assertEquals(steps(r, id), ["requested", "dismissed"]);
  await r.host.stop();
});

Deno.test("a child's request reaches its parent with its report, and the parent archives it", async () => {
  const r = await rig();
  const { parent, child } = await asked(r);
  r.driver.calls = [];
  r.finish(child, "the part is done");
  await settle();
  const woke = r.driver.calls.find((c) => c.id === parent)!;
  assert(woke.method === "prompt");
  assertStringIncludes(woke.input.text, "the part is done");
  assertStringIncludes(woke.input.text, "asked to be archived");
  assertStringIncludes(woke.input.text, "    > the fix is merged");
  assertEquals(session(r, child).archiveRequest?.to, "parent");
  const outcome = await r.driver.tool(parent, "archive_child", {
    sessionId: child,
  });
  assertEquals(outcome.isError, false, outcome.text);
  assertStringIncludes(outcome.text, "as it asked");
  assertEquals(session(r, child).archived, true);
  assertEquals(session(r, child).archiveRequest, null);
  assertEquals(archivedEvents(r, child), [
    { archived: true, issuedBy: `session:${parent}`, requested: true },
  ]);
  // The parent's turn ending changes nothing more.
  r.finish(parent, "archived it");
  await settle();
  assertEquals(steps(r, child), ["requested"]);
  await r.host.stop();
});

Deno.test("a request the parent leaves falls to the user when the parent's turn ends", async () => {
  const r = await rig();
  const { parent, child } = await asked(r);
  r.finish(child, "the part is done");
  await settle();
  assertEquals(session(r, child).archiveRequest?.to, "parent");
  r.finish(parent, "I will keep it a while");
  await settle();
  assertEquals(session(r, child).archiveRequest?.to, "user");
  assertEquals(steps(r, child), ["requested", "to-user"]);
  await r.host.stop();
});

Deno.test("a parent waiting on its child is told of the request in the wait's result", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  const waiting = r.driver.tool(parent, "wait_for_session", {
    sessionId: child,
  });
  await settle();
  await r.driver.tool(child, "request_archive", { reason: "nothing left" });
  r.finish(child, "finished");
  const outcome = await waiting;
  assertStringIncludes(outcome.text, "finished");
  assertStringIncludes(outcome.text, "asked to be archived");
  assertStringIncludes(outcome.text, "    > nothing left");
  // Still the parent's, until its turn ends.
  assertEquals(session(r, child).archiveRequest?.to, "parent");
  r.finish(parent, "left it");
  await settle();
  assertEquals(session(r, child).archiveRequest?.to, "user");
  await r.host.stop();
});

Deno.test("a request stands through a follow-up turn", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "request_archive", { reason: "all landed" });
  r.finish(id, "wrap-up");
  await settle();
  // The user asks a clarifying question; the agent answers it.
  await r.execute({ kind: "prompt", sessionId: id, text: "why that way?" });
  assertEquals(session(r, id).status, "working");
  assertEquals(session(r, id).archiveRequest?.reason, "all landed");
  r.finish(id, "because");
  await settle();
  assertEquals(session(r, id).archiveRequest?.to, "user");
  assertEquals(steps(r, id), ["requested"]);
  await r.host.stop();
});

Deno.test("agents are told to ask as soon as the user stands them down, and to say so", async () => {
  const r = await rig();
  const id = await r.start();
  const start = r.driver.calls.find((call) =>
    call.method === "startSession" && call.id === id
  );
  assert(start?.method === "startSession");
  const prompt = start.input.instructions!;
  assertStringIncludes(prompt, "stand down");
  assertStringIncludes(prompt, "a chat that\n  wrote no code too");
  const tool = r.driver.tools.get(id)!.find((each) =>
    each.name === "request_archive"
  )!;
  assertStringIncludes(tool.description, "stand down");
  const outcome = await r.driver.tool(id, "request_archive", {
    reason: "the user stood it down",
  });
  assertStringIncludes(outcome.text, "say in your closing words");
  await r.host.stop();
});

Deno.test("the agent withdraws its request when it takes on new work", async () => {
  const r = await rig();
  const { parent, child } = await asked(r);
  r.finish(child, "the part is done");
  await settle();
  await r.driver.tool(parent, "send_message", {
    to: child,
    text: "one more thing",
  });
  await settle();
  assertEquals(session(r, child).status, "working");
  // A new turn alone leaves it standing.
  assertEquals(session(r, child).archiveRequest?.to, "parent");
  const outcome = await r.driver.tool(child, "request_archive", {
    withdraw: true,
  });
  assertEquals(outcome.isError, false, outcome.text);
  assertStringIncludes(outcome.text, "Withdrawn");
  assertEquals(session(r, child).archiveRequest, null);
  assertEquals(steps(r, child), ["requested", "withdrawn"]);
  // Withdrawn twice: nothing to withdraw, and nothing logged.
  const again = await r.driver.tool(child, "request_archive", {
    withdraw: true,
  });
  assertStringIncludes(again.text, "nothing to withdraw");
  assertEquals(steps(r, child), ["requested", "withdrawn"]);
  // Without withdraw, a reason is still needed.
  const bare = await r.driver.tool(child, "request_archive", {});
  assertEquals(bare.isError, true);
  await r.host.stop();
});

Deno.test("a turn the user alone drove gives the request to the user", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  r.finish(parent, "idle");
  r.finish(child, "first report");
  await settle();
  r.finish(parent, "noted");
  await r.execute({ kind: "prompt", sessionId: child, text: "wrap up" });
  await r.driver.tool(child, "request_archive", { reason: "wrapped up" });
  r.finish(child, "wrapped");
  await settle();
  assertEquals(session(r, child).archiveRequest?.to, "user");
  assertEquals(steps(r, child), ["requested", "to-user"]);
  await r.host.stop();
});

Deno.test("a child taken over by the user takes its request with it", async () => {
  const r = await rig();
  const { child } = await asked(r);
  await r.execute({ kind: "detach-session", sessionId: child });
  assertEquals(session(r, child).archiveRequest?.to, "user");
  await r.host.stop();
});

Deno.test("archive_child refuses what is not the caller's child", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  const other = await r.start("other work");
  for (
    const [caller, target] of [
      [other, child],
      [child, parent],
      [parent, parent],
      [parent, "no-such-session"],
    ]
  ) {
    const outcome = await r.driver.tool(caller, "archive_child", {
      sessionId: target,
    });
    assertEquals(outcome.isError, true, `${caller} → ${target}`);
    assertStringIncludes(outcome.text, "is not one of your children");
  }
  assertEquals(
    r.host.listSessions().filter((s) => s.archived).map((s) => s.id),
    [],
  );
  await r.host.stop();
});

Deno.test("archive_child refuses a child that is not done, and its request falls to the user", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  // Still working.
  let outcome = await r.driver.tool(parent, "archive_child", {
    sessionId: child,
  });
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "Refused:");
  assertStringIncludes(outcome.text, "is still working");
  // Waiting on the user for a permission.
  const held = r.driver.ask(child, "Bash", { command: "ls" });
  await settle();
  outcome = await r.driver.tool(parent, "archive_child", { sessionId: child });
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "is still waiting");
  const [act] = r.host.pendingHeldActs();
  await r.execute({
    kind: "answer-held-act",
    sessionId: child,
    heldActId: act.id,
    digest: act.digest,
    decision: "deny",
  });
  await held.catch(() => {});
  // A sub-agent of its own still at work.
  const grandchild = await r.spawn(child);
  await r.driver.tool(child, "request_archive", { reason: "done here" });
  r.finish(child, "done here");
  await settle();
  assertEquals(session(r, grandchild).status, "working");
  outcome = await r.driver.tool(parent, "archive_child", { sessionId: child });
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "has a sub-agent");
  assertStringIncludes(outcome.text, "now the user's to answer");
  assertEquals(session(r, child).archived, false);
  assertEquals(session(r, child).archiveRequest?.to, "user");
  await r.host.stop();
});

Deno.test("archive_child refuses a child whose worktree holds uncommitted work", async () => {
  const dirty = new Set<string>();
  const r = await rig({
    worktreeChanges: (dir) =>
      dirty.has(dir) ? { root: dir, files: ["src/app.ts", "notes.md"] } : null,
  });
  const parent = await r.start();
  const child = await r.spawn(parent);
  dirty.add(session(r, child).cwd);
  const asking = await r.driver.tool(child, "request_archive", {
    reason: "done",
  });
  assertStringIncludes(asking.text, "2 uncommitted file(s)");
  r.finish(child, "done");
  await settle();
  const outcome = await r.driver.tool(parent, "archive_child", {
    sessionId: child,
  });
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "2 uncommitted file(s)");
  assertStringIncludes(outcome.text, "src/app.ts");
  assertEquals(session(r, child).archived, false);
  assertEquals(session(r, child).archiveRequest?.to, "user");
  // Committed (or removed), it is archived.
  dirty.clear();
  const again = await r.driver.tool(parent, "archive_child", {
    sessionId: child,
  });
  assertEquals(again.isError, false, again.text);
  assertEquals(session(r, child).archived, true);
  await r.host.stop();
});

Deno.test("a parent in plan mode archives nothing", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  r.finish(child, "done");
  await settle();
  await r.execute({ kind: "set-mode", sessionId: parent, mode: "plan" });
  const outcome = await r.driver.tool(parent, "archive_child", {
    sessionId: child,
  });
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "plan mode");
  assertEquals(session(r, child).archived, false);
  await r.host.stop();
});

Deno.test("a child of another provider cannot ask, but its parent can archive it", async () => {
  const r = await rig({ sandbox: false, providers: ["codex"] });
  const trust = await r.execute({
    kind: "start",
    trustDirectory: true,
    cwd,
    prompt: "hello",
    provider: "codex" satisfies ProviderId,
  });
  assertEquals(trust.status, "succeeded");
  const parent = await r.start();
  await r.execute({ kind: "set-mode", sessionId: parent, mode: "acceptEdits" });
  const child = await r.spawn(parent, { provider: "codex" });
  const codex = r.other("codex");
  assertEquals(codex.tools.get(child) ?? [], []);
  const thread = `thread-${child}`;
  codex.emit(child, codexEvents.message(thread, "m1", "Looks right."));
  codex.emit(child, codexEvents.turnCompleted(thread));
  await settle();
  const outcome = await r.driver.tool(parent, "archive_child", {
    sessionId: child,
  });
  assertEquals(outcome.isError, false, outcome.text);
  assertEquals(session(r, child).archived, true);
  assertEquals(archivedEvents(r, child), [
    { archived: true, issuedBy: `session:${parent}`, requested: false },
  ]);
  await r.host.stop();
});
