// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks `<helm-live>` (`docs/agent-panels.md`, step 13) in a real browser,
 * at a desktop's and a phone's size: a frame rewritten every second shows a
 * steady "● LIVE" (no age, no flapping, over 20 s), and a status .json is
 * read on each change; left alone, it is "Paused" within 3-6 s, the image
 * not dimmed, then past `stale` "Stale · last frame under a minute ago", and
 * the image dims; written again, it is live again. It runs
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
<helm-live id="cam" src="live/frame.jpg" stale="10s" alt="Camera"></helm-live>
<helm-live id="status" src="live/status.json" stale="10s">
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
  live: cam.hasAttribute("data-live"),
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
  const timer = setInterval(() => write().catch(console.error), 1000);
  return sleep(ms).then(() => clearInterval(timer));
};
/** Every badge seen while `ms` passes, sampled four times a second. */
const watch = async (ms: number) => {
  const seen: any[] = [];
  for (const end = Date.now() + ms; Date.now() < end;) {
    seen.push(await latest());
    await sleep(250);
  }
  return seen;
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
    // Warm up, then watch 20 s of a frame written every second.
    let stop = writing(24000);
    await sleep(4000);
    const flipsBefore = (await latest())?.flips;
    const seen = await watch(20000);
    await stop;
    const live: any = seen.at(-1);
    console.log(name, "writing", JSON.stringify(live));
    const badges = [...new Set(seen.map((l) => l?.badge))];
    expect(
      badges.length === 1 && badges[0] === "● LIVE" &&
        seen.every((l) => l?.live && !l?.stale) &&
        live?.flips === flipsBefore,
      `${name}: a frame written every second is a steady "● LIVE" for 20 s ` +
        `(saw ${JSON.stringify(badges)})`,
    );
    expect(live?.img === 640, `${name}: and shown`);
    expect(
      live?.datas >= 15 && live?.layer >= tick - 1,
      `${name}: the status is read on each change (${live?.datas})`,
    );
    await capture(`${name}-live`);
    const lastWrite = tick;
    const stopped = Date.now();
    let paused: any = null;
    while (Date.now() - stopped < 8000) {
      const now: any = await latest();
      if (!now?.live) {
        paused = now;
        break;
      }
      await sleep(100);
    }
    const after = (Date.now() - stopped) / 1000;
    console.log(name, "stopped", after, JSON.stringify(paused));
    expect(
      paused?.badge === "Paused" && after >= 2 && after <= 6,
      `${name}: a writer that stopped is "Paused" in ${after.toFixed(1)} s`,
    );
    expect(
      paused?.stale === false && Number(paused?.opacity) > 0.9,
      `${name}: and the frame is not dimmed yet`,
    );
    const pausedSeen = await watch(3000);
    expect(
      pausedSeen.every((l) => l?.badge === "Paused"),
      `${name}: Paused does not tick`,
    );
    await capture(`${name}-paused`);
    await sleep(Math.max(0, 11000 - (Date.now() - stopped)));
    const stale: any = await latest();
    console.log(name, "stale", JSON.stringify(stale));
    expect(
      stale?.badge === "Stale · last frame under a minute ago",
      `${name}: past stale it says Stale, with a coarse age`,
    );
    expect(
      stale?.stale === true && Number(stale?.opacity) < 0.6,
      `${name}: and the frame is dimmed`,
    );
    expect(
      stale?.statusBadge === "Stale · last update under a minute ago" &&
        stale?.layer === lastWrite,
      `${name}: the status says Stale too, keeping its last data`,
    );
    await capture(`${name}-stale`);
    stop = writing(3000);
    await stop;
    const back: any = await latest();
    expect(
      back?.live === true && back?.badge === "● LIVE",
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
