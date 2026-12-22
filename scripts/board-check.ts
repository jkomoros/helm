// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks a session's status board: at the top of its overview, workstream
 * rows with counts and a bar that open to their items, a linked child's live
 * status beside the agent's word, and a conflict flagged; and its line on the
 * dashboard. It runs a throwaway host with the fake driver (no agent, no
 * quota) and loads the page in a headless Chrome on a profile of its own, at
 * desktop width and at 382px.
 *
 *   deno run -A scripts/board-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-board-" });

const r = await rig();
r.clock.now = Date.now() - 40 * 60_000;
const id = await r.start("roll out the new sync engine");
await r.execute({
  kind: "set-goal",
  sessionId: id,
  text: "Roll the new sync engine out to every client, green on main.",
});
const api = await r.spawn(id, { name: "Sync API", prompt: "build the API" });
const web = await r.spawn(id, { name: "Web client", prompt: "wire the web" });
const old = await r.spawn(id, { name: "Old migration", prompt: "migrate" });
await settle();
r.finish(old, "Migration script written; superseded by the new plan.");
await settle();
await r.execute({ kind: "archive", sessionId: old, archived: true });
await settle();
const set = await r.driver.tool(id, "set_status_board", {
  title: "Sync engine rollout",
  state: "Server half landed; clients in flight",
  sections: [
    {
      title: "Server",
      items: [
        { text: "Storage schema v2", state: "done", ref: "a1b2c3d" },
        { text: "Conflict resolver", state: "done" },
        {
          id: "api",
          text: "Sync API",
          state: "doing",
          session: api,
          owner: "child",
        },
        { text: "Load test at 10k clients", state: "todo" },
      ],
    },
    {
      title: "Clients",
      items: [
        { id: "web", text: "Web client", state: "doing", session: web },
        {
          text: "iOS client",
          state: "blocked",
          note: "Needs the API's auth scheme decided",
        },
        { text: "Android client", state: "todo" },
      ],
    },
    {
      title: "Migration",
      items: [
        {
          id: "migrate",
          text: "Backfill old records",
          state: "doing",
          session: old,
        },
        {
          text: "Dual-write period",
          state: "waiting",
          note: "Two weeks of dual writes before cutover",
        },
      ],
    },
    {
      title: "Docs",
      items: [
        {
          text: "Guide for client authors",
          state: "done",
          url: "https://example.com/guide",
        },
        { text: "Changelog", state: "done" },
        { text: "Video walkthrough", state: "dropped" },
      ],
    },
  ],
  blockers: ["The auth scheme for the API is undecided"],
  next: ["Land the Sync API", "Start the load test"],
});
if (set.isError) throw new Error(set.text);
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "progress-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-progress-chrome-" });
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
const call0 = (method: string, params = {}) => send(method, params, page);
const evaluate = async (expression: string): Promise<any> =>
  (await call0("Runtime.evaluate", {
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
  const { data } = await call0("Page.captureScreenshot", {});
  const path = `${shot}-${name}.png`;
  await Deno.writeFile(
    path,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  console.log(`screenshot: ${path}`);
};
const visit = async (id: string) => {
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1000);
};
try {
  await call0("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 1300,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call0("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await visit(id);
  const seen = await evaluate(`(() => {
    const b = document.querySelector(".ov-board");
    return {
      title: b?.querySelector("h2")?.textContent.trim(),
      rows: [...(b?.querySelectorAll(".board-section") ?? [])].map((s) => ({
        open: s.classList.contains("open"),
        count: s.querySelector(".board-row-count")?.textContent.trim(),
      })),
      live: [...(b?.querySelectorAll(".board-live") ?? [])].map((e) => e.textContent.trim().replace(/\\s+/g, " ")),
      conflict: b?.querySelector(".board-conflict")?.textContent.trim(),
      blockers: b?.querySelectorAll(".board-blockers li").length,
    };
  })()`);
  console.log(JSON.stringify(seen, null, 1));
  expect(seen.title === "Sync engine rollout", "the board heads the overview");
  expect(
    JSON.stringify(seen.rows.map((each: any) => each.open)) ===
      JSON.stringify([true, true, true, false]),
    "rows with work in hand open by themselves; Docs stays shut",
  );
  expect(seen.rows[3]?.count === "2/2", "dropped items do not count");
  expect(
    seen.live.some((each: string) => /working/.test(each)),
    "a linked child shows its live status",
  );
  expect(
    /archived/.test(seen.conflict ?? ""),
    `an archived child under "doing" is flagged (${seen.conflict})`,
  );
  expect(seen.blockers === 1, "the blocker is listed");
  await capture("overview");
  await call0("Emulation.setDeviceMetricsOverride", {
    width: 382,
    height: 1100,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(600);
  // The rail covers a phone's page: shut it, as the user would.
  await evaluate(
    `document.querySelector(".details-toggle.open")?.click(); document.querySelector(".details-rail button[aria-label*=Close], .details-rail .close")?.click()`,
  );
  await sleep(600);
  expect(
    await evaluate(
      `document.documentElement.scrollWidth <= window.innerWidth + 1`,
    ),
    "nothing overflows at 382px",
  );
  await capture("narrow");
  await evaluate(`location.hash = "#/dashboard"`);
  await sleep(1000);
  const line = await evaluate(
    `document.querySelector(".dash-boards .dash-row-line")?.textContent.trim()`,
  );
  expect(
    line === "Sync engine rollout · 4/11 done · 1 blocked",
    `the dashboard lists it in a line (${line})`,
  );
  await capture("dashboard");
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
