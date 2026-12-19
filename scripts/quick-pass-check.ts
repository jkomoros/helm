// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks a quick pass end to end in the page (docs/quick-pass.md): the
 * dialog starts one, the strip counts down, a session that comes to need the
 * user mid-pass is held back and counted, a session answered once is locked,
 * and time's up shows its card, over a reload too, until Keep going (after
 * "Sure?") or Done. It runs a throwaway host with the fake driver (no agent,
 * no quota) and loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/quick-pass-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-quick-pass-" });

const r = await rig();
const asking: string[] = [];
for (const prompt of ["fix the login", "tidy the docs", "plan the release"]) {
  const id = await r.start(prompt);
  await settle();
  r.finish(id, `Done a first cut of "${prompt}".\n\nShall I go on?`);
  await settle();
  asking.push(id);
}

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "quick-pass-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-quick-pass-chrome-" });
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
const click = (selector: string) =>
  evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);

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
const rows = () =>
  evaluate(`[...document.querySelectorAll(".sidebar .needs-you a.needs-item")]
    .map((a) => ({
      href: a.getAttribute("href"),
      passed: a.classList.contains("passed"),
      text: a.textContent.replace(/\\s+/g, " ").trim(),
    }))`);
const text = (selector: string) =>
  evaluate(
    `document.querySelector(${
      JSON.stringify(selector)
    })?.textContent.replace(/\\s+/g, " ").trim() ?? null`,
  );
/** Moves the pass's end to `ms` from now, as if time had passed. */
const endIn = (ms: number) =>
  evaluate(`(() => {
    const pass = JSON.parse(localStorage.getItem("helm.quick-pass"));
    pass.endsAt = Date.now() + ${ms};
    localStorage.setItem("helm.quick-pass", JSON.stringify(pass));
  })()`);

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1200,
    height: 800,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(2500);
  expect((await rows()).length === 3, "three sessions in Needs you");

  // ⇧Q opens the dialog.
  await call("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Q",
    code: "KeyQ",
    text: "Q",
    modifiers: 8,
  });
  await sleep(400);
  expect(
    await evaluate(`!!document.querySelector(".quick-pass-sheet")`),
    "⇧Q opens the quick pass dialog",
  );
  expect(
    await evaluate(
      `document.querySelector('.quick-pass-sheet input[name="minutes"]:checked')?.value === "5"`,
    ),
    "5 minutes by default",
  );
  await capture("dialog");
  await click(".quick-pass-sheet button.primary");
  await sleep(1500);
  const strip = await text(".sidebar .quick-pass-strip");
  expect(
    /Quick pass\s*[45]:\d\d/.test(strip ?? ""),
    `the strip counts down (${strip})`,
  );

  // A new ask mid-pass is held back, and counted.
  const late = await r.start("look at the flaky test");
  await settle();
  r.finish(late, "Found it.\n\nShall I fix it?");
  await settle();
  await sleep(9500); // past the page's needs grace
  const frozen = await rows();
  expect(
    frozen.length === 3 && !frozen.some((row: any) => row.href.includes(late)),
    `the new ask is not listed (${frozen.length})`,
  );
  expect(
    /1 new, after this pass/.test(await text(".quick-pass-held") ?? ""),
    "it is counted: 1 new, after this pass",
  );

  // Answer one session from its composer; it asks again; it is locked.
  const first = asking[0];
  await evaluate(`location.hash = "#/s/${first}"`);
  await sleep(1000);
  await evaluate(`(() => {
    const box = document.querySelector(".pane.session .composer textarea");
    box.value = "Yes, go on.";
    box.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await click(".pane.session .composer button.primary");
  await sleep(1000);
  r.finish(first, "Next part done.\n\nAnd the tests too?");
  await settle();
  await sleep(9500); // past the page's needs grace
  const locked = (await rows()).find((row: any) => row.href.includes(first));
  expect(
    locked?.passed && /Answered this pass/.test(locked.text),
    `the answered session says "Answered this pass" (${locked?.text})`,
  );
  expect(
    await evaluate(
      `document.querySelector(".pane.session .composer")?.inert === true`,
    ),
    "its composer is inert",
  );
  expect(
    /Answered this pass/.test(await text(".quick-pass-answered") ?? ""),
    "its pane says so",
  );
  expect(
    /1 of 3 answered/.test(await text(".sidebar .quick-pass-strip") ?? ""),
    "the strip counts 1 of 3 answered",
  );
  await capture("countdown");

  // A prompt sent anyway (as a key or another button would) is refused.
  const before = r.kinds(first).filter((kind) => kind === "helm.prompt").length;
  await evaluate(`(() => {
    const composer = document.querySelector(".pane.session .composer");
    composer.inert = false;
    const box = composer.querySelector("textarea");
    box.value = "One more thing";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    composer.querySelector("button.primary").click();
  })()`);
  await sleep(800);
  expect(
    r.kinds(first).filter((kind) => kind === "helm.prompt").length === before,
    `nothing more reached it (${r.kinds(first).slice(-4)})`,
  );

  // Time's up: the card, over a dimmed, inert page.
  await endIn(-1000);
  await call("Page.reload", {});
  await sleep(2500);
  expect(
    /Time's up/.test(await text(".quick-pass-card") ?? ""),
    "time's up shows its card after a reload",
  );
  expect(
    /answered 1 of 3/.test(await text(".quick-pass-card") ?? ""),
    `with the tally (${await text(".quick-pass-card")})`,
  );
  expect(
    await evaluate(`document.querySelector(".app")?.inert === true`),
    "the page behind is inert",
  );
  await capture("times-up");
  await click(".quick-pass-card button.plain"); // Keep going
  await sleep(300);
  expect(
    /Sure\? \+5 minutes/.test(await text(".quick-pass-card") ?? ""),
    "Keep going asks first",
  );
  await capture("keep-going");
  await click(".quick-pass-card button.primary"); // Yes
  await sleep(1200);
  expect(
    await evaluate(`!document.querySelector(".quick-pass-card")`),
    "a confirmed Keep going takes the card away",
  );
  const extended = await text(".sidebar .quick-pass-strip");
  expect(
    /Quick pass\s*[45]:\d\d/.test(extended ?? ""),
    `with 5 more minutes (${extended})`,
  );

  // Time's up again, live this time; Done ends the pass.
  await endIn(1500);
  await call("Page.reload", {});
  await sleep(4500);
  expect(
    await evaluate(`!!document.querySelector(".quick-pass-card")`),
    "the strip's countdown brings the card on time",
  );
  await click(".quick-pass-card button.primary"); // Done
  await sleep(800);
  expect(
    await evaluate(
      `!document.querySelector(".quick-pass-card") && localStorage.getItem("helm.quick-pass") === null`,
    ),
    "Done ends the pass",
  );
  const after = await rows();
  expect(
    after.some((row: any) => row.href.includes(late)) &&
      !after.some((row: any) => row.passed),
    "the held-back ask shows, and nothing is locked",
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
