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
    const before = new Set(r.host.listSessions().map((s) => s.id));
    const outcome = await r.driver.tool(parent, "spawn_session", {
      prompt: "fix the other project",
      cwd: elsewhere,
      ...args,
    });
    assertEquals(outcome.isError, false, outcome.text);
    await settle();
    const child = r.host.listSessions().find((s) =>
      s.parentId === parent && s.cwd === elsewhere && !before.has(s.id)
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

// A plan that proposes sessions: the user's Approve of it starts them.
async function planWith(
  r: Awaited<ReturnType<typeof proposeRig>>,
  parent: string,
  count: number,
) {
  const children: string[] = [];
  for (let index = 0; index < count; index++) {
    const { child } = await r.propose(parent, {
      name: `part ${index + 1}`,
      prompt: `do part ${index + 1}`,
    });
    children.push(child);
  }
  await r.driver.tool(parent, "mark_message", { label: "plan" });
  r.finish(parent, "1. Start the two sessions\n2. Review what they do");
  await settle();
  const mark = r.host.sessionOverview(parent)!.marks.find((each) =>
    each.label === "plan"
  )!;
  return { children, mark };
}

Deno.test("a plan lists the sessions proposed with it, and their own cards leave Needs you", async () => {
  const r = await proposeRig({ sandbox: false });
  const parent = await r.start();
  const { children, mark } = await planWith(r, parent, 2);
  assertEquals(
    mark.proposals?.map((each) => [each.sessionId, each.state, each.cwd]),
    children.map((child) => [child, "held", elsewhere]),
  );
  assertEquals(mark.proposals?.[1].brief, "do part 2");
  assertEquals(mark.proposals?.[0].title, "part 1");
  // The plan asks; the proposals' own cards do not ask again.
  assertEquals(r.session(parent).awaits, { kind: "plan", mark: mark.seq });
  for (const child of children) {
    assertEquals(r.session(child).busVets, undefined);
    assertEquals(r.starts(child), 0);
  }
  await r.host.stop();
});

Deno.test("approving a plan starts exactly the sessions it lists, and tells the agent", async () => {
  const r = await proposeRig({ sandbox: false });
  const parent = await r.start();
  const { children, mark } = await planWith(r, parent, 2);
  // Proposed after the plan was marked: not on it.
  const { child: later } = await r.propose(parent, { prompt: "later" });
  const receipt = await r.execute({
    kind: "decide",
    sessionId: parent,
    mark: mark.seq,
    verdict: "approve",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  await settle();
  for (const child of children) {
    assertEquals(r.starts(child), 1);
    assertEquals(r.session(child).busVets, undefined);
    assertEquals(r.session(child).archived, false);
  }
  // The one proposed afterwards is still held, on its own card.
  assertEquals(r.starts(later), 0);
  assertEquals(r.session(later).busVets, 1);
  assertEquals(r.session(later).busVetProposed, true);
  const note = r.host.eventsAfter(parent, 0).findLast((event) =>
    event.kind === "helm.prompt"
  )!;
  assertStringIncludes(
    String((note.native as { text: string }).text),
    "started the 2 sessions you proposed",
  );
  const now = r.host.sessionOverview(parent)!.marks.find((each) =>
    each.seq === mark.seq
  )!;
  assertEquals(now.proposals?.map((each) => each.state), [
    "started",
    "started",
  ]);
  await r.host.stop();
});

Deno.test("pushing back on a plan declines the sessions it lists", async () => {
  const r = await proposeRig({ sandbox: false });
  const parent = await r.start();
  const { children, mark } = await planWith(r, parent, 2);
  const receipt = await r.execute({
    kind: "decide",
    sessionId: parent,
    mark: mark.seq,
    verdict: "revise",
    note: "not yet",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  await settle();
  for (const child of children) {
    assertEquals(r.starts(child), 0);
    assertEquals(r.session(child).archived, true);
  }
  assertEquals(
    r.host.sessionOverview(parent)!.marks.find((each) => each.seq === mark.seq)!
      .proposals?.map((each) => each.state),
    ["declined", "declined"],
  );
  await r.host.stop();
});

Deno.test("a proposal answered on its own card is not started again by the plan", async () => {
  const r = await proposeRig({ sandbox: false });
  const parent = await r.start();
  const { children, mark } = await planWith(r, parent, 2);
  await r.answer(children[0], false);
  await r.execute({
    kind: "decide",
    sessionId: parent,
    mark: mark.seq,
    verdict: "approve",
  });
  await settle();
  assertEquals(r.starts(children[0]), 0);
  assertEquals(r.session(children[0]).archived, true);
  assertEquals(r.starts(children[1]), 1);
  await r.host.stop();
});

Deno.test("typing to the proposer leaves the plan waiting; dismissing it brings the proposals' own cards back", async () => {
  const r = await proposeRig({ sandbox: false });
  const parent = await r.start();
  const { children, mark } = await planWith(r, parent, 1);
  assertEquals(r.session(children[0]).busVets, undefined);
  // A reply does not decide the plan: it still lists them, on its card.
  await r.execute({ kind: "prompt", sessionId: parent, text: "hm, wait" });
  await settle();
  assertEquals(r.session(children[0]).busVets, undefined);
  await r.execute({
    kind: "dismiss-mark",
    sessionId: parent,
    mark: mark.seq,
    dismissed: true,
  });
  await settle();
  assertEquals(r.session(children[0]).busVets, 1);
  assertEquals(r.starts(children[0]), 0);
  await r.host.stop();
});
