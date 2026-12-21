// A repository's home: an open panel one session marks, which the user
// reaches from the repository's place in the sidebar (docs/agent-panels.md,
// step 8).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/host/store.ts";
import { type InputOrigin, OPEN_PANELS_MAX } from "../src/host/types.ts";
import { cwd, rig, settle, worktrees } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const PAGE = "<h1>Plan</h1><button onclick='helm.send({ok: 1})'>OK</button>";

/** The agent opens a panel; returns the tool's words and the panel's id. */
async function open(r: Rig, id: string, args: Record<string, unknown> = {}) {
  const opened = await r.driver.tool(id, "open_panel", {
    title: "Plan and open decisions",
    html: PAGE,
    home: true,
    ...args,
  });
  return { ...opened, panel: /id (\S+?)[.,]/.exec(opened.text)?.[1] ?? "" };
}

const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

const closedBy = (r: Rig, id: string) =>
  r.host.eventsAfter(id, 0).filter((e) => e.kind === "helm.panel.closed")
    .map((e) => (e.native as { by: string }).by);

Deno.test("a session the user started sets its repository's home, beside its other panels", async () => {
  const r = await rig();
  const id = await r.start();
  for (let i = 0; i < OPEN_PANELS_MAX; i++) {
    const plain = await open(r, id, { title: `P${i}`, home: false });
    assertEquals(plain.isError, false, plain.text);
  }
  // The home is not one of the five, and does not take a place among them.
  const home = await open(r, id);
  assertEquals(home.isError, false, home.text);
  assertStringIncludes(home.text, `as the home of ${cwd}`);
  assertStringIncludes(home.text, "Keep it current with update_panel");
  assertEquals(r.host.openPanels().length, OPEN_PANELS_MAX + 1);
  const [listed] = r.host.homes();
  assertEquals(r.host.homes().length, 1);
  assertEquals(
    { ...listed, updatedAt: "" },
    {
      repo: cwd,
      sessionId: id,
      panelId: home.panel,
      title: "Plan and open decisions",
      updatedAt: "",
    },
  );
  assertEquals(
    r.host.openPanels().find((panel) => panel.id === home.panel)?.home,
    { repo: cwd },
  );
  const opened = r.host.eventsAfter(id, 0).filter((e) =>
    e.kind === "helm.panel.opened"
  ).at(-1)!;
  assertStringIncludes(opened.text!, "as the home of");
  // What the agent pushes is kept, and says when: a stale home shows as one.
  r.clock.now += 3_600_000;
  const pushed = await r.driver.tool(id, "update_panel", {
    panel: home.panel,
    data: '{"open":3}',
  });
  assertEquals(pushed.isError, false, pushed.text);
  assertEquals(
    Date.parse(r.host.homes()[0].updatedAt) - Date.parse(listed.updatedAt),
    3_600_000,
  );
  // Closed, the repository has no home.
  await r.driver.tool(id, "close_panel", { panel: home.panel });
  assertEquals(r.host.homes(), []);
  await r.host.stop();
});

Deno.test("a repository has one home: a later one takes the earlier one's place, and says so", async () => {
  const r = await rig();
  const first = await r.start("lead the project");
  const mine = await open(r, first, { title: "Plan v1" });
  // The same session opens it again: the old one is closed, nothing more.
  const again = await open(r, first, { title: "Plan v2" });
  assertEquals(again.isError, false, again.text);
  assert(!again.text.includes("in place of"), again.text);
  assertEquals(r.host.homes().map((home) => home.panelId), [again.panel]);
  assertEquals(r.host.panelHtml(mine.panel), undefined);
  assertEquals(closedBy(r, first), ["replaced"]);

  // Another session of the user's, working in a linked worktree of the same
  // repository, sets it: the first session's home goes, and both logs say.
  const started = await r.execute({
    kind: "start",
    trustDirectory: true,
    cwd: worktrees[0],
    prompt: "take over the project",
    title: "Second lead",
  });
  const second = started.sessionId!;
  const taken = await open(r, second, { title: "Plan v3" });
  assertEquals(taken.isError, false, taken.text);
  assertStringIncludes(taken.text, 'in place of "Plan v2" of the session');
  assertEquals(r.host.homes(), [{
    repo: cwd,
    sessionId: second,
    panelId: taken.panel,
    title: "Plan v3",
    updatedAt: r.host.homes()[0].updatedAt,
  }]);
  assertEquals(
    r.host.openPanels().find((panel) => panel.id === taken.panel)?.home,
    { repo: cwd, replaced: { sessionId: first, title: "Plan v2" } },
  );
  assertEquals(closedBy(r, first), ["replaced", "replaced"]);
  const told = r.host.eventsAfter(first, 0).filter((e) =>
    e.kind === "helm.panel.closed"
  ).at(-1)!;
  assertStringIncludes(told.text!, '"Second lead" set a new home');
  // The first session's agent is not woken for it; its next write is refused.
  await settle();
  assertEquals(given(r, first), []);
  assert(
    (await r.driver.tool(first, "update_panel", {
      panel: again.panel,
      data: "1",
    })).isError,
  );
  await r.host.stop();
});

