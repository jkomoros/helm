// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks opening an agent's HTML page (`src/host/html-files.ts`): a message
 * naming one in a code span gets Open and Panel; Panel shows it beside the
 * session in a sandboxed frame, with its css and js beside it loaded; Open
 * serves it in a tab of its own, sandboxed too, in an opaque origin that can
 * read nothing of helm's. It runs a throwaway host with the fake driver (no
 * agent, no quota) and a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/html-files-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { localFileHref } from "../src/host/html-files.ts";
import { rig, settle } from "../test/bus-rig.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-html-" });
// Where agents leave previews: under /tmp, named by the message.
const site = await Deno.makeTempDir({ dir: "/tmp", prefix: "helm-html-site-" });
const page = `${site}/index.html`;
await Deno.writeTextFile(
  page,
  `<!doctype html>
<html><head><meta charset="utf-8"><title>Preview</title>
<link rel="stylesheet" href="style.css"></head>
<body><h1>Side pulse</h1><div class="pulse"></div><p id="state">waiting</p>
<script src="app.js"></script></body></html>`,
);
await Deno.writeTextFile(
  `${site}/style.css`,
  `body { font: 16px system-ui; background: #10243f; color: #e8f0ff;
  display: grid; place-items: center; height: 100vh; margin: 0; }
.pulse { width: 80px; height: 80px; border-radius: 50%; background: #5fa8ff;
  animation: p 1.2s ease-in-out infinite; }
@keyframes p { 50% { transform: scale(0.6); opacity: 0.5; } }`,
);
await Deno.writeTextFile(
  `${site}/app.js`,
  `const state = { origin: origin, css: getComputedStyle(document.body).backgroundColor };
try { localStorage.getItem("x"); state.storage = "readable"; } catch { state.storage = "blocked"; }
try { state.parent = String(parent.document.title); } catch { state.parent = "blocked"; }
fetch("/version").then((r) => r.text()).then(
  () => { state.helm = "read"; done(); },
  () => { state.helm = "blocked"; done(); },
);
function done() {
  document.getElementById("state").textContent = JSON.stringify(state);
  document.body.dataset.state = JSON.stringify(state);
  if (parent !== window) parent.postMessage({ preview: state }, "*");
}`,
);

const r = await rig();
const id = await r.start();
r.finish(id, `Animated preview: \`${page}\``);
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "html-files-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-send-chrome-" });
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

const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) failures.push(what);
};
const capture = async (name: string) => {
  if (!shot) return;
  const { data } = await call("Page.captureScreenshot", {});
  const path = `${shot}-${name}.png`;
  await Deno.writeFile(
    path,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  console.log(`screenshot: ${path}`);
};

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1400,
    height: 900,
    // 1, not 2: headless Chrome paints an out-of-process frame at 1x, clipped.
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1000);

  const controls = await evaluate(`(() => {
    const box = document.querySelector(".html-open");
    return box && {
      tab: box.querySelector("a")?.getAttribute("href"),
      target: box.querySelector("a")?.target,
      panel: !!box.querySelector("button.html-open-panel svg"),
      next: box.previousElementSibling?.tagName,
    };
  })()`);
  const href = localFileHref(id, page);
  expect(controls !== null, "the path has controls");
  expect(controls?.tab === href, `Open goes to helm's copy (${controls?.tab})`);
  expect(controls?.target === "_blank", "in a new tab");
  expect(controls?.panel === true, "Panel is there, with its icon");
  expect(controls?.next === "CODE", "beside the code span");
  await capture("message");

  await evaluate(`window.__preview = null;
    addEventListener("message", (e) => { if (e.data?.preview) window.__preview = e.data.preview; });
    document.querySelector("button.html-open-panel").click();`);
  await sleep(1500);
  const panel = await evaluate(`(() => {
    const f = document.querySelector(".html-panel iframe");
    return f && { sandbox: f.getAttribute("sandbox"), src: f.getAttribute("src"),
      title: document.querySelector(".html-panel h2")?.textContent,
      details: !!document.querySelector(".details-rail"),
      frame: [f.getBoundingClientRect().width, f.getBoundingClientRect().height],
      pane: [f.parentElement.getBoundingClientRect().width, f.parentElement.getBoundingClientRect().height],
      display: getComputedStyle(f.parentElement).display, flex: getComputedStyle(f).flex };
  })()`);
  expect(panel?.sandbox === "allow-scripts", "the panel's frame is sandboxed");
  expect(panel?.src === href, "and shows the page");
  expect(panel?.title === "index.html", "titled by the file");
  expect(panel?.details === false, "in the details rail's place");
  expect(
    panel?.frame[0] >= panel?.pane[0] - 2 &&
      panel?.frame[1] > panel?.pane[1] - 60,
    `the frame fills the pane (${JSON.stringify(panel)})`,
  );
  const inPanel = await evaluate(`window.__preview`);
  expect(
    inPanel?.origin === "null",
    `opaque origin in the panel (${JSON.stringify(inPanel)})`,
  );
  expect(inPanel?.css === "rgb(16, 36, 63)", "its css loaded beside it");
  expect(inPanel?.storage === "blocked", "no storage of helm's");
  expect(inPanel?.parent === "blocked", "cannot reach helm's page");
  expect(inPanel?.helm === "blocked", "cannot read helm's answers");
  // The frame is another process: give it time to paint at its size.
  await sleep(1500);
  await capture("panel");

  // Out of the composer first: Esc there leaves the box (`text-box`).
  await evaluate(
    `document.activeElement?.blur(); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`,
  );
  await sleep(300);
  expect(
    await evaluate(`!document.querySelector(".html-panel")`),
    "Esc closes the panel",
  );

  // Open: the page in a tab of its own, as a link would open it.
  await call("Page.navigate", { url: `${base}${href}` });
  await sleep(1500);
  const inTab = await evaluate(`(() => {
    try { return JSON.parse(document.body.dataset.state || "null"); } catch { return null; }
  })()`);
  expect(
    inTab?.origin === "null",
    `opaque origin in a tab (${JSON.stringify(inTab)})`,
  );
  expect(inTab?.css === "rgb(16, 36, 63)", "its css loaded in the tab");
  expect(inTab?.storage === "blocked", "no storage in the tab");
  expect(inTab?.helm === "blocked", "cannot read helm's answers from the tab");
  await capture("tab");

  // Elsewhere in /tmp is not served.
  const other = await fetch(`${base}${localFileHref(id, "/tmp/../etc/hosts")}`);
  await other.body?.cancel();
  expect(other.status === 404, "nothing outside the named tree");
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await r.host.stop();
  r.store.close();
  for (const dir of [keyDir, profile, site]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
