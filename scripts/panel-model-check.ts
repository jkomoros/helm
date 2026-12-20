// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks 3D models in a panel's page (`docs/rich-views.md`, slice 1) in a
 * real browser: the page imports the three.js helm carries by its bare
 * name; `<helm-model>` draws an STL the agent declared, far over a page's
 * size; a tap makes it live and a second tap picks a point, which is its
 * value and goes in a send; the page reads its declared file and nothing
 * else (not an undeclared file, not media's bytes, not helm). Then the same
 * at a phone's width, with two models in a page that scrolls. It runs a
 * throwaway host with the fake driver (no agent, no quota) and a headless
 * Chrome on a profile of its own.
 *
 *   deno run -A scripts/panel-model-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-model-key-" });

/** A binary STL of a lumpy sphere: `rings` by `rings * 2` quads. */
function sphereStl(rings: number, radius: number): Uint8Array<ArrayBuffer> {
  const point = (i: number, j: number) => {
    const theta = (i / rings) * Math.PI;
    const phi = (j / (rings * 2)) * Math.PI * 2;
    const r = radius * (1 + 0.08 * Math.sin(phi * 6) * Math.sin(theta * 5));
    // Z is up, as a printer's file is.
    return [
      r * Math.sin(theta) * Math.cos(phi),
      r * Math.sin(theta) * Math.sin(phi),
      r * Math.cos(theta) + radius,
    ];
  };
  const triangles: number[][][] = [];
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < rings * 2; j++) {
      const a = point(i, j), b = point(i + 1, j);
      const c = point(i + 1, j + 1), d = point(i, j + 1);
      triangles.push([a, b, c], [a, c, d]);
    }
  }
  const data = new Uint8Array(84 + triangles.length * 50);
  const view = new DataView(data.buffer);
  view.setUint32(80, triangles.length, true);
  triangles.forEach((triangle, index) => {
    let at = 84 + index * 50 + 12;
    for (const vertex of triangle) {
      for (const value of vertex) {
        view.setFloat32(at, value, true);
        at += 4;
      }
    }
  });
  return data;
}
await Deno.mkdir(`${cwd}/out`, { recursive: true });
await Deno.writeFile(`${cwd}/out/part.stl`, sphereStl(160, 20));
await Deno.writeFile(`${cwd}/out/small.stl`, sphereStl(24, 12));
await Deno.writeFile(`${cwd}/secret.stl`, sphereStl(8, 5));
const size = (await Deno.stat(`${cwd}/out/part.stl`)).size;

const PAGE = `<p>Where did it fail? Tap the model, then tap the spot.</p>
<helm-model name="view" src="out/part.stl" up="z"></helm-model>
<input name="note" value="layer shift here">
<helm-send label="Send comment"></helm-send>
<script type="module">
import * as THREE from "three";
const state = { origin, revision: THREE.REVISION };
const model = document.querySelector("helm-model");
const tap = (x, y) => {
  const canvas = model.querySelector("canvas");
  const box = canvas.getBoundingClientRect();
  const at = { clientX: box.left + box.width * x, clientY: box.top + box.height * y,
    bubbles: true, pointerId: 1, isPrimary: true, button: 0, buttons: 1,
    pointerType: "touch" };
  canvas.dispatchEvent(new PointerEvent("pointerdown", at));
  canvas.dispatchEvent(new PointerEvent("pointerup", { ...at, buttons: 0 }));
};
const until = async (test) => {
  for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 100));
};
await until(() => model.querySelector(".hk-model-note")?.textContent === "Tap to turn and zoom" ||
  model.querySelector(".hk-model-note")?.textContent === "");
state.note = model.querySelector(".hk-model-note")?.textContent;
state.canvas = !!model.querySelector("canvas");
tap(0.5, 0.5);
tap(0.5, 0.5);
await until(() => model.value?.pick);
state.value = model.value;
state.collected = helmCollect();
const read = async (url) => {
  try {
    const response = await fetch(url);
    return response.ok ? (await response.arrayBuffer()).byteLength : "status " + response.status;
  } catch { return "blocked"; }
};
state.declared = await read(helm.file("out/part.stl"));
state.undeclared = await read(helm.file("secret.stl"));
state.otherDeclaredDir = await read(helm.file("out/small.stl"));
state.media = await read(helm.media("out/part.stl"));
state.helm = await read("/version");
parent.postMessage({ check: state }, "*");
</script>`;

const PHONE_PAGE = `<p>Which of these two?</p>
<helm-model name="a" src="out/part.stl" up="z"></helm-model>
<helm-model name="b" src="out/small.stl" up="z" color="#c84"></helm-model>
<p style="height: 400px">The page scrolls past the models.</p>
<script type="module">
const models = [...document.querySelectorAll("helm-model")];
const until = async (test) => {
  for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 100));
};
await until(() => models.every((m) => m.querySelector(".hk-model-note")?.textContent === "Tap to turn and zoom"));
const canvas = models[0].querySelector("canvas");
const state = {
  notes: models.map((m) => m.querySelector(".hk-model-note")?.textContent),
  touchAction: getComputedStyle(canvas).touchAction,
};
const box = canvas.getBoundingClientRect();
const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2,
  bubbles: true, pointerId: 1, isPrimary: true, button: 0, pointerType: "touch" };
canvas.dispatchEvent(new PointerEvent("pointerdown", at));
canvas.dispatchEvent(new PointerEvent("pointerup", at));
await new Promise((r) => setTimeout(r, 100));
state.live = { touchAction: getComputedStyle(canvas).touchAction,
  done: !models[0].querySelector(".hk-model-done").hidden };
models[0].querySelector(".hk-model-done").click();
state.after = getComputedStyle(canvas).touchAction;
parent.postMessage({ check: state }, "*");
</script>`;

