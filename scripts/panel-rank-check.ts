// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks `<helm-rank>` as a visual queue (docs/agent-panels.md, "A visual
 * queue") in a real browser, by real touch and mouse input: at a phone's
 * size, a swipe on a row scrolls helm's page and moves nothing; a long
 * press then a drag moves a row; the grip drags at once; held near the
 * screen's edge a drag scrolls helm's page and carries the row down; the
 * images, a model's still and the meta show; a tap on the ×, Undo, the
 * closed "Removed (n)" list and Restore from it; a list the agent pushes
 * keeps the user's order and removals and adds its new item. Then a mouse
 * drag on a desktop. It runs a throwaway host with the fake driver (no
 * agent, no quota) and a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/panel-rank-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-rank-key-" });

// A solid PNG, made by hand: a signature, IHDR, one IDAT, IEND.
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
async function png(size: number, rgb: [number, number, number]) {
  const raw = new Uint8Array(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = y * (size * 3 + 1) + 1 + x * 3;
      const shade = (x + y) % 16 < 8 ? 1 : 0.8;
      raw.set(rgb.map((v) => Math.round(v * shade)), at);
    }
  }
  const zipped = new Uint8Array(
    await new Response(
      new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate")),
    ).arrayBuffer(),
  );
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, size);
  hv.setUint32(4, size);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", zipped),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A binary STL of a squat cylinder, Z up. */
function cylinderStl(sides: number): Uint8Array<ArrayBuffer> {
  const tris: number[][][] = [];
  const at = (i: number, z: number) => {
    const a = (i / sides) * Math.PI * 2;
    return [10 * Math.cos(a), 10 * Math.sin(a), z];
  };
  for (let i = 0; i < sides; i++) {
    const a0 = at(i, 0), a1 = at(i + 1, 0), b0 = at(i, 8), b1 = at(i + 1, 8);
    tris.push([a0, a1, b1], [a0, b1, b0], [[0, 0, 8], b0, b1], [
      [0, 0, 0],
      a1,
      a0,
    ]);
  }
  const data = new Uint8Array(84 + tris.length * 50);
  const view = new DataView(data.buffer);
  view.setUint32(80, tris.length, true);
  tris.forEach((tri, index) => {
    let p = 84 + index * 50 + 12;
    for (const v of tri) {
      for (const n of v) {
        view.setFloat32(p, n, true);
        p += 4;
      }
    }
  });
  return data;
}

const COLOURS: [number, number, number][] = [
  [220, 120, 60],
  [80, 160, 220],
  [120, 200, 120],
  [200, 90, 180],
  [230, 200, 70],
  [90, 90, 200],
];
await Deno.mkdir(`${cwd}/queue`, { recursive: true });
for (const [index, colour] of COLOURS.entries()) {
  await Deno.writeFile(`${cwd}/queue/${index}.png`, await png(96, colour));
}
await Deno.writeFile(`${cwd}/queue/knob.stl`, cylinderStl(48));

const NAMES = [
  "Bracket",
  "Hinge",
  "Knob",
  "Cable clip",
  "Spool holder",
  "Lid",
  "Foot",
  "Hook",
  "Gear",
  "Tag",
  "Spacer",
  "Handle",
];
const items = NAMES.map((label, index) => {
  const id = label.toLowerCase().replace(/\s+/g, "-");
  const each: Record<string, unknown> = {
    id,
    label,
    description: index % 3 === 0 ? "PLA, 0.2 mm" : undefined,
    meta: `${(index % 4) + 1}h ${(index * 7) % 60}m`,
  };
  if (index === 2) each.model = "queue/knob.stl";
  else if (index === 3) {
    each.preview =
      '<div style="width:40px;height:40px;border-radius:50%;background:#c84"></div>';
  } else each.image = `queue/${index % COLOURS.length}.png`;
  return each;
});
const attr = (value: unknown) =>
  JSON.stringify(value).replaceAll("&", "&amp;").replaceAll("'", "&#39;");

