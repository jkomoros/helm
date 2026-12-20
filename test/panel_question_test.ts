// A question whose body is a page outlives its turn: the agent opens a panel,
// parks on it (`panel-sent`) and ends its turn; the user's answer from the
// panel comes back as their message (docs/agent-panels.md, step 5).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Store } from "../src/host/store.ts";
import type { InputOrigin, WaitEndEvent } from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const PAGE = "<button onclick='helm.send({pick: 2})'>Two</button>";

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

const ends = (r: Rig, id: string) =>
  r.host.eventsAfter(id, 0).filter((e) => e.kind === "helm.wait-end")
    .map((e) => e.native as WaitEndEvent);

const panelNeeds = (r: Rig, id: string) =>
  r.host.needs().filter((need) => need.sessionId === id);

/** The agent asks: opens the panel, parks on it, ends its turn. */
async function ask(r: Rig, id: string, extra: Record<string, unknown> = {}) {
  const opened = await r.driver.tool(id, "open_panel", {
    title: "Pick a layout",
    html: PAGE,
  });
  assertEquals(opened.isError, false, opened.text);
  const panel = /id (\S+)\./.exec(opened.text)![1];
  const parked = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "helm", action: "panel-sent", panel }],
    summary: "the layout picked",
    ...extra,
  });
  assertEquals(parked.isError, false, parked.text);
  assertStringIncludes(parked.text, "you: answer the panel “Pick a layout”");
  r.finish(id, "Asked.");
  await settle();
  return panel;
}

const send = (r: Rig, id: string, panelId: string, extra = {}) =>
  r.execute({
    kind: "panel-send",
    sessionId: id,
    panelId,
    data: '{"pick":2}',
    ...extra,
  });

Deno.test("a panel parked on is in Needs you, and its answer comes back once, as the user's message, across a restart", async () => {
  const store = new Store(":memory:");
  let r = await rig({ store });
  const id = await r.start();
  const panel = await ask(r, id);
  const waiting = record(r, id);
  assertEquals(waiting.status, "idle");
  assertEquals(waiting.wait?.user, true);
  assertEquals(waiting.awaits, {
    kind: "action",
    action: "Answer the panel “Pick a layout”",
    panel,
  });
  const [need] = panelNeeds(r, id);
  assertEquals(need.kind, "action");
  assertEquals(need.title, "Answer the panel “Pick a layout”");
  // What another UI needs to list it as helm's own card does.
  assertEquals(need.data, {
    panel,
    panelTitle: "Pick a layout",
    page: `/panel/${panel}?r=${r.host.openPanels()[0].revision}`,
    since: waiting.wait!.parkedAt,
    summary: "the layout picked",
  });

  // helm restarts: the wait, the need and the panel's page are all there.
  await r.host.stop();
  r = await rig({ store });
  assertEquals(record(r, id).wait?.user, true);
  assertEquals(panelNeeds(r, id).map((each) => each.data?.panel), [panel]);
  assertEquals(r.host.panelHtml(panel), PAGE);
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(ends(r, id), []);
  assertEquals(given(r, id), []);

  const sent = await send(r, id, panel, { note: "two, if it is cheap" });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  await r.host.waitWatch.tick();
  await settle();
  // Once, with human origin, and nothing else wakes it.
  const got = given(r, id);
  assertEquals(got.length, 1, JSON.stringify(got));
  assertEquals(got[0].origin.kind, "human");
  assertStringIncludes(
    got[0].text,
    '[helm panel] The user sent from your panel "Pick a layout"',
  );
  assertStringIncludes(got[0].text, '{"pick":2}');
  assertStringIncludes(got[0].text, '(their own words): "two, if it is cheap"');
  assertStringIncludes(got[0].text, "the panel is closed");
  assertStringIncludes(got[0].text, "This ends your wait for");
  // It is in the log, the wait is met, the panel closed, the need gone.
  assert(
    r.host.eventsAfter(id, 0).some((e) =>
      e.kind === "helm.prompt" && e.text?.includes('{"pick":2}')
    ),
  );
  assertEquals(ends(r, id).map((e) => e.why), ["user"]);
  assertEquals(r.host.openPanels(), []);
  assertEquals(
    r.host.eventsAfter(id, 0).filter((e) => e.kind === "helm.panel.closed")
      .map((e) => (e.native as { by: string }).by),
    ["answered"],
  );
  r.finish(id, "Thanks.");
  await settle();
  assertEquals(panelNeeds(r, id), []);
  assertEquals(record(r, id).wait, undefined);
  // A second send finds no panel.
  assertEquals((await send(r, id, panel)).status, "failed");
  await r.host.stop();
});

