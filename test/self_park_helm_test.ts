// A session waits on the user doing something in helm itself, and is woken
// the moment they do it (docs/self-park.md, `helm`).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type {
  BusReceived,
  InputOrigin,
  WaitEndEvent,
} from "../src/host/types.ts";
import { Enrolment } from "../src/machines/enrolment.ts";
import { Machines } from "../src/machines/machines.ts";
import { elsewhere, rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

/** What the session's agent was given after the start, in order. */
const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

const ends = (r: Rig, id: string) =>
  r.host.eventsAfter(id, 0).filter((e) => e.kind === "helm.wait-end")
    .map((e) => e.native as WaitEndEvent);

/** A rig with one linked machine, `studio`, not connected. */
async function machineRig() {
  const dir = Deno.makeTempDirSync({ prefix: "helm-helm-wait-" });
  const enrolment = new Enrolment(dir);
  await enrolment.add("studio");
  const machines = new Machines(enrolment, { graceMs: 60_000 });
  const r = await rig({ sandbox: false, machines });
  // A grant counts for a machine linked before it, by the real clock.
  r.clock.now = Date.now() + 1000;
  return {
    ...r,
    async stop() {
      machines.close();
      await r.host.stop();
      Deno.removeSync(dir, { recursive: true });
    },
  };
}

const park = async (r: Rig, id: string, condition: Record<string, unknown>) =>
  await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "helm", ...condition }],
    summary: "the user's go",
  });

Deno.test("a wait on a machine: in Needs you, and the grant wakes it", async () => {
  const r = await machineRig();
  try {
    const parent = await r.start();
    const child = await r.spawn(parent);
    const call = await park(r, parent, {
      action: "machine-granted",
      machine: "studio",
    });
    assertEquals(call.isError, false, call.text);
    assertStringIncludes(call.text, "you: allow it studio");
    assertStringIncludes(call.text, "seen as soon as the user does it");
    r.finish(parent, "Parked.");
    await settle();
    const waiting = record(r, parent);
    assertEquals(waiting.asks, true);
    assertEquals(waiting.wait?.user, true);
    assertEquals(waiting.awaits, {
      kind: "action",
      action: "Allow it studio (its ⋯ menu, Machines it may use)",
    });
    // Nothing an agent does wakes it: a message, nor its own tools.
    await r.driver.tool(child, "send_message", { to: "parent", text: "hi" });
    await r.host.waitWatch.tick();
    await settle();
    assertEquals(ends(r, parent), []);
    // The user lets it use the machine: it wakes at once.
    const granted = await r.execute({
      kind: "set-machine",
      sessionId: parent,
      machine: "studio",
      allowed: true,
    });
    assertEquals(granted.status, "succeeded", JSON.stringify(granted));
    await r.host.waitWatch.tick();
    await settle();
    assertEquals(ends(r, parent).map((e) => e.why), ["fired"]);
    // The child's message gave it a turn; the wake waits for its end.
    r.finish(parent, "Still waiting.");
    await settle();
    const wake = given(r, parent).find((each) =>
      (each.origin as { reason?: string }).reason === "wake"
    )!;
    assertStringIncludes(wake.text, "Woken: you: allow it studio");
    assertStringIncludes(wake.text, "you allowed it studio");
    assertEquals(wake.origin, { kind: "system", reason: "wake" });
  } finally {
    await r.stop();
  }
});

Deno.test("an action already done is not parked on; unknown ones are refused", async () => {
  const r = await machineRig();
  try {
    const id = await r.start();
    await r.execute({
      kind: "set-machine",
      sessionId: id,
      machine: "studio",
      allowed: true,
    });
    const done = await park(r, id, { action: "machine-granted" });
    // Any machine: it had studio before it parked, so only a new one counts.
    assertEquals(done.isError, false, done.text);
    assertStringIncludes(done.text, "Parked until");
    await r.driver.tool(id, "park_until", { conditions: [], summary: "" });
    const named = await park(r, id, {
      action: "machine-granted",
      machine: "studio",
    });
    assertStringIncludes(named.text, "Not parked: you: allow it studio");
    assertStringIncludes(named.text, "already (you allowed it studio)");
    assertEquals(record(r, id).wait, undefined);
    const mode = await park(r, id, { action: "mode-changed", mode: "auto" });
    assertStringIncludes(mode.text, "Not parked");
    const unknown = await park(r, id, { action: "make-coffee" });
    assertEquals(unknown.isError, true);
    assertStringIncludes(unknown.text, "machine-granted, session-started");
    const other = await park(r, id, {
      action: "machine-granted",
      machine: "nowhere",
    });
    assertEquals(other.isError, true);
    assertStringIncludes(other.text, "linked to helm: studio");
  } finally {
    await r.stop();
  }
});

Deno.test("the user's change of mode or model wakes a wait on it", async () => {
  const r = await rig();
  const id = await r.start();
  assertEquals(
    (await park(r, id, { action: "mode-changed" })).isError,
    false,
  );
  r.finish(id, "Parked.");
  await settle();
  await r.host.waitWatch.tick();
  assertEquals(ends(r, id), []);
  // At once: the command itself has the watch look, no tick needed.
  await r.execute({ kind: "set-mode", sessionId: id, mode: "plan" });
  await settle();
  assertEquals(ends(r, id).map((e) => [e.why, e.evidence]), [
    ["fired", "its permission mode is plan"],
  ]);
  await r.host.stop();
});

