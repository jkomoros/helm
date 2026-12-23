/**
 * The page a panel's frame loads: the agent's html, with helm's small bridge
 * put in front of it, under a policy of its own. See `docs/agent-panels.md`,
 * Containing the agent's HTML.
 */

import { createHash } from "node:crypto";
import { PANEL_KIT } from "./panel-kit.ts";

/**
 * A short word for a page's text: the same for the same text, another for
 * any other. helm's own page compares the tag of what a frame loaded with
 * the tag of what would be served now, to tell that a live panel's file
 * changed (`src/client/panel-refresh.ts`). It says nothing else of the text.
 */
export function pageTag(html: string): string {
  return createHash("sha256").update(html).digest("base64url").slice(0, 16);
}

/**
 * The panel's own policy. `sandbox` gives the document an opaque origin even
 * when its address is opened on its own, so it can reach neither the page's
 * storage nor its socket. With no `connect-src`, nothing goes out: no fetch,
 * no socket, no beacon. Images and fonts only from data the agent inlined,
 * and images and media also from `mediaSources`: this panel's own media
 * route (`panelMediaSources` in `panel-media.ts`), which a page can show and
 * cannot read. Scripts also from `vendorSources`, the libraries helm
 * carries (`vendor.ts`), and scripts and reads from `filesSources`: this
 * panel's own declared files (`panel-files.ts`), where `fetch` may go
 * (`docs/rich-views.md`), as it may to `infoSources`: this panel's own info
 * route, which says how old a file is and never what is in it
 * (`PANEL_INFO` in `panel-media.ts`).
 */
export function panelCsp(
  mediaSources = "",
  { filesSources = "", vendorSources = "", infoSources = "" } = {},
): string {
  const media = mediaSources ? ` ${mediaSources}` : "";
  const files = filesSources ? ` ${filesSources}` : "";
  const vendor = vendorSources ? ` ${vendorSources}` : "";
  const reads = [filesSources, infoSources].filter(Boolean).join(" ");
  const connect = reads ? `connect-src ${reads}; ` : "";
  return "sandbox allow-scripts; default-src 'none'; " +
    `script-src 'unsafe-inline'${vendor}${files}; ` +
    `style-src 'unsafe-inline'${files}; ` +
    `img-src data: blob:${media}${files}; font-src data:${files}; ` +
    `media-src data: blob:${media}; ${connect}` +
    "form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
}

/**
 * What a panel's address names: `/panel/<id>`, or for a page of a live
 * panel `/panel/<id>/<revision>/<page>`, the page's path from the panel's
 * root (`docs/agent-panels.md`, step 11). The revision only makes the
 * address new when the agent replaces the page. Undefined for anything
 * else: an empty, `.` or `..` part, or one that hides a `/`.
 */
export function parsePanelPath(
  pathname: string,
): { id: string; page?: string } | undefined {
  if (!pathname.startsWith("/panel/")) return undefined;
  let parts: string[];
  try {
    parts = pathname.slice("/panel/".length).split("/").map(decodeURIComponent);
  } catch {
    return undefined;
  }
  const [id, _revision, ...page] = parts;
  if (!id) return undefined;
  if (parts.length === 1) return { id };
  if (
    page.length === 0 ||
    page.some((part) =>
      part === "" || part === "." || part === ".." || /[\/\\\0]/.test(part)
    )
  ) return undefined;
  return { id, page: page.join("/") };
}

/** The policy of a panel that can load no media by path. */
export const PANEL_CSP = panelCsp();

/** What the bridge needs to give a page its media (`panel-media.ts`). */
export interface PanelPageMedia {
  /** Where to ask, capability included, less the `?path=`. */
  base: string;
  /** After this long the page asks to be reloaded, for a new capability. */
  refreshMs: number;
  /**
   * Where to ask for a declared file (`panel-files.ts`), capability
   * included, less `/r/<path>` or `/a/<path>`.
   */
  files?: string;
  /** Where to ask a file's age (`PANEL_INFO`), less the `?path=`. */
  info?: string;
  /**
   * The page's own directory, whole, where it is a file: a plain relative
   * `src` in it is taken from there, as a browser would.
   */
  dir?: string;
}

