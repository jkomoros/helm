// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that a sub-agent's final message, which went to its parent as its
 * report, shows on its overview as a report to that parent (a link to it),
 * not as an answer for the user: no question mark, no "answer" heading, and
 * not listed under Answers, even for a child whose log has a question kind
 * its own agent set before helm refused that. It runs a throwaway host with
 * the fake driver (no agent, no quota) and loads the page in a headless
 * Chrome on a profile of its own.
 *
 *   deno run -A scripts/child-report-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { kindEvent } from "../src/host/kinds.ts";
import { rig, settle } from "../test/bus-rig.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-child-report-" });

const r = await rig();
const parent = await r.start("plan the migration");
const child = await r.spawn(parent, { prompt: "review the plan" });
// As a sub-agent could before helm refused it.
r.store.appendEvent(
  child,
  kindEvent({ type: "agent", kind: "question", issuedBy: `session:${child}` }),
);
await settle();
r.finish(child, "Keep the design; pilot it on one real upgrade first.");
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "child-report-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-child-report-chrome-" });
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
const capture = async (name: string) => {
  if (!shot) return;
  const { data } = await call("Page.captureScreenshot", {});
  const path = `${shot}-${name}.png`;
  await Deno.writeFile(
    path,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  console.log(`screenshot: ${path}`);
};
const visit = async (id: string) => {
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1000);
};
try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await visit(child);
  const card = await evaluate(`(() => {
    const c = document.querySelector(".overview .ov-card.latest");
    if (!c) return null;
    const a = c.querySelector(".reported-to a");
    return {
      label: c.querySelector(".mark-label")?.textContent.trim(),
      answer: c.classList.contains("answer"),
      to: a?.textContent.trim(),
      href: a?.getAttribute("href"),
    };
  })()`);
  expect(
    card?.label === "report" && !card.answer,
    `the latest card is a report (${JSON.stringify(card)})`,
  );
  expect(
    card?.to === "plan the migration" && card.href?.includes(parent),
    "it says which parent it went to, as a link",
  );
  expect(
    await evaluate(
      `!document.querySelector(".overview .question-mark, .session-header .question-mark")`,
    ),
    "no question mark on the child",
  );
  const answers = await evaluate(
    `[...document.querySelectorAll("h2")].some((h) => h.textContent.trim() === "Answers")`,
  );
  expect(!answers, "nothing listed under Answers");
  await capture("child");
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await r.host.stop();
  r.store.close();
  for (const dir of [keyDir, profile]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
