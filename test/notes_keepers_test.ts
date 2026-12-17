import { assertEquals } from "@std/assert";
import { cwd, rig, settle } from "./bus-rig.ts";
import {
  draftQuestions,
  overviewLayout,
  questionAnswer,
} from "../src/client/overview-model.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import type { Command } from "../src/host/types.ts";

const parseCommand = (command: Record<string, unknown>) =>
  (parseClientMessage(
    JSON.stringify({ type: "command", command }),
    "alice",
  ) as { command: Command }).command;

Deno.test("a notes draft's open questions are cut out as chips", () => {
  const cut = draftQuestions(`Lead-in.

## Current thinking

A, over B.

## Open questions

- Weekly or monthly?
- Should it carry
  your name?
1. *Which* subtitle?

## Parked

- C.`)!;
  assertEquals(cut.questions, [
    "Weekly or monthly?",
    "Should it carry your name?",
    "*Which* subtitle?",
  ]);
  assertEquals(cut.before.trim().endsWith("A, over B."), true);
  assertEquals(cut.after.trim(), "## Parked\n\n- C.");
  // Prose closing the section stays, after the chips.
  const closing = draftQuestions(
    "**Open questions**\n\n- X?\n\nWhat do you think?",
  )!;
  assertEquals(closing.questions, ["X?"]);
  assertEquals(closing.after.trim(), "What do you think?");
  // No section, or prose before its list: drawn whole.
  assertEquals(draftQuestions("## Current thinking\n\n- A"), null);
  assertEquals(draftQuestions("## Open questions\n\nSome.\n\n- A?"), null);
  assertEquals(draftQuestions("## Open questions\n\n## Parked\n- A"), null);
});

Deno.test("a tapped question sends Re: <question> — <answer>", () => {
  assertEquals(
    questionAnswer("Weekly or\n monthly?", " monthly "),
    "Re: Weekly or monthly? — monthly",
  );
});

Deno.test("the page sends keep and unkeep as commands helm accepts", () => {
  const keep = parseCommand({
    id: "k1",
    kind: "keep",
    sessionId: "s1",
    text: "a line",
    seq: 4,
  });
  assertEquals(keep.kind, "keep");
  const unkeep = parseCommand({
    id: "k2",
    kind: "unkeep",
    sessionId: "s1",
    keeper: 9,
  });
  assertEquals(unkeep.kind, "unkeep");
});

Deno.test("keep and unkeep fold into the overview's Keepers, from the log", async () => {
  const r = await rig({ repos: { [cwd]: { kind: "notes" } } });
  const id = await r.start();
  r.finish(id, "A line worth keeping. And more.");
  await settle();
  const seq =
    r.host.eventsAfter(id, 0).findLast((e) => e.kind === "assistant")!.seq;
  const first = await r.execute({
    kind: "keep",
    sessionId: id,
    text: "  A line worth keeping. ",
    seq,
  });
  assertEquals(first.status, "succeeded", JSON.stringify(first));
  await r.execute({ kind: "keep", sessionId: id, text: "The whole thing." });
  let keepers = r.host.sessionOverview(id)!.keepers!;
  assertEquals(keepers.map((k) => k.text), [
    "A line worth keeping.",
    "The whole thing.",
  ]);
  assertEquals(keepers[0].source, seq);
  assertEquals(keepers[1].source, null);
  // The overview lays them out; with none, the section is not there.
  const layout = overviewLayout(
    r.host.sessionOverview(id)!,
    null,
    null,
    "idle",
  );
  assertEquals(layout.sections.includes("keepers"), true);
  // Unkeep takes one off; the log keeps both events.
  const off = await r.execute({
    kind: "unkeep",
    sessionId: id,
    keeper: keepers[0].seq,
  });
  assertEquals(off.status, "succeeded", JSON.stringify(off));
  keepers = r.host.sessionOverview(id)!.keepers!;
  assertEquals(keepers.map((k) => k.text), ["The whole thing."]);
  // Twice is refused, as is nothing to keep, and the agent cannot keep.
  const again = await r.execute({
    kind: "unkeep",
    sessionId: id,
    keeper: first.result!.seq,
  });
  assertEquals(again.error?.code, "not-kept");
  const empty = await r.execute({ kind: "keep", sessionId: id, text: "  " });
  assertEquals(empty.error?.code, "empty");
  const agent = await r.host.execute({
    id: "agent-keep",
    issuedBy: "session:other",
    kind: "keep",
    sessionId: id,
    text: "mine",
  });
  assertEquals(agent.error?.code, "not-the-user");
  assertEquals(
    r.host.eventsAfter(id, 0).filter((e) => e.kind === "helm.keeper").length,
    3,
  );
  // Nothing was sent to the agent.
  assertEquals(
    r.driver.calls.filter((c) => c.method === "prompt").length,
    0,
  );
  await r.host.stop();
  // Read again from the log after a restart, the same list.
  const again2 = await rig({
    store: r.store,
    repos: { [cwd]: { kind: "notes" } },
  });
  assertEquals(
    again2.host.sessionOverview(id)!.keepers!.map((k) => k.text),
    ["The whole thing."],
  );
  await again2.host.stop();
});

Deno.test("a code session's overview has no keepers field", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(id, "Hello.");
  await settle();
  assertEquals("keepers" in r.host.sessionOverview(id)!, false);
  await r.host.stop();
});
