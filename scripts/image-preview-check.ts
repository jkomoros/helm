// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that a thumbnail is seen large (src/client/image-preview.ts): an
 * image an agent's message names, a clip in the composer and an image sent
 * with a message. With a mouse, resting on one shows it large beside it, on
 * the screen and clear of the thumbnail, and leaving or Escape hides it; a
 * click on a composer clip shows it full-screen. On a phone, a long press on
 * a sent image shows it full-screen without opening a tab, and a tap closes
 * it. It runs a throwaway host with the fake driver (no agent, no quota) and
 * loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/image-preview-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-preview-" });

const dataDir = await Deno.makeTempDir({ prefix: "helm-preview-data-" });
const r = await rig({ dataDir });
const id = await r.start("Show me the mockup.");

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "image-preview-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-clips-chrome-" });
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
const metrics = (width: number, height: number, mobile: boolean) =>
  call("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 2,
    mobile,
  });
const centre = (selector: string) =>
  evaluate(`(() => {
    // The one a pointer can reach: the overview may hold a copy too.
    for (const el of document.querySelectorAll(${JSON.stringify(selector)})) {
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (document.elementFromPoint(x, y) !== el) continue;
      globalThis.thumb = el;
      return { x, y };
    }
    return null;
  })()`);
const mouse = (x: number, y: number) =>
  call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
// Where the hover preview is, and whether it is on the screen, clear of the
// thumbnail under the pointer, and larger than it.
const floating = (_selector: string) =>
  evaluate(`(() => {
    const layer = document.querySelector(".image-preview");
    if (!layer) return null;
    const thumb = globalThis.thumb;
    const a = layer.getBoundingClientRect(), b = thumb.getBoundingClientRect();
    const clear = a.right <= b.left || b.right <= a.left ||
      a.bottom <= b.top || b.bottom <= a.top;
    const inside = a.left >= 0 && a.top >= 0 &&
      a.right <= innerWidth && a.bottom <= innerHeight;
    return { clear, inside, larger: a.width > b.width * 1.5,
      w: Math.round(a.width), h: Math.round(a.height) };
  })()`);
const sheetOpen = () =>
  evaluate(`!!document.querySelector(".image-preview-sheet")`);
const pages = async () =>
  (await send("Target.getTargets")).targetInfos
    .filter((t: any) => t.type === "page").length;

const MD = "helm-transcript a.md-image img, .md a.md-image img";
const CHIP = ".composer .attachments img";
const SENT = ".sent-files img";

try {
  // A screenshot to show: a page of Chrome's own, drawn large.
  await metrics(1000, 700, false);
  await call("Page.navigate", {
    url: "data:text/html," + encodeURIComponent(
      `<body style="margin:0;font:28px sans-serif;background:#f4f1ea">
       <div style="background:#2b2b2b;color:#fff;padding:24px">A mockup</div>
       <div style="display:flex;gap:24px;padding:24px">
       <div style="flex:1;height:420px;background:#c9d6e3"></div>
       <div style="flex:2;height:420px;background:#e3cfc9;padding:24px">
       Readable only when large</div></div></body>`,
    ),
  });
  await sleep(500);
  const { data } = await call("Page.captureScreenshot", {});
  const png = `${cwd}/mockup.png`;
  await Deno.writeFile(
    png,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  r.finish(id, `Here is the mockup:\n\n![the mockup](${png})`);
  await settle();

  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1200);
  await evaluate(`document.querySelector(".nudge-close")?.click()`);
  await evaluate(`[...document.querySelectorAll("button, a")]
    .find((b) => b.textContent.trim() === "Chat")?.click()`);
  await sleep(600);

  // The agent's image, hovered.
  const md = await centre(MD);
  expect(!!md, "the agent's image is drawn as a thumbnail");
  await mouse(md.x, md.y);
  await sleep(100);
  expect(!(await floating(MD)), "no preview before the pause");
  await sleep(400);
  const big = await floating(MD);
  expect(
    !!big && big.clear && big.inside && big.larger,
    `resting on it shows it large, on the screen, clear of it (${
      JSON.stringify(big)
    })`,
  );
  await capture("desktop-hover");
  await mouse(5, 5);
  await sleep(100);
  expect(!(await floating(MD)), "leaving it hides the preview");
  await mouse(md.x, md.y);
  await sleep(450);
  await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape" });
  await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape" });
  await sleep(100);
  expect(!(await floating(MD)), "Escape hides the preview");
  await mouse(5, 5);

  // A clip in the composer: attached, hovered, clicked.
  const { root } = await call("DOM.getDocument", { depth: -1 });
  const { nodeId } = await call("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: ".pane.session > .composer input[type=file]",
  });
  await call("DOM.setFileInputFiles", { nodeId, files: [png] });
  await sleep(800);
  const chip = await centre(CHIP);
  expect(!!chip, "the clip shows in the composer");
  await mouse(chip.x, chip.y);
  await sleep(450);
  const chipBig = await floating(CHIP);
  expect(
    !!chipBig && chipBig.clear && chipBig.inside && chipBig.larger,
    `resting on the clip shows it large (${JSON.stringify(chipBig)})`,
  );
  await capture("composer-hover");
  await call("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: chip.x,
    y: chip.y,
    button: "left",
    clickCount: 1,
  });
  await call("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: chip.x,
    y: chip.y,
    button: "left",
    clickCount: 1,
  });
  await sleep(200);
  expect(await sheetOpen(), "a click on the clip shows it full-screen");
  expect(
    await evaluate(
      `document.activeElement?.classList.contains("image-preview-sheet")`,
    ),
    "the sheet takes the keyboard from the composer",
  );
  await capture("composer-sheet");
  await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape" });
  await sleep(100);
  expect(!(await sheetOpen()), "Escape closes it");

  // Sent with a message.
  await evaluate(`(() => {
    const box = document.querySelector(".pane.session > .composer textarea");
    box.value = "Like this?";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector(".pane.session > .composer button.primary").click();
  })()`);
  await sleep(1200);
  await settle();
  await capture("after-send");
  const sent = await centre(SENT);
  expect(!!sent, "the sent image shows in the transcript");
  await mouse(sent.x, sent.y);
  await sleep(450);
  const sentBig = await floating(SENT);
  expect(
    !!sentBig && sentBig.clear && sentBig.inside && sentBig.larger,
    `resting on the sent image shows it large (${JSON.stringify(sentBig)})`,
  );
  await capture("sent-hover");
  await mouse(5, 5);

  // A phone: no hover; a long press shows it full-screen, a tap closes it.
  await call("Emulation.setEmulatedMedia", {
    features: [
      { name: "pointer", value: "coarse" },
      { name: "hover", value: "none" },
    ],
  });
  await call("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  await metrics(390, 844, true);
  await sleep(800);
  const before = await pages();
  const at = await centre(MD);
  const touch = async (x: number, y: number, hold: number) => {
    await call("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y, radiusX: 4, radiusY: 4, force: 1, id: 1 }],
    });
    await sleep(hold);
    await call("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  };
  await touch(at.x, at.y, 700);
  await sleep(300);
  expect(await sheetOpen(), "a long press shows it full-screen");
  expect(
    (await pages()) === before,
    "and the link under it does not open a tab",
  );
  await capture("phone-sheet");
  await sleep(500);
  await touch(195, 420, 60);
  await sleep(300);
  expect(!(await sheetOpen()), "a tap closes it");
  await capture("phone-closed");
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await r.host.stop();
  r.store.close();
  for (const dir of [keyDir, profile, dataDir]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
