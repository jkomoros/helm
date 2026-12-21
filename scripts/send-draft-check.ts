// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the card of a draft to send (`ask_user_to_send`): the draft shows
 * drawn from its markdown, Edit shows the markdown to change and Done draws
 * it again, Copy puts the markdown and bare HTML beside it on Chrome's real
 * clipboard (read back as written: no style, class or colour), ⌘C on the
 * drawn draft does the same, and
 * Open fills in a new GitHub issue's title and body. A code block's own copy
 * icon shows faintly before any hover, copies just the block, says "Copied",
 * and still copies where the clipboard API is missing; an agent message's
 * copy icon in Chat gives its markdown with bare HTML beside it. It runs a throwaway
 * host with the fake driver (no agent, no quota) and loads the page in a
 * headless Chrome on a profile of its own.
 *
 *   deno run -A scripts/send-draft-check.ts [screenshot-prefix]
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
const keyDir = await Deno.makeTempDir({ prefix: "helm-send-" });

const DRAFT = `**Title:** Saving a note twice loses the second edit

### Repro
1. Open a note and type \`hello\`.
2. Save, then type \`world\` and save again.
3. Reload: only \`hello\` is there.

### Expected
Both edits are kept.

\`\`\`js
await note.save("hello");
await note.save("hello world"); // lost
\`\`\`

### Notes
- Happens on every browser tried.
- Started after the autosave change.
- A **workaround**: wait a second between saves.

Thanks for looking!`;

const r = await rig();
const id = await r.start();
const outcome = await r.driver.tool(id, "ask_user_to_send", {
  to: "bob",
  via: "GitHub issue",
  message: DRAFT,
  link: "https://github.com/acme/app/issues/new",
});
if (outcome.isError) throw new Error(outcome.text);
r.finish(id, "Drafted the issue; it waits for you to file it.");
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "send-draft-check"),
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
const card = `document.querySelector(".decision-card:has(.send-draft-tools)")`;
const click = (label: string) =>
  evaluate(`[...${card}.querySelectorAll("button")]
    .find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}))
    .click()`);