const PAGE = `<p>Print queue: drag to reorder.</p>
<helm-rank name="queue" removable up="z" items='${attr(items)}'></helm-rank>
<helm-send label="Use this order"></helm-send>
<script>
const rank = document.querySelector("helm-rank");
helm.on("data", (data) => { if (data && data.items) rank.items = data.items; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const row = (id) => [...rank.querySelectorAll(".hk-rank-row")].find((r) => r.dataset.id === id);
addEventListener("message", async (event) => {
  if (event.source !== parent || !event.data || !event.data.ask) return;
  const { ask, key, id } = event.data;
  const out = { key };
  if (ask === "remove") row(id).querySelector("button[title=Remove]").click();
  if (ask === "undo") rank.querySelector(".hk-rank-undo button").click();
  if (ask === "openRemoved") rank.querySelector(".hk-rank-removed > summary").click();
  if (ask === "restore") {
    [...rank.querySelectorAll(".hk-rank-gone")].find((r) => r.dataset.id === id)
      .querySelector("button").click();
  }
  await sleep(50);
  if (ask === "view") {
    row(id).querySelector(".hk-thumb").click();
    for (let i = 0; i < 40 && !rank.querySelector(".hk-rank-viewer canvas, .hk-rank-viewer .hk-model-stage[style*=url]"); i++) await sleep(100);
    out.viewer = !!rank.querySelector(".hk-rank-viewer helm-model");
    out.viewerDrawn = !!rank.querySelector(".hk-rank-viewer canvas, .hk-rank-viewer .hk-model-stage[style*=url]");
  }
  out.rows = [...rank.querySelectorAll(".hk-rank-row")].map((r) => {
    const box = r.getBoundingClientRect();
    const g = r.querySelector(".hk-grip").getBoundingClientRect();
    const l = r.querySelector(".hk-label").getBoundingClientRect();
    const x = r.querySelector(".hk-rank-remove").getBoundingClientRect();
    return { id: r.dataset.id, top: box.top, bottom: box.bottom,
      grip: [g.left + g.width / 2, g.top + g.height / 2],
      label: [l.left + l.width / 2, l.top + l.height / 2],
      remove: [x.left + x.width / 2, x.top + x.height / 2],
      removeSize: [x.width, x.height] };
  });
  out.value = rank.value;
  out.collected = helmCollect();
  out.images = [...rank.querySelectorAll(".hk-thumb img")].map((i) =>
    ({ data: i.src.startsWith("data:image/png"), ok: i.complete && i.naturalWidth > 0,
      seen: i.getBoundingClientRect().top < innerHeight }));
  out.meta = [...rank.querySelectorAll(".hk-meta")].map((m) => m.textContent);
  out.previews = rank.querySelectorAll(".hk-rank-preview").length;
  out.undo = !!rank.querySelector(".hk-rank-undo");
  const box = rank.querySelector(".hk-rank-removed");
  out.removed = box && { open: box.open,
    summary: box.querySelector("summary").textContent,
    ids: [...box.querySelectorAll(".hk-rank-gone")].map((r) => r.dataset.id),
    seen: [...box.querySelectorAll(".hk-rank-gone")].filter((r) => r.checkVisibility()).length,
    restore: [...box.querySelectorAll(".hk-rank-gone button")].map((b) => b.textContent) };
  out.gripTouch = getComputedStyle(rank.querySelector(".hk-grip")).touchAction;
  parent.postMessage({ check: out }, "*");
});
</script>`;

const r = await rig();
const id = await r.start("keep the print queue");
const opened = await r.driver.tool(id, "open_panel", {
  title: "Print queue",
  html: PAGE,
  files: ["queue"],
});
if (opened.isError) throw new Error(opened.text);
const panel = /id (\S+?)[,.]/.exec(opened.text)![1];
r.finish(id, "Opened the queue.");
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "panel-rank-check"),
});
const base = `http://127.0.0.1:${server.port}`;

