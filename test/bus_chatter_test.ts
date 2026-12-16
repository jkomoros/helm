import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  BUS_CHATTER,
  BUS_DELIVERED,
  busInstructions,
  DEFAULT_BUS_CONFIG,
  isWork,
} from "../src/host/bus.ts";
import { Store } from "../src/host/store.ts";
import { rig, settle } from "./bus-rig.ts";
import { claudeEvents } from "./fake-driver.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

let calls = 0;
/** A session's agent calls a tool, and it answers. */
function call(r: Rig, id: string, name: string) {
  const useId = `toolu_${++calls}`;
  r.driver.emit(id, claudeEvents.toolUse(name, useId, {}));
  r.driver.emit(id, claudeEvents.toolResult(useId, "done"));
}

/**
 * A lead, idle, with a child that worked on its brief and reported. Each
 * round after: the lead sends, its turn ends, the child answers in its
 * report. `work` says who uses a real tool in that round.
 */
async function family(r: Rig) {
  const lead = await r.start();
  r.finish(lead, "started");
  await settle();
  const child = await r.spawn(lead);
  call(r, child, "Bash");
  r.finish(child, "did the part");
  await settle();
  r.finish(lead, "read it");
  await settle();
  const round = async (
    work: { lead?: string; child?: string } = {},
  ) => {
    if (work.lead) call(r, lead, work.lead);
    const sent = await r.driver.tool(lead, "send_message", {
      to: child,
      text: "thanks",
    });
    if (sent.isError) return sent;
    r.finish(lead, "sent");
    await settle();
    if (work.child) call(r, child, work.child);
    r.finish(child, "you're welcome");
    await settle();
    return sent;
  };
  return { lead, child, round };
}

const chatter = (r: Rig, id: string) =>
  r.kinds(id).filter((kind) => kind === BUS_CHATTER).length;

Deno.test("three round trips with no work refuse the next message, and note it once at the root", async () => {
  const r = await rig();
  const { lead, child, round } = await family(r);
  for (let i = 0; i < 3; i++) {
    assertEquals((await round()).isError, false, `round ${i}`);
  }
  const refused = await round();
  assertEquals(refused.isError, true);
  assertStringIncludes(refused.text, "bus.chatterRounds");
  assertStringIncludes(refused.text, "6 messages");
  assertEquals(chatter(r, lead), 1);
  // Asked again, the same stall is not noted twice.
  assertEquals((await round()).isError, true);
  assertEquals(chatter(r, lead), 1);
  // The child's side may not keep it going either.
  const back = await r.driver.tool(child, "send_message", {
    to: "parent",
    text: "anything else?",
  });
  assertEquals(back.isError, true);
  await r.host.stop();
});

Deno.test("a real tool call by either side lets the talk go on", async () => {
  for (const side of ["lead", "child"] as const) {
    const r = await rig();
    const { round } = await family(r);
    for (let i = 0; i < 2; i++) await round();
    // One round of work, by one side, and the count starts over.
    assertEquals((await round({ [side]: "Edit" })).isError, false, side);
    for (let i = 0; i < 2; i++) {
      assertEquals((await round()).isError, false, `${side} ${i}`);
    }
    await r.host.stop();
  }
});

Deno.test("helm's own talk tools are not work", async () => {
  const r = await rig();
  const { round } = await family(r);
  for (let i = 0; i < 3; i++) {
    await round({
      lead: "mcp__helm__read_session",
      child: "mcp__helm__send_message",
    });
  }
  assertEquals(
    (await round({ lead: "mcp__helm__list_sessions" })).isError,
    true,
  );
  await r.host.stop();
});

Deno.test("a tool is work however a provider names it, but helm's talk is not", () => {
  // Claude's, Codex's (server.tool) and ACP's normalized names.
  for (
    const name of ["Bash", "Edit", "Shell", "github.create_issue", "WebSearch"]
  ) {
    assert(isWork(name), name);
  }
  assert(isWork("mcp__helm__run_on_machine"));
  for (
    const name of [
      "mcp__helm__send_message",
      "mcp__helm__wait_for_session",
      "helm.read_session",
    ]
  ) {
    assert(!isWork(name), name);
  }
});

Deno.test("a Codex-style tool event in the log counts as work", async () => {
  const r = await rig();
  const { lead, round } = await family(r);
  for (let i = 0; i < 3; i++) await round();
  // As the host would log a Codex shell command: a tool_name on an event.
  r.store.appendEvent(lead, {
    source: "provider",
    kind: "tool_use",
    role: "assistant",
    text: "ls",
    toolName: "Shell",
    toolUseId: "item_1",
    parentToolUseId: null,
    native: {},
  });
  assertEquals((await round()).isError, false);
  await r.host.stop();
});

