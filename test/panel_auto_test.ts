// Edits that send themselves: what helm sends by itself from a panel left
// open reaches the agent as one message, the newest value only, and never
// answers a question (docs/agent-panels.md, "Edits that send themselves").
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { rig, settle, status } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const PAGE = '<helm-rank name=\'queue\' items=\'["a","b","c"]\'></helm-rank>' +
  "<helm-send></helm-send>";

const prompts = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id ? [call.input.text] : []
  );

async function open(r: Rig, id: string): Promise<string> {
  const opened = await r.driver.tool(id, "open_panel", {
    title: "Queue",
    html: PAGE,
  });
  assertEquals(opened.isError, false, opened.text);
  return /id (\S+)\./.exec(opened.text)![1];
}

const auto = (r: Rig, id: string, panelId: string, order: string[]) =>
  r.execute({
    kind: "panel-send",
    sessionId: id,
    panelId,
    data: JSON.stringify({ queue: order }),
    auto: true,
  });

Deno.test("an auto send reaches an idle agent as one message, and the same value again is nothing", async () => {
  const r = await rig();
  const id = await r.start();
  const panelId = await open(r, id);
  r.finish(id, "Opened.");
  await settle();
  assertEquals(status(r.host, id), "idle");
  const before = prompts(r, id).length;
  const sent = await auto(r, id, panelId, ["b", "a", "c"]);
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  const said = prompts(r, id).slice(before);
  assertEquals(said.length, 1);
  assertStringIncludes(
    said[0],
    '[helm panel] The user changed your panel "Queue"',
  );
  assertStringIncludes(said[0], "helm sends such changes by itself");
  assertStringIncludes(said[0], "not typed by the user");
  assertStringIncludes(said[0], '{"queue":["b","a","c"]}');
  // Another tab, a reload, a change undone: the value last sent is not sent
  // again, and starts no turn.
  const again = await auto(r, id, panelId, ["b", "a", "c"]);
  assertEquals(again.status, "succeeded");
  assertEquals(again.result, { unchanged: true });
  assertEquals(prompts(r, id).length, before + 1);
  assertEquals(r.host.openPanels()[0].sends.length, 1);
  await r.host.stop();
});

Deno.test("auto sends queued behind a slow delivery give way to the newest: one message", async () => {
  const r = await rig();
  const id = await r.start();
  const panelId = await open(r, id);
  r.finish(id, "Opened.");
  await settle();
  const before = prompts(r, id).length;
  // The provider is slow to take the user's words: what follows queues.
  let release!: () => void;
  r.driver.gate = () => new Promise<void>((done) => (release = done));
  const typed = r.execute({ kind: "prompt", sessionId: id, text: "hi" });
  await settle();
  const sends = [
    auto(r, id, panelId, ["b", "a", "c"]),
    auto(r, id, panelId, ["c", "b", "a"]),
    auto(r, id, panelId, ["c", "a", "b"]),
  ];
  await settle();
  r.driver.gate = null;
  release();
  await typed;
  const results = await Promise.all(sends);
  assertEquals(results.map((each) => each.status), [
    "succeeded",
    "succeeded",
    "succeeded",
  ]);
  assertEquals(results[0].result, { superseded: true });
  assertEquals(results[1].result, { superseded: true });
  const said = prompts(r, id).slice(before);
  assertEquals(said.length, 2, said.join("\n---\n"));
  assertStringIncludes(said[0], "hi");
  assertStringIncludes(said[1], '{"queue":["c","a","b"]}');
  await r.host.stop();
});

Deno.test("an auto send to a working agent joins its turn", async () => {
  const r = await rig();
  const id = await r.start();
  const panelId = await open(r, id);
  // Its turn is still running.
  assertEquals(status(r.host, id), "working");
  const starts = r.driver.calls.filter((c) => c.method === "startSession")
    .length;
  const before = prompts(r, id).length;
  const sent = await auto(r, id, panelId, ["c", "b", "a"]);
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  assertEquals(prompts(r, id).length, before + 1);
  assert(r.driver.isLive(id));
  assertEquals(
    r.driver.calls.filter((c) => c.method === "startSession").length,
    starts,
  );
  assertEquals(status(r.host, id), "working");
  await r.host.stop();
});

Deno.test("a question's answer is never sent by itself, nor are words", async () => {
  const r = await rig();
  const id = await r.start();
  const panelId = await open(r, id);
  const parked = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "helm", action: "panel-sent", panel: panelId }],
    summary: "the queue ordered",
  });
  assertEquals(parked.isError, false, parked.text);
  r.finish(id, "Asked.");
  await settle();
  const before = prompts(r, id).length;
  const refused = await auto(r, id, panelId, ["b", "a", "c"]);
  assertEquals(refused.status, "failed");
  assertEquals(refused.error?.code, "panel-asks");
  const words = await r.execute({
    kind: "panel-send",
    sessionId: id,
    panelId,
    note: "hm",
    auto: true,
  });
  assertEquals(words.error?.code, "auto-data");
  assertEquals(prompts(r, id).length, before);
  // The user's Send still answers it.
  const answered = await r.execute({
    kind: "panel-send",
    sessionId: id,
    panelId,
    data: '{"queue":["b","a","c"]}',
  });
  assertEquals(answered.status, "succeeded", JSON.stringify(answered));
  assertStringIncludes(prompts(r, id).at(-1)!, "That answers it");
  await r.host.stop();
});