Deno.test("the user answers a parked panel in words instead: the wait ends, and the panel stays for the agent", async () => {
  const r = await rig();
  const id = await r.start();
  const panel = await ask(r, id);
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "what does the third one cost?",
  });
  await settle();
  assertEquals(ends(r, id).map((e) => e.why), ["user"]);
  const got = given(r, id);
  assertEquals(got.length, 1);
  assertStringIncludes(got[0].text, "what does the third one cost?");
  assertStringIncludes(got[0].text, "This ends your wait for");
  // The agent may answer and park on the same panel again.
  assertEquals(r.host.openPanels().map((each) => each.id), [panel]);
  const again = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "helm", action: "panel-sent", panel }],
    summary: "the layout picked",
  });
  assertEquals(again.isError, false, again.text);
  r.finish(id, "It costs a day.");
  await settle();
  assertEquals(panelNeeds(r, id).map((each) => each.data?.panel), [panel]);
  // Words in helm's box beside the panel answer it too.
  await r.execute({
    kind: "panel-send",
    sessionId: id,
    panelId: panel,
    note: "none of these",
  });
  await settle();
  assertStringIncludes(given(r, id).at(-1)!.text, "sent nothing from it");
  assertEquals(r.host.openPanels(), []);
  await r.host.stop();
});

Deno.test("a parked panel's deadline leaves it asked, and still answerable", async () => {
  const r = await rig();
  const id = await r.start();
  const panel = await ask(r, id, { deadline: "3d" });
  r.clock.now += 3 * 86_400_000 + 1000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(ends(r, id).map((e) => e.why), ["deadline"]);
  assertEquals(given(r, id), []);
  assertEquals(record(r, id).asks, true);
  assertEquals(panelNeeds(r, id).map((each) => each.data?.panel), [panel]);
  await send(r, id, panel);
  await settle();
  assertEquals(given(r, id).length, 1);
  assertStringIncludes(given(r, id)[0].text, '{"pick":2}');
  assertEquals(r.host.openPanels(), []);
  await r.host.stop();
});

Deno.test("archiving a session parked on its panel ends the wait and the need", async () => {
  const r = await rig();
  const id = await r.start();
  await ask(r, id);
  const archived = await r.execute({
    kind: "archive",
    sessionId: id,
    archived: true,
  });
  assertEquals(archived.status, "succeeded", JSON.stringify(archived));
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(ends(r, id).map((e) => e.why), ["archived"]);
  assertEquals(panelNeeds(r, id), []);
  assertEquals(given(r, id), []);
  await r.host.stop();
});

Deno.test("only a panel of its own that is open can be parked on; closing it itself wakes it", async () => {
  const r = await rig();
  const id = await r.start();
  const other = await r.start("other work");
  const theirs = /id (\S+)\./.exec(
    (await r.driver.tool(other, "open_panel", { title: "Theirs", html: PAGE }))
      .text,
  )![1];
  for (const panel of [theirs, "nope", undefined]) {
    const refused = await r.driver.tool(id, "park_until", {
      conditions: [{ kind: "helm", action: "panel-sent", panel }],
      summary: "an answer",
    });
    assertEquals(refused.isError, true);
    assertStringIncludes(refused.text, "a panel you have open");
  }
  const panel = await ask(r, id);
  // A bus-started turn in which the agent closes the panel it parked on.
  await r.driver.tool(id, "close_panel", { panel });
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(ends(r, id).map((e) => [e.why, e.evidence]), [
    ["fired", "the panel was closed, with nothing sent from it"],
  ]);
  await r.host.stop();
});
