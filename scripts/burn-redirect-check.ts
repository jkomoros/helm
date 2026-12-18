// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the burn card's "Redirect to wait": a family the coordinator found
 * polling shows who helm redirected, with Throttle and Dismiss still there;
 * a throttled family whose pollers were not told yet offers Redirect to wait
 * first, and the tap tells them and lifts the throttle. It runs a throwaway
 * host in a temporary data directory with a fake provider (no agent, no
 * quota; the judge's answers are canned) and loads the page in a headless
 * Chrome on a profile of its own.
 *
 *   deno run -A scripts/burn-redirect-check.ts [prefix-for-screenshots]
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
import type { Command } from "../src/host/types.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-burn-redirect-" });
const cwd = await Deno.makeTempDir({ prefix: "helm-burn-redirect-cwd-" });

const store = new Store(join(dataDir, "helm.db"));
const driver = new FakeDriver("claude");
const host = new AgentHost({
  store,
  drivers: [driver],
  config: {
    profiles: ["~/.claude"],
    defaultProfile: "~/.claude",
    defaultMode: "auto",
    defaultSandbox: true,
    idleReleaseMinutes: 0,
    nameSessions: false,
    dataDir,
    resumeInterrupted: false,
    suggestTemplates: false,
    reapWorktrees: false,
    coordinator: { enabled: true, hotBurn: 1000, model: "haiku" },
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
  assets: new PageAssets(await buildPage(codeDir), "burn-redirect-check"),
});
const base = `http://127.0.0.1:${server.port}`;

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};
let commands = 0;
const run = (command: Record<string, unknown>) =>
  host.execute(
    { id: `c-${++commands}`, issuedBy: "local", ...command } as Command,
  );
const judge = () =>
  host.listSessions().filter((s) =>
    s.role === "claims" && s.title.startsWith("Coordinator:")
  ).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)!;
/** A family that spends past hotBurn, and a judge that finds it polling. */
async function family(prompt: string, throttleFirst: boolean) {
  const id = (await run({ kind: "start", trustDirectory: true, cwd, prompt }))
    .sessionId!;
  driver.emit(id, claudeEvents.init());
  driver.emit(
    id,
    claudeEvents.call("x", { input: 1200, cacheRead: 0, cacheWrite: 0 }),
  );
  await settle();
  if (throttleFirst) {
    await run({ kind: "answer-burn", sessionId: id, throttle: true });
  }
  const title = host.listSessions().find((s) => s.id === id)!.title;
  driver.emit(
    judge().id,
    claudeEvents.result(JSON.stringify({
      verdict: "wasteful",
      reason: "The PR is up, but it keeps parking 20m to check CI",
      polling: true,
      pollers: [title],
      waitFor: '{"kind":"pr","repo":"acme/app","number":12,"state":"merged"}',
    })),
  );
  await settle();
  driver.emit(id, claudeEvents.result("ok"));
  await settle();
  return id;
}
const redirected = await family("Ship the release notes", false);
const throttled = await family("Land the parser fix", true);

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

/** The burn card on the open overview: its words and its buttons. */
const card = `(() => {
  const need = document.querySelector(".need.burn");
  return need && {
    text: need.textContent.replace(/\\s+/g, " ").trim(),
    buttons: [...need.querySelectorAll("button")].map((b) =>
      b.textContent.trim()
    ),
  };
})()`;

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

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1200,
    height: 800,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);

  // Redirected by helm: says so, with Throttle and Dismiss, no Redirect.
  await evaluate(`location.hash = "#/s/${redirected}"`);
  await sleep(1200);
  let seen: any = await evaluate(card);
  expect(
    !!seen && seen.text.includes("helm redirected") &&
      seen.text.includes("Ship the release notes"),
    `the card says helm redirected it (${seen?.text})`,
  );
  expect(
    JSON.stringify(seen?.buttons) === JSON.stringify(["Throttle", "Dismiss"]),
    `Throttle and Dismiss stay (${seen?.buttons})`,
  );
  await capture("redirected");

  // Throttled before helm could tell it: Redirect to wait comes first.
  await evaluate(`location.hash = "#/s/${throttled}"`);
  await sleep(1200);
  seen = await evaluate(card);
  expect(
    seen?.buttons[0] === "Redirect to wait",
    `Redirect to wait comes first (${seen?.buttons})`,
  );
  await capture("throttled");
  await evaluate(`[...document.querySelectorAll(".need.burn button")]
    .find((b) => b.textContent.trim() === "Redirect to wait").click()`);
  await sleep(1200);
  const told = host.eventsAfter(throttled, 0).filter((e) =>
    e.kind === "helm.prompt" &&
    (e.native as any)?.origin?.reason === "coordinator-redirect"
  );
  expect(told.length === 1, `the poller was told once (${told.length})`);
  expect(
    !host.listSessions().find((s) => s.id === throttled)!.burn,
    "the throttle was lifted",
  );
  seen = await evaluate(card);
  expect(seen === null, `the card is gone (${seen?.text})`);
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await host.stop();
  store.close();
  for (const dir of [dataDir, profile, cwd]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
