// deno-lint-ignore-file no-explicit-any -- what frames and the check say is untyped
/**
 * The part of scripts/panel-webkit-check.ts that runs inside helm's page:
 * that script puts this one after the page's own, so the same scenarios run
 * in any browser that can open an address, with nothing driving it from
 * outside (Safari in an iOS Simulator has no such driver here). It works
 * the page as a user would, by its own controls, hears what the panels'
 * pages say of themselves, and tells the check each thing it finds
 * (`/__check/…`, answered by the check's own proxy in front of helm).
 *
 * A reload of helm's page is part of what is checked, so where it has got
 * to is kept in the tab's session storage.
 */

interface Config {
  run: string;
  /** Sessions and panels of the rig, by what they are for. */
  media: string;
  lead: string;
  asker: string;
  askerPanel: string;
  site: string;
  /**
   * Fingers work the page from outside (the Simulator's, by XCUITest): this
   * script only watches where things are as the keyboard comes and the
   * phone is turned.
   */
  touch?: boolean;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ask = async (path: string, body: unknown = {}): Promise<any> => {
  const response = await fetch(`/__check/${path}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  return await response.json();
};
const expect = (ok: unknown, what: string, detail?: unknown) =>
  ask("report", { ok: Boolean(ok), what, detail });
const info = (what: string, detail: unknown) =>
  ask("report", { info: true, what, detail });
const shot = (name: string) => ask("shot", { name });
const server = (action: string, arg?: unknown) => ask("do", { action, arg });

async function until<T>(
  probe: () => T | Promise<T>,
  ms = 10000,
): Promise<T | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = await probe();
    if (found) return found;
    await sleep(100);
  }
  return undefined;
}

/** What the panels' pages said of themselves, in order. */
const said: any[] = [];
addEventListener("message", (event) => {
  const check = event.data && event.data.check;
  if (!check) return;
  const frame = [...document.querySelectorAll("iframe")].find((each) =>
    each.contentWindow === event.source
  );
  said.push({ ...check, panel: frame?.dataset.panel });
});
/** The next thing said after `from` that `match` takes. */
const hear = (from: number, match: (each: any) => boolean, ms = 10000) =>
  until(() => said.slice(from).find(match), ms);

const $ = <T extends Element = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector);
const frameOf = (panel?: string) =>
  $<HTMLIFrameElement>(
    panel ? `iframe[data-panel="${panel}"]` : "iframe[data-panel]",
  );
/** Has a panel's page do something, at the check's word. */
const act = (checkAct: string, arg?: unknown, panel?: string) =>
  frameOf(panel)?.contentWindow?.postMessage({ checkAct, arg }, "*");
/** A press as a finger or a mouse makes it: down, up, then the click. */
function press(node: Element | null | undefined): boolean {
  if (!node) return false;
  for (const type of ["pointerdown", "pointerup"]) {
    node.dispatchEvent(new PointerEvent(type, { bubbles: true }));
  }
  (node as HTMLElement).click();
  return true;
}
const box = (node: Element | null) => {
  if (!node) return null;
  const { top, bottom, left, right, height, width } = node
    .getBoundingClientRect();
  return { top, bottom, left, right, height, width };
};
const view = () => ({
  inner: [innerWidth, innerHeight],
  visual: visualViewport
    ? [visualViewport.width, visualViewport.height, visualViewport.offsetTop]
    : null,
  client: document.documentElement.clientHeight,
});
const go = async (hash: string) => {
  location.hash = hash;
  await sleep(600);
};

/** Video in a panel: step 6, and what Safari and a phone add to it. */
async function media(config: Config) {
  const from = said.length;
  await go(`#/s/${config.media}`);
  const first = await hear(from, (each) => each.event === "media", 30000);
  await info("media: what the page found", first);
  await expect(first?.origin === "null", "media: the page's origin is opaque");
  await expect(
    Math.abs(first?.duration - 10) < 0.3 && first?.width === 640,
    "media: an H.264 MP4 loads by path in the sandboxed frame",
    [first?.duration, first?.width],
  );
  await expect(
    Math.abs(first?.seeked - 7.5) < 0.2,
    "media: and seeks",
    first?.seeked,
  );
  await expect(
    Math.abs(first?.value?.t - 7.5) < 0.2,
    "media: <helm-media> reports the time",
    first?.value,
  );
  await expect(
    Math.abs(first?.collected?.cut?.t - 7.5) < 0.2 &&
      first?.collected?.note === "too dark here",
    "media: a send would carry the timecode and the note",
    first?.collected,
  );
  await expect(first?.inline === true, "media: the player plays inline");
  await expect(
    first?.pixels === "blocked" && first?.fetch === "blocked" &&
      first?.helm === "blocked",
    "media: the page can show the file, and read neither it nor helm",
    [first?.pixels, first?.fetch, first?.helm],
  );
  await expect(
    first?.outside === "error" && first?.missing === "error" &&
      first?.otherRoute === "error",
    "media: a file outside, a missing one and another helm route all fail",
    [first?.outside, first?.missing, first?.otherRoute],
  );
  await expect(
    first?.inside === "loaded",
    "media: another take loads by helm.media()",
  );
  await expect(
    first?.mutedPlay === "played",
    "media: a muted video plays inline with no tap",
    first?.mutedPlay,
  );
  await info("media: a video with sound, played with no tap", first?.loudPlay);
  await expect(
    typeof first?.unplayable === "string" && first.unplayable.length > 0,
    "media: a video in a format the browser lacks says so, in place of a blank box",
    first?.unplayable,
  );
  const ranges = await server("ranges");
  await info("media: what was asked of the media route", ranges);
  await expect(
    ranges.some((each: any) => each.status === 206 && each.range),
    "media: the frame's request is answered in ranges (206)",
  );
  await expect(
    ranges.every((each: any) => each.site === "cross-site" || !each.site),
    "media: the frame's request says it comes from another site",
    [...new Set(ranges.map((each: any) => each.site))],
  );
  // The page asked to be loaded again, as when its media's address ends.
  const again = await hear(
    from,
    (each) => each.event === "media" && each.reloaded,
    30000,
  );
  await expect(
    Math.abs(again?.seeked - 7.5) < 0.2 && again?.inside === "loaded",
    "media: loaded again at the page's asking, it is where it was",
    again?.seeked,
  );
  await sleep(800);
  await shot("media");
}

/** The home, its pages, and a page that refreshes itself: steps 8, 11, 12. */
async function home(config: Config, resumed: boolean) {
  const marker = async (text: string, from: number, ms = 10000) =>
    await hear(
      from,
      (each) => each.event === "state" && each.marker === text,
      ms,
    );
  if (!resumed) {
    let from = said.length;
    await until(() => $(".home-row"));
    press($(".home-row"));
    const first = await marker("home v1", from);
    await expect(first, "home: its row in the sidebar opens the page");
    await expect(
      first?.origin === "null",
      "home: the page's origin is opaque",
    );
    const data = await hear(from, (each) => each.event === "data");
    await expect(
      data?.data?.n === 1,
      "home: data from a file reaches the page",
    );
    act("save", { note: "kept" });
    await sleep(300);

    from = said.length;
    act("click", "#two");
    const two = await marker("two v1", from);
    await expect(
      two?.search === "?v=3" && two.path.endsWith("/docs/part-2.html"),
      "home: a plain link goes to another page, with its query",
      [two?.path, two?.search],
    );
    await expect(
      $(".panel-nav-page")?.textContent === "docs/part-2.html?v=3",
      "home: helm names the page, with Back and First page",
    );
    // helm follows no second ask within a quarter of a second of the last.
    await sleep(400);
    from = said.length;
    act("go", "part-3.html");
    await expect(await marker("three v1", from), "home: helm.go goes on");
    from = said.length;
    act("click", "#out");
    act("self", "/panel/x");
    await sleep(700);
    await expect(
      !said.slice(from).some((each) => each.event === "state"),
      "home: a way out of the root goes nowhere, nor does the frame by itself",
    );
    from = said.length;
    press($(".panel-nav-back"));
    await expect(await marker("two v1", from), "home: helm's Back goes back");
    await shot("home-page-two");
    // helm's page is loaded again: the frame is on the page it was on.
    sessionStorage.setItem(`check:${config.run}`, "home-reloaded");
    location.reload();
    await sleep(60000);
    return;
  }
  let from = 0;
  const two = await marker("two v1", from, 20000);
  await expect(
    two?.search === "?v=3",
    "home: after helm's page is loaded again, the frame is on the same page",
    two?.search,
  );

  // The file of the page shown is written again: the frame loads it again.
  from = said.length;
  await server("write", ["docs/part-2.html", "two v2"]);
  const two2 = await marker("two v2", from, 15000);
  await expect(
    two2?.search === "?v=3",
    "refresh: a page written again shows by itself, on the same page and query",
    two2?.search,
  );
  from = said.length;
  press($(".panel-nav-home"));
  const first = await marker("home v1", from);
  await expect(
    first?.state?.note === "kept",
    "home: First page leads back, and the page has what it saved",
    first?.state,
  );
  from = said.length;
  await server("write", ["home.html", "home v2"]);
  const home2 = await marker("home v2", from, 15000);
  await expect(
    home2?.state?.note === "kept",
    "refresh: the entry page written again shows by itself, with what it saved",
    home2?.state,
  );
  await expect(!$(".panel-updated"), "refresh: with nothing said of it");

  // Data alone: it arrives in the running page, which is not loaded again.
  from = said.length;
  await server("data", '{"n":2}');
  const data = await hear(from, (each) => each.event === "data", 15000);
  await expect(
    data?.data?.n === 2 &&
      !said.slice(from).some((each) => each.event === "state"),
    'refresh: data written again arrives by helm.on("data"), with no reload',
    data?.data,
  );

  // The page says the user is busy in it: it is left, and helm offers Reload.
  act("busy", true);
  await sleep(300);
  from = said.length;
  await server("write", ["home.html", "home v3"]);
  const offered = await until(() => $(".panel-updated"), 15000);
  await expect(
    offered && !said.slice(from).some((each) => each.event === "state"),
    "refresh: a page the user is busy in is not loaded again; helm offers Reload",
  );
  await shot("home-updated");
  press($(".panel-reload"));
  await expect(
    await marker("home v3", from),
    "refresh: helm's Reload shows the new page",
  );
  await expect(
    await until(() => !$(".panel-updated")),
    "refresh: and the offer goes",
  );

  // A field with the keyboard: the same.
  act("focus", "#field");
  const focused = await hear(from, (each) => each.event === "focused");
  await info("refresh: a field focused from script", focused);
  if (focused?.active) {
    from = said.length;
    await server("write", ["home.html", "home v4"]);
    const held = await until(() => $(".panel-updated"), 15000);
    await expect(
      held && !said.slice(from).some((each) => each.event === "state"),
      "refresh: a page with a field being typed in is not loaded again",
    );
    act("blur", "#field");
    await expect(
      await marker("home v4", from, 15000),
      "refresh: once the field is left, it is",
    );
  }
  // A file that is gone: the page stays, and helm says it is not current.
  from = said.length;
  await server("remove", "home.html");
  await expect(
    await until(() => $(".panel-stale"), 15000),
    "refresh: a file that is gone leaves the page, and helm says not current",
  );
  await expect(
    !said.slice(from).some((each) => each.event === "state"),
    "refresh: with no reload",
  );
  await server("write", ["home.html", "home v5"]);
  await expect(
    await marker("home v5", from, 15000),
    "refresh: written again, it shows and the notice goes",
  );
  await sleep(500);
  await shot("home");
}

/** The question: its card, its sheet on a phone, and helm's one Send. */
async function question(config: Config) {
  let from = said.length;
  await go(`#/s/${config.asker}`);
  const card = await until(() => $(".panel-question"));
  await expect(card, "question: its Needs you card is the panel");
  const compact = card?.classList.contains("compact") ?? false;
  await info("question: the screen", { compact, ...view() });
  if (compact) {
    await expect(
      !frameOf(),
      "question: on a phone, no frame until it is opened",
    );
    await shot("question-card");
    press($(".panel-question-open"));
  }
  const ready = await hear(from, (each) => each.event === "state", 15000);
  await expect(ready, "question: the page loads");
  await sleep(500);
  const sheet = () => ({
    card: box($(".panel-question")),
    frame: box(frameOf()),
    words: box($(".panel-question .held-note")),
    send: box($(".panel-question .open-panel-send")),
    offer: box($(".panel-question .offer-lines")),
    ...view(),
  });
  let at = sheet();
  await info("question: where things are", at);
  const floor = at.visual ? at.visual[1] + at.visual[2] : innerHeight;
  if (compact) {
    await expect(
      at.card && at.card.top <= 1 && Math.abs(at.card.bottom - floor) <= 1,
      "question: the sheet is the size of the visible screen",
      [at.card, floor],
    );
    await expect(
      at.send && at.send.bottom <= floor && at.words &&
        at.words.bottom <= floor,
      "question: helm's box and Send are on screen under the frame",
      [at.words, at.send, floor],
    );
    await expect(
      at.frame && at.frame.height >= 120,
      "question: the frame has the room left",
      at.frame,
    );
    from = said.length;
    act("scroll");
    const scrolled = await hear(from, (each) => each.event === "scrolled");
    await expect(
      scrolled?.height > scrolled?.inner && scrolled?.y > 0,
      "question: the frame scrolls within itself",
      scrolled,
    );
    act("top");
  }
  // An answer picked in the page shows in helm's own drawing, in two lines.
  act("click", ".hk-card");
  act("type", [
    "textarea",
    "The second half drags.\nCut the walk.\nKeep the door.",
  ]);
  const shown = await until(() =>
    $(".panel-question .offer-lines")?.textContent?.includes("Take A")
  );
  await expect(shown, "question: the page's answer shows in helm's drawing");
  await sleep(300);
  at = sheet();
  const lines = parseFloat(
    getComputedStyle($(".panel-question .offer-lines")!).lineHeight,
  );
  await expect(
    at.offer && at.offer.height <= lines * 2 + 2,
    "question: what it would send stays to two lines",
    [at.offer?.height, lines],
  );
  if (compact) {
    await expect(
      at.send && at.send.bottom <= floor,
      "question: Send is still on screen",
      [at.send, floor],
    );
  }
  await shot("question-answer");
  if (compact) {
    // Put away and opened again: the same frame, with what was done in it.
    const frame = frameOf();
    press($(".panel-question-open"));
    await sleep(400);
    await expect(
      frameOf() === frame && frame?.getClientRects().length === 0,
      "question: the sheet put away keeps its frame, out of sight",
    );
    press($(".panel-question-open"));
    await sleep(400);
    from = said.length;
    act("values");
    const values = await hear(from, (each) => each.event === "values");
    await expect(
      frameOf() === frame && values?.values?.pick === "Take A" &&
        values?.values?.why?.startsWith("The second half"),
      "question: opened again, what was done in the page is still there",
      values?.values,
    );
  }
  // One press of helm's Send answers it.
  await sleep(600);
  press($(".panel-question .open-panel-send"));
  const gone = await until(() => !$(".panel-question"), 10000);
  await expect(gone, "question: one press of helm's Send answers it");
  const prompts: string[] = await server("prompts", config.asker);
  await expect(
    prompts.some((text) =>
      text.includes("Take A") && text.includes("The second half drags.")
    ),
    "question: the agent is given what helm showed",
    prompts.at(-1),
  );
}

/**
 * The question's sheet under real fingers: something outside taps Answer,
 * types in helm's box and turns the phone; this watches, four times a
 * second, that helm's box and Send stay on the visible screen, clear of the
 * keyboard and of the phone's notch.
 */
async function touch(config: Config) {
  await go(`#/s/${config.asker}`);
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;" +
    "padding:env(safe-area-inset-top) env(safe-area-inset-right) " +
    "env(safe-area-inset-bottom) env(safe-area-inset-left)";
  document.body.append(probe);
  const sample = () => {
    const visual = visualViewport!;
    const style = getComputedStyle(probe);
    const sheet = $(".panel-question.panel-fullscreen");
    const active = document.activeElement;
    return {
      landscape: Math.abs(Number(globalThis.orientation ?? 0)) === 90,
      appTop: document.documentElement.style.getPropertyValue("--app-top"),
      keyboard: Math.round(
        document.documentElement.clientHeight - visual.height,
      ),
      // Where things are is told from the top of what shows (so it was
      // seen in Safari on iOS, with the page panned under the keyboard).
      top: 0,
      bottom: Math.round(visual.height),
      panned: Math.round(visual.offsetTop),
      width: Math.round(visual.width),
      safe: [
        style.paddingTop,
        style.paddingRight,
        style.paddingBottom,
        style.paddingLeft,
      ].map((each) => parseFloat(each)),
      typing: active instanceof HTMLInputElement &&
        active.classList.contains("held-note"),
      typed: $<HTMLInputElement>(".panel-question .held-note")?.value ?? "",
      sheet: sheet ? box(sheet) : null,
      frame: sheet ? box(frameOf()) : null,
      words: sheet ? box($(".panel-question .held-note")) : null,
      send: sheet ? box($(".panel-question .open-panel-send")) : null,
    };
  };
  type Sample = ReturnType<typeof sample>;
  const fits = (at: Sample) =>
    at.sheet !== null && at.words !== null && at.send !== null &&
    at.words.top >= at.top - 1 && at.send.bottom <= at.bottom + 1 &&
    at.words.left >= at.safe[3] - 1 &&
    at.send.right <= at.width - at.safe[1] + 1;
  const kind = (at: Sample) =>
    `${at.sheet ? "sheet" : "card"}, ${at.landscape ? "turned" : "upright"}, ${
      at.keyboard > 120 ? "keyboard up" : "no keyboard"
    }`;
  // Of each state, the last sample that stood still, and whether one ever
  // stood still with something off the screen.
  const seen = new Map<string, { at: Sample; ok: boolean }>();
  let last = "";
  let still = 0;
  const began = Date.now();
  const end = began + 120000;
  for (let turn = 0; Date.now() < end; turn++) {
    const at = sample();
    const text = JSON.stringify(at);
    still = text === last ? still + 1 : 0;
    if (still === 0 && config.touch) {
      await info(
        `touch: at ${Date.now() - began} ms`,
        [
          at.landscape ? "turned" : "upright",
          `keyboard ${at.keyboard}`,
          `visible ${at.top}-${at.bottom} panned ${at.panned}`,
          `--app-top ${at.appTop}`,
          `sheet ${at.sheet?.top}-${at.sheet?.bottom}`,
          `words ${at.words?.top}-${at.words?.bottom}`,
          `send ${at.send?.top}-${at.send?.bottom}`,
        ].join(", "),
      );
    }
    // Still for a second: where things came to rest, not on their way.
    if (still === 8) {
      const name = kind(at);
      const was = seen.get(name);
      if (!was) {
        await info(`touch: ${name}`, at);
        await shot(`touch-${name.replace(/[, ]+/g, "-")}`);
      }
      seen.set(name, { at, ok: (was?.ok ?? true) && (!at.sheet || fits(at)) });
    }
    last = text;
    if (turn % 8 === 0 && (await ask("touched")).done) break;
    await sleep(125);
  }
  for (
    const name of [
      "sheet, upright, no keyboard",
      "sheet, upright, keyboard up",
      "sheet, turned, no keyboard",
    ]
  ) {
    const was = seen.get(name);
    await expect(was, `touch: seen: ${name}`);
    if (was) {
      await expect(
        was.ok,
        `touch: ${name}: helm's box and Send are on the visible screen`,
        was.at,
      );
    }
  }
  // Turned with the keyboard up, an iPhone leaves the page no room at all
  // (Safari's bars and the keyboard are taller than the screen): told, not
  // judged.
  await info(
    "touch: turned with the keyboard up",
    seen.get("sheet, turned, keyboard up")?.at ?? "not seen",
  );
  const typed = [...seen.values()].some((each) => each.at.typed === "hello");
  await expect(
    typed,
    "touch: what was typed with the keyboard is in helm's box",
  );
}

async function main() {
  let config: Config;
  try {
    config = await ask("config");
  } catch {
    // Not under the check.
    return;
  }
  const failed = (error: unknown) =>
    expect(
      false,
      "the check ran to its end",
      String((error as Error)?.stack ?? error),
    );
  try {
    // helm's page has its sessions once the sidebar lists them.
    await until(() => $(".session-row"), 20000);
    if (config.touch) {
      await touch(config);
      await ask("done");
      return;
    }
    const at = sessionStorage.getItem(`check:${config.run}`);
    if (at !== "home-reloaded") {
      await info("the browser", {
        agent: navigator.userAgent,
        standalone: (navigator as any).standalone,
        serviceWorker: "serviceWorker" in navigator,
        visibility: document.visibilityState,
        ...view(),
      });
      await media(config);
      await home(config, false);
      return;
    }
    await home(config, true);
    await question(config);
  } catch (error) {
    await failed(error);
  }
  await ask("done");
}
main();
