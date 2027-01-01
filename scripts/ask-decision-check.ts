// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks that a decision reads cold: one put on a card with `ask_decision`
 * shows its decision, why and each option beside what it means, on the
 * session's page, the dashboard and a phone's width; words from its box
 * leave it standing; choosing an option gives the agent "Decided: … →
 * <label>" and takes it down. And a question asked in prose, restated at
 * the end of later reports, shows on the dashboard with the message that
 * first asked it and how often it was asked. It runs a throwaway host in a
 * temporary data directory with fake providers (no agent, no quota) and
 * loads the page in a headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/ask-decision-check.ts [screenshot.png [phone.png]]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { claudeEvents, FakeDriver } from "../test/fake-driver.ts";

const [shot, phoneShot] = Deno.args;
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const dataDir = await Deno.makeTempDir({ prefix: "helm-ask-decision-" });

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
const key = loadLocalKey(dataDir);
const server = serve({
  host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "ask-decision-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({
  prefix: "helm-ask-decision-chrome-",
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
const DECISION = "Archive: how should a closed account's text leave it?";
const cardsText = `[...document.querySelectorAll(".decision-card")]
  .map((c) => c.textContent.replace(/\\s+/g, " ").trim())`;
const cardWith = async (words: string): Promise<string> =>
  ((await evaluate(cardsText)) as string[]).find((t) => t.includes(words)) ??
    "";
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

try {
  const id = await start(1, "Plan the account clean-up");
  const call = await claude.tool(id, "ask_decision", {
    id: "archive-cleanup",
    decision: DECISION,
    why: "The terms forbid keeping an account's text after it is closed, " +
      "and the archive holds most of it. It must be settled before launch.",
    options: [
      { label: "Cut rows out", means: "Fast; not forward compatible." },
      {
        label: "Move text to a separate store",
        means: "6 to 8 days; touches another owner's engine.",
        recommended: true,
      },
      {
        label: "Hide rows",
        means: "2 days; the policy must say the text is kept.",
      },
    ],
    more: "The archive is 40 GB, of which 30 GB is message text.",
  });
  expect(!call.isError, `ask_decision is taken (${call.text})`);
  finish(id, "The archive decision is on its card.");

  // A question asked in prose, restated at the end of two later reports.
  const prose = await start(2, "Tidy the importer");
  finish(
    prose,
    "Two ways to tidy the importer: rewrite its parser, or wrap it. The " +
      "rewrite is a week and removes the old format.\n\n" +
      "Do you approve the rewrite of the importer's parser?",
  );
  for (const news of ["Tests pass.", "Nothing new."]) {
    finish(
      prose,
      `${news}\n\nStill open: do you approve the rewrite of the ` +
        "importer's parser?",
    );
  }
  await sleep(300);

  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call_("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/dashboard"`);
  await sleep(800);
  // Each row opens its cards on Answer, one row at a time.
  const openRow = async () => {
    await evaluate(`[...document.querySelectorAll("button")]
      .find((b) => b.textContent.trim() === "Answer" &&
        !b.closest(".decision-card"))?.click()`);
    await sleep(400);
  };
  await openRow();
  await capture(Deno.env.get("DASH_SHOT"));
  const asked = await cardWith("rewrite of the importer");
  expect(
    asked.includes("asked 3 times since"),
    `the dashboard's card says how often it was asked (${asked.slice(0, 80)})`,
  );
  expect(
    asked.includes("Two ways to tidy the importer"),
    "the dashboard's card shows what was said when it was first asked",
  );
  await openRow();
  const dashCard = await cardWith(DECISION);
  expect(
    dashCard.includes("The terms forbid") &&
      dashCard.includes("6 to 8 days"),
    `the dashboard shows the decision with its why and what options mean (${dashCard})`,
  );

  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(800);
  const card = await cardWith(DECISION);
  expect(card.startsWith("Decide"), "the session shows a Decide card");
  expect(
    card.includes("The terms forbid") && card.includes("Cut rows out") &&
      card.includes("Fast; not forward compatible.") &&
      card.includes("Recommended"),
    "the card carries its why, each option's meaning and the recommended one",
  );
  await capture(shot);
  await call_("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await evaluate(
    `document.querySelector('button[aria-label="Hide details"]')?.click()`,
  );
  await sleep(500);
  await evaluate(
    `document.querySelector(".decision-card")?.scrollIntoView()`,
  );
  await sleep(200);
  const wide = await evaluate(
    `document.documentElement.scrollWidth > innerWidth`,
  );
  expect(!wide, "at a phone's width the card does not overflow");
  await capture(phoneShot);
  await call_("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });

  // Words from its box are discussion: the card stands.
  claude.calls = [];
  await evaluate(`(() => {
    const card = [...document.querySelectorAll(".decision-card")]
      .find((c) => c.textContent.includes(${JSON.stringify(DECISION)}));
    const area = card.querySelector("textarea");
    area.value = "What are the downsides of the separate store?";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    [...card.querySelectorAll(".decision-reply button")]
      .find((b) => b.textContent.trim().startsWith("Send")).click();
  })()`);
  await sleep(1000);
  const said = claude.calls.find((c) => c.method === "prompt") as any;
  expect(
    said?.input.text.includes("What are the downsides") &&
      said?.input.text.includes("still"),
    `its words reach the agent, told the card stands (${said?.input.text})`,
  );
  finish(id, "Its downsides: it touches another owner's engine.");
  await sleep(600);
  expect(
    (await cardWith(DECISION)).includes("Move text to a separate store"),
    "the card still stands after the discussion",
  );

  claude.calls = [];
  await evaluate(`[...document.querySelectorAll(".decision-card")]
    .find((c) => c.textContent.includes(${JSON.stringify(DECISION)}))
    .querySelectorAll("button").forEach((b) => {
      const label = [...b.childNodes].filter((n) => n.nodeType === 3)
        .map((n) => n.textContent).join("").trim();
      if (label === "Move text to a separate store") b.click();
    })`);
  await sleep(1000);
  const told = claude.calls.find((c) => c.method === "prompt") as any;
  expect(
    told?.input.text.startsWith(
      `Decided: ${DECISION} → Move text to a separate store`,
    ) ?? false,
    `a choice gives the agent "Decided: … → <label>" (${told?.input.text})`,
  );
  finish(id, "Building the separate store.");
  await sleep(600);
  expect(!(await cardWith(DECISION)), "the decided card is gone");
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
