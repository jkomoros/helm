import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import {
  OPEN_PANELS_MAX,
  PANEL_ACT,
  PANEL_HTML_MAX,
} from "../src/host/types.ts";
import { PANEL_CSP, panelPage } from "../src/web/panel-page.ts";
import { FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-panels-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

async function rig() {
  const driver = new FakeDriver();
  let next = 0;
  const host = new AgentHost({
    store: new Store(":memory:"),
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: "/repo/.git" }),
  });
  await host.start();
  const receipt = await host.execute({
    id: "start",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd,
    prompt: "hello",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  return { host, driver, id: receipt.sessionId! };
}

const PAGE = "<button onclick='helm.send({pick: 2})'>Two</button>";

function answer(
  host: AgentHost,
  id: string,
  decision: "allow" | "deny",
  extra: { note?: string; panelData?: string } = {},
) {
  const [act] = host.pendingHeldActs();
  return host.execute({
    id: `answer-${act.id}`,
    kind: "answer-held-act",
    issuedBy: "local",
    sessionId: id,
    heldActId: act.id,
    digest: act.digest,
    decision,
    ...extra,
  });
}

Deno.test("a panel is held for the human without the provider asking, and what it sent is the result", async () => {
  const { host, driver, id } = await rig();
  const call = driver.tool(id, "show_panel", { title: "Pick one", html: PAGE });
  await Promise.resolve();
  const [act] = host.pendingHeldActs();
  assertEquals(act.toolName, PANEL_ACT);
  assertEquals(act.input, { title: "Pick one", html: PAGE });
  assertEquals(host.listSessions()[0].status, "waiting");
  const receipt = await answer(host, id, "allow", {
    panelData: '{"pick":2}',
    note: "two, but only if it's cheap",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const result = await call;
  assertEquals(result.isError, false);
  assertStringIncludes(result.text, "reported by the panel's own script");
  assertStringIncludes(result.text, '{"pick":2}');
  assertStringIncludes(result.text, `"two, but only if it's cheap"`);
  assertEquals(host.pendingHeldActs(), []);
  // The note is the tool's result, not a message after it.
  assertEquals(
    host.eventsAfter(id, 0).filter((event) => event.kind === "helm.prompt")
      .length,
    1,
  );
  await host.stop();
});

Deno.test("the human can answer a panel with words alone, or close it", async () => {
  const { host, driver, id } = await rig();
  const asked = driver.tool(id, "show_panel", { title: "Layout", html: PAGE });
  await Promise.resolve();
  await answer(host, id, "allow", { note: "what does the blue mean?" });
  const words = await asked;
  assertStringIncludes(words.text, "sent nothing from the panel");
  assertStringIncludes(words.text, '"what does the blue mean?"');

  const closed = driver.tool(id, "show_panel", { title: "Again", html: PAGE });
  await Promise.resolve();
  await answer(host, id, "deny");
  assertStringIncludes((await closed).text, "closed the panel");
  await host.stop();
});

Deno.test("a panel whose call is cancelled is withdrawn", async () => {
  const { host, driver, id } = await rig();
  const abort = new AbortController();
  const call = driver.tool(
    id,
    "show_panel",
    { title: "Pick", html: PAGE },
    abort.signal,
  );
  await Promise.resolve();
  assertEquals(host.pendingHeldActs().length, 1);
  abort.abort();
  const result = await call;
  assert(result.isError);
  assertStringIncludes(result.text, "withdrawn");
  assertEquals(host.pendingHeldActs(), []);
  await host.stop();
});

Deno.test("a panel too large, untitled or empty is refused before it is shown", async () => {
  const { host, driver, id } = await rig();
  const big = await driver.tool(id, "show_panel", {
    title: "Big",
    html: "x".repeat(PANEL_HTML_MAX + 1),
  });
  assert(big.isError);
  assert(
    (await driver.tool(id, "show_panel", { title: "", html: PAGE }))
      .isError,
  );
  assert(
    (await driver.tool(id, "show_panel", { title: "T", html: " " }))
      .isError,
  );
  assertEquals(host.pendingHeldActs(), []);
  await host.stop();
});

Deno.test("a panel's page gets helm's bridge first, without quirks mode", () => {
  const full = panelPage(
    "<!doctype html><html><head><title>t</title></head><body>b</body></html>",
  );
  assert(full.startsWith("<!doctype html><html><head><script>"));
  assertStringIncludes(full, "<title>t</title>");
  const bare = panelPage("<p>hi</p>");
  assert(bare.startsWith("<!doctype html><script>"));
  assert(bare.endsWith("<p>hi</p>"));
  // The ready-made parts come after the bridge and before the agent's page.
  for (
    const part of ["helm-rank", "helm-choices", "helm-checklist", "helm-send"]
  ) {
    assertStringIncludes(bare, `customElements.define("${part}"`);
  }
  assert(bare.indexOf("__helmKit") < bare.indexOf("<p>hi</p>"));
  // The page and the parts save into one envelope; an early save wins.
  assertStringIncludes(
    bare,
    "JSON.stringify({ u: state ?? null, k: kitState })",
  );
  assertStringIncludes(bare, "if (!savedEarly)");
  // The page can save its state, to be given it back after a reload.
  assertStringIncludes(bare, 'message.helm === "state"');
  // Its own policy: an opaque origin, and nothing goes out.
  assertStringIncludes(PANEL_CSP, "sandbox allow-scripts;");
  assert(!PANEL_CSP.includes("allow-same-origin"));
  assert(!PANEL_CSP.includes("connect-src"));
  assertStringIncludes(PANEL_CSP, "default-src 'none'");
});

/** The texts the agent was given, in order, after its first prompt. */
function prompts(driver: FakeDriver, id: string): string[] {
  return driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id ? [call.input.text] : []
  );
}

/**
 * The text of the agent's next prompt, the one after the `seen` it had: a
 * message reaches the agent a step after the act that sent it, later on a busy
 * machine, so wait for it rather than for a time.
 */
async function nextPrompt(
  driver: FakeDriver,
  id: string,
  seen: number,
): Promise<string> {
  const deadline = Date.now() + 8_000;
  while (prompts(driver, id).length <= seen) {
    if (Date.now() > deadline) throw new Error("Timed out waiting: a prompt");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return prompts(driver, id)[seen];
}

function openedId(text: string): string {
  const match = /id (\S+)\./.exec(text);
  assert(match, text);
  return match[1];
}

Deno.test("an open panel stays up while the agent works, and each send reaches it as a message", async () => {
  const { host, driver, id } = await rig();
  const opened = await driver.tool(id, "open_panel", {
    title: "Priorities",
    html: PAGE,
  });
  assertEquals(opened.isError, false);
  const panelId = openedId(opened.text);
  // It does not wait, and nothing is held.
  assertEquals(host.pendingHeldActs(), []);
  assertEquals(host.openPanels().map((panel) => panel.id), [panelId]);
  assertEquals(host.panelHtml(panelId), PAGE);

  let seen = prompts(driver, id).length;
  const sent = await host.execute({
    id: "send-1",
    kind: "panel-send",
    issuedBy: "local",
    sessionId: id,
    panelId,
    data: '{"top":"tests"}',
    note: "tests before docs",
  });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  const said = await nextPrompt(driver, id, seen++);
  assertStringIncludes(
    said,
    '[helm panel] The user sent from your panel "Priorities"',
  );
  assertStringIncludes(said, "reported by the panel's own script");
  assertStringIncludes(said, '{"top":"tests"}');
  assertStringIncludes(said, '(their own words): "tests before docs"');
  // Sent again, words alone; both are kept for the page to show.
  await host.execute({
    id: "send-2",
    kind: "panel-send",
    issuedBy: "local",
    sessionId: id,
    panelId,
    note: "actually, docs too",
  });
  assertStringIncludes(
    await nextPrompt(driver, id, seen),
    "sent nothing from it",
  );
  assertEquals(host.openPanels()[0].sends.length, 2);
  // An empty send is refused.
  const empty = await host.execute({
    id: "send-3",
    kind: "panel-send",
    issuedBy: "local",
    sessionId: id,
    panelId,
  });
  assertEquals(empty.status, "failed");
  await host.stop();
});

Deno.test("the agent pushes data or a new page to an open panel, and closes it", async () => {
  const { host, driver, id } = await rig();
  const panelId = openedId(
    (await driver.tool(id, "open_panel", { title: "Dial", html: PAGE })).text,
  );
  const pushed = await driver.tool(id, "update_panel", {
    panel: panelId,
    data: '{"level":3}',
  });
  assertEquals(pushed.isError, false);
  let [panel] = host.openPanels();
  assertEquals(panel.data, '{"level":3}');
  assertEquals(panel.dataSeq, 1);
  assertEquals(panel.revision, 1);
  await driver.tool(id, "update_panel", { panel: panelId, html: "<p>v2</p>" });
  [panel] = host.openPanels();
  assertEquals(panel.revision, 2);
  assertEquals(host.panelHtml(panelId), "<p>v2</p>");
  // Bad data, or nothing to change, is refused.
  assert(
    (await driver.tool(id, "update_panel", { panel: panelId, data: "{" }))
      .isError,
  );
  assert((await driver.tool(id, "update_panel", { panel: panelId })).isError);
  const closed = await driver.tool(id, "close_panel", { panel: panelId });
  assertEquals(closed.isError, false);
  assertEquals(host.openPanels(), []);
  assertEquals(host.panelHtml(panelId), undefined);
  assert(
    (await driver.tool(id, "update_panel", { panel: panelId, data: "1" }))
      .isError,
  );
  const kinds = host.eventsAfter(id, 0).map((event) => event.kind)
    .filter((kind) => kind.startsWith("helm.panel."));
  assertEquals(kinds, [
    "helm.panel.opened",
    "helm.panel.updated",
    "helm.panel.updated",
    "helm.panel.closed",
  ]);
  await host.stop();
});

Deno.test("when the user closes an open panel the agent is told, and a send to it is refused", async () => {
  const { host, driver, id } = await rig();
  const panelId = openedId(
    (await driver.tool(id, "open_panel", { title: "Board", html: PAGE })).text,
  );
  const seen = prompts(driver, id).length;
  const closed = await host.execute({
    id: "close",
    kind: "panel-close",
    issuedBy: "local",
    sessionId: id,
    panelId,
  });
  assertEquals(closed.status, "succeeded", JSON.stringify(closed));
  assertStringIncludes(
    await nextPrompt(driver, id, seen),
    'The user closed your panel "Board"',
  );
  const late = await host.execute({
    id: "late",
    kind: "panel-send",
    issuedBy: "local",
    sessionId: id,
    panelId,
    note: "hello?",
  });
  assertEquals(late.status, "failed");
  await host.stop();
});

Deno.test("a session has at most a few panels open, and touches only its own", async () => {
  const { host, driver, id } = await rig();
  for (let i = 0; i < OPEN_PANELS_MAX; i++) {
    const opened = await driver.tool(id, "open_panel", {
      title: `P${i}`,
      html: PAGE,
    });
    assertEquals(opened.isError, false);
  }
  const extra = await driver.tool(id, "open_panel", { title: "X", html: PAGE });
  assert(extra.isError);
  assertStringIncludes(extra.text, "Close one first");
  const other = await host.execute({
    id: "other",
    kind: "start",
    trustDirectory: true,
    issuedBy: "local",
    cwd,
    prompt: "another",
  });
  const mine = host.openPanels()[0].id;
  const touched = await driver.tool(other.sessionId!, "close_panel", {
    panel: mine,
  });
  assert(touched.isError);
  assertEquals(host.openPanels().length, OPEN_PANELS_MAX);
  await host.stop();
});
