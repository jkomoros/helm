// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks a repository's home in the page (docs/agent-panels.md, step 8): its
 * row in the sidebar, alone and at the head of its project's rows; its page,
 * with how fresh it is and the way to the session that keeps it; a send from
 * it reaching that session; and that it goes when the session is archived.
 * At a desktop's width and a phone's. It runs a throwaway host in a temporary
 * data directory with a fake provider (no agent, no quota).
 *
 *   deno run -A scripts/home-check.ts [screenshotDir]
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

const shots = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-home-" });
const workDir = join(
  await Deno.makeTempDir({ prefix: "helm-home-cwd-" }),
  "app",
);
await Deno.mkdir(workDir);
const repo = await Deno.realPath(workDir);

const driver = new FakeDriver("claude");
const store = new Store(join(dataDir, "helm.db"));
const host = new AgentHost({
  store,
  drivers: [driver],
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
  assets: new PageAssets(await buildPage(codeDir), "home-check"),
});
const base = `http://127.0.0.1:${server.port}`;

async function start(prompt: string, title: string): Promise<string> {
  const receipt = await host.execute({
    id: crypto.randomUUID(),
    kind: "start",
    trustDirectory: true,
    cwd: workDir,
    prompt,
    title,
    issuedBy: "local",
  });
  const id = receipt.sessionId!;
  driver.emit(id, claudeEvents.init());
  driver.emit(id, claudeEvents.assistant("On it."));
  driver.emit(id, claudeEvents.result());
  return id;
}
const lead = await start("Lead the project.", "Project lead");
await start("Fix the build.", "Fix the build");

const PAGE = `<style>
  body { font: 14px system-ui; color: var(--text); margin: 12px; }
  h2 { font-size: 13px; color: var(--muted); text-transform: uppercase; }
  li { margin: 4px 0; }
</style>
<h1>A project's plan and open decisions</h1>
<h2>Plan</h2><ol id="plan"></ol>
<h2>Open decisions</h2>
<helm-choices name="decision" options='[{"label":"Ship in two parts",
  "description":"The first part this week"},{"label":"Ship it whole",
  "description":"One release, later"}]'></helm-choices>
<helm-send label="Decide"></helm-send>
<script>
  helm.on("data", (value) => {
    document.getElementById("plan").innerHTML = value.plan
      .map((step) => "<li>" + (step.done ? "\u2713 " : "") + step.text + "</li>")
      .join("");
  });
</script>`;
const opened = await driver.tool(lead, "open_panel", {
  title: "Plan and open decisions",
  html: PAGE,
  home: true,
});
if (opened.isError) throw new Error(opened.text);
const panel = /id (\S+?),/.exec(opened.text)![1];
await driver.tool(lead, "update_panel", {
  panel,
  data: JSON.stringify({
    plan: [
      { text: "Outline", done: true },
      { text: "First draft", done: true },
      { text: "Review with the owner", done: false },
      { text: "Release", done: false },
    ],
  }),
});

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-phone-chrome-" });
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
function expect(what: string, ok: unknown, detail: unknown = "") {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : ` ${JSON.stringify(detail)}`}`,
  );
  if (!ok) failures.push(what);
}
async function shot(name: string) {
  if (!shots) return;
  const { data } = await call("Page.captureScreenshot", {});
  await Deno.writeFile(
    join(shots, `${name}.png`),
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
}
const text = (selector: string) =>
  evaluate(
    `document.querySelector(${JSON.stringify(selector)})?.textContent
       .replace(/\\s+/g, " ").trim() ?? null`,
  );
const shown = (selector: string) =>
  evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    return !!el && el.getClientRects().length > 0;
  })()`);
const homeHash = `#/home/${encodeURIComponent(repo)}`;

