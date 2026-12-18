// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Shows the red CI card in its three states (docs/red-ci.md, "Who's on
 * it"): no one on it, one of the user's sessions on it, someone else on it.
 * It runs a throwaway host in a temporary data directory with fake providers
 * and a fake gh (no agent, no quota, no GitHub), and loads the page in a
 * headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/red-ci-check.ts [screenshot-prefix]
 *
 * Writes <prefix>-none.png, -session.png and -person.png. Chrome is
 * $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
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
const dataDir = await Deno.makeTempDir({ prefix: "helm-red-ci-" });
const root = join(dataDir, "app");
const tree = join(dataDir, "app-feature");
await Deno.mkdir(root);
await Deno.mkdir(tree);

// What the fake gh says: main red since ten minutes ago, and the open PRs.
const since = new Date(Date.now() - 10 * 60_000).toISOString();
const before = new Date(Date.now() - 60 * 60_000).toISOString();
const runs = [
  {
    databaseId: 2,
    workflowName: "lint",
    headSha: "abc1234def",
    status: "completed",
    conclusion: "failure",
    createdAt: since,
    url: "https://github.com/acme/app/actions/runs/2",
  },
  {
    databaseId: 1,
    workflowName: "lint",
    headSha: "0000000",
    status: "completed",
    conclusion: "success",
    createdAt: before,
    url: "https://github.com/acme/app/actions/runs/1",
  },
];
let prs: unknown[] = [];
const pr = (number: number, title: string, login: string) => {
  const at = new Date().toISOString();
  return {
    number,
    title,
    body: "",
    headRefName: `branch-${number}`,
    headRefOid: `head-${number}`,
    createdAt: at,
    updatedAt: at,
    url: `https://github.com/acme/app/pull/${number}`,
    author: { login },
  };
};
const ok = (stdout: string) =>
  Promise.resolve({ ok: true, stdout, stderr: "" });
const fake: Runner = (program, args) => {
  if (program === "git" && args[0] === "remote") {
    return ok("git@github.com:acme/app.git\n");
  }
  if (program !== "gh") {
    return Promise.resolve({ ok: false, stdout: "", stderr: "not here" });
  }
  if (args[0] === "repo") return ok("main\n");
  if (args[0] === "api") return ok("");
  if (args[0] === "pr" && args[1] === "list") return ok(JSON.stringify(prs));
  if (args[0] === "run") return ok(JSON.stringify(runs));
  return Promise.resolve({ ok: false, stdout: "", stderr: "not faked" });
};

const driver = new FakeDriver("claude");
const store = new Store(join(dataDir, "helm.db"));
const host = new AgentHost({
  store,
  drivers: [driver],
  run: fake,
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
    redCi: { enabled: true, pollMinutes: 60, off: [] },
  },
  resolveRepo: () => ({ repoRoot: root, externalGitDir: null }),
});
await host.start();
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "red-ci-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-red-ci-chrome-" });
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
/** The red CI card or line the sidebar shows, and the tab's title. */
const seen = `(() => {
  const card = document.querySelector(".update.red-ci, .red-ci-line");
  return {
    kind: card?.classList.contains("red-ci-owned") ? "owned"
      : card?.classList.contains("update") ? "red" : card ? "line" : null,
    text: card?.textContent.replace(/\\s+/g, " ").trim() ?? "",
    buttons: [...(card?.querySelectorAll("button") ?? [])]
      .map((b) => b.textContent.trim() || b.getAttribute("aria-label")),
    title: document.title,
  };
})()`;
async function shoot(name: string): Promise<void> {
  if (!prefix) return;
  const { data } = await call("Page.captureScreenshot", {
    clip: { x: 0, y: 0, width: 420, height: 260, scale: 1 },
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
  const start = (title: string) =>
    host.execute({
      id: `start-${title}`,
      kind: "start",
      cwd: tree,
      prompt: "work",
      title,
      trustDirectory: true,
      issuedBy: "local",
    } as never);
  const merger = await start("Weaver bridge hiding");
  const mergerId = (merger.result as { sessionId: string }).sessionId;
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/"`);

  // 1. No one on it: the card of v1, waiting on the user.
  await host.redCiWatch.tick();
  await sleep(600);
  let now = await evaluate(seen);
  expect(
    now.kind === "red" && now.text.includes("no one on it yet") &&
      now.buttons.includes("Fix it"),
    `no one on it: a Fix it card (${JSON.stringify(now)})`,
  );
  await shoot("none");

  // 2. One of the user's sessions opened a fix PR: a quiet line to it.
  driver.emit(
    mergerId,
    claudeEvents.assistant(
      "Opened the fix: https://github.com/acme/app/pull/12",
    ),
  );
  prs = [pr(12, "Fix lint after the rename", "alice")];
  await sleep(300);
  await host.redCiWatch.tick();
  await sleep(600);
  now = await evaluate(seen);
  expect(
    now.kind === "owned" &&
      now.text.includes("Weaver bridge hiding is on it (PR #12)") &&
      now.buttons.length === 0,
    `a session on it: a quiet line, nothing to press (${JSON.stringify(now)})`,
  );
  await shoot("session");

  // 3. Someone else's revert: a quiet line to their PR, Fix anyway in a menu.
  prs = [pr(14, "Fix CI", "bob")];
  await host.redCiWatch.tick();
  await sleep(600);
  now = await evaluate(seen);
  expect(
    now.kind === "owned" && now.text.includes("bob is on it (PR #14)") &&
      now.buttons.length === 1,
    `someone else on it: a quiet line and a menu (${JSON.stringify(now)})`,
  );
  await evaluate(`document.querySelector(".red-ci-owned .row-more").click()`);
  await sleep(400);
  const items = await evaluate(
    `[...document.querySelectorAll("helm-context-menu [role=menuitem]")]
      .map((item) => item.textContent.trim())`,
  );
  expect(
    items.includes("Fix anyway"),
    `its menu offers Fix anyway (${JSON.stringify(items)})`,
  );
  await shoot("person");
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
