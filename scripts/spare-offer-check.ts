// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Clicks the spare-quota offer card on the Dreams page: Not now, Don't offer
 * and Offer again must each reach the host, not come back as a parser error
 * toast. It runs a throwaway host in a temporary data directory with a fake
 * provider, one account at 52% of a week that resets in 3.5 hours, and three
 * dreams, and loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/spare-offer-check.ts [screenshot.png]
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
const dataDir = await Deno.makeTempDir({ prefix: "helm-spare-offer-" });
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
  assets: new PageAssets(await buildPage(codeDir), "spare-offer-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-spare-offer-chrome-",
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
const offers = () =>
  host.describe().spareOffers.filter((o) => o.profile === "~/.claude-b");
const toast = () =>
  evaluate(
    `document.querySelector('.toast[role="alert"]')?.textContent.trim() ?? null`,
  );
const click = (label: string) =>
  evaluate(`(() => {
    const card = [...document.querySelectorAll("button")]
      .find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}));
    card?.click();
    return Boolean(card);
  })()`);

try {
  let commands = 0;
  const execute = (command: object) =>
    host.execute(
      { id: `c${++commands}`, issuedBy: "local", ...command } as never,
    );
  await execute({
    kind: "start",
    cwd: app.dir,
    prompt: "hello",
    trustDirectory: true,
    worktree: "earlier",
  });
  for (const [title, size] of [["Fold less", "S"], ["Layering test", "S"]]) {
    await execute({
      kind: "save-dream",
      fields: { title, repo: app.dir, risk: "safe", size },
    });
  }
  expect(offers().length === 1, "claude-b has an offer");

  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/dreams"`);
  await sleep(1000);
  if (shot) {
    const { data } = await call_("Page.captureScreenshot", {});
    await Deno.writeFile(
      shot,
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    console.log(`screenshot: ${shot}`);
  }

  // Both accounts have spare, so Don't offer names the account.
  expect(await click("Don't offer for claude-b"), "Don't offer is there");
  await sleep(800);
  expect((await toast()) === null, `no error toast (${await toast()})`);
  expect(
    host.describe().spareOfferNever.includes("~/.claude-b"),
    "Don't offer holds claude-b",
  );
  expect(await click("Offer again"), "Offer again is there");
  await sleep(800);
  expect((await toast()) === null, `no error toast (${await toast()})`);
  expect(host.describe().spareOfferNever.length === 0, "Offer again clears it");
  await sleep(500);
  expect(await click("Not now"), "Not now is there");
  await sleep(800);
  expect((await toast()) === null, `no error toast (${await toast()})`);
  expect(
    host.describe().spareOffers.length < 2,
    `Not now hides an offer (${host.describe().spareOffers.length} left)`,
  );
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
