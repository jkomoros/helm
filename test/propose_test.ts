// A session an agent proposes outside its own repository: helm makes it and
// holds it unstarted, and only the user's yes starts it.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { BusReceived, BusVet } from "../src/host/types.ts";
import { cwd, elsewhere, rig, settle } from "./bus-rig.ts";

async function proposeRig(options: Parameters<typeof rig>[0] = {}) {
  const r = await rig(options);
  const vetOf = (id: string) =>
    r.host.eventsAfter(id, 0).find((e) => e.kind === "helm.bus.vet")
      ?.native as BusVet | undefined;
  const brief = (id: string) =>
    r.host.eventsAfter(id, 0).find((e) => e.kind === "helm.bus.received")
      ?.native as BusReceived;
  const starts = (id: string) =>
    r.driver.calls.filter((c) => c.method === "startSession" && c.id === id)
      .length;
  const session = (id: string) =>
    r.host.listSessions().find((s) => s.id === id)!;
  const propose = async (
    parent: string,
    args: Record<string, unknown> = {},
  ) => {
    const outcome = await r.driver.tool(parent, "spawn_session", {
      prompt: "fix the other project",
      cwd: elsewhere,
      ...args,
    });
    assertEquals(outcome.isError, false, outcome.text);
    await settle();
    const child = r.host.listSessions().find((s) =>
      s.parentId === parent && s.cwd === elsewhere
    )!;
    return { outcome, child: child.id };
  };
  const answer = async (child: string, allow: boolean) => {
    const receipt = await r.execute({
      kind: "vet-bus-message",
      sessionId: child,
      messageId: brief(child).messageId,
      allow,
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    await settle();
  };
  return { ...r, vetOf, brief, starts, session, propose, answer };
}

Deno.test("a session proposed outside the repository is held, and nothing starts", async () => {
  const r = await proposeRig({ sandbox: false });
  const parent = await r.start();
  const { outcome, child } = await r.propose(parent);
  assertStringIncludes(outcome.text, "Proposed session");
  assertStringIncludes(outcome.text, "starts only when the user says yes");
  assertEquals(r.starts(child), 0);
  assertEquals(r.vetOf(child)?.proposed, elsewhere);
  assertEquals(r.session(child).busVets, 1);
  assertEquals(r.session(child).busVetProposed, true);
  assertEquals(r.session(child).parentId, parent);
  // Held, it is no trust of the directory.
  assertEquals(r.store.repoKnown(elsewhere, "claude"), false);
  // Messages from its parent wait behind the brief; nothing starts it.
  await r.driver.tool(parent, "send_message", { to: child, text: "go on" });
  await settle();
  assertEquals(r.starts(child), 0);
  await r.host.stop();
});

Deno.test("the user's yes starts a proposed session, as a child that reports back", async () => {
  const r = await proposeRig({ sandbox: false });
  const parent = await r.start();
  const { child } = await r.propose(parent);
  await r.answer(child, true);
  assertEquals(r.starts(child), 1);
  assertEquals(r.session(child).busVets, undefined);
  assertEquals(r.session(child).busVetProposed, undefined);
  r.driver.calls = [];
  r.finish(child, "fixed it");
  await settle();
  const told = r.driver.calls.filter((c) =>
    c.id === parent && JSON.stringify(c).includes("fixed it")
  );
  assert(told.length > 0, "the proposer gets the report");
  await r.host.stop();
});

Deno.test("declining a proposed session archives it and tells the proposer", async () => {
  const r = await proposeRig({ sandbox: false });
  const parent = await r.start();
  const { child } = await r.propose(parent);
  r.driver.calls = [];
  await r.answer(child, false);
  assertEquals(r.session(child).archived, true);
  assertEquals(r.starts(child), 0);
  const told = r.driver.calls.filter((c) =>
    c.id === parent && JSON.stringify(c).includes("declined the session")
  );
  assert(told.length > 0, "the proposer is told the user said no");
  // A no is no trust of the directory either.
  assertEquals(r.store.repoKnown(elsewhere, "claude"), false);
  await r.host.stop();
});

Deno.test("a proposed session is never wider than its proposer", async () => {
  const r = await proposeRig({ sandbox: true });
  const receipt = await r.execute({
    kind: "start",
    trustDirectory: true,
    cwd,
    prompt: "lead",
    mode: "default",
  });
  const parent = receipt.sessionId!;
  const { child } = await r.propose(parent);
  assertEquals(r.session(child).mode, "default");
  assertEquals(r.session(child).sandbox, true);
  await r.answer(child, true);
  assertEquals(r.starts(child), 1);
  assertEquals(r.session(child).mode, "default");
  assertEquals(r.session(child).sandbox, true);
  await r.host.stop();
});

Deno.test("a proposal makes nothing beforehand, names a project, and is not refused for depth", async () => {
  const r = await proposeRig({ sandbox: false, bus: { maxDepth: 1 } });
  const parent = await r.start();
  const worktree = await r.driver.tool(parent, "spawn_session", {
    prompt: "x",
    cwd: elsewhere,
    worktree: "new-branch",
  });
  assertEquals(worktree.isError, true);
  assertStringIncludes(worktree.text, "Leave `worktree` out");
  const root = await r.driver.tool(parent, "spawn_session", {
    prompt: "x",
    cwd: "/",
  });
  assertEquals(root.isError, true);
  assertStringIncludes(root.text, "not a project directory");
  // A child at the depth limit may still propose: the user starts it.
  const first = await r.spawn(parent);
  const deeper = await r.driver.tool(first, "spawn_session", { prompt: "x" });
  assertEquals(deeper.isError, true);
  assertStringIncludes(deeper.text, "bus.maxDepth");
  const { child } = await r.propose(first);
  assertEquals(r.starts(child), 0);
  assertEquals(r.vetOf(child)?.proposed, elsewhere);
  await r.host.stop();
});

Deno.test("a child in the proposer's own repository starts at once, as before", async () => {
  const r = await proposeRig({ sandbox: false });
  const parent = await r.start();
  const child = await r.spawn(parent, { cwd });
  await settle();
  assertEquals(r.starts(child), 1);
  assertEquals(r.vetOf(child), undefined);
  assertEquals(r.brief(child).proposed, undefined);
  await r.host.stop();
});

Deno.test("a proposer asking the user to start its proposal is one Needs-you item, not two", async () => {
  const r = await proposeRig({ sandbox: false });
  const parent = await r.start();
  const { outcome, child } = await r.propose(parent);
  // The tool's result tells the agent not to ask.
  assertStringIncludes(outcome.text, "do not ask the user to start it");
  r.finish(parent, "Can you tap to start it under Needs you?");
  await settle();
  // The proposal's row carries the decision; the parent's question folds in.
  assertEquals(r.session(child).busVetProposed, true);
  assertEquals(r.session(parent).asks, false);
  await r.answer(child, true);
  // Decided, the question is answered too, not left standing.
  assertEquals(r.session(parent).asks, false);
  // A question asked afterwards, with nothing held, asks as before.
  r.finish(parent, "Shall I also tidy the docs?");
  await settle();
  assertEquals(r.session(parent).asks, true);
  await r.host.stop();
});

Deno.test("declining a proposal answers the proposer's question about it", async () => {
  const r = await proposeRig({ sandbox: false });
  const parent = await r.start();
  const { child } = await r.propose(parent);
  r.finish(parent, "Can you start it?");
  await settle();
  assertEquals(r.session(parent).asks, false);
  r.driver.calls = [];
  await r.answer(child, false);
  // The parent hears of the no in a turn of its own; its old question is
  // gone either way.
  assertEquals(r.store.attention(parent)!.doneSeq > 0, true);
  await r.host.stop();
});
