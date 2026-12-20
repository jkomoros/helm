// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Opens the sidebar's Usage panel to its detail and closes it again three
 * ways: the head (which says Collapse), the Collapse at the detail's foot,
 * and Esc from inside. It runs a throwaway host in a temporary data directory
 * with a fake provider and two accounts, and loads the page in a headless
 * Chrome on a profile of its own, at a desktop's size and a phone's.
 *
 *   deno run -A scripts/usage-collapse-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "../test/fake-driver.ts";
import { tempRepo } from "../test/git-repo.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-usage-collapse-" });
const app = tempRepo("app");
const HOUR = 3_600_000;
const now = Date.now();

const store = new Store(join(dataDir, "helm.db"));
for (const [profile, used] of [["~/.claude-a", 0.3], ["~/.claude-b", 0.52]]) {
  const resetsAt = (now + 3.5 * HOUR) / 1000;
  store.database.prepare(
    `INSERT INTO limit_samples (profile, window, utilization, resets_at, at)
     VALUES (?, 'seven_day', ?, ?, ?)`,
  ).run(profile, used, resetsAt, now - 30 * HOUR);
  store.writeLimit({
    profile: profile as string,
    window: "seven_day",
    status: "allowed",
    utilization: used as number,
    resetsAt,
  });
}
const host = new AgentHost({
  store,
  drivers: [new FakeDriver("claude")],
  config: {
    profiles: ["~/.claude-a", "~/.claude-b"],
    defaultProfile: "~/.claude-a",
    defaultMode: "auto",
    defaultSandbox: false,
    idleReleaseMinutes: 0,
    dataDir,
    resumeInterrupted: false,
    suggestTemplates: false,
    reapWorktrees: false,
    nameSessions: false,
    worktreesRoot: app.worktreesRoot,
  },
});
await host.start();
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "usage-collapse-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-usage-collapse-chrome-",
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
const level = () =>
  evaluate(`(() => {
    const u = document.querySelector(".sidebar .usage");
    if (!u) return "none";
    return u.classList.contains("compact") ? "compact"
      : u.classList.contains("expanded") ? "detail" : "rows";
  })()`);
const clickSel = (selector: string) =>
  evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    el?.click();
    return Boolean(el);
  })()`);
async function open(): Promise<void> {
  for (let i = 0; i < 3 && (await level()) !== "detail"; i++) {
    if ((await level()) === "rows") await clickSel(".sidebar .usage-line");
    else await clickSel(".sidebar .usage-head");
    await sleep(300);
  }
}
async function screenshot(name: string): Promise<void> {
  if (!shot) return;
  const { data } = await call_("Page.captureScreenshot", {});
  const file = `${shot}-${name}.png`;
  await Deno.writeFile(
    file,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  console.log(`screenshot: ${file}`);
}

try {
  // One session, so a phone's "#/" is the list (with Usage), not the form.
  await host.execute({
    id: "c1",
    issuedBy: "local",
    kind: "start",
    cwd: app.dir,
    prompt: "hello",
    trustDirectory: true,
  } as never);
  for (
    const [name, width, height, mobile] of [
      ["desktop", 1400, 900, false],
      ["382", 382, 800, true],
    ] as const
  ) {
    await call_("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 2,
      mobile,
    });
    await call_("Page.navigate", { url: `${base}/#key=${key}` });
    await sleep(1500);
    if (mobile) {
      // A phone shows the sidebar as the list page.
      await evaluate(`location.hash = "#/"`);
      await sleep(500);
    }
    await open();
    expect((await level()) === "detail", `${name}: the detail opens`);
    const title = await evaluate(
      `document.querySelector(".sidebar .usage-head")?.title ?? ""`,
    );
    expect(
      title.startsWith("Collapse"),
      `${name}: the head says Collapse (${title})`,
    );
    expect(
      await evaluate(
        `Boolean(document.querySelector(".usage-head svg.icon-chevron"))`,
      ),
      `${name}: the head has the chevron icon`,
    );
    const r = await evaluate(`(() => {
      const r = document.querySelector(".sidebar .usage-head").getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    await call_("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: r.x,
      y: r.y,
    });
    await sleep(200);
    await screenshot(`${name}-detail`);
    await evaluate(
      `document.querySelector(".sidebar .usage-collapse")?.scrollIntoView({block: "center"})`,
    );
    await sleep(200);
    await screenshot(`${name}-foot`);
    expect(
      await clickSel(".sidebar .usage-collapse"),
      `${name}: Collapse at the foot`,
    );
    await sleep(300);
    expect((await level()) === "rows", `${name}: the foot collapses to rows`);
    await open();
    await evaluate(`(() => {
      const el = document.querySelector(".sidebar .usage .usage-collapse");
      el.focus();
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    })()`);
    await sleep(300);
    expect((await level()) === "rows", `${name}: Esc collapses to rows`);
    await clickSel(".sidebar .usage-head");
    await sleep(300);
    expect(
      (await level()) === "compact",
      `${name}: the head folds rows to one line`,
    );
    await screenshot(`${name}-compact`);
  }
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await host.stop();
  store.close();
  app.remove();
  for (const dir of [dataDir, profile]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
