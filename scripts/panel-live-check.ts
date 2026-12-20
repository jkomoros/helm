// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks a live panel in the page (docs/agent-panels.md, step 11): a
 * three-page panel, opened from a path as a repository's home, is browsed
 * with no turn of the agent's. A plain link and `helm.go` go to another
 * page under the panel's root, with its query; helm's own Back and First
 * page lead back; each page keeps its own saved state; going on drops what
 * the last page gave to send; a send says which page it came from; a way out
 * of the root, another site and the frame going somewhere by itself all
 * fail; the page is where it was after a reload and after helm restarts; a
 * file written again shows on the next load; a file that is gone leaves the
 * page as last read, and helm says so. Then the same panel as a session's
 * question, on a phone, in its sheet. It runs a throwaway host in a
 * temporary data directory with a fake provider (no agent, no quota).
 *
 *   deno run -A scripts/panel-live-check.ts [screenshotDir]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { claudeEvents, FakeDriver } from "../test/fake-driver.ts";

const shots = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-panel-live-" });
const base0 = await Deno.realPath(
  await Deno.makeTempDir({ prefix: "helm-panel-live-cwd-" }),
);
const workDir = join(base0, "app");
const site = join(workDir, "site");
await Deno.mkdir(join(site, "docs"), { recursive: true });
await Deno.mkdir(join(base0, "outside"));
await Deno.writeTextFile(join(base0, "outside/secret.html"), "<p>secret</p>");
await Deno.writeTextFile(join(workDir, "beside.html"), "<p>beside</p>");

/** What every page of the site reports to the check, and does at its word. */
const REPORT = `<script>
const say = (event, extra) => parent.postMessage({ check: {
  event, path: location.pathname, search: location.search, hash: location.hash,
  origin, marker: document.getElementById("marker").textContent, ...extra,
} }, "*");
helm.on("state", (saved) => say("state", { state: saved }));
helm.on("data", (value) => say("data", { data: value }));
const acts = {
  click: (selector) => document.querySelector(selector).click(),
  go: (to) => helm.go(to),
  save: (value) => helm.save(value),
  send: (value) => helm.send(value),
  self: (to) => { location.href = to; },
};
addEventListener("message", (event) => {
  const ask = event.source === parent && event.data && event.data.checkAct;
  if (ask) acts[ask](event.data.arg);
});
</script>`;
const page = (marker: string, body: string) =>
  `<!doctype html><title>${marker}</title>
<style>body { font: 14px system-ui; color: var(--text); margin: 12px; }</style>
<h1 id="marker">${marker}</h1>${body}${REPORT}`;
const write = (path: string, text: string) =>
  Deno.writeTextFile(join(site, path), text);
const HOME = page(
  "home v1",
  `<p>A project's plan.</p>
   <a id="two" href="docs/part-2.html?v=3">Part 2</a>`,
);
await write("home.html", HOME);
await write(
  "docs/part-2.html",
  page(
    "two v1",
    `<a id="three" href="part-3.html">Part 3</a>
     <a id="up" href="../home.html">Home</a>`,
  ),
);
await write(
  "docs/part-3.html",
  page(
    "three v1",
    `<a id="out" href="../../beside.html">Out of the root</a>
     <a id="site" href="https://example.com/x.html">Another site</a>
     <a id="within" href="#marker">Within the page</a>`,
  ),
);
await write("data.json", '{"n":1}');

