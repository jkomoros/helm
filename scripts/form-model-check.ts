// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that the new-session form keeps the model chosen across a change of
 * profile: on a profile that offers it (by another id) it stays chosen; on
 * one that does not, the default shows with a note beside the select and a
 * chip; back on the first, the choice is there again. It runs a throwaway
 * host in a temporary data directory with fake providers (no agent, no
 * quota, never the live config) and loads the page in a headless Chrome on a
 * profile of its own.
 *
 *   deno run -A scripts/form-model-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import type { ModelDescription } from "../src/host/types.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { FakeDriver } from "../test/fake-driver.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-form-model-" });

const model = (
  id: string,
  label: string,
  extra: Partial<ModelDescription> = {},
): ModelDescription => ({
  id,
  label,
  description: "",
  resolved: null,
  secondary: false,
  default: false,
  ...extra,
});
const large = model("large", "Large 1", {
  resolved: "fake-large-1",
  default: true,
});
// The first login names Small by its alias, the second by its full id, the
// third does not offer it.
const offers: Record<string, ModelDescription[]> = {
  "claude-first": [
    large,
    model("small", "Small 1", { resolved: "fake-small-1" }),
  ],
  "claude-second": [large, model("fake-small-1", "Small 1")],
  "claude-third": [large],
};
const claude = new FakeDriver("claude");
claude.modelsFor = (dir) =>
  Object.entries(offers).find(([name]) => dir?.endsWith(name))?.[1];
const profiles = Object.keys(offers).map((name) => `~/.${name}`);
const store = new Store(join(dataDir, "helm.db"));
const host = new AgentHost({
  store,
  drivers: [claude, new FakeDriver("codex"), new FakeDriver("antigravity")],
  config: {
    profiles,
    defaultProfile: profiles[0],
    defaultMode: "auto",
    defaultSandbox: true,
    idleReleaseMinutes: 0,
    dataDir,
    // On, so the profiles are probed for their models at start; there are
    // no sessions to resume.
    resumeInterrupted: true,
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
  assets: new PageAssets(await buildPage(codeDir), "form-model-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-form-model-chrome-",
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
const form = () =>
  evaluate(`(() => {
    const f = document.querySelector("form.new-session");
    f?.querySelector("details.advanced")?.setAttribute("open", "");
    return {
      profile: f?.querySelector("select[name=profile]")?.value,
      model: f?.querySelector("select[name=model]")?.value,
      note: f?.querySelector(".model-note")?.textContent.trim() ?? null,
      chips: [...(f?.querySelectorAll(".advanced-chip") ?? [])]
        .map((c) => c.textContent.trim()),
    };
  })()`);
const choose = async (name: string, value: string) => {
  await evaluate(`(() => {
    const s = document.querySelector("form.new-session select[name=${name}]");
    s.value = ${JSON.stringify(value)};
    s.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await sleep(400);
};
try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(2500);
  await choose("profile", profiles[0]);
  await choose("model", "small");
  let now = await form();
  console.log(JSON.stringify(now));
  expect(now.model === "small", "Small chosen on the first");
  await choose("profile", profiles[1]);
  now = await form();
  console.log(JSON.stringify(now));
  expect(now.model === "fake-small-1", "kept on the second, by its full id");
  expect(now.note === null, "with no note");
  await choose("profile", profiles[2]);
  now = await form();
  console.log(JSON.stringify(now));
  expect(now.model === "large", "the third shows its default");
  expect(
    now.note === "Small 1 isn't offered on this account; using Large 1",
    "and says so beside the select",
  );
  expect(
    now.chips.some((c: string) => c.includes("Small 1 isn't offered here")),
    "and in a chip",
  );
  await capture("missing");
  await choose("profile", profiles[0]);
  now = await form();
  expect(now.model === "small", "back on the first, Small again");
  await call("Page.reload", {});
  await sleep(2500);
  now = await form();
  expect(now.model === "small", "and after a reload");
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
