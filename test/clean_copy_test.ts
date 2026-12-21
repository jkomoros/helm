import { assertEquals } from "@std/assert";
import {
  cleanCopy,
  cleanTree,
  type NodeLike,
  toHtml,
  toMarkdown,
  wrapInAncestors,
} from "../src/client/clean-copy.ts";

type Child = NodeLike | string;

/** A stand-in element: its tag, its attributes, its children. */
function el(
  tag: string,
  attrs: Record<string, string> = {},
  ...children: Child[]
): NodeLike {
  const node: NodeLike = {
    nodeType: 1,
    nodeName: tag.toUpperCase(),
    nodeValue: null,
    childNodes: [],
    parentNode: null,
    getAttribute: (name) => attrs[name] ?? null,
  };
  node.childNodes = children.map((child) => {
    const kid: NodeLike = typeof child === "string"
      ? { nodeType: 3, nodeName: "#text", nodeValue: child, childNodes: [] }
      : child;
    kid.parentNode = node;
    return kid;
  });
  return node;
}

/** A message as the transcript draws it: chrome around rendered markdown. */
function message(...body: Child[]): NodeLike {
  return el(
    "div",
    { class: "item md markable", style: "color: red" },
    el("select", { class: "mark-menu" }, el("option", {}, "mark as…")),
    el(
      "button",
      { class: "copy-msg", "aria-label": "Copy" },
      el("svg", {}, el("rect", {})),
    ),
    ...body,
  );
}

Deno.test("bold, italic and inline code become markdown", () => {
  const { text, html } = cleanCopy(message(
    el(
      "p",
      { class: "x" },
      "Run ",
      el("code", { style: "background: #333" }, "deno task test"),
      " with ",
      el("strong", {}, "care "),
      "and ",
      el("em", {}, "patience"),
      ".",
    ),
  ));
  assertEquals(text, "Run `deno task test` with **care** and *patience*.");
  assertEquals(
    html,
    "<div><p>Run <code>deno task test</code> with <strong>care </strong>and <em>patience</em>.</p></div>",
  );
});

Deno.test("lists, nested and ordered, keep their markers", () => {
  const { text } = cleanCopy(el(
    "div",
    {},
    el(
      "ul",
      {},
      "\n",
      el(
        "li",
        {},
        "one",
        el("ol", { start: "3" }, el("li", {}, "three"), el("li", {}, "four")),
      ),
      "\n",
      el("li", {}, el("p", {}, "two"), el("p", {}, "more")),
      "\n",
    ),
  ));
  assertEquals(text, "- one\n  3. three\n  4. four\n- two\n\n  more");
});

Deno.test("links keep their target; unsafe ones keep only their words", () => {
  const { text, html } = cleanCopy(el(
    "p",
    {},
    el("a", { href: "https://example.com/a", class: "ext" }, "the docs"),
    " and ",
    el("a", { href: "javascript:alert(1)" }, "this"),
    " and ",
    el("a", { href: "https://example.com" }, "https://example.com"),
  ));
  assertEquals(
    text,
    "[the docs](https://example.com/a) and this and https://example.com",
  );
  assertEquals(
    html,
    '<p><a href="https://example.com/a">the docs</a> and this and <a href="https://example.com">https://example.com</a></p>',
  );
});

Deno.test("helm's chrome is dropped, however deep", () => {
  const { text, html } = cleanCopy(message(
    el(
      "div",
      { class: "head" },
      el("span", { class: "badge" }, el("kbd", { class: "key" }, "⌘K")),
      el("time", {}, "3m ago"),
      el("span", { "aria-hidden": "true" }, "●"),
      el("span", { role: "button" }, "Open"),
      el("span", { "data-no-copy": "" }, "label"),
    ),
    el("p", {}, "Only ", el("span", { class: "hl" }, "these"), " words."),
  ));
  assertEquals(text, "Only these words.");
  assertEquals(html, "<div><p>Only these words.</p></div>");
});

