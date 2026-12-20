// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the dashboard (`#/dashboard`, docs/dashboard.md) on a phone and a
 * foldable opened out: Needs you across sessions with its cards to answer in
 * place, the sessions at work with their newest step, Waiting on others,
 * Lately, and the machine's lines. It runs a throwaway host with the fake
 * driver (no agent, no quota) and loads the page in a headless Chrome on a
 * profile of its own.
 *
 *   deno run -A scripts/dashboard-check.ts [screenshot-prefix]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { rig, settle } from "../test/bus-rig.ts";
import { claudeEvents } from "../test/fake-driver.ts";

const shot = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-dashboard-" });

const r = await rig();
r.clock.now = Date.now() - 40 * 60_000;
const tick = (minutes: number) => r.clock.now += minutes * 60_000;
let n = 0;
const call = async (
  id: string,
  name: string,
  input: Record<string, unknown>,
  output = "ok",
) => {
  const tool = `t${++n}`;
  r.driver.emit(id, claudeEvents.toolUse(name, tool, input));
  tick(1);
  r.driver.emit(id, claudeEvents.toolResult(tool, output));
  await settle();
};
const todos = (items: string[], doing: number) => ({
  todos: items.map((content, index) => ({
    content,
    activeForm: content,
    status: index < doing
      ? "completed"
      : index === doing
      ? "in_progress"
      : "pending",
  })),
});

// Done lately: a landing, unread.
const landed = await r.start("tidy the docs index");
await call(landed, "Bash", { command: "gh pr merge 20 --squash" }, "Merged");
r.finish(landed, "Merged PR #20; the docs index is tidy.");
await settle();
tick(2);

// Waits on the user: a yes/no question, an approval, a draft to send.
const question = await r.start("rename the config flag");
r.finish(
  question,
  "Both spellings work. Should I keep the old name as an alias?",
);
await settle();
const approval = await r.start("upgrade the date library");
const asked = await r.driver.tool(approval, "request_approval", {
  act: "Merge PR #12 (squash) in acme/app",
  detail: "Tests pass; one file changed.",
  link: "https://example.com/acme/app/pull/12",
});
if (asked.isError) throw new Error(asked.text);
r.finish(approval, "Opened PR #12. It needs your go to merge.");
await settle();
const draft = await r.start("ask about the API quota");
const drafted = await r.driver.tool(draft, "ask_user_to_send", {
  to: "bob",
  via: "chat",
  message: "Could we raise the API quota for the import job this week?",
});
if (drafted.isError) throw new Error(drafted.text);
r.finish(draft, "A message to bob waits for you to send.");
await settle();

// Waiting on others: a draft the user sent, its reply not back yet.
const sent = await r.start("docs site refresh");
const sentDraft = await r.driver.tool(sent, "ask_user_to_send", {
  to: "alice",
  via: "email",
  message: "Could you review the new docs landing page?",
});
if (sentDraft.isError) throw new Error(sentDraft.text);
r.finish(sent, "A message to alice waits for you to send.");
await settle();
await r.execute({ kind: "set-read", sessionId: sent, state: "done" });
await settle();

// At work: two sessions mid-turn, one with a todo list.
const refactor = await r.start("layering refactor, slices 1-3");
const steps = [
  "Inspect the modules",
  "Slice 1: extract src/shared",
  "Slice 2: incremental folds",
  "Slice 3: workspace namespaces",
];
await call(refactor, "TodoWrite", todos(steps, 2));
await call(refactor, "Edit", { file_path: "/w/src/host/folds.ts" });
await call(
  refactor,
  "Bash",
  { command: "deno task test" },
  "ok | 1806 passed | 0 failed",
);
const flaky = await r.start("fix the flaky upload test");
await call(flaky, "Read", { file_path: "/w/test/upload_test.ts" });
await call(flaky, "Edit", { file_path: "/w/test/upload_test.ts" });
r.driver.emit(
  flaky,
  claudeEvents.toolUse("Bash", "t-run", {
    command: "deno test upload_test.ts",
  }),
);
await settle();
r.clock.now = Date.now();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "dashboard-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-dashboard-chrome-" });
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
const size = (width: number, height: number, mobile: boolean) =>
  call0("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 2,
    mobile,
  });
