// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks helm on a phone with a flaky connection: a tap made while helm is
 * out of reach waits and goes out on reconnect, with no error at the user;
 * the socket being down shows as one small Reconnecting line; a command
 * that cannot be sent in time fails with a toast that is one tidy row. It
 * runs a throwaway host in a temporary data directory with fake providers
 * (no agent, no quota), stops and restarts its server to cut the network,
 * and drives a headless Chrome emulating touch phones (382×502, 669×672).
 *
 *   deno run -A scripts/flaky-check.ts [screenshotDir] [pageCodeDir]
 *
 * `pageCodeDir` builds the page from another checkout, to see the before.
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "../test/fake-driver.ts";

const shots = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = Deno.args[1] ?? join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-phone-" });
const workDir = await Deno.makeTempDir({ prefix: "helm-phone-cwd-" });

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
const assets = new PageAssets(await buildPage(codeDir), "flaky-check");
const up = (port: number) =>
  serve({ host, port, allowedLogins: [], localKey: key, assets });
let server = up(0);
const port = server.port;
const base = `http://127.0.0.1:${port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-phone-chrome-" });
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

await call("Emulation.setEmulatedMedia", {
  features: [
    { name: "pointer", value: "coarse" },
    { name: "hover", value: "none" },
  ],
});
await call("Emulation.setTouchEmulationEnabled", {
  enabled: true,
  maxTouchPoints: 5,
});

const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};
const shot = async (name: string) => {
  if (!shots) return;
  const { data } = await call("Page.captureScreenshot", {});
  await Deno.writeFile(
    join(shots, `${name}.png`),
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
};
const state = `(() => {
  const toast = document.querySelector(".toast[role=alert]");
  const box = toast?.getBoundingClientRect();
  const x = toast?.querySelector("button")?.getBoundingClientRect();
  const text = toast?.querySelector(".toast-text")?.getBoundingClientRect();
  const start = document.querySelector(".start-row button.primary");
  return {
    toast: toast?.textContent.trim() ?? null,
    toastBox: box && [box.left, box.top, box.width, box.height].map(Math.round),
    xMid: x && Math.round(x.top + x.height / 2),
    textMid: text && Math.round(text.top + text.height / 2),
    stripBottom: (() => {
      const r = document.querySelector(".reconnecting")?.getBoundingClientRect();
      return r ? Math.round(r.bottom) : null;
    })(),
    appTop: Math.round(document.querySelector(".app").getBoundingClientRect().top),
    reconnecting: document.querySelector(".reconnecting")?.textContent
      .replace(/\\s+/g, " ").trim() ?? null,
    start: start?.textContent.replace(/\\s+/g, " ").trim() ?? null,
  };
})()`;
const sessions = () => host.listSessions().length;

const sizes = [[382, 502], [669, 672]];
for (const [width, height] of sizes) {
  await call("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 2,
    mobile: true,
  });
  console.log(`-- ${width}×${height}`);
  // The run before left helm out of reach.
  if (width !== sizes[0][0]) server = up(port);
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  // The throwaway directory is not trusted yet: say yes to the question.
  await evaluate(`window.confirm = () => true`);
  await evaluate(
    `document.querySelector('[aria-label="New session"]').click()`,
  );
  await sleep(500);
  await evaluate(`(() => {
    const dir = document.querySelector('input[name="cwd"]');
    dir.value = ${JSON.stringify(workDir)};
    dir.dispatchEvent(new Event("input", { bubbles: true }));
    const box = document.querySelector('textarea[name="prompt"]');
    box.value = "Summarize the open pull requests";
    box.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(300);
  await shot(`${width}-1-connected`);

  // The network goes: helm stops answering.
  await server.stop();
  await sleep(2500);
  let s = await evaluate(state);
  expect(
    s.reconnecting?.startsWith("Reconnecting"),
    `offline shows "${s.reconnecting}"`,
  );
  expect(
    s.stripBottom !== null && s.appTop >= s.stripBottom,
    `the strip covers nothing (it ends at ${s.stripBottom}, the app starts at ${s.appTop})`,
  );
  await shot(`${width}-2-offline`);

  const before = sessions();
  await evaluate(`document.querySelector(".start-row button.primary").click()`);
  await sleep(1500);
  s = await evaluate(state);
  expect(
    s.toast === null,
    `a tap while offline shows no error (toast: ${s.toast})`,
  );
  expect(
    s.start?.startsWith("Starting…"),
    `the Start button shows "${s.start}"`,
  );
  expect(
    /1 waiting to send/.test(s.reconnecting ?? ""),
    `the line says "${s.reconnecting}"`,
  );
  await shot(`${width}-3-tapped-offline`);

  // The network comes back, and the page is told so.
  server = up(port);
  await evaluate(`dispatchEvent(new Event("online"))`);
  await sleep(2500);
  s = await evaluate(state);
  expect(
    sessions() === before + 1,
    `the queued Start ran once on reconnect (${before} -> ${sessions()})`,
  );
  expect(
    s.reconnecting === null,
    `back online, no Reconnecting line ("${s.reconnecting}")`,
  );
  expect(s.toast === null, `back online, no error (toast: ${s.toast})`);
  await shot(`${width}-4-reconnected`);

  // Out of reach for longer than a queued command waits: one tidy toast.
  await evaluate(
    `document.querySelector('[aria-label="New session"]').click()`,
  );
  await sleep(500);
  await evaluate(`(() => {
    const dir = document.querySelector('input[name="cwd"]');
    dir.value = ${JSON.stringify(workDir)};
    dir.dispatchEvent(new Event("input", { bubbles: true }));
    const box = document.querySelector('textarea[name="prompt"]');
    box.value = "Another one";
    box.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await server.stop();
  await sleep(2000);
  await evaluate(`document.querySelector(".start-row button.primary").click()`);
  await sleep(32_000);
  s = await evaluate(state);
  expect(s.toast !== null, `after 30s unsent, it says so: "${s.toast}"`);
  if (s.toastBox) {
    const [left, , w, height] = s.toastBox;
    expect(
      left >= 0 && left + w <= width,
      `the toast fits the screen (${s.toastBox})`,
    );
    expect(height < 90, `the toast is not tall (${height}px)`);
    expect(
      Math.abs(s.xMid - s.textMid) <= 12,
      `its × sits on the text's row (${s.xMid} vs ${s.textMid})`,
    );
  }
  expect(sessions() === before + 1, "the failed command did not run");
  await shot(`${width}-5-unsent-toast`);
}

ws.close();
browser.kill();
await browser.status;
await server.stop().catch(() => {});
await host.stop();
store.close();
for (const dir of [dataDir, workDir, profile]) {
  await Deno.remove(dir, { recursive: true }).catch(() => {});
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
