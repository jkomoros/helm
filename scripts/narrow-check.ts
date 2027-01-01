// deno-lint-ignore-file no-explicit-any -- DevTools replies are untyped JSON
/**
 * Checks the page on a narrow phone (360 to 400 CSS px wide, touch) for the
 * layouts that break there: text squeezed into a column of one word a line,
 * a control drawn over text or another control, anything past the right
 * edge, and (reported, not failed) tap targets under 40px. It runs a
 * throwaway host with the fake driver (no agent, no quota), fills it with
 * what makes these break (a held command with a long inline code span, a
 * child under a parent, a pitch, an answer that asks, a draft to send, a
 * long chat, usage figures), and walks the views in a headless Chrome on a
 * profile of its own.
 *
 *   deno run -A scripts/narrow-check.ts [screenshotDir]
 *
 * Chrome is $CHROME, else the Mac's Google Chrome. Exits 1 on a failure.
 */

import { join } from "node:path";
import { buildPage, PageAssets } from "../src/web/assets.ts";
import { loadLocalKey } from "../src/web/auth.ts";
import { serve } from "../src/web/server.ts";
import { rig, settle } from "../test/bus-rig.ts";
import { claudeEvents } from "../test/fake-driver.ts";

const shots = Deno.args[0];
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const codeDir = join(import.meta.dirname!, "..");
const keyDir = await Deno.makeTempDir({ prefix: "helm-narrow-" });

const r = await rig();
r.clock.now = Date.now();

// A parent with a working child, whose next step is held on the user: a long
// shell command, the inline code of "Needs you: run `…`".
const parent = await r.start("lead the work");
await r.execute({ kind: "rename", sessionId: parent, title: "Orchestrator" });
r.finish(parent, "Started the child.");
const child = await r.spawn(parent, {
  name: "Architecture proposal: helm as a layered host with workspaces",
});
r.driver.emit(child, claudeEvents.init());
r.driver.emit(
  child,
  claudeEvents.assistant("Opening the pull request for the layering slice."),
);
// Many steps and a plan, so its overview runs well past one screen.
await r.driver.tool(child, "set_goal", {
  text: "Implement and land the layering slices as separate, tested PRs: " +
    "a unified needs feed, a spare-quota policy, scoped tokens and an API.",
});
for (let i = 0; i < 30; i++) {
  r.driver.emit(
    child,
    claudeEvents.toolUse("Bash", `step${i}`, {
      command: `deno task test ${i}`,
    }),
  );
  r.driver.emit(child, claudeEvents.toolResult(`step${i}`, `${i} passed`));
}
r.driver.emit(child, claudeEvents.rateLimit("five_hour", 0.47, 0));
void r.driver.ask(child, "Bash", {
  command:
    'gh pr create --base main --title "Layering slice 4a: unified workspace-scoped host NeedsFeed (HostApi.needs)" --body-file /tmp/pr-body.md',
}, "toolu_held");

