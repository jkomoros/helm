// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks media in a panel's page (`docs/agent-panels.md`, step 6) in a real
 * browser: a video of the session's, far over the page's 256 KB, plays and
 * seeks inside the sandboxed frame by `<helm-media>` and `helm.media()`;
 * the page's script can show it and cannot read it; a file outside the
 * session's directories, and a missing one, fail alike; and nothing else of
 * helm's loads. It runs a throwaway host with the fake driver (no agent, no
 * quota) and a headless Chrome on a profile of its own. The video is made
 * with ffmpeg, which must be installed.
 *
 *   deno run -A scripts/panel-media-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-media-key-" });
const outside = await Deno.makeTempDir({ prefix: "helm-media-outside-" });

/** Ten seconds of a test card with a clock, as `ffmpeg` draws it. */
async function film(path: string, source: string) {
  const { success, stderr } = await new Deno.Command("ffmpeg", {
    args: [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `${source}=duration=10:size=640x360:rate=30`,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-b:v",
      "2M",
      "-movflags",
      "+faststart",
      path,
    ],
    stdout: "null",
    stderr: "piped",
  }).output();
  if (!success) throw new Error(new TextDecoder().decode(stderr));
}
await Deno.mkdir(`${cwd}/renders`, { recursive: true });
await film(`${cwd}/renders/take_a.mp4`, "testsrc");
await film(`${cwd}/renders/take_b.mp4`, "testsrc2");
await film(`${outside}/secret.mp4`, "testsrc");
const size = (await Deno.stat(`${cwd}/renders/take_a.mp4`)).size;

const PAGE = `<p>Which take? Comment at a timecode.</p>
<helm-choices name="take" options='[
  {"id":"a","label":"Take A","media":"renders/take_a.mp4"},
  {"id":"b","label":"Take B","media":"renders/take_b.mp4"}]'></helm-choices>
<helm-media name="cut" src="renders/take_a.mp4"></helm-media>
<input name="note" placeholder="Note at this timecode" value="too dark here">
<helm-send label="Send comment"></helm-send>
<script>
const state = { origin, reloaded: false };
helm.on("state", (saved) => { state.reloaded = saved !== null; });
const video = document.querySelector("helm-media video");
const loads = (tag, src) => new Promise((resolve) => {
  const node = document.createElement(tag);
  node.onerror = () => resolve("error");
  node[tag === "img" ? "onload" : "onloadedmetadata"] = () => resolve("loaded");
  setTimeout(() => resolve("nothing"), 3000);
  node.src = src;
});
video.addEventListener("loadedmetadata", () => {
  state.duration = video.duration;
  state.width = video.videoWidth;
  if (!state.reloaded) video.currentTime = 7.5;
}, { once: true });
video.addEventListener("seeked", async () => {
  state.seeked = video.currentTime;
  state.value = document.querySelector("helm-media").value;
  // Shown, not read: a canvas it is drawn on gives nothing back.
  const canvas = document.createElement("canvas");
  canvas.getContext("2d").drawImage(video, 0, 0);
  try { canvas.toDataURL(); state.pixels = "read"; } catch { state.pixels = "blocked"; }
  try { await fetch(helm.media("renders/take_a.mp4")); state.fetch = "read"; }
  catch { state.fetch = "blocked"; }
  try { await fetch("/version"); state.helm = "read"; } catch { state.helm = "blocked"; }
  state.outside = await loads("video", helm.media(${
  JSON.stringify(`${outside}/secret.mp4`)
}));
  state.missing = await loads("video", helm.media("renders/none.mp4"));
  state.inside = await loads("video", helm.media("renders/take_b.mp4"));
  state.otherRoute = await loads("img", "/favicon.svg");
  state.collected = helmCollect();
  parent.postMessage({ check: state }, "*");
  // Once: ask helm's page for the page again, as it does when its media's
  // address is about to end.
  if (!state.reloaded) {
    helm.save({ once: true });
    parent.postMessage({ helm: "reload" }, "*");
  }
}, { once: true });
</script>`;

const r = await rig();
const id = await r.start();
const opened = await r.driver.tool(id, "open_panel", {
  title: "Review the cut",
  html: PAGE,
});
if (opened.isError) throw new Error(opened.text);
r.finish(id, "Opened a panel.");
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "panel-media-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-media-chrome-" });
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
    height: 1500,
    // 1, not 2: headless Chrome paints an out-of-process frame at 1x, clipped.
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`addEventListener("message", (e) => {
    // Both loads' reports are kept: the second soon follows the first.
    if (e.data?.check) {
      (window.__checks ??= {})[e.data.check.reloaded] = e.data.check;
    } });
    location.hash = "#/s/${id}"`);
  const report = async (reloaded: boolean) => {
    for (let tries = 0; tries < 40; tries++) {
      await sleep(500);
      const check = await evaluate(
        `window.__checks?.[${reloaded}] ?? null`,
      );
      if (check) return check;
    }
    return null;
  };
  const seen: any = await report(false);
  console.log(JSON.stringify(seen));
  expect(size > 256 * 1024, `the video is over a page's size (${size} bytes)`);
  expect(seen?.origin === "null", "the page's origin is opaque");
  expect(
    Math.abs(seen?.duration - 10) < 0.2 && seen?.width === 640,
    "the video loaded by path",
  );
  expect(Math.abs(seen?.seeked - 7.5) < 0.1, "and seeks");
  expect(seen?.value?.t === 7.5, "helm-media's value is the timecode");
  expect(
    seen?.collected?.cut?.t === 7.5 &&
      seen?.collected?.note === "too dark here",
    "a send carries the timecode and the note",
  );
  expect(seen?.pixels === "blocked", "its pixels cannot be read");
  expect(seen?.fetch === "blocked", "nor its bytes fetched");
  expect(seen?.helm === "blocked", "nor anything of helm's");
  expect(seen?.inside === "loaded", "another take loads by helm.media()");
  expect(
    seen?.outside === "error" && seen?.missing === "error",
    "a file outside and a missing one fail alike",
  );
  expect(seen?.otherRoute === "error", "no other helm route loads");
  const again: any = await report(true);
  console.log(JSON.stringify(again));
  expect(
    again?.seeked === 7.5 && again?.inside === "loaded",
    "reloaded at the page's asking, it plays again from where it was",
  );
  // The frame is another process: give it time to paint at its size.
  await sleep(1500);
  await capture("panel");
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await r.host.stop();
  r.store.close();
  for (const dir of [keyDir, profile, outside]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
