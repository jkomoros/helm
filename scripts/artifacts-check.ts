// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks a session's Artifacts in its details rail (`docs/artifacts.md`): a
 * page, an image and a panel its agent showed are listed, newest first; a
 * tap opens each again in the side viewer, in the rail's place, and closing
 * the viewer brings the rail back; a closed panel opens read-only; "from"
 * shows the message it came from; on a phone the rail and the viewer each
 * take the whole width. A throwaway host with the fake driver (no agent, no
 * quota) and a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/artifacts-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { localFileHref } from "../src/host/html-files.ts";
import { pastPanelHref } from "../src/host/artifacts.ts";
import { cwd, rig, settle } from "../test/bus-rig.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-artifacts-" });
const out = `${cwd}/out`;
await Deno.mkdir(out, { recursive: true });
const page = `${out}/index.html`;
await Deno.writeTextFile(
  page,
  `<!doctype html><html><head><meta charset="utf-8"></head>
<body style="font: 20px system-ui; background: #fff8e8; margin: 24px">
<h1>Four designs</h1><p>Gift panel concepts, side by side.</p></body></html>`,
);
// A 2x2 PNG.
const png = `${out}/top.png`;
await Deno.writeFile(
  png,
  Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DwHwyBNAMDEwMDAwB9/wX7c2WkfwAAAABJRU5ErkJggg==",
    ),
    (c) => c.charCodeAt(0),
  ),
);

