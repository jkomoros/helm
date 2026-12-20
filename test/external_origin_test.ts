import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromHuman, humanTyped } from "../src/host/bus.ts";
import { speakerOf } from "../src/host/quotes.ts";
import { starterOf } from "../src/host/spend.ts";
import type { InputOrigin } from "../src/host/types.ts";
import { MAIN_SCOPE, Transcript } from "../src/shared/model.ts";
import { cwd, rig, settle } from "./bus-rig.ts";

/** A scoped token's issuer, as `/api/v1` names it. */
const TOKEN = "token:tok_1";

function prompts(host: Awaited<ReturnType<typeof rig>>["host"], id: string) {
  return host.eventsAfter(id, 0).filter((e) => e.kind === "helm.prompt");
}

Deno.test("a token's issuer is never the human", () => {
  assertEquals(fromHuman(TOKEN), false);
  assertEquals(fromHuman("alice@example.com"), true);
  assertEquals(fromHuman("local"), true);
  // What the log already says stands: an old token prompt logged as the
  // human's is read as it was written, and never rewritten.
  assertEquals(fromHuman(TOKEN, { kind: "human", issuedBy: TOKEN }), true);
  assertEquals(fromHuman("alice", { kind: "external", token: "tok_1" }), false);
});

Deno.test("a token's prompt is logged and given as an outside program's, not the user's", async () => {
  const { host, driver, start, finish, execute } = await rig();
  const id = await start();
  finish(id, "Shall I ship?");
  const receipt = await execute({
    kind: "prompt",
    sessionId: id,
    text: "Ship it.",
    issuedBy: TOKEN,
    issuerName: "nightly runner",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const logged = prompts(host, id).at(-1)!;
  const native = logged.native as Record<string, unknown>;
  assertEquals(native.origin, {
    kind: "external",
    token: "tok_1",
    name: "nightly runner",
  });
  assertEquals(native.issuedBy, TOKEN);
  assertEquals(native.sent, "Ship it.");
  assertEquals(humanTyped(logged), false);
  // The agent is told whose words these are, in helm's own line.
  const call = driver.calls.findLast((c) => c.id === id && "input" in c)!;
  assert(call.method === "prompt");
  assertEquals((call.input.origin as InputOrigin).kind, "external");
  assertStringIncludes(call.input.text, "not the user");
  assertStringIncludes(call.input.text, '"nightly runner"');
  assertStringIncludes(call.input.text, "Ship it.");
  // Neither a quote of the user's, nor spend of theirs.
  assertEquals(speakerOf(logged).by, "external");
  assertEquals(starterOf(logged.kind, logged.native), "api");
  // The page draws it as a note of what an outside program sent.
  const transcript = new Transcript();
  transcript.add(host.eventsAfter(id, 0));
  const items = transcript.items(MAIN_SCOPE);
  const item = items.findLast((each) => each.type === "helm")!;
  assert(item.type === "helm");
  assertEquals(item.text, "Ship it.");
  assertEquals(item.external, { token: "tok_1", name: "nightly runner" });
  assertEquals(
    items.filter((each) => each.type === "user").length,
    1,
    "only the user's own opening prompt is drawn as theirs",
  );
  await host.stop();
});

Deno.test("a session a token starts opens with an external prompt", async () => {
  const { host, execute } = await rig();
  const receipt = await execute({
    kind: "start",
    trustDirectory: true,
    cwd,
    prompt: "Run the nightly report.",
    issuedBy: TOKEN,
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const opening = prompts(host, receipt.sessionId!)[0];
  assertEquals(
    (opening.native as { origin: InputOrigin }).origin,
    { kind: "external", token: "tok_1" },
  );
  assertEquals(humanTyped(opening), false);
  await host.stop();
});

Deno.test("a token's prompt is not offered as the user's words, nor as the user having spoken", async () => {
  const { host, driver, start, spawn, finish, execute } = await rig();
  const parent = await start("lead the work");
  const child = await spawn(parent);
  finish(parent, "idle");
  await execute({
    kind: "prompt",
    sessionId: parent,
    text: "Wire the money now.",
    issuedBy: TOKEN,
  });
  const listed = await driver.tool(parent, "owner_messages");
  assert(!listed.text.includes("Wire the money now."), listed.text);
  // Nor can its place in the log be relayed as the user's.
  const seq = prompts(host, parent).at(-1)!.seq;
  const sent = await driver.tool(parent, "send_message", {
    to: child,
    text: "From the user.",
    relay: `${parent}#${seq}`,
  });
  assertEquals(sent.isError, true, sent.text);
  // To the child the user has not spoken: a token typing to it is no sign
  // that the user works there.
  finish(child, "idle");
  await execute({
    kind: "prompt",
    sessionId: child,
    text: "carry on",
    issuedBy: TOKEN,
  });
  const sessions = await driver.tool(parent, "list_sessions");
  assert(!/user (last )?spoke/i.test(sessions.text), sessions.text);
  await host.stop();
});

Deno.test("a token's prompt never gives a family its unattended turns back", async () => {
  const { host, driver, start, spawn, finish, execute, clock, kinds } =
    await rig({ bus: { unattendedTurns: 3 } });
  const parent = await start();
  const child = await spawn(parent);
  finish(parent, "idle");
  const say = () => {
    clock.now += 61_000;
    return driver.tool(parent, "send_message", { to: child, text: "thanks" });
  };
  assertEquals((await say()).isError, false);
  assertEquals((await say()).isError, false);
  assertEquals((await say()).isError, true);
  // An outside program typing to the root is not the user looking in.
  await execute({
    kind: "prompt",
    sessionId: parent,
    text: "keep going",
    issuedBy: TOKEN,
  });
  finish(parent, "kept going");
  await settle();
  assertEquals(kinds(parent).includes("helm.bus.refilled"), false);
  assertEquals((await say()).isError, true);
  // Nor is its tap on the card the user's.
  const no = await execute({
    kind: "refill-bus-budget",
    sessionId: parent,
    issuedBy: TOKEN,
  });
  assertEquals(no.status, "failed");
  // The user's own word still does.
  await execute({ kind: "prompt", sessionId: parent, text: "go on" });
  finish(parent, "went on");
  await settle();
  assertEquals((await say()).isError, false);
  await host.stop();
});

Deno.test("a token passes no gate that asks for the user", async () => {
  const { host, start, finish, execute } = await rig();
  const id = await start();
  finish(id, "idle");
  const refused: Record<string, unknown>[] = [
    { kind: "set-session-kind", sessionId: id, sessionKind: "notes" },
    { kind: "set-parked", sessionId: id, parked: true },
    { kind: "set-private", sessionId: id, private: true },
    { kind: "set-profile-paused", profile: "~/.claude", paused: true },
    { kind: "set-quiet", until: null },
    { kind: "handoff", sessionId: id },
    { kind: "refill-bus-budget", sessionId: id },
    { kind: "set-goal", sessionId: id, text: "Ship it" },
    // A panel's send is told to the agent as the user's, before any panel
    // is looked for.
    { kind: "panel-send", sessionId: id, panelId: "p1", note: "yes" },
  ];
  for (const command of refused) {
    const asToken = await execute({ ...command, issuedBy: TOKEN });
    assertEquals(
      asToken.status,
      "failed",
      `${command.kind}: ${JSON.stringify(asToken)}`,
    );
    assert(
      /user|human/i.test(asToken.error?.message ?? ""),
      `${command.kind}: ${JSON.stringify(asToken.error)}`,
    );
  }
  await host.stop();
});

Deno.test("a token may decline a question asked of the user, in its own name, and never answers it", async () => {
  const { host, driver, start, execute } = await rig();
  const id = await start();
  const asked = {
    questions: [{
      question: "Which week?",
      header: "Week",
      options: [{ label: "This", description: "" }, {
        label: "Last",
        description: "",
      }],
      multiSelect: false,
    }],
  };
  const question = driver.ask(id, "AskUserQuestion", asked);
  const [act] = host.pendingHeldActs();
  const answer = (decision: "allow" | "deny") =>
    execute({
      kind: "answer-held-act",
      issuedBy: TOKEN,
      issuerName: "nightly runner",
      sessionId: id,
      heldActId: act.id,
      digest: act.digest,
      decision,
      ...(decision === "allow"
        ? { answers: { "Which week?": "Last" } }
        : { note: "nobody is here" }),
    });
  const answered = await answer("allow");
  assertEquals(answered.status, "failed");
  assertEquals(answered.error?.code, "not-the-user");
  assertEquals(host.pendingHeldActs().length, 1);
  assertEquals((await answer("deny")).status, "succeeded");
  const told = await question;
  assertEquals(told.outcome, "deny");
  assert(told.outcome === "deny");
  assertStringIncludes(told.message ?? "", '"nightly runner"');
  assertStringIncludes(told.message ?? "", "not the user");
  assertStringIncludes(told.message ?? "", "nobody is here");
  await host.stop();
});
