// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks `[` and `]`: back and forward through the sessions this tab
 * viewed, with a note naming where it went, and a trail that outlasts a
 * reload. It runs a throwaway host with the fake driver (no agent, no
 * quota) and loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/history-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { rig, settle } from "../test/bus-rig.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-history-" });

const r = await rig();
const ids: string[] = [];
for (const name of ["Alpha", "Beta", "Gamma"]) {
  const id = await r.start(name);
  r.finish(id, "Done.");
  ids.push(id);
}
await settle();
const [a, b, c] = ids;

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "history-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-history-chrome-" });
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
const press = async (key: string) => {
  await evaluate(`document.activeElement?.blur()`);
  await call("Input.dispatchKeyEvent", { type: "keyDown", key, text: key });
  await call("Input.dispatchKeyEvent", { type: "keyUp", key });
  await sleep(500);
};
const shown = () => evaluate(`location.hash`);
const notice = () =>
  evaluate(
    `[...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join(" | ")`,
  );

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  for (const id of [a, b, c]) {
    await evaluate(`location.hash = "#/s/${id}"`);
    await sleep(600);
  }
  await press("[");
  expect(await shown() === `#/s/${b}`, "[ went back to Beta");
  const note = await notice();
  expect(note.includes("Back to Beta"), `a note says so (${note})`);
  await capture("back");
  await press("[");
  expect(await shown() === `#/s/${a}`, "[ again went back to Alpha");
  await press("[");
  expect(await shown() === `#/s/${a}`, "[ at the start stays");
  await press("]");
  expect(await shown() === `#/s/${b}`, "] went forward to Beta");

  await call("Page.reload", {});
  await sleep(1500);
  expect(await shown() === `#/s/${b}`, "the reload kept Beta open");
  await press("]");
  expect(await shown() === `#/s/${c}`, "] after a reload went on to Gamma");
  await press("[");
  await press("[");
  expect(await shown() === `#/s/${a}`, "[ [ after a reload reached Alpha");

  // Opening another after going back drops what lay ahead.
  await evaluate(`location.hash = "#/s/${c}"`);
  await sleep(600);
  await press("]");
  expect(await shown() === `#/s/${c}`, "nothing forward after a new open");
  await press("[");
  expect(await shown() === `#/s/${a}`, "[ returns to where it branched");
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
