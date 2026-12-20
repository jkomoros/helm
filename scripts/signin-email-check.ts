// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that a signed-out profile's sign-in prompt in the Usage panel names
 * the email helm last saw it signed in to. It runs a throwaway host in a temporary
 * data directory with fake providers (no agent, no quota) and loads the page
 * in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/signin-email-check.ts [screenshot.png]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { PROVIDERS } from "../src/host/providers.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "../test/fake-driver.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-signin-" });

const store = new Store(join(dataDir, "helm.db"));
// Seen signed in to alice@example.com before, signed out now.
store.rememberProfileEmail("~/.claude-x", "alice@example.com");
const claude = new FakeDriver("claude");
claude.signedIn = (dir) => !dir?.endsWith("/.claude-x");
const host = new AgentHost({
  store,
  drivers: [
    claude,
  ],
  config: {
    profiles: ["~/.claude-x", "~/.claude"],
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
await host.execute({
  id: "check",
  kind: "check-profile",
  profile: "~/.claude-x",
  issuedBy: "local",
});
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "signin-email-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-signin-chrome-" });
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

/** Each segment of the agent switch: its label, tag, and whether chosen. */
const segments = `[...document.querySelectorAll(".agent-switch label")]
  .map((label) => ({
    value: label.querySelector("input").value,
    text: label.textContent.replace(/\\s+/g, " ").trim(),
    paused: label.classList.contains("paused"),
    tag: label.querySelector(".paused-note")?.textContent.trim() ?? null,
    tagShown: (() => {
      const tag = label.querySelector(".paused-note");
      if (!tag) return false;
      const r = tag.getBoundingClientRect();
      return r.width > 0 && r.height > 0 &&
        getComputedStyle(tag).visibility !== "hidden";
    })(),
    checked: label.querySelector("input").checked,
  }))`;

const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) failures.push(what);
};

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 760,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/` });
  await evaluate(`localStorage.setItem("helm.usage", "detail")`);
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(2000);
  const prompt: string = await evaluate(
    `document.querySelector(".usage-profile.signed-out .usage-login")
      ?.textContent.replace(/\\s+/g, " ").trim() ?? ""`,
  );
  console.log(`prompt: ${prompt}`);
  expect(
    prompt.includes("Sign in as alice@example.com"),
    "the signed-out row names the email to sign in with",
  );
  if (shot) {
    const { data } = await call("Page.captureScreenshot", {});
    await Deno.writeFile(
      shot,
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    console.log(`screenshot: ${shot}`);
  }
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
