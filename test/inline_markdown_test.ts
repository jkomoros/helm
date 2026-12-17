import { assertEquals } from "@std/assert";
import { inlineHtml, plainInline } from "../src/client/inline-markdown.ts";
import { asksLabel, waitLine } from "../src/client/attention.ts";
import { waitingOnTitle } from "../src/client/overview-model.ts";
import type { SessionRecord } from "../src/host/types.ts";

const LINK = `target="_blank" rel="noopener noreferrer"`;

Deno.test("inline markdown: bold, italic, code and links", () => {
  assertEquals(
    inlineHtml("Press **Update**, then *wait* for `helm`"),
    "Press <strong>Update</strong>, then <em>wait</em> for <code>helm</code>",
  );
  assertEquals(
    inlineHtml("see [the PR](https://example.com/pr/1)"),
    `see <a href="https://example.com/pr/1" ${LINK}>the PR</a>`,
  );
  assertEquals(
    inlineHtml("**a *b `c`*, d.**"),
    "<strong>a <em>b <code>c</code></em>, d.</strong>",
  );
});

Deno.test("inline markdown: unbalanced marks stay literal", () => {
  assertEquals(inlineHtml("**open and *also"), "**open and *also");
  assertEquals(inlineHtml("snake_case_name"), "snake_case_name");
});

Deno.test("inline markdown: no blocks, and HTML is shown as text", () => {
  assertEquals(
    inlineHtml("# not a heading\n- not a list"),
    "# not a heading\n- not a list",
  );
  assertEquals(
    inlineHtml("<b>hi</b> & <script>x</script>"),
    "&#60;b&#62;hi&#60;/b&#62; &amp; &#60;script&#62;x&#60;/script&#62;",
  );
  assertEquals(inlineHtml("`<b>`"), "<code>&lt;b&gt;</code>");
  // A link to an address of another kind keeps its words only.
  assertEquals(inlineHtml("[go](javascript:alert(1))"), "go");
  assertEquals(inlineHtml("![alt](/tmp/x.png)"), "alt");
});

Deno.test("plain inline: the words without their marks", () => {
  assertEquals(
    plainInline("Press **Update** in helm; turn on **studio** in the ⋯ menu"),
    "Press Update in helm; turn on studio in the ⋯ menu",
  );
  assertEquals(
    plainInline("Run `deno task check` and see [the PR](https://e.com)"),
    "Run deno task check and see the PR",
  );
  assertEquals(plainInline("a \\*b\\* <i>"), "a *b* <i>");
  assertEquals(plainInline("**unbalanced"), "**unbalanced");
});

Deno.test("rows and tooltips show an agent's one-liner without marks", () => {
  const session = {
    asks: true,
    awaits: { kind: "action", action: "Press **Update**, then run `x`" },
    question: null,
  } as unknown as SessionRecord;
  assertEquals(asksLabel(session), "Waiting on you: Press Update, then run x");
  const wait = { summary: "PR **#1** merged", next: null };
  assertEquals(waitLine(wait), "waiting: PR #1 merged · watching");
  assertEquals(
    waitingOnTitle(null, { summary: "PR **#1** merged" }),
    "Parked until: PR #1 merged",
  );
});

Deno.test("the page renders markdown through markdown.ts alone", async () => {
  // A second renderer, or a wrapper of its own, is how one card came to
  // show asterisks another did not: each view imports `markdown`,
  // `inlineMarkdown` or `plainInline` from markdown.ts instead.
  const dir = new URL("../src/client/", import.meta.url);
  const own = new Set(["markdown.ts", "inline-markdown.ts", "em-strong.ts"]);
  for await (const entry of Deno.readDir(dir)) {
    if (!entry.name.endsWith(".ts") || own.has(entry.name)) continue;
    const source = await Deno.readTextFile(new URL(entry.name, dir));
    assertEquals(
      /from "marked"|function markdown\(/.test(source),
      false,
      entry.name,
    );
  }
});
