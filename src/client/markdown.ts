/**
 * Markdown to safe HTML. Transcripts are untrusted: a model can be talked
 * into writing anything, and tool output is whatever was on disk or the web.
 * Everything is sanitized, and the page's content security policy stops what
 * is left from loading anything remote.
 *
 * The one place the page turns agent-written words into something to show.
 * Pick by the room there is:
 * - `markdown`: a message, report, brief or mark, blocks and all.
 * - `inlineMarkdown`: a one-liner in a card (a wait, an action, a goal, an
 *   assumption): bold, italic, code and links, no blocks.
 * - `plainInline`: a row, label, button or tooltip, where marks cannot show:
 *   the words alone.
 * Agent text interpolated as is shows its asterisks.
 */

import DOMPurify from "dompurify";
import { html, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { marked } from "marked";
import { addCopyButtons, setMessageHtml } from "./copy.ts";
import { cleanCopy } from "./clean-copy.ts";
import { emStrong } from "./em-strong.ts";
import {
  imagePathsIn,
  localImageHref,
  wholeImagePath,
} from "../host/images.ts";
import {
  htmlPathsIn,
  localFileHref,
  wholeHtmlPath,
} from "../host/html-files.ts";
import {
  modelPathsIn,
  modelViewHref,
  wholeModelPath,
} from "../host/model-paths.ts";
import { iconMarkup } from "./icons.ts";
import { PREVIEW } from "./image-preview.ts";
import {
  type LinkedSession,
  type SessionDirectory,
  sessionDirectory,
  sessionHref,
  sessionPlace,
  sessionRefs,
  sessionTooltip,
} from "./session-links.ts";

marked.setOptions({ gfm: true, breaks: true });
// Bold around an italic that ends in punctuation, as in `**a *b `c`*, d.**`,
// which marked leaves as literal asterisks.
marked.use({ tokenizer: { emStrong } });

/** Marks a link that stands for a markdown image of a local file. */
const IMAGE_MARK = "data-md-image";

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// `<img>` is forbidden, so that nothing a message says loads on its own. A
// markdown image of a local file becomes a marked link instead, which
// `addImages` draws as the image, from helm.
marked.use({
  renderer: {
    image({ href, text }) {
      // A markdown image of a model is a link to it, which
      // `addModelLinks` gives its View 3D control.
      const model = wholeModelPath(href);
      if (model) {
        return `<a href="${escape(model)}">${escape(text || model)}</a>`;
      }
      const path = wholeImagePath(href);
      if (!path) return false;
      return `<a href="${escape(path)}" ${IMAGE_MARK}>${escape(text)}</a>`;
    },
  },
});

/** The class of a thumbnail's link, and of the row thumbnails sit in. */
const THUMB = "md-image";
const THUMBS = "md-images";

// A thumbnail helm would not serve (not under the session's directories, or
// not there) is taken away rather than left broken. Inline handlers are
// against the page's policy, so one listener answers for all of them.
if (typeof document !== "undefined") {
  document.addEventListener("error", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLImageElement)) return;
    const link = target.closest(`a.${THUMB}`);
    if (!link) return;
    const row = link.parentElement;
    link.remove();
    if (row?.classList.contains(THUMBS) && !row.children.length) row.remove();
  }, true);
}

const BLOCKS = "p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote";

/**
 * Draws the local images a message names: a markdown image in its place, a
 * path (bare, in a code span or a link's address) as a thumbnail at the end
 * of the paragraph or item it is in. Each once.
 */
