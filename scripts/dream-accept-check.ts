// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the card a park on `dream-accepted` puts up: the dream's title and
 * body, with Accept and Drop, on the session itself; Accept accepts the
 * dream, as Dreams' own button does, and the wait wakes the session. It runs a
 * throwaway host in a temporary data directory with fake providers (no
 * agent, no quota) and loads the page in a headless Chrome on a profile of
 * its own.
 *
 *   deno run -A scripts/dream-accept-check.ts [screenshot.png]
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
const dataDir = await Deno.makeTempDir({ prefix: "helm-dream-accept-" });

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
  assets: new PageAssets(await buildPage(codeDir), "dream-accept-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-dream-accept-chrome-",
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
const dreamOf = (title: string) =>
  host.describe().dreams.find((d) => d.title === title);

try {
  const started = await host.execute({
    id: "c1",
    kind: "start",
    trustDirectory: true,
    cwd: dataDir,
    prompt: "Split the big modules",
    issuedBy: "local",
  } as never);
  const id = started.sessionId!;
  const title = "Split host.ts along its seams";
  const proposed = await claude.tool(id, "propose_dream", {
    title,
    body: "The host is **too big** to review. Split it by concern; no " +
      "behaviour changes.",
    kind: "build",
    size: "M",
    risk: "safe",
  });
  expect(!proposed.isError, `propose_dream is taken (${proposed.text})`);
  const dream = dreamOf(title)!;
  const parked = await claude.tool(id, "park_until", {
    conditions: [{ kind: "helm", action: "dream-accepted", id: dream.id }],
    summary: "you accept the split, so it can land",
  });
  expect(!parked.isError, `park_until is taken (${parked.text})`);
  claude.emit(id, claudeEvents.assistant("Parked until you accept it."));
  claude.emit(id, claudeEvents.result("Parked until you accept it."));
  await sleep(300);

  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 760,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  const row = await evaluate(`[...document.querySelectorAll(".needs-item")]
    .map((r) => r.textContent.replace(/\\s+/g, " ").trim()).join(" | ")`);
  expect(
    String(row).includes(title),
    `Needs you names the dream (${row})`,
  );
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(800);

  const card = await evaluate(`(() => {
    const card = [...document.querySelectorAll(".decision-card")]
      .find((c) => c.textContent.includes(${JSON.stringify(title)}));
    if (!card) return null;
    return {
      text: card.textContent.replace(/\\s+/g, " ").trim(),
      buttons: [...card.querySelectorAll(".decision-answers button")]
        .map((b) => [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim()),
    };
  })()`);
  expect(card !== null, "the session shows the dream's card");
  expect(card?.text.includes("too big") ?? false, "the card shows its body");
  expect(
    card?.buttons.includes("Accept") && card?.buttons.includes("Drop"),
    `Accept and Drop (${card?.buttons})`,
  );

  if (shot) {
    const { data } = await call_("Page.captureScreenshot", {});
    await Deno.writeFile(
      shot,
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    console.log(`screenshot: ${shot}`);
  }

  claude.calls = [];
  await evaluate(`[...document.querySelectorAll(".decision-card button")]
    .find((b) => [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim() === "Accept").click()`);
  await sleep(1500);
  expect(dreamOf(title)?.accepted === true, "the dream is accepted");
  const woke = claude.calls.find((c) =>
    c.method === "prompt" && c.id === id
  ) as any;
  expect(
    woke?.input.text.includes("accepted") ?? false,
    `the session wakes, told it was accepted (${woke?.input.text})`,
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
