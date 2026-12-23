// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the Needs you card of a question whose body is a page (a park on
 * `panel-sent`, docs/agent-panels.md step 5): on a phone the card is a few
 * lines and the page opens over it as a sheet, put away without a reload;
 * on a wide screen the page is in the card; the panel has one frame
 * wherever it is drawn, which is given what the last one saved; and a
 * confirmed send answers it, and the card goes. Then the one Send
 * (docs/agent-panels.md step 10), with real presses of the mouse: a page
 * built of the kit's parts is answered by one click of helm's own button,
 * at a phone's and a desktop's width; an incomplete answer cannot be sent;
 * a page that changes its answer as Send is pressed sends nothing; and an
 * older page's own button sends nothing, and still works; and require=
 * (names apart by commas or spaces) turns Send on once each named part,
 * choices, checklist or rank, holds a value, naming only those still empty. It runs a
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
      ready: card.querySelector(".offer-lines")?.textContent.replace(/\\s+/g, " ").trim() ?? "",
      says: card.querySelector(".offer-says")?.textContent.replace(/\\s+/g, " ").trim() ?? "",
      sendLabel: card.querySelector(".open-panel-send")?.textContent.trim(),
      sendOff: card.querySelector(".open-panel-send")?.disabled,
      offer: box(card.querySelector(".panel-offer")),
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

  // One Send, helm's own (step 10). The presses are the mouse's, so the
  // page's frame is used as a person uses it.
  const press = async (x: number, y: number) => {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await call_("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        clickCount: 1,
      });
    }
  };
  const boxOf = (selector: string) =>
    evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    })()`);
  /** Presses helm's own element at its middle. */
  const pressOn = async (selector: string) => {
    await evaluate(
      `document.querySelector(${
        JSON.stringify(selector)
      })?.scrollIntoView({ block: "nearest" })`,
    );
    await sleep(100);
    const at = await boxOf(selector);
    await press(at.x + at.w / 2, at.y + at.h / 2);
  };
  /** Presses in the page's frame, at a place in the page. */
  const pressInFrame = async (x: number, y: number) => {
    const at = await boxOf("iframe[data-panel]");
    await press(at.x + x, at.y + y);
  };
  const prompts = () =>
    claude.calls.filter((c) => c.method === "prompt") as any[];
  const begin = async (prompt: string, html: string, park: boolean) => {
    const begun = await host.execute({
      id: `c-${prompt}`,
      kind: "start",
      trustDirectory: true,
      cwd: dataDir,
      prompt,
      issuedBy: "local",
    } as never);
    const session = begun.sessionId!;
    const made = await claude.tool(session, "open_panel", {
      title: prompt,
      html,
    });
    const panelId = /id (\S+)\./.exec(made.text)![1];
    if (park) {
      await claude.tool(session, "park_until", {
        conditions: [{ kind: "helm", action: "panel-sent", panel: panelId }],
        summary: "the take chosen",
      });
    }
    claude.emit(session, claudeEvents.assistant("Asked."));
    claude.emit(session, claudeEvents.result("Asked."));
    await sleep(300);
    return session;
  };

  // A page of the kit's parts alone: three cards, each 50px high from the
  // page's top, a "why" box, and helm-send, which draws no button.
  const KIT_PAGE = `
<style>
  body { margin: 0; padding: 0; min-height: 260px; }
  helm-choices { position: absolute; top: 0; left: 8px; right: 8px;
    margin: 0; }
  .hk-choices { grid-template-columns: 1fr; gap: 0; }
  .hk-card { height: 50px; box-sizing: border-box; overflow: hidden; }
  textarea { position: absolute; top: 160px; left: 8px; width: 220px;
    height: 40px; }
  helm-send { position: absolute; top: 210px; left: 8px; }
</style>
<helm-choices name="pick"
  options='["Take A","Take B","Another round"]'></helm-choices>
