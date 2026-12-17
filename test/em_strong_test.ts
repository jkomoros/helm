import { assertEquals } from "@std/assert";
import { Marked } from "marked";
import { emStrong } from "../src/client/em-strong.ts";

// As src/client/markdown.ts sets marked up; that module needs a DOM.
const md = new Marked({ gfm: true, breaks: true }).use({
  tokenizer: { emStrong },
});
const render = (source: string) =>
  (md.parse(source, { async: false }) as string).trim();
const inline = (source: string) => render(source).replace(/^<p>|<\/p>$/g, "");

Deno.test("bold around an italic that ends in a code span, then a comma", () => {
  assertEquals(
    render(
      "1. **In `a/b`, a widget becomes a *plain pattern calling `Fetcher`*, NOT a box behind a proxy.**",
    ),
    "<ol>\n<li><strong>In <code>a/b</code>, a widget becomes a " +
      "<em>plain pattern calling <code>Fetcher</code></em>, " +
      "NOT a box behind a proxy.</strong></li>\n</ol>",
  );
});

Deno.test("bold around an italic that ends in punctuation, then more", () => {
  assertEquals(
    inline("**a *b.*, c.**"),
    "<strong>a <em>b.</em>, c.</strong>",
  );
  assertEquals(
    inline("**a *b)*; c**"),
    "<strong>a <em>b)</em>; c</strong>",
  );
});

Deno.test("bold with a code span at its start or end", () => {
  assertEquals(inline("**`a` b**"), "<strong><code>a</code> b</strong>");
  assertEquals(inline("**a `b`**"), "<strong>a <code>b</code></strong>");
  assertEquals(
    inline("**`a`, b `c`.**"),
    "<strong><code>a</code>, b <code>c</code>.</strong>",
  );
});

Deno.test("bold containing italic", () => {
  assertEquals(inline("**a *b* c**"), "<strong>a <em>b</em> c</strong>");
  assertEquals(inline("***a* b**"), "<strong><em>a</em> b</strong>");
  assertEquals(
    inline("*a **b `c`**, d.*"),
    "<em>a <strong>b <code>c</code></strong>, d.</em>",
  );
});

Deno.test("bold across a soft break in a list item", () => {
  assertEquals(
    render("- **a `b`\n  *c `d`*, e.**"),
    "<ul>\n<li><strong>a <code>b</code><br><em>c <code>d</code></em>, e.</strong></li>\n</ul>",
  );
});

Deno.test("unbalanced asterisks stay literal", () => {
  assertEquals(inline("**a `b` c"), "**a <code>b</code> c");
  assertEquals(inline("a *b `c`*, d.**"), "a <em>b <code>c</code></em>, d.**");
  assertEquals(inline("a ** b `c`."), "a ** b <code>c</code>.");
});