for (
  const [name, width, height, mobile] of [
    ["desktop", 1280, 860, false],
    ["phone", 382, 678, true],
  ] as const
) {
  await call("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  // By state (the default): the home is listed above the rows.
  await evaluate(
    `localStorage.removeItem("helm.rail-view"); location.hash = "#/"`,
  );
  await call("Page.reload");
  await sleep(1500);
  expect(
    `${name}: the home is a row above the sessions`,
    await shown(".sidebar section.homes a.home-row"),
  );
  const row = await text(".sidebar a.home-row");
  expect(
    `${name}: the row names the repository, the page and its age`,
    /Home · app/.test(row) && /Plan and open decisions/.test(row) &&
      /just now|min ago/.test(row),
    row,
  );
  await shot(`${name}-list`);
  // By project: it heads its repository's rows.
  await evaluate(
    `localStorage.setItem("helm.rail-view", '{"group":"project","sort":"recent"}')`,
  );
  await call("Page.reload");
  await sleep(1500);
  expect(
    `${name}: grouped by project, the home heads its repository's rows`,
    await evaluate(`(() => {
      const section = document.querySelector(".sidebar section.project");
      return !!section && section.querySelector("h2")?.textContent.trim() === "app" &&
        section.querySelector(".rail-line a")?.classList.contains("home-row") &&
        !document.querySelector(".sidebar section.homes");
    })()`),
  );
  await shot(`${name}-list-by-project`);
  // Its page.
  await evaluate(`document.querySelector(".sidebar a.home-row").click()`);
  await sleep(1500);
  expect(
    `${name}: the row opens the home's page`,
    await shown("main.pane.home iframe[data-panel]"),
  );
  expect(
    `${name}: the page says how fresh it is`,
    /^updated (just now|\\d+ min ago)$/.test(
      await text(".pane.home .home-updated"),
    ),
    await text(".pane.home .home-updated"),
  );
  expect(
    `${name}: the session that keeps it is one tap away`,
    await evaluate(
      `document.querySelector(".pane.home a.home-lead")?.getAttribute("href")`,
    ) ===
      `#/s/${lead}`,
  );
  const frame = await evaluate(`(() => {
    const frame = document.querySelector(".pane.home iframe[data-panel]");
    const r = frame.getBoundingClientRect();
    return { sandbox: frame.getAttribute("sandbox"), src: frame.getAttribute("src"),
      width: Math.round(r.width), height: Math.round(r.height), inner: innerWidth,
      scroll: document.scrollingElement.scrollWidth };
  })()`);
  expect(
    `${name}: the frame is the panel's own, sandboxed, and has the pane's room`,
    frame.sandbox === "allow-scripts" &&
      frame.src.startsWith(`/panel/${panel}`) &&
      frame.height >= height * 0.55 && frame.width <= frame.inner &&
      frame.scroll <= frame.inner,
    frame,
  );
  if (mobile) {
    expect(
      `${name}: the sidebar gives way to the page`,
      !(await shown(".sidebar")),
    );
    expect(
      `${name}: there is a way back to the list`,
      await shown(".pane.home a.back"),
    );
  }
  await shot(`${name}-home`);
  // Closed only on purpose: no Close beside Full screen, a quiet one at the
  // foot, which asks first; a no keeps the home.
  expect(
    `${name}: the home's head has Full screen and no Close`,
    await shown(".pane.home .held-head .panel-fullscreen-toggle") &&
      !(await evaluate(
        `!!document.querySelector(".pane.home .held-head .open-panel-close")`,
      )),
  );
  await evaluate(
    `document.querySelector(".pane.home .home-close").scrollIntoView()`,
  );
  await shot(`${name}-foot`);
  await evaluate(`(() => {
    window.__asked = [];
    window.confirm = (q) => (window.__asked.push(q), false);
    document.querySelector(".pane.home .home-close").click();
  })()`);
  await sleep(500);
  expect(
    `${name}: Close this home asks first, naming the repository; a no keeps it`,
    /Close the home of app\?/.test(
      String(await evaluate(`window.__asked[0]`)),
    ) && host.homes().length === 1,
    await evaluate(`window.__asked`),
  );
  // A yes closes it; the page then offers to bring it back, as it was.
  await evaluate(`(() => {
    window.confirm = () => true;
    document.querySelector(".pane.home .home-close").click();
  })()`);
  await sleep(800);
  expect(
    `${name}: a yes closes it, and the page offers to bring it back`,
    host.homes().length === 0 && await shown(".pane.home .home-reopen"),
  );
  await shot(`${name}-closed`);
  await evaluate(`document.querySelector(".pane.home .home-reopen").click()`);
  await sleep(1000);
  expect(
    `${name}: Bring back the last home opens the same panel again`,
    host.homes()[0]?.panelId === panel &&
      await shown("main.pane.home iframe[data-panel]"),
    host.homes(),
  );
  driver.emit(lead, claudeEvents.assistant("Back."));
  driver.emit(lead, claudeEvents.result());
  // A send from it, in words, reaches the session that keeps it.
  const before = driver.calls.length;
  await evaluate(`(() => {
    const note = document.querySelector(".pane.home .held-note");
    note.value = "ship it in two parts (${name})";
    note.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  // Send is off until there is something to send: the words, once drawn.
  await sleep(200);
  await evaluate(
    `document.querySelector(".pane.home .open-panel-send").click()`,
  );
  await sleep(800);
  const sent = driver.calls.slice(before).find((each) =>
    each.method === "prompt" && each.id === lead
  );
  expect(
    `${name}: a send from the home reaches its session as the user's message`,
    sent?.method === "prompt" &&
      sent.input.text.includes(`ship it in two parts (${name})`) &&
      (sent.input.origin as { kind: string }).kind === "human",
    sent,
  );
  driver.emit(lead, claudeEvents.assistant("Noted."));
  driver.emit(lead, claudeEvents.result());
  // From the session, the way to its home; the home is not pinned there too.
  await evaluate(`location.hash = "#/s/${lead}"`);
  await sleep(1000);
  await evaluate(
    `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Chat")?.click()`,
  );
  await sleep(800);
  expect(
    `${name}: its session links to the home, and does not pin it`,
    await evaluate(
          `document.querySelector(".pane.session a.home-link")?.getAttribute("href")`,
        ) === homeHash && !(await shown(".pane.session iframe[data-panel]")),
  );
  await shot(`${name}-session`);
}

// Archived, its session takes the home with it; back, it brings it back.
const archive = (archived: boolean) =>
  host.execute({
    id: crypto.randomUUID(),
    kind: "archive",
    issuedBy: "local",
    sessionId: lead,
    archived,
  });
await evaluate(`location.hash = ${JSON.stringify(homeHash)}`);
await archive(true);
await sleep(800);
expect("archived: the row is gone", !(await shown(".sidebar a.home-row")));
expect(
  "archived: the page says there is no home now",
  /has no home now/.test(await text(".pane.home .home-none")),
);
await shot("phone-archived");
await archive(false);
await sleep(800);
expect(
  "unarchived: the home is back",
  await shown("main.pane.home iframe[data-panel]"),
);

ws.close();
browser.kill();
await browser.status;
await server.stop();
await host.stop();
store.close();
console.log(failures.length ? `${failures.length} failed` : "all ok");
Deno.exit(failures.length ? 1 : 0);
