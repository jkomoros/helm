// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that a session whose next turn helm holds says so: a child spawned
 * while an Update when idle drains has its brief held, and its sidebar row
 * and overview say "Held" and why, live, rather than a bare Idle; once the
 * drain is called off, the hold is gone. It runs a throwaway host in a
 * temporary data directory with a fake provider (no agent, no quota) and
 * loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/held-check.ts [screenshot.png]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "../test/fake-driver.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-held-" });
const workDir = await Deno.makeTempDir({ prefix: "helm-held-work-" });

const store = new Store(join(dataDir, "helm.db"));
const driver = new FakeDriver();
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
    bus: DEFAULT_BUS_CONFIG,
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
  assets: new PageAssets(await buildPage(codeDir), "held-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-held-chrome-" });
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

const rowText = (id: string) =>
  `document.querySelector('.session-row[href="#/s/${id}"]')
    ?.textContent.replace(/\\s+/g, " ").trim() ?? null`;
const overviewText =
  `document.querySelector(".overview")?.textContent.replace(/\\s+/g, " ")
    .trim() ?? null`;

try {
  const started = await host.execute({
    id: "s1",
    kind: "start",
    trustDirectory: true,
    cwd: workDir,
    prompt: "lead the work",
    issuedBy: "local",
  } as never);
  const parent = started.sessionId!;
  driver.emit(
    parent,
    { type: "result", subtype: "success", result: "ok" } as never,
  );
  host.setDraining(true);
  const before = new Set(store.listSessions().map((s) => s.id));
  const spawned = await driver.tool(parent, "spawn_session", {
    prompt: "do the part",
    name: "Calendar writes",
  });
  expect(!spawned.isError, `spawned (${spawned.text.slice(0, 80)})`);
  const child = store.listSessions().find((s) => !before.has(s.id))!.id;

  await call("Emulation.setDeviceMetricsOverride", {
    width: 1200,
    height: 760,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${child}"`);
  await sleep(1200);

  const row: string | null = await evaluate(rowText(child));
  expect(
    row?.includes("Held for update") ?? false,
    `the row says it is held (${row})`,
  );
  const overview: string | null = await evaluate(overviewText);
  expect(
    overview?.includes("Held: helm restarts onto an update") ?? false,
    `the overview says why (${overview?.slice(0, 160)})`,
  );
  if (shot) {
    const { data } = await call("Page.captureScreenshot", {});
    await Deno.writeFile(
      shot,
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    console.log(`screenshot: ${shot}`);
  }

  // Called off: the brief is given, and the hold leaves the page, live.
  host.setDraining(false);
  await sleep(1000);
  const after: string | null = await evaluate(rowText(child));
  expect(
    !(after?.includes("Held") ?? true),
    `the hold is gone once the drain ends (${after})`,
  );
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await host.stop();
  store.close();
  for (const dir of [dataDir, workDir, profile]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
