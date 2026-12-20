// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Shows the banner for a CLI too old (docs/cli-update.md): two sessions
 * paused on Claude Code 2.1.207, one banner with Update, and Update resuming
 * them. It runs a throwaway host in a temporary data directory with a fake
 * provider and a fake binary (no agent, no quota, no real update), and loads
 * the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/cli-update-check.ts [screenshot-prefix]
 *
 * Writes <prefix>-paused.png and <prefix>-info.png. Chrome is $CHROME, else
 * the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import type { CliPort } from "../src/host/cli-update.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "../test/fake-driver.ts";

const prefix = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-cli-" });
const root = join(dataDir, "app");
await Deno.mkdir(root);

// The fake binary: 2.1.207 until Update runs.
let version = "2.1.207";
let updates = 0;
const cli: CliPort = {
  probe: () =>
    Promise.resolve({
      executable: "/home/alice/.local/bin/claude",
      resolved: `/home/alice/.local/share/claude/versions/${version}`,
      version,
      identity: `${version}|claude|0`,
    }),
  update: async () => {
    updates++;
    await new Promise((resolve) => setTimeout(resolve, 800));
    version = "2.1.353";
    return { ok: true, output: "Successfully updated to 2.1.353" };
  },
};

const driver = new FakeDriver("claude");
const store = new Store(join(dataDir, "helm.db"));
const host = new AgentHost({
  store,
  drivers: [driver],
  cli,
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
  assets: new PageAssets(await buildPage(codeDir), "cli-update-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-cli-chrome-" });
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
const seen = `(() => {
  const banner = document.querySelector(".cli-alert");
  return {
    text: banner?.textContent.replace(/\\s+/g, " ").trim() ?? null,
    buttons: [...(banner?.querySelectorAll("button") ?? [])]
      .map((b) => b.textContent.trim() || b.getAttribute("aria-label")),
  };
})()`;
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

const ERROR = "API Error: 400 Claude Code 2.1.207 does not support this " +
  "model; version 2.1.280 or newer is required. Run 'claude update', or " +
  "update the Claude desktop app, then try again.";

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 760,
    deviceScaleFactor: 2,
    mobile: false,
  });
  const start = async (title: string) =>
    ((await host.execute({
      id: `start-${title}`,
      kind: "start",
      cwd: root,
      prompt: "work",
      title,
      trustDirectory: true,
      issuedBy: "local",
    } as never)).result as { sessionId: string }).sessionId;
  const ids = [await start("Weaver bridge"), await start("Lantern audit")];
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/"`);
  for (const id of ids) {
    driver.emit(id, {
      type: "result",
      subtype: "success",
      is_error: true,
      result: ERROR,
    });
  }
  await sleep(300);
  await host.waitWatch.tick();
  await sleep(600);
  let now = await evaluate(seen);
  expect(
    now.text?.includes("Claude Code 2.1.207 is too old") &&
      now.text.includes("needs 2.1.280+") &&
      now.text.includes("2 sessions paused") &&
      now.buttons.includes("Update"),
    `one banner, with Update (${JSON.stringify(now)})`,
  );
  await shoot("paused");
  await evaluate(`document.querySelector(".cli-alert .info-button")?.click()`);
  await sleep(400);
  const info = await evaluate(
    `document.querySelector("helm-info")?.textContent.replace(/\\s+/g, " ")`,
  );
  expect(
    String(info).includes("/home/alice/.local/bin/claude") &&
      String(info).includes("claude update"),
    `its info names the binary and the command (${info})`,
  );
  await shoot("info", 420);
  await evaluate(`document.querySelector(".cli-alert button.primary").click()`);
  await sleep(300);
  now = await evaluate(seen);
  expect(
    now.buttons.includes("Updating…"),
    `Update shows it runs (${JSON.stringify(now)})`,
  );
  await sleep(1200);
  await host.waitWatch.tick();
  await sleep(600);
  now = await evaluate(seen);
  expect(updates === 1, `the update ran once (${updates})`);
  expect(now.text === null, `the banner is gone (${JSON.stringify(now)})`);
  const woke = driver.calls.filter((c) => c.method === "prompt").length;
  expect(woke === 2, `both sessions resumed (${woke})`);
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