/**
 * helm's part of the page: `helm.offer()`, the theme, and the panel's height,
 * all by `postMessage` to the page holding the frame. The page checks that
 * each message comes from this frame.
 */
const BRIDGE = `<script>
(() => {
  const post = (message) => parent.postMessage(message, "*");
  // Where this page's media is asked for, and for how long (panel-media.ts).
  const media = /*HELM_MEDIA*/null;
  let mediaUsed = false;
  const playing = () => [...document.querySelectorAll("video, audio")]
    .some((each) => !each.paused && !each.ended);
  if (media) {
    // The address holds for a day. A page that used it and is still open
    // near the end asks helm's page to load it again, which brings a new
    // one; not while something plays. The clock is asked, since a timer
    // does not run while a phone sleeps.
    let due = Date.now() + media.refreshMs;
    const refresh = () => {
      if (!mediaUsed || Date.now() < due) return;
      if (playing()) return;
      due = Infinity;
      post({ helm: "reload" });
    };
    setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
  }
  // What the agent pushed with update_panel, newest kept, and who listens.
  let data;
  const listeners = [];
  // What the page saved with helm.save, given back after a reload.
  let state;
  const stateListeners = [];
  // The ready-made parts' own state, by name (panel-kit.ts), saved beside
  // the page's in one envelope, so neither overwrites the other.
  let kitState = {};
  const kitRestored = [];
  const autoscrolled = [];
  // What was saved before the saved state came back is newer than it, and
  // wins over it.
  let restoredYet = false;
  let savedEarly = false;
  const kitEarly = new Set();
  const persist = () =>
    post({ helm: "save", state: JSON.stringify({ u: state ?? null, k: kitState }) });
  // Whether the user is busy in this page, so helm does not load it again
  // under them when its file changes (panel-refresh.ts): the page said so
  // (helm.busy), they changed a field or a part, a field has the keyboard,
  // or something plays. helm is told when it changes.
  let claimed = false;
  let edited = false;
  let saidBusy = false;
  const typing = () => {
    const at = document.activeElement;
    return at instanceof Element && (at.isContentEditable ||
      at.matches("textarea, select, input:not([type=button]):not([type=submit])" +
        ":not([type=reset]):not([type=checkbox]):not([type=radio])" +
        ":not([type=range]):not([type=color]):not([type=file])"));
  };
  const tellBusy = () => {
    const busy = claimed || edited || typing() || playing();
    if (busy === saidBusy) return;
    saidBusy = busy;
    post({ helm: "busy", busy });
  };
  // When the user last changed something by hand: an offer made just
  // after is theirs (user), which an auto offer needs before helm sends it
  // by itself. One made by the page alone (data the agent pushed, a
  // restore) is not, so it never echoes back to the agent.
  let handAt = -Infinity;
  for (const type of ["input", "change"]) {
    addEventListener(type, (event) => {
      if (event.isTrusted) {
        edited = true;
        handAt = Date.now();
      }
      tellBusy();
    }, true);
  }
  // Focus has moved, and a player's paused has changed, a moment after.
  for (
    const type of ["focusin", "focusout", "play", "playing", "pause", "ended",
      "emptied"]
  ) addEventListener(type, () => setTimeout(tellBusy, 0), true);
  Object.defineProperty(window, "__helmKit", {
    configurable: true,
    value: {
      save(name, value) {
        if (!restoredYet) kitEarly.add(name);
        kitState[name] = value;
        persist();
      },
      onRestore(listener) {
        kitRestored.push(listener);
      },
      // The user changed a part by hand.
      touched() {
        edited = true;
        handAt = Date.now();
        tellBusy();
      },
      // A part dragging near the edge of what is seen (<helm-rank>): y is
      // the pointer, in this page's viewport. helm's page scrolls what holds
      // the frame, a little, if y is near its visible edge, and says how
      // far, to listener(dy). null ends the drag.
      autoscroll(y) {
        post({ helm: "autoscroll", y: typeof y === "number" ? y : null });
      },
      onAutoscrolled(listener) {
        autoscrolled.push(listener);
      },
    },
  });
  Object.defineProperty(window, "helm", {
    value: Object.freeze({
      // What the page's answer is now. It sends nothing itself: helm shows
      // it in its own part of the card, where the user's one Send is, or,
      // with options.auto in a panel left open, sends it once the user's
      // edits settle. No value takes the offer back; options.missing says
      // why it is not ready.
      offer(value, options) {
        const message = { helm: "offer" };
        if (value !== undefined) {
          const text = JSON.stringify(value);
          if (text === undefined) throw new TypeError("helm.offer needs a JSON value");
          message.data = text;
        }
        if (options && typeof options.label === "string") {
          message.label = options.label;
        }
        if (options && typeof options.missing === "string") {
          message.missing = options.missing;
        }
        // options.auto: in a panel left open (not a question), helm sends
        // the value to the agent by itself once the user's edits settle.
        if (options && options.auto === true) message.auto = true;
        if (Date.now() - handAt < 1500) message.user = true;
        post(message);
      },
      // The older way: offers the value, and helm points at its Send.
      send(value) {
        const text = JSON.stringify(value);
        if (text === undefined) throw new TypeError("helm.send needs a JSON value");
        post({ helm: "send", data: text });
      },
      save(value) {
        const text = JSON.stringify(value);
        if (text === undefined) throw new TypeError("helm.save needs a JSON value");
        if (!restoredYet) savedEarly = true;
        state = value;
        persist();
      },
      // Another page under this one's directory, in the same frame: helm's
      // page loads it, if the panel is read from a file. A frame cannot go
      // there by itself: only helm's own page is served a panel's page.
      go(to) {
        if (typeof to !== "string") throw new TypeError("helm.go needs a path");
        post({ helm: "go", to });
      },
      // The page's own word that the user is in the middle of something
      // here, so helm leaves it be when its file changes, and offers its
      // own Reload instead; helm.busy(false) takes it back.
      busy(on) {
        claimed = on !== false;
        tellBusy();
      },
      media(path) {
        if (typeof path !== "string") throw new TypeError("helm.media needs a path");
        mediaUsed = true;
        return media ? media.base + "?path=" + encodeURIComponent(path) : "";
      },
      // When a file the page shows or reads was last written, its size,
      // and helm's clock: {mtime, size, now}, or null where helm will not
      // say (missing, not this page's to see). mtime and now are helm's ms.
      async fileInfo(path) {
        if (typeof path !== "string") throw new TypeError("helm.fileInfo needs a path");
        if (!media || !media.info) return null;
        mediaUsed = true;
        try {
          const response = await fetch(
            media.info + "?path=" + encodeURIComponent(path),
            { cache: "no-store" },
          );
          return response.ok ? await response.json() : null;
        } catch {
          return null;
        }
      },
      // A file the agent declared this page may read (files on the panel
      // tools), for fetch() or a loader. Relative to the working directory.
      file(path) {
        if (typeof path !== "string") throw new TypeError("helm.file needs a path");
        if (!media || !media.files) return "";
        mediaUsed = true;
        const whole = path.startsWith("/");
        const parts = [];
        for (const part of path.split("/")) {
          if (part === "" || part === ".") continue;
          if (part === "..") parts.pop(); else parts.push(part);
        }
        return media.files + (whole ? "/a/" : "/r/") +
          parts.map(encodeURIComponent).join("/");
      },
      on(type, listener) {
        if (typeof listener !== "function") return;
        if (type === "data") listeners.push(listener);
        if (type === "state") stateListeners.push(listener);
      },
      get data() {
        return data;
      },
      get state() {
        return state;
      },
    }),
  });
  // A plain path in an <img>, <video>, <audio> or <source> loads as this
  // page's media, as helm.media(path) would (docs/agent-panels.md, Step 6):
  // a relative one from the page's own directory where the page is a file,
  // else from the session's. Addresses, data and helm's routes stay as they
  // are. The test is panel-refs.ts's isMediaPath, which helm checks the
  // page's paths with as the agent gives it.
  const isPath = (text) => text !== "" && !/^[a-z][a-z0-9+.-]*:/i.test(text) &&
    !text.startsWith("//") && !text.startsWith("#") &&
    !/^\\/panel-[a-z]+\\//.test(text) && !/[\\s'"\`<>{}+$\\\\]/.test(text);
  const pathOf = (text) => {
    if (!media || !isPath(text)) return null;
    if (text.startsWith("/") || !media.dir) return text;
    const parts = media.dir.split("/");
    for (const part of text.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") { if (parts.length > 1) parts.pop(); } else parts.push(part);
    }
    return parts.join("/");
  };
  const MEDIA_TAGS = "img, video, audio, source";
  const adopt = (node) => {
    for (const name of ["src", "poster"]) {
      const raw = node.getAttribute(name);
      const path = raw === null ? null : pathOf(raw.trim());
      if (path === null) continue;
      if (name === "src") node.setAttribute("data-helm-path", raw.trim());
      node.setAttribute(name, helm.media(path));
      const holder = node.parentElement;
      if (node.localName === "source" && holder &&
        (holder.localName === "video" || holder.localName === "audio")) {
        holder.load();
      }
    }
  };
  if (media) {
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") {
          if (record.target.matches(MEDIA_TAGS)) adopt(record.target);
          continue;
        }
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches(MEDIA_TAGS)) adopt(node);
          for (const each of node.querySelectorAll(MEDIA_TAGS)) adopt(each);
        }
      }
    }).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["src", "poster"],
    });
  }
  // A picture that will not load is said in words in its place, never a
  // broken icon: why, as helm says it, which helm also keeps for the agent.
  const failed = new WeakMap();
  const sayInstead = (node, text) => {
    let note = node.nextElementSibling;
    if (!note || !note.classList.contains("helm-missing")) {
      note = document.createElement("div");
      note.className = "helm-missing";
      note.setAttribute("role", "img");
      node.after(note);
    }
    note.textContent = text;
    note.title = text;
    node.style.display = "none";
    node.addEventListener("load", () => {
      note.remove();
      node.style.display = "";
    }, { once: true });
  };
  addEventListener("error", (event) => {
    const node = event.target;
    if (!(node instanceof HTMLImageElement)) return;
    const src = node.getAttribute("src") || "";
    if (!src || failed.get(node) === src) return;
    failed.set(node, src);
    const ask = media ? media.base + "?path=" : null;
    if (!ask || !src.startsWith(ask)) {
      sayInstead(node, "Image not loaded: " + src + ". A panel shows " +
        "images by a path in the session's directory, or inline data:, " +
        "never from the network.");
      return;
    }
    let path = node.getAttribute("data-helm-path");
    if (!path) {
      try {
        path = decodeURIComponent(src.slice(ask.length));
      } catch {
        path = src;
      }
    }
    const name = path.split("/").pop();
    if (!media.info) {
      sayInstead(node, "Image not found: " + name);
      return;
    }
    fetch(media.info + "?why=1&path=" + encodeURIComponent(path), {
      cache: "no-store",
    }).then(async (response) => {
      if (node.getAttribute("src") !== src) return;
      if (response.ok) {
        // It is there and served: only a picture this browser cannot draw.
        if (node.complete && node.naturalWidth === 0) {
          sayInstead(node, "Image could not be drawn: " + name);
        }
        return;
      }
      const body = await response.json().catch(() => null);
      const missing = body && typeof body.missing === "string"
        ? body.missing
        : "not found: " + path;
      sayInstead(node, "Image " + missing);
    }, () => sayInstead(node, "Image not found: " + name));
  }, true);
  addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const message = event.data;
    if (!message) return;
    if (message.helm === "data" && typeof message.data === "string") {
      try {
        data = JSON.parse(message.data);
      } catch {
        return;
      }
      for (const listener of listeners) {
        try {
          listener(data);
        } catch (error) {
          console.error(error);
        }
      }
      return;
    }
    if (message.helm === "autoscrolled" && typeof message.dy === "number") {
      for (const listener of autoscrolled) {
        try {
          listener(message.dy);
        } catch (error) {
          console.error(error);
        }
      }
      return;
    }
    if (message.helm === "state") {
      let saved = null;
      try {
        saved = typeof message.state === "string"
          ? JSON.parse(message.state)
          : null;
      } catch {
        saved = null;
      }
      const envelope = saved !== null && typeof saved === "object" &&
        "u" in saved && "k" in saved;
      if (!savedEarly) state = envelope ? saved.u : saved;
      const kept = envelope && saved.k && typeof saved.k === "object"
        ? saved.k
        : {};
      for (const name of kitEarly) kept[name] = kitState[name];
      kitState = kept;
      // A message arrives once per load; any later one is the same again.
      const merged = !restoredYet && (savedEarly || kitEarly.size > 0);
      restoredYet = true;
      if (merged) persist();
      for (const listener of kitRestored) {
        try {
          listener(kitState);
        } catch (error) {
          console.error(error);
        }
      }
      for (const listener of stateListeners) {
        try {
          listener(state);
        } catch (error) {
          console.error(error);
        }
      }
      return;
    }
    if (message.helm !== "theme") return;
    for (const [name, value] of Object.entries(message.vars || {})) {
      if (/^--[a-z-]+$/.test(name) && typeof value === "string") {
        document.documentElement.style.setProperty(name, value);
      }
    }
  });
  // A plain link to another page is the same ask as helm.go. A link within
  // the page is the browser's; one to another site goes nowhere, as ever.
  addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    const link = event.target instanceof Element && event.target.closest("a[href]");
    const to = link && link.getAttribute("href");
    if (!to || to.startsWith("#")) return;
    event.preventDefault();
    if (/^[a-z][a-z0-9+.-]*:/i.test(to) || to.startsWith("//")) return;
    post({ helm: "go", to });
  });
  const size = () => post({
    helm: "size",
    height: Math.ceil(document.documentElement.getBoundingClientRect().height),
  });
  addEventListener("load", size);
  new ResizeObserver(size).observe(document.documentElement);
  post({ helm: "ready", tag: /*HELM_TAG*/null });
})();
</script>
<style>
:root { color-scheme: light dark; }
.helm-missing { display: flex; align-items: center; justify-content: center;
  box-sizing: border-box; min-height: 4em; padding: 10px 12px;
  border: 1px dashed var(--line, #8888); border-radius: 6px;
  color: var(--muted, inherit); font: 12px/1.4 system-ui, sans-serif;
  text-align: center; overflow-wrap: anywhere; }
body { margin: 0; padding: 8px; font: 14px/1.45 system-ui, sans-serif;
  color: var(--text); background: transparent; }
</style>
`;

/**
 * The agent's html with the bridge first, without forcing quirks mode. The
 * import map (`vendor.ts`) goes before it, so it is in force before any
 * module of the page's resolves. The page tells helm's own page its `tag`
 * (`pageTag` of the html) as it loads.
 */
export function panelPage(
  html: string,
  media?: PanelPageMedia,
  importMap?: string,
  tag?: string,
): string {
  // JSON in a script: no "<" may end the script early.
  const map = importMap
    ? `<script type="importmap">${
      importMap.replaceAll("<", "\\u003c")
    }</script>`
    : "";
  const bridge = map + BRIDGE.replace(
    "/*HELM_MEDIA*/null",
    () => media ? JSON.stringify(media).replaceAll("<", "\\u003c") : "null",
  ).replace(
    "/*HELM_TAG*/null",
    () => tag !== undefined && /^[\w-]+$/.test(tag) ? `"${tag}"` : "null",
  );
  for (
    const pattern of [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /<!doctype[^>]*>/i]
  ) {
    const match = pattern.exec(html);
    if (match) {
      const end = match.index + match[0].length;
      return html.slice(0, end) + bridge + PANEL_KIT + html.slice(end);
    }
  }
  return `<!doctype html>${bridge}${PANEL_KIT}${html}`;
}
