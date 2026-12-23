// A model name looked up in a profile's offered models: by id, by full id,
// and a bare family alias the profile does not list by the newest full id
// of that family it does. Then the bus: a child whose model is such an
// alias, inherited or named, starts on an account that lists only full ids,
// or on another that offers the model.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { ModelDescription } from "../src/host/types.ts";
import { offeredModel, wordsNameModel } from "../src/shared/offered-model.ts";
import { cwd, rig, settle } from "./bus-rig.ts";

function model(id: string, resolved: string | null = id): ModelDescription {
  return {
    id,
    resolved,
    label: id,
    description: "",
    secondary: false,
    default: false,
  };
}

// One login lists Fable by its alias, the other by its full ids alone.
const WITH_ALIAS = [
  model("opus", "claude-opus-5-5"),
  model("fable", "claude-fable-5-2"),
  model("haiku", "claude-haiku-5-5"),
];
const FULL_IDS = [
  { ...model("opus", "claude-opus-5-5"), default: true },
  model("claude-fable-5-1"),
  model("claude-fable-5-2"),
  model("claude-fable-5"),
  model("haiku", "claude-haiku-5-5"),
  model("claude-haiku-4-5-20251001"),
  model("opus[1m]", "claude-opus-5-5"),
];

Deno.test("an alias a profile lists is kept as it is", () => {
  assertEquals(offeredModel(WITH_ALIAS, "fable")?.id, "fable");
  assertEquals(offeredModel(WITH_ALIAS, "claude-fable-5-2")?.id, "fable");
});

Deno.test("a family alias a profile does not list resolves to its newest full id", () => {
  assertEquals(offeredModel(FULL_IDS, "fable")?.id, "claude-fable-5-2");
  assertEquals(offeredModel(FULL_IDS, "claude-fable")?.id, "claude-fable-5-2");
  assertEquals(offeredModel(FULL_IDS, "Fable")?.id, "claude-fable-5-2");
  // A dated snapshot is older, not newer, and a variant is not the family.
  assertEquals(offeredModel(FULL_IDS, "claude-haiku")?.id, "haiku");
  assertEquals(offeredModel(FULL_IDS, "opus")?.id, "opus");
});

Deno.test("a full id is never swapped for another version", () => {
  assertEquals(
    offeredModel(FULL_IDS, "claude-fable-5-1")?.id,
    "claude-fable-5-1",
  );
  assertEquals(offeredModel(FULL_IDS, "claude-fable-5-3"), undefined);
  assertEquals(offeredModel(FULL_IDS, "sonnet"), undefined);
  // Other providers' ids match literally, as before.
  assertEquals(offeredModel([model("gpt-5.2-codex")], "gpt"), undefined);
  assertEquals(
    offeredModel([model("gpt-5.2-codex")], "gpt-5.2-codex")?.id,
    "gpt-5.2-codex",
  );
});

const A = "~/.claude-a";
const B = "~/.claude-b";

async function twoLogins(models: Record<string, ModelDescription[]>) {
  const r = await rig({ sandbox: false, profiles: [A, B] });
  r.driver.modelsFor = (dir) =>
    Object.entries(models).find(([profile]) => dir?.endsWith(profile.slice(2)))
      ?.[1];
  // The parent's login is the busier, so a child goes to the other.
  r.store.writeLimit({
    profile: A,
    window: "seven_day",
    status: "allowed",
    utilization: 0.9,
    resetsAt: Math.floor(r.clock.now / 1000) + 86_400,
  });
  const startsOf = (id: string) =>
    r.driver.calls.filter((c) => c.method === "startSession" && c.id === id)
      .map((c) => (c as { input: { model?: string } }).input.model);
  const session = (id: string) =>
    r.host.listSessions().find((s) => s.id === id)!;
  const parentOnFable = async () => {
    const parent = await r.execute({
      kind: "start",
      cwd,
      trustDirectory: true,
      prompt: "hi",
      profile: A,
      model: "fable",
    });
    assertEquals(parent.status, "succeeded", JSON.stringify(parent));
    await settle();
    const id = r.host.listSessions().find((s) => !s.parentId)!.id;
    assertEquals(session(id).model, "fable");
    return id;
  };
  const spawn = async (parent: string, args: Record<string, unknown> = {}) => {
    const before = new Set(r.host.listSessions().map((s) => s.id));
    const outcome = await r.driver.tool(parent, "spawn_session", {
      prompt: "do the thing",
      ...args,
    });
    await settle();
    const child = r.host.listSessions().find((s) => !before.has(s.id));
    return { outcome, child: child?.id };
  };
  return { ...r, startsOf, session, parentOnFable, spawn };
}

