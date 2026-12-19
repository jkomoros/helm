// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks numbered clips: two passages of the agent's added to the message
 * show as chips 1 and 2; a bare Add to message from the comment box, and a
 * click on a chip's number, put "re [N]: " at the composer's cursor; the
 * agent is sent the passages numbered alike; the chat shows them numbered.
 * It runs a throwaway host with the fake driver (no agent, no quota) and
 * loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/numbered-clips-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-clips-" });

const r = await rig();
const id = await r.start("Plan the release.");
r.finish(
  id,
  "We could ship the migration on Friday. The rollback script is untested.",
);
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "numbered-clips-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-clips-chrome-" });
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
// Selects `words` in the agent's message, as a user's drag would.
const select = (words: string) =>
  evaluate(`(() => {
    const spans = [...document.querySelectorAll(".overview [data-comment-on], helm-transcript [data-quote-seq]")]
      .filter((each) => each.getClientRects().length > 0);
    for (const span of spans) {
      const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const at = node.data.indexOf(${JSON.stringify(words)});
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + ${words.length});
        const sel = document.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        // A headless page without focus may not say so itself.
        document.dispatchEvent(new Event("selectionchange"));
        return true;
      }
    }
    return false;
  })()`);
const clickIn = (scope: string, label: string) =>
  evaluate(`[...document.querySelectorAll(${JSON.stringify(`${scope} button`)})]
    .find((b) => b.textContent.trim() === ${JSON.stringify(label)})
    ?.click()`);
const composer = `document.querySelector(".composer textarea")`;

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1000,
    height: 700,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1000);
  // No first-run tip over the chips.
  await evaluate(`document.querySelector(".nudge-close")?.click()`);

  expect(await select("ship the migration on Friday"), "selects passage 1");
  await sleep(300);
  await clickIn(".comment-pop", "Add to message");
  await sleep(300);
  expect(
    (await evaluate(`${composer}.value`)) === "",
    "plain Add to message leaves the composer alone",
  );

  expect(await select("rollback script is untested"), "selects passage 2");
  await sleep(300);
  await clickIn(".comment-pop", "Comment");
  await sleep(300);
  await clickIn(".comment-pop.box", "Add to message");
  await sleep(400);
  const chips = await evaluate(
    `[...document.querySelectorAll(".quote-chip .chip-number")]
    .map((b) => b.textContent.trim())`,
  );
  expect(JSON.stringify(chips) === '["1","2"]', `chips numbered (${chips})`);
  const afterComment = await evaluate(`({
    value: ${composer}.value,
    focused: document.activeElement === ${composer},
    at: ${composer}.selectionStart,
  })`);
  expect(
    afterComment.value === "re [2]: " && afterComment.focused &&
      afterComment.at === 8,
    `a bare comment puts re [2] in, focused (${JSON.stringify(afterComment)})`,
  );

  await evaluate(`(() => {
    const box = ${composer};
    box.setRangeText("Write the rollback test first.", box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await evaluate(`document.querySelector(".quote-chip .chip-number").click()`);
  await sleep(300);
  await evaluate(`(() => {
    const box = ${composer};
    box.setRangeText("Fine, if the test passes.", box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(200);
  const typed = await evaluate(`${composer}.value`);
  expect(
    typed ===
      "re [2]: Write the rollback test first.\nre [1]: Fine, if the test passes.",
    `a chip's number puts re [1] in on a new line (${JSON.stringify(typed)})`,
  );
  await capture("composer");

  await evaluate(`document.querySelector(".composer button.primary").click()`);
  await sleep(1000);
  await settle();
  const input = (r.driver.calls.findLast((c) => c.method === "prompt") as {
    input: { text: string };
  }).input.text;
  console.log("--- sent to the agent ---\n" + input + "\n---");
  expect(
    input.includes("Passage [1], your words") &&
      input.includes("Passage [2], your words") &&
      input.includes("re [1]: Fine"),
    "the agent gets the passages numbered as the chips",
  );
  const shown = await evaluate(
    `[...document.querySelectorAll(".sent-comments .sent-number")]
    .map((s) => s.textContent)`,
  );
  expect(
    JSON.stringify(shown) === '["[1]","[2]"]',
    `the chat shows them numbered (${shown})`,
  );
  // The chat, where the sent message shows its passages.
  await evaluate(`[...document.querySelectorAll("button, a")]
    .find((b) => b.textContent.trim() === "Chat")?.click()`);
  await sleep(600);
  await capture("sent");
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