try {
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1100,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${id}"`);
  await sleep(1000);
  await evaluate(`${card}?.scrollIntoView({ block: "start" })`);
  await sleep(300);

  const view = await evaluate(`(() => {
    const c = ${card};
    if (!c) return null;
    const v = c.querySelector(".send-draft-view");
    return {
      textarea: !!c.querySelector("textarea.send-draft"),
      h3: v?.querySelectorAll("h3").length ?? 0,
      code: !!v?.querySelector("pre code"),
      folded: v?.classList.contains("folded"),
      raw: v?.textContent.includes("**Title:**"),
    };
  })()`);
  expect(view !== null, "the card is there");
  expect(
    view?.h3 === 3 && view?.code,
    `drawn: headings and code (${JSON.stringify(view)})`,
  );
  expect(view?.raw === false, "no raw markdown shows");
  expect(view?.textarea === false, "no textarea until Edit");
  expect(view?.folded === true, "a long draft shows folded");
  await capture("folded");

  await click("More");
  await sleep(300);
  await capture("whole");

  await click("Edit");
  await sleep(300);
  const editing = await evaluate(`(() => {
    const a = ${card}.querySelector("textarea.send-draft");
    return { value: a?.value, focused: document.activeElement === a };
  })()`);
  expect(editing.value === DRAFT, "Edit shows the markdown as written");
  expect(editing.focused, "Edit focuses the textarea");
  await evaluate(`(() => {
    const a = ${card}.querySelector("textarea.send-draft");
    a.value = a.value.replace("Thanks for looking!", "Thanks, **bob**!");
    a.dispatchEvent(new Event("input"));
  })()`);
  await capture("editing");
  await click("Done");
  await sleep(300);
  const done = await evaluate(`(() => {
    const v = ${card}.querySelector(".send-draft-view");
    return { text: v?.textContent ?? "", strong: [...(v?.querySelectorAll("strong") ?? [])].map((s) => s.textContent) };
  })()`);
  expect(done.strong.includes("bob"), "Done draws the edit");

  // Copy: the real clipboard, read back as written (unsanitized), so what
  // a mail client would paste is what is checked.
  await send("Browser.grantPermissions", {
    permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
    origin: base,
  });
  await call("Page.bringToFront");
  await evaluate(`(() => {
    window.__opened = null;
    window.open = (url) => { window.__opened = url; return null; };
  })()`);
  await click("Copy");
  await sleep(500);
  const copied = await evaluate(`(async () => {
    const [item] = await navigator.clipboard.read({ unsanitized: ["text/html"] });
    return {
      text: await (await item.getType("text/plain")).text(),
      html: await (await item.getType("text/html")).text(),
    };
  })()`);
  expect(
    copied?.text === DRAFT.replace("Thanks for looking!", "Thanks, **bob**!"),
    "Copy's plain text is the edited markdown, exactly",
  );
  // Chrome writes a whole document: the light-page rule in its head.
  const written = copied?.html ?? "";
  const head = /<head>([\s\S]*)<\/head>/.exec(written)?.[1] ?? written;
  const bare = /<body>([\s\S]*)<\/body>/.exec(written)?.[1] ?? written;
  expect(
    head.includes("<style>:root{color-scheme:only light}</style>"),
    `the HTML asks for a light page (${written.slice(0, 80)})`,
  );
  expect(
    bare.includes("<h3>") && bare.includes("<pre>") &&
      bare.includes("<strong>bob</strong>") &&
      !/style=|class=|color|<span/i.test(bare),
    `Copy gives bare HTML, no style, class or colour (${bare.slice(0, 80)})`,
  );
  // A selection copied with ⌘C: the same two flavours, clean.
  const selected = await evaluate(`(async () => {
    const v = ${card}.querySelector(".send-draft-view");
    const range = document.createRange();
    range.selectNodeContents(v);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const data = new DataTransfer();
    const event = new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true });
    v.dispatchEvent(event);
    sel.removeAllRanges();
    return { text: data.getData("text/plain"), html: data.getData("text/html"), prevented: event.defaultPrevented };
  })()`);
  expect(
    selected.prevented && selected.text.includes("**workaround**") &&
      selected.html.startsWith(
        "<style>:root{color-scheme:only light}</style>",
      ) &&
      !/style=|class=|color:/i.test(selected.html),
    `⌘C on a selection gives markdown and bare HTML (${
      selected.html.slice(0, 80)
    })`,
  );

  // A code block's own icon: shown before any hover, copies only the block.
  const block = await evaluate(`(() => {
    const b = ${card}.querySelector(".send-draft-view .code-block > .copy-code");
    return b ? { opacity: Number(getComputedStyle(b).opacity) } : null;
  })()`);
  expect(
    (block?.opacity ?? 0) > 0.2,
    `a code block's copy icon shows at rest (${JSON.stringify(block)})`,
  );
  await evaluate(`(() => {
    window.__plain = null;
    navigator.clipboard.writeText = async (t) => { window.__plain = t; };
    ${card}.querySelector(".send-draft-view .code-block > .copy-code").click();
  })()`);
  await sleep(150);
  const blockCopy = await evaluate(`(() => {
    const b = ${card}.querySelector(".send-draft-view .code-block > .copy-code");
    return {
      text: window.__plain,
      label: getComputedStyle(b, "::before").content,
    };
  })()`);
  expect(
    blockCopy.text ===
      'await note.save("hello");\nawait note.save("hello world"); // lost',
    `the block's icon copies exactly the block (${
      JSON.stringify(blockCopy.text)
    })`,
  );
  expect(blockCopy.label === '"Copied"', "and says Copied");
  await call("Page.bringToFront");
  await capture("copied");
  await sleep(1400);
  const after = await evaluate(`getComputedStyle(${card}.querySelector(
    ".send-draft-view .code-block > .copy-code"), "::before").content`);
  expect(after === "none", "Copied goes after about a second");

  // No clipboard API, as over plain http from another machine: the old way.
  const fallback = await evaluate(`(async () => {
    const saved = Object.getOwnPropertyDescriptor(Navigator.prototype, "clipboard");
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    let selected = null;
    const exec = document.execCommand.bind(document);
    document.execCommand = (cmd) => {
      if (cmd === "copy") { selected = document.activeElement?.value ?? null; return true; }
      return exec(cmd);
    };
    const b = ${card}.querySelector(".send-draft-view .code-block > .copy-code");
    b.click();
    await new Promise((r) => setTimeout(r, 100));
    document.execCommand = exec;
    delete navigator.clipboard;
    return { selected, done: b.classList.contains("done") };
  })()`);
  expect(
    fallback.selected?.startsWith('await note.save("hello");') &&
      fallback.done,
    `without the clipboard API it copies by a selected textarea (${
      JSON.stringify(fallback)
    })`,
  );

  await click("Open");
  await sleep(300);
  const opened = new URL(await evaluate(`window.__opened`));
  expect(
    opened.pathname === "/acme/app/issues/new",
    "Open goes to the new issue",
  );
  expect(
    opened.searchParams.get("title") ===
      "Saving a note twice loses the second edit",
    "with the title",
  );
  expect(
    opened.searchParams.get("body")?.startsWith("### Repro") ?? false,
    "and the body",
  );

  // An agent message in Chat: its icon gives markdown and bare HTML.
  await evaluate(`[...document.querySelectorAll("button")]
    .find((b) => b.textContent.trim() === "Chat")?.click()`);
  await sleep(800);
  const msg = await evaluate(`(async () => {
    const b = [...document.querySelectorAll(".item .copy-msg.msg-corner")].at(-1);
    if (!b) return null;
    b.click();
    await new Promise((r) => setTimeout(r, 300));
    const [item] = await navigator.clipboard.read({ unsanitized: ["text/html"] });
    return {
      text: await (await item.getType("text/plain")).text(),
      html: await (await item.getType("text/html")).text(),
    };
  })()`);
  expect(
    msg?.text === "Drafted the issue; it waits for you to file it." &&
      !!msg?.html?.includes("<p>") && !/style=|class=|color:/.test(msg.html),
    `an agent message copies as markdown with bare HTML (${
      JSON.stringify(msg)
    })`,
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
