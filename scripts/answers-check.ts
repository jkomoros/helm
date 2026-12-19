// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that answers accumulate on the overview: each message answered has
 * its own card, oldest first, Got it a primary button with its key (`a`,
 * the oldest card), Got all over two or more, the flagged one in Needs
 * you, and the pager through past answers once all are acknowledged. It runs a throwaway host with the fake driver (no agent, no quota)
 * and loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/answers-check.ts [screenshot-prefix]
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
// Past ANSWERS_ACCUMULATE_SINCE: answers accumulate.
r.clock.now = Date.parse("2027-01-01T00:00:00Z");
const id = await r.start("why is main red?");
// Asked again before the first answer was read: both stay.
r.finish(id, "A flaky test in the bus suite; it passes on a rerun.");
await settle();
await r.execute({
  kind: "prompt",
  sessionId: id,
  text: "and is the deploy out?",
  flagged: true,
});
await settle();
r.finish(id, "Yes, it went out at noon.");
await r.execute({ kind: "prompt", sessionId: id, text: "who reviewed it?" });
await settle();
r.finish(id, "alice did.");
r.finish(id, "A watcher woke.");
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
try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await visit(id);
  const asked = () =>
    evaluate(
      `[...document.querySelectorAll(".answer-card:not(.seen) .answer-asked")]
      .map((e) => e.textContent.trim())`,
    );
  const first = await asked();
  expect(
    JSON.stringify(first) === JSON.stringify([
      "why is main red?",
      "and is the deploy out?",
      "who reviewed it?",
    ]),
    `three answer cards, oldest first (${JSON.stringify(first)})`,
  );
  const ack = await evaluate(`(() => {
    const b = document.querySelector(".answer-card .answer-ack");
    return { primary: b.classList.contains("primary"), key: !!b.querySelector("kbd") };
  })()`);
  expect(ack.primary && ack.key, "Got it is a primary button with its key");
  expect(
    await evaluate(`!!document.querySelector(".answers-ack-all")`),
    "Got all shows over two or more",
  );
  const needs = await evaluate(
    `[...document.querySelectorAll(".needs-item .needs")].map((e) => e.textContent.trim())`,
  );
  expect(
    needs.includes("answer ready"),
    `Needs you lists the flagged one (${JSON.stringify(needs)})`,
  );
  console.log(
    JSON.stringify(
      await evaluate(
        `[...document.querySelector(".answer-card > header").children].map((e) => [e.className, Math.round(e.getBoundingClientRect().width), getComputedStyle(e).flex, getComputedStyle(e).marginLeft])`,
      ),
    ),
  );
  console.log(
    JSON.stringify(
      await evaluate(
        `[...document.querySelector(".answer-card .answer-fold").children].map((e) => [e.className, Math.round(e.getBoundingClientRect().width), e.scrollWidth])`,
      ),
    ),
  );
  console.log(
    JSON.stringify(
      await evaluate(
        `(() => { const h = document.querySelector(".answer-card > header"); const s = getComputedStyle(h); return [h.getBoundingClientRect().width, s.display, s.justifyContent, s.gridTemplateColumns, s.flexWrap]; })()`,
      ),
    ),
  );
  await capture("three");
  // The key acknowledges the oldest alone.
  await evaluate(`document.activeElement?.blur()`);
  await call("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "a",
    text: "a",
  });
  await call("Input.dispatchKeyEvent", { type: "keyUp", key: "a" });
  await sleep(800);
  const second = await asked();
  expect(
    JSON.stringify(second) ===
      JSON.stringify(["and is the deploy out?", "who reviewed it?"]),
    `a acknowledges the oldest alone (${JSON.stringify(second)})`,
  );
  await capture("two");
  await evaluate(`document.querySelector(".answers-ack-all").click()`);
  await sleep(800);
  expect((await asked()).length === 0, "Got all takes off the rest");
  await capture("none");
  // Every answer acknowledged: the past ones are still a tap away.
  const past = await evaluate(
    `document.querySelector(".answers-past")?.textContent.trim()`,
  );
  expect(past === "Past answers (3)", `Past answers shows (${past})`);
  await evaluate(`document.querySelector(".answers-past").click()`);
  await sleep(800);
  const shown = () =>
    evaluate(`(() => {
      const c = document.querySelector(".answer-history");
      return {
        place: c?.querySelector(".answer-history-place")?.textContent.trim(),
        asked: c?.querySelector(".answer-history-asked .ov-text")?.textContent.trim(),
      };
    })()`);
  const newest = await shown();
  expect(
    newest.place === "3 of 3" && newest.asked === "who reviewed it?",
    `the pager opens on the newest (${JSON.stringify(newest)})`,
  );
  await capture("past-newest");
  for (let i = 0; i < 2; i++) {
    await evaluate(
      `document.querySelector('.answer-history [aria-label="Older answer"]').click()`,
    );
    await sleep(500);
  }
  const oldest = await shown();
  expect(
    oldest.place === "1 of 3" && oldest.asked === "why is main red?",
    `‹ pages back to the first (${JSON.stringify(oldest)})`,
  );
  await capture("past-first");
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
