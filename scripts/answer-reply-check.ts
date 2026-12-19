// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks two cards of the overview: a turn that marked its final message a
 * pitch shows the pitch (Approve, Push back) and no answer card, even when a
 * message came in after its last tool call; and an answer that ends on a
 * question has a box to answer it in place, whose send takes the card off.
 * It runs a throwaway host with the fake driver (no agent, no quota) and
 * loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/answer-reply-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { rig, settle } from "../test/bus-rig.ts";
import { claudeEvents } from "../test/fake-driver.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-answer-" });

const r = await rig();
// Past ANSWERS_ACCUMULATE_SINCE: answers accumulate.
r.clock.now = Date.parse("2027-01-01T00:00:00Z");
// A pitch, with a child's report queued after the turn's last tool call.
const pitched = await r.start("how should this flow have worked?");
await r.driver.tool(pitched, "mark_message", { label: "pitch" });
r.driver.emit(pitched, claudeEvents.toolResult("toolu_9", "ok"));
await r.execute({ kind: "prompt", sessionId: pitched, text: "a report" });
r.finish(pitched, "**The problem.** It fumbled.\n\nWant me to build it?");
r.finish(pitched, "Archived the child.");
// A plain answer that ends on a question.
const asked = await r.start("is the deploy out?");
r.finish(asked, "It went out at noon.\n\nShall I tell the team?");
// Asked last: its "Asks you" card has the box, and the answer card none.
const latest = await r.start("is the build green?");
r.finish(latest, "It is.\n\nShall I merge?");
// A watcher's wake has passed the answer: its own card has the box.
r.finish(asked, "A watcher woke.");
await settle();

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
const cards = () =>
  evaluate(`[...document.querySelectorAll(".ov-card")].map((c) => ({
    cls: c.className,
    label: c.querySelector(".mark-label")?.textContent.trim(),
    buttons: [...c.querySelectorAll("button")].map((b) => b.textContent.trim()),
    box: !!c.querySelector("textarea.decision-box"),
  }))`);

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);

  await visit(pitched);
  const one = await cards();
  const pitch = one.find((c: any) => /pitch/i.test(c.label ?? ""));
  expect(!!pitch, `a pitch card (${JSON.stringify(one)})`);
  expect(
    !!pitch?.buttons.some((b: string) => b.startsWith("Approve")) &&
      !!pitch?.buttons.some((b: string) => b.startsWith("Push back")),
    "with Approve and Push back",
  );
  expect(
    !one.some((c: any) => c.cls.includes("answer-card")),
    "and no answer card",
  );
  await capture("pitch");

  await visit(latest);
  const three = await cards();
  expect(
    three.find((c: any) => c.cls.includes("answer-card"))?.box === false,
    `beside an "Asks you" card the answer card has no box of its own (${
      JSON.stringify(three)
    })`,
  );

  await visit(asked);
  const two = await cards();
  const answer = two.find((c: any) => c.cls.includes("answer-card"));
  expect(!!answer, `an answer card (${JSON.stringify(two)})`);
  expect(answer?.box === true, "with a box to answer its question");
  await capture("answer");
  await evaluate(`(() => {
    const c = document.querySelector(".answer-card");
    const box = c.querySelector("textarea.decision-box");
    box.value = "Yes, tell them.";
    [...c.querySelectorAll("button")].find((b) =>
      b.textContent.trim() === "Answer"
    ).click();
  })()`);
  await sleep(800);
  const said = r.store.eventsOfKinds(asked, ["helm.prompt"], 0).at(-1);
  expect(
    (said?.native as any)?.text === "Yes, tell them.",
    "Answer sends the words as the user's message",
  );
  r.finish(asked, "Told them.");
  await settle();
  await sleep(800);
  const after = await evaluate(
    `[...document.querySelectorAll(".answer-card .answer-asked")]
      .map((e) => e.textContent.trim())`,
  );
  expect(
    JSON.stringify(after) === JSON.stringify(["Yes, tell them."]),
    `the old answer card goes; the reply's answer replaces it (${
      JSON.stringify(after)
    })`,
  );
  await capture("answered");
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
