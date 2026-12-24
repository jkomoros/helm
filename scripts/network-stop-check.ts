// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Shows a session the network cut off (docs/network-stop.md): its row and
 * its overview say so while the machine has no network, and it resumes once
 * it has. It runs a throwaway host in a temporary data directory with a fake
 * provider (no agent, no quota), and loads the page in a headless Chrome on
 * a profile of its own.
 *
 *   deno run -A scripts/network-stop-check.ts [screenshot-prefix]
 *
 * Writes <prefix>-row.png and <prefix>-overview.png. Chrome is $CHROME, else
 * the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { claudeEvents, FakeDriver } from "../test/fake-driver.ts";

const prefix = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-net-" });
const root = join(dataDir, "app");
await Deno.mkdir(root);
let online = false;
const clock = { now: Date.now() };

const driver = new FakeDriver("claude");
const store = new Store(join(dataDir, "helm.db"));
const host = new AgentHost({
  store,
  drivers: [driver],
  online: () => online,
  now: () => clock.now,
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
    nameSessions: false,
  },
  resolveRepo: () => ({ repoRoot: root, externalGitDir: null }),
});
await host.start();
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "network-stop-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-net-chrome-" });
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
async function shoot(name: string, height = 200): Promise<void> {
  if (!prefix) return;
  const { data } = await call("Page.captureScreenshot", {
    clip: { x: 0, y: 0, width: 1100, height, scale: 1 },
  });
  const file = `${prefix}-${name}.png`;
  await Deno.writeFile(
    file,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  console.log(`screenshot: ${file}`);
}

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 760,
    deviceScaleFactor: 2,
    mobile: false,
  });
  const id = ((await host.execute({
    id: "start-1",
    kind: "start",
    cwd: root,
    prompt: "work",
    title: "Lantern audit",
    trustDirectory: true,
    issuedBy: "local",
  } as never)).result as { sessionId: string }).sessionId;
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${id}"`);
  for (const event of claudeEvents.networkError()) driver.emit(id, event);
  await sleep(300);
  clock.now += 2 * 60_000;
  await host.waitWatch.tick();
  await sleep(800);
  const mark = await evaluate(
    `document.querySelector(".parked-mark.limit")?.getAttribute("title")`,
  );
  expect(
    String(mark).includes("Cut off by the network") &&
      String(mark).includes("when it's back"),
    `the row says it is cut off (${mark})`,
  );
  const section = await evaluate(
    `document.querySelector(".ov-wait")?.textContent.replace(/\\s+/g, " ")`,
  );
  expect(
    String(section).includes("Cut off by the network") &&
      String(section).includes("no network now") &&
      String(section).includes("Resume now"),
    `the overview says so (${section})`,
  );
  await shoot("overview", 560);
  const resumes = () =>
    driver.calls.filter((c: any) =>
      c.method === "prompt" && String(c.input?.text).includes("lost network")
    ).length;
  expect(resumes() === 0, "not resumed while offline");
  online = true;
  await host.waitWatch.tick();
  await sleep(600);
  expect(resumes() === 1, `resumed once online (${resumes()})`);
  const row = await evaluate(`document.querySelector(".parked-mark.limit")`);
  expect(row === null, "the row no longer says it is cut off");
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await host.stop();
  store.close();
  for (const dir of [dataDir, profile]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
