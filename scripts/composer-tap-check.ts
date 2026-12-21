// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that with the iOS keyboard up, the first tap on the message box's
 * Send sends. While the keyboard is up and the box has the focus, the
 * session pane lays the box on a row of its own with its buttons under it
 * (styles.css, "Typing above the iOS keyboard"); a press that blurs the box
 * drops that layout, Send moves out from under the finger, and the tap is
 * lost (src/client/keep-typing.ts). Once sent, the box lets go of the focus
 * so the keyboard goes away (src/client/dismiss-keyboard.ts); on a desktop
 * it keeps the focus for the next message. It runs a throwaway host in a temporary
 * data directory with a fake provider (no agent, no quota), loads a session
 * in a headless Chrome emulating a touch phone, shrinks the visual viewport
 * as the keyboard would (and grows it back when the box loses the focus, as
 * the keyboard going away would), and taps Send with real touch events.
 *
 *   deno run -A scripts/composer-tap-check.ts [screenshot.png]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { claudeEvents, FakeDriver } from "../test/fake-driver.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-tap-" });
const workDir = await Deno.makeTempDir({ prefix: "helm-tap-cwd-" });

const driver = new FakeDriver("claude");
const store = new Store(join(dataDir, "helm.db"));
const host = new AgentHost({
  store,
  drivers: [driver],
  config: {
    profiles: ["~/.claude"],
    defaultProfile: "~/.claude",
    defaultMode: "auto",
    defaultSandbox: true,
    idleReleaseMinutes: 0,
    dataDir,
    resumeInterrupted: false,
    suggestTemplates: false,
    reapWorktrees: false,
  },
  resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
});
await host.start();
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "composer-tap-check"),
});
const base = `http://127.0.0.1:${server.port}`;

const receipt = await host.execute({
  id: "c1",
  kind: "start",
  trustDirectory: true,
  cwd: workDir,
  prompt: "Say hello.",
  issuedBy: "local",
});
const id = receipt.sessionId!;
driver.emit(id, claudeEvents.init());
driver.emit(id, claudeEvents.assistant("Hello."));
driver.emit(id, claudeEvents.result());
const prompts = () => driver.calls.filter((c) => c.method === "prompt").length;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-tap-chrome-" });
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

await call("Emulation.setUserAgentOverride", {
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
});
await call("Emulation.setEmulatedMedia", {
  features: [
    { name: "pointer", value: "coarse" },
    { name: "hover", value: "none" },
    { name: "any-pointer", value: "coarse" },
    { name: "any-hover", value: "none" },
  ],
});
await call("Emulation.setTouchEmulationEnabled", {
  enabled: true,
  maxTouchPoints: 5,
});

const failures: string[] = [];
const check = (ok: boolean, line: string) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${line}`);
  if (!ok) failures.push(line);
};

// The foldable's open screen.
const width = 669, height = 642, keyboard = 320;
await call("Emulation.setDeviceMetricsOverride", {
  width,
  height,
  deviceScaleFactor: 2,
  mobile: true,
});
await call("Page.navigate", { url: `${base}/#key=${key}` });
await sleep(1500);
await evaluate(`location.hash = "#/s/${id}"`);
await sleep(1000);

// The keyboard: Chrome has none, so the visual viewport is made to report
// the height above it while the box has the focus, and its full height
// again once the focus leaves, as iOS does when the keyboard goes away.
await evaluate(`(() => {
  const vv = visualViewport;
  const full = () => document.documentElement.clientHeight;
  let up = false;
  Object.defineProperty(vv, "height", {
    get: () => up ? full() - ${keyboard} : full(),
  });
  const box = document.querySelector(".pane.session > .composer textarea");
  box.addEventListener("focus", () => {
    up = true;
    vv.dispatchEvent(new Event("resize"));
  });
  box.addEventListener("blur", () => {
    up = false;
    vv.dispatchEvent(new Event("resize"));
  });
  return true;
})()`);

const sendBox = `(() => {
  const b = [...document.querySelectorAll(".pane.session > .composer button")]
    .find((b) => b.textContent.trim().startsWith("Send"));
  const r = b.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`;
const tap = async (x: number, y: number) => {
  const points = [{ x, y, radiusX: 4, radiusY: 4, force: 1, id: 1 }];
  await call("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: points,
  });
  await sleep(60);
  await call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};