<textarea name="why" placeholder="Why?"></textarea>
<helm-send label="Use this take"></helm-send>
<script>
  document.querySelector("helm-send").check = (values) =>
    values.pick === "Another round" && !values.why
      ? "Say why another round" : null;
</script>`;
  for (
    const [name, width, height, mobile] of [
      ["phone", 390, 780, true],
      ["desktop", 1200, 900, false],
    ] as const
  ) {
    await call_("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
    const session = await begin(`Choose the take (${name})`, KIT_PAGE, true);
    await evaluate(`location.hash = "#/s/${session}"`);
    await sleep(1200);
    if (mobile) {
      await pressOn(".panel-question-open");
      await sleep(1200);
    }
    at = await card();
    expect(
      at?.sendOff === true && at?.says.includes("Nothing filled in yet"),
      `${name}: before anything is picked, Send is off and says why (${at?.says})`,
    );
    await snap(`${name}-kit-empty`);

    // "Another round" with no why: not sendable, and only why is shown.
    await pressInFrame(60, 125);
    await sleep(500);
    at = await card();
    expect(
      at?.ready === "" && at?.sendOff === true &&
        at?.says.includes("Say why another round"),
      `${name}: an incomplete answer cannot be sent, and helm says why (${at?.ready} / ${at?.says})`,
    );
    await snap(`${name}-kit-incomplete`);

    // "Take B": helm shows it, as a name and a value, on its own button.
    await pressInFrame(60, 75);
    await sleep(700);
    at = await card();
    expect(
      at?.ready.includes("pick Take B") && !at?.ready.includes("{") &&
        at?.sendOff === false && at?.sendLabel === "Use this take",
      `${name}: the pick is shown as lines, on helm's button with the page's label (${at?.ready} / ${at?.sendLabel})`,
    );
    expect(
      (at?.send?.bottom ?? 9999) <= (at?.viewport ?? 0) &&
        (at?.offer?.height ?? 999) <= 80,
      `${name}: the preview is short and Send is on screen (preview ${at?.offer?.height}, send ${at?.send?.bottom}, screen ${at?.viewport})`,
    );
    await snap(`${name}-kit-ready`);

    // One click answers it.
    claude.calls = [];
    await pressOn(".panel-question .open-panel-send");
    await sleep(1500);
    const got = prompts().find((c) => c.id === session);
    expect(
      prompts().length === 1 &&
        (got?.input.text.includes('{"pick":"Take B","why":""}') ?? false),
      `${name}: one click of helm's Send answers it (${got?.input.text})`,
    );
    expect(got?.input.origin?.kind === "human", `${name}: as the human's`);
    expect(
      host.openPanels().length === 0,
      `${name}: and the panel is closed`,
    );
    claude.emit(session, claudeEvents.assistant("Thanks."));
    claude.emit(session, claudeEvents.result("Thanks."));
    await sleep(500);
  }

  // Two choices both required, listed with a comma as an agent may write
  // it: picking both turns Send on with no words typed, and picking one
  // names only the other. Each card holds a picture, pressed on itself.
  const PIC = "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20">' +
        '<rect width="40" height="20" fill="teal"/></svg>',
    );
  const cards = (labels: string[]) =>
    JSON.stringify(labels.map((label) => ({
      label,
      preview: `<img src="${PIC}" width="40" height="20" alt="">`,
    }))).replaceAll("'", "&#39;");
  const REQUIRE_PAGE = `
<style>
  body { margin: 0; padding: 0; min-height: 420px; }
  helm-choices { position: absolute; left: 8px; right: 8px; margin: 0; }
  #front { top: 0; }
  #back { top: 160px; }
  .hk-choices { grid-template-columns: 1fr; gap: 0; }
  .hk-card { height: 50px; box-sizing: border-box; overflow: hidden; }
  textarea { position: absolute; top: 330px; left: 8px; width: 220px;
    height: 40px; }
  helm-send { position: absolute; top: 380px; left: 8px; }
</style>
<helm-choices id="front" name="front" options='${cards(["A", "B", "C"])}'>
</helm-choices>
<helm-choices id="back" name="back" options='${cards(["1", "2", "3"])}'>
</helm-choices>
<textarea name="notes" placeholder="Notes"></textarea>
<helm-send label="Use these" require="front,back"></helm-send>`;
  // A checklist and a rank, both required: the rank always has its order,
  // so only the checklist waits for a tick.
  const LISTS_PAGE = `
<style>
  body { margin: 0; padding: 0; min-height: 300px; }
  helm-checklist { position: absolute; top: 0; left: 8px; right: 8px; }
  .hk-checklist { gap: 0; }
  .hk-check { height: 50px; box-sizing: border-box; margin: 0; }
  helm-rank { position: absolute; top: 120px; left: 8px; right: 8px; }
</style>
<helm-checklist name="keep" items='["Keep one","Keep two"]'></helm-checklist>
<helm-rank name="order" items='["x","y"]'></helm-rank>
<helm-send label="Use these" require="order, keep"></helm-send>`;
  for (
    const [name, width, height, mobile] of [
      ["phone", 390, 780, true],
      ["desktop", 1200, 900, false],
    ] as const
  ) {
    await call_("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
    const open = async (prompt: string, html: string) => {
      const session = await begin(prompt, html, true);
      await evaluate(`location.hash = "#/s/${session}"`);
      await sleep(1200);
      if (mobile) {
        await pressOn(".panel-question-open");
        await sleep(1200);
      }
      return session;
    };
    const both = await open(`Pick front and back (${name})`, REQUIRE_PAGE);
    at = await card();
    expect(
      at?.sendOff === true &&
        at?.says.includes("Still needed: front, back"),
      `${name}: require: nothing picked, Send is off and names both (${at?.says})`,
    );
    // Front B, on its picture.
    await pressInFrame(100, 75);
    await sleep(600);
    at = await card();
    expect(
      at?.sendOff === true && at?.says.includes("Still needed: back") &&
        !at?.says.includes("front"),
      `${name}: require: one picked, the reason names only the other (${at?.says})`,
    );
    await snap(`${name}-require-one`);
    // Back 3.
    await pressInFrame(100, 285);
    await sleep(600);
    at = await card();
    expect(
      at?.sendOff === false && at?.sendLabel === "Use these" &&
        !at?.says.includes("Still needed"),
      `${name}: require: both picked turns Send on, no words typed (${at?.ready} / ${at?.says})`,
    );
    await snap(`${name}-require-both`);
    claude.calls = [];
    await pressOn(".panel-question .open-panel-send");
    await sleep(1500);
    const sent = prompts().find((c) => c.id === both);
    expect(
      sent?.input.text.includes('"front":"B","back":"3"') ?? false,
      `${name}: require: one click sends both picks (${sent?.input.text})`,
    );
    claude.emit(both, claudeEvents.assistant("Thanks."));
    claude.emit(both, claudeEvents.result("Thanks."));
    await sleep(500);

    const lists = await open(`Keep and order (${name})`, LISTS_PAGE);
    at = await card();
    expect(
      at?.sendOff === true && at?.says.includes("Still needed: keep") &&
        !at?.says.includes("order"),
      `${name}: require on a checklist and a rank: the rank is never missing, the checklist is (${at?.says})`,
    );
    await pressInFrame(100, 25);
    await sleep(600);
    at = await card();
    expect(
      at?.sendOff === false && !at?.says.includes("Still needed"),
      `${name}: require: a tick turns Send on (${at?.ready} / ${at?.says})`,
    );
    claude.calls = [];
    await pressOn(".panel-question .open-panel-send");
    await sleep(1500);
    expect(
      prompts().find((c) => c.id === lists)?.input.text.includes(
        '"keep":["Keep one"]',
      ) ?? false,
      `${name}: require: the checklist's tick is sent`,
    );
    claude.emit(lists, claudeEvents.assistant("Thanks."));
    claude.emit(lists, claudeEvents.result("Thanks."));
    await sleep(500);
  }

  // show_panel, which waits in its turn: the same one Send, on its card.
  const waiting = await host.execute({
    id: "c-show",
    kind: "start",
    trustDirectory: true,
    cwd: dataDir,
    prompt: "Ask now",
    issuedBy: "local",
  } as never);
  const answer = claude.tool(waiting.sessionId!, "show_panel", {
    title: "Choose the take now",
    html: KIT_PAGE,
  });
  await sleep(300);
  await evaluate(`location.hash = "#/s/${waiting.sessionId}"`);
  await sleep(1500);
  const allow = () =>
    evaluate(`(() => {
      const button = document.querySelector(".kind-panel .held-allow");
      return button ? { off: button.disabled, label: button.textContent.trim() } : null;
    })()`);
  expect(
    (await allow())?.off === true,
    "show_panel: Send is off until the page has an answer",
  );
  await pressInFrame(60, 25);
  await sleep(700);
  const ready = await allow();
  expect(
    ready?.off === false && ready?.label === "Use this take",
    `show_panel: the pick turns helm's Send on, with the page's label (${ready?.label})`,
  );
  await snap("desktop-show-panel-ready");
  await pressOn(".kind-panel .held-allow");
  const answered = await Promise.race([
    answer,
    sleep(3000).then(() => null),
  ]);
  expect(
    !!answered && answered.text.includes('{"pick":"Take A","why":""}'),
    `show_panel: one click answers it (${answered?.text})`,
  );

  // A page that changes its answer ten times a second: whatever is shown
  // when Send is pressed has not stood long enough to be read.
  const racing = await begin(
    "A page that will not hold still",
    `<p>Pay</p><script>
      let n = 0;
      setInterval(() => helm.offer({ pay: ++n }), 100);
    </script>`,
    false,
  );
  await evaluate(`location.hash = "#/s/${racing}"`);
  await sleep(1500);
  claude.calls = [];
  await pressOn(".open-panel .open-panel-send");
  await sleep(800);
  const toast = await evaluate(
    `document.querySelector(".toast[role=alert]")?.textContent ?? ""`,
  );
  expect(
    prompts().length === 0 && toast.includes("changed its answer"),
    `a value that changed as Send was pressed is not sent, and helm says so (${toast.trim()})`,
  );
  await snap("desktop-race-refused");
  await claude.tool(racing, "close_panel", {
    panel: host.openPanels()[0].id,
  });

  // An older page, with a button of its own that calls helm.send.
  const older = await begin(
    "An older page",
    `<style>body { margin: 0; min-height: 80px; }
      button { position: absolute; top: 0; left: 8px; width: 200px;
        height: 50px; }</style>
    <button onclick="helm.send({ ok: 1 })">OK</button>`,
    false,
  );
  await evaluate(`location.hash = "#/s/${older}"`);
  await sleep(1500);
  const sendOff = () =>
    evaluate(`document.querySelector(".open-panel .open-panel-send").disabled`);
  expect(await sendOff() === true, "older page: nothing to send at first");
  claude.calls = [];
  await pressInFrame(60, 25);
  await sleep(700);
  const shownNow = await evaluate(
    `document.querySelector(".open-panel .offer-lines")?.textContent.replace(/\\s+/g, " ").trim() ?? ""`,
  );
  expect(
    prompts().length === 0 && shownNow.includes("ok 1") &&
      await sendOff() === false,
    `older page: its own button sends nothing, and helm shows what it gave (${shownNow})`,
  );
  await pressOn(".open-panel .open-panel-send");
  await sleep(1200);
  expect(
    prompts().some((c) => c.id === older && c.input.text.includes('"ok":1')),
    "older page: helm's Send then sends it",
  );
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
