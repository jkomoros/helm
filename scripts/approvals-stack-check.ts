// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that Approve cards stack: a session that asks the user's go for
 * two acts shows two cards, on its overview and on the dashboard, each
 * with its own Approve; approving one gives the agent "Approved: <act>"
 * for that act alone and leaves the other standing. It runs a throwaway
 * host in a temporary data directory with fake providers (no agent, no
 * quota) and loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/approvals-stack-check.ts [screenshot.png]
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
const dataDir = await Deno.makeTempDir({ prefix: "helm-approvals-stack-" });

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
  assets: new PageAssets(await buildPage(codeDir), "approvals-stack-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-approvals-stack-chrome-",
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
const A = "Merge PR #12 (squash) in acme/app";
const B = "Merge PR #13 (squash) in acme/app";
const cardsText = `[...document.querySelectorAll(".decision-card")]
  .map((c) => c.textContent.replace(/\\s+/g, " ").trim())`;
const has = async (act: string) =>
  ((await evaluate(cardsText)) as string[]).some((t) => t.includes(act));

try {
  const started = await host.execute({
    id: "c1",
    kind: "start",
    trustDirectory: true,
    cwd: dataDir,
    prompt: "Land both pull requests",
    issuedBy: "local",
  } as never);
  const id = started.sessionId!;
  for (const act of [A, B]) {
    const call = await claude.tool(id, "request_approval", {
      act,
      detail: "Tests pass.",
    });
    expect(!call.isError, `request_approval is taken (${call.text})`);
  }
  claude.emit(id, claudeEvents.assistant("Both merges wait on your go."));
  claude.emit(id, claudeEvents.result("Both merges wait on your go."));
  await sleep(200);
  expect(
    host.needs().filter((need) =>
      need.sessionId === id && need.kind === "approval"
    ).length === 2,
    "Needs you lists two approvals",
  );

  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/dashboard"`);
  await sleep(800);
  const dash = await evaluate(`document.body.textContent`) as string;
  expect(
    dash.includes("2 Approve cards"),
    "the dashboard's row says it has two Approve cards",
  );
  expect(
    /2\s*need/.test(dash.replace(/\s+/g, " ")),
    "the dashboard counts each card",
  );
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(800);
  expect(
    await has(A) && await has(B),
    "the session's overview shows both cards",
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
  await evaluate(`[...document.querySelectorAll(".decision-card")]
    .find((c) => c.textContent.includes(${JSON.stringify(A)}))
    .querySelectorAll("button").forEach((b) => {
      const label = [...b.childNodes].filter((n) => n.nodeType === 3)
        .map((n) => n.textContent).join("").trim();
      if (label === "Approve") b.click();
    })`);
  await sleep(1000);
  const told = claude.calls.find((c) => c.method === "prompt") as any;
  expect(
    told?.input.text.startsWith(`Approved: ${A}`) ?? false,
    `Approve gives the agent "Approved: ${A}" (${told?.input.text})`,
  );
  expect(
    told?.input.text.includes(`This one still stands`) ?? false,
    "the agent is told the other card still stands",
  );
  claude.emit(id, claudeEvents.assistant("Merged #12."));
  claude.emit(id, claudeEvents.result("Merged #12."));
  await sleep(600);
  expect(!(await has(A)), "the approved card is gone");
  expect(await has(B), "the other card still stands");
  expect(
    host.needs().filter((need) =>
      need.sessionId === id && need.kind === "approval"
    ).map((need) => need.title).join() === B,
    "Needs you lists only the other",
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
