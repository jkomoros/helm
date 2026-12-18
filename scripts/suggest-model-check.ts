// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the card a session's suggest_model puts up: "Switch to <model>?"
 * with its reason, in the session and on Needs you; Switch changes the
 * session's model as the header's picker does and tells it. It runs a
 * throwaway host in a temporary data directory with fake providers (no
 * agent, no quota) and loads the page in a headless Chrome on a profile of
 * its own.
 *
 *   deno run -A scripts/suggest-model-check.ts [screenshot.png]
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
const dataDir = await Deno.makeTempDir({ prefix: "helm-suggest-model-" });

const claude = new FakeDriver("claude");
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
});
await host.start();
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "suggest-model-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-suggest-model-chrome-",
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
const modelOf = (id: string) =>
  host.listSessions().find((s) => s.id === id)?.model;

try {
  const started = await host.execute({
    id: "c1",
    kind: "start",
    trustDirectory: true,
    cwd: dataDir,
    prompt: "Rename the helpers across the package",
    issuedBy: "local",
  } as never);
  const id = started.sessionId!;
  await host.execute({
    id: "c2",
    kind: "set-model",
    sessionId: id,
    model: "large",
    issuedBy: "local",
  } as never);
  const call = await claude.tool(id, "suggest_model", {
    model: "small",
    reason: "The rest is routine renames: the small model will do, " +
      "and spends far less.",
  });
  expect(!call.isError, `suggest_model is taken (${call.text})`);
  claude.emit(id, claudeEvents.assistant("Suggested switching to Small 1."));
  claude.emit(id, claudeEvents.result("Suggested switching to Small 1."));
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
      .find((c) => c.textContent.includes("Switch to Small 1?"));
    if (!card) return null;
    return {
      text: card.textContent.replace(/\\s+/g, " ").trim(),
      buttons: [...card.querySelectorAll(".decision-answers button")]
        .map((b) => [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim()),
    };
  })()`);
  expect(card !== null, "the session shows a Switch to Small 1? card");
  expect(
    card?.text.includes("routine renames") ?? false,
    "the card gives the reason",
  );
  expect(
    card?.buttons.includes("Switch") && card?.buttons.includes("Keep Large 1"),
    `Switch and Keep Large 1 (${card?.buttons})`,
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
    .find((b) => [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim() === "Switch").click()`);
  await sleep(1000);
  expect(modelOf(id) === "small", `the model is Small 1 (${modelOf(id)})`);
  const methods = claude.calls.filter((c) => c.id === id).map((c) => c.method);
  expect(
    methods[0] === "setModel" && methods.includes("prompt"),
    `the model is set, then it is told (${methods})`,
  );
  const told = claude.calls.find((c) => c.method === "prompt") as any;
  expect(
    told?.input.text.includes("Switched you to Small 1") ?? false,
    "it is told it was switched",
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