// A pitch.
const pitched = await r.start("how should the overview work on a phone?");
await r.driver.tool(pitched, "mark_message", { label: "pitch" });
r.finish(
  pitched,
  "**The problem.** On a phone the session header squeezes " +
    "`a-very-long-unbroken-identifier-that-will-not-wrap-by-itself` into " +
    "one word a line.\n\n**The design.** Let it wrap.\n\nWant me to build it?",
);
// An answer that asks.
const asked = await r.start("is the deploy out?");
r.finish(
  asked,
  "It went out at noon: `deploy/2026-12-19T12:00:00Z-acme-app-web-frontend`." +
    "\n\nShall I tell the team?",
);
// A draft to send.
const drafted = await r.start("draft the issue");
await r.driver.tool(drafted, "ask_user_to_send", {
  to: "bob",
  via: "GitHub issue",
  message: "**Title:** Saving twice loses the second edit\n\n" +
    "Run `node scripts/reproduce-the-lost-second-edit-on-save.js --verbose`.",
  link: "https://github.com/acme/app/issues/new",
});
r.finish(drafted, "Drafted the issue; it waits for you to file it.");
// A long chat: unbroken text, code, a table, a long URL.
const long = "x".repeat(300);
const url = `https://example.com/${"a-very-long-path-segment/".repeat(12)}`;
const chatty = await r.start(`A prompt with ${long} and ${url}`);
r.driver.emit(chatty, claudeEvents.init());
r.driver.emit(
  chatty,
  claudeEvents.assistant(
    [
      `Unbroken: ${long}`,
      `A link: ${url}`,
      "```",
      `const line = "${long}";`,
      "```",
      [
        `| ${Array.from({ length: 10 }, (_, i) => `column${i}`).join(" | ")} |`,
        `|${" --- |".repeat(10)}`,
        `| ${Array.from({ length: 10 }, () => "valuevalue").join(" | ")} |`,
      ].join("\n"),
      `Inline \`${long}\` code.`,
    ].join("\n\n"),
  ),
);
r.driver.emit(
  chatty,
  claudeEvents.toolUse("Bash", "t1", { command: `echo ${long}` }),
);
r.driver.emit(chatty, claudeEvents.toolResult("t1", `${long}\n${url}`));
r.finish(chatty, `Done: ${long}`);
// A session at work with a long title and a context gauge: the header at
// its fullest when nothing needs you (dot, Working, Interrupt…, context,
// More).
const busy = await r.start("control the printer");
await r.execute({
  kind: "rename",
  sessionId: busy,
  title: "AnkerMake M5 local control + cardboard enclosure for the printer",
});
r.driver.emit(busy, claudeEvents.init());
r.driver.emit(
  busy,
  claudeEvents.call("Looking.", { input: 2, cacheRead: 60_000, cacheWrite: 0 }),
);
r.driver.emit(
  busy,
  claudeEvents.resultWithWindows({ "fake-large-1": 200_000 }),
);
// A long goal, and a long command at work: the overview a folded phone cut
// off at its right edge.
await r.driver.tool(busy, "set_goal", {
  text: 'Get to the point of actually printing "cardboard screws" on the ' +
    "user's AnkerMake printer: obtain a cardboard-screw model, slice it to " +
    "AnkerMake-compatible gcode, and send it to the printer via " +
    "ankermake-control CLI. Done when a cardboard screw print is started.",
});
await r.execute({ kind: "prompt", sessionId: busy, text: "and the camera?" });
r.driver.emit(
  busy,
  claudeEvents.call("Trying the camera.", {
    input: 2,
    cacheRead: 70_000,
    cacheWrite: 0,
  }),
);
r.driver.emit(
  busy,
  claudeEvents.toolUse("Bash", "busy-run", {
    command:
      "sed -n 1,40p slicing/flatten.py | head -40; curl -s https://example.com/a-very-long-path/that-goes-on/and-on/model.stl -o /tmp/model.stl",
  }),
);
await settle();

const key = loadLocalKey(keyDir);
const server = serve({
  host: r.host,
  port: 0,
  allowedLogins: [],
  localKey: key,
  assets: new PageAssets(await buildPage(codeDir), "narrow-check"),
});
const base = `http://127.0.0.1:${server.port}`;

// The browser, spoken to over the DevTools protocol.
const profile = await Deno.makeTempDir({ prefix: "helm-narrow-chrome-" });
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

/**
 * What is wrong with the page as drawn: a list of problems (failures) and
 * of small tap targets (reported only).
 */
