// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks "Allow to land" on a session's pull request rows: with an Approve
 * card standing for one merge, the row's button approves that card alone;
 * on a row with no card it tells the agent "Approved: merge PR <repo>#<n>"
 * and the row then says "allowed to land", with Take back. The pull
 * requests come from a stand-in for `gh`. It runs a throwaway
 * host in a temporary data directory with fake providers (no agent, no
 * quota) and loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/land-allow-check.ts [screenshot.png]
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
import { PullFinder, type Runner } from "../src/host/pulls.ts";

const raw = (number: number) => ({
  number,
  title: `Change ${number}`,
  url: `https://github.com/acme/app/pull/${number}`,
  headRefName: "feature",
  state: "OPEN",
  isDraft: false,
  statusCheckRollup: [],
  updatedAt: "2026-01-01T00:00:00Z",
});
const run: Runner = (program, args) => {
  const reply = (stdout: string) =>
    Promise.resolve({ ok: true, stdout, stderr: "" });
  if (program === "git") {
    return reply(args.includes("origin/HEAD") ? "origin/main" : "feature");
  }
  if (args[0] === "pr" && args[1] === "list") {
    return reply(JSON.stringify([raw(12), raw(13)]));
  }
  return Promise.resolve({ ok: false, stdout: "", stderr: "not faked" });
};

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-land-allow-" });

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
  pulls: new PullFinder(run),
});
await host.start();
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "land-allow-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-land-allow-chrome-",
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
const rowText = (n: number) =>
  `(() => {
  const row = [...document.querySelectorAll(".pulls .pull")]
    .find((li) => li.textContent.includes("#${n}"));
  return row ? row.textContent.replace(/\\s+/g, " ").trim() : null;
})()`;
const click = (n: number, label: string) =>
  evaluate(`[...document.querySelectorAll(".pulls .pull")]
    .find((li) => li.textContent.includes("#${n}"))
    ?.querySelectorAll("button").forEach((b) => {
      if (b.textContent.trim() === ${JSON.stringify(label)}) b.click();
    })`);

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
  const call = await claude.tool(id, "request_approval", { act: A });
  expect(!call.isError, "request_approval is taken");
  claude.emit(id, claudeEvents.assistant("#12 waits on your go."));
  claude.emit(id, claudeEvents.result("#12 waits on your go."));
  await sleep(200);

  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1300,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1500);
  const row12 = await evaluate(rowText(12));
  expect(
    row12?.includes("Allow to land") ?? false,
    `the row of #12 offers Allow to land (${row12})`,
  );

  claude.calls = [];
  await click(12, "Allow to land");
  await sleep(800);
  let told = claude.calls.find((c) => c.method === "prompt") as any;
  expect(
    told?.input.text.startsWith(`Approved: ${A}`) ?? false,
    `it approves #12's card (${told?.input.text})`,
  );
  claude.emit(id, claudeEvents.assistant("Merging #12."));
  claude.emit(id, claudeEvents.result("Merging #12."));
  await sleep(600);
  expect(
    !host.needs().some((need) => need.sessionId === id),
    "the card is answered",
  );

  claude.calls = [];
  await click(13, "Allow to land");
  await sleep(800);
  told = claude.calls.find((c) => c.method === "prompt") as any;
  expect(
    told?.input.text === "Approved: merge PR acme/app#13",
    `with no card, the agent is told (${told?.input.text})`,
  );
  claude.emit(id, claudeEvents.assistant("Will merge #13."));
  claude.emit(id, claudeEvents.result("Will merge #13."));
  await sleep(800);
  const row13 = await evaluate(rowText(13));
  expect(
    (row13?.includes("allowed to land") && row13.includes("Take back")) ??
      false,
    `the row of #13 says allowed to land, with Take back (${row13})`,
  );
  if (shot) {
    const { data } = await call_("Page.captureScreenshot", {});
    await Deno.writeFile(
      shot,
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    console.log(`screenshot: ${shot}`);
  }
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
