// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that seen means acknowledged: five open answers show as the newest
 * three cards and "+2 earlier answers"; in a focused, visible page, the cards
 * on screen acknowledge themselves after about three seconds (kept on the
 * page, marked seen), and not before; an unfocused page acknowledges none.
 * A throwaway host with the fake driver (no agent, no quota), and a headless
 * Chrome on a profile of its own.
 *
 *   deno run -A scripts/answers-seen-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-answer-" });

const r = await rig();
r.clock.now = Date.parse("2027-01-01T00:00:00Z");
const id = await r.start("question 1?");
r.finish(id, "Answer 1.");
await settle();
for (let n = 2; n <= 5; n++) {
  await r.execute({ kind: "prompt", sessionId: id, text: `question ${n}?` });
  await settle();
  r.finish(id, `Answer ${n}.`);
  await settle();
}
const open = () => r.host.sessionOverview(id)!.answers?.length ?? 0;

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "answer-reply-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-answer-chrome-" });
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
ws.addEventListener("message", (event) => {
  const m = JSON.parse(event.data);
  if (m.method === "Runtime.consoleAPICalled") {
    console.log("page:", m.params.args.map((a: any) => a.value).join(" "));
  }
});
await call("Runtime.enable");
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
    height: 1400,
    deviceScaleFactor: 1,
    mobile: false,
  });
  // Unfocused first: nothing is acknowledged however long it shows.
  // (Headless Chrome always says it has focus: the page asks this instead.)
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `document.hasFocus = () => globalThis.focusForTest === true;`,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await visit(id);
  const cards = () =>
    evaluate(`[...document.querySelectorAll(".answer-card")].map((e) =>
      [e.querySelector(".answer-asked").textContent.trim(), e.classList.contains("seen")])`);
  const shown = await cards();
  expect(
    JSON.stringify(shown.map((each: any) => each[0])) ===
      JSON.stringify(["question 3?", "question 4?", "question 5?"]),
    `the newest three cards only (${JSON.stringify(shown)})`,
  );
  const earlier = await evaluate(
    `document.querySelector(".answers-earlier")?.textContent.trim()`,
  );
  expect(earlier === "+2 earlier answers", `+N earlier line (${earlier})`);
  await capture("five");
  await sleep(4000);
  expect(open() === 5, `an unfocused page acknowledges none (open ${open()})`);
  // Focused: under three seconds, none; after, the three on screen.
  await evaluate(
    `globalThis.focusForTest = true; window.dispatchEvent(new Event("focus"))`,
  );
  await sleep(1500);
  expect(open() === 5, `not before the dwell (open ${open()})`);
  await sleep(2500);
  expect(
    open() === 2,
    `the three shown acknowledge themselves (open ${open()})`,
  );
  const after = await cards();
  expect(
    after.length === 3 && after.every((each: any) => each[1]),
    `their cards stay, marked seen (${JSON.stringify(after)})`,
  );
  // Acknowledged, the newest turn comes back from the host as a reply: the
  // seen card already draws it, so no reply card repeats it.
  await sleep(500);
  const repeated = await evaluate(
    `[...document.querySelectorAll(".ov-card.latest:not(.answer-card) .ov-text")]
      .filter((e) => e.textContent.trim() === "Answer 5.").length`,
  );
  expect(
    repeated === 0,
    `the newest seen answer is drawn once (${repeated} reply cards repeat it)`,
  );
  await capture("seen");
  // The earlier two, once opened, go the same way.
  await evaluate(`document.querySelector(".answers-earlier")?.click()`);
  await sleep(4000);
  expect(open() === 0, `opened earlier ones are seen too (open ${open()})`);
  await capture("all-seen");
  // In Chat: a new answer's message on screen acknowledges it too, with
  // the overview's cards out of the way so only the message can.
  await evaluate(`(() => {
    const style = document.createElement("style");
    style.textContent = ".answer-card { display: none !important; }";
    document.head.append(style);
  })()`);
  await r.execute({ kind: "prompt", sessionId: id, text: "question 6?" });
  await settle();
  r.finish(id, "Answer 6.");
  await settle();
  await evaluate(
    `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Chat").click()`,
  );
  await sleep(1000);
  expect(open() === 1, `a new answer is open (open ${open()})`);
  await sleep(3500);
  expect(open() === 0, `seen in Chat, it acknowledges itself (open ${open()})`);
  await capture("chat");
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
