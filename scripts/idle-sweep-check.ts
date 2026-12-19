// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Shows the idle sweep's item in Needs you (docs/idle-sweep.md). It runs a
 * throwaway host in a temporary data directory with a fake provider and a
 * fake clock (no agent, no quota, no GitHub), runs a sweep from the header's
 * ⋯ menu, answers its judge, and loads the page in a headless Chrome on a
 * profile of its own.
 *
 *   deno run -A scripts/idle-sweep-check.ts [screenshot-prefix]
 *
 * Writes <prefix>-closed.png, -open.png, -rest.png and -undone.png. Chrome is $CHROME,
 * else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import type { Runner } from "../src/host/pulls.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { claudeEvents, FakeDriver } from "../test/fake-driver.ts";

const prefix = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-idle-sweep-" });
const root = join(dataDir, "app");
await Deno.mkdir(root);

const clock = { now: Date.now() - 30 * 60 * 60 * 1000 };
const nothing: Runner = () =>
  Promise.resolve({ ok: false, stdout: "", stderr: "not here" });
const driver = new FakeDriver("claude");
const store = new Store(join(dataDir, "helm.db"), () => new Date(clock.now));
const host = new AgentHost({
  store,
  drivers: [driver],
  run: nothing,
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
    idleSweep: { enabled: true, afterHours: 24 },
  },
  resolveRepo: () => ({ repoRoot: root, externalGitDir: null }),
  worktreeChanges: () => null,
});
await host.start();
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "idle-sweep-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-idle-sweep-chrome-" });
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
  const item = document.querySelector(".idle-sweep");
  return {
    head: item?.querySelector(".sweep-head")?.textContent.replace(/\\s+/g, " ").trim() ?? null,
    asks: [...(item?.querySelectorAll(".sweep-ask") ?? [])].map((row) =>
      row.textContent.replace(/\\s+/g, " ").trim()),
    fold: item?.querySelector(".sweep-fold")?.textContent.replace(/\\s+/g, " ").trim() ?? null,
    rows: [...(item?.querySelectorAll(".sweep-row") ?? [])].map((row) =>
      row.textContent.replace(/\\s+/g, " ").trim()),
    title: document.title,
  };
})()`;
async function shoot(name: string): Promise<void> {
  if (!prefix) return;
  const { data } = await call("Page.captureScreenshot", {
    clip: { x: 0, y: 0, width: 420, height: 520, scale: 1 },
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
  const start = async (title: string, said: string) => {
    const receipt = await host.execute({
      id: `start-${title}`,
      kind: "start",
      cwd: root,
      prompt: "work",
      title,
      trustDirectory: true,
      issuedBy: "local",
    } as never);
    const id = receipt.sessionId!;
    driver.emit(id, claudeEvents.assistant(said));
    driver.emit(id, claudeEvents.result(said));
    return id;
  };
  const merged = await start("Rename the config keys", "Merged and green.");
  await driver.tool(merged, "request_archive", { reason: "PR #12 merged" });
  await start(
    "Draft the onboarding copy",
    "Two versions are in docs/onboarding.md.",
  );
  await start("Retry flaky e2e", "Next I will rerun the suite.");
  await sleep(200);
  clock.now += 26 * 60 * 60 * 1000;
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/"`);

  // From the header's ⋯: Tidy idle sessions.
  await evaluate(`document.querySelector("button[aria-label=More]").click()`);
  await sleep(400);
  const clicked = await evaluate(`(() => {
    const item = [...document.querySelectorAll("helm-context-menu [role=menuitem]")]
      .find((one) => one.textContent.trim() === "Tidy idle sessions");
    item?.click();
    return !!item;
  })()`);
  expect(clicked, "the ⋯ menu offers Tidy idle sessions");
  await sleep(500);
  const judge = host.listSessions().find((s) => s.title === "Idle sweep");
  expect(!!judge, "one judgement for the batch");
  if (judge) {
    const prompt = String(
      (host.eventsAfter(judge.id, 0).find((e) => e.kind === "helm.prompt")!
        .native as { text?: string }).text ?? "",
    );
    const titles = [...prompt.matchAll(/## s\d+ · ([^(]+) \(/g)].map((m) =>
      m[1].trim()
    );
    driver.emit(
      judge.id,
      claudeEvents.result(JSON.stringify({
        verdicts: titles.map((title, index) => ({
          id: `s${index + 1}`,
          ...(title.startsWith("Draft")
            ? { verdict: "ask", line: "Pick a tone for the onboarding copy." }
            : { verdict: "nudge", line: "Rerun the e2e suite and report." }),
        })),
      })),
    );
  }
  await sleep(800);
  let now = await evaluate(seen);
  expect(
    now.head === "1 needs you · tidied 2",
    `one item in Needs you (${JSON.stringify(now)})`,
  );
  await shoot("closed");
  // The menu's run opens the item; a click would open it otherwise.
  if (now.asks.length === 0) {
    await evaluate(`document.querySelector(".idle-sweep .sweep-head").click()`);
  }
  await sleep(300);
  now = await evaluate(seen);
  expect(
    now.asks.length === 1 && now.asks[0].includes("Pick a tone") &&
      now.asks[0].includes("Archive anyway") && now.asks[0].includes("Keep"),
    `the ask comes first, with Archive anyway and Keep (${
      JSON.stringify(now)
    })`,
  );
  expect(
    now.fold === "Tidied 2 · show" && now.rows.length === 0,
    `the rest folds under one line (${JSON.stringify(now)})`,
  );
  const order = await evaluate(`(() => {
    const item = document.querySelector(".idle-sweep");
    const ask = item.querySelector(".sweep-ask");
    const fold = item.querySelector(".sweep-fold");
    return !!(ask.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING);
  })()`);
  expect(order, "the asks sit above the fold");
  await shoot("open");
  await evaluate(
    `document.querySelector(".idle-sweep .sweep-fold button").click()`,
  );
  await sleep(300);
  now = await evaluate(seen);
  expect(
    now.rows.length === 2 &&
      now.rows.some((row: string) =>
        row.includes("Rename the config keys") && row.includes("Undo")
      ) &&
      now.rows.some((row: string) => row.includes("Nudged")),
    `shown, the rest: archived with Undo, a nudge (${JSON.stringify(now)})`,
  );
  await shoot("rest");
  await evaluate(
    `[...document.querySelectorAll(".idle-sweep .sweep-row button")]
    .find((b) => b.textContent.trim() === "Undo").click()`,
  );
  await sleep(500);
  now = await evaluate(seen);
  expect(
    !host.listSessions().find((s) => s.id === merged)!.archived &&
      now.rows.some((row: string) => row.includes("Brought back")),
    `Undo brings it back (${JSON.stringify(now)})`,
  );
  await shoot("undone");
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
