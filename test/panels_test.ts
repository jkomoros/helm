import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { PANEL_ACT, PANEL_HTML_MAX } from "../src/host/types.ts";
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
  // Its own policy: an opaque origin, and nothing goes out.
  assertStringIncludes(PANEL_CSP, "sandbox allow-scripts;");
  assert(!PANEL_CSP.includes("allow-same-origin"));
  assert(!PANEL_CSP.includes("connect-src"));
  assertStringIncludes(PANEL_CSP, "default-src 'none'");
});
