// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that the overview never hides what the agent said
 * (docs/overview.md, "What the agent said"): a turn that answers, drafts a
 * message for the user to send and ends on a closing line keeps its answer
 * on its card; while that card is below a tall one, a pill says unread
 * words are off screen and scrolls to them; what a wake said stays open
 * while the next turn runs, and reads itself once seen.
 * A throwaway host with the fake driver (no agent, no quota), and a headless
 * Chrome on a profile of its own.
 *
 *   deno run -A scripts/overview-words-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-words-" });

const r = await rig();
r.clock.now = Date.parse("2027-01-01T00:00:00Z");
const id = await r.start("could the check run on their own machine?");
await r.execute({
  kind: "set-session-kind",
  sessionId: id,
  sessionKind: "question",
});
r.driver.emit(
  id,
  claudeEvents.assistant(
    "Half of it fits and half does not.\n\n- **Running it locally** fits: " +
      "nothing leaves the machine.\n- **Publishing by default** does not: " +
      "that needs a reviewer's yes first.\n\nSo the draft asks for the first " +
      "and leaves the second open.",
  ),
);
await r.driver.tool(id, "ask_user_to_send", {
  to: "alice",
  via: "chat",
  message: Array.from(
    { length: 14 },
    (_, n) => `Line ${n + 1} of a long drafted message to send.`,
  ).join("\n\n"),
});
r.finish(id, "The revised draft above is the one waiting for you to send.");
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "overview-words-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-words-chrome-" });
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
const pill = () =>
  evaluate(`(() => {
    const e = document.querySelector(".pane.session .overview .unread-pill");
    return e && getComputedStyle(e).display !== "none" ? e.textContent.trim() : null;
  })()`);
try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 700,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `document.hasFocus = () => globalThis.focusForTest === true;`,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await visit(id);
  const card = await evaluate(`(() => {
    const e = document.querySelector(".answer-card");
    return e && {
      earlier: e.querySelector(".said-before")?.textContent.trim() ?? "",
      text: e.textContent,
    };
  })()`);
  expect(
    !!card && card.earlier.includes("Half of it fits") &&
      card.text.includes("The revised draft above"),
    "the answer's card has what the turn said before its tool call, and its closing line",
  );
  expect(
    (await pill()) === "Unread reply ↓",
    `below a tall card, the pill says so (${await pill()})`,
  );
  // The first-run tip sits over the foot: out of the picture.
  await evaluate(`document.querySelector(".nudge-close")?.click()`);
  await sleep(300);
  await capture("below-the-fold");
  await evaluate(
    `document.querySelector(".pane.session .overview .unread-pill").click()`,
  );
  await sleep(1200);
  expect((await pill()) === null, `scrolled to, the pill goes`);
  await capture("scrolled-to");
  // Seen for a few seconds in a focused page: acknowledged.
  await evaluate(
    `globalThis.focusForTest = true; window.dispatchEvent(new Event("focus"))`,
  );
  await sleep(4000);
  expect(
    (r.host.sessionOverview(id)!.answers?.length ?? 0) === 0,
    "seen, the answer acknowledges itself",
  );
  // A wake says something while the page is unfocused; the next turn starts.
  await evaluate(
    `globalThis.focusForTest = false; window.dispatchEvent(new Event("blur"))`,
  );
  r.finish(id, "A reply came in: they are fine with running it locally.");
  await settle();
  r.driver.emit(id, claudeEvents.assistant("Updating the draft."));
  await settle();
  await sleep(1200);
  const cards = await evaluate(
    `[...document.querySelectorAll(".ov-latest .ov-card.latest:not(.answer-card)")].map((e) =>
      [e.classList.contains("unread"), e.classList.contains("shut"), e.querySelector(".ov-text")?.textContent.trim() ?? ""])`,
  );
  expect(
    cards.some((each: any) =>
      each[0] && !each[1] && each[2].startsWith("A reply came in")
    ),
    `what the wake said stays open, unread, while the next turn runs (${
      JSON.stringify(cards)
    })`,
  );
  expect(
    cards.some((each: any) => each[2] === "Updating the draft."),
    "and the running turn's words so far are there",
  );
  await evaluate(
    `document.querySelector(".ov-card.latest.unread")?.scrollIntoView()`,
  );
  await capture("unread-while-working");
  await evaluate(
    `globalThis.focusForTest = true; window.dispatchEvent(new Event("focus"))`,
  );
  await sleep(4000);
  expect(
    !r.host.sessionOverview(id)!.replies?.some((each) => each.unread),
    "seen, it is read",
  );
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