function addImages(root: Element, session: string, doc: Document) {
  const seen = new Set<string>();
  const thumb = (path: string, alt: string) => {
    const href = localImageHref(session, path);
    const link = doc.createElement("a");
    link.className = THUMB;
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = path;
    const img = doc.createElement("img");
    img.src = href;
    img.alt = alt;
    img.loading = "lazy";
    img.setAttribute(PREVIEW, "");
    link.append(img);
    return link;
  };
  const beneath = (node: Node, path: string) => {
    if (seen.has(path)) return;
    seen.add(path);
    const element = node instanceof Element ? node : node.parentElement;
    const block = element?.closest(BLOCKS);
    const host = block ?? root;
    let row = [...host.children].find((child) =>
      child.classList.contains(THUMBS)
    );
    if (!row) {
      row = doc.createElement("span");
      row.className = THUMBS;
      host.append(row);
    }
    row.append(thumb(path, path.split("/").at(-1)!));
  };
  // Found first, then changed: the walk must not see its own changes.
  const marked = [...root.querySelectorAll(`a[${IMAGE_MARK}]`)];
  const links = [...root.querySelectorAll("a[href]")]
    .filter((link) => !link.hasAttribute(IMAGE_MARK));
  const codes = [...root.querySelectorAll("code")]
    .filter((code) => !code.closest("pre"));
  const texts: Text[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest("code, pre, a")) texts.push(node as Text);
  }
  for (const link of marked) {
    const path = wholeImagePath(link.getAttribute("href") ?? "");
    if (!path) continue;
    seen.add(path);
    const image = thumb(path, link.textContent || path);
    link.replaceWith(image);
  }
  for (const link of links) {
    const path = wholeImagePath(link.getAttribute("href") ?? "");
    if (path) beneath(link, path);
  }
  for (const code of codes) {
    const path = wholeImagePath(code.textContent ?? "");
    if (path) beneath(code, path);
  }
  for (const text of texts) {
    for (const path of imagePathsIn(text.data)) beneath(text, path);
  }
}

/** The class of the controls beside an HTML path, and of its Panel button. */
export const HTML_OPEN = "html-open";
export const HTML_PANEL = "html-open-panel";
/** The class of a View 3D button, which is also a Panel button. */
export const MODEL_VIEW_BUTTON = "model-view";
/** The event a Panel button sends up, for the app to open its panel. */
export const HTML_PANEL_EVENT = "helm-html-panel";

/** What a Panel button asks the app to show. */
export interface HtmlPanelRequest {
  session: string;
  path: string;
  href: string;
  /** The heading, when not the file's name (a closed panel's title). */
  title?: string;
  /** A page of helm's own kit, given helm's colours when it is ready. */
  themed?: boolean;
  /** The artifact it shows, when opened from the session's artifacts. */
  artifact?: string;
  /** What it can switch to, newest first (`artifacts-view.ts`). */
  versions?: { id: number | null; label: string; href: string }[];
  /** The one of `versions` shown. */
  version?: number | null;
}

// One listener for every Panel button, which, being in a string of HTML,
// carries none of its own (as `copy.ts`).
if (typeof document !== "undefined") {
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLButtonElement>(`button.${HTML_PANEL}`);
    if (!button) return;
    const { session, path, href } = button.dataset;
    if (!session || !path || !href) return;
    event.preventDefault();
    button.dispatchEvent(
      new CustomEvent<HtmlPanelRequest>(HTML_PANEL_EVENT, {
        bubbles: true,
        detail: { session, path, href },
      }),
    );
  });
}

/**
 * Puts Open and Panel beside each absolute path to an HTML file a message
 * names: in a link's address (which then opens the page too), a code span or
 * running text. helm serves the page (`src/host/local-files.ts`), so it opens
 * wherever helm's page does.
 */