const inspect = `(() => {
  const name = (el) => el.tagName.toLowerCase() +
    [...el.classList].slice(0, 3).map((c) => "." + c).join("") +
    (el.textContent.trim() ? ' "' + el.textContent.trim().replace(/\\s+/g, " ").slice(0, 30) + '"' : "");
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && +s.opacity !== 0;
  };
  const inView = (r) => r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  // Clipped by a scrolling or hiding ancestor that itself ends on screen.
  const clipped = (el, edge = innerWidth) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX !== "visible") return a.getBoundingClientRect().right <= edge + 1;
    }
    return false;
  };
  const all = [...document.querySelectorAll("helm-app *")].filter(shown);
  const problems = [];
  // A field under 16px: iOS zooms the page in when it takes focus.
  for (const el of document.querySelectorAll("input, textarea, select")) {
    if (/^(checkbox|radio|range|color|file|button|submit|reset|image|hidden)$/.test(el.type)) continue;
    const size = parseFloat(getComputedStyle(el).fontSize);
    if (size < 16) { problems.push("field under 16px (iOS zooms): " + name(el) + " " + size + "px"); break; }
  }
  // What the phone draws at the right side (a folded phone's status strip).
  const edge = innerWidth - (globalThis.narrowInset ?? 0);
  if (globalThis.narrowInset) {
    for (const el of all) {
      const r = el.getBoundingClientRect();
      if (r.right > edge + 1 && r.left < innerWidth && getComputedStyle(el).position !== "fixed" &&
          !el.closest("pre, table, .table-scroll") && inView(r) && !clipped(el, edge)) {
        problems.push("under the right inset: " + name(el) + " right " + Math.round(r.right) + " > " + edge);
        break;
      }
    }
  }
  const root = document.scrollingElement;
  if (root.scrollWidth > innerWidth) problems.push("page scrollWidth " + root.scrollWidth + " > " + innerWidth);
  // Past the right edge.
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth + 1 && r.left < innerWidth && getComputedStyle(el).position !== "fixed" &&
        !el.closest("pre, table, .table-scroll") && !clipped(el)) {
      problems.push("past the edge: " + name(el) + " right " + Math.round(r.right));
      break;
    }
  }
  // A column of one word a line: four words or more, as many lines as words.
  for (const el of all) {
    const words = el.innerText?.trim().split(/\\s+/).filter(Boolean) ?? [];
    if (words.length < 4) continue;
    if ([...el.children].some((c) => getComputedStyle(c).display.startsWith("block") ||
        getComputedStyle(c).display.includes("flex") || getComputedStyle(c).display.includes("grid"))) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = new Set([...range.getClientRects()].map((q) => Math.round(q.top / 4)));
    if (tops.size >= 4 && tops.size >= words.length * 0.7 && el.getBoundingClientRect().width < 160) {
      problems.push("one word a line: " + name(el) + " (" + tops.size + " lines, " +
        Math.round(el.getBoundingClientRect().width) + "px wide, in " +
        (el.parentElement ? name(el.parentElement) : "") + ")");
    }
  }
  // Drawn over: a control or a piece of text whose middle shows something else.
  const leaves = all.filter((el) => {
    const r = el.getBoundingClientRect();
    if (!inView(r)) return false;
    // In a closed <details>, laid out but not drawn.
    const fold = el.closest("details:not([open])");
    if (fold && !el.closest("summary")) return false;
    if (el.matches("button, a[href], input, textarea, select, [role=button]")) return true;
    return [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  });
  // What lies over the page on purpose. A toast is not among them: one over
  // a control is a fault.
  const overlays = ".details-rail, .overlay-panel, .menu, helm-context-menu, helm-switcher, helm-quick-route, dialog, .sheet, .panel-overlay, .popover, [role=dialog], [role=menu], .key-pending";
  const covered = new Set();
  // Where a point shows: inside every ancestor that clips it.
  const visibleAt = (el, x, y) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX === "visible" && s.overflowY === "visible") continue;
      const q = a.getBoundingClientRect();
      if (x < q.left || x > q.right || y < q.top || y > q.bottom) return false;
    }
    return true;
  };
  for (const el of leaves) {
    const r = el.getBoundingClientRect();
    const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
    const y = Math.min(Math.max(r.top + Math.min(r.height / 2, 10), 0), innerHeight - 1);
    if (!visibleAt(el, x, y)) continue;
    const hit = document.elementFromPoint(x, y);
    if (!hit || hit === el || el.contains(hit) || hit.contains(el)) continue;
    // Label and its control, an icon in its button.
    if (hit.closest("label") && hit.closest("label") === el.closest("label")) continue;
    const by = hit.closest(overlays);
    if (by && el.closest(overlays) !== by) continue;
    // A toast lies over the page for a moment; never over the composer.
    if (hit.closest(".toast") && !el.closest(".composer")) continue;
    const key = name(hit) + " over " + name(el);
    if (covered.has(key)) continue;
    covered.add(key);
    problems.push("drawn over: " + key);
  }
  // The composer whole on screen: the panes above give way, not it.
  const composer = document.querySelector(".pane.session > .composer");
  if (composer) {
    const q = composer.getBoundingClientRect();
    if (q.bottom > innerHeight + 1 || q.top < 0) {
      const parts = [...composer.parentElement.children].map((c) =>
        name(c).slice(0, 24) + " " + Math.round(c.getBoundingClientRect().height));
      problems.push("composer off screen: " + Math.round(q.top) + ".." + Math.round(q.bottom) +
        " of " + innerHeight + " (" + parts.join(", ") + ")");
    }
  }
  const small = all.filter((el) => {
    if (!el.matches("button, a[href], input:not([type=hidden]), select, [role=button], summary")) return false;
    if (el.closest("p, li, .markdown, td, .overview-text")) return false;
    const r = el.getBoundingClientRect();
    return inView(r) && Math.min(r.width, r.height) < 40 &&
      Math.max(r.width, r.height) > 4;
  }).map((el) => {
    const r = el.getBoundingClientRect();
    return name(el) + " " + Math.round(r.width) + "x" + Math.round(r.height);
  });
  return { problems: [...new Set(problems)], small: [...new Set(small)] };
})()`;

