// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Usage-limit resets in the sidebar's Usage panel (docs/limit-resets.md):
 * the mark on an account that holds some, the list under its windows, the
 * confirm step before helm spends one (Codex), the command to run where it
 * cannot (Claude, Antigravity), and Resume all now over a paused queue. It
 * runs a throwaway host in a temporary data directory with a fake driver
 * for each provider, each with a fake reset, and loads the page in a
 * headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/limit-resets-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import type { UsageReport } from "../src/host/driver.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { ReportedResets } from "../src/host/types.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { codexEvents, FakeDriver } from "../test/fake-driver.ts";
import { tempRepo } from "../test/git-repo.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-limit-resets-" });
const app = tempRepo("app");
const HOUR = 3_600_000;
const now = Date.now();

const store = new Store(join(dataDir, "helm.db"));
const iso = (ms: number) => new Date(ms).toISOString();
const state = { codexCredits: 1 };
const usage = (
  used: number,
  resets: ReportedResets | null,
): Promise<UsageReport> =>
  Promise.resolve({
    limits: [{
      window: "seven_day",
      usedPercent: used,
      resetsAt: iso(now + 60 * HOUR),
      status: used >= 100 ? "rejected" : "allowed",
    }],
    resets,
    native: null,
  });
const claude = new FakeDriver("claude");
claude.readUsage = () =>
  usage(64, {
    available: 3,
    offers: [
      {
        id: null,
        label: "5-hour",
        description: null,
        count: 1,
        expiresAt: iso(now + 40 * HOUR),
      },
      {
        id: null,
        label: "weekly",
        description: null,
        count: 2,
        expiresAt: iso(now + 20 * 24 * HOUR),
      },
    ],
    raw: '{"resets":[{"kind":"5-hour","left":1},{"kind":"weekly","left":2}]}',
  });
const codex = new FakeDriver("codex");
codex.readUsage = () =>
  usage(
    state.codexCredits > 0 ? 100 : 0,
    {
      available: state.codexCredits,
      offers: state.codexCredits > 0
        ? [{
          id: "credit-1",
          label: "Full reset",
          description: "You've been granted one free rate limit reset.",
          count: 1,
          expiresAt: iso(now + 27 * 24 * HOUR),
        }]
        : [],
    },
  );
codex.spendReset = () => {
  state.codexCredits = 0;
  return Promise.resolve("reset");
};
const agy = new FakeDriver("antigravity");
agy.readUsage = () =>
  usage(22, {
    available: 1,
    offers: [{
      id: "banked-1",
      label: "Weekly reset",
      description: null,
      count: 1,
      expiresAt: null,
    }],
    raw: '[{"reset_id":"banked-1","display_label":"Weekly reset"}]',
  });
const host = new AgentHost({
  store,
  drivers: [claude, codex, agy],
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
  assets: new PageAssets(await buildPage(codeDir), "limit-resets-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-limit-resets-chrome-",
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
  // Only the Usage panel: the rest of the page is beside the point.
  const clip = await evaluate(`(() => {
    const r = document.querySelector(".sidebar .usage").getBoundingClientRect();
    return { x: 0, y: Math.max(0, r.y - 8), width: r.right + 8, height: r.height + 16, scale: 1 };
  })()`);
  const { data } = await call_("Page.captureScreenshot", { clip });
  const file = `${shot}-${name}.png`;
  await Deno.writeFile(
    file,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  console.log(`screenshot: ${file}`);
}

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
let commands = 0;
const execute = (command: Record<string, unknown>) =>
  host.execute(
    { id: `c${++commands}`, issuedBy: "local", ...command } as never,
  );

try {
  // A Codex session its usage limit cut off: the account's queue.
  const started = await execute({
    kind: "start",
    cwd: app.dir,
    prompt: "hello",
    provider: "codex",
    trustDirectory: true,
  });
  const id = started.sessionId!;
  codex.emit(id, codexEvents.turnStarted(`thread-${id}`));
  codex.emit(
    id,
    codexEvents.turnCompleted(
      `thread-${id}`,
      "failed",
      "You've hit your usage limit. Try again in 2 days 12 hours.",
    ),
  );
  for (const each of host.describe().providers) {
    for (const profile of each.profiles) {
      await execute({ kind: "check-profile", profile });
    }
  }
  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1400,
    height: 1000,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  const marks = await text(".sidebar .usage button.usage-line .usage-resets");
  expect(marks === "↺3 | ↺1 | ↺1", `each account's row is marked (${marks})`);
  await screenshot("rows");

  await open();
  expect((await level()) === "detail", "the detail opens");
  const offers = await text(".sidebar .usage-reset-what");
  expect(
    offers.includes("5-hour") && offers.includes("weekly ×2") &&
      offers.includes("Full reset") && offers.includes("Weekly reset"),
    `each offer is listed (${offers})`,
  );
  const how = await text(".sidebar .usage-reset-offers .usage-login pre");
  expect(
    how.includes("claude") && how.includes("agy"),
    `Claude and Antigravity give their own command (${how})`,
  );
  await screenshot("detail");

  const head = await text(".sidebar .resume-queue-head");
  expect(
    head.includes("↺ reset"),
    `the paused queue says a reset is there (${head})`,
  );
  await clickSel(".sidebar .resume-queue-head");
  await sleep(300);
  const actions = await text(".sidebar .resume-queue-actions button");
  expect(
    actions === "Resume all now | Use a reset…",
    `the open queue offers both ways on (${actions})`,
  );
  await evaluate(
    `document.querySelector(".resume-queue-actions")?.scrollIntoView({block: "center"})`,
  );
  await sleep(200);
  await screenshot("queue");
  expect(
    await clickText(".resume-queue-actions button", "Use a reset"),
    "the queue's Use a reset… opens the confirm step",
  );
  await sleep(300);
  expect(
    (await text(".sidebar .usage-reset-confirm")).length > 0,
    "the confirm step is open",
  );
  await clickText(".usage-reset-actions button", "Keep it");
  await sleep(300);
  expect(
    (await text(".sidebar .usage-reset-confirm")) === "",
    "Keep it closes the confirm step, spending nothing",
  );
  expect(state.codexCredits === 1, "the reset is still there");
  expect(
    await clickText(".usage-reset-offer button", "Use reset"),
    "Codex's reset has Use reset…",
  );
  await sleep(300);
  const confirm = await text(".sidebar .usage-reset-confirm");
  expect(
    confirm.includes("lifts by itself in") && confirm.includes("the last one"),
    `the confirm step says what it saves (${confirm})`,
  );
  expect(
    await evaluate(
      `!document.activeElement?.closest(".usage-reset-confirm")`,
    ),
    "nothing in the confirm step has the focus",
  );
  await evaluate(
    `document.querySelector(".usage-reset-confirm")?.scrollIntoView({block: "center"})`,
  );
  await sleep(200);
  await screenshot("confirm");

  expect(
    await clickText(".usage-reset-actions button", "Use Full reset"),
    "the confirm step spends it",
  );
  await sleep(800);
  const last = await text(".sidebar .usage-reset-last");
  expect(
    last.includes("used just now: limits refilled"),
    `the spend is shown (${last})`,
  );
  const wait = host.listSessions().find((each) => each.id === id)?.wait;
  expect(
    !wait || Date.parse(wait.limit?.resumesAt ?? "") <= Date.now(),
    "the paused session is due now",
  );
  await screenshot("spent");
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