Deno.test("the user typing to either session starts the count over", async () => {
  for (const side of ["lead", "child"] as const) {
    const r = await rig();
    const ids = await family(r);
    for (let i = 0; i < 3; i++) await ids.round();
    await r.execute({ kind: "prompt", sessionId: ids[side], text: "go on" });
    r.finish(ids[side], "going");
    await settle();
    assertEquals((await ids.round()).isError, false, side);
    await r.host.stop();
  }
});

Deno.test("a report is never held by the rule", async () => {
  const r = await rig();
  const { lead, child, round } = await family(r);
  for (let i = 0; i < 2; i++) await round();
  // A third "thanks", and the child, woken by it, would answer it by message.
  await r.driver.tool(lead, "send_message", { to: child, text: "thanks" });
  r.finish(lead, "sent");
  await settle();
  const asked = await r.driver.tool(child, "send_message", {
    to: "parent",
    text: "anything else?",
  });
  assertEquals(asked.isError, true);
  assertStringIncludes(asked.text, "bus.chatterRounds");
  // Its turn's end still goes up as a report.
  const before = r.kinds(lead).filter((k) => k === BUS_DELIVERED).length;
  r.finish(child, "nothing more from me");
  await settle();
  assertEquals(
    r.kinds(lead).filter((k) => k === BUS_DELIVERED).length,
    before + 1,
  );
  await r.host.stop();
});

Deno.test("chatterRounds 0 turns the rule off", async () => {
  const r = await rig({ bus: { chatterRounds: 0 } });
  const { round } = await family(r);
  for (let i = 0; i < 6; i++) {
    assertEquals((await round()).isError, false, `round ${i}`);
  }
  assert(
    !busInstructions({ ...DEFAULT_BUS_CONFIG, chatterRounds: 0 })
      .includes("round trips"),
  );
  await r.host.stop();
});

Deno.test("the count holds across a restart, read from the log alone", async () => {
  const store = new Store(":memory:");
  const before = await rig({ store });
  const { lead, child, round } = await family(before);
  for (let i = 0; i < 2; i++) await round();
  // The third "thanks" is given, and helm stops while the child works.
  await before.driver.tool(lead, "send_message", { to: child, text: "thanks" });
  before.finish(lead, "sent");
  await settle();
  await before.host.stop();

  const after = await rig({ store, resume: true });
  await settle();
  const refused = await after.driver.tool(child, "send_message", {
    to: "parent",
    text: "anything else?",
  });
  assertEquals(refused.isError, true);
  assertStringIncludes(refused.text, "bus.chatterRounds");
  await after.host.stop();
});

Deno.test("a converging review loop of seven rounds is never refused", async () => {
  const r = await rig();
  const { round } = await family(r);
  // As on the live edge d5bc0d67: findings, then the child fixes with tools.
  for (let i = 0; i < 7; i++) {
    assertEquals((await round({ child: "Edit" })).isError, false, `round ${i}`);
  }
  await r.host.stop();
});

Deno.test("two peers trading talk with no work are stopped the same way", async () => {
  const r = await rig();
  const a = await r.start("one piece of work");
  r.finish(a, "a");
  const b = await r.start("another piece of work");
  r.finish(b, "b");
  await settle();
  const ask = async (from: string, to: string) => {
    const sent = await r.driver.tool(from, "send_message", { to, text: "hi" });
    r.finish(from, "asked");
    await settle();
    return sent;
  };
  for (let i = 0; i < 3; i++) {
    assertEquals((await ask(a, b)).isError, false, `a ${i}`);
    assertEquals((await ask(b, a)).isError, false, `b ${i}`);
  }
  const refused = await ask(a, b);
  assertEquals(refused.isError, true);
  assertStringIncludes(refused.text, "bus.chatterRounds");
  // Each family's root is told: here, both peers are roots.
  assertEquals(chatter(r, a), 1);
  assertEquals(chatter(r, b), 1);
  await r.host.stop();
});

Deno.test("the default budget is 300 turns, and the instructions say so and how to end well", () => {
  assertEquals(DEFAULT_BUS_CONFIG.unattendedTurns, 300);
  assertEquals(DEFAULT_BUS_CONFIG.chatterRounds, 3);
  const text = busInstructions(DEFAULT_BUS_CONFIG);
  assertStringIncludes(text, "300 turns started by bus messages");
  assertStringIncludes(text, "## Ending well");
  assertStringIncludes(text, "no thanks");
  assertStringIncludes(text, "do not start it a\nthird time");
  assertStringIncludes(text, "trade 3 round trips");
});