await call("Emulation.setUserAgentOverride", {
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
});
const touch = async (on: boolean) => {
  const v = (a: string, b: string) => on ? a : b;
  await call("Emulation.setEmulatedMedia", {
    features: [
      { name: "pointer", value: v("coarse", "fine") },
      { name: "hover", value: v("none", "hover") },
      { name: "any-pointer", value: v("coarse", "fine") },
      { name: "any-hover", value: v("none", "hover") },
    ],
  });
  await call("Emulation.setTouchEmulationEnabled", {
    enabled: on,
    maxTouchPoints: on ? 5 : 1,
  });
};

const click = (text: string) =>
  `[...document.querySelectorAll("button, a")].find((b) =>
    b.textContent.trim() === ${JSON.stringify(text)} ||
    b.getAttribute("aria-label") === ${JSON.stringify(text)})?.click()`;
const steps: [string, string][] = [
  ["list", `location.hash = "#/"`],
  ["child", `location.hash = "#/s/${child}"`],
  ["child-chat", click("Chat")],
  ["child-more", `document.querySelector(".facts-toggle")?.click()`],
  [
    "details",
    `${click("Overview")}; document.querySelector(".details-toggle")?.click()`,
  ],
  ["details-closed", `document.querySelector(".details-toggle.open")?.click()`],
  // The toast a message to the orchestrator shows while it goes: it must
  // keep clear of the composer.
  [
    "toast",
    `document.querySelector("helm-app").insertAdjacentHTML("beforeend",
      '<div class="toast sent narrow-check" role="status">Sending to the orchestrator…</div>')`,
  ],
  [
    "working",
    `document.querySelector('.facts-toggle[aria-expanded="true"]')?.click(); location.hash = "#/s/${busy}"`,
  ],
  ["working-chat", click("Chat")],
  ["pitch", `location.hash = "#/s/${pitched}"`],
  ["answer", `location.hash = "#/s/${asked}"`],
  ["draft", `location.hash = "#/s/${drafted}"`],
  [
    "chat",
    `location.hash = "#/s/${chatty}"; setTimeout(() => (${
      click("Chat")
    }), 300)`,
  ],
  [
    "new",
    `location.hash = "#/"; setTimeout(() => (${click("New session")}), 300)`,
  ],
];

