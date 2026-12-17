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
import { addCopyButtons } from "./copy.ts";
import { emStrong } from "./em-strong.ts";
import {
  imagePathsIn,
  localImageHref,
  wholeImagePath,
} from "../host/images.ts";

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

/** A document that loads nothing, to build in. */
let inert: Document | undefined;

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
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
    if (session) addImages(box, session, inert);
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