Deno.test("a proposed session started by the user wakes its proposer", async () => {
  const r = await rig({ sandbox: false });
  const parent = await r.start();
  const outcome = await r.driver.tool(parent, "spawn_session", {
    prompt: "fix the other project",
    cwd: elsewhere,
  });
  assertEquals(outcome.isError, false, outcome.text);
  await settle();
  const child = r.host.listSessions().find((s) => s.parentId === parent)!.id;
  const call = await park(r, parent, {
    action: "session-started",
    sessionId: child,
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "held for your yes");
  r.finish(parent, "Parked.");
  await settle();
  await r.host.waitWatch.tick();
  assertEquals(ends(r, parent), []);
  const brief = r.host.eventsAfter(child, 0).find((e) =>
    e.kind === "helm.bus.received"
  )!.native as BusReceived;
  const yes = await r.execute({
    kind: "vet-bus-message",
    sessionId: child,
    messageId: brief.messageId,
    allow: true,
  });
  assertEquals(yes.status, "succeeded", JSON.stringify(yes));
  await r.host.waitWatch.tick();
  await settle();
  const [end] = ends(r, parent);
  assertEquals(end.why, "fired");
  assertStringIncludes(end.evidence!, "you started");
  await r.host.stop();
});

Deno.test("a dream's acceptance wakes a wait on it; the agent's own tools do not", async () => {
  const r = await rig({ helmDir: "/helm" });
  const id = await r.start();
  await r.driver.tool(id, "propose_dream", {
    title: "Next step",
    body: "Because",
    kind: "build",
    size: "S",
    risk: "safe",
  });
  const dream = r.host.describe().dreams.find((d) => d.title === "Next step")!;
  const call = await park(r, id, { action: "dream-accepted", id: dream.id });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "accept or drop the dream “Next step”");
  r.finish(id, "Parked.");
  await settle();
  // Its card carries the item, for Accept and Drop in place.
  assertEquals(record(r, id).awaits, {
    kind: "action",
    action: "Accept or drop the dream “Next step”",
    dream: dream.id,
  });
  // The agent revising its own proposal, or posing as the user, is nothing.
  await r.driver.tool(id, "revise_dream", { id: dream.id, title: "Next" });
  const posed = await r.host.execute({
    id: "agent-accept",
    issuedBy: `session:${id}`,
    kind: "save-dream",
    dreamId: dream.id,
    fields: {},
    status: "open",
  } as never);
  assertEquals(posed.status, "failed");
  await r.host.waitWatch.tick();
  assertEquals(ends(r, id), []);
  await r.execute({
    kind: "save-dream",
    dreamId: dream.id,
    fields: {},
    status: "open",
  });
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(ends(r, id).map((e) => [e.why, e.evidence]), [
    ["fired", "you accepted “Next”"],
  ]);
  await r.host.stop();
});

Deno.test("an accepted Update wakes a wait on it, across the restart", async () => {
  let live = "aaaaaaa";
  const r = await rig({ liveCommit: () => live });
  const id = await r.start();
  const call = await park(r, id, { action: "update-accepted" });
  assertEquals(call.isError, false, call.text);
  r.finish(id, "Parked.");
  await settle();
  await r.host.waitWatch.tick();
  assertEquals(ends(r, id), []);
  // The Update restarts helm, which now runs another version.
  live = "bbbbbbb";
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(ends(r, id).map((e) => [e.why, e.evidence]), [
    ["fired", "helm now runs bbbbbbb"],
  ]);
  await r.host.stop();
});

Deno.test("update-applied waits on helm's restart, not on the user", async () => {
  let live = "aaaaaaa";
  const r = await rig({ liveCommit: () => live });
  const id = await r.start();
  const call = await park(r, id, { action: "update-applied" });
  assertEquals(call.isError, false, call.text);
  r.finish(id, "Parked.");
  await settle();
  // The user already accepted it: nothing is asked of them.
  assertEquals(record(r, id).wait?.user, false);
  live = "bbbbbbb";
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(ends(r, id).map((e) => [e.why, e.evidence]), [
    ["fired", "helm now runs bbbbbbb"],
  ]);
  await r.host.stop();
});

Deno.test("Done ends a wait on a helm action, as it ends one on the user", async () => {
  const r = await rig();
  const id = await r.start();
  await park(r, id, { action: "model-changed", model: "opus" });
  r.finish(id, "Parked.");
  await settle();
  assert(record(r, id).wait?.user);
  await r.execute({ kind: "set-read", sessionId: id, state: "done" });
  assertEquals(record(r, id).wait, undefined);
  assertEquals(ends(r, id).map((e) => e.why), ["cleared"]);
  await r.host.stop();
});

Deno.test("a wait on quiet-ended wakes when the demo is over", async () => {
  const r = await rig();
  const id = await r.start();
  // No demo on: met already.
  assertStringIncludes(
    (await park(r, id, { action: "quiet-ended" })).text,
    "Not parked",
  );
  await r.execute({ kind: "set-quiet", until: r.clock.now + 3_600_000 });
  const parked = await park(r, id, { action: "quiet-ended" });
  assertEquals(parked.isError, false, parked.text);
  r.finish(id, "Parked.");
  await settle();
  // It asks nothing of the user.
  assertEquals(record(r, id).wait?.user, false);
  await r.host.waitWatch.tick();
  assertEquals(ends(r, id), []);
  // The demo runs out, grace and all: the wake goes out though quiet held it.
  r.clock.now += 3_600_000 + 16 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(ends(r, id).map((e) => [e.why, e.evidence]), [
    ["fired", "quiet mode is over"],
  ]);
  const wake = given(r, id).find((each) =>
    (each.origin as { reason?: string }).reason === "wake"
  )!;
  assertStringIncludes(wake.text, "quiet mode is over");
  await r.host.stop();
});