const failures: string[] = [];
// [width, height, right safe-area inset].
const viewports = [
  [320, 640],
  [360, 700],
  [382, 678],
  [382, 678, 44],
  [382, 800],
  [400, 700],
  [382, 500],
  [669, 672],
];
await touch(true);
for (const [width, height, inset = 0] of viewports) {
  await call("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await call("Emulation.setSafeAreaInsetsOverride", {
    insets: { top: 0, left: 0, bottom: 0, right: inset },
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`globalThis.narrowInset = ${inset}`);
  for (const [name, step] of steps) {
    // Whatever the step before left open (a menu, a popover) closes.
    await evaluate(
      `document.querySelector(".narrow-check")?.remove(); document.querySelector("helm-context-menu")?.close?.(false); document.activeElement?.blur?.(); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`,
    );
    await evaluate(step);
    await sleep(900);
    const { problems, small } = await evaluate(inspect);
    const size = inset ? `${width}x${height}+${inset}` : `${width}x${height}`;
    const tag = `${size} ${name}`;
    console.log(`${tag}: ${problems.length ? "" : "ok"}`);
    for (const p of problems) {
      console.log(`  FAIL ${p}`);
      failures.push(`${tag}: ${p}`);
    }
    // A finger can reach the foot of the overview: drag up on it until it
    // stops, and its last card is on screen.
    if (name === "child" || name === "pitch") {
      const box = await evaluate(`(() => {
        const o = document.querySelector(".session-body:not(.chat) > .overview");
        if (!o) return null;
        const q = o.getBoundingClientRect();
        return { x: q.left + q.width / 2, y: q.top + q.height * 0.75,
          room: o.scrollHeight - o.clientHeight };
      })()`);
      if (box && box.room > 0) {
        for (let i = 0; i < 8; i++) {
          await call("Input.synthesizeScrollGesture", {
            x: Math.round(box.x),
            y: Math.round(box.y),
            yDistance: -400,
            gestureSourceType: "touch",
            speed: 2000,
          });
        }
        await sleep(400);
        const left = await evaluate(`(() => {
          const o = document.querySelector(".session-body:not(.chat) > .overview");
          return Math.round(o.scrollHeight - o.clientHeight - o.scrollTop);
        })()`);
        if (left > 2) {
          console.log(
            `  FAIL a finger cannot reach the overview's foot: ${left}px short`,
          );
          failures.push(`${tag}: touch scroll ${left}px short`);
        }
      }
    }
    const probe = Deno.env.get("NARROW_EVAL");
    if (probe) console.log(`  eval: ${JSON.stringify(await evaluate(probe))}`);
    if (small.length && Deno.env.get("NARROW_SMALL")) {
      console.log(`  small: ${small.join(", ")}`);
    }
    if (shots) {
      const { data } = await call("Page.captureScreenshot", {});
      await Deno.writeFile(
        join(shots, `${size}-${name}.png`),
        Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
      );
    }
  }
}
// A foldable opened out, and folded again, with the message box focused and
// not: the page fills the new screen to its foot (no band left empty below,
// a height from the folded screen, or from a keyboard that has gone, kept),
// the session above the composer gets the room, and the box is as tall as
// its text at the new width (not as it wrapped on the folded screen).
{
  const fits = `(() => {
    const app = document.querySelector("helm-app").getBoundingClientRect();
    const box = document.querySelector(".pane.session > .composer textarea");
    const body = document.querySelector(".pane.session > .session-body");
    const drawn = box.offsetHeight;
    const saved = box.style.height;
    box.style.height = "auto";
    const fit = box.scrollHeight + box.offsetHeight - box.clientHeight;
    box.style.height = saved;
    return { top: Math.round(app.top), bottom: Math.round(app.bottom),
      inner: innerHeight, box: drawn, fit: Math.min(fit, 240),
      body: Math.round(body?.getBoundingClientRect().height ?? 0),
      focused: document.activeElement === box };
  })()`;
  const size = (width: number, height: number) =>
    call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 3,
      mobile: true,
    });
  await call("Emulation.setSafeAreaInsetsOverride", {
    insets: { top: 0, left: 0, bottom: 0, right: 0 },
  });
  await size(382, 678);
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  await evaluate(`location.hash = "#/s/${pitched}"`);
  await sleep(900);
  const text = "I want to use points and scoring precisely the same as " +
    "the original game. I approve your theme, and the board as drawn.";
  for (const focused of [true, false]) {
    await size(382, 678);
    await sleep(600);
    await evaluate(`(() => {
      const box = document.querySelector(".pane.session > .composer textarea");
      box.focus();
      box.value = ${JSON.stringify(text)};
      box.dispatchEvent(new Event("input", { bubbles: true }));
      ${focused ? "" : "box.blur();"}
    })()`);
    await sleep(300);
    // What iOS can leave behind on a fold: the page sized to a keyboard
    // that is no longer there.
    await evaluate(`(() => {
      const root = document.documentElement;
      root.style.setProperty("--app-top", "0px");
      root.style.setProperty("--app-height", "300px");
    })()`);
    for (const [width, height] of [[669, 869], [382, 678], [669, 869]]) {
      await size(width, height);
      await sleep(1300);
      const m = await evaluate(fits);
      const tag = `unfold ${
        focused ? "focused" : "unfocused"
      } ${width}x${height}`;
      const wrong: string[] = [];
      if (m.top !== 0 || m.bottom !== m.inner) {
        wrong.push(`page ${m.top}..${m.bottom} of ${m.inner}`);
      }
      if (Math.abs(m.box - m.fit) > 2) {
        wrong.push(`message box ${m.box}px for ${m.fit}px of text`);
      }
      if (m.body < m.inner * 0.3) {
        wrong.push(`session ${m.body}px of ${m.inner}`);
      }
      if (m.focused !== focused) wrong.push("the box lost its focus");
      console.log(`${tag}: ${wrong.length ? "" : "ok"}`);
      for (const w of wrong) {
        console.log(`  FAIL ${w}`);
        failures.push(`${tag}: ${w}`);
      }
    }
  }
}

// The desktop, for a look by eye: nothing is checked there.
if (shots) {
  await touch(false);
  await call("Emulation.setSafeAreaInsetsOverride", {
    insets: { top: 0, left: 0, bottom: 0, right: 0 },
  });
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.navigate", { url: `${base}/#key=${key}` });
  await sleep(1500);
  for (
    const [name, step] of steps.filter(([n]) =>
      ["list", "child", "working"].includes(n)
    )
  ) {
    await evaluate(step);
    await sleep(900);
    const { data } = await call("Page.captureScreenshot", {});
    await Deno.writeFile(
      join(shots, `1440x900-${name}.png`),
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
  }
}

ws.close();
browser.kill();
await browser.status;
await server.stop();
await r.host.stop();
for (const dir of [keyDir, profile]) {
  await Deno.remove(dir, { recursive: true }).catch(() => {});
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  Deno.exit(1);
}