Deno.test("a code block is fenced with its language, its text as is", () => {
  const { text, html } = cleanCopy(el(
    "div",
    { class: "code-block" },
    el("button", { class: "copy-code" }, "Copy"),
    el(
      "pre",
      {},
      el("code", { class: "language-ts" }, "const a = 1;\n  <b>`x`</b>\n"),
    ),
  ));
  assertEquals(text, "```ts\nconst a = 1;\n  <b>`x`</b>\n```");
  assertEquals(
    html,
    "<div><pre><code>const a = 1;\n  &lt;b&gt;`x`&lt;/b&gt;\n</code></pre></div>",
  );
});

Deno.test("headings, quotes, rules and tables", () => {
  const tree = cleanTree(el(
    "div",
    {},
    el("h2", {}, "Plan"),
    el("blockquote", {}, el("p", {}, "a"), el("p", {}, "b")),
    el("hr", {}),
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el("tr", {}, el("th", {}, "k"), el("th", {}, "v")),
      ),
      el("tbody", {}, el("tr", {}, el("td", {}, "a|b"), el("td", {}, "2"))),
    ),
  ));
  assertEquals(
    toMarkdown(tree),
    "## Plan\n\n> a\n>\n> b\n\n---\n\n| k | v |\n| --- | --- |\n| a\\|b | 2 |",
  );
  assertEquals(
    toHtml(tree),
    "<div><h2>Plan</h2><blockquote><p>a</p><p>b</p></blockquote><hr><table><thead><tr><th>k</th><th>v</th></tr></thead><tbody><tr><td>a|b</td><td>2</td></tr></tbody></table></div>",
  );
});

Deno.test("text the page shows as written keeps its line breaks", () => {
  const span = el("span", { class: "user" }, "first line\nsecond  line");
  const { text, html } = cleanCopy(span, {
    preserve: (node) => node === span,
  });
  assertEquals(text, "first line\nsecond line");
  assertEquals(html, "first line<br>second line");
});

Deno.test("words selected inside formatting keep it", () => {
  const strong = el("strong", {}, "very bold words");
  el("p", {}, "some ", strong);
  const text = strong.childNodes[0];
  const tree = wrapInAncestors(
    cleanTree(text, { text: () => "bold" }),
    text.parentNode,
  );
  assertEquals(toMarkdown(tree), "**bold**");
  assertEquals(toHtml(tree), "<strong>bold</strong>");

  const code = el("code", { class: "language-sh" }, "ls -la\npwd\n");
  el("pre", {}, code);
  const inPre = wrapInAncestors(
    cleanTree(code.childNodes[0], { text: () => "ls -la\npwd" }),
    code,
  );
  assertEquals(toMarkdown(inPre), "```sh\nls -la\npwd\n```");
});

Deno.test("only chrome selected copies nothing", () => {
  assertEquals(
    cleanCopy(el("button", {}, "Send")),
    { text: "", html: "" },
  );
});

Deno.test("the html flavour keeps only semantic tags, with no style, class or colour", () => {
  const styled = (tag: string, ...kids: Child[]) =>
    el(tag, { class: "md x", style: "color: #fff; background: #111" }, ...kids);
  const { html } = cleanCopy(message(
    styled("h2", "A heading"),
    styled(
      "p",
      "Hello ",
      styled("strong", "Alice"),
      ", see ",
      el("a", {
        href: "https://example.com/",
        class: "link",
        style: "color: blue",
      }, "this"),
      ".",
    ),
    styled(
      "ul",
      styled("li", styled("span", "one")),
      styled("li", styled("em", "two")),
    ),
    styled("blockquote", styled("p", "quoted ", styled("code", "x"))),
    styled("pre", el("code", { class: "language-js" }, "let a = 1;\n")),
  ));
  assertEquals(/style=|class=|color/i.test(html), false);
  const allowed = new Set([
    "p",
    "strong",
    "em",
    "del",
    "ul",
    "ol",
    "li",
    "a",
    "code",
    "pre",
    "br",
    "hr",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "blockquote",
    "div",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
  ]);
  for (const [, tag] of html.matchAll(/<\/?([a-z0-9]+)/g)) {
    assertEquals(allowed.has(tag), true, `unexpected <${tag}>`);
  }
  // Attributes: a link's href, and nothing else.
  for (const [, attrs] of html.matchAll(/<[a-z0-9]+(\s[^>]*)>/g)) {
    assertEquals(/^ href="https:\/\/example\.com\/"$/.test(attrs), true, attrs);
  }
});
