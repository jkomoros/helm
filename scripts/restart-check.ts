// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Walks Restart helm in a throwaway helm: the More menu's item, the banner it
 * offers (with a session mid-turn, so Restart when idle and Restart now),
 * Restart when idle holding new work, Not now, and a changed config's banner.
 * The deployer is real, with a relaunch that only counts: nothing exits. It
 * runs a host with the fake driver in a temporary data directory and loads
 * the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/restart-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { Deployer } from "../src/deploy.ts";
import { claudeEvents, FakeDriver } from "../test/fake-driver.ts";
import { tempRepo } from "../test/git-repo.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-restart-check-" });
const app = tempRepo("app");

const store = new Store(join(dataDir, "helm.db"));
const driver = new FakeDriver("claude");
const host = new AgentHost({
  store,
  drivers: [driver],
  config: {
    profiles: ["~/.claude-a"],
    defaultProfile: "~/.claude-a",
    defaultMode: "auto",
    defaultSandbox: false,
    idleReleaseMinutes: 0,
    dataDir,
    resumeInterrupted: false,
    suggestTemplates: false,
    reapWorktrees: false,
    nameSessions: false,
    worktreesRoot: app.worktreesRoot,
  },
});
await host.start();
let relaunches = 0;
const deployer = new Deployer({
  host,
  running: "aaaaaaaaaaaa",
  supervised: true,
  head: () => "aaaaaaaaaaaa",
  preflight: () => Promise.resolve(null),
  restart: () => {},
  relaunch: () => relaunches++,
  drain: (on) => host.setDraining(on),
});
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  updates: deployer,
  assets: new PageAssets(await buildPage(codeDir), "restart-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-restart-check-chrome-",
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
const call_ = (method: string, params = {}) => send(method, params, page);
const evaluate = async (expression: string): Promise<any> =>
  (await call_("Runtime.evaluate", {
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
const bannerText = () =>
  evaluate(
    `[...document.querySelectorAll("div.update")].map((e) => e.innerText).join(" ")`,
  );
const clickText = (selector: string, text: string) =>
  evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find((e) => e.innerText.trim().startsWith(${JSON.stringify(text)}));
    el?.click();
    return Boolean(el);
  })()`);
async function screenshot(name: string): Promise<void> {
  if (!shot) return;
  const { data } = await call_("Page.captureScreenshot", {});
  const file = `${shot}-${name}.png`;
  await Deno.writeFile(
    file,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  console.log(`screenshot: ${file}`);
}

try {
  // A session mid-turn: the fake driver's turn runs until it is ended.
  const busy = (await host.execute({
    id: "c1",
    issuedBy: "local",
    kind: "start",
    cwd: app.dir,
    prompt: "hello",
    title: "Busy work",
    trustDirectory: true,
  } as never)).sessionId!;
  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1400,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  expect(await clickText(".header-more", ""), "the More menu opens");
  await sleep(300);
  await screenshot("menu");
  expect(
    await clickText(".menu-item", "Restart helm"),
    "the menu has Restart helm…",
  );
  await sleep(500);
  const offered = await bannerText();
  expect(offered.includes("Restart helm?"), `the banner asks (${offered})`);
  expect(offered.includes("1 session mid-turn"), "it counts the session");
  expect(offered.includes("Restart when idle"), "it offers when idle");
  expect(offered.includes("Restart now"), "it offers now");
  await screenshot("offered");
  // The info bubble explains what a restart costs.
  await evaluate(
    `document.querySelector(".update .info-button")?.click()`,
  );
  await sleep(300);
  await screenshot("offered-info");
  await evaluate(`document.body.click()`);
  expect(await clickText(".update button", "Restart when idle"), "when idle");
  await sleep(500);
  const holding = await bannerText();
  expect(holding.includes("Holding new work"), `it holds (${holding})`);
  expect(relaunches === 0, "nothing restarts while a session works");
  await screenshot("holding");
  expect(await clickText(".update button", "Not yet"), "Not yet");
  await sleep(300);
  expect((await bannerText()) === "", "Not yet drops the restart");
  // A changed config, with the session done.
  driver.emit(busy, claudeEvents.result());
  await sleep(200);
  deployer.configChanged(true, null);
  await sleep(500);
  const config = await bannerText();
  expect(
    config.includes("Config changed: restart to apply"),
    `the config banner (${config})`,
  );
  await screenshot("config");
  deployer.configChanged(true, "Unexpected end of JSON input");
  await sleep(500);
  const broken = await bannerText();
  expect(
    broken.includes("would not load") && !broken.includes("Restart"),
    `a config that would not load offers no restart (${broken})`,
  );
  await screenshot("config-broken");
  deployer.configChanged(true, null);
  await sleep(300);
  expect(await clickText(".update button", "Restart"), "Restart");
  await sleep(500);
  expect(relaunches === 1, "Restart relaunches once");
  await screenshot("restarting");
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await deployer.stop();
  await server.stop();
  await host.stop();
  store.close();
  app.remove();
  for (const dir of [dataDir, profile]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
