// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that the page comes back from a locked phone showing what it showed:
 * a Home Screen web app on iOS could stay black after unlock. It runs a
 * throwaway host in a temporary data directory with fake providers (no agent,
 * no quota) and loads it in a headless Chrome emulating the phone, with a
 * stand-in visual viewport the check drives. Then it locks and unlocks the
 * page (document visibility, and Page.setWebLifecycleState frozen/active):
 *
 * - a viewport that says something bogus while locking is not left sizing
 *   the page after unlock;
 * - a page-only update that lands while locked does not reload the hidden
 *   page, and reloads it only once it has shown and settled, onto a page
 *   that renders;
 * - a frozen and resumed page renders.
 *
 *   deno run -A scripts/resume-check.ts [screenshotDir]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 * Not a real iPhone: WebKit's own compositing on resume is not exercised.
 */

import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { claudeEvents, FakeDriver } from "../test/fake-driver.ts";

const shots = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-resume-" });
const workDir = await Deno.makeTempDir({ prefix: "helm-resume-cwd-" });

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
const files = await buildPage(codeDir);
const assets = new PageAssets(files, "resume-check");
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets,
});
const base = `http://127.0.0.1:${server.port}`;

const receipt = await host.execute({
  id: "c1",
  kind: "start",
  trustDirectory: true,
  cwd: workDir,
  prompt: "Say hello",
  issuedBy: "local",
});
const id = receipt.sessionId!;
driver.emit(id, claudeEvents.init());
driver.emit(id, claudeEvents.assistant("Hello from before the lock."));
driver.emit(id, claudeEvents.result());

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-resume-chrome-" });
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
await call("Emulation.setTouchEmulationEnabled", {
  enabled: true,
  maxTouchPoints: 5,
});
await call("Emulation.setDeviceMetricsOverride", {
  width: 669,
  height: 869,
  deviceScaleFactor: 2,
  mobile: true,
});
// A visual viewport and a visibility the check drives, in place of the
// browser's: headless Chrome neither locks nor has an iOS keyboard.
await call("Page.addScriptToEvaluateOnNewDocument", {
  source: `(() => {
    const vv = new EventTarget();
    vv.height = 869; vv.width = 669; vv.scale = 1; vv.offsetTop = 0;
    Object.defineProperty(window, "visualViewport", { get: () => vv });
    let state = "visible";
    Object.defineProperty(document, "visibilityState", { get: () => state });
    Object.defineProperty(document, "hidden", { get: () => state === "hidden" });
    window.__lock = () => {
      state = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    };
    window.__unlock = () => {
      state = "visible";
      dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      document.dispatchEvent(new Event("visibilitychange"));
    };
    window.__viewport = (height) => {
      vv.height = height;
      vv.dispatchEvent(new Event("resize"));
    };
    window.__quietViewport = (height) => { vv.height = height; };
  })()`,
});

/** Whether the page shows helm: the app fills the screen, and has rendered. */
const shows = `(() => {
  const app = document.querySelector("helm-app");
  const r = app?.getBoundingClientRect();
  return {
    app: r ? [r.left, r.top, r.width, r.height].map(Math.round) : null,
    appHeight: document.documentElement.style.getPropertyValue("--app-height"),
    hello: document.querySelector("helm-app")?.innerText.includes("Say hello") === true,
    marker: window.__marker === true,
  };
})()`;

const failures: string[] = [];
function expect(name: string, ok: boolean, detail: unknown) {
  const line = `${name}: ${ok ? "ok" : `FAILED ${JSON.stringify(detail)}`}`;
  console.log(line);
  if (!ok) failures.push(line);
}
const fills = (m: any) =>
  m.app && m.app.join() === [0, 0, 669, 869].join() && m.hello;
async function shot(name: string) {
  if (!shots) return;
  const { data } = await call("Page.captureScreenshot", {});
  await Deno.writeFile(
    join(shots, `${name}.png`),
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
}

await call("Page.enable");
await call("Page.navigate", { url: `${base}/#key=${key}` });
await sleep(1500);
await evaluate(`location.hash = "#/s/${id}"`);
await sleep(800);
let m = await evaluate(shows);
expect("loaded", fills(m), m);
await shot("1-loaded");

// 1. The viewport says something bogus as the phone locks (shorter than the
// screen by more than a keyboard), and is right again by unlock with no
// resize to say so.
await evaluate(`__viewport(120)`);
await evaluate(`__lock()`);
await evaluate(`__viewport(60)`);
await evaluate(`__quietViewport(869)`);
await evaluate(`__unlock()`);
await sleep(50);
m = await evaluate(shows);
expect(
  "a bogus viewport at lock does not size the page after unlock",
  fills(m) && !m.appHeight,
  m,
);
await shot("2-after-viewport");

// 2. A page-only update lands while locked.
await evaluate(`window.__marker = true; __lock()`);
assets.replace(
  { ...files, styles: files.styles + "\n/* resume-check */\n" },
  "0000000",
);
await sleep(1500);
m = await evaluate(shows);
expect("a page-only update does not reload the hidden page", m.marker, m);
await evaluate(`__unlock()`);
await sleep(100);
m = await evaluate(shows);
expect("nor in the moment it shows again", m.marker && fills(m), m);
await sleep(2500);
m = await evaluate(shows);
expect(
  "it reloads once shown and settled, onto a page that renders",
  !m.marker && fills(m),
  m,
);
await shot("3-after-update");

// 3. Frozen and resumed, as a phone does with a page in the background.
await call("Page.setWebLifecycleState", { state: "frozen" });
await sleep(500);
await call("Page.setWebLifecycleState", { state: "active" });
await evaluate(`__unlock()`);
await sleep(300);
m = await evaluate(shows);
expect("a frozen and resumed page renders", fills(m), m);
await shot("4-after-freeze");

ws.close();
browser.kill();
await browser.status;
await server.stop();
await host.stop();
store.close();
await Deno.remove(dataDir, { recursive: true }).catch(() => {});
await Deno.remove(workDir, { recursive: true }).catch(() => {});
await Deno.remove(profile, { recursive: true }).catch(() => {});
if (failures.length) {
  console.error(`\n${failures.length} failed`);
  Deno.exit(1);
}
console.log("\nall ok");