function addHtmlLinks(root: Element, session: string, doc: Document) {
  const controls = (path: string) => {
    const href = localFileHref(session, path);
    const box = doc.createElement("span");
    box.className = HTML_OPEN;
    const tab = doc.createElement("a");
    tab.href = href;
    tab.target = "_blank";
    tab.rel = "noopener noreferrer";
    tab.title = "Open in a new tab";
    tab.setAttribute("aria-label", `Open ${path} in a new tab`);
    tab.innerHTML = iconMarkup("external");
    const panel = doc.createElement("button");
    panel.type = "button";
    panel.className = HTML_PANEL;
    panel.title = "Open in a side panel";
    panel.setAttribute("aria-label", `Open ${path} in a side panel`);
    panel.dataset.session = session;
    panel.dataset.path = path;
    panel.dataset.href = href;
    panel.innerHTML = iconMarkup("side-panel");
    box.append(tab, panel);
    return box;
  };
  // Found first, then changed: the walk must not see its own changes.
  const links = [...root.querySelectorAll("a[href]")];
  const codes = [...root.querySelectorAll("code")]
    .filter((code) => !code.closest("pre, a"));
  const texts: Text[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest("code, pre, a")) texts.push(node as Text);
  }
  for (const link of links) {
    const path = wholeHtmlPath(link.getAttribute("href") ?? "");
    if (!path) continue;
    link.setAttribute("href", localFileHref(session, path));
    link.after(controls(path));
  }
  for (const code of codes) {
    const path = wholeHtmlPath(code.textContent ?? "");
    if (path) code.after(controls(path));
  }
  for (const text of texts) {
    let rest: Text = text;
    for (const path of htmlPathsIn(text.data)) {
      const at = rest.data.indexOf(path);
      if (at < 0) continue;
      const after = rest.splitText(at + path.length);
      rest.after(controls(path));
      rest = after;
    }
  }
}

/**
 * Puts View 3D beside each absolute path to a 3D model a message names
 * (`docs/rich-views.md`, slice 5): in a link's address (which then opens the
 * viewer too), a code span or running text. It opens helm's own viewer of
 * the model (`src/web/model-view.ts`) in the side panel, as a Panel button
 * opens an HTML page.
 */
function addModelLinks(root: Element, session: string, doc: Document) {
  const controls = (path: string) => {
    const href = modelViewHref(session, path);
    const box = doc.createElement("span");
    box.className = HTML_OPEN;
    const view = doc.createElement("button");
    view.type = "button";
    view.className = `${HTML_PANEL} ${MODEL_VIEW_BUTTON}`;
    view.title = "View in 3D";
    view.setAttribute("aria-label", `View ${path} in 3D`);
    view.dataset.session = session;
    view.dataset.path = path;
    view.dataset.href = href;
    view.innerHTML = iconMarkup("cube");
    box.append(view);
    return box;
  };
  const links = [...root.querySelectorAll("a[href]")];
  const codes = [...root.querySelectorAll("code")]
    .filter((code) => !code.closest("pre, a"));
  const texts: Text[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest("code, pre, a")) texts.push(node as Text);
  }
  for (const link of links) {
    const path = wholeModelPath(link.getAttribute("href") ?? "");
    if (!path) continue;
    link.setAttribute("href", modelViewHref(session, path));
    link.after(controls(path));
  }
  for (const code of codes) {
    const path = wholeModelPath(code.textContent ?? "");
    if (path) code.after(controls(path));
  }
  for (const text of texts) {
    let rest: Text = text;
    for (const path of modelPathsIn(text.data)) {
      const at = rest.data.indexOf(path);
      if (at < 0) continue;
      const after = rest.splitText(at + path.length);
      rest.after(controls(path));
      rest = after;
    }
  }
}

/** The sessions the page knows, which a message's references link to. */
let sessions: SessionDirectory = sessionDirectory([]);

/**
 * Tells the renderer which sessions there are, as the page learns of them.
 * Rendered messages are redone only when an id or a title changed.
 */
export function setLinkedSessions(all: Iterable<LinkedSession>): void {
  const next = sessionDirectory(all);
  const changed = next.signature !== sessions.signature;
  sessions = next;
  if (changed) cache.clear();
}

/** Marks a link to a session, whose tooltip says where it stands now. */
const SESSION_LINK = "data-session-link";

