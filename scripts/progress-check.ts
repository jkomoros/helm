// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the overview's Progress section for a long-running session: its
 * plan as a checklist, the newest steps a line each, the turn's counts, and
 * the turn before's question folded as "from the previous turn" rather than
 * shown as asked now. It runs a throwaway host with the fake driver (no
 * agent, no quota) and loads the page in a headless Chrome on a profile of
 * its own.
 *
 *   deno run -A scripts/progress-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-progress-" });

const r = await rig();
r.clock.now = Date.now() - 50 * 60_000;
const tick = (minutes: number) => r.clock.now += minutes * 60_000;
const id = await r.start("propose a layering refactor");
await r.execute({
  kind: "set-goal",
  sessionId: id,
  text: "Land slices 1-3 of the layering refactor, each green on main.",
});
r.finish(id, "The plan has three slices. Should we kick off Slices 1-3 now?");
await settle();
tick(3);
await r.execute({ kind: "prompt", sessionId: id, text: "Yes, go ahead." });
await settle();
const say = (event: unknown) => r.driver.emit(id, event);
let n = 0;
const call = async (
  name: string,
  input: Record<string, unknown>,
  output = "ok",
  minutes = 1,
) => {
  const tool = `t${++n}`;
  say(claudeEvents.toolUse(name, tool, input));
  tick(minutes);
  say(claudeEvents.toolResult(tool, output));
  await settle();
};
const todos = (doing: number) => ({
  todos: [
    "Inspect the modules",
    "Slice 1: extract src/shared",
    "Slice 2a: incremental folds",
    "Slice 2b: AccountPool",
    "Slice 3: workspace namespaces",
  ].map((content, index) => ({
    content,
    activeForm: content,
    status: index < doing
      ? "completed"
      : index === doing
      ? "in_progress"
      : "pending",
  })),
});
await call("TodoWrite", todos(1));
for (const file of ["model.ts", "update.ts", "layering_test.ts"]) {
  await call("Edit", { file_path: `/w/src/shared/${file}` });
}
await call(
  "Bash",
  { command: "deno task test" },
  "ok | 1806 passed | 0 failed",
  2,
);
await call(
  "Bash",
  { command: 'git commit -am "Layering slice 1: extract src/shared"' },
  "[slice-1 1a2b3c4] Layering slice 1: extract src/shared",
);
await call(
  "Bash",
  { command: "gh pr create --fill" },
  "https://github.com/acme/app/pull/175",
);
await call("Bash", { command: "gh pr merge 175 --squash" }, "Merged", 3);
await call("TodoWrite", todos(3));
for (const file of ["folds.ts", "store.ts", "bus.ts"]) {
  await call("Edit", { file_path: `/w/src/host/${file}` });
}
await call(
  "Bash",
  { command: 'git commit -am "Layering slice 2a: incremental folds"' },
  "[slice-2a 9f8e7d6] Layering slice 2a: incremental folds",
);
await call(
  "Bash",
  { command: "gh pr create --fill" },
  "https://github.com/acme/app/pull/176",
);
await call("Bash", { command: "gh pr merge 176 --squash" }, "Merged", 2);
await call("Edit", { file_path: "/w/src/host/account-pool.ts" });
await call(
  "Bash",
  { command: "deno task check" },
  "error: TS2322 in host.ts",
);
say(claudeEvents.toolUse("Bash", "t-run", { command: "deno task test" }));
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
  // The turn before's question is an answer to the user's first message:
  // its card stays until they have it, but offers no box to answer again.
  expect(
    await evaluate(
      `!!document.querySelector(".answer-card") && !document.querySelector(".answer-card .send-draft")`,
    ),
    "the answered question's card offers no answer box",
  );
  await capture("answer");
  // Once they have it, the turn before's last word folds as from then.
  const end = r.host.sessionOverview(id)!.answers![0].end;
  await r.execute({ kind: "ack-answer", sessionId: id, answer: end });
  await settle();
  await sleep(800);
  const seen = await evaluate(`(() => {
    const p = document.querySelector(".ov-progress");
    return {
      plan: [...(p?.querySelectorAll(".turn-plan li") ?? [])].map((li) => li.className),
      steps: [...(p?.querySelectorAll(".turn-steps .step-text") ?? [])].map((e) => e.textContent.trim().replace(/\\s+/g, " ")),
      stats: p?.querySelector("header .muted")?.textContent.trim(),
      more: p?.querySelector("button.more")?.textContent.trim(),
      previous: document.querySelector(".ov-card.latest.previous.shut header")?.textContent.trim().replace(/\\s+/g, " "),
      first: document.querySelector(".overview > .ov-progress") !== null,
    };
  })()`);
  console.log(JSON.stringify(seen, null, 1));
  expect(
    JSON.stringify(seen.plan) ===
      JSON.stringify(["done", "done", "done", "doing", "todo"]),
    "the plan is a checklist: 3 done, 1 under way, 1 to do",
  );
  expect(seen.steps.length === 6, "six steps shown");
  expect(
    /ran deno task check/.test(seen.steps[0] ?? ""),
    "newest step first",
  );
  expect(
    /2 commits/.test(seen.stats ?? "") &&
      /merged #175, #176/.test(seen.stats ?? ""),
    `the turn's counts (${seen.stats})`,
  );
  expect(/earlier step/.test(seen.more ?? ""), "more opens Chat");
  expect(
    /from the previous turn/.test(seen.previous ?? ""),
    `the old question is folded as from the previous turn (${seen.previous})`,
  );
  await capture("overview");
  // Something said this turn is the latest reply, current, not folded.
  say(claudeEvents.assistant("Slices 1 and 2a are merged; on to 2b."));
  await settle();
  await sleep(800);
  expect(
    await evaluate(
      `!document.querySelector(".ov-card.latest.previous") && /on to 2b/.test(document.querySelector(".ov-card.latest")?.textContent ?? "")`,
    ),
    "this turn's own words show as the latest reply",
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
