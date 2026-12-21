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
import { zipSync } from "../vendor/three@0.187.0/examples/jsm/libs/fflate.module.js";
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
// The context is made when the model is first drawn in view.
await until(() => model.querySelector("canvas"));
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
await until(() => models.every((m) => m.querySelector("canvas")));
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

/** A tetrahedron's corners and faces, for the formats made below. */
const CORNERS = [[0, 0, 0], [20, 0, 0], [0, 20, 0], [0, 0, 20]];
const FACES = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];
const OBJ = CORNERS.map((c) => `v ${c.join(" ")}`).join("\n") + "\n" +
  FACES.map((f) => `f ${f.map((i) => i + 1).join(" ")}`).join("\n") + "\n";
/** A PLY point cloud with colours, and no faces. */
function plyCloud(count: number): string {
  const lines = [
    "ply",
    "format ascii 1.0",
    `element vertex ${count}`,
    "property float x",
    "property float y",
    "property float z",
    "property uchar red",
    "property uchar green",
    "property uchar blue",
    "end_header",
  ];
  for (let i = 0; i < count; i++) {
    const a = i * 2.399, r = Math.sqrt(i / count) * 10;
    lines.push(
      `${r * Math.cos(a)} ${r * Math.sin(a)} ${Math.sin(i / 50) * 2} ` +
        `${(i * 7) % 256} 120 ${255 - ((i * 7) % 256)}`,
    );
  }
  return lines.join("\n") + "\n";
}
/** A GLB of the tetrahedron, made by hand: a JSON chunk and a BIN chunk. */
function glb(): Uint8Array {
  const positions = new Float32Array(
    FACES.flatMap((f) => f.flatMap((i) => CORNERS[i])),
  );
  const bin = new Uint8Array(positions.buffer);
  const json = JSON.stringify({
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    accessors: [{
      bufferView: 0,
      componentType: 5126,
      count: positions.length / 3,
      type: "VEC3",
      min: [0, 0, 0],
      max: [20, 20, 20],
    }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  });
  const jsonBytes = new TextEncoder().encode(
    json + " ".repeat((4 - (json.length % 4)) % 4),
  );
  const total = 12 + 8 + jsonBytes.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode("glTF"), 0);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.length, true);
  out.set(new TextEncoder().encode("JSON"), 16);
  out.set(jsonBytes, 20);
  const at = 20 + jsonBytes.length;
  view.setUint32(at, bin.length, true);
  out.set([0x42, 0x49, 0x4e, 0x00], at + 4);
  out.set(bin, at + 8);
  return out;
}
/** A 3MF of the tetrahedron: a ZIP of its model and the part naming it. */
function threeMf(): Uint8Array {
  const text = (s: string) => new TextEncoder().encode(s);
  return zipSync({
    "[Content_Types].xml": text(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
    ),
    "_rels/.rels": text(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
    ),
    "3D/3dmodel.model": text(
      '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices>' +
        CORNERS.map((c) => `<vertex x="${c[0]}" y="${c[1]}" z="${c[2]}"/>`)
          .join("") +
        "</vertices><triangles>" +
        FACES.map((f) => `<triangle v1="${f[0]}" v2="${f[1]}" v3="${f[2]}"/>`)
          .join("") +
        '</triangles></mesh></object></resources><build><item objectid="1"/></build></model>',
    ),
  }, {});
}
/** G-code for a small cup: rings of extrusion, a layer each 0.2 mm. */
function gcode(layers: number): string {
  const lines = ["G90", "M82", "G28", "G92 E0"];
  let e = 0;
  for (let layer = 0; layer < layers; layer++) {
    lines.push(`G1 Z${((layer + 1) * 0.2).toFixed(2)} F3000`);
    lines.push("G0 X10 Y0");
    for (let step = 1; step <= 36; step++) {
      const a = (step / 36) * Math.PI * 2;
      e += 0.05;
      lines.push(
        `G1 X${(10 * Math.cos(a)).toFixed(3)} Y${
          (10 * Math.sin(a)).toFixed(3)
        } E${e.toFixed(4)}`,
      );
    }
  }
  return lines.join("\n") + "\n";
}
await Deno.mkdir(`${cwd}/formats`, { recursive: true });
await Deno.writeTextFile(`${cwd}/formats/tetra.obj`, OBJ);
await Deno.writeTextFile(`${cwd}/formats/cloud.ply`, plyCloud(3000));
await Deno.writeFile(`${cwd}/formats/tetra.glb`, glb());
await Deno.writeFile(`${cwd}/formats/tetra.3mf`, threeMf());
await Deno.writeTextFile(`${cwd}/formats/cup.gcode`, gcode(30));
await Deno.writeFile(`${cwd}/formats/part.stl`, sphereStl(24, 12));

