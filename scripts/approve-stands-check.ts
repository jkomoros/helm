// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that a session's Approve card (`request_approval`) stands across
 * messages about something else: after two unrelated turns it is still on
 * the session's overview and on the dashboard's Needs you, and its Approve
 * still gives the agent "Approved: <act>" and takes it down. It runs a
 * throwaway host in a temporary data directory with fake providers (no
 * agent, no quota) and loads the page in a headless Chrome on a profile of
 * its own.
 *
 *   deno run -A scripts/approve-stands-check.ts [screenshot.png]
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
const dataDir = await Deno.makeTempDir({ prefix: "helm-approve-stands-" });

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
  assets: new PageAssets(await buildPage(codeDir), "approve-stands-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-approve-stands-chrome-",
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
const ACT = "Start the 25-screw plate print";
const cardText = `(() => {
  const card = [...document.querySelectorAll(".decision-card")]
    .find((c) => c.textContent.includes(${JSON.stringify(ACT)}));
  return card ? card.textContent.replace(/\\s+/g, " ").trim() : null;
})()`;

try {
  const started = await host.execute({
    id: "c1",
    kind: "start",
    trustDirectory: true,
    cwd: dataDir,
    prompt: "Prepare the screw plate print",
    issuedBy: "local",
  } as never);
  const id = started.sessionId!;
  const call = await claude.tool(id, "request_approval", {
    act: ACT,
    detail: "Once the bed is clear.",
  });
  expect(!call.isError, `request_approval is taken (${call.text})`);
  claude.emit(id, claudeEvents.assistant("Sliced; waiting on your go."));
  claude.emit(id, claudeEvents.result("Sliced; waiting on your go."));
  await sleep(200);
  let n = 2;
  for (
    const said of [
      "Which slicer profile is that?",
      "Could you add a 3D viewer for it?",
    ]
  ) {
    claude.calls = [];
    await host.execute({
      id: `c${++n}`,
      kind: "prompt",
      sessionId: id,
      text: said,
      issuedBy: "local",
    } as never);
    const told = claude.calls.find((c) => c.method === "prompt") as any;
    expect(
      told?.input.text.includes("still stands in Needs you") ?? false,
      `the agent is told the card still stands after "${said}"`,
    );
    claude.emit(id, claudeEvents.assistant("Answered."));
    claude.emit(id, claudeEvents.result("Answered."));
    await sleep(200);
  }
  expect(
    host.needs().some((need) =>
      need.sessionId === id && need.kind === "approval" && need.title === ACT
    ),
    "Needs you still lists the approval after two unrelated turns",
  );

  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 760,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/dashboard"`);
  await sleep(800);
  expect(
    await evaluate(
      `document.body.textContent.includes(${JSON.stringify(ACT)})`,
    ),
    "the dashboard's Needs you lists the Approve card",
  );
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(800);
  const text = await evaluate(cardText);
  expect(text !== null, "the session's overview shows the Approve card");
  expect(text?.includes("Approve") ?? false, `it has Approve (${text})`);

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
    .find((c) => c.textContent.includes(${JSON.stringify(ACT)}))
    .querySelectorAll("button").forEach((b) => {
      const label = [...b.childNodes].filter((n) => n.nodeType === 3)
        .map((n) => n.textContent).join("").trim();
      if (label === "Approve") b.click();
    })`);
  await sleep(1000);
  const told = claude.calls.find((c) => c.method === "prompt") as any;
  expect(
    told?.input.text.startsWith(`Approved: ${ACT}`) ?? false,
    `Approve gives the agent "Approved: ${ACT}" (${told?.input.text})`,
  );
  claude.emit(id, claudeEvents.assistant("Started the print."));
  claude.emit(id, claudeEvents.result("Started the print."));
  await sleep(500);
  expect(
    !host.needs().some((need) => need.sessionId === id),
    "nothing of it is left in Needs you",
  );
  expect((await evaluate(cardText)) === null, "the card is gone");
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