Deno.test("a child inherits a parent's alias as the full id another login lists", async () => {
  const r = await twoLogins({ [A]: WITH_ALIAS, [B]: FULL_IDS });
  const parent = await r.parentOnFable();
  const { outcome, child } = await r.spawn(parent);
  assertEquals(outcome.isError, false, outcome.text);
  assertStringIncludes(outcome.text, "Started session");
  assertEquals(r.session(child!).profile, B);
  assertEquals(r.startsOf(child!), ["claude-fable-5-2"]);
  await r.host.stop();
});

Deno.test("a child naming the alias gets the family's newest full id on a login without it", async () => {
  const r = await twoLogins({ [A]: WITH_ALIAS, [B]: FULL_IDS });
  const parent = await r.parentOnFable();
  const { outcome, child } = await r.spawn(parent, { model: "fable" });
  assertEquals(outcome.isError, false, outcome.text);
  assertEquals(r.session(child!).profile, B);
  assertEquals(r.startsOf(child!), ["claude-fable-5-2"]);
  await r.host.stop();
});

Deno.test("a model one login lacks goes to another that offers it", async () => {
  const onlyA = [...WITH_ALIAS, model("claude-fable-5-3")];
  const r = await twoLogins({ [A]: onlyA, [B]: FULL_IDS });
  const parent = await r.parentOnFable();
  const { outcome, child } = await r.spawn(parent, {
    model: "claude-fable-5-3",
  });
  assertEquals(outcome.isError, false, outcome.text);
  // B is the freer, but offers no 5-3: A does.
  assertEquals(r.session(child!).profile, A);
  assertEquals(r.startsOf(child!), ["claude-fable-5-3"]);
  await r.host.stop();
});

Deno.test("a model no login offers is refused, saying what to pass", async () => {
  const r = await twoLogins({ [A]: WITH_ALIAS, [B]: FULL_IDS });
  const parent = await r.parentOnFable();
  const { outcome } = await r.spawn(parent, { model: "claude-fable-5-9" });
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "offers model claude-fable-5-9");
  assertStringIncludes(outcome.text, "pass model: claude-fable-5-2");
  await r.host.stop();
});

Deno.test("a costlier model is still held when the parent's model is an alias", async () => {
  const cheap = [model("haiku", "claude-haiku-5-5"), ...FULL_IDS.slice(1, 3)];
  const r = await twoLogins({ [A]: cheap, [B]: FULL_IDS });
  const started = await r.execute({
    kind: "start",
    cwd,
    trustDirectory: true,
    prompt: "hi",
    profile: A,
    model: "haiku",
  });
  assertEquals(started.status, "succeeded");
  await settle();
  const parent = r.host.listSessions().find((s) => !s.parentId)!.id;
  const { outcome, child } = await r.spawn(parent, { model: "fable" });
  assertStringIncludes(outcome.text, "Proposed session");
  assert(child);
  assertEquals(r.startsOf(child), []);
  assertEquals(r.session(child).busVetProposed, true);
  await r.host.stop();
});

Deno.test("words name a model by its id, label or family, as a whole word", () => {
  const fable = ["fable", "claude-fable-5-2", "Fable 5.2"];
  assert(wordsNameModel("start it on Fable", fable));
  assert(wordsNameModel("use claude-fable-5-2 please", fable));
  assert(wordsNameModel("I asked for FABLE 5.2.", fable));
  assert(wordsNameModel("run opus", ["claude-opus-5-5"]));
  assert(!wordsNameModel("start a child for this", fable));
  assert(!wordsNameModel("a fabled result", fable));
  assert(!wordsNameModel("use opus", fable));
});