const FORMATS_PAGE = `<p>Which variant?</p>
<helm-choices name="pick" up="z" options='[
  {"id":"a","label":"OBJ","model":"formats/tetra.obj"},
  {"id":"b","label":"3MF","model":"formats/tetra.3mf"}]'></helm-choices>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:4px">
  <helm-model src="formats/cloud.ply"></helm-model>
  <helm-model src="formats/tetra.glb"></helm-model>
  <helm-model name="cup" src="formats/cup.gcode"></helm-model>
  <helm-model src="formats/part.stl" up="z"></helm-model>
  <helm-model src="formats/part.stl" up="z" color="#c84"></helm-model>
  <helm-model src="formats/tetra.obj"></helm-model>
  <helm-model src="formats/tetra.glb" color="#8c4"></helm-model>
  <helm-model src="formats/part.stl"></helm-model>
</div>
<script type="module">
const models = [...document.querySelectorAll("helm-model")];
const note = (m) => m.querySelector(".hk-model-note")?.textContent ?? "(none)";
const settled = (m) => ["", "Tap", "Tap to turn and zoom"].includes(note(m)) ||
  /could not|not shared|not a format|cannot/.test(note(m));
const until = async (test, ms = 15000) => {
  for (let t = 0; t < ms && !test(); t += 100) await new Promise((r) => setTimeout(r, 100));
};
await until(() => models.every(settled));
await new Promise((r) => setTimeout(r, 500));
const state = {
  key: "formats",
  count: models.length,
  notes: Object.fromEntries(models.map((m, i) => [i + " " + m.getAttribute("src"), note(m)])),
  canvases: document.querySelectorAll("canvas").length,
};
const cup = document.querySelector("helm-model[name=cup]");
state.layersBefore = cup.querySelector(".hk-model-layers span")?.textContent;
cup.setAttribute("layers", "0-4");
await new Promise((r) => setTimeout(r, 100));
state.layersAfter = cup.querySelector(".hk-model-layers span")?.textContent;
const slider = cup.querySelector(".hk-model-layers input");
slider.value = "9";
slider.dispatchEvent(new Event("input", { bubbles: true }));
slider.dispatchEvent(new Event("change", { bubbles: true }));
state.sliderLayers = cup.getAttribute("layers");
state.cupValue = cup.value;
const bare = models.find((m) => !m.querySelector("canvas"));
state.bareFound = !!bare;
if (bare) {
  const stage = bare.querySelector(".hk-model-stage");
  const box = stage.getBoundingClientRect();
  const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2,
    bubbles: true, pointerId: 1, isPrimary: true, button: 0, pointerType: "touch" };
  stage.dispatchEvent(new PointerEvent("pointerdown", at));
  stage.dispatchEvent(new PointerEvent("pointerup", at));
  await new Promise((r) => setTimeout(r, 300));
  state.bareRevived = !!bare.querySelector("canvas");
  state.canvasesAfter = document.querySelectorAll("canvas").length;
}
document.querySelectorAll("helm-choices .hk-card")[1].click();
state.collected = helmCollect();
parent.postMessage({ check: state }, "*");
</script>`;

