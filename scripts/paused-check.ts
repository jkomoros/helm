// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the new-session form's agent switch with a paused provider: pausing
 * every profile of one provider puts a "paused" tag on its segment, live, and
 * that provider can still be picked. It runs a throwaway host in a temporary
 * data directory with fake providers (no agent, no quota) and loads the page
 * in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/paused-check.ts [screenshot.png]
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
const dataDir = await Deno.makeTempDir({ prefix: "helm-paused-" });

const store = new Store(join(dataDir, "helm.db"));
const host = new AgentHost({
  store,
  drivers: [
    new FakeDriver("claude"),
    new FakeDriver("codex"),
    new FakeDriver("antigravity"),
  ],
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
  assets: new PageAssets(await buildPage(codeDir), "paused-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-paused-chrome-" });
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
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/"`);
  await sleep(500);

  let seen: any[] = await evaluate(segments);
  expect(seen.length === 3, `three segments (${seen.map((s) => s.value)})`);
  expect(
    seen.every((s) => !s.paused && s.tag === null),
    "no segment is tagged before any pause",
  );

  // Pause every Codex profile while the page is open: the tag comes live.
  await host.execute({
    id: "p1",
    kind: "set-profile-paused",
    profile: PROVIDERS.codex.configDir,
    paused: true,
    issuedBy: "local",
  });
  await sleep(800);
  seen = await evaluate(segments);
  const codex = seen.find((s) => s.value === "codex");
  expect(
    codex?.paused && codex.tag === "paused" && codex.tagShown,
    `the Codex segment shows a "paused" tag (${JSON.stringify(codex)})`,
  );
  expect(
    seen.filter((s) => s.value !== "codex").every((s) => s.tag === null),
    "the other segments are not tagged",
  );

  // A paused provider can still be chosen.
  await evaluate(
    `document.querySelector('.agent-switch input[value="codex"]').click()`,
  );
  await sleep(500);
  seen = await evaluate(segments);
  expect(
    seen.find((s) => s.value === "codex")?.checked === true,
    "the paused Codex segment can be picked",
  );
  expect(
    seen.find((s) => s.value === "codex")?.tag === "paused",
    "it keeps its tag once picked",
  );

  // On a fresh load the tag comes from the page's first description.
  await call("Page.reload", {});
  await sleep(1500);
  await evaluate(`location.hash = "#/"`);
  await sleep(500);
  seen = await evaluate(segments);
  expect(
    seen.find((s) => s.value === "codex")?.tag === "paused",
    "the tag is there on a fresh load",
  );

  if (shot) {
    const { data } = await call("Page.captureScreenshot", {});
    await Deno.writeFile(
      shot,
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    console.log(`screenshot: ${shot}`);
  }

  // Resuming takes the tag away, live.
  await host.execute({
    id: "p2",
    kind: "set-profile-paused",
    profile: PROVIDERS.codex.configDir,
    paused: false,
    issuedBy: "local",
  });
  await sleep(800);
  seen = await evaluate(segments);
  expect(
    seen.every((s) => s.tag === null),
    "resuming takes the tag away",
  );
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
