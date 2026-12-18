// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the card that asks the user to start a session an agent proposed on
 * a costlier model, as a top-level session of their own, with the user's
 * words it carried; and that once started, the session's family strip says
 * where it came from. A throwaway host with a fake Claude (no agent, no
 * quota), its own port and temporary data, and a headless Chrome on a
 * profile of its own.
 *
 *   deno run -A scripts/proposal-check.ts [card.png] [started.png]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { rig, settle } from "../test/bus-rig.ts";

const [cardShot, startedShot] = Deno.args;
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-proposal-" });

const r = await rig({ sandbox: false });
r.driver.models = ["haiku", "opus", "fable"].map((id, i) => ({
  id,
  resolved: `claude-${id}-5`,
  label: id,
  description: "",
  secondary: false,
  default: i === 1,
}));
const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "proposal-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-proposal-chrome-" });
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

/** Each segment of the agent switch: its label, tag, and whether chosen. */
const segments = `[...document.querySelectorAll(".agent-switch label")]
  .map((label) => ({
    value: label.querySelector("input").value,
    text: label.textContent.replace(/\\s+/g, " ").trim(),
    paused: label.classList.contains("paused"),
    tag: label.querySelector(".paused-note")?.textContent.trim() ?? null,
    tagShown: (() => {
      const tag = label.querySelector(".paused-note");
      if (!tag) return false;
      const r = tag.getBoundingClientRect();
      return r.width > 0 && r.height > 0 &&
        getComputedStyle(tag).visibility !== "hidden";
    })(),
    checked: label.querySelector("input").checked,
  }))`;

const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) failures.push(what);
};
const shoot = async (path: string | undefined) => {
  if (!path) return;
  const { data } = await call("Page.captureScreenshot", {});
  await Deno.writeFile(
    path,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  console.log(`screenshot: ${path}`);
};

try {
  const parent = await r.start(
    "Start a new top-level Fable session to redesign the overview",
  );
  await r.execute({ kind: "set-model", sessionId: parent, model: "opus" });
  const ref = `${parent}#${
    r.host.eventsAfter(parent, 0).findLast((e) => e.kind === "helm.prompt")!
      .seq
  }`;
  const outcome = await r.driver.tool(parent, "spawn_session", {
    prompt: "Redesign the overview so what needs the user comes first.",
    name: "Overview redesign",
    model: "fable",
    topLevel: true,
    relay: ref,
  });
  expect(
    !outcome.isError,
    `the spawn is proposed (${outcome.text.slice(0, 160)})`,
  );
  await settle();
  const child = r.host.listSessions().find((s) =>
    s.title === "Overview redesign"
  )!;

  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 860,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${child.id}"`);
  await sleep(1500);
  const text: string = await evaluate(`document.body.innerText`);
  expect(
    /start a proposed session\?/i.test(text),
    "the card asks to start it",
  );
  expect(
    text.includes("on fable, costlier than its own opus"),
    "the card names the model and the proposer's",
  );
  expect(
    text.includes("as a top-level session of your own"),
    "the card says it is top-level",
  );
  expect(
    text.includes("Start a new top-level Fable session"),
    "the card shows the user's words it carried",
  );
  expect(
    !text.includes("outside its own repository"),
    "no word of another repository",
  );
  await shoot(cardShot);

  await r.execute({
    kind: "vet-bus-message",
    sessionId: child.id,
    messageId: (r.host.eventsAfter(child.id, 0).find((e) =>
      e.kind === "helm.bus.received"
    )!.native as { messageId: string }).messageId,
    allow: true,
  });
  await settle();
  await sleep(1200);
  const after: string = await evaluate(
    `document.querySelector(".ov-family")?.innerText ?? ""`,
  );
  expect(
    /started from/i.test(after),
    `the family strip says where it came from (${after})`,
  );
  await shoot(startedShot);
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await r.host.stop();
  for (const dir of [keyDir, profile]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
