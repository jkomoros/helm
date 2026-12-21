/**
 * What a copy of words on helm's page puts on the clipboard. Left to itself,
 * the browser copies a selection as HTML with every computed style inlined,
 * so a paste into a doc, a chat or an email carries helm's theme: its
 * colours, backgrounds and fonts, and the labels of its buttons and menus.
 * Instead, a copy is the words' structure alone: light markdown as plain
 * text, and bare semantic HTML (bold, code, lists, links, headings, quotes)
 * for the apps that take it.
 *
 * The work is in three pure steps, so tests need no DOM: `cleanTree` walks
 * nodes into a small tree of only the tags worth keeping, dropping helm's
 * chrome; `toMarkdown` and `toHtml` write that tree out.
 */

import { clipboardHtml, writeClipboard } from "./copy.ts";

/** A kept piece of the words: text, or a semantic element around more. */
export type Clean = string | CleanElement;

export interface CleanElement {
  tag: string;
  children: Clean[];
  /** A link's target, only an absolute web or mail address. */
  href?: string;
  /** A code block's language, from marked's `language-…` class. */
  lang?: string;
  /** The number an ordered list starts at, when not 1. */
  start?: number;
}

/** As much of a DOM node as the walk reads, so tests can build their own. */
export interface NodeLike {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  childNodes: ArrayLike<NodeLike>;
  parentNode?: NodeLike | null;
  getAttribute?(name: string): string | null;
}

export interface WalkOptions {
  /** False for a node outside what was selected. */
  include?(node: NodeLike): boolean;
  /** The selected part of a text node's text. */
  text?(node: NodeLike): string;
  /** True for an element the page does not show, or will not select. */
  hidden?(element: NodeLike): boolean;
  /** True for an element that shows its text's line breaks as written. */
  preserve?(element: NodeLike): boolean;
}

/** helm's chrome, never words: controls, icons, key hints, times. */
const DROP = new Set([
  "button",
  "svg",
  "input",
  "textarea",
  "select",
  "option",
  "script",
  "style",
  "template",
  "kbd",
  "time",
  "img",
  "canvas",
  "video",
  "audio",
  "iframe",
  "dialog",
]);
const CHROME_ROLES = new Set([
  "button",
  "menu",
  "menubar",
  "toolbar",
  "tooltip",
  "img",
]);

/** Tags kept as they are, and the old names of some. */
const RENAME: Record<string, string> = {
  b: "strong",
  i: "em",
  s: "del",
  strike: "del",
};
const KEEP = new Set([
  "strong",
  "em",
  "code",
  "del",
  "a",
  "br",
  "hr",
  "p",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
]);
/** Tags that hold blocks: kept as a bare `div`, so their text breaks lines. */
const BLOCKISH = new Set([
  "div",
  "section",
  "article",
  "aside",
  "header",
  "footer",
  "main",
  "nav",
  "details",
  "summary",
  "figure",
  "figcaption",
  "dl",
  "dt",
  "dd",
]);
const INLINE = new Set(["strong", "em", "code", "del", "a", "br"]);
/** Containers whose own whitespace between children is only layout. */
const STRUCTURAL = new Set([
  "ul",
  "ol",
  "table",
  "thead",
  "tbody",
  "tr",
]);
/** The ancestors a selection inside them keeps, for its format. */
const WRAP = new Set(["strong", "em", "code", "del", "a", "pre"]);

const ELEMENT = 1;
const TEXT = 3;
const FRAGMENT = 11;
const DOCUMENT = 9;

function tagOf(node: NodeLike): string {
  const tag = node.nodeName.toLowerCase();
  return RENAME[tag] ?? tag;
}

function isChrome(element: NodeLike, options: WalkOptions): boolean {
  const attr = (name: string) => element.getAttribute?.(name) ?? null;
  return DROP.has(element.nodeName.toLowerCase()) ||
    attr("aria-hidden") === "true" ||
    attr("hidden") !== null ||
    attr("data-no-copy") !== null ||
    CHROME_ROLES.has(attr("role") ?? "") ||
    (options.hidden?.(element) ?? false);
}

function safeHref(href: string | null): string | undefined {
  return href && /^(?:https?:|mailto:)/i.test(href.trim())
    ? href.trim()
    : undefined;
}