Deno.test("only a session of the user's own sets a home: not a child, nor one the user never typed to", async () => {
  const r = await rig();
  const lead = await r.start();
  const child = await r.spawn(lead);
  const refused = await open(r, child);
  assert(refused.isError);
  assertStringIncludes(refused.text, "another session started you");
  // The user typing to a child does not make it theirs to set a home from.
  await r.execute({ kind: "prompt", sessionId: child, text: "go on" });
  assert((await open(r, child)).isError);
  // It may still open an ordinary panel.
  assertEquals((await open(r, child, { home: false })).isError, false);

  // Started by a program through a token: not the user's, until they type.
  const outside = await r.execute({
    kind: "start",
    trustDirectory: true,
    cwd,
    prompt: "from a script",
    issuedBy: "token:abc",
  });
  assertEquals(outside.status, "succeeded", JSON.stringify(outside));
  const unspoken = await open(r, outside.sessionId!);
  assert(unspoken.isError);
  assertStringIncludes(unspoken.text, "the user has not typed to this one");
  assertEquals(r.host.homes(), []);
  await r.execute({
    kind: "prompt",
    sessionId: outside.sessionId!,
    text: "yes, lead it",
  });
  assertEquals((await open(r, outside.sessionId!)).isError, false);
  assertEquals(r.host.homes().map((home) => home.sessionId), [
    outside.sessionId!,
  ]);
  await r.host.stop();
});

Deno.test("a home outlives helm's restart and its agent's process, and a send from it is the user's message", async () => {
  const store = new Store(":memory:");
  let r = await rig({ store });
  const id = await r.start();
  const home = await open(r, id);
  await r.driver.tool(id, "update_panel", {
    panel: home.panel,
    data: '{"open":3}',
  });
  r.finish(id, "The home is up.");
  await settle();
  const before = r.host.homes();

  // helm restarts: the home, its page and the data last pushed are there.
  await r.host.stop();
  r = await rig({ store });
  assertEquals(r.host.homes(), before);
  assertEquals(r.host.panelHtml(home.panel), PAGE);
  assertEquals(
    r.host.openPanels().find((panel) => panel.id === home.panel)?.data,
    '{"open":3}',
  );
  // A send starts the agent again, as the user's own message.
  const sent = await r.execute({
    kind: "panel-send",
    sessionId: id,
    panelId: home.panel,
    data: '{"ok":1}',
    note: "go with the second option",
  });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  await settle();
  let got = given(r, id);
  assertEquals(got.length, 1, JSON.stringify(got));
  assertEquals(got[0].origin.kind, "human");
  assertStringIncludes(got[0].text, '{"ok":1}');
  assertStringIncludes(got[0].text, '"go with the second option"');
  // A send is not an answer that closes it: the home stays.
  r.finish(id, "Noted.");
  await settle();
  assertEquals(r.host.homes(), before);

  // Its process is released: the home is still served, and still takes sends.
  await r.driver.release(id);
  await settle();
  assertEquals(r.host.homes(), before);
  assertEquals(r.host.panelHtml(home.panel), PAGE);
  await r.execute({
    kind: "panel-send",
    sessionId: id,
    panelId: home.panel,
    note: "and the third?",
  });
  await settle();
  got = given(r, id);
  assertEquals(got.length, 2, JSON.stringify(got));
  assertStringIncludes(got[1].text, '"and the third?"');
  await r.host.stop();
});

Deno.test("a home goes with its session when that is archived, and comes back with it", async () => {
  const r = await rig();
  const id = await r.start();
  const home = await open(r, id);
  r.finish(id, "Up.");
  await settle();
  await r.execute({ kind: "archive", sessionId: id, archived: true });
  assertEquals(r.host.homes(), []);
  const archived = r.host.eventsAfter(id, 0).filter((e) =>
    e.kind === "helm.archived"
  );
  assertStringIncludes(
    archived.at(-1)!.text!,
    '"Plan and open decisions", is put away with it',
  );
  await r.execute({ kind: "archive", sessionId: id, archived: false });
  assertEquals(r.host.homes().map((each) => each.panelId), [home.panel]);
  // While it is put away, a successor sets its own, which takes its place.
  await r.execute({ kind: "archive", sessionId: id, archived: true });
  const next = await r.start("carry the project on");
  const taken = await open(r, next, { title: "Plan, continued" });
  assertEquals(taken.isError, false, taken.text);
  await r.execute({ kind: "archive", sessionId: id, archived: false });
  assertEquals(r.host.homes().map((each) => each.panelId), [taken.panel]);
  await r.host.stop();
});