const r = await rig();
const id = await r.start();
const opened = await r.driver.tool(id, "open_panel", {
  title: "Where did it fail?",
  html: PAGE,
  files: ["out/part.stl"],
});
if (opened.isError) throw new Error(opened.text);
// Its own session, so its frame is the one on screen at a phone's size.
const phoneId = await r.start("pick a screw");
const phone = await r.driver.tool(phoneId, "open_panel", {
  title: "Pick a screw",
  html: PHONE_PAGE,
  files: ["out"],
});
if (phone.isError) throw new Error(phone.text);
r.finish(id, "Opened a panel.");
r.finish(phoneId, "Opened a panel.");
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "panel-model-check"),
});
const base = `http://127.0.0.1:${server.port}`;

const profile = await Deno.makeTempDir({ prefix: "helm-model-chrome-" });
const browser = new Deno.Command(chrome, {
  args: [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--hide-scrollbars",
    "--enable-unsafe-swiftshader",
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
  if (
    Deno.env.get("DEBUG") && message.method === "Target.attachedToTarget"
  ) {
    const child = message.params.sessionId;
    send("Runtime.enable", {}, child).catch(() => {});
    send("Log.enable", {}, child).catch(() => {});
    send("Runtime.runIfWaitingForDebugger", {}, child).catch(() => {});
  }
  if (Deno.env.get("DEBUG") && message.method) {
    if (message.method === "Runtime.consoleAPICalled") {
      console.log(
        "console:",
        JSON.stringify(
          message.params.args.map((a: any) => a.value ?? a.description),
        ),
      );
    } else if (message.method === "Log.entryAdded") {
      console.log("log:", message.params.entry.text);
    } else if (message.method === "Runtime.exceptionThrown") {
      console.log(
        "exception:",
        JSON.stringify(
          message.params.exceptionDetails.exception?.description ??
            message.params.exceptionDetails.text,
        ),
      );
    }
  }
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
const report = async (title: string) => {
  for (let tries = 0; tries < 60; tries++) {
    await sleep(500);
    const check = await evaluate(`window.__checks?.[${JSON.stringify(title)}]`);
    if (check) return check;
  }
  return null;
};
const listen = `addEventListener("message", (e) => {
  if (!e.data?.check) return;
  (window.__checks ??= {})[e.data.check.notes ? "phone" : "desk"] = e.data.check;
});`;

try {
  if (Deno.env.get("DEBUG")) {
    await call("Runtime.enable");
    await call("Log.enable");
    await call("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
  }
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 1600,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`${listen} location.hash = "#/s/${id}"`);
  const seen: any = await report("desk");
  console.log(JSON.stringify(seen));
  expect(size > 256 * 1024, `the model is over a page's size (${size} bytes)`);
  expect(seen?.origin === "null", "the page's origin is opaque");
  expect(seen?.revision === "187", "the page imports helm's three by name");
  expect(seen?.canvas && seen?.note !== undefined, "helm-model drew a canvas");
  expect(
    Array.isArray(seen?.value?.pick?.point) &&
      Array.isArray(seen?.value?.camera?.position),
    "a tap makes it live, a second picks a point: its value",
  );
  expect(
    seen?.collected?.view?.pick && seen?.collected?.note === "layer shift here",
    "a send carries the point and the note",
  );
  expect(seen?.declared === size, "the page reads its declared model");
  expect(
    seen?.undeclared === "blocked" && seen?.otherDeclaredDir === "blocked",
    "and no file it was not given (refused, and unreadable even as a 404)",
  );
  expect(seen?.media === "blocked", "nor media's bytes");
  expect(seen?.helm === "blocked", "nor anything of helm's");
  await sleep(1500);
  await capture("desktop");

  await call("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await call("Emulation.setTouchEmulationEnabled", { enabled: true });
  await evaluate(`window.__checks = {}; location.reload()`);
  await sleep(1500);
  await evaluate(`${listen} location.hash = "#/s/${phoneId}"`);
  const phoneSeen: any = await report("phone");
  console.log(JSON.stringify(phoneSeen));
  expect(
    phoneSeen?.notes?.every((note: string) => note === "Tap to turn and zoom"),
    "on a phone, two models in a scrolling page both wait for a tap",
  );
  expect(
    phoneSeen?.touchAction !== "none",
    "a waiting model leaves the page its scroll",
  );
  expect(
    phoneSeen?.live?.touchAction === "none" && phoneSeen?.live?.done,
    "a tap makes it live, with Done",
  );
  expect(phoneSeen?.after !== "none", "Done gives the page its scroll back");
  await sleep(1500);
  await capture("phone");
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
