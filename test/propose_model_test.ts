// Sessions only the user may start, beside one in another repository: one on
// a model costlier than its proposer's, and one of the user's own
// (`topLevel`). helm makes each held, and only the user's yes starts it.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { BusReceived, BusVet, PromotedEvent } from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";

async function modelRig(options: Parameters<typeof rig>[0] = {}) {
  const r = await rig({ sandbox: false, ...options });
  r.driver.models = ["haiku", "opus", "fable"].map((id, i) => ({
    id,
    resolved: `claude-${id}-5`,
    label: id,
    description: "",
    secondary: false,
    default: i === 1,
  }));
  const vetOf = (id: string) =>
    r.host.eventsAfter(id, 0).find((e) => e.kind === "helm.bus.vet")
      ?.native as BusVet | undefined;
  const brief = (id: string) =>
    r.host.eventsAfter(id, 0).find((e) => e.kind === "helm.bus.received")
      ?.native as BusReceived;
  const startsOf = (id: string) =>
    r.driver.calls.filter((c) => c.method === "startSession" && c.id === id);
  const session = (id: string) =>
    r.host.listSessions().find((s) => s.id === id)!;
  const parentOn = async (model: string) => {
    const parent = await r.start();
    await r.execute({ kind: "set-model", sessionId: parent, model });
    return parent;
  };
  const ask = async (parent: string, args: Record<string, unknown>) => {
    const before = new Set(r.host.listSessions().map((s) => s.id));
    const outcome = await r.driver.tool(parent, "spawn_session", {
      prompt: "do the thing",
      ...args,
    });
    assertEquals(outcome.isError, false, outcome.text);
    await settle();
    const child = r.host.listSessions().find((s) => !before.has(s.id))!;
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
  return {
    ...r,
    vetOf,
    brief,
    startsOf,
    session,
    parentOn,
    ask,
    answer,
  };
}

Deno.test("a costlier model is held for the user's yes, with the model on the card", async () => {
  const r = await modelRig();
  const parent = await r.parentOn("opus");
  const { outcome, child } = await r.ask(parent, { model: "fable" });
  assertStringIncludes(outcome.text, "Proposed session");
  assertStringIncludes(outcome.text, "on fable");
  assertStringIncludes(outcome.text, "fable costs more than opus");
  assertEquals(r.startsOf(child).length, 0);
  assertEquals(r.session(child).model, "fable");
  assertEquals(r.session(child).parentId, parent);
  assertEquals(r.session(child).busVetProposed, true);
  assertEquals(r.vetOf(child)?.proposal, {
    costlier: { model: "fable", over: "opus" },
  });
  await r.host.stop();
});

Deno.test("the user's yes starts a costlier proposal on that model, as a child", async () => {
  const r = await modelRig();
  const parent = await r.parentOn("opus");
  const { child } = await r.ask(parent, { model: "fable" });
  await r.answer(child, true);
  const starts = r.startsOf(child);
  assertEquals(starts.length, 1);
  assertEquals(
    (starts[0] as { input: { model?: string } }).input.model,
    "fable",
  );
  assertEquals(r.session(child).parentId, parent);
  await r.host.stop();
});

Deno.test("declining a costlier proposal tells the proposer which model it declined", async () => {
  const r = await modelRig();
  const parent = await r.parentOn("opus");
  const { child } = await r.ask(parent, { model: "fable" });
  r.driver.calls = [];
  await r.answer(child, false);
  assertEquals(r.session(child).archived, true);
  const told = r.driver.calls.filter((c) =>
    c.id === parent && JSON.stringify(c).includes("on fable, costlier than")
  );
  assert(told.length > 0, "the proposer is told the user said no");
  await r.host.stop();
});

Deno.test("a same or cheaper model starts at once, and the result names it", async () => {
  const r = await modelRig();
  const parent = await r.parentOn("opus");
  const same = await r.ask(parent, {});
  assertStringIncludes(same.outcome.text, "Started session");
  assertStringIncludes(same.outcome.text, "on opus");
  assertEquals(r.startsOf(same.child).length, 1);
  const cheaper = await r.ask(parent, { model: "haiku" });
  assertStringIncludes(cheaper.outcome.text, "on haiku");
  assertEquals(r.startsOf(cheaper.child).length, 1);
  assertEquals(r.vetOf(cheaper.child), undefined);
  await r.host.stop();
});

Deno.test("a top-level session is held, then started with no parent and its origin recorded", async () => {
  const r = await modelRig();
  const parent = await r.parentOn("opus");
  const { outcome, child } = await r.ask(parent, {
    topLevel: true,
    name: "fresh",
  });
  assertStringIncludes(outcome.text, "top-level session");
  assertStringIncludes(outcome.text, "never reports to you");
  assertEquals(r.startsOf(child).length, 0);
  assertEquals(r.vetOf(child)?.proposal, { topLevel: true });
  // Held, it is still the proposer's, so the limits and a plan count it.
  assertEquals(r.session(child).parentId, parent);
  await r.answer(child, true);
  assertEquals(r.startsOf(child).length, 1);
  const started = r.session(child);
  assertEquals(started.parentId, null);
  assertEquals(started.startedFrom?.sessionId, parent);
  const promoted = r.host.eventsAfter(child, 0).find((e) =>
    e.kind === "helm.promoted"
  )!;
  assertEquals((promoted.native as PromotedEvent).proposed, true);
  assertStringIncludes(promoted.text ?? "", "Started from");
  // Its brief says it reports to nobody, and is not framed as a take-over.
  const prompt = JSON.stringify(r.startsOf(child)[0]);
  assertStringIncludes(prompt, "session of their own");
  assert(!prompt.includes("your parent. Its brief"));
  // Its final message goes to nobody: not to the proposer.
  r.driver.calls = [];
  r.finish(child, "all done here");
  await settle();
  assertEquals(
    r.driver.calls.filter((c) =>
      c.id === parent && JSON.stringify(c).includes("all done here")
    ).length,
    0,
  );
  await r.host.stop();
});

Deno.test("a top-level session on a costlier model is one held proposal with both reasons", async () => {
  const r = await modelRig();
  const parent = await r.parentOn("opus");
  const { child } = await r.ask(parent, { topLevel: true, model: "fable" });
  assertEquals(r.vetOf(child)?.proposal, {
    costlier: { model: "fable", over: "opus" },
    topLevel: true,
  });
  await r.answer(child, true);
  assertEquals(
    (r.startsOf(child)[0] as { input: { model?: string } }).input.model,
    "fable",
  );
  assertEquals(r.session(child).parentId, null);
  await r.host.stop();
});

Deno.test("declining a top-level proposal archives it and tells the proposer", async () => {
  const r = await modelRig();
  const parent = await r.parentOn("opus");
  const { child } = await r.ask(parent, { topLevel: true });
  r.driver.calls = [];
  await r.answer(child, false);
  assertEquals(r.session(child).archived, true);
  assertEquals(r.startsOf(child).length, 0);
  assert(
    r.driver.calls.some((c) =>
      c.id === parent && JSON.stringify(c).includes("as a top-level session")
    ),
  );
  await r.host.stop();
});

Deno.test("a top-level proposal counts toward the family's spawns", async () => {
  const r = await modelRig({ bus: { spawnsPerHour: 1 } });
  const parent = await r.parentOn("opus");
  await r.ask(parent, { topLevel: true });
  const refused = await r.driver.tool(parent, "spawn_session", {
    prompt: "another",
    topLevel: true,
  });
  assertEquals(refused.isError, true);
  assertStringIncludes(refused.text, "bus.spawnsPerHour");
  await r.host.stop();
});

Deno.test("approving a plan starts the costlier and top-level sessions it lists", async () => {
  const r = await modelRig();
  const parent = await r.parentOn("opus");
  const { child: costly } = await r.ask(parent, { model: "fable" });
  const { child: own } = await r.ask(parent, { topLevel: true });
  await r.driver.tool(parent, "mark_message", { label: "plan" });
  r.finish(parent, "1. Start the two sessions\n2. Review");
  await settle();
  const mark = r.host.sessionOverview(parent)!.marks.find((each) =>
    each.label === "plan"
  )!;
  assertEquals(mark.proposals?.map((each) => each.proposal), [
    { costlier: { model: "fable", over: "opus" } },
    { topLevel: true },
  ]);
  const receipt = await r.execute({
    kind: "decide",
    sessionId: parent,
    mark: mark.seq,
    verdict: "approve",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  await settle();
  assertEquals(r.startsOf(costly).length, 1);
  assertEquals(r.startsOf(own).length, 1);
  assertEquals(r.session(own).parentId, null);
  const now = r.host.sessionOverview(parent)!.marks.find((each) =>
    each.seq === mark.seq
  )!;
  assertEquals(now.proposals?.map((each) => each.state), [
    "started",
    "started",
  ]);
  await r.host.stop();
});
