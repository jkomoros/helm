// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the Needs you card of a question whose body is a page (a park on
 * `panel-sent`, docs/agent-panels.md step 5): on a phone the card is a few
 * lines and the page opens over it as a sheet, put away without a reload;
 * on a wide screen the page is in the card; the panel has one frame
 * wherever it is drawn, which is given what the last one saved; and a
 * confirmed send answers it, and the card goes. It runs a
 * throwaway host in a temporary data directory with fake providers (no
 * agent, no quota) and loads the page in a headless Chrome on a profile of
 * its own.
 *
 *   deno run -A scripts/panel-question-check.ts [screenshot-dir]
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
const dataDir = await Deno.makeTempDir({ prefix: "helm-panel-question-" });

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
  assets: new PageAssets(await buildPage(codeDir), "panel-question-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-panel-question-chrome-",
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
const snap = async (name: string) => {
  if (!shot) return;
  await Deno.mkdir(shot, { recursive: true });
  const { data } = await call_("Page.captureScreenshot", {});
  const path = join(shot, `${name}.png`);
  await Deno.writeFile(
    path,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  console.log(`screenshot: ${path}`);
};

// A decision page: four options and a "why" box. It counts its own loads
// in what it saves, and gives the count to send, so helm's own drawing of
// what is ready shows how often the page was loaded and that its state
// came back.
const PAGE = `
<style>
  label { display: block; padding: 10px; margin: 6px 0; border: 1px solid
    var(--line); border-radius: 8px; }
  textarea { width: 100%; box-sizing: border-box; min-height: 70px; }
  .shot { height: 180px; border-radius: 8px; margin: 6px 0;
    background: linear-gradient(120deg, var(--accent), var(--raised)); }
</style>
<h3>Which opening shot?</h3>
${
  ["Harbour at dawn", "The empty stage", "Hands on the keys", "Title card"]
    .map((each, index) =>
      `<label><input type="radio" name="pick" value="${index}"> ${each}
       <div class="shot"></div></label>`
    ).join("")
}
<p>Why?</p>
<textarea id="why"></textarea>
<script>
  helm.on("state", (saved) => {
    const loads = (saved?.loads ?? 0) + 1;
    helm.save({ loads });
    helm.send({ pick: 2, loads });
  });
</script>`;

/** The page's own view of the card, read from helm's drawing. */
const card = () =>
  evaluate(`(() => {
    const cards = [...document.querySelectorAll(".panel-question")];
    const card = cards[0];
    if (!card) return null;
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: r.height, width: r.width };
    };
    const frame = card.querySelector("iframe[data-panel]");
    return {
      cards: cards.length,
      frames: document.querySelectorAll("iframe[data-panel]").length,
      text: card.textContent.replace(/\\s+/g, " ").trim(),
      fullScreen: card.classList.contains("panel-fullscreen"),
      frame: box(frame),
      frameShown: !!frame && getComputedStyle(frame).display !== "none",
      send: box(card.querySelector(".open-panel-send")),
      note: box(card.querySelector(".held-note")),
      open: card.querySelector(".panel-question-open")?.textContent.trim(),
      ready: card.querySelector(".kv")?.textContent.replace(/\\s+/g, " ").trim() ?? "",
      plain: [...document.querySelectorAll(".decision-card")]
        .filter((c) => c.textContent.includes("Waiting on you to")).length,
      viewport: innerHeight,
    };
  })()`);
const click = (selector: string) =>
  evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);

try {
  const started = await host.execute({
    id: "c1",
    kind: "start",
    trustDirectory: true,
    cwd: dataDir,
    prompt: "Cut the trailer",
    issuedBy: "local",
  } as never);
  const id = started.sessionId!;
  const title = "Pick the opening shot";
  const opened = await claude.tool(id, "open_panel", { title, html: PAGE });
  expect(!opened.isError, `open_panel is taken (${opened.text})`);
  const panel = /id (\S+)\./.exec(opened.text)![1];
  const parked = await claude.tool(id, "park_until", {
    conditions: [{ kind: "helm", action: "panel-sent", panel }],
    summary: "the opening shot picked, so the cut can go on",
  });
  expect(!parked.isError, `park_until is taken (${parked.text})`);
  claude.emit(id, claudeEvents.assistant("Asked on a page."));
  claude.emit(id, claudeEvents.result("Asked on a page."));
  await sleep(300);

  // A phone.
  await call_("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 780,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1000);
  let at = await card();
  expect(at !== null && at.cards === 1, "phone: the session shows the card");
  expect(at?.plain === 0, "phone: no plain Waiting on you card beside it");
  expect(at?.frames === 0, "phone: no frame until the sheet opens");
  expect(
    at?.text.includes(title) && at?.text.includes("waiting") &&
      at?.text.includes("the opening shot picked"),
    `phone: the card names the panel, the wait and its summary (${at?.text})`,
  );
  expect(at?.open === "Answer", `phone: one button opens it (${at?.open})`);
  expect(at?.note !== null, "phone: the words box is on the card");
  await snap("phone-card");

  await click(".panel-question-open");
  await sleep(1200);
  at = await card();
  expect(
    at?.fullScreen === true && at?.frames === 1,
    "phone: the sheet opens with the frame",
  );
  expect(
    (at?.send?.bottom ?? 9999) <= (at?.viewport ?? 0) &&
      (at?.frame?.height ?? 0) >= 120,
    `phone: Send is on screen under the frame (send ${at?.send?.bottom}, screen ${at?.viewport}, frame ${at?.frame?.height})`,
  );
  expect(
    at?.ready.includes("loads") && at?.ready.includes("1"),
    `phone: the page loaded once (${at?.ready})`,
  );
  await snap("phone-sheet");

  await click(".panel-question-open");
  await sleep(400);
  at = await card();
  expect(
    at?.fullScreen === false && at?.frames === 1 && at?.frameShown === false,
    "phone: put away, the frame is kept, out of sight",
  );
  await click(".panel-question-open");
  await sleep(600);
  at = await card();
  expect(
    at?.fullScreen === true && /loads\D*1$/.test(at?.ready ?? ""),
    `phone: opened again, the page was not loaded again (${at?.ready})`,
  );
  await click(".panel-question-open");

  // The dashboard, still a phone.
  await evaluate(`location.hash = "#/dashboard"`);
  await sleep(800);
  await click(".dash-answer");
  await sleep(600);
  at = await card();
  expect(
    at?.cards === 1 && at?.plain === 0,
    "phone: the dashboard's Needs you holds the card",
  );
  await snap("phone-dashboard");

  // A wide screen: the page is in the card, one frame in each place.
  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1200,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(1200);
  at = await card();
  expect(
    at?.frames === 1 && at?.frameShown === true && at?.fullScreen === false,
    "desktop: the dashboard's card holds the page",
  );
  expect(
    at?.open === "Full screen",
    `desktop: full screen is offered (${at?.open})`,
  );
  await snap("desktop-dashboard");
  const before = Number(/loads\D*(\d+)/.exec(at?.ready ?? "")?.[1] ?? 0);

  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1500);
  at = await card();
  const after = Number(/loads\D*(\d+)/.exec(at?.ready ?? "")?.[1] ?? 0);
  expect(
    at?.cards === 1 && at?.frames === 1 && at?.plain === 0,
    "desktop: the session shows it once",
  );
  expect(
    after === before + 1,
    `desktop: a frame drawn in another place is given what the last saved (${before} then ${after})`,
  );
  await snap("desktop-session");

  // The confirmed send answers it.
  claude.calls = [];
  await evaluate(`(() => {
    const box = document.querySelector(".panel-question .held-note");
    box.value = "the keys, it is the film";
    box.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await click(".panel-question .open-panel-send");
  await sleep(1500);
  const woke = claude.calls.find((c) =>
    c.method === "prompt" && c.id === id
  ) as any;
  expect(
    (woke?.input.text.includes('"pick":2') &&
      woke?.input.text.includes("the keys, it is the film")) ?? false,
    `the agent is given the send and the words (${woke?.input.text})`,
  );
  expect(woke?.input.origin?.kind === "human", "as the human's");
  expect(host.openPanels().length === 0, "the panel is closed");
  claude.emit(id, claudeEvents.assistant("Thanks."));
  claude.emit(id, claudeEvents.result("Thanks."));
  await sleep(800);
  at = await card();
  expect(at === null, "the card is gone");
  const frames = await evaluate(
    `document.querySelectorAll("iframe[data-panel]").length`,
  );
  expect(frames === 0, "and its frame with it");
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
