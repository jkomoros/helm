// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks edits that send themselves (docs/agent-panels.md, step 14) in a
 * real browser, by real taps and clicks: three quick reorders of a
 * `<helm-rank>` in a panel left open reach the agent as one message, with
 * helm's quiet word under the page ("Will send in a moment", then "Sent to
 * the agent") and no "To send" box; a list the agent pushes is not sent
 * back. At a phone's size by touch, then on a desktop by mouse. It runs a
 * throwaway host with the fake driver (no agent, no quota) and a headless
 * Chrome on a profile of its own.
 *
 *   deno run -A scripts/panel-auto-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-auto-key-" });

const ITEMS = ["Bracket", "Hinge", "Knob", "Cable clip", "Lid"];
const PAGE = `<p>Print queue: drag to reorder.</p>
<helm-rank name="queue" removable items='${JSON.stringify(ITEMS)}'></helm-rank>
<helm-send label="Use this queue"></helm-send>
<script>
const rank = document.querySelector("helm-rank");
helm.on("data", (data) => { if (data && data.items) rank.items = data.items; });
addEventListener("message", (event) => {
  if (event.source !== parent || !event.data || !event.data.ask) return;
  const rows = [...rank.querySelectorAll(".hk-rank-row")].map((r) => {
    const b = r.querySelector("button[title='Move down']").getBoundingClientRect();
    return { id: r.dataset.id, down: [b.left + b.width / 2, b.top + b.height / 2] };
  });
  const note = document.querySelector(".hk-send-note");
  parent.postMessage({ check: { key: event.data.key, rows, value: rank.value,
    note: note && !note.hidden ? note.textContent : "" } }, "*");
});
</script>`;

const r = await rig();
const id = await r.start("keep the print queue");
const opened = await r.driver.tool(id, "open_panel", {
  title: "Print queue",
  html: PAGE,
});
if (opened.isError) throw new Error(opened.text);
const panel = /id (\S+?)[,.]/.exec(opened.text)![1];
r.finish(id, "Opened the queue.");
await settle();
const prompts = () =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id ? [call.input.text] : []
  );

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "panel-auto-check"),
});
const base = `http://127.0.0.1:${server.port}`;

const profile = await Deno.makeTempDir({ prefix: "helm-auto-chrome-" });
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
const { sessionId: tab } = await send("Target.attachToTarget", {
  targetId,
  flatten: true,
});
const call = (method: string, params = {}) => send(method, params, tab);
const evaluate = async (expression: string): Promise<any> =>
  (await call("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })).result.value;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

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
const listen = `addEventListener("message", (e) => {
  if (e.data?.check?.key) (window.__checks ??= {})[e.data.check.key] = e.data.check;
});`;
let asks = 0;
/** The page's rows, in helm's page's coordinates, and its value. */
async function ask() {
  const k = `k${++asks}`;
  await evaluate(`document.querySelector("iframe[data-panel]").contentWindow
    .postMessage(${JSON.stringify({ ask: "state", key: k })}, "*")`);
  for (let tries = 0; tries < 80; tries++) {
    await sleep(50);
    const got = await evaluate(`(() => {
      const c = window.__checks?.[${JSON.stringify(k)}];
      if (!c) return null;
      const f = document.querySelector("iframe[data-panel]").getBoundingClientRect();
      for (const row of c.rows) row.down = [row.down[0] + f.left, row.down[1] + f.top];
      return c;
    })()`);
    if (got) return got;
  }
  throw new Error("no answer from the page");
}
/** What helm's chrome says under the panel. */
const chromeSays = () =>
  evaluate(`(() => {
    const card = document.querySelector(".open-panel");
    return {
      status: card.querySelector(".auto-status")?.textContent.trim() ?? "",
      toSend: !!card.querySelector(".panel-offer"),
      send: card.querySelector(".open-panel-send").textContent.trim(),
      sendOff: card.querySelector(".open-panel-send").disabled,
    };
  })()`);
async function waitFor(what: () => Promise<boolean>, ms = 8000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await what()) return true;
    await sleep(100);
  }
  return false;
}

/** Three quick reorders, by `press`, and what came of them. */
async function round(
  name: string,
  press: (x: number, y: number) => Promise<void>,
) {
  await evaluate(`document.querySelector("iframe[data-panel]")
    .scrollIntoView({ block: "start" })`);
  await sleep(300);
  let s = await ask();
  const before = prompts().length;
  const start = s.value.slice();
  for (const index of [0, 1, 2]) {
    s = await ask();
    await press(...(s.rows[index].down as [number, number]));
    await sleep(250);
  }
  s = await ask();
  const order = s.value.slice();
  expect(
    JSON.stringify(order) !== JSON.stringify(start),
    `${name}: the taps reorder the queue (${order})`,
  );
  let said = await chromeSays();
  expect(
    said.status === "Will send in a moment",
    `${name}: helm says "${said.status}" while the change settles`,
  );
  expect(!said.toSend, `${name}: no "To send" box under the page`);
  expect(s.note === "", `${name}: the page draws no "Send with" line`);
  expect(prompts().length === before, `${name}: nothing sent yet`);
  await capture(`${name}-waiting`);
  const went = await waitFor(async () =>
    prompts().length > before &&
    (await chromeSays()).status === "Sent to the agent"
  );
  said = await chromeSays();
  expect(went, `${name}: helm says "${said.status}" once it went`);
  const sent = prompts().slice(before);
  expect(sent.length === 1, `${name}: one message for three reorders`);
  expect(
    sent[0]?.includes(JSON.stringify({ queue: order })) &&
      sent[0].includes("The user changed your panel"),
    `${name}: it carries the final order`,
  );
  expect(
    said.sendOff && said.send === "Send",
    `${name}: Send waits for words (${said.send})`,
  );
  await capture(`${name}-sent`);
}

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 382,
    height: 678,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await call("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 1,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`${listen} location.hash = "#/s/${id}"`);
  await waitFor(() =>
    evaluate(`!!document.querySelector("iframe[data-panel]")`)
  );
  await sleep(2000);
  const tap = async (x: number, y: number) => {
    await call("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y, id: 1 }],
    });
    await sleep(40);
    await call("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  };
  await round("phone", tap);

  // The agent pushes a new list: the page changes by itself, and nothing
  // goes back.
  await sleep(2000);
  const before = prompts().length;
  const pushed = await r.driver.tool(id, "update_panel", {
    panel,
    data: JSON.stringify({ items: [...ITEMS, "Foot"] }),
  });
  if (pushed.isError) throw new Error(pushed.text);
  await waitFor(async () => (await ask()).value.includes("Foot"));
  await sleep(4000);
  expect(
    (await ask()).value.includes("Foot"),
    "the agent's new list shows in the page",
  );
  expect(
    prompts().length === before,
    "the agent's own change is not sent back",
  );

  // A desktop, by mouse.
  await call("Emulation.setTouchEmulationEnabled", { enabled: false });
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1200,
    height: 860,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(800);
  const click = async (x: number, y: number) => {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await call("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons: type === "mousePressed" ? 1 : 0,
        clickCount: 1,
      });
    }
  };
  await round("desktop", click);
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
