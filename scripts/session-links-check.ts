// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that an agent's message links the sessions it names
 * (src/client/session-links.ts): a quoted title, an id's prefix and the
 * agent's own link to a session's place open that session in the page, not
 * a tab; a code span and an ordinary quoted phrase are left alone; a pull
 * request named in full links to GitHub. It runs a throwaway host with the
 * fake driver (no agent, no quota) and loads the page in a headless Chrome
 * on a profile of its own.
 *
 *   deno run -A scripts/session-links-check.ts [screenshot-path-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { dirname, join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { rig, settle } from "../test/bus-rig.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-links-" });

const dataDir = await Deno.makeTempDir({ prefix: "helm-links-data-" });
// Ids as helm makes them, so that one cut short is still an id.
const r = await rig({ dataDir, newId: () => crypto.randomUUID() });
const id = await r.start("Write the release notes.");
const other = await r.start("Fix the login form.");
const titleOf = (sid: string) =>
  r.store.listSessions().find((s) => s.id === sid)!.title;

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "session-links-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-links-chrome-" });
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

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 700,
    deviceScaleFactor: 2,
    mobile: false,
  });
  const title = titleOf(other);
  r.finish(
    id,
    [
      `Where: the card in "${title}".`,
      `Its id is ${
        other.slice(0, 8)
      }; linked by hand: [the fix](#/s/${other}).`,
      `Left alone: \`"${title}"\`, and an ordinary "quoted phrase".`,
      `Landed acme/app#12.`,
    ].join("\n\n"),
  );
  await settle();
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1200);
  await evaluate(`document.querySelector(".nudge-close")?.click()`);
  await evaluate(`[...document.querySelectorAll("button, a")]
    .find((b) => b.textContent.trim() === "Chat")?.click()`);
  await sleep(600);
  const found = await evaluate(`(() => {
    const md = [...document.querySelectorAll("helm-transcript .md")]
      .find((m) => m.textContent.includes("Where: the card"));
    if (!md) return null;
    return [...md.querySelectorAll("a")].map((a) => ({
      text: a.textContent,
      href: a.getAttribute("href"),
      target: a.getAttribute("target"),
      inCode: !!a.closest("code"),
    }));
  })()`);
  console.log(JSON.stringify(found));
  const place = `#/s/${other}`;
  const toOther = (found ?? []).filter((a: any) => a.href === place);
  expect(
    toOther.some((a: any) => a.text === title),
    "the quoted title links to its session",
  );
  expect(
    toOther.some((a: any) => a.text === other.slice(0, 8)),
    "the id's prefix links to its session",
  );
  expect(
    toOther.some((a: any) => a.text === "the fix"),
    "the agent's own link to the session is kept",
  );
  expect(
    toOther.every((a: any) => !a.target && !a.inCode),
    "each opens in the page, none in a code span",
  );
  expect(toOther.length === 3, "nothing else links to it");
  expect(
    (found ?? []).some((a: any) =>
      a.href === "https://github.com/acme/app/pull/12" && a.target === "_blank"
    ),
    "the pull request links to GitHub in a new tab",
  );
  const tip = await evaluate(`(() => {
    const a = [...document.querySelectorAll("helm-transcript a[data-session-link]")][0];
    a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    return a.getAttribute("title");
  })()`);
  expect(
    typeof tip === "string" && tip.startsWith(title),
    `hovering says where it stands (${tip})`,
  );
  if (shot) {
    const { data } = await call("Page.captureScreenshot", {});
    await Deno.mkdir(dirname(`${shot}.png`), { recursive: true });
    await Deno.writeFile(
      `${shot}.png`,
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    console.log(`screenshot: ${shot}.png`);
  }
  const before = (await send("Target.getTargets")).targetInfos
    .filter((t: any) => t.type === "page").length;
  await evaluate(`[...document.querySelectorAll("helm-transcript a")]
    .find((a) => a.textContent === ${JSON.stringify(title)}).click()`);
  await sleep(800);
  expect(
    (await evaluate("location.hash")) === place,
    "a click opens the session in the page",
  );
  const after = (await send("Target.getTargets")).targetInfos
    .filter((t: any) => t.type === "page").length;
  expect(after === before, "and opens no tab");
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await r.host.stop();
  r.store.close();
  for (const dir of [keyDir, profile, dataDir]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