// A viewer the agent brings (slice 4): a module importing a sibling, a
// stylesheet, and data, all in a declared directory; and one not declared.
await Deno.mkdir(`${cwd}/viewer`, { recursive: true });
await Deno.mkdir(`${cwd}/private`, { recursive: true });
await Deno.writeTextFile(
  `${cwd}/viewer/scale.mjs`,
  "export const scale = (n, max) => Math.round((n / max) * 100);\n",
);
await Deno.writeTextFile(
  `${cwd}/viewer/chart.mjs`,
  `import { scale } from "./scale.mjs";
export function draw(csv, into) {
  const rows = csv.trim().split("\\n").slice(1).map((l) => l.split(","));
  const max = Math.max(...rows.map((r) => +r[1]));
  for (const [label, n] of rows) {
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.style.width = scale(+n, max) + "%";
    bar.textContent = label;
    into.append(bar);
  }
  return rows.length;
}
`,
);
await Deno.writeTextFile(
  `${cwd}/viewer/chart.css`,
  ".bar { background: rgb(200, 100, 50); margin: 2px 0; }\n",
);
await Deno.writeTextFile(
  `${cwd}/viewer/data.csv`,
  "layer,minutes\nbase,4\nwalls,9\ntop,2\n",
);
await Deno.writeTextFile(`${cwd}/private/other.mjs`, "export const x = 1;\n");

