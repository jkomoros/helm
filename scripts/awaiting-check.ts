// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks "Waiting on others": two drafts marked Sent list in the sidebar's
 * folded group under Needs you, not counted as Needs you; unfolded, each row
 * says who, how, from which session, and the first line; Pass to agent sends
 * the reply and takes the row off; ⌘J finds the other by its recipient's
 * name. A throwaway host with the fake driver (no agent, no quota) and a
 * headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/awaiting-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { rig, settle } from "../test/bus-rig.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-awaiting-" });

const r = await rig();
async function sent(prompt: string, to: string, message: string) {
  const id = await r.start(prompt);
  const outcome = await r.driver.tool(id, "ask_user_to_send", {
    to,
    via: "chat",
    message,
  });
  if (outcome.isError) throw new Error(outcome.text);
  r.finish(id, `A message to ${to} waits for you to send.`);
  await settle();
  await r.execute({ kind: "set-read", sessionId: id, state: "done" });
  return id;
}
const auth = await sent(
  "auth broker rollout",
  "William",
  "**Can you apply the auth-broker change?**\n\nhttps://x.test/pr/12",
);
const docs = await sent(
  "docs site refresh",
  "Ian",
  "Could you review the new docs landing page? https://x.test/pr/14",
);

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "awaiting-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-send-chrome-" });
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
try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 800,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  const head = await evaluate(`(() => {
    const b = document.querySelector(".awaiting .awaiting-head");
    return { text: b?.textContent.replace(/\\s+/g, " ").trim(),
      needs: !!document.querySelector(".needs-you:not(.answers)") };
  })()`);
  expect(
    head.text === "▸ Waiting on others (2)",
    `the folded group (${JSON.stringify(head)})`,
  );
  expect(!head.needs, "nothing in Needs you");
  await capture("folded");
  await evaluate(`document.querySelector(".awaiting .awaiting-head").click()`);
  await sleep(300);
  const rows = await evaluate(`[...document.querySelectorAll(".awaiting-row")]
    .map((li) => ({
      who: li.querySelector(".awaiting-who").textContent.replace(/\\s+/g, " ").trim(),
      session: li.querySelector(".awaiting-session").getAttribute("href"),
      line: li.querySelector(".awaiting-line").textContent.trim(),
    }))`);
  expect(rows.length === 2, `two rows (${JSON.stringify(rows)})`);
  // The fake clock gives both one time: found by name, not by order.
  const ian = rows.find((row: any) => row.who.startsWith("Ian"));
  const william = rows.find((row: any) => row.who.startsWith("William"));
  expect(
    !!ian?.who.startsWith("Ian · chat · sent") &&
      ian?.session === `#/s/${docs}`,
    "who, how, when and the session",
  );
  expect(
    william?.line === "Can you apply the auth-broker change?",
    "the first line, without marks",
  );
  await capture("open");

  // Pass a reply to William from the sidebar.
  await evaluate(`(() => {
    const li = [...document.querySelectorAll(".awaiting-row")]
      .find((li) => li.textContent.includes("William"));
    li.querySelector("textarea").value = "Applied, all good.";
    [...li.querySelectorAll("button")].find((b) => b.textContent.includes("Pass to agent")).click();
  })()`);
  await sleep(800);
  const given = r.driver.calls.findLast((c) =>
    c.method === "prompt" && c.id === auth
  ) as any;
  expect(
    !!given?.input?.text?.includes("William replied on chat:") &&
      given.input.text.includes("Applied, all good."),
    "the reply went to the session as the user's message",
  );
  const left = await evaluate(
    `document.querySelector(".awaiting .awaiting-head")?.textContent.replace(/\\s+/g, " ").trim()`,
  );
  expect(left === "▾ Waiting on others (1)", `one left (${left})`);

  // ⌘J: typing Ian's name offers his reply to the docs session first.
  await evaluate(`document.dispatchEvent(new KeyboardEvent("keydown",
    { key: "j", code: "KeyJ", metaKey: true, bubbles: true }))`);
  await sleep(300);
  await evaluate(`(() => {
    const box = document.querySelector("quick-route textarea, .quick-route textarea");
    box.value = "ian says the landing page looks great";
    box.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(500);
  const first = await evaluate(
    `document.querySelector(".quick-route-what, quick-route li")?.textContent.replace(/\\s+/g, " ").trim()`,
  );
  expect(
    !!first?.startsWith("Ian's reply to"),
    `⌘J offers Ian's reply first (${first})`,
  );
  await capture("route");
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
