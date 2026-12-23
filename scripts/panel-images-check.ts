// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks images by path in a panel's page (`docs/agent-panels.md`, "Paths,
 * and what is said when one will not load") in a real browser: a plain
 * `<img src>` in the page and in an option's `preview` markup loads as the
 * session's media, an option's `media` loads, and an image the page's
 * script builds that is missing, or one from the network, is hidden with a
 * note in words in its place. It runs a throwaway host with the fake driver
 * (no agent, no quota) and a headless Chrome on a profile of its own. The
 * pictures are made with ffmpeg, which must be installed.
 *
 *   deno run -A scripts/panel-images-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { cwd, rig, settle } from "../test/bus-rig.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-images-key-" });

/** A still of a test card, as `ffmpeg` draws it. */
async function picture(path: string, source: string) {
  const { success, stderr } = await new Deno.Command("ffmpeg", {
    args: [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `${source}=size=320x200`,
      "-frames:v",
      "1",
      path,
    ],
    stdout: "null",
    stderr: "piped",
  }).output();
  if (!success) throw new Error(new TextDecoder().decode(stderr));
}
await Deno.mkdir(`${cwd}/renders`, { recursive: true });
await picture(`${cwd}/renders/a.png`, "testsrc");
await picture(`${cwd}/renders/b.png`, "testsrc2");
await picture(`${cwd}/renders/c.png`, "smptebars");

const PAGE = `<p>Pick a front.</p>
<helm-choices name="front" options='[
  {"id":"a","label":"A · by media","media":"renders/a.png"},
  {"id":"b","label":"B · by preview","preview":"<img src=\\"renders/b.png\\" style=\\"width:100%\\">"}]'></helm-choices>
<h3>Plain</h3>
<img id="plain" src="renders/c.png" style="width:200px">
<h3>Built by the page's script</h3>
<div id="built"></div>
<script>
const name = "renders/" + "missing.png";
document.getElementById("built").innerHTML =
  '<img id="missing" src="' + name + '"><img id="net" src="https://example.com/x.png">';
setTimeout(() => {
  const img = (selector) => document.querySelector(selector);
  const loaded = (node) => !!node && node.complete && node.naturalWidth > 0;
  const noteAfter = (node) => node && node.nextElementSibling &&
    node.nextElementSibling.classList.contains("helm-missing")
    ? node.nextElementSibling.textContent : null;
  parent.postMessage({ check: {
    media: loaded(img("helm-choices img.hk-media")),
    preview: loaded(img('helm-choices img[data-helm-path="renders/b.png"]')),
    plain: loaded(img("#plain")),
    plainSrc: img("#plain").getAttribute("src"),
    missingHidden: img("#missing").style.display === "none",
    missingNote: noteAfter(img("#missing")),
    netNote: noteAfter(img("#net")),
  } }, "*");
}, 2500);
</script>`;

const r = await rig();
const id = await r.start();
const opened = await r.driver.tool(id, "open_panel", {
  title: "Pick a front",
  html: PAGE,
});
if (opened.isError) throw new Error(opened.text);
// The page as the reported picker wrote it, from a directory above: refused.
const refused = await r.driver.tool(id, "open_panel", {
  title: "Pick",
  html:
    `<helm-choices name="x" options='[{"label":"A","media":"app/renders/a.png"}]'></helm-choices>`,
});
r.finish(id, "Opened a panel.");
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "panel-images-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-images-chrome-" });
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
    width: 1100,
    height: 1300,
    // 1, not 2: headless Chrome paints an out-of-process frame at 1x, clipped.
    deviceScaleFactor: 1,
    mobile: false,
  });
  expect(
    refused.isError && refused.text.includes("not found: ") &&
      refused.text.includes("app/renders/a.png"),
    "a page naming a missing picture is refused, saying where helm looked",
  );
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`addEventListener("message", (e) => {
    if (e.data?.check) window.__check = e.data.check; });
    location.hash = "#/s/${id}"`);
  let seen: any = null;
  for (let tries = 0; tries < 40 && !seen; tries++) {
    await sleep(500);
    seen = await evaluate("window.__check ?? null");
  }
  console.log(JSON.stringify(seen));
  expect(seen?.media === true, "an option's media loads");
  expect(seen?.preview === true, "a plain src in preview markup loads");
  expect(seen?.plain === true, "a plain src in the page loads");
  expect(
    typeof seen?.plainSrc === "string" &&
      seen.plainSrc.startsWith("/panel-media/"),
    "by the panel's media route",
  );
  expect(
    seen?.missingHidden === true &&
      typeof seen?.missingNote === "string" &&
      seen.missingNote.startsWith("Image not found: ") &&
      seen.missingNote.includes("renders/missing.png"),
    "a missing one is said in words in its place",
  );
  expect(
    typeof seen?.netNote === "string" &&
      seen.netNote.includes("never from the network"),
    "one from the network says panels load none",
  );
  await sleep(1500);
  await capture("panel");
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await r.host.stop();
  r.store.close();
  for (const dir of [keyDir, profile]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
