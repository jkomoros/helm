// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the paged question panel (`question-pages-view.ts`) in a real
 * page: three decision cards of one session are one card of pages, picked
 * by key, summed up, and sent as one message that leaves the one left open
 * standing; a prose ask listing separate decisions is a page each, not one
 * choice among them, and fits a phone; an AskUserQuestion of three
 * questions is pages its card's Send answers. A throwaway host with fake
 * providers, in a temporary data directory, and a headless Chrome.
 *
 *   DESK_SHOT=a.png SUMMARY_SHOT=b.png PHONE_SHOT=c.png HELD_SHOT=d.png \
 *     deno run -A scripts/question-pages-check.ts
 */

import { join } from "node:path";
import { DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { claudeEvents, FakeDriver } from "../test/fake-driver.ts";

const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-question-pages-" });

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
    // The prose ask is to be seen as it stands, not sent back for a card.
    bus: { ...DEFAULT_BUS_CONFIG, askGate: false },
  },
  resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
});
await host.start();
const key_ = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key_,
  assets: new PageAssets(await buildPage(codeDir), "question-pages-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-question-pages-chrome-",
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
const capture = async (path: string | undefined) => {
  if (!path) return;
  const { data } = await call_("Page.captureScreenshot", {});
  await Deno.writeFile(
    path,
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
  );
  console.log(`screenshot: ${path}`);
};
const start = async (n: number, prompt: string) =>
  (await host.execute({
    id: `c${n}`,
    kind: "start",
    trustDirectory: true,
    cwd: dataDir,
    prompt,
    issuedBy: "local",
  } as never)).sessionId!;
const finish = (id: string, text: string) => {
  claude.emit(id, claudeEvents.assistant(text));
  claude.emit(id, claudeEvents.result(text));
};
const phone = (on: boolean) =>
  call_(
    "Emulation.setDeviceMetricsOverride",
    on
      ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
      : { width: 1100, height: 900, deviceScaleFactor: 2, mobile: false },
  );
const pages = `document.querySelector(".qpages")`;
const panelText = () =>
  evaluate(`(${pages}?.textContent ?? "").replace(/\\s+/g, " ").trim()`);
const key = async (k: string) => {
  await evaluate(`(() => {
    const panel = ${pages};
    const page = panel.querySelector(".qpage:not([hidden])");
    const target = page?.querySelector("input") ?? panel;
    target.focus();
    target.dispatchEvent(new KeyboardEvent("keydown",
      { key: ${JSON.stringify(k)}, bubbles: true }));
  })()`);
  await sleep(250);
};
const click = async (label: string) => {
  await evaluate(`[...${pages}.querySelectorAll("button")]
    .find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}))
    ?.click()`);
  await sleep(300);
};
const lastPrompt = () =>
  (claude.calls.filter((c) => c.method === "prompt").at(-1) as any)?.input
    .text as string | undefined;
const brief = (id: string, decision: string, why: string) => ({
  id,
  decision,
  why,
  options: [
    { label: "Yes", means: "Do it now, before launch.", recommended: true },
    { label: "No", means: "Leave it for after launch." },
  ],
});

try {
  // 1. Three decision cards from one session: one card of pages.
  const decide = await start(1, "Plan the launch");
  for (
    const [id, decision] of [
      ["ceiling", "Add a ceiling on exposure to any one host?"],
      ["regions", "Take the first sponsors only from cleared regions?"],
      ["vendor", "Send the vendor question first?"],
    ]
  ) {
    const call = await claude.tool(
      decide,
      "ask_decision",
      brief(id, decision, "It changes what launches, so it is yours."),
    );
    expect(!call.isError, `ask_decision ${id} is taken`);
  }
  finish(decide, "Three decisions are on their cards.");
  await sleep(300);
  await phone(false);
  await call_("Page.navigate", { url: `${base}/#key=${key_}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${decide}"`);
  await sleep(900);
  const first = await panelText();
  expect(
    first.includes("1 of 3") && first.includes("Add a ceiling") &&
      first.includes("Do it now, before launch.") &&
      first.includes("Recommended"),
    `three cards are one card of pages, page 1 of 3 in full (${
      first.slice(0, 120)
    })`,
  );
  const cards = await evaluate(
    `document.querySelectorAll(".decision-card").length`,
  );
  expect(cards === 1, `one card, not three (${cards})`);
  await capture(Deno.env.get("DESK_SHOT"));
  await key("1");
  expect(
    (await panelText()).includes("2 of 3"),
    "the 1 key picks Yes and moves on",
  );
  await key("ArrowRight");
  await key("2");
  const summary = await panelText();
  expect(
    summary.includes("Your answers") && summary.includes("Left open"),
    `the last page sums up, one left open (${summary.slice(0, 200)})`,
  );
  await capture(Deno.env.get("SUMMARY_SHOT"));
  claude.calls = [];
  await click("Send 2 of 3");
  await sleep(700);
  const told = lastPrompt() ?? "";
  expect(
    told.includes(
      "Decided: Add a ceiling on exposure to any one host? → Yes",
    ) &&
      told.includes("Decided: Send the vendor question first? → No") &&
      told.includes("still stands"),
    `one message decides two and says the third stands (${told})`,
  );
  finish(decide, "Noted.");
  await sleep(600);
  const left = await evaluate(`[...document.querySelectorAll(".decision-card")]
    .map((c) => c.textContent.replace(/\\s+/g, " ").trim())`) as string[];
  expect(
    left.length === 1 && left[0].includes("cleared regions") &&
      !left.join(" ").includes("Add a ceiling"),
    `the one left open stands, alone (${left.join(" | ").slice(0, 160)})`,
  );

  // 2. A prose ask listing separate decisions: a page each, Yes or No.
  const prose = await start(2, "Write the spec");
  finish(
    prose,
    "The spec is done.\n\n**Still open for you**\n" +
      "1. A ceiling on the service's exposure to any one host (I recommend " +
      "adding a simple one).\n" +
      "2. First sponsors only from cleared regions (I recommend yes).\n" +
      "3. The vendor question, sent first (I recommend yes; I can draft it " +
      "for you to send).\n\nWhich of these three do you want?",
  );
  await sleep(300);
  await evaluate(`location.hash = "#/s/${prose}"`);
  await sleep(900);
  const asked = await panelText();
  expect(
    asked.includes("1 of 3") &&
      asked.includes("Recommended: adding a simple one"),
    `the prose list is a page each (${asked.slice(0, 160)})`,
  );
  const exclusive = await evaluate(`[...document.querySelectorAll(
    ".decision-answers button")].map((b) => b.textContent.trim())`);
  expect(
    (exclusive as string[]).every((t) => !t.startsWith("1.")),
    `no item is a button of its own (${JSON.stringify(exclusive)})`,
  );
  await phone(true);
  await evaluate(
    `document.querySelector('button[aria-label="Hide details"]')?.click()`,
  );
  await sleep(500);
  await evaluate(`${pages}.scrollIntoView()`);
  await capture(Deno.env.get("PHONE_SHOT"));
  const wide = await evaluate(
    `document.documentElement.scrollWidth > innerWidth`,
  );
  expect(!wide, "at a phone's width the pages do not overflow");
  await key("1");
  await key("1");
  claude.calls = [];
  await click("Send");
  await sleep(700);
  const answered = lastPrompt() ?? "";
  expect(
    answered.includes(
      "1. A ceiling on the service's exposure to any one host: Yes",
    ) &&
      answered.includes("3. The vendor question, sent first: left open"),
    `one message answers each in turn (${answered})`,
  );
  await phone(false);

  // 3. One AskUserQuestion of three questions: pages, the bar sends.
  const quiz = await start(3, "Set it up");
  const ran = claude.ask(quiz, "AskUserQuestion", {
    questions: ["Which colour?", "Which size?", "Ship it today?"].map(
      (question) => ({
        question,
        header: question.split(" ")[1].replace("?", ""),
        multiSelect: false,
        options: [
          { label: "The first", description: "What most pick." },
          { label: "The second", description: "The other one." },
        ],
      }),
    ),
  });
  await sleep(400);
  await evaluate(`location.hash = "#/s/${quiz}"`);
  await sleep(900);
  const quizText = await panelText();
  expect(
    quizText.includes("1 of 3") && quizText.includes("What most pick."),
    `the three questions are pages (${quizText.slice(0, 120)})`,
  );
  await key("2");
  await key("ArrowRight");
  await key("1");
  await capture(Deno.env.get("HELD_SHOT"));
  await evaluate(
    `document.querySelector(".held-allow, .held-actions button.primary")?.click()`,
  );
  const outcome = await Promise.race([ran, sleep(3000).then(() => null)]);
  const answers = (outcome as any)?.native?.updatedInput?.answers ?? {};
  expect(
    answers["Which colour?"] === "The second" &&
      answers["Ship it today?"] === "The first" &&
      String(answers["Which size?"]).startsWith("Not answered"),
    `Send answers each, one skipped (${JSON.stringify(answers)})`,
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