for (const round of [1, 2]) {
  // Focus the box by a tap on it, as a finger would, then type.
  const at = await evaluate(`(() => {
    const r = document.querySelector(".pane.session > .composer textarea")
      .getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await tap(at.x, at.y);
  await sleep(500);
  await call("Input.insertText", { text: `Message ${round}` });
  await sleep(200);
  const typing = await evaluate(`({
    soft: document.documentElement.dataset.softKeyboard !== undefined,
    focused: document.activeElement?.tagName,
  })`);
  check(
    typing.soft && typing.focused === "TEXTAREA",
    `round ${round}: typing with the keyboard up (${JSON.stringify(typing)})`,
  );
  const before = prompts();
  const send = await evaluate(sendBox);
  // Where Send is when the finger lifts, before the send lets go of the box.
  await evaluate(`(() => {
    window.__sendAt = null;
    const b = [...document.querySelectorAll(".pane.session > .composer button")]
      .find((b) => b.textContent.trim().startsWith("Send"));
    b.addEventListener("touchend", () => {
      const r = b.getBoundingClientRect();
      window.__sendAt = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, { once: true });
  })()`);
  await tap(send.x, send.y);
  await sleep(800);
  const after = await evaluate(`({
    text: document.querySelector(".pane.session > .composer textarea").value,
    focused: document.activeElement?.tagName,
    soft: document.documentElement.dataset.softKeyboard !== undefined,
    send: window.__sendAt,
  })`);
  check(
    prompts() === before + 1 && after.text === "",
    `round ${round}: the first tap on Send sent (prompts ${before} -> ${prompts()}, box ${
      JSON.stringify(after.text)
    })`,
  );
  check(
    Math.abs(after.send.x - send.x) < 1 && Math.abs(after.send.y - send.y) < 1,
    `round ${round}: Send stayed put (${Math.round(send.x)},${
      Math.round(send.y)
    } -> ${Math.round(after.send.x)},${Math.round(after.send.y)})`,
  );
  check(
    after.focused !== "TEXTAREA" && !after.soft,
    `round ${round}: once sent the box lets go, so the keyboard goes away (${
      JSON.stringify({ focused: after.focused, soft: after.soft })
    })`,
  );
  if (shot && round === 1) {
    const { data } = await call("Page.captureScreenshot", {});
    await Deno.writeFile(
      shot,
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
  }
}

// Off the keyboard (a desktop), a press on Send still takes the focus, as
// it always has.
await evaluate(`document.activeElement?.blur()`);
await sleep(300);
const desktop = await evaluate(`(() => {
  const box = document.querySelector(".pane.session > .composer textarea");
  box.focus();
  delete document.documentElement.dataset.softKeyboard;
  const send = [...document.querySelectorAll(".pane.session > .composer button")]
    .find((b) => b.textContent.trim().startsWith("Send"));
  const down = new PointerEvent("pointerdown", { bubbles: true, cancelable: true });
  send.dispatchEvent(down);
  return down.defaultPrevented;
})()`);
check(!desktop, "off the soft keyboard a press is left alone");

// A desktop (a fine pointer, no touch): a send keeps the focus in the box,
// for the next message.
{
  const { targetId: deskTarget } = await send("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId: desk } = await send("Target.attachToTarget", {
    targetId: deskTarget,
    flatten: true,
  });
  const deskCall = (method: string, params = {}) => send(method, params, desk);
  const deskEval = async (expression: string): Promise<any> =>
    (await deskCall("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })).result.value;
  await deskCall("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await deskCall("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await deskEval(`location.hash = "#/s/${id}"`);
  await sleep(1000);
  const coarse = await deskEval(`matchMedia("(pointer: coarse)").matches`);
  await deskEval(
    `document.querySelector(".pane.session > .composer textarea").focus()`,
  );
  await deskCall("Input.insertText", { text: "From a desk" });
  const at = await deskEval(sendBox);
  const before = prompts();
  for (const type of ["mousePressed", "mouseReleased"]) {
    await deskCall("Input.dispatchMouseEvent", {
      type,
      x: at.x,
      y: at.y,
      button: "left",
      clickCount: 1,
    });
  }
  await sleep(800);
  const sentDesk = prompts() === before + 1;
  // A click on a button moves the focus to it; Return is how a desk sends.
  await deskEval(
    `document.querySelector(".pane.session > .composer textarea").focus()`,
  );
  await deskCall("Input.insertText", { text: "By Return" });
  await deskCall("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
  });
  await deskCall("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
  });
  await sleep(800);
  const deskAfter = await deskEval(`({
    focused: document.activeElement?.tagName,
    text: document.querySelector(".pane.session > .composer textarea").value,
  })`);
  check(
    !coarse && sentDesk && prompts() === before + 2 && deskAfter.text === "",
    `desktop: Send and Return both sent (prompts ${before} -> ${prompts()})`,
  );
  check(
    deskAfter.focused === "TEXTAREA",
    `desktop: the box keeps the focus after a send (${deskAfter.focused})`,
  );
}

ws.close();
browser.kill();
await browser.status;
await server.stop();
await host.stop();
store.close();
for (const dir of [dataDir, workDir, profile]) {
  await Deno.remove(dir, { recursive: true }).catch(() => {});
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