const OWN_PAGE = `<p>Minutes per part</p>
<div id="chart"></div>
<script type="module">
const state = { key: "own" };
const link = document.createElement("link");
link.rel = "stylesheet";
link.href = helm.file("viewer/chart.css");
const styled = new Promise((resolve) => { link.onload = () => resolve("loaded"); link.onerror = () => resolve("error"); });
document.head.append(link);
state.css = await styled;
try {
  const { draw } = await import(helm.file("viewer/chart.mjs"));
  const csv = await (await fetch(helm.file("viewer/data.csv"))).text();
  state.rows = draw(csv, document.getElementById("chart"));
  state.color = getComputedStyle(document.querySelector(".bar")).backgroundColor;
} catch (error) { state.error = String(error); }
try { await import(helm.file("private/other.mjs")); state.undeclared = "imported"; }
catch { state.undeclared = "refused"; }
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
const formatsId = await r.start("compare variants");
const formats = await r.driver.tool(formatsId, "open_panel", {
  title: "Every format",
  html: FORMATS_PAGE,
  files: ["formats"],
});
if (formats.isError) throw new Error(formats.text);
r.finish(formatsId, "Opened a panel.");
const ownId = await r.start("chart the print");
const own = await r.driver.tool(ownId, "open_panel", {
  title: "Minutes per part",
  html: OWN_PAGE,
  files: ["viewer"],
});
if (own.isError) throw new Error(own.text);
r.finish(ownId, "Opened a panel.");
r.finish(id, "Opened a panel.");
r.finish(phoneId, "Opened a panel.");
// A model a message names (slice 5): View 3D opens helm's own viewer.
const messageId = await r.start("print the part");
r.finish(
  messageId,
  `Sliced it. The part is \`${cwd}/out/part.stl\`, and the first draft is ${cwd}/secret.stl.`,
);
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
  (window.__checks ??= {})[
    e.data.check.key ?? (e.data.check.notes ? "phone" : "desk")
  ] = e.data.check;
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

  await call("Emulation.setTouchEmulationEnabled", { enabled: false });
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 1600,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await evaluate(`window.__checks = {}; location.reload()`);
  await sleep(1500);
  await evaluate(`${listen} location.hash = "#/s/${formatsId}"`);
  const formatsSeen: any = await report("formats");
  console.log(JSON.stringify(formatsSeen));
  const notes = Object.entries(formatsSeen?.notes ?? {});
  expect(
    notes.length === 10 &&
      notes.every(([, note]) =>
        ["", "Tap", "Tap to turn and zoom"].includes(note as string)
      ),
    "OBJ, 3MF (as choices), PLY points, GLB, G-code and STL all load",
  );
  expect(
    formatsSeen?.canvases <= 8,
    `ten models keep at most eight contexts (${formatsSeen?.canvases})`,
  );
  expect(
    !formatsSeen?.bareFound ||
      (formatsSeen?.bareRevived && formatsSeen?.canvasesAfter <= 8),
    "a model that gave its context up takes one back when tapped",
  );
  expect(
    /^Layer 30 of 30/.test(formatsSeen?.layersBefore ?? "") &&
      /^Layer 5 of 30/.test(formatsSeen?.layersAfter ?? ""),
    "G-code shows every layer, then the layers the page sets",
  );
  expect(
    formatsSeen?.sliderLayers === "0-9" &&
      JSON.stringify(formatsSeen?.cupValue?.layers) === "[0,9]",
    "the slider moves the top layer, and the value carries the layers",
  );
  expect(formatsSeen?.collected?.pick === "b", "a model option is picked");
  await sleep(1500);
  await capture("formats");

  await evaluate(`window.__checks = {}; location.reload()`);
  await sleep(1500);
  await evaluate(`${listen} location.hash = "#/s/${ownId}"`);
  const ownSeen: any = await report("own");
  console.log(JSON.stringify(ownSeen));
  expect(
    ownSeen?.rows === 3 && ownSeen?.css === "loaded" &&
      ownSeen?.color === "rgb(200, 100, 50)",
    "a page imports its agent's own module (and its sibling), styles and data",
  );
  expect(ownSeen?.undeclared === "refused", "but no module not declared");
  await sleep(800);
  await capture("own");

  await evaluate(`window.__checks = {}; location.reload()`);
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${messageId}"`);
  let buttons = 0;
  for (let tries = 0; tries < 40 && buttons < 2; tries++) {
    await sleep(250);
    buttons = await evaluate(
      `new Set([...document.querySelectorAll("button.model-view")]
        .map((b) => b.dataset.path)).size`,
    );
  }
  expect(
    buttons === 2,
    `each model path in a message gets View 3D (${buttons})`,
  );
  await evaluate(`document.querySelector("button.model-view").click()`);
  let src = "";
  for (let tries = 0; tries < 40 && !src; tries++) {
    await sleep(250);
    src = await evaluate(
      `document.querySelector(".html-panel iframe")?.getAttribute("src") ?? ""`,
    );
  }
  expect(src.startsWith("/model-view/"), `View 3D opens the viewer (${src})`);
  // Into the viewer's frame, which Chrome may run as a target of its own.
  let viewer: any = null;
  for (let tries = 0; tries < 60; tries++) {
    await sleep(500);
    const { targetInfos } = await send("Target.getTargets");
    const target = targetInfos.find((t: any) => t.url.includes("/model-view/"));
    if (!target) continue;
    const { sessionId: frame } = await send("Target.attachToTarget", {
      targetId: target.targetId,
      flatten: true,
    });
    viewer = (await send("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => {
        const m = document.querySelector("helm-model");
        const c = m?.querySelector("canvas");
        return {
          canvas: !!c,
          height: c?.getBoundingClientRect().height ?? 0,
          frame: innerHeight,
          buffer: c ? [c.width, c.height, c.clientWidth, c.clientHeight] : null,
          note: m?.querySelector(".hk-model-note")?.textContent ?? null,
        };
      })()`,
    }, frame)).result.value;
    if (viewer?.canvas && viewer.height > 0) break;
  }
  console.log(JSON.stringify(viewer));
  expect(
    viewer?.canvas && viewer.height >= viewer.frame * 0.6,
    "the viewer draws the model, filling its frame",
  );
  await sleep(1000);
  await capture("message");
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