Deno.test("moving its session to another account keeps a home", async () => {
  const r = await rig({ profiles: ["~/.claude", "~/.claude-second"] });
  const id = await r.start();
  const home = await open(r, id);
  r.finish(id, "Up.");
  await settle();
  const before = r.host.homes();
  const moved = await r.execute({
    kind: "move",
    sessionId: id,
    profile: "~/.claude-second",
  });
  assertEquals(moved.status, "succeeded", JSON.stringify(moved));
  assertEquals(
    r.host.listSessions().find((s) => s.id === id)!.profile,
    "~/.claude-second",
  );
  assertEquals(r.host.homes(), before);
  assertEquals(r.host.panelHtml(home.panel), PAGE);
  // The agent there may still write to it.
  await r.execute({
    kind: "panel-send",
    sessionId: id,
    panelId: home.panel,
    note: "still there?",
  });
  await settle();
  const pushed = await r.driver.tool(id, "update_panel", {
    panel: home.panel,
    data: '{"open":2}',
  });
  assertEquals(pushed.isError, false, pushed.text);
  await r.host.stop();
});

Deno.test("panels kept by an earlier helm open, and say when they were made", () => {
  const path = Deno.makeTempFileSync({ suffix: ".db" });
  try {
    new Store(path).close();
    const db = new DatabaseSync(path);
    db.exec("ALTER TABLE panels DROP COLUMN updated_at");
    db.exec("ALTER TABLE panels DROP COLUMN home");
    db.exec(
      `INSERT INTO panels (id, session_id, title, html, revision, data,
         data_seq, sends, status, created_at)
       VALUES ('p1', 's1', 'Old', '<p>old</p>', 1, NULL, 0, '[]', 'open',
         '2026-01-01T00:00:00.000Z')`,
    );
    db.close();
    const store = new Store(path);
    const [panel] = store.openPanels();
    assertEquals(panel.updatedAt, "2026-01-01T00:00:00.000Z");
    assertEquals(panel.home, undefined);
    assertEquals(store.homePanel("/anywhere"), undefined);
    store.close();
  } finally {
    Deno.removeSync(path);
  }
});

Deno.test("a home its session parked on is answered by a send, and stays", async () => {
  const r = await rig();
  const id = await r.start();
  const home = await open(r, id);
  const parked = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "helm", action: "panel-sent", panel: home.panel }],
    summary: "the decision",
  });
  assertEquals(parked.isError, false, parked.text);
  r.finish(id, "Asked.");
  await settle();
  const sent = await r.execute({
    kind: "panel-send",
    sessionId: id,
    panelId: home.panel,
    data: '{"ok":1}',
  });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  await settle();
  const got = given(r, id);
  assertEquals(got.length, 1, JSON.stringify(got));
  assertStringIncludes(got[0].text, '{"ok":1}');
  assert(!got[0].text.includes("the panel is closed"), got[0].text);
  assertEquals(r.host.homes().map((each) => each.panelId), [home.panel]);
  assertEquals(r.host.listSessions()[0].wait, undefined);
  await r.host.stop();
});

Deno.test("a home the user closed by mistake comes back as it was, and its agent is told", async () => {
  const r = await rig();
  const id = await r.start();
  // Nothing was ever closed: nothing to bring back.
  const none = await r.execute({ kind: "home-reopen", repo: cwd });
  assertEquals(none.status, "failed");
  const home = await open(r, id);
  await r.driver.tool(id, "update_panel", {
    panel: home.panel,
    data: '{"n":2}',
  });
  // While it is open, there is nothing to reopen.
  const already = await r.execute({ kind: "home-reopen", repo: cwd });
  assertEquals(already.status, "failed");
  assertStringIncludes(JSON.stringify(already), "has a home already");
  const closed = await r.execute({
    kind: "panel-close",
    sessionId: id,
    panelId: home.panel,
  });
  assertEquals(closed.status, "succeeded", JSON.stringify(closed));
  assertEquals(r.host.homes(), []);
  // An agent may not bring it back on the user's behalf.
  const byAgent = await r.execute({
    kind: "home-reopen",
    repo: cwd,
    issuedBy: `session:${id}`,
  });
  assertEquals(byAgent.status, "failed");
  const back = await r.execute({ kind: "home-reopen", repo: cwd });
  assertEquals(back.status, "succeeded", JSON.stringify(back));
  assertEquals(r.host.homes().map((each) => each.panelId), [home.panel]);
  const panel = r.host.openPanels().find((each) => each.id === home.panel)!;
  assertEquals(panel.data, '{"n":2}');
  assertEquals(panel.home, { repo: cwd });
  assertEquals(
    r.host.eventsAfter(id, 0).filter((e) => e.kind === "helm.panel.reopened")
      .length,
    1,
  );
  await settle();
  assertStringIncludes(given(r, id).at(-1)!.text, "brought back your panel");
  // It is the agent's again: its writes land.
  const pushed = await r.driver.tool(id, "update_panel", {
    panel: home.panel,
    data: "3",
  });
  assertEquals(pushed.isError, false, pushed.text);
  // An archived session's home is put away, not closed: unarchiving is the way.
  await r.execute({ kind: "archive", sessionId: id, archived: true });
  const away = await r.execute({ kind: "home-reopen", repo: cwd });
  assertEquals(away.status, "failed");
  assertStringIncludes(JSON.stringify(away), "Unarchive");
  await r.host.stop();
});