/**
 * Makes the sessions a message names links to them, in the page: a link of
 * the agent's own to a session's place, a quoted title, an id. Pull requests
 * named in full link to GitHub. Code and existing links are left alone.
 */
function addSessionLinks(root: Element, doc: Document) {
  for (const link of root.querySelectorAll("a[href]")) {
    const id = sessionHref(link.getAttribute("href") ?? "");
    if (!id) continue;
    link.setAttribute("href", sessionPlace(id));
    link.removeAttribute("target");
    link.removeAttribute("rel");
    link.setAttribute(SESSION_LINK, id);
  }
  const texts: Text[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest("code, pre, a, button")) {
      texts.push(node as Text);
    }
  }
  for (const text of texts) {
    const refs = sessionRefs(text.data, sessions);
    // From the end, so the earlier offsets still hold.
    for (const ref of refs.reverse()) {
      text.splitText(ref.end);
      const words = text.splitText(ref.start);
      const link = doc.createElement("a");
      link.href = ref.href;
      if (ref.session) {
        link.setAttribute(SESSION_LINK, ref.session);
      } else {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      link.append(words.data);
      words.replaceWith(link);
    }
  }
}

// A link to a session says, on hover, where that session stands now: read
// then, so the rendered message need not change as its status does.
if (typeof document !== "undefined") {
  document.addEventListener("mouseover", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest(`a[${SESSION_LINK}]`);
    if (!link) return;
    const session = sessions.byId.get(link.getAttribute(SESSION_LINK)!);
    link.setAttribute("title", session ? sessionTooltip(session) : "");
  });
}

/** A document that loads nothing, to build in. */
let inert: Document | undefined;

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  // A place in the page (`#/s/<id>`) opens here, not in a new tab.
  if (node.tagName === "A" && !node.getAttribute("href")?.startsWith("#")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

const cache = new Map<string, string>();
const CACHE_LIMIT = 500;

/**
 * `session`, when given, is whose message it is: the local images it names
 * are drawn, from that session's directories.
 */
export function renderMarkdown(
  source: string,
  remember = true,
  session?: string,
): string {
  const key = session ? `${session}\u0000${source}` : source;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const fragment = DOMPurify.sanitize(
    marked.parse(source, { async: false }),
    {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["style", "form", "input", "button", "iframe", "img"],
      FORBID_ATTR: ["style", "srcset"],
      RETURN_DOM_FRAGMENT: true,
    },
  );
  // helm's own copy buttons go in after sanitizing, which forbids buttons,
  // and into the parsed tree rather than the string, where no text the model
  // wrote can be mistaken for a tag.
  inert ??= document.implementation.createHTMLDocument("");
  const box = inert.createElement("div");
  if (fragment) {
    addCopyButtons(fragment);
    box.append(fragment);
    // In the inert document, so that no image loads until the page shows it.
    if (session) {
      addImages(box, session, inert);
      addHtmlLinks(box, session, inert);
      addModelLinks(box, session, inert);
    }
    addSessionLinks(box, inert);
  }
  const html = box.innerHTML;
  if (remember) {
    if (cache.size >= CACHE_LIMIT) {
      cache.delete(cache.keys().next().value!);
    }
    cache.set(key, html);
  }
  return html;
}

/** Markdown drawn as bare HTML, without helm's chrome or colours. */
export function cleanHtml(text: string): string {
  const box = document.createElement("div");
  box.innerHTML = renderMarkdown(text, false);
  return cleanCopy(box).html;
}
setMessageHtml(cleanHtml);

/** Markdown as a Lit part, in a `.md` box; `session` as `renderMarkdown`. */
export function markdown(
  text: string,
  session?: string,
  className = "md",
): TemplateResult {
  return html`<div class="${className}">${
    unsafeHTML(renderMarkdown(text, true, session))
  }</div>`;
}

export { inlineMarkdown, plainInline } from "./inline-markdown.ts";
