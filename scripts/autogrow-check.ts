// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * The new-session form's textareas grow to fit their text, up to 70% of the
 * window, and are never wider than the form, even with a width left on one
 * by an earlier drag of its resize handle. It runs a throwaway host in a
 * temporary data directory with a fake provider, and loads the page in a
 * headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/autogrow-check.ts [screenshot.png]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */
import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "../test/fake-driver.ts";
import { tempRepo } from "../test/git-repo.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-autogrow-" });
const app = tempRepo("app");

const store = new Store(join(dataDir, "helm.db"));
const host = new AgentHost({
  store,
  drivers: [new FakeDriver("claude")],
  config: {
    profiles: ["~/.claude-a"],
    defaultProfile: "~/.claude-a",
    defaultMode: "auto",
    defaultSandbox: false,
    idleReleaseMinutes: 0,
    dataDir,
    resumeInterrupted: false,
    suggestTemplates: false,
    reapWorktrees: false,
    nameSessions: false,
    worktreesRoot: app.worktreesRoot,
  },
});
await host.start();
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "autogrow-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-autogrow-chrome-",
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
const box = (name: string) =>
  `document.querySelector(".new-session textarea[name=${name}]")`;
const measure = (name: string) =>
  evaluate(`(() => {
    const b = ${box(name)};
    const form = b.closest("label").getBoundingClientRect();
    const r = b.getBoundingClientRect();
    return { h: r.height, w: r.width, right: r.right, column: form.right,
      scroll: b.scrollHeight > b.clientHeight + 1,
      resize: getComputedStyle(b).resize };
  })()`);
const type = (name: string, text: string) =>
  evaluate(`(() => {
    const b = ${box(name)};
    b.focus();
    b.value = ${JSON.stringify(text)};
    b.dispatchEvent(new InputEvent("input", { bubbles: true }));
  })()`);

try {
  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  const found = await evaluate(`Boolean(${box("prompt")})`);
  expect(found, "the new-session form is shown");
  const empty = await measure("prompt");
  const lines = Array.from(
    { length: 14 },
    (_, i) => `Line ${i + 1} of a long want`,
  )
    .join("\n");
  await type("prompt", lines);
  await sleep(100);
  const grown = await measure("prompt");
  expect(grown.h > empty.h * 2, `the want grows (${empty.h} -> ${grown.h})`);
  expect(!grown.scroll, "and shows no scroll bar");
  await type("prompt", lines.repeat(8));
  await sleep(100);
  const capped = await measure("prompt");
  expect(
    capped.h <= 900 * 0.7 + 1 && capped.scroll,
    `a very long one stops at 70% and scrolls (${capped.h})`,
  );
  await type("prompt", "");
  await sleep(100);
  const back = await measure("prompt");
  expect(back.h === empty.h, `emptied, it shrinks back (${back.h})`);

  // An old drag left the How box wider than the form.
  await evaluate(`${box("how")}.style.width = "3000px"`);
  const dragged = await measure("how");
  expect(
    dragged.right <= dragged.column + 1,
    `the width is capped (${dragged.right} <= ${dragged.column})`,
  );
  expect(dragged.resize === "none", "and there is no handle to drag");
  await type("how", "Context\n".repeat(10));
  await sleep(100);
  const how = await measure("how");
  expect(!how.scroll && how.h > dragged.h, `How grows too (${how.h})`);
  expect(
    await evaluate(`${box("how")}.style.width === ""`),
    "and the old width is gone",
  );
  await type("prompt", lines);
  await sleep(100);
  if (shot) {
    const { data } = await call_("Page.captureScreenshot", {});
    await Deno.writeFile(
      shot,
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    console.log(`screenshot: ${shot}`);
  }
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await host.stop();
  store.close();
  app.remove();
  for (const dir of [dataDir, profile]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