/** A code block's language, from its `<code class="language-…">`. */
function langOf(pre: NodeLike): string | undefined {
  for (const child of Array.from(pre.childNodes)) {
    if (child.nodeType !== ELEMENT) continue;
    const match = /(?:^|\s)language-([\w+#.-]+)/.exec(
      child.getAttribute?.("class") ?? "",
    );
    if (match) return match[1];
  }
  return undefined;
}

/**
 * The element `node` becomes around `children`: itself for a kept tag, a
 * bare `div` for one that holds blocks, and nothing (its children alone) for
 * the rest, such as a `span`.
 */
function shape(node: NodeLike, children: Clean[]): Clean[] {
  const tag = tagOf(node);
  if (tag === "br" || tag === "hr") return [{ tag, children: [] }];
  if (children.length === 0) return [];
  if (tag === "a") {
    const href = safeHref(node.getAttribute?.("href") ?? null);
    return href ? [{ tag, href, children }] : children;
  }
  if (tag === "pre") {
    const lang = langOf(node);
    return [{ tag, children, ...(lang ? { lang } : {}) }];
  }
  if (tag === "ol") {
    const start = Number(node.getAttribute?.("start") ?? "1");
    return [{
      tag,
      children,
      ...(Number.isInteger(start) && start !== 1 ? { start } : {}),
    }];
  }
  if (KEEP.has(tag)) return [{ tag, children }];
  if (BLOCKISH.has(tag)) return [{ tag: "div", children }];
  return children;
}

/** The words under `node`, as a tree of only what is worth copying. */
export function cleanTree(node: NodeLike, options: WalkOptions = {}): Clean[] {
  return walk(node, options, false);
}

function walk(node: NodeLike, options: WalkOptions, keep: boolean): Clean[] {
  if (options.include && !options.include(node)) return [];
  if (node.nodeType === TEXT) {
    const text = options.text ? options.text(node) : node.nodeValue ?? "";
    if (!text) return [];
    if (!keep) return [text];
    // Line breaks the page shows, as breaks.
    const out: Clean[] = [];
    text.split("\n").forEach((line, i) => {
      if (i > 0) out.push({ tag: "br", children: [] });
      if (line) out.push(line);
    });
    return out;
  }
  if (node.nodeType === FRAGMENT || node.nodeType === DOCUMENT) {
    return Array.from(node.childNodes).flatMap((child) =>
      walk(child, options, keep)
    );
  }
  if (node.nodeType !== ELEMENT || isChrome(node, options)) return [];
  const tag = tagOf(node);
  const keeps = tag !== "pre" &&
    (keep || (options.preserve?.(node) ?? false));
  let children = Array.from(node.childNodes).flatMap((child) =>
    walk(child, options, keeps)
  );
  if (STRUCTURAL.has(tag)) {
    children = children.filter((c) => typeof c !== "string" || c.trim());
  }
  return shape(node, children);
}

/**
 * Wraps a selection's tree in the formatting it sits inside: words selected
 * within bold, a link or a code block keep it. Stops at the first ancestor
 * that is not such formatting.
 */
export function wrapInAncestors(
  tree: Clean[],
  from: NodeLike | null | undefined,
): Clean[] {
  for (let node = from; node; node = node.parentNode) {
    if (node.nodeType !== ELEMENT || !WRAP.has(tagOf(node))) break;
    tree = shape(node, tree);
  }
  return tree;
}

// ---- Markdown ----

function isInline(node: Clean): boolean {
  return typeof node === "string" || INLINE.has(node.tag);
}

/** All the text under a node, as written: a code block's contents. */
function textOf(node: Clean): string {
  if (typeof node === "string") return node;
  if (node.tag === "br") return "\n";
  return node.children.map(textOf).join("");
}

/** Markers around words, with spaces at their edges kept outside. */
function around(inner: string, mark: string): string {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!;
  return match[2] ? `${match[1]}${mark}${match[2]}${mark}${match[3]}` : inner;
}

function inlineMarkdown(nodes: Clean[]): string {
  return nodes.map((node) => {
    if (typeof node === "string") return node.replace(/\s+/g, " ");
    const inner = () => inlineMarkdown(node.children);
    switch (node.tag) {
      case "br":
        return "\n";
      case "strong":
        return around(inner(), "**");
      case "em":
        return around(inner(), "*");
      case "del":
        return around(inner(), "~~");
      case "code": {
        const code = textOf(node).replace(/\s+/g, " ");
        const ticks = code.includes("`") ? "``" : "`";
        const pad = ticks.length > 1 ? " " : "";
        return code.trim() ? `${ticks}${pad}${code}${pad}${ticks}` : code;
      }
      case "a": {
        const text = inner().trim();
        return text && text !== node.href ? `[${text}](${node.href})` : text;
      }
      default:
        // A block inside inline text: its words, on their own.
        return blocksMarkdown([node]).join(" ");
    }
  }).join("");
}

/** A run of inline nodes as one paragraph's text. */
function paragraph(nodes: Clean[]): string {
  return inlineMarkdown(nodes).replace(/[ \t]*\n[ \t]*/g, "\n").trim();
}

function blocksMarkdown(nodes: Clean[]): string[] {
  const out: string[] = [];
  let run: Clean[] = [];
  const flush = () => {
    const text = paragraph(run);
    if (text) out.push(text);
    run = [];
  };
  for (const node of nodes) {
    if (isInline(node)) {
      run.push(node);
      continue;
    }
    flush();
    const text = blockMarkdown(node as CleanElement);
    if (text) out.push(text);
  }
  flush();
  return out;
}

function fence(code: string, lang = ""): string {
  const body = code.endsWith("\n") ? code.slice(0, -1) : code;
  const longest = Math.max(
    2,
    ...(body.match(/`+/g) ?? []).map((ticks) => ticks.length),
  );
  const ticks = "`".repeat(longest + 1);
  return `${ticks}${lang}\n${body}\n${ticks}`;
}

/** An item's blocks: a list nested in it sits tight under its words. */
function itemMarkdown(children: Clean[]): string {
  let body = "";
  let run: Clean[] = [];
  const add = (text: string, tight: boolean) => {
    if (text) body += body ? (tight ? "\n" : "\n\n") + text : text;
  };
  const flush = () => {
    add(blocksMarkdown(run).join("\n\n"), false);
    run = [];
  };
  for (const child of children) {
    if (
      typeof child !== "string" && (child.tag === "ul" || child.tag === "ol")
    ) {
      flush();
      add(listMarkdown(child), true);
    } else run.push(child);
  }
  flush();
  return body;
}

function listMarkdown(list: CleanElement): string {
  const ordered = list.tag === "ol";
  let n = list.start ?? 1;
  return list.children.map((item) => {
    const children = typeof item !== "string" && item.tag === "li"
      ? item.children
      : [item];
    const body = itemMarkdown(children);
    if (!body) return "";
    const marker = ordered ? `${n++}. ` : "- ";
    const indent = " ".repeat(marker.length);
    return body.split("\n").map((line, i) =>
      i === 0 ? marker + line : line ? indent + line : line
    ).join("\n");
  }).filter(Boolean).join("\n");
}

function rowsOf(node: Clean): CleanElement[] {
  if (typeof node === "string") return [];
  if (node.tag === "tr") return [node];
  return node.children.flatMap(rowsOf);
}

function tableMarkdown(table: CleanElement): string {
  const rows = rowsOf(table).map((row) =>
    row.children.filter((cell) => typeof cell !== "string").map((cell) =>
      paragraph((cell as CleanElement).children).replace(/\n/g, " ")
        .replace(/\|/g, "\\|")
    )
  ).filter((cells) => cells.length > 0);
  if (rows.length === 0) return "";
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const out = [line(rows[0])];
  out.push(line(rows[0].map(() => "---")));
  for (const row of rows.slice(1)) out.push(line(row));
  return out.join("\n");
}

function blockMarkdown(node: CleanElement): string {
  switch (node.tag) {
    case "pre":
      return fence(textOf(node), node.lang);
    case "hr":
      return "---";
    case "ul":
    case "ol":
      return listMarkdown(node);
    case "li":
      return listMarkdown({ tag: "ul", children: [node] });
    case "blockquote":
      return blocksMarkdown(node.children).join("\n\n").split("\n")
        .map((line) => line ? `> ${line}` : ">").join("\n");
    case "table":
    case "thead":
    case "tbody":
    case "tr":
      return tableMarkdown(node);
    case "th":
    case "td":
      return paragraph(node.children);
    default: {
      const heading = /^h([1-6])$/.exec(node.tag);
      const body = blocksMarkdown(node.children).join(
        heading ? " " : "\n\n",
      );
      if (!heading || !body) return body;
      return `${"#".repeat(Number(heading[1]))} ${body.replace(/\n/g, " ")}`;
    }
  }
}

/** The tree as light markdown, for the clipboard's plain text. */
export function toMarkdown(tree: Clean[]): string {
  return blocksMarkdown(tree).join("\n\n");
}

// ---- HTML ----

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function htmlOf(node: Clean): string {
  if (typeof node === "string") return escapeHtml(node.replace(/\s+/g, " "));
  const { tag } = node;
  if (tag === "br" || tag === "hr") return `<${tag}>`;
  if (tag === "pre") {
    return `<pre><code>${escapeHtml(textOf(node))}</code></pre>`;
  }
  const attrs = tag === "a" && node.href
    ? ` href="${escapeHtml(node.href)}"`
    : tag === "ol" && node.start !== undefined
    ? ` start="${node.start}"`
    : "";
  return `<${tag}${attrs}>${node.children.map(htmlOf).join("")}</${tag}>`;
}

/**
 * The tree as bare HTML: only semantic tags, a link's href and a list's
 * start, and no class, style or colour of the page's.
 */
export function toHtml(tree: Clean[]): string {
  return tree.map(htmlOf).join("");
}

/** Both of a clipboard's flavours, for the words under `node`. */
export function cleanCopy(
  node: NodeLike,
  options: WalkOptions = {},
): { text: string; html: string } {
  const tree = cleanTree(node, options);
  return { text: toMarkdown(tree), html: toHtml(tree) };
}

// ---- The page ----

/** Both flavours for what a range of the live page selects. */
export function cleanCopyRange(range: Range): { text: string; html: string } {
  const root = range.commonAncestorContainer;
  const options: WalkOptions = {
    include: (node) => range.intersectsNode(node as Node),
    text: (node) => {
      let text = node.nodeValue ?? "";
      if (node === range.endContainer) text = text.slice(0, range.endOffset);
      if (node === range.startContainer) text = text.slice(range.startOffset);
      return text;
    },
    hidden: (element) => {
      const style = getComputedStyle(element as Element);
      return style.display === "none" || style.visibility === "hidden" ||
        style.userSelect === "none";
    },
    preserve: (element) =>
      /^(?:pre|pre-wrap|pre-line|break-spaces)$/.test(
        getComputedStyle(element as Element).whiteSpace,
      ),
  };
  const tree = wrapInAncestors(
    cleanTree(root as NodeLike, options),
    root.nodeType === TEXT ? root.parentNode as NodeLike : null,
  );
  return { text: toMarkdown(tree), html: toHtml(tree) };
}

/**
 * True when the selection is in a box the user types in, whose copy is its
 * own. A box merely focused does not count: selecting a message's words may
 * leave the composer focused.
 */
function inEditable(range: Range): boolean {
  const editable =
    "input, textarea, [contenteditable]:not([contenteditable=false])";
  const root = range.commonAncestorContainer;
  const element = root instanceof Element ? root : root.parentElement;
  if (element?.closest(editable)) return true;
  // A box's own selection shows the page a range around the box.
  const active = document.activeElement;
  return Boolean(active?.matches(editable) && range.intersectsNode(active));
}

/** Copies a range's words, clean, as the popover's Copy does. */
export async function copyRange(range: Range, fallback = ""): Promise<void> {
  let clean: { text: string; html: string } | undefined;
  try {
    clean = cleanCopyRange(range);
  } catch {
    // The words alone still copy.
  }
  const text = clean?.text ?? "";
  await writeClipboard(text || fallback, text ? clean?.html : undefined);
}

if (typeof document !== "undefined") {
  document.addEventListener("copy", (event) => {
    if (event.defaultPrevented || !event.clipboardData) return;
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      return;
    }
    const range = selection.getRangeAt(0);
    if (inEditable(range)) return;
    let text: string;
    let html: string | undefined;
    try {
      ({ text, html } = cleanCopyRange(range));
    } catch {
      // The browser's own copy would carry the page's styles: words alone.
      text = selection.toString();
      html = undefined;
    }
    // Only chrome selected: let the browser copy what it would.
    if (!text) return;
    event.clipboardData.setData("text/plain", text);
    if (html !== undefined) {
      event.clipboardData.setData("text/html", clipboardHtml(html));
    }
    event.preventDefault();
  });
}
