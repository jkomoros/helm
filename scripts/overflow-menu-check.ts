// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Clicks the sidebar header's ⋯ More button 20 times, with the mouse, while
 * a session with a long transcript streams a step every 80 ms, and checks the
 * menu opens on every click and stays open. A transcript stuck to its end
 * scrolls on each step; the menu used to take any scroll in the page for the
 * user's and close, so in a busy session about half the clicks seemed lost;
 * and any press outside it armed its button's toggle, so a click on ⋯ just
 * after dismissing the menu elsewhere was swallowed.
 * It runs a throwaway host with the fake driver (no agent, no quota) and
 * loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/overflow-menu-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { rig, settle } from "../test/bus-rig.ts";
import { claudeEvents } from "../test/fake-driver.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-overflow-menu-" });

const r = await rig();
const id = await r.start("lead the work");
await settle();
// A long transcript, its turn still running.
for (let i = 0; i < 300; i++) {
  r.driver.emit(
    id,
    claudeEvents.assistant(
      `Step ${i}: read the file, then the next.\n\n${
        "Some words. ".repeat(20)
      }`,
    ),
  );
}
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "overflow-menu-check"),
});
const base = `http://127.0.0.1:${server.port}`;

const profile = await Deno.makeTempDir({
  prefix: "helm-overflow-menu-chrome-",
});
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
const { sessionId: page } = await send("Target.attachToTarget", {
  targetId,
  flatten: true,
});
const call = (method: string, params = {}) => send(method, params, page);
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
const menuOpen = () =>
  evaluate(
    `!!document.querySelector('helm-context-menu [role="menu"][aria-label="More"]')`,
  );
const mouse = (type: string, x: number, y: number) =>
  call("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: "left",
    buttons: type === "mouseReleased" ? 0 : 1,
    clickCount: 1,
  });

let streaming = true;
let steps = 0;
const stream = (async () => {
  while (streaming) {
    r.driver.emit(
      id,
      claudeEvents.assistant(
        `Live step ${++steps}. ${"More words. ".repeat(8)}`,
      ),
    );
    await settle();
    await sleep(80);
  }
})();

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(2500);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1500);
  // The Chat view, whose transcript keeps to its end as steps come.
  await evaluate(`[...document.querySelectorAll(".view-toggle button")]
    .find((b) => b.textContent.trim() === "Chat")?.click()`);
  await sleep(1500);
  await evaluate(`(() => {
    window.__scrolls = 0;
    addEventListener("scroll", () => window.__scrolls++, true);
    window.__long = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__long.push(entry.duration);
    }).observe({ type: "longtask" });
  })()`);
  expect(
    await evaluate(
      `document.querySelectorAll("helm-transcript [data-key]").length > 50`,
    ),
    "the session's long transcript shows",
  );
  const box = await evaluate(`(() => {
    const b = document.querySelector(".header-more").getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  })()`);
  let opened = 0;
  let stayed = 0;
  for (let i = 0; i < 20; i++) {
    await mouse("mouseMoved", box.x, box.y);
    await mouse("mousePressed", box.x, box.y);
    await sleep(30);
    await mouse("mouseReleased", box.x, box.y);
    await sleep(150);
    if (await menuOpen()) opened++;
    await sleep(500);
    if (await menuOpen()) stayed++;
    if (i === 0) await capture("open");
    // Close it with Escape, as a person might, then wait past the toggle.
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape" });
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape" });
    await sleep(500);
  }
  expect(steps > 50, `steps streamed meanwhile (${steps})`);
  const long: number[] = await evaluate("window.__long");
  console.log(
    `meanwhile: ${await evaluate(
      "window.__scrolls",
    )} scroll events, ${long.length} long tasks` +
      (long.length ? ` (longest ${Math.max(...long).toFixed(0)} ms)` : ""),
  );
  expect(opened === 20, `the menu opened on ${opened} of 20 clicks`);
  expect(stayed === 20, `and stayed open on ${stayed} of 20`);

  // A press outside still closes it, and a click on ⋯ while open closes it.
  await mouse("mousePressed", box.x, box.y);
  await mouse("mouseReleased", box.x, box.y);
  await sleep(200);
  await mouse("mousePressed", 800, 450);
  await mouse("mouseReleased", 800, 450);
  await sleep(200);
  expect(!(await menuOpen()), "a press outside closes it");
  await mouse("mousePressed", box.x, box.y);
  await mouse("mouseReleased", box.x, box.y);
  await sleep(200);
  expect(await menuOpen(), "a click on ⋯ just after a press outside opens it");
  await mouse("mousePressed", box.x, box.y);
  await mouse("mouseReleased", box.x, box.y);
  await sleep(200);
  expect(!(await menuOpen()), "a second click on ⋯ closes it");
} finally {
  streaming = false;
  await stream;
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await r.host.stop();
  await Deno.remove(profile, { recursive: true }).catch(() => {});
  await Deno.remove(keyDir, { recursive: true }).catch(() => {});
}

if (failures.length) {
  console.log(`${failures.length} failed`);
  Deno.exit(1);
}
console.log("all passed");