const r = await rig();
const id = await r.start();
r.finish(id, `To compare them, open \`${page}\`. It is self-contained.`);
const opened = await r.driver.tool(id, "open_panel", {
  title: "Pick a design",
  html:
    "<h2 style='color: var(--accent)'>Which one?</h2><p>v2 of the picker</p>",
});
const panelId = /id (\S+)\./.exec(opened.text)![1];
await r.driver.tool(id, "close_panel", { panel: panelId });
r.finish(id, `Here are the finals.\n\n![Both, top view](${png})`);
await r.host.artifactsSettled(id);
// The agent says what the render is: an artifact of its own, with a note.
await r.driver.tool(id, "publish_artifact", {
  path: png,
  title: "Both tickets",
  note: "Two-tone render",
});
const live = await r.driver.tool(id, "open_panel", {
  title: "Steer the finals",
  html: "<p>Open for steering</p>",
});
const liveId = /id (\S+)\./.exec(live.text)![1];
await r.host.artifactsSettled(id);
// The page, overwritten in place and named again: a second version.
await Deno.writeTextFile(
  page,
  `<!doctype html><html><head><meta charset="utf-8"></head>
<body style="font: 20px system-ui; background: #e8f4ff; margin: 24px">
<h1>Two designs</h1><p>Narrowed down.</p></body></html>`,
);
r.finish(id, `Narrowed to two: \`${page}\``);
await r.host.artifactsSettled(id);
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "artifacts-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-send-chrome-" });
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

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1400,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1500);
  if (await evaluate(`!document.querySelector(".details-rail")`)) {
    await evaluate(`document.querySelector(".details-toggle")?.click()`);
    await sleep(800);
  }
  const rows = () =>
    evaluate(
      `[...document.querySelectorAll(".details-rail .artifact")].map((li) => ({
      name: li.querySelector(".artifact-name")?.textContent.trim(),
      where: li.querySelector(".artifact-where")?.textContent.trim(),
      from: li.querySelector(".artifact-from")?.textContent.trim() ?? null,
      versions: li.querySelector(".artifact-versions")?.textContent.trim() ?? null,
    }))`,
    );
  const listed = await rows();
  console.log(JSON.stringify(listed));
  expect(listed.length === 4, `four artifacts listed (${listed.length})`);
  expect(
    listed.map((row: any) => row.name).join("|") ===
      "index.html|Steer the finals|Both tickets|Pick a design",
    "newest first",
  );
  expect(listed[0]?.versions === "2 versions", "the page has two versions");
  expect(listed[2]?.where === "Two-tone render", "the agent's note");
  expect(listed[2]?.from?.includes("Here are the finals"), "from its message");
  expect(listed[3]?.where === "closed", "the closed panel says so");
  expect(
    await evaluate(
      `document.querySelector(".details-rail section.artifacts h3 .count")?.textContent`,
    ) === "4",
    "with a count",
  );
  await capture("rail");

  const tap = (name: string) =>
    evaluate(`[...document.querySelectorAll(".details-rail .artifact")]
      .find((li) => li.querySelector(".artifact-name")?.textContent.trim() === ${
      JSON.stringify(name)
    })?.querySelector(".artifact-open")?.click()`);

  await tap("index.html");
  await sleep(1200);
  const viewer = await evaluate(`(() => {
    const f = document.querySelector(".html-panel iframe");
    return f && { src: f.getAttribute("src"), sandbox: f.getAttribute("sandbox"),
      title: document.querySelector(".html-panel h2")?.textContent,
      rail: !!document.querySelector(".details-rail") };
  })()`);
  expect(viewer?.src === localFileHref(id, page), "the page opens again");
  expect(viewer?.sandbox === "allow-scripts", "sandboxed as before");
  expect(viewer?.rail === false, "in the rail's place");
  const picker = await evaluate(`[...document.querySelectorAll(
    ".html-panel select.artifact-version option")].map((o) => o.textContent.trim())`);
  console.log(JSON.stringify(picker));
  expect(picker?.length === 3, "a picker: now, and the two kept");
  expect(picker?.[0] === "Now, on disk", "now first");
  expect(
    picker?.[2]?.includes("Four designs") === false,
    "labelled by message",
  );
  expect(picker?.[2]?.startsWith("v1"), "the first version last");
  await sleep(800);
  await capture("page");
  await evaluate(`(() => {
    const select = document.querySelector(".html-panel select.artifact-version");
    select.selectedIndex = 2;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await sleep(1200);
  const older = await evaluate(
    `document.querySelector(".html-panel iframe")?.getAttribute("src")`,
  );
  expect(
    typeof older === "string" && older.includes("%40helm-v"),
    `the first version shows (${older})`,
  );
  const served = await fetch(`${base}${older}`);
  expect(
    (await served.text()).includes("Four designs"),
    "as it was when first named",
  );
  await capture("page-v1");
  await evaluate(
    `document.querySelector(".html-panel button[aria-label=Close]").click()`,
  );
  await sleep(500);
  expect(
    await evaluate(
      `!!document.querySelector(".details-rail section.artifacts")`,
    ),
    "closing the viewer brings the list back",
  );

  await tap("Pick a design");
  await sleep(1500);
  const past = await evaluate(`(() => {
    const f = document.querySelector(".html-panel iframe");
    return f && { src: f.getAttribute("src"), viewer: f.hasAttribute("data-viewer"),
      title: document.querySelector(".html-panel h2")?.textContent };
  })()`);
  expect(
    past?.src === pastPanelHref(panelId),
    "a closed panel opens read-only",
  );
  expect(past?.viewer === true, "taking helm's colours");
  expect(past?.title?.includes("read-only"), "and says so");
  await sleep(800);
  await capture("closed-panel");
  await evaluate(
    `document.querySelector(".html-panel button[aria-label=Close]").click()`,
  );
  await sleep(400);

  await tap("Steer the finals");
  await sleep(1200);
  expect(
    await evaluate(
      `!!document.querySelector('[data-open-panel="${liveId}"].quote-flash')`,
    ),
    "an open panel's row goes to its card",
  );

  await evaluate(
    `document.querySelector(".details-rail .artifact-from")?.click()`,
  );
  await sleep(1200);
  expect(
    await evaluate(`!!document.querySelector("[data-quote-seq].quote-flash")`),
    "from goes to its message, flashed",
  );

  // A phone: the rail takes the width, and so does the viewer.
  await call("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await call("Page.reload", {});
  await sleep(2000);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1200);
  if (await evaluate(`!document.querySelector(".details-rail")`)) {
    await evaluate(`document.querySelector(".details-toggle")?.click()`);
    await sleep(800);
  }
  const phoneRail = await evaluate(`(() => {
    const rail = document.querySelector(".details-rail");
    const list = rail?.querySelector("section.artifacts");
    return rail && { width: rail.getBoundingClientRect().width,
      rows: list?.querySelectorAll(".artifact").length ?? 0 };
  })()`);
  expect(
    phoneRail?.width >= 380,
    `the rail takes a phone's width (${phoneRail?.width})`,
  );
  expect(phoneRail?.rows === 4, "with the artifacts");
  await capture("phone-rail");
  await tap("Both tickets");
  await sleep(1200);
  const phoneViewer = await evaluate(`(() => {
    const p = document.querySelector(".html-panel");
    return p && { width: p.getBoundingClientRect().width,
      src: p.querySelector("iframe")?.getAttribute("src") };
  })()`);
  expect(phoneViewer?.width >= 380, "the viewer takes the width");
  expect(phoneViewer?.src?.startsWith("/local-images/"), "the image opens");
  await sleep(600);
  await capture("phone-image");
} finally {
  ws.close();
  browser.kill();
  await browser.status;
  await server.stop();
  await r.host.stop();
  r.store.close();
  for (const dir of [keyDir, profile, out]) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