const store = new Store(join(dataDir, "helm.db"));
const key = loadLocalKey(dataDir);
const assets = new PageAssets(await buildPage(codeDir), "panel-live-check");
async function up(port: number) {
  const driver = new FakeDriver("claude");
  const host = new AgentHost({
    store,
    drivers: [driver, new FakeDriver("codex"), new FakeDriver("antigravity")],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      dataDir,
      resumeInterrupted: false,
      suggestTemplates: false,
      reapWorktrees: false,
    },
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  const server = serve({
    host,
    port,
    allowedLogins: [],
    localKey: key,
    assets,
  });
  return { driver, host, server };
}
let r = await up(0);
const port = r.server.port;
const base = `http://127.0.0.1:${port}`;

async function start(prompt: string, title: string): Promise<string> {
  const receipt = await r.host.execute({
    id: crypto.randomUUID(),
    kind: "start",
    trustDirectory: true,
    cwd: workDir,
    prompt,
    title,
    issuedBy: "local",
  });
  const id = receipt.sessionId!;
  r.driver.emit(id, claudeEvents.init());
  r.driver.emit(id, claudeEvents.assistant("On it."));
  r.driver.emit(id, claudeEvents.result());
  return id;
}
const lead = await start("Lead the project.", "Project lead");
const opened = await r.driver.tool(lead, "open_panel", {
  title: "The project",
  html_path: "site/home.html",
  home: true,
});
if (opened.isError) throw new Error(opened.text);
const panel = /id (\S+?),/.exec(opened.text)![1];
const pushed = await r.driver.tool(lead, "update_panel", {
  panel,
  data_path: "site/data.json",
});
if (pushed.isError) throw new Error(pushed.text);
const asker = await start("Ask on a page.", "Asker");
const askedPanel = await r.driver.tool(asker, "open_panel", {
  title: "Which part first?",
  html_path: "site/home.html",
});
if (askedPanel.isError) throw new Error(askedPanel.text);
const question = /id (\S+?)\./.exec(askedPanel.text)![1];
const parked = await r.driver.tool(asker, "park_until", {
  conditions: [{ kind: "helm", action: "panel-sent", panel: question }],
  summary: "which part to build first",
});
if (parked.isError) throw new Error(parked.text);
r.driver.emit(asker, claudeEvents.assistant("Asked on a page."));
r.driver.emit(asker, claudeEvents.result("Asked on a page."));
/** What the agents were asked or told since: a turn of theirs. */
const turns = () =>
  r.driver.calls.filter((each) => each.method === "prompt").length;
const turnsAtStart = turns();

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-panel-live-chrome-" });
const browser = new Deno.Command(chrome, {
  args: [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--hide-scrollbars",
    "about:blank",
  ],
  stderr: "piped",
  stdout: "null",
}).spawn();
const reader = browser.stderr.pipeThrough(new TextDecoderStream()).getReader();
let wsUrl = "";
for (let seen = ""; !wsUrl;) {
  const { value, done } = await reader.read();
  if (done) throw new Error("Chrome ended before it listened");
  seen += value;
  wsUrl = /DevTools listening on (ws:\S+)/.exec(seen)?.[1] ?? "";
}
reader.releaseLock();
browser.stderr.cancel().catch(() => {});

const ws = new WebSocket(wsUrl);
await new Promise((resolve) => ws.onopen = resolve);
let next = 0;
const pending = new Map<number, (m: Record<string, unknown>) => void>();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  pending.get(message.id)?.(message);
  pending.delete(message.id);
};
async function send(
  method: string,
  params = {},
  sessionId?: string,
): Promise<any> {
  const msgId = ++next;
  ws.send(JSON.stringify({ id: msgId, method, params, sessionId }));
  const reply = await new Promise<Record<string, unknown>>((resolve) =>
    pending.set(msgId, resolve)
  );
  if (reply.error) throw new Error(`${method}: ${JSON.stringify(reply.error)}`);
  return reply.result;
}
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId: tab } = await send("Target.attachToTarget", {
  targetId,
  flatten: true,
});
const call = (method: string, params = {}) => send(method, params, tab);
const evaluate = async (expression: string): Promise<any> =>
  (await call("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })).result.value;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
await call("Page.enable");
// What the panel's pages report, kept by helm's page for the check to read.
await call("Page.addScriptToEvaluateOnNewDocument", {
  source: `window.__reports = [];
    addEventListener("message", (event) => {
      if (event.data && event.data.check) window.__reports.push(event.data.check);
    });`,
});

const failures: string[] = [];
function expect(what: string, ok: unknown, detail: unknown = "") {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : ` ${JSON.stringify(detail)}`}`,
  );
  if (!ok) failures.push(what);
}
async function shot(name: string) {
  if (!shots) return;
  // The frame is another process: give it time to paint.
  await sleep(700);
  const { data } = await call("Page.captureScreenshot", {});
  await Deno.writeFile(
    join(shots, `${name}.png`),
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
}
const FRAME = ".open-panel iframe[data-panel]";
const text = (selector: string) =>
  evaluate(
    `document.querySelector(${JSON.stringify(selector)})?.textContent
       .replace(/\\s+/g, " ").trim() ?? null`,
  );
const shown = (selector: string) =>
  evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    return !!el && el.getClientRects().length > 0;
  })()`);
const click = (selector: string) =>
  evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const src = () =>
  evaluate(
    `document.querySelector(${
      JSON.stringify(FRAME)
    })?.getAttribute("src") ?? null`,
  );
/** Has the frame's page do something, as a person using it would. */
const act = (checkAct: string, arg: unknown) =>
  evaluate(
    `document.querySelector(${JSON.stringify(FRAME)}).contentWindow
       .postMessage(${JSON.stringify({ checkAct, arg })}, "*")`,
  );
const reports = (): Promise<any[]> => evaluate("window.__reports");
/** The next page the frame loads, by what it reports once it has its state. */
async function loaded(after: number): Promise<any> {
  for (let tries = 0; tries < 40; tries++) {
    const found = (await reports()).slice(after).find((each) =>
      each.event === "state"
    );
    if (found) return found;
    await sleep(100);
  }
  return null;
}
const count = async () => (await reports()).length;
const homeHash = `#/home/${encodeURIComponent(workDir)}`;

await call("Emulation.setDeviceMetricsOverride", {
  width: 1280,
  height: 860,
  deviceScaleFactor: 1,
  mobile: false,
});
await call("Page.navigate", { url: `${base}/#key=${key}` });
await sleep(1500);
await evaluate(`location.hash = ${JSON.stringify(homeHash)}`);
let at = await loaded(0);
expect(
  "the home's entry page loads, by its own address",
  at?.marker === "home v1" && at.origin === "null" &&
    (await src()) === `/panel/${panel}/1/home.html`,
  [at, await src()],
);
expect(
  "on the entry page helm draws no way back",
  !(await shown(".panel-nav")),
);
await shot("1-home");

// A plain link, with a query the page reads.
let before = await count();
await act("click", "#two");
at = await loaded(before);
expect(
  "a plain link goes to another page, which reads its query",
  at?.marker === "two v1" && at.search === "?v=3" &&
    at.path.endsWith("/docs/part-2.html") && at.origin === "null",
  at,
);
expect(
  "helm's own chrome names the page and offers Back and First page",
  (await text(".panel-nav-page")) === "docs/part-2.html?v=3" &&
    (await shown(".panel-nav-back")) && (await shown(".panel-nav-home")),
  await text(".panel-nav"),
);
await shot("2-part-2");

// Its own state, and something to send; then on, by a relative link.
await act("save", { typed: "on two" });
await act("send", { from: "two" });
await sleep(300);
expect(
  "what the page gives is ready to send",
  /from/.test(await text(".pane.home .open-panel")) &&
    !/Nothing to send yet/.test(await text(".pane.home .open-panel")),
);
before = await count();
await act("click", "#three");
at = await loaded(before);
expect(
  "a link relative to the page it is on goes to the third page",
  at?.marker === "three v1" && at.state === null &&
    (await text(".panel-nav-page")) === "docs/part-3.html",
  at,
);
expect(
  "going on drops what the last page gave to send",
  /Nothing to send yet/.test(await text(".pane.home .open-panel")),
);

// Ways out, none of which lead anywhere.
before = await count();
await act("click", "#out");
await sleep(400);
await act("go", "../../../outside/secret.html");
await sleep(400);
await act("click", "#site");
await sleep(400);
await act("go", "notes.txt");
await sleep(400);
await act("click", "#within");
await sleep(400);
expect(
  "out of the root, another site, not a page: the frame stays where it is",
  (await count()) === before &&
    (await text(".panel-nav-page")) === "docs/part-3.html",
  [(await reports()).slice(before), await text(".panel-nav-page")],
);
// The frame going somewhere by itself is not served a page.
await act("self", "part-2.html");
await sleep(800);
expect(
  "the frame cannot load a page by itself: only helm's page is served one",
  (await count()) === before,
  (await reports()).slice(before),
);
await shot("3-frame-went-alone");

// helm's Back: the page before, with what it saved.
before = await count();
await click(".panel-nav-back");
at = await loaded(before);
expect(
  "Back, in helm's chrome, shows the page before, with what it saved",
  at?.marker === "two v1" && at.search === "?v=3" &&
    at.state?.typed === "on two",
  at,
);

// A send says which page it came from.
await act("send", { pick: 2 });
// helm's Send takes a value only once it has been shown a moment.
await sleep(1500);
const sentBefore = r.driver.calls.length;
await click(".pane.home .open-panel-send");
await sleep(800);
const sent = r.driver.calls.slice(sentBefore).find((each) =>
  each.method === "prompt" && each.id === lead
);
expect(
  "a send reaches the session, and says which page it came from",
  sent?.method === "prompt" &&
    sent.input.text.includes('from its page "docs/part-2.html?v=3"') &&
    sent.input.text.includes('{"pick":2}'),
  sent,
);
r.driver.emit(lead, claudeEvents.assistant("Noted."));
r.driver.emit(lead, claudeEvents.result());
const turnsAfterSend = turns();
expect(
  "browsing took no turn of the agent's: the send was the first",
  turnsAfterSend === turnsAtStart + 1,
  [turnsAtStart, turnsAfterSend],
);

// A tool writes the page again: the next load shows it. Reloaded, helm's
// page is where the user was.
await write(
  "docs/part-2.html",
  page("two v2", `<a id="three" href="part-3.html">Part 3</a>`),
);
await write("data.json", '{"n":2}');
await call("Page.reload");
at = await loaded(0);
expect(
  "after a reload the frame is on the page the user was on, as it is now",
  at?.marker === "two v2" && at.search === "?v=3" &&
    (await text(".panel-nav-page")) === "docs/part-2.html?v=3",
  at,
);
await sleep(500);
expect(
  "data read from a file reaches the page as it is now",
  (await reports()).some((each) => each.event === "data" && each.data?.n === 2),
  await reports(),
);

// helm restarts. No agent is started; the page is where it was.
await r.server.stop();
await r.host.stop();
r = await up(port);
await write(
  "docs/part-2.html",
  page("two v3", `<a id="three" href="part-3.html">Part 3</a>`),
);
await sleep(500);
await call("Page.reload");
at = await loaded(0);
expect(
  "after helm restarts the frame is on the same page, read again",
  at?.marker === "two v3" && at.search === "?v=3",
  at,
);
expect(
  "the restart and the reads took no turn of the agent's",
  turns() === 0,
  turns(),
);

// The entry page's file is gone: what was last read, and helm says so.
await Deno.remove(join(site, "home.html"));
before = await count();
await click(".panel-nav-home");
at = await loaded(before);
await sleep(400);
expect(
  "First page shows the entry page; its file gone, as helm last read it",
  at?.marker === "home v1" && !(await shown(".panel-nav")) &&
    (await src()) === `/panel/${panel}/1/home.html`,
  at,
);
const staleNote = await text(".pane.home .panel-stale");
expect(
  "helm's own chrome says the page is not current, and why",
  /Not current/.test(staleNote ?? "") && /no such file/.test(staleNote ?? ""),
  staleNote,
);
await shot("4-stale");
await write("home.html", HOME.replaceAll("home v1", "home v2"));
await call("Page.reload");
at = await loaded(0);
await sleep(400);
expect(
  "written again, the page is current and helm says nothing",
  at?.marker === "home v2" && !(await shown(".pane.home .panel-stale")),
  [at, await text(".pane.home .panel-stale")],
);

// Full screen is the same frame: its pages, and helm's way back, with it.
before = await count();
await act("click", "#two");
at = await loaded(before);
before = await count();
await click(".pane.home .panel-fullscreen-toggle");
await sleep(500);
expect(
  "full screen keeps the page, without loading it again, and helm's Back",
  (await shown(".open-panel.panel-fullscreen")) &&
    (await shown(".panel-nav-back")) &&
    !(await reports()).slice(before).some((each) => each.event === "state"),
  (await reports()).slice(before),
);
await shot("5-full-screen");
before = await count();
await click(".panel-nav-back");
at = await loaded(before);
expect("Back works in full screen", at?.marker === "home v2", at);
await click(".pane.home .panel-fullscreen-toggle");

// The same panel as a session's question, on a phone: in its sheet.
await call("Emulation.setDeviceMetricsOverride", {
  width: 390,
  height: 780,
  deviceScaleFactor: 1,
  mobile: true,
});
await evaluate(`location.hash = "#/s/${asker}"`);
await call("Page.reload");
await sleep(1500);
expect(
  "phone: the question's card has no frame until it is opened",
  (await shown(".panel-question")) && !(await shown(FRAME)),
);
before = await count();
await click(".panel-question-open");
at = await loaded(before);
expect(
  "phone: the sheet opens on the entry page",
  at?.marker === "home v2",
  at,
);
before = await count();
await act("click", "#two");
at = await loaded(before);
expect(
  "phone: a link goes to another page in the sheet, with helm's Back",
  at?.marker === "two v3" && (await shown(".panel-nav-back")) &&
    (await text(".panel-nav-page")) === "docs/part-2.html?v=3",
  [at, await text(".panel-nav")],
);
await shot("6-phone-question");
before = await count();
await click(".panel-nav-back");
at = await loaded(before);
expect("phone: Back leads to the entry page", at?.marker === "home v2", at);
expect("no turn of the agent's since helm restarted", turns() === 0, turns());

ws.close();
browser.kill();
await browser.status;
await r.server.stop();
await r.host.stop();
store.close();
for (const dir of [dataDir, base0, profile]) {
  await Deno.remove(dir, { recursive: true }).catch(() => {});
}
console.log(failures.length ? `${failures.length} failed` : "all ok");
Deno.exit(failures.length ? 1 : 0);
