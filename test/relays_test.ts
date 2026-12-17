import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { rig, settle } from "./bus-rig.ts";

const QUESTION = { questions: [{ question: "Which option: A, B or C?" }] };

/** A child that ended its turn on a pitch asking the user to choose. */
async function pitching(r: Awaited<ReturnType<typeof rig>>, parent: string) {
  const child = await r.spawn(parent);
  await settle();
  await r.driver.tool(child, "mark_message", { label: "pitch" });
  r.finish(child, "Three designs.\n\nWhich option should I build: A, B or C?");
  await settle();
  return child;
}

const record = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.listSessions().find((each) => each.id === id)!;

Deno.test("a question asked again above is withdrawn once the user answers it below", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await pitching(r, parent);
  // The parent passes the child's question on, with a question of its own.
  const relayed = r.driver.ask(parent, "AskUserQuestion", QUESTION);
  await settle();
  assertEquals(r.host.pendingHeldActs().length, 1);
  // The user answers in the child directly.
  const answered = await r.execute({
    kind: "prompt",
    sessionId: child,
    text: "Build B.",
  });
  assertEquals(answered.status, "succeeded");
  const decision = await relayed;
  assertEquals(decision.outcome, "deny");
  assertStringIncludes(decision.message!, "Build B.");
  assertStringIncludes(decision.message!, child);
  // Nothing of it is left for the user, in either session.
  assertEquals(r.host.pendingHeldActs(), []);
  assertEquals(record(r, parent).asks, false);
  assertEquals(record(r, parent).status === "waiting", false);
  assertEquals(
    r.host.sessionOverview(parent)!.needs.filter((need) =>
      need.kind === "decide"
    ),
    [],
  );
  await r.host.stop();
});

Deno.test("answering the question asked again withdraws the one below, with the answer", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await settle();
  const below = r.driver.ask(child, "AskUserQuestion", QUESTION, "toolu_c");
  await settle();
  const above = r.driver.ask(parent, "AskUserQuestion", QUESTION, "toolu_p");
  await settle();
  const act = r.host.pendingHeldActs().find((each) =>
    each.sessionId === parent
  )!;
  await r.execute({
    kind: "answer-held-act",
    sessionId: parent,
    heldActId: act.id,
    digest: act.digest,
    decision: "allow",
    answers: { "Which option: A, B or C?": "C" },
  });
  assertEquals((await above).outcome, "allow");
  const decision = await below;
  assertEquals(decision.outcome, "deny");
  assertStringIncludes(decision.message!, "Which option: A, B or C? → C");
  assertEquals(r.host.pendingHeldActs(), []);
  await r.host.stop();
});

Deno.test("a turn that ended asking again is done once the user answers below", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await pitching(r, parent);
  r.finish(parent, "The child pitched three designs. Which should it build?");
  await settle();
  assert(record(r, parent).asks);
  await r.execute({ kind: "prompt", sessionId: child, text: "Build B." });
  await settle();
  assertEquals(record(r, parent).asks, false);
  await r.host.stop();
});

Deno.test("a question asked while nothing below asked stays when the user answers below", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await settle();
  const asked = r.driver.ask(parent, "AskUserQuestion", QUESTION);
  await settle();
  await r.execute({ kind: "prompt", sessionId: child, text: "Carry on." });
  await settle();
  assertEquals(r.host.pendingHeldActs().length, 1);
  const [act] = r.host.pendingHeldActs();
  await r.execute({
    kind: "answer-held-act",
    sessionId: parent,
    heldActId: act.id,
    digest: act.digest,
    decision: "allow",
    answers: { "Which option: A, B or C?": "A" },
  });
  assertEquals((await asked).outcome, "allow");
  await r.host.stop();
});
