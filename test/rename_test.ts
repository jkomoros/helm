import { assertEquals, assertStringIncludes } from "@std/assert";
import { MAX_AGENT_TITLE, RENAMED_KIND } from "../src/host/rename.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const renames = (r: Rig, id: string) =>
  r.host.eventsAfter(id, 0).filter((event) => event.kind === RENAMED_KIND);
const title = (r: Rig, id: string) => r.store.session(id)!.title;

Deno.test("an agent renames its own session, and it is logged", async () => {
  const r = await rig();
  const id = await r.start("look at the tests");
  const other = await r.start("something else");
  const call = await r.driver.tool(id, "rename_session", {
    title: " Fix the flaky\nreconnect test ",
    reason: "it turned out to be about reconnecting",
  });
  assertEquals(call.isError, false, call.text);
  assertEquals(title(r, id), "Fix the flaky reconnect test");
  // Only its own.
  assertEquals(title(r, other), "something else");
  const [event] = renames(r, id);
  assertEquals(event.source, "helm");
  assertEquals(event.native, {
    type: "agent",
    from: "look at the tests",
    to: "Fix the flaky reconnect test",
    issuedBy: `session:${id}`,
    reason: "it turned out to be about reconnecting",
  });
  assertEquals(
    event.text,
    "Renamed by the agent: “look at the tests” → “Fix the flaky reconnect " +
      "test” (it turned out to be about reconnecting)",
  );
  await r.host.stop();
});

Deno.test("an agent may not rename a session the user named", async () => {
  const r = await rig();
  const id = await r.start("look at the tests");
  const receipt = await r.execute({
    kind: "rename",
    sessionId: id,
    title: "Mine",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const [event] = renames(r, id);
  assertEquals(event.native, {
    type: "human",
    from: "look at the tests",
    to: "Mine",
    issuedBy: "alice",
  });
  assertEquals(event.text, "Renamed: “look at the tests” → “Mine”");
  // A day later, still not.
  r.clock.now += 86_400_000;
  const call = await r.driver.tool(id, "rename_session", {
    title: "Theirs",
    reason: "x",
  });
  assertEquals(call.isError, true);
  assertStringIncludes(call.text, "Refused: the user named this session");
  assertEquals(title(r, id), "Mine");
  await r.host.stop();
});

Deno.test("an agent renames at most once an hour, to a short title", async () => {
  const r = await rig();
  const id = await r.start();
  const rename = (title: string) =>
    r.driver.tool(id, "rename_session", { title, reason: "it changed" });
  const long = await rename("x".repeat(MAX_AGENT_TITLE + 1));
  assertEquals(long.isError, true);
  assertEquals((await rename("  ")).isError, true);
  assertEquals((await rename("First")).isError, false);
  r.clock.now += 30 * 60_000;
  const soon = await rename("Second");
  assertEquals(soon.isError, true);
  assertStringIncludes(soon.text, "30 minute(s)");
  assertEquals(title(r, id), "First");
  r.clock.now += 31 * 60_000;
  assertEquals((await rename("Second")).isError, false);
  assertEquals(title(r, id), "Second");
  assertEquals(renames(r, id).length, 2);
  await r.host.stop();
});

Deno.test("the name a small model gives does not replace the agent's", async () => {
  const r = await rig();
  let answer: (name: string | null) => void = () => {};
  r.driver.nameSession = () => new Promise((resolve) => (answer = resolve));
  const id = await r.start("please look at the thing");
  const call = await r.driver.tool(id, "rename_session", {
    title: "Reconnect bug",
    reason: "the prompt was vague",
  });
  assertEquals(call.isError, false, call.text);
  answer("The thing");
  await settle();
  assertEquals(title(r, id), "Reconnect bug");
  await r.host.stop();
});
