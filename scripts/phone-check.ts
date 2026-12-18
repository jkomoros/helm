// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that on a phone the page is fixed to the screen: nothing wider than
 * it to pan to, and no page scroll under the panes. It runs a throwaway host
 * in a temporary data directory with fake providers (no agent, no quota),
 * fills a session with long unbroken text, code, a wide table and a long URL,
 * and loads it in a headless Chrome emulating a phone at several widths.
 *
 *   deno run -A scripts/phone-check.ts [screenshotDir]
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
const dataDir = await Deno.makeTempDir({ prefix: "helm-phone-" });
const workDir = await Deno.makeTempDir({ prefix: "helm-phone-cwd-" });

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
  assets: new PageAssets(await buildPage(codeDir), "phone-check"),
});
const base = `http://127.0.0.1:${server.port}`;

const long = "x".repeat(400);
const url = `https://example.com/${"a-very-long-path-segment/".repeat(20)}`;
const receipt = await host.execute({
  id: "c1",
  kind: "start",
  trustDirectory: true,
  cwd: workDir,
  prompt: `A prompt with ${long} and ${url}`,
  issuedBy: "local",
});
const id = receipt.sessionId!;
driver.emit(id, claudeEvents.init());
driver.emit(
  id,
  claudeEvents.assistant(
    [
      `Unbroken: ${long}`,
      `A link: ${url}`,
      "```",
      `const line = "${long}";`,
      "```",
      [
        `| ${Array.from({ length: 14 }, (_, i) => `column${i}`).join(" | ")} |`,
        `|${" --- |".repeat(14)}`,
        `| ${Array.from({ length: 14 }, () => "valuevalue").join(" | ")} |`,
      ].join("\n"),
      `Inline \`${long}\` code.`,
    ].join("\n\n"),
  ),
);
driver.emit(
  id,
  claudeEvents.toolUse("Bash", "t1", { command: `echo ${long}` }),
);
driver.emit(id, claudeEvents.toolResult("t1", `${long}\n${url}`));
driver.emit(id, claudeEvents.assistant(`Done: ${long}`));
driver.emit(id, claudeEvents.result());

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

await call("Emulation.setUserAgentOverride", {
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
});
await call("Emulation.setEmulatedMedia", {
  features: [
    { name: "pointer", value: "coarse" },
    { name: "hover", value: "none" },
    { name: "any-pointer", value: "coarse" },
    { name: "any-hover", value: "none" },
  ],
});
await call("Emulation.setTouchEmulationEnabled", {
  enabled: true,
  maxTouchPoints: 5,
});

/** How the page stands: its width against the screen, and its scroll. */
const measure = `(() => {
  const root = document.scrollingElement;
  root.scrollTo(10000, 10000);
  document.body.scrollTo(10000, 10000);
  const wide = [...document.querySelectorAll("helm-app *")]
    .filter((el) => el.getBoundingClientRect().right > innerWidth + 1 &&
      getComputedStyle(el).position !== "fixed" &&
      !el.closest("pre, table, code") &&
      el.getClientRects().length > 0)
    .slice(0, 5)
    .map((el) => el.tagName.toLowerCase() + "." + [...el.classList].join("."));
  // Panes that pan sideways: only code and tables may.
  const panning = [...document.querySelectorAll("helm-app *")]
    .filter((el) => el.scrollWidth > el.clientWidth + 1 &&
      ["auto", "scroll"].includes(getComputedStyle(el).overflowX) &&
      !el.closest("pre, table, .table-scroll"))
    .slice(0, 5)
    .map((el) => el.tagName.toLowerCase() + "." + [...el.classList].join("."));
  const result = {
    innerWidth,
    scrollWidth: root.scrollWidth,
    scrollHeight: root.scrollHeight,
    innerHeight,
    scrollX: root.scrollLeft + document.body.scrollLeft,
    scrollY: root.scrollTop + document.body.scrollTop,
    wide,
    panning,
    app: (() => {
      const r = document.querySelector("helm-app").getBoundingClientRect();
      return [r.left, r.top, r.width, r.height].map(Math.round);
    })(),
  };
  root.scrollTo(0, 0);
  document.body.scrollTo(0, 0);
  return result;
})()`;

const failures: string[] = [];
const widths = [375, 390, 430, 669];
for (const width of widths) {
  await call("Emulation.setDeviceMetricsOverride", {
    width,
    height: 869,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  const click = (text: string) =>
    `[...document.querySelectorAll("button")].find((b) =>
      b.textContent.trim() === ${JSON.stringify(text)})?.click()`;
  const steps: [string, string][] = [
    ["list", `location.hash = "#/"`],
    ["session", `location.hash = "#/s/${id}"`],
    ["chat", click("Chat")],
    ["details", `document.querySelector(".details-toggle")?.click()`],
  ];
  for (const [name, step] of steps) {
    await evaluate(step);
    await sleep(800);
    const m = await evaluate(measure);
    const problems = [];
    if (m.scrollWidth > m.innerWidth) {
      problems.push(`scrollWidth ${m.scrollWidth} > ${m.innerWidth}`);
    }
    const fills = [0, 0, m.innerWidth, m.innerHeight];
    if (m.app.some((v: number, i: number) => v !== fills[i])) {
      problems.push(`the app is ${m.app}, not the screen ${fills}`);
    }
    if (m.panning.length) {
      problems.push(`pans sideways: ${m.panning.join(", ")}`);
    }
    if (m.scrollX !== 0 || m.scrollY !== 0) {
      problems.push(`the page scrolled to ${m.scrollX},${m.scrollY}`);
    }
    const line = `${width} ${name}: ${
      problems.length ? problems.join("; ") : "ok"
    }${m.wide.length ? ` (past the edge: ${m.wide.join(", ")})` : ""}`;
    console.log(line);
    if (problems.length) failures.push(line);
    if (shots) {
      const { data } = await call("Page.captureScreenshot", {});
      await Deno.writeFile(
        join(shots, `${width}-${name}.png`),
        Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
      );
    }
  }
}

ws.close();
browser.kill();
await browser.status;
await server.stop();
await host.stop();
store.close();
for (const dir of [dataDir, workDir, profile]) {
  await Deno.remove(dir, { recursive: true }).catch(() => {});
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
