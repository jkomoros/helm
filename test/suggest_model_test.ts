import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { asksLabel, waitsOnYou } from "../src/client/attention.ts";
import { busInstructions, DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const REASON = "Routine renames from here on; the small model will do.";

/** A session on the large model that suggests the small one, and ends. */
async function suggesting(r: Rig, model = "small") {
  const id = await r.start("rename the helpers");
  await r.execute({ kind: "set-model", sessionId: id, model: "large" });
  const call = await r.driver.tool(id, "suggest_model", {
    model,
    reason: REASON,
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "Switch to Small 1?");
  r.driver.calls = [];
  r.finish(id, "Suggested switching to Small 1.");
  await settle();
  return id;
}

Deno.test("suggest_model puts a Switch card in Needs you", async () => {
  const r = await rig();
  const id = await suggesting(r);
  const after = record(r, id);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, {
    kind: "action",
    action: "Switch to Small 1?",
    approve: {
      act: "Switch to Small 1",
      detail: REASON,
      model: { id: "small", label: "Small 1", fromLabel: "Large 1" },
    },
  });
  assertEquals(waitsOnYou(after, 0), true);
  assertEquals(asksLabel(after), "Switch to Small 1?");
  // It never switches on its own.
  assertEquals(after.model, "large");
  await r.host.stop();
});

Deno.test("Switch changes the model as the picker does, and tells it", async () => {
  const r = await rig();
  const id = await suggesting(r);
  // What the card's Switch sends: the picker's command, then the words.
  const set = await r.execute({
    kind: "set-model",
    sessionId: id,
    model: "small",
  });
  assertEquals(set.status, "succeeded", JSON.stringify(set));
  const told = await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "Switched you to Small 1. Carry on.",
    quick: true,
  });
  assertEquals(told.status, "succeeded", JSON.stringify(told));
  await settle();
  assertEquals(record(r, id).model, "small");
  const methods = r.driver.calls.filter((c) => c.id === id).map((c) =>
    c.method
  );
  assertEquals(methods.slice(0, 2), ["setModel", "prompt"]);
  const given = r.driver.calls.find((c) => c.method === "prompt")!;
  assert(given.method === "prompt");
  assertStringIncludes(given.input.text, "Switched you to Small 1");
  r.finish(id, "Carrying on.");
  await settle();
  assertEquals(record(r, id).asks, false);
  assertEquals(record(r, id).awaits, undefined);
  await r.host.stop();
});

Deno.test("Keep tells it, and leaves the model", async () => {
  const r = await rig();
  const id = await suggesting(r);
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "Kept you on Large 1, not Small 1. Carry on.",
    quick: true,
  });
  await settle();
  assertEquals(record(r, id).model, "large");
  assert(!r.driver.calls.some((c) => c.method === "setModel"));
  r.finish(id, "Staying on Large 1.");
  await settle();
  assertEquals(record(r, id).awaits, undefined);
  await r.host.stop();
});

Deno.test("a newer suggestion replaces the older one", async () => {
  const r = await rig();
  const id = await r.start("rename the helpers");
  await r.execute({ kind: "set-model", sessionId: id, model: "small" });
  const first = await r.driver.tool(id, "suggest_model", {
    model: "Large 1",
    reason: "A hard design ahead.",
  });
  assertEquals(first.isError, false, first.text);
  // By its full id, too.
  const second = await r.driver.tool(id, "suggest_model", {
    model: "fake-large-1",
    reason: "The design is harder than it looked.",
  });
  assertEquals(second.isError, false, second.text);
  r.finish(id, "Suggested Large 1.");
  await settle();
  const after = record(r, id);
  assert(after.awaits?.kind === "action");
  assertEquals(
    after.awaits.approve?.detail,
    "The design is harder than it looked.",
  );
  assertEquals(after.awaits.approve?.model?.id, "large");
  await r.host.stop();
});

Deno.test("an unoffered model is refused with the offered ones", async () => {
  const r = await rig();
  const id = await r.start("rename the helpers");
  await r.execute({ kind: "set-model", sessionId: id, model: "large" });
  const wrong = await r.driver.tool(id, "suggest_model", {
    model: "huge",
    reason: "Bigger is better.",
  });
  assertEquals(wrong.isError, true);
  assertStringIncludes(wrong.text, "large (Large 1), small (Small 1)");
  const same = await r.driver.tool(id, "suggest_model", {
    model: "large",
    reason: "Stay.",
  });
  assertEquals(same.isError, true);
  assertStringIncludes(same.text, "on Large 1 already");
  r.finish(id, "Done.");
  await settle();
  assertEquals(record(r, id).asks, false);
  await r.host.stop();
});

Deno.test("a Codex session suggests from its own provider's models", async () => {
  const r = await rig({ providers: ["codex"] });
  const codex = r.other("codex");
  codex.models = [{
    id: "gpt-fast",
    resolved: null,
    label: "GPT Fast",
    description: "",
    secondary: false,
    default: true,
  }, {
    id: "gpt-deep",
    resolved: null,
    label: "GPT Deep",
    description: "",
    secondary: false,
    default: false,
  }];
  // As the real Codex driver, which hands helm's tools over its MCP server.
  Object.assign(codex.source.capabilities, { sessionTools: true });
  const parent = await r.start("lead the cache work");
  const id = await r.spawn(parent, { provider: "codex" });
  assertEquals(record(r, id).provider, "codex");
  const wrong = await codex.tool(id, "suggest_model", {
    model: "small",
    reason: "x",
  });
  assertEquals(wrong.isError, true);
  assertStringIncludes(wrong.text, "gpt-fast (GPT Fast), gpt-deep (GPT Deep)");
  const call = await codex.tool(id, "suggest_model", {
    model: "gpt-deep",
    reason: "The cache design is subtle.",
  });
  assertEquals(call.isError, false, call.text);
  const set = await r.execute({
    kind: "set-model",
    sessionId: id,
    model: "gpt-deep",
  });
  assertEquals(set.status, "succeeded", JSON.stringify(set));
  assert(
    codex.calls.some((c) => c.method === "setModel" && c.model === "gpt-deep"),
  );
  await r.host.stop();
});

Deno.test("the standing instructions name suggest_model", () => {
  assertStringIncludes(
    busInstructions(DEFAULT_BUS_CONFIG).replace(/\s+/g, " "),
    "call suggest_model",
  );
});
