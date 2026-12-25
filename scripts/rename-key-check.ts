// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that typing begun outside the composer cannot rename a session:
 * `t` opens the title's rename field, the rest of a sentence lands in it,
 * and a click into the composer leaves the title as it was. Enter after
 * `t` still renames, and a rename opened by a click still saves when the
 * user clicks away. It runs a throwaway host with the fake driver (no
 * agent, no quota) and loads the page in a headless Chrome on a profile of
 * its own.
 *
 *   deno run -A scripts/rename-key-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-rename-" });

const r = await rig();
const id = await r.start("Fix the build");
r.finish(id, "Done.");
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "rename-key-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-rename-chrome-" });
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
const type = async (text: string) => {
  for (const key of text) {
    await call("Input.dispatchKeyEvent", { type: "keyDown", key, text: key });
    await call("Input.dispatchKeyEvent", { type: "keyUp", key });
    await sleep(40);
  }
};
const press = async (key: string) => {
  await call("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code: key,
    windowsVirtualKeyCode: key === "Enter" ? 13 : 0,
  });
  await call("Input.dispatchKeyEvent", { type: "keyUp", key, code: key });
  await sleep(300);
};
/** A real click at the middle of the first element `selector` finds. */
const clickOn = async (selector: string) => {
  const at = await evaluate(`(() => {
    const box = document.querySelector(${JSON.stringify(selector)})
      ?.getBoundingClientRect();
    return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
  })()`);
  if (!at) throw new Error(`nothing at ${selector}`);
  for (const kind of ["mousePressed", "mouseReleased"]) {
    await call("Input.dispatchMouseEvent", {
      type: kind,
      x: at.x,
      y: at.y,
      button: "left",
      clickCount: 1,
    });
  }
  await sleep(400);
};
const composer = ".pane.session textarea";
const title = () => r.store.session(id)!.title;
const unfocus = async () => {
  await evaluate(`document.activeElement?.blur()`);
  await sleep(200);
};

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1000);

  // `t`, then the rest of a sentence, then a click into the composer.
  await unfocus();
  await type("the pas");
  const field = await evaluate(
    `document.querySelector("input.rename")?.value ?? null`,
  );
  expect(field === "he pas", `t opened the field, the rest went in (${field})`);
  await capture("typed");
  await clickOn(composer);
  await settle();
  expect(title() === "Fix the build", `clicking away kept it (${title()})`);
  expect(
    await evaluate(`!document.querySelector("input.rename")`),
    "the field is gone",
  );
  await capture("kept");

  // Escape after `t` keeps it too.
  await unfocus();
  await type("tNope");
  await press("Escape");
  await settle();
  expect(title() === "Fix the build", `Escape kept it (${title()})`);

  // `t`, a name, and Enter renames.
  await unfocus();
  await type("tBuild fixed");
  await press("Enter");
  await settle();
  expect(title() === "Build fixed", `t then Enter renamed it (${title()})`);

  // A click on the title, a name, a click away: saved, as before.
  await sleep(300);
  await clickOn(".pane-head h1.renamable");
  await call("Input.insertText", { text: "Clicked name" });
  await clickOn(composer);
  await settle();
  expect(
    title() === "Clicked name",
    `a click-opened rename saves on blur (${title()})`,
  );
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
