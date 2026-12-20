// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the card a session's propose_config_change puts up: the reason, a
 * before/after of the changed keys, a warning for a loosening key, the
 * restart note with the sessions mid-turn counted, and Apply, Apply and
 * restart now, Decline; Apply writes a temporary config, backs it up into
 * the data directory, tells the agent and asks for a restart when idle. It
 * runs a throwaway host in a temporary data directory with fake providers
 * (no agent, no quota, never the live config) and loads the page in a
 * headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/config-change-check.ts [screenshot.png]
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
const dataDir = await Deno.makeTempDir({ prefix: "helm-config-change-" });

const claude = new FakeDriver("claude");
// A config of its own, never the live one.
const configFile = join(dataDir, "checkout", "helm.config.json");
await Deno.mkdir(join(dataDir, "checkout"));
await Deno.writeTextFile(
  configFile,
  JSON.stringify({ port: 4780, browser: { enabled: false } }, null, 2) + "\n",
);
const restarts: boolean[] = [];
const store = new Store(join(dataDir, "helm.db"));
const host = new AgentHost({
  store,
  drivers: [
    claude,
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
  configChange: {
    file: configFile,
    backupDir: join(dataDir, "config-backups"),
    baseDir: join(dataDir, "checkout"),
    restart: (now) => {
      restarts.push(now);
      return null;
    },
  },
});
await host.start();
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "config-change-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-config-change-chrome-",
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
const start = async (id: string, prompt: string) =>
  (await host.execute({
    id,
    kind: "start",
    trustDirectory: true,
    cwd: dataDir,
    prompt,
    issuedBy: "local",
  } as never)).sessionId!;

try {
  // Another session mid-turn, which a restart now would cut off.
  await start("c0", "Refactor the cache layer");
  const id = await start("c1", "Check the page in a browser");
  const call = await claude.tool(id, "propose_config_change", {
    edits: [{ path: "browser.enabled", value: true }, {
      path: "idleReleaseMinutes",
      value: 45,
    }],
    reason: "Sessions need helm's browser to check page changes.",
  });
  expect(!call.isError, `propose_config_change is taken (${call.text})`);
  claude.emit(id, claudeEvents.assistant("Proposed turning the browser on."));
  claude.emit(id, claudeEvents.result("Proposed turning the browser on."));
  await sleep(300);

  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 760,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(800);

  const card = await evaluate(`(() => {
    const card = [...document.querySelectorAll(".decision-card")]
      .find((c) => c.querySelector(".config-diff"));
    if (!card) return null;
    return {
      text: card.textContent.replace(/\\s+/g, " ").trim(),
      buttons: [...card.querySelectorAll(".decision-answers button")]
        .map((b) => [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim()),
    };
  })()`);
  expect(card !== null, "the session shows a config change card");
  expect(
    card?.text.includes("helm's browser") ?? false,
    "the card gives the reason",
  );
  expect(
    card?.text.includes("browser.enabled") && card?.text.includes("45"),
    "the card shows the changed keys",
  );
  expect(card?.text.includes("Loosens access") ?? false, "it warns of browser");
  expect(
    card?.text.includes("1 session is mid-turn") ?? false,
    "it counts the session mid-turn",
  );
  expect(
    ["Apply", "Apply and restart now", "Decline"].every((b) =>
      card?.buttons.includes(b)
    ),
    `Apply, Apply and restart now, Decline (${card?.buttons})`,
  );

  if (shot) {
    const { data } = await call_("Page.captureScreenshot", {});
    await Deno.writeFile(
      shot,
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    console.log(`screenshot: ${shot}`);
  }

  claude.calls = [];
  await evaluate(`[...document.querySelectorAll(".decision-card button")]
    .find((b) => [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim() === "Apply").click()`);
  await sleep(1000);
  const written = JSON.parse(await Deno.readTextFile(configFile));
  expect(
    written.browser.enabled === true && written.idleReleaseMinutes === 45,
    "the config is written",
  );
  const backups = [...Deno.readDirSync(join(dataDir, "config-backups"))];
  expect(backups.length === 1, "one backup, in the data directory");
  expect(
    [...Deno.readDirSync(join(dataDir, "checkout"))].length === 1,
    "nothing else beside the config",
  );
  expect(restarts.join() === "false", `a restart when idle (${restarts})`);
  const told = claude.calls.find((c) => c.method === "prompt") as any;
  expect(
    told?.input.text.includes("Applied: I changed helm.config.json") ?? false,
    "it is told Applied",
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
