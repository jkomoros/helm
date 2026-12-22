// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks `<helm-live>` (`docs/agent-panels.md`, step 13) in a real browser,
 * at a desktop's and a phone's size: a frame rewritten every half second
 * shows "LIVE" with its true age, and a status .json is read on each change;
 * left alone past `stale`, the badge says "Stale" with how long ago the file
 * was written, and the image dims; written again, it is live again. It runs
 * a throwaway host with the fake driver (no agent, no quota) and a headless
 * Chrome on a profile of its own. The frames are made with ffmpeg.
 *
 *   deno run -A scripts/live-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-live-key-" });

/** One still of a test card, as `ffmpeg` draws it. */
async function still(path: string, source: string) {
  const { success, stderr } = await new Deno.Command("ffmpeg", {
    args: [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `${source}=size=640x360:rate=1`,
      "-frames:v",
      "1",
      path,
    ],
    stdout: "null",
    stderr: "piped",
  }).output();
  if (!success) throw new Error(new TextDecoder().decode(stderr));
}
await Deno.mkdir(`${cwd}/live`, { recursive: true });
await still(`${cwd}/live/a.jpg`, "testsrc");
await still(`${cwd}/live/b.jpg`, "testsrc2");
const frames = [
  await Deno.readFile(`${cwd}/live/a.jpg`),
  await Deno.readFile(`${cwd}/live/b.jpg`),
];
let tick = 0;
/** What a capture process does: replace the frame, and the status. */
async function write() {
  tick++;
  await Deno.writeFile(`${cwd}/live/frame.jpg.tmp`, frames[tick % 2]);
  await Deno.rename(`${cwd}/live/frame.jpg.tmp`, `${cwd}/live/frame.jpg`);
  await Deno.writeTextFile(
    `${cwd}/live/status.json`,
    JSON.stringify({ layer: tick }),
  );
}
await write();

const PAGE = `<h3>Printer</h3>
<helm-live id="cam" src="live/frame.jpg" every="500ms" stale="3s"
  alt="Camera"></helm-live>
<helm-live id="status" src="live/status.json" every="500ms" stale="3s">
</helm-live>
<p id="layer"></p>
<script>
const cam = document.getElementById("cam");
const status = document.getElementById("status");
let datas = 0, layer = null, flips = 0;
status.addEventListener("data", (e) => {
  datas++; layer = e.detail.layer;
  document.getElementById("layer").textContent = "Layer " + layer;
});
cam.addEventListener("change", () => flips++);
setInterval(() => parent.postMessage({ live: {
  badge: cam.querySelector(".hk-live-badge").textContent,
  stale: cam.hasAttribute("data-stale"),
  img: cam.querySelector("img").naturalWidth,
  opacity: getComputedStyle(cam.querySelector("img")).opacity,
  statusBadge: status.querySelector(".hk-live-badge").textContent,
  datas, layer, flips, age: cam.value.age,
} }, "*"), 250);
</script>`;

const r = await rig();
const id = await r.start();
const opened = await r.driver.tool(id, "open_panel", {
  title: "Printer feed",
  html: PAGE,
  files: ["live"],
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
  assets: new PageAssets(await buildPage(codeDir), "live-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-live-chrome-" });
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

const latest = async () => await evaluate("window.__live ?? null");
const writing = (ms: number) => {
  const timer = setInterval(() => write().catch(console.error), 500);
  return sleep(ms).then(() => clearInterval(timer));
};

try {
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`addEventListener("message", (e) => {
    if (e.data?.live) window.__live = e.data.live; });
    location.hash = "#/s/${id}"`);
  for (
    const [name, width, height, mobile] of [
      ["desktop", 1100, 1300, false],
      ["phone", 390, 844, true],
    ] as const
  ) {
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
    await writing(3000);
    const live: any = await latest();
    console.log(name, "writing", JSON.stringify(live));
    expect(
      /^● LIVE · [0-2] s ago$/.test(live?.badge ?? ""),
      `${name}: a frame being written is LIVE, by its true age`,
    );
    expect(live?.stale === false && live?.img === 640, `${name}: and shown`);
    expect(
      live?.datas >= 3 && live?.layer >= tick - 1,
      `${name}: the status is read on each change (${live?.datas})`,
    );
    await capture(`${name}-live`);
    const lastWrite = tick;
    await sleep(5000);
    const stale: any = await latest();
    console.log(name, "stopped", JSON.stringify(stale));
    expect(
      /^Stale · last frame [4-6] s ago$/.test(stale?.badge ?? ""),
      `${name}: a writer that stopped shows as Stale, with when it last wrote`,
    );
    expect(
      stale?.stale === true && Number(stale?.opacity) < 0.6,
      `${name}: and the frame is dimmed`,
    );
    expect(
      /^Stale · last update/.test(stale?.statusBadge ?? "") &&
        stale?.layer === lastWrite,
      `${name}: the status says Stale too, keeping its last data`,
    );
    await capture(`${name}-stale`);
    await writing(1500);
    const back: any = await latest();
    expect(
      back?.stale === false && /^● LIVE/.test(back?.badge ?? ""),
      `${name}: written again, it is live again`,
    );
  }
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
