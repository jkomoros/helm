import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { type AskingMember, foldedAsks } from "../src/host/folded-asks.ts";
import { rig, settle } from "./bus-rig.ts";

const member = (
  id: string,
  parentId: string | null,
  asks: AskingMember["awaits"] | "question" | null,
  extra: Partial<AskingMember> = {},
): AskingMember => ({
  id,
  parentId,
  archived: false,
  asks: asks !== null,
  ...(asks && asks !== "question" ? { awaits: asks } : {}),
  ...extra,
});

Deno.test("an ancestor's ask folds into the open pitch below it", () => {
  const folds = foldedAsks([
    member("root", null, null),
    member("parent", "root", { kind: "pitch" }),
    member("child", "parent", { kind: "pitch" }),
  ]);
  assertEquals([...folds], [["parent", "child"]]);
});

Deno.test("a chain of relays folds into the deepest pitch", () => {
  const folds = foldedAsks([
    member("top", null, "question"),
    member("mid", "top", { kind: "plan" }),
    member("leaf", "mid", { kind: "pitch" }),
  ]);
  assertEquals(folds.get("top"), "leaf");
  assertEquals(folds.get("mid"), "leaf");
  assertEquals(folds.has("leaf"), false);
});

Deno.test("an ask by a tool, or a question below, folds nothing", () => {
  const folds = foldedAsks([
    member("a", null, { kind: "action" }),
    member("b", "a", { kind: "pitch" }),
    member("c", null, "question"),
    member("d", "c", "question"),
    member("e", null, "question"),
    member("f", "e", { kind: "pitch" }, { parked: true }),
    member("g", null, "question"),
    member("h", "g", { kind: "pitch" }, { archived: true }),
  ]);
  assertEquals(folds.size, 0);
});

Deno.test("a guessed go folds; one with nothing to ask does not", () => {
  const folds = foldedAsks([
    member("p", null, { kind: "action", approve: { guessed: true } }),
    member("q", null, null),
    member("c1", "p", { kind: "pitch" }),
    member("c2", "q", { kind: "pitch" }),
  ]);
  assertEquals([...folds], [["p", "c1"]]);
});

type Rig = Awaited<ReturnType<typeof rig>>;

async function pitch(r: Rig, id: string, text: string) {
  const marked = await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, text);
  await settle();
  return marked;
}

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((each) => each.id === id)!;

Deno.test("mark_message refuses a pitch while one below is open", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await settle();
  await pitch(r, child, "Slices 1 and 2.\n\nShould they go ahead?");
  assert(record(r, child).asks);
  const refused = await r.driver.tool(parent, "mark_message", {
    label: "pitch",
  });
  assertEquals(refused.isError, false);
  assertStringIncludes(refused.text, "Not marked");
  assertStringIncludes(refused.text, child);
  assertStringIncludes(refused.text, "pitch v1");
  r.finish(parent, "My child pitched slices 1 and 2. Should they go ahead?");
  await settle();
  assertEquals(
    r.host.sessionOverview(parent)!.marks.filter((m) => m.label === "pitch"),
    [],
  );
  // A report is still the parent's to mark.
  const report = await r.driver.tool(parent, "mark_message", {
    label: "report",
  });
  assertStringIncludes(report.text, "Noted");
  // Once decided below, the parent may pitch again.
  const mark = r.host.sessionOverview(child)!.marks.find((m) =>
    m.label === "pitch"
  )!;
  await r.execute({
    kind: "decide",
    sessionId: child,
    mark: mark.seq,
    verdict: "approve",
  });
  await settle();
  const allowed = await r.driver.tool(parent, "mark_message", {
    label: "pitch",
  });
  assertStringIncludes(allowed.text, "Noted");
  await r.host.stop();
});

Deno.test("answering a pitch marked below after the parent asked clears both", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await settle();
  // The parent asks first; the child marks its pitch only after.
  r.finish(parent, "Waiting on my child's design. Should it go ahead?");
  await settle();
  await pitch(r, child, "Pitch v2.\n\nShould slices 1 and 2 go ahead?");
  // The child's report starts the parent's turn, which relays it.
  r.finish(parent, "My child pitched v2. Should slices 1 and 2 go ahead?");
  await settle();
  assert(record(r, parent).asks);
  assert(record(r, child).asks);
  await r.execute({ kind: "prompt", sessionId: child, text: "Go ahead." });
  await settle();
  assertEquals(record(r, parent).asks, false);
  await r.host.stop();
});

Deno.test("a decision on the parent's pitch takes the child's off too; words alone do not", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await settle();
  await pitch(r, parent, "Two slices.\n\nShould they go ahead?");
  // The child marks after: its pitch is the one before the user.
  await pitch(r, child, "Slices 1 and 2, in detail.\n\nGo ahead?");
  assert(record(r, parent).asks);
  assert(record(r, child).asks);
  // Words to the parent leave the child's pitch standing.
  await r.execute({ kind: "prompt", sessionId: parent, text: "Status?" });
  r.finish(parent, "Both slices are ready. Should they go ahead?");
  await settle();
  assert(record(r, child).asks);
  // The parent marks again only by deciding first: here its old mark is
  // decided by the user, which settles the child's too.
  const mark = r.host.sessionOverview(parent)!.marks.find((m) =>
    m.label === "pitch"
  )!;
  await r.execute({
    kind: "decide",
    sessionId: parent,
    mark: mark.seq,
    verdict: "approve",
  });
  await settle();
  assertEquals(record(r, child).asks, false);
  await r.host.stop();
});