const profile = await Deno.makeTempDir({ prefix: "helm-rank-chrome-" });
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
  if (Deno.env.get("DEBUG") && message.method === "Runtime.exceptionThrown") {
    console.log("exception:", JSON.stringify(message.params.exceptionDetails));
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
const listen = `addEventListener("message", (e) => {
  if (e.data?.check?.key) (window.__checks ??= {})[e.data.check.key] = e.data.check;
});`;
let asks = 0;
/** Asks the panel's page, and gives its answer, with rows in helm's page. */
async function ask(what: string, extra: Record<string, unknown> = {}) {
  const k = `k${++asks}`;
  await evaluate(`document.querySelector("iframe[data-panel]").contentWindow
    .postMessage(${JSON.stringify({ ask: what, key: k, ...extra })}, "*")`);
  for (let tries = 0; tries < 80; tries++) {
    await sleep(100);
    const got = await evaluate(`(() => {
      const c = window.__checks?.[${JSON.stringify(k)}];
      if (!c) return null;
      const f = document.querySelector("iframe[data-panel]").getBoundingClientRect();
      for (const row of c.rows) {
        row.top += f.top; row.bottom += f.top;
        row.grip = [row.grip[0] + f.left, row.grip[1] + f.top];
        row.label = [row.label[0] + f.left, row.label[1] + f.top];
        row.remove = [row.remove[0] + f.left, row.remove[1] + f.top];
      }
      return c;
    })()`);
    if (got) return got;
  }
  throw new Error(`no answer to ${what}`);
}
/** How far helm's page has scrolled, over every box holding the frame. */
const scrolled = () =>
  evaluate(`(() => {
  let n = 0;
  for (let e = document.querySelector("iframe[data-panel]").parentElement; e; e = e.parentElement) n += e.scrollTop;
  return n + (document.scrollingElement?.scrollTop ?? 0) * 0;
})()`);
const toTop = () =>
  evaluate(`(() => {
  for (let e = document.querySelector("iframe[data-panel]").parentElement; e; e = e.parentElement) e.scrollTop = 0;
  document.querySelector("iframe[data-panel]").scrollIntoView({ block: "start" });
})()`);
const touch = (type: string, x?: number, y?: number) =>
  call("Input.dispatchTouchEvent", {
    type,
    touchPoints: x === undefined ? [] : [{ x, y, id: 1 }],
  });
/** A finger down at a point, along a path, and up. */
async function finger(
  from: [number, number],
  to: [number, number],
  { hold = 0, steps = 12, gap = 16, stay = 0 } = {},
) {
  await touch("touchStart", ...from);
  if (hold) await sleep(hold);
  for (let i = 1; i <= steps; i++) {
    const x = from[0] + (to[0] - from[0]) * i / steps;
    const y = from[1] + (to[1] - from[1]) * i / steps;
    await touch("touchMove", x, y);
    await sleep(gap);
  }
  if (stay) {
    // Still, with a twitch now and then, as a held finger is.
    for (let t = 0; t < stay; t += 200) {
      await sleep(200);
      await touch("touchMove", to[0], to[1] + ((t / 200) % 2 ? 0.5 : 0));
    }
  }
  await touch("touchEnd");
}

try {
  const W = 382, H = 678;
  await call("Emulation.setDeviceMetricsOverride", {
    width: W,
    height: H,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await call("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 1,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`${listen} location.hash = "#/s/${id}"`);
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    const there = await evaluate(
      `!!document.querySelector("iframe[data-panel]")`,
    );
    if (there) break;
  }
  await sleep(2500);
  await toTop();
  await sleep(300);
  let s = await ask("state");
  const start = s.value.slice();
  expect(start.length === 12, `the queue shows its twelve items`);
  // Images load lazily: those on screen (in the frame, its top rows) now.
  const onScreen = s.images.filter((_: any, n: number) => n < 4);
  expect(
    onScreen.every((i: any) => i.ok),
    "the images and the model's still in view show",
  );
  expect(
    s.images.some((i: any) => i.data && i.ok),
    "the model's still is drawn",
  );
  expect(s.meta.length === 12 && s.meta[0] === "1h 0m", "meta on every row");
  expect(s.previews === 1, "the agent's markup preview shows");
  expect(s.gripTouch === "none", "the grip takes a finger at once");
  await capture("phone");

  // A swipe on a row scrolls helm's page, and moves nothing.
  const row4 = s.rows[4];
  const before = await scrolled();
  await finger(row4.label, [row4.label[0], row4.label[1] - 250], {
    steps: 10,
    gap: 12,
  });
  await sleep(600);
  const after = await scrolled();
  s = await ask("state");
  expect(
    after > before + 50,
    `a swipe scrolls helm's page (${before} → ${after})`,
  );
  expect(
    JSON.stringify(s.value) === JSON.stringify(start),
    "and moves no row",
  );

  // A long press, then a drag, moves a row.
  await toTop();
  await sleep(300);
  s = await ask("state");
  const first = s.rows[0];
  const third = s.rows[2];
  await finger(first.label, [first.label[0], third.bottom - 4], {
    hold: 600,
    steps: 10,
  });
  await sleep(400);
  s = await ask("state");
  expect(
    s.value[2] === start[0] && s.value[0] === start[1],
    `a long press then a drag moves the first row third (${
      s.value.slice(0, 4)
    })`,
  );
  expect(
    s.collected?.queue?.[2] === start[0],
    "the value a send carries is the new order",
  );
  const afterLong = s.value.slice();

  // The grip drags at once, upward.
  // (Rows low on a phone's screen are under helm's box.)
  const last = s.rows[3];
  await finger(last.grip, [last.grip[0], s.rows[1].top + 4], { steps: 8 });
  await sleep(400);
  s = await ask("state");
  expect(
    s.value[1] === afterLong[3],
    `the grip drags at once (${afterLong[3]} now ${
      s.value.indexOf(afterLong[3])
    })`,
  );
  await capture("phone-dragged");

  // Held near the bottom of the screen, a drag scrolls helm's page.
  await toTop();
  await sleep(300);
  s = await ask("state");
  const carried = s.value[0];
  const scrollBefore = await scrolled();
  await finger(s.rows[0].grip, [s.rows[0].grip[0], H - 8], {
    steps: 12,
    stay: 2400,
  });
  await sleep(500);
  const scrollAfter = await scrolled();
  s = await ask("state");
  expect(
    scrollAfter > scrollBefore + 150,
    `held at the edge, helm's page scrolls (${scrollBefore} → ${scrollAfter})`,
  );
  expect(
    s.value.indexOf(carried) >= 6,
    `and the row is carried down (to ${s.value.indexOf(carried) + 1})`,
  );

  await evaluate(`document.querySelector("iframe[data-panel]")
    .scrollIntoView({ block: "end" })`);
  await sleep(1200);
  s = await ask("state");
  expect(
    s.images.filter((i: any) => i.ok).length === 11,
    `scrolled to, every image shows (${
      s.images.filter((i: any) => i.ok).length
    } of 11)`,
  );

  // Remove, by a finger on the ×; Undo; the Removed list and Restore.
  await toTop();
  await sleep(300);
  s = await ask("state");
  expect(
    s.rows.every((row: any) =>
      row.removeSize[0] >= 32 && row.removeSize[1] >= 32
    ),
    `the × is a finger's size on a phone (${s.rows[0].removeSize})`,
  );
  expect(!s.removed, "no Removed list while nothing is removed");
  const gone = s.value[1] === "knob" ? s.value[2] : s.value[1];
  const goneAt = s.value.indexOf(gone);
  const goneRow = s.rows.find((row: any) => row.id === gone);
  await touch("touchStart", ...goneRow.remove);
  await sleep(60);
  await touch("touchEnd");
  await sleep(400);
  s = await ask("state");
  expect(
    !s.value.includes(gone) && s.value.length === 11 && s.undo,
    "a tap on the × drops the item from the value, with Undo",
  );
  expect(
    s.removed && !s.removed.open && s.removed.summary === "Removed (1)" &&
      s.removed.seen === 0,
    `it waits in a closed "Removed (1)" (${JSON.stringify(s.removed)})`,
  );
  s = await ask("undo");
  expect(
    s.value.indexOf(gone) === goneAt && s.value.length === 12 && !s.removed,
    "Undo puts it back where it was, and the Removed list goes",
  );
  // Two removed; Restore the first from the opened list.
  // One after it, so where it was is still its index.
  const also = s.value.slice(goneAt + 2).find((each: string) =>
    each !== "knob"
  )!;
  s = await ask("remove", { id: gone });
  s = await ask("remove", { id: also });
  s = await ask("openRemoved");
  expect(
    s.removed?.open && s.removed.summary === "Removed (2)" &&
      s.removed.seen === 2 && s.removed.ids[0] === also &&
      s.removed.restore.every((t: string) => t === "Restore"),
    `opened, "Removed (2)" lists both, newest first, each with Restore`,
  );
  await capture("phone-removed");
  s = await ask("restore", { id: gone });
  expect(
    s.value.indexOf(gone) === goneAt && s.value.length === 11 &&
      s.removed?.open && s.removed.ids.join() === also,
    `Restore puts it back where it was (${
      s.value.indexOf(gone)
    } vs ${goneAt}), and the list stays open`,
  );
  s = await ask("restore", { id: also });
  expect(
    s.value.length === 12 && !s.removed,
    "the last Restore closes the list",
  );
  s = await ask("remove", { id: gone });
  const userOrder = s.value.slice();

  // The agent pushes a list with a new item: the user's order is kept.
  const fresh = [
    { id: "new-part", label: "New part", image: "queue/0.png", meta: "9m" },
    ...items,
  ];
  const pushed = await r.driver.tool(id, "update_panel", {
    panel,
    data: JSON.stringify({ items: fresh }),
  });
  if (pushed.isError) throw new Error(pushed.text);
  await sleep(1500);
  s = await ask("state");
  expect(
    s.value[0] === "new-part" &&
      JSON.stringify(s.value.slice(1)) === JSON.stringify(userOrder),
    "a pushed list adds its new item and keeps the user's order and removal",
  );
  expect(
    s.removed?.ids.join() === gone,
    "the removed item stays in the Removed list after a push",
  );

  // One live 3D view, on a tap of the model's still.
  await toTop();
  s = await ask("view", { id: "knob" });
  expect(s.viewer && s.viewerDrawn, "a tap on the still opens a live 3D view");
  await sleep(800);
  await capture("phone-viewer");

  // A desktop, by mouse.
  await call("Emulation.setTouchEmulationEnabled", { enabled: false });
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 1200,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(800);
  s = await ask("view", { id: "knob" }); // closes it
  await toTop();
  await sleep(300);
  s = await ask("state");
  const desk = s.value.slice();
  const mouse = (type: string, x: number, y: number, buttons: number) =>
    call("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: "left",
      buttons,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  const [mx, my] = s.rows[0].label;
  await mouse("mousePressed", mx, my, 1);
  for (let i = 1; i <= 10; i++) {
    await mouse("mouseMoved", mx, my + (s.rows[1].bottom - my - 4) * i / 10, 1);
    await sleep(16);
  }
  await mouse("mouseReleased", mx, s.rows[1].bottom - 4, 0);
  await sleep(400);
  s = await ask("state");
  expect(
    s.value[1] === desk[0] && s.value[0] === desk[1],
    `a mouse drags a row on a desktop (${s.value.slice(0, 3)})`,
  );
  expect(
    s.rows[0].removeSize[0] >= 28 && s.rows[0].removeSize[0] <= 34,
    `the × on a desktop (${s.rows[0].removeSize})`,
  );
  if (!s.removed?.open) s = await ask("openRemoved");
  s = await ask("restore", { id: gone });
  expect(
    s.value.includes(gone) && !s.removed,
    "Restore after a push brings it back",
  );
  s = await ask("remove", { id: gone });
  s = await ask("openRemoved");
  await evaluate(`document.querySelector("iframe[data-panel]")
    .scrollIntoView({ block: "end" })`);
  await sleep(400);
  await capture("desktop");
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
