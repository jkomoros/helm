// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Pause at reset (docs/session-groups.md §2) on the page: a root's menu
 * offers each window's next reset of its account, the row then says
 * "until reset", Details offers Keep going, the menu's Keep going clears it,
 * and the new-session form has its checkbox. It runs a throwaway host in a
 * temporary data directory with the fake driver, whose account reports a
 * 5-hour and a weekly window, and loads the page in a headless Chrome on a
 * profile of its own.
 *
 *   deno run -A scripts/pause-at-reset-check.ts [screenshot-prefix]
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
const dataDir = await Deno.makeTempDir({ prefix: "helm-pause-at-reset-" });
const app = tempRepo("app");
const HOUR = 3_600_000;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

const store = new Store(join(dataDir, "helm.db"));
const claude = new FakeDriver("claude");
claude.readUsage = () =>
  Promise.resolve({
    limits: [
      {
        window: "five_hour",
        usedPercent: 30,
        resetsAt: iso(now + 2 * HOUR + 10 * 60_000),
        status: "allowed",
      },
      {
        window: "seven_day",
        usedPercent: 40,
        resetsAt: iso(now + 60 * HOUR),
        status: "allowed",
      },
    ],
    resets: null,
    native: null,
  });
const host = new AgentHost({
  store,
  drivers: [claude],
  config: {
    profiles: ["~/.claude"],
    defaultProfile: "~/.claude",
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
  assets: new PageAssets(await buildPage(codeDir), "pause-at-reset-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-pause-at-reset-chrome-",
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
const text = (selector: string) =>
  evaluate(
    `[...document.querySelectorAll(${
      JSON.stringify(selector)
    })].map((el) => el.textContent.replace(/\\s+/g, " ").trim()).join(" | ")`,
  );
const clickText = (selector: string, label: string) =>
  evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find((each) => each.textContent.trim().startsWith(${
    JSON.stringify(label)
  }));
    el?.click();
    return Boolean(el);
  })()`);
async function screenshot(name: string): Promise<void> {
  if (!shot) return;
  const { data } = await call_("Page.captureScreenshot", {
    clip: { x: 0, y: 0, width: 1400, height: 700, scale: 1 },
  });
  const file = `${shot}-${name}.png`;
  await Deno.writeFile(
    file,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  console.log(`screenshot: ${file}`);
}
/** Opens the context menu of the session's row in the sidebar. */
const rowMenu = (id: string) =>
  evaluate(`(() => {
    const row = document.querySelector('.sidebar a[href="#/s/${id}"]');
    if (!row) return false;
    const r = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: r.x + 20, clientY: r.y + 10,
    }));
    return true;
  })()`);
let commands = 0;
const execute = (command: Record<string, unknown>) =>
  host.execute(
    { id: `c${++commands}`, issuedBy: "local", ...command } as never,
  );

try {
  const started = await execute({
    kind: "start",
    cwd: app.dir,
    prompt: "tidy the parser",
    title: "Tidy the parser",
    trustDirectory: true,
  });
  const id = started.sessionId!;
  await execute({ kind: "check-profile", profile: "~/.claude" });
  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1400,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);

  expect(await rowMenu(id), "the row's menu opens");
  await sleep(300);
  expect(
    await clickText(".menu-item", "Pause when quota resets"),
    "it offers Pause when quota resets",
  );
  await sleep(300);
  const choices = await text(".menu-item");
  expect(
    choices.includes("5-hour reset ·") && choices.includes("Weekly reset ·"),
    `each window's reset is offered (${choices})`,
  );
  await screenshot("menu");
  expect(
    await clickText(".menu-item", "5-hour reset"),
    "the 5-hour reset is chosen",
  );
  await sleep(600);
  const session = () => host.listSessions().find((each) => each.id === id)!;
  expect(
    session().deadline?.reset?.window === "five_hour" &&
      session().deadline?.setBy === "user",
    "the session is held at the 5-hour reset, by the user",
  );
  const mark = await text(".sidebar .reset-mark");
  expect(mark.startsWith("until reset · 2 h"), `the row says so (${mark})`);

  await call_("Page.navigate", { url: `${base}/#key=${key}&/s/${id}` });
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1200);
  await screenshot("row");

  expect(await rowMenu(id), "the row's menu opens again");
  await sleep(300);
  expect(
    await clickText(".menu-item", "Keep going after the reset"),
    "it offers Keep going after the reset",
  );
  await sleep(600);
  expect(!session().deadline, "Keep going clears it");
  expect(
    (await text(".sidebar .reset-mark")) === "",
    "the row says nothing of it",
  );

  await clickText("button", "+ New");
  await sleep(800);
  await evaluate(
    `document.querySelector("details.advanced")?.setAttribute("open", "")`,
  );
  await sleep(300);
  const box = await evaluate(
    `Boolean(document.querySelector('input[name="untilReset"]'))`,
  );
  expect(box, "the new-session form has Pause when its account's quota resets");
  await evaluate(`(() => {
    const box = document.querySelector('input[name="untilReset"]');
    box.click();
    box.scrollIntoView({ block: "center" });
  })()`);
  await sleep(300);
  await screenshot("form");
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