try {
  await size(1100, 800, false);
  await call0("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  // The entry point and the shortcut, on a desktop.
  expect(
    await evaluate(
      `!!document.querySelector('.sidebar a.dashboard-button[href="#/dashboard"]')`,
    ),
    "the sidebar header links to the dashboard",
  );
  for (const key of ["g", "d"]) {
    await call0("Input.dispatchKeyEvent", { type: "keyDown", key, text: key });
    await call0("Input.dispatchKeyEvent", { type: "keyUp", key });
  }
  await sleep(500);
  expect(
    await evaluate(`location.hash === "#/dashboard"`),
    "g d opens the dashboard",
  );
  expect(
    await evaluate(
      `getComputedStyle(document.querySelector(".sidebar")).display === "none"`,
    ),
    "the dashboard takes the whole width",
  );
  const seen = await evaluate(`(() => {
    const text = (s) => [...document.querySelectorAll(s)].map((e) => e.textContent.trim().replace(/\\s+/g, " "));
    return {
      needs: text(".dash-needs .session-title"),
      answers: text(".dash-needs .dash-answer"),
      working: text(".dash-working .dash-row"),
      awaiting: text(".dash-awaiting .awaiting-row"),
      recent: text(".dash-recent .dash-row"),
      sum: text(".dash-sum")[0],
      wake: document.querySelector(".dash-wake")?.className,
    };
  })()`);
  console.log(JSON.stringify(seen, null, 1));
  expect(seen.needs.length === 3, "three items need the user");
  expect(seen.answers.length >= 2, "approval and draft offer Answer here");
  expect(
    seen.working.some((each: string) =>
      /layering/.test(each) && /1806 passed/.test(each) && /2\/4/.test(each)
    ),
    "the refactor shows its newest step and 2/4",
  );
  expect(
    seen.working.some((each: string) => /running deno test/.test(each)),
    "the flaky fix shows the command it runs",
  );
  expect(seen.awaiting.length === 1, "one message waits on others");
  expect(
    seen.recent.some((each: string) => /tidy the docs/.test(each)),
    "the landing is under Lately",
  );
  // A phone, then a foldable opened out, both ways round.
  for (
    const [name, width, height] of [
      ["phone-382x678", 382, 678],
      ["fold-700x850", 700, 850],
      ["fold-850x700", 850, 700],
    ] as const
  ) {
    await size(width, height, true);
    await sleep(400);
    const overflow = await evaluate(
      `document.querySelector(".dashboard").scrollWidth > document.querySelector(".dashboard").clientWidth + 1`,
    );
    expect(!overflow, `no sideways scroll at ${width}x${height}`);
    await capture(name);
  }
  // Answer in place: the approval's card unfolds and approves.
  await evaluate(`(() => {
    const need = [...document.querySelectorAll(".dash-need")].find((e) => /date library/.test(e.textContent));
    need.querySelector(".dash-answer").click();
  })()`);
  await sleep(400);
  expect(
    await evaluate(
      `!!document.querySelector(".dash-need.open .decision-card button.primary")`,
    ),
    "Answer unfolds the approval card with its Approve button",
  );
  await size(382, 678, true);
  await sleep(300);
  await capture("phone-answer");
  await evaluate(
    `document.querySelector(".dash-need.open .decision-card button.primary").click()`,
  );
  await sleep(800);
  const after = await evaluate(
    `[...document.querySelectorAll(".dash-needs .session-title")].map((e) => e.textContent)`,
  );
  expect(
    !after.some((each: string) => /date library/.test(each)),
    "approved, it leaves Needs you",
  );
  // A live step reaches the dashboard without a reload.
  await call(
    refactor,
    "Bash",
    { command: 'git commit -am "Slice 2"' },
    "[s2 1a2b3c] Slice 2",
  );
  await sleep(1200);
  expect(
    await evaluate(
      `[...document.querySelectorAll(".dash-working .dash-row")].some((e) => /committed/.test(e.textContent))`,
    ),
    "a new step shows live",
  );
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
